import 'dotenv/config';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { createClient } from '@supabase/supabase-js';

// Shared Gemini client for standard text / structured JSON (compose-notes)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'forja-studio' } },
});

// Dedicated v1beta client with 300s timeout for Lyria music generation
const mediaBetaAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { timeout: 300_000, headers: { 'User-Agent': 'forja-studio' } },
});

const supabaseUrl =
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.VITE_PUBLIC_SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabaseAdmin =
  supabaseUrl && supabaseServiceKey
    ? createClient(supabaseUrl, supabaseServiceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

const isVercel = Boolean(process.env.VERCEL);

// Bounded in-memory binary cache for generated audio bytes (used on persistent Node servers)
interface CachedAudioEntry {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  createdAt: number;
}
const MAX_CACHED_AUDIO = 20;
const audioCache = new Map<string, CachedAudioEntry>();

function putAudioCache(entry: CachedAudioEntry): string {
  const id = `aud_${crypto.randomBytes(8).toString('hex')}`;
  audioCache.set(id, entry);
  if (audioCache.size > MAX_CACHED_AUDIO) {
    const oldestKey = audioCache.keys().next().value;
    if (oldestKey) audioCache.delete(oldestKey);
  }
  return id;
}

// Per-IP sliding window rate limiter for AI routes
const rateHits = new Map<string, number[]>();
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = 12;

function aiRateLimiter(req: Request, res: Response, next: NextFunction): void {
  const key = req.ip || req.socket.remoteAddress || 'anon';
  const now = Date.now();
  const hits = (rateHits.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_MAX_REQ) {
    res.status(429).json({
      error: 'Limite temporário de requisições de IA atingido. Aguarde um minuto e tente novamente.',
    });
    return;
  }
  hits.push(now);
  rateHits.set(key, hits);
  next();
}

function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 10 ? token : null;
}

async function resolveSupabaseUserId(req: Request): Promise<string | null> {
  if (!supabaseAdmin) return null;
  const token = getBearerToken(req);
  if (!token) return null;
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) return null;
    return data.user.id;
  } catch {
    return null;
  }
}

function extractGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      message: 'A chave GEMINI_API_KEY não foi autorizada ou está inválida. Verifique as variáveis de ambiente do servidor.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('429')) {
    return {
      status: 429,
      message: 'Cota excedida ou modelo exige chave com faturamento ativo. Verifique sua GEMINI_API_KEY.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      message: 'Modelo de IA indisponível neste endpoint ou região.',
    };
  }
  return {
    status: 500,
    message: raw.slice(0, 260) || 'Erro interno ao processar requisição na IA.',
  };
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function createApiApp(): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Safe capability inspection (no secret values returned)
  app.get('/api/status', (_req: Request, res: Response) => {
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      supabaseServerConfigured: Boolean(supabaseAdmin),
      runtime: isVercel ? 'vercel' : 'node',
    });
  });

  // Stream cached generated audio bytes
  app.get('/api/audio/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    if (!/^aud_[a-f0-9]{16}$/.test(id)) {
      res.status(400).json({ error: 'Identificador de áudio inválido.' });
      return;
    }
    const entry = audioCache.get(id);
    if (!entry) {
      res.status(404).json({ error: 'Áudio não encontrado ou expirado da memória do servidor.' });
      return;
    }
    res.setHeader('Content-Type', entry.mimeType);
    res.setHeader('Content-Length', String(entry.buffer.length));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('Content-Disposition', `inline; filename="${entry.fileName.replace(/"/g, '')}"`);
    res.send(entry.buffer);
  });

  // Generate private signed URL for user's own Supabase Storage path
  app.post('/api/supabase/signed-url', async (req: Request, res: Response) => {
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Supabase Storage não configurado no servidor.' });
      return;
    }
    const userId = await resolveSupabaseUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Autenticação necessária para acessar arquivos privados.' });
      return;
    }
    const storagePath = String(req.body?.storagePath || '').trim();
    if (!storagePath || !storagePath.startsWith(`${userId}/`) || storagePath.includes('..')) {
      res.status(403).json({ error: 'Acesso negado a este caminho de áudio.' });
      return;
    }
    const { data, error } = await supabaseAdmin.storage
      .from('studio-audio')
      .createSignedUrl(storagePath, 3600);
    if (error || !data?.signedUrl) {
      res.status(500).json({ error: 'Falha ao gerar URL assinada.' });
      return;
    }
    res.json({ signedUrl: data.signedUrl });
  });

  // AI Composition Assistant -> structured MIDI JSON for Piano Roll
  app.post('/api/ai/compose-notes', aiRateLimiter, async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor.',
      });
      return;
    }

    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt || prompt.length > 600) {
      res.status(400).json({ error: 'Descreva o que deseja compor (até 600 caracteres).' });
      return;
    }

    const bpm = clampNum(req.body?.bpm, 40, 240, 128);
    const lengthSteps = [16, 32, 64].includes(Number(req.body?.lengthSteps))
      ? Number(req.body?.lengthSteps)
      : 16;
    const channelName = String(req.body?.channelName || 'Synth').slice(0, 40);
    const instrumentKind = String(req.body?.instrumentKind || 'synth_pad').slice(0, 30);
    const musicalKey = String(req.body?.musicalKey || '').trim().slice(0, 30);

    const systemInstruction = [
      'Você é um produtor musical e compositor MIDI experiente.',
      'Retorne apenas JSON válido conforme o schema solicitado.',
      `O grid tem ${lengthSteps} steps (16th notes por compasso = 16 steps).`,
      'Use MIDI entre 36 (C2) e 84 (C6): baixos geralmente entre 33 e 52, acordes entre 48 e 72, melodias/leads entre 55 e 84.',
      'Garanta musicalidade real, bom ritmo e velocities variadas entre 0.45 e 0.96.',
      'Todos os valores startStep devem ser >= 0 e < lengthSteps.',
    ].join(' ');

    const userPrompt = [
      `Pedido: ${prompt}`,
      `Instrumento alvo: ${channelName} (${instrumentKind})`,
      `BPM: ${bpm}`,
      musicalKey ? `Tonalidade: ${musicalKey}` : 'Tonalidade: escolha uma adequada ao estilo',
      `Duração máxima do pattern: ${lengthSteps} steps (semicolcheias).`,
    ].join('\n');

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: userPrompt,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: {
                type: 'string',
                description: 'Resumo curto em português do que foi composto (ex: Progressão Dm7–Bbmaj7–C–Am).',
              },
              notes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    midi: { type: 'integer', description: 'Número MIDI entre 24 e 96.' },
                    startStep: { type: 'number', description: 'Posição inicial em steps (0 a lengthSteps - 0.25).' },
                    durationSteps: { type: 'number', description: 'Duração em steps (0.25 a lengthSteps).' },
                    velocity: { type: 'number', description: 'Intensidade entre 0.1 e 1.0.' },
                  },
                  required: ['midi', 'startStep', 'durationSteps', 'velocity'],
                },
              },
            },
            required: ['summary', 'notes'],
          },
        },
      });

      const rawText = interaction.output_text?.trim() || '{}';
      const parsed = JSON.parse(rawText) as {
        summary?: string;
        notes?: Array<{
          midi: number;
          startStep: number;
          durationSteps: number;
          velocity: number;
        }>;
      };

      const notes = (parsed.notes ?? [])
        .slice(0, 128)
        .map((n) => ({
          midi: Math.round(clampNum(n.midi, 24, 96, 60)),
          startStep: clampNum(n.startStep, 0, Math.max(0, lengthSteps - 0.25), 0),
          durationSteps: clampNum(n.durationSteps, 0.25, lengthSteps, 1),
          velocity: clampNum(n.velocity, 0.1, 1, 0.8),
        }));

      if (notes.length === 0) {
        res.status(422).json({ error: 'A IA não retornou notas válidas. Tente detalhar melhor o pedido.' });
        return;
      }

      res.json({
        summary: String(parsed.summary || `${notes.length} notas compostas para ${channelName}`).slice(0, 140),
        notes,
      });
    } catch (err) {
      const mapped = extractGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // AI Music / Loop Generation using Lyria (v1beta)
  app.post('/api/ai/generate-music', aiRateLimiter, async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor.',
      });
      return;
    }

    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt || prompt.length > 600) {
      res.status(400).json({ error: 'Informe uma descrição musical (até 600 caracteres).' });
      return;
    }

    const genre = String(req.body?.genre || '').trim().slice(0, 60);
    const musicalKey = String(req.body?.musicalKey || '').trim().slice(0, 30);
    const bpm = clampNum(req.body?.bpm, 50, 220, 124);
    const mode = req.body?.type === 'track' ? 'track' : 'clip';
    const model = mode === 'track' ? 'lyria-4' : 'lyria-3-clip-preview';

    const composedPrompt = [
      prompt,
      genre ? `Genre/Mood: ${genre}.` : '',
      `Tempo: ${bpm} BPM.`,
      musicalKey ? `Key: ${musicalKey}.` : '',
      mode === 'clip'
        ? 'Clean instrumental seamless loop suitable for layering in a DAW.'
        : 'High quality instrumental studio production.',
    ]
      .filter(Boolean)
      .join(' ');

    try {
      const interaction = await mediaBetaAi.interactions.create({
        model,
        input: composedPrompt,
      });

      const audioPart = interaction.output_audio;
      if (!audioPart?.data) {
        res.status(502).json({
          error: `Nenhum áudio foi retornado pelo modelo (${interaction.status ?? 'unknown'}).`,
        });
        return;
      }

      const mimeType = audioPart.mime_type || 'audio/mpeg';
      const ext = mimeType.includes('wav') ? 'wav' : 'mp3';
      const audioBuffer = Buffer.from(audioPart.data, 'base64');
      const assetName = `${prompt.slice(0, 28).replace(/[^\p{L}\p{N}\s-]/gu, '').trim() || 'IA Loop'} (${bpm} BPM).${ext}`;
      const durationSec = mode === 'track' ? 60 : 30;

      // Upload directly to Supabase Storage if authenticated and configured
      const userId = await resolveSupabaseUserId(req);
      let signedUrl: string | undefined;
      let storagePath: string | undefined;
      let assetId: string | undefined;

      if (supabaseAdmin && userId) {
        const safeFile = `${Date.now()}_${assetName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        storagePath = `${userId}/${safeFile}`;
        const { error: uploadErr } = await supabaseAdmin.storage
          .from('studio-audio')
          .upload(storagePath, audioBuffer, { contentType: mimeType, upsert: false });

        if (!uploadErr) {
          const { data: signed } = await supabaseAdmin.storage
            .from('studio-audio')
            .createSignedUrl(storagePath, 3600);
          signedUrl = signed?.signedUrl;

          const { data: inserted } = await supabaseAdmin
            .from('audio_assets')
            .insert({
              user_id: userId,
              name: assetName,
              source: 'gemini_ai',
              storage_path: storagePath,
              mime_type: mimeType,
              duration_sec: durationSec,
              bpm,
              prompt_used: prompt,
            })
            .select('id')
            .single();
          if (inserted?.id) assetId = String(inserted.id);
        }
      }

      // On Vercel serverless, instances don't share in-memory cache; inline small audio as data URL if Supabase isn't used.
      const cacheId = putAudioCache({
        buffer: audioBuffer,
        mimeType,
        fileName: assetName,
        createdAt: Date.now(),
      });
      const fallbackUrl =
        isVercel && audioBuffer.length <= 3_000_000
          ? `data:${mimeType};base64,${audioPart.data}`
          : `/api/audio/${cacheId}`;

      res.json({
        id: assetId || cacheId,
        name: assetName,
        source: 'gemini_ai',
        url: signedUrl || fallbackUrl,
        storagePath,
        mimeType,
        durationSec,
        bpm,
        promptUsed: prompt,
        modelUsed: model,
        storedInSupabase: Boolean(storagePath && signedUrl),
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      const mapped = extractGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  return app;
}
