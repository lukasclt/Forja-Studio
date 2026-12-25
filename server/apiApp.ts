import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedAi: GoogleGenAI | null = null;
let cachedMediaBetaAi: GoogleGenAI | null = null;
let cachedSupabaseAdmin: SupabaseClient | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'forja-studio' } },
    });
  }
  return cachedAi;
}

function getMediaBetaAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!cachedMediaBetaAi) {
    cachedMediaBetaAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { timeout: 300_000, headers: { 'User-Agent': 'forja-studio' } },
    });
  }
  return cachedMediaBetaAi;
}

function getSupabaseAdmin(): SupabaseClient | null {
  const supabaseUrl =
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    '';
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseServiceKey) return null;
  if (!cachedSupabaseAdmin) {
    cachedSupabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cachedSupabaseAdmin;
}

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
  const supabaseAdmin = getSupabaseAdmin();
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
  if (lower.includes('high demand') || lower.includes('unavailable') || lower.includes('503') || lower.includes('overloaded')) {
    return {
      status: 503,
      message: 'O modelo está com alta demanda temporária. Aguarde alguns segundos e tente novamente.',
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
  app.use(express.json({ limit: '10mb' }));

  // Safe capability inspection (no secret values returned)
  app.get('/api/status', (_req: Request, res: Response) => {
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      supabaseServerConfigured: Boolean(getSupabaseAdmin()),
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
    const supabaseAdmin = getSupabaseAdmin();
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
    const ai = getAiClient();
    if (!ai) {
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
    const mediaBetaAi = getMediaBetaAiClient();
    if (!mediaBetaAi) {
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
      const supabaseAdmin = getSupabaseAdmin();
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

  // AI Agent Multi-turn Chat -> Tools (Function Calling + optional Web Search/URL Context), Thinking, Vision & All File Formats
  app.post('/api/ai/agent-chat', aiRateLimiter, async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY não configurada no servidor.',
      });
      return;
    }

    const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = rawMessages
      .slice(-20)
      .map((m: unknown) => {
        if (!m || typeof m !== 'object') return null;
        const item = m as Record<string, unknown>;
        const role = item.role === 'user' || item.role === 'assistant' ? item.role : null;
        const content = typeof item.content === 'string' ? item.content.trim().slice(0, 1800) : '';
        if (!role || !content) return null;
        return { role, content };
      })
      .filter(
        (m: { role: 'user' | 'assistant'; content: string } | null): m is { role: 'user' | 'assistant'; content: string } =>
          m !== null
      );

    // Parse & validate multimodal attachments of any format
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const attachmentBlocks: Array<Record<string, unknown>> = [];
    const attachmentDescriptions: string[] = [];

    const allowedImageMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const allowedAudioMimes = new Set([
      'audio/wav',
      'audio/x-wav',
      'audio/wave',
      'audio/mpeg',
      'audio/mp3',
      'audio/ogg',
      'audio/webm',
      'audio/mp4',
      'audio/x-m4a',
      'audio/flac',
      'audio/aac',
    ]);
    const allowedVideoMimes = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
    const MAX_BASE64_LEN = 4_800_000; // ~3.5 MB binary

    for (const rawAtt of rawAttachments.slice(0, 4)) {
      if (!rawAtt || typeof rawAtt !== 'object') continue;
      const att = rawAtt as Record<string, unknown>;
      const name = String(att.name || 'arquivo').trim().slice(0, 80);
      const mimeType = String(att.mimeType || 'application/octet-stream').trim().toLowerCase().slice(0, 80);
      const size = Math.max(0, Math.round(Number(att.size) || 0));
      const dataBase64 = typeof att.dataBase64 === 'string' ? att.dataBase64.replace(/^data:[^;]+;base64,/, '').trim() : '';
      const textContent = typeof att.textContent === 'string' ? att.textContent.slice(0, 24_000) : '';

      if (textContent) {
        attachmentBlocks.push({
          type: 'text',
          text: `[Arquivo de texto anexado: ${name} (${mimeType})]\n${textContent}`,
        });
        attachmentDescriptions.push(`${name} (texto)`);
      } else if (dataBase64 && dataBase64.length <= MAX_BASE64_LEN && /^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
        if (allowedImageMimes.has(mimeType)) {
          attachmentBlocks.push({ type: 'image', mime_type: mimeType, data: dataBase64 });
          attachmentDescriptions.push(`${name} (imagem)`);
        } else if (allowedAudioMimes.has(mimeType)) {
          const normalizedMime = mimeType === 'audio/mp3' ? 'audio/mpeg' : mimeType === 'audio/x-wav' || mimeType === 'audio/wave' ? 'audio/wav' : mimeType === 'audio/x-m4a' ? 'audio/mp4' : mimeType;
          attachmentBlocks.push({ type: 'audio', mime_type: normalizedMime, data: dataBase64 });
          attachmentDescriptions.push(`${name} (áudio)`);
        } else if (allowedVideoMimes.has(mimeType)) {
          attachmentBlocks.push({ type: 'video', mime_type: mimeType, data: dataBase64 });
          attachmentDescriptions.push(`${name} (vídeo)`);
        } else if (mimeType === 'application/pdf') {
          attachmentBlocks.push({ type: 'document', mime_type: 'application/pdf', data: dataBase64 });
          attachmentDescriptions.push(`${name} (PDF)`);
        } else {
          attachmentBlocks.push({
            type: 'text',
            text: `[Arquivo binário anexado: ${name} | MIME: ${mimeType} | Tamanho: ${size} bytes. Não foi possível ler bytes brutos inline; oriente o usuário caso seja um formato proprietário como .flp/.als/.zip.]`,
          });
          attachmentDescriptions.push(`${name} (${mimeType})`);
        }
      } else if (name) {
        attachmentBlocks.push({
          type: 'text',
          text: `[Arquivo mencionado: ${name} | MIME: ${mimeType} | Tamanho: ${size} bytes]`,
        });
        attachmentDescriptions.push(name);
      }
    }

    if (
      (messages.length === 0 || messages[messages.length - 1].role !== 'user') &&
      attachmentBlocks.length === 0
    ) {
      res.status(400).json({ error: 'Envie uma mensagem ou anexe um arquivo para o AI Agent.' });
      return;
    }

    const thinkingRaw = String(req.body?.thinkingLevel || 'low');
    const thinkingLevel: 'minimal' | 'low' | 'medium' | 'high' =
      thinkingRaw === 'minimal' || thinkingRaw === 'low' || thinkingRaw === 'medium' || thinkingRaw === 'high'
        ? thinkingRaw
        : 'low';
    const useTools = req.body?.useTools !== false;
    const useWebSearch = Boolean(req.body?.useWebSearch);

    const ctx = (req.body?.projectContext && typeof req.body.projectContext === 'object'
      ? req.body.projectContext
      : {}) as Record<string, unknown>;
    const projectTitle = String(ctx.title || 'Projeto Atual').slice(0, 60);
    const bpm = Math.round(clampNum(ctx.bpm, 40, 240, 120));
    const swing = clampNum(ctx.swing, 0, 0.65, 0);
    const activePatternName = String(ctx.activePatternName || 'Pattern 1').slice(0, 60);
    const lengthSteps = [16, 32, 64].includes(Number(ctx.lengthSteps)) ? Number(ctx.lengthSteps) : 16;
    const selectedChannelName = String(ctx.selectedChannelName || 'Synth').slice(0, 40);
    const selectedChannelKind = String(ctx.selectedChannelKind || 'synth_pad').slice(0, 30);
    const channelsList = Array.isArray(ctx.channels)
      ? ctx.channels.slice(0, 16).map((c) => String(c).slice(0, 32)).join(', ')
      : '';
    const playlistClipCount = Math.round(clampNum(ctx.playlistClipCount, 0, 500, 0));

    const allowedKinds = new Set([
      'drum_kick',
      'drum_snare',
      'drum_hihat',
      'drum_clap',
      'synth_bass',
      'synth_lead',
      'synth_pad',
    ]);

    const dawFunctionTools = [
      {
        type: 'function' as const,
        name: 'set_bpm',
        description: 'Propor mudança do BPM global do projeto aberto.',
        parameters: {
          type: 'object',
          properties: {
            bpm: { type: 'number', description: 'Novo andamento entre 40 e 240 BPM.' },
          },
          required: ['bpm'],
        },
      },
      {
        type: 'function' as const,
        name: 'set_swing',
        description: 'Propor mudança do swing global do step sequencer.',
        parameters: {
          type: 'object',
          properties: {
            swing: { type: 'number', description: 'Swing entre 0.0 (reto) e 0.65 (máximo).' },
          },
          required: ['swing'],
        },
      },
      {
        type: 'function' as const,
        name: 'add_channel',
        description: 'Propor criação de um novo canal de instrumento no Channel Rack.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Nome curto do canal.' },
            kind: {
              type: 'string',
              enum: [
                'drum_kick',
                'drum_snare',
                'drum_hihat',
                'drum_clap',
                'synth_bass',
                'synth_lead',
                'synth_pad',
              ],
            },
          },
          required: ['name', 'kind'],
        },
      },
      {
        type: 'function' as const,
        name: 'set_step_pattern',
        description: `Programar os passos (0 a 1) de um canal existente no Channel Rack para o pattern ativo (${lengthSteps} steps). Use para criar beats completos (ex: Kick Sub, Snare Tight, Hi-Hat, Clap 808).`,
        parameters: {
          type: 'object',
          properties: {
            channelName: { type: 'string', description: 'Nome exato do canal existente no projeto.' },
            steps: {
              type: 'array',
              items: { type: 'number' },
              description: `Array com até ${lengthSteps} valores de velocity entre 0 (inativo) e 1 (forte).`,
            },
            label: { type: 'string', description: 'Rótulo curto do botão (ex: Kick Trap BR).' },
          },
          required: ['channelName', 'steps'],
        },
      },
      {
        type: 'function' as const,
        name: 'compose_notes',
        description: `Criar notas MIDI estruturadas para o Piano Roll de um canal (${lengthSteps} steps).`,
        parameters: {
          type: 'object',
          properties: {
            channelName: { type: 'string', description: 'Nome do canal alvo (opcional, padrão: canal selecionado).' },
            summary: { type: 'string', description: 'Resumo curto da linha criada.' },
            notes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  midi: { type: 'integer', description: 'Nota MIDI entre 24 e 96.' },
                  startStep: { type: 'number', description: `Step inicial (0 a ${lengthSteps - 0.25}).` },
                  durationSteps: { type: 'number', description: `Duração em steps (0.25 a ${lengthSteps}).` },
                  velocity: { type: 'number', description: 'Intensidade entre 0.1 e 1.0.' },
                },
                required: ['midi', 'startStep', 'durationSteps', 'velocity'],
              },
            },
          },
          required: ['summary', 'notes'],
        },
      },
    ];

    const tools: Array<Record<string, unknown>> = [];
    if (useTools) {
      tools.push(...dawFunctionTools);
    }
    if (useWebSearch) {
      tools.push({ type: 'google_search' }, { type: 'url_context' });
    }

    const systemInstruction = [
      'Você é o AI Agent multimodal do Forja Studio (DAW estilo FL Studio), especialista em beatmaking, teoria musical, mixagem, masterização e análise de áudio/imagem/documentos.',
      'Responda sempre em português do Brasil, de forma direta, criativa e clara.',
      'Quando o usuário pedir um beat completo (ex: trap brasileiro, funk, lo-fi, house), você DEVE efetivamente invocar MÚLTIPLAS chamadas de ferramenta (set_step_pattern para Kick/Snare/Hi-Hat/Clap e compose_notes para baixo/melodia/acordes, além de set_bpm/set_swing se apropriado) para montar o beat inteiro!',
      'Quando o usuário enviar imagens, áudios, vídeos, PDFs ou arquivos de texto/JSON, analise-os detalhadamente e conecte suas dicas ao projeto aberto.',
      'Nunca diga que já aplicou as mudanças automaticamente, e só diga que os botões de aplicar estão logo abaixo se você realmente tiver invocado as ferramentas nesta resposta.',
    ].join(' ');

    const contextBlock = [
      `[Contexto do Projeto]`,
      `Título: ${projectTitle}`,
      `BPM: ${bpm} | Swing: ${Math.round((swing / 0.65) * 100)}%`,
      `Pattern ativo: ${activePatternName} (${lengthSteps} steps)`,
      `Canal selecionado: ${selectedChannelName} (${selectedChannelKind})`,
      channelsList ? `Canais existentes: ${channelsList}` : '',
      `Clipes na Playlist: ${playlistClipCount}`,
      attachmentDescriptions.length > 0 ? `Anexos enviados: ${attachmentDescriptions.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const transcript = messages
      .map((m) => `${m.role === 'user' ? 'Usuário' : 'AI Agent'}: ${m.content}`)
      .join('\n\n');

    const userContentBlocks: Array<Record<string, unknown>> = [
      {
        type: 'text',
        text: `${contextBlock}\n\n[Histórico da Conversa]\n${transcript || 'Usuário enviou arquivos para análise.'}\n\nResponda à última mensagem/anexo do Usuário.`,
      },
      ...attachmentBlocks,
    ];

    const collectThinkingAndSources = (
      interaction: { steps?: Array<Record<string, unknown>> },
      thoughts: string[],
      sourcesByUrl: Map<string, { url: string; title?: string }>,
      usedTools: string[]
    ) => {
      for (const step of interaction.steps ?? []) {
        if (step.type === 'google_search_call' || step.type === 'google_search_result') {
          usedTools.push('google_search');
        } else if (step.type === 'url_context_call' || step.type === 'url_context_result') {
          usedTools.push('url_context');
        } else if (step.type === 'thought' && Array.isArray(step.summary)) {
          const text = step.summary
            .filter((b: unknown): b is { type: string; text: string } =>
              Boolean(b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' && typeof (b as Record<string, unknown>).text === 'string')
            )
            .map((b) => b.text)
            .join('')
            .trim();
          if (text) thoughts.push(text);
        } else if (step.type === 'model_output' && Array.isArray(step.content)) {
          for (const block of step.content) {
            if (block && typeof block === 'object' && (block as Record<string, unknown>).type === 'text') {
              const annotations = (block as Record<string, unknown>).annotations;
              if (Array.isArray(annotations)) {
                for (const ann of annotations) {
                  if (ann && typeof ann === 'object' && (ann as Record<string, unknown>).type === 'url_citation') {
                    const url = String((ann as Record<string, unknown>).url || '').trim();
                    if ((url.startsWith('https://') || url.startsWith('http://')) && !sourcesByUrl.has(url)) {
                      const title = typeof (ann as Record<string, unknown>).title === 'string'
                        ? String((ann as Record<string, unknown>).title).trim().slice(0, 120)
                        : undefined;
                      sourcesByUrl.set(url, { url: url.slice(0, 500), ...(title ? { title } : {}) });
                    }
                  }
                }
              }
            }
          }
        }
      }
    };

    const collectedActions: Array<Record<string, unknown>> = [];
    const toolsUsed: string[] = [];
    const thoughts: string[] = [];
    const sourcesByUrl = new Map<string, { url: string; title?: string }>();

    const executeToolCall = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
      if (name === 'set_bpm' && Number.isFinite(Number(args.bpm))) {
        const nextBpm = Math.round(clampNum(args.bpm, 40, 240, bpm));
        collectedActions.push({ type: 'set_bpm', bpm: nextBpm, label: `BPM → ${nextBpm}` });
        toolsUsed.push('set_bpm');
        return { status: 'prepared', bpm: nextBpm };
      }
      if (name === 'set_swing' && Number.isFinite(Number(args.swing))) {
        const nextSwing = Number(clampNum(args.swing, 0, 0.65, swing).toFixed(2));
        const pct = Math.round((nextSwing / 0.65) * 100);
        collectedActions.push({ type: 'set_swing', swing: nextSwing, label: `Swing → ${pct}%` });
        toolsUsed.push('set_swing');
        return { status: 'prepared', swing: nextSwing, percent: pct };
      }
      if (name === 'add_channel' && args.name) {
        const kind = typeof args.kind === 'string' && allowedKinds.has(args.kind)
          ? args.kind
          : 'synth_lead';
        const chName = String(args.name).trim().slice(0, 32) || 'Novo Canal';
        collectedActions.push({ type: 'add_channel', name: chName, kind, label: `+ Canal "${chName}"` });
        toolsUsed.push('add_channel');
        return { status: 'prepared', channelName: chName, kind };
      }
      if (name === 'set_step_pattern' && args.channelName && Array.isArray(args.steps)) {
        const chName = String(args.channelName).trim().slice(0, 40);
        const steps = args.steps
          .slice(0, lengthSteps)
          .map((v) => Number(clampNum(v, 0, 1, 0).toFixed(2)));
        while (steps.length < lengthSteps) steps.push(0);
        const activeCount = steps.filter((v) => v > 0).length;
        const label = typeof args.label === 'string' && args.label.trim()
          ? args.label.trim().slice(0, 80)
          : `${chName} (${activeCount} steps)`;
        collectedActions.push({ type: 'set_step_pattern', channelName: chName, steps, label });
        toolsUsed.push('set_step_pattern');
        return { status: 'prepared', channelName: chName, activeSteps: activeCount };
      }
      if (name === 'compose_notes' && Array.isArray(args.notes)) {
        const targetName = typeof args.channelName === 'string' && args.channelName.trim()
          ? args.channelName.trim().slice(0, 40)
          : selectedChannelName;
        const notes = args.notes.slice(0, 96).map((n) => {
          const item = (n && typeof n === 'object' ? n : {}) as Record<string, unknown>;
          return {
            midi: Math.round(clampNum(item.midi, 24, 96, 60)),
            startStep: Number(clampNum(item.startStep, 0, Math.max(0, lengthSteps - 0.25), 0).toFixed(2)),
            durationSteps: Number(clampNum(item.durationSteps, 0.25, lengthSteps, 1).toFixed(2)),
            velocity: Number(clampNum(item.velocity, 0.1, 1, 0.8).toFixed(2)),
          };
        });
        if (notes.length > 0) {
          const summary = String(args.summary || `${notes.length} notas em ${targetName}`).slice(0, 120);
          collectedActions.push({
            type: 'compose_notes',
            summary,
            channelName: targetName,
            notes,
            label: `${targetName}: ${notes.length} notas`,
          });
          toolsUsed.push('compose_notes');
          return { status: 'prepared', channelName: targetName, noteCount: notes.length };
        }
      }
      return { status: 'ignored', reason: 'invalid_parameters' };
    };

    type NonStreamInteraction = {
      steps?: Array<Record<string, unknown>>;
      output_text?: string;
    };

    try {
      const generationConfig =
        thinkingLevel === 'minimal'
          ? { thinking_level: thinkingLevel }
          : { thinking_level: thinkingLevel, thinking_summaries: 'auto' };

      const firstParams = {
        model: 'gemini-helium',
        input: userContentBlocks,
        system_instruction: systemInstruction,
        generation_config: generationConfig,
        ...(tools.length > 0 ? { tools } : {}),
        store: false,
      } as unknown as Parameters<typeof ai.interactions.create>[0];

      const interaction1 = (await ai.interactions.create(firstParams)) as unknown as NonStreamInteraction;
      collectThinkingAndSources(interaction1, thoughts, sourcesByUrl, toolsUsed);

      const functionCalls = (interaction1.steps ?? []).filter(
        (step) => step.type === 'function_call' && typeof step.id === 'string' && typeof step.name === 'string'
      );

      let finalInteraction: NonStreamInteraction = interaction1;

      if (functionCalls.length > 0) {
        const resultSteps = functionCalls.map((call) => {
          const args = (call.arguments && typeof call.arguments === 'object' ? call.arguments : {}) as Record<string, unknown>;
          const output = executeToolCall(String(call.name), args);
          return {
            type: 'function_result' as const,
            call_id: String(call.id),
            name: String(call.name),
            result: JSON.stringify(output),
          };
        });

        const secondParams = {
          model: 'gemini-helium',
          input: [
            { type: 'user_input', content: userContentBlocks },
            ...(interaction1.steps ?? []),
            ...resultSteps,
          ],
          system_instruction: systemInstruction,
          generation_config: generationConfig,
          ...(tools.length > 0 ? { tools } : {}),
          store: false,
        } as unknown as Parameters<typeof ai.interactions.create>[0];

        finalInteraction = (await ai.interactions.create(secondParams)) as unknown as NonStreamInteraction;
        collectThinkingAndSources(finalInteraction, thoughts, sourcesByUrl, toolsUsed);
      }

      if (sourcesByUrl.size > 0 && useWebSearch && !toolsUsed.includes('google_search')) {
        toolsUsed.push('google_search');
      }

      const reply =
        finalInteraction.output_text?.trim().slice(0, 3800) ||
        (collectedActions.length > 0
          ? `Preparei ${collectedActions.length} alteração(ões) no seu projeto. Clique em aplicar abaixo!`
          : '');

      if (!reply) {
        res.status(502).json({ error: 'O AI Agent não retornou uma resposta válida. Tente novamente.' });
        return;
      }

      const uniqueTools = Array.from(new Set(toolsUsed));
      const thinkingText = thoughts.join('\n\n').slice(0, 1200);
      const sources = Array.from(sourcesByUrl.values()).slice(0, 8);

      res.json({
        reply,
        ...(thinkingText ? { thinking: thinkingText } : {}),
        ...(uniqueTools.length > 0 ? { toolsUsed: uniqueTools } : {}),
        ...(sources.length > 0 ? { sources } : {}),
        ...(collectedActions.length > 0 ? { actions: collectedActions } : {}),
      });
    } catch (err) {
      const mapped = extractGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // JSON fallback error handler so /api/* never crashes with opaque plain text/HTML
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Erro interno no servidor da API.';
    res.status(500).json({ error: message.slice(0, 260) });
  });

  return app;
}
