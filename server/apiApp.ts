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

  // AI Agent Multi-turn Chat -> natural Portuguese reply + optional structured DAW action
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
        const content = typeof item.content === 'string' ? item.content.trim().slice(0, 1200) : '';
        if (!role || !content) return null;
        return { role, content };
      })
      .filter(
        (m: { role: 'user' | 'assistant'; content: string } | null): m is { role: 'user' | 'assistant'; content: string } =>
          m !== null
      );

    if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
      res.status(400).json({ error: 'Envie uma mensagem válida para o AI Agent.' });
      return;
    }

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

    const systemInstruction = [
      'Você é o AI Agent do Forja Studio, um assistente especialista em produção musical, beatmaking, teoria musical, mixagem e masterização.',
      'Responda sempre em português do Brasil, de forma direta, criativa e prática (curta e fácil de ler no painel lateral do DAW).',
      'Você conhece o estado atual do projeto aberto e pode sugerir UMA ação aplicável no projeto quando fizer sentido ou quando o usuário pedir:',
      '- actionType="set_bpm" com bpm (40 a 240)',
      '- actionType="set_swing" com swing (0 a 0.65)',
      '- actionType="add_channel" com channelName e channelKind (drum_kick, drum_snare, drum_hihat, drum_clap, synth_bass, synth_lead, synth_pad)',
      '- actionType="compose_notes" com summary e notes[] (midi 24..96, startStep 0..lengthSteps-0.25, durationSteps 0.25..lengthSteps, velocity 0.1..1)',
      '- actionType="none" quando for apenas conversa, dúvida ou dica sem alteração direta no projeto.',
      'Nunca invente que já aplicou a ação; diga que o usuário pode clicar no botão para aplicar.',
      'Retorne apenas JSON válido seguindo o schema.',
    ].join(' ');

    const contextBlock = [
      `[Contexto do Projeto]`,
      `Título: ${projectTitle}`,
      `BPM: ${bpm} | Swing: ${Math.round((swing / 0.65) * 100)}%`,
      `Pattern ativo: ${activePatternName} (${lengthSteps} steps)`,
      `Canal selecionado: ${selectedChannelName} (${selectedChannelKind})`,
      channelsList ? `Canais existentes: ${channelsList}` : '',
      `Clipes na Playlist: ${playlistClipCount}`,
    ]
      .filter(Boolean)
      .join('\n');

    const transcript = messages
      .map((m) => `${m.role === 'user' ? 'Usuário' : 'AI Agent'}: ${m.content}`)
      .join('\n\n');

    const inputPrompt = `${contextBlock}\n\n[Histórico da Conversa]\n${transcript}\n\nResponda à última mensagem do Usuário.`;

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: inputPrompt,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'minimal' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              reply: {
                type: 'string',
                description: 'Resposta clara e objetiva em português do Brasil.',
              },
              actionType: {
                type: 'string',
                enum: ['none', 'set_bpm', 'set_swing', 'add_channel', 'compose_notes'],
              },
              actionLabel: {
                type: 'string',
                description: 'Texto curto para o botão de aplicar a ação (ex: Ajustar BPM para 140).',
              },
              bpm: { type: 'number' },
              swing: { type: 'number' },
              channelName: { type: 'string' },
              channelKind: {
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
              summary: { type: 'string' },
              notes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    midi: { type: 'integer' },
                    startStep: { type: 'number' },
                    durationSteps: { type: 'number' },
                    velocity: { type: 'number' },
                  },
                  required: ['midi', 'startStep', 'durationSteps', 'velocity'],
                },
              },
            },
            required: ['reply', 'actionType'],
          },
        },
      });

      const rawText = interaction.output_text?.trim() || '{}';
      const parsed = JSON.parse(rawText) as {
        reply?: string;
        actionType?: string;
        actionLabel?: string;
        bpm?: number;
        swing?: number;
        channelName?: string;
        channelKind?: string;
        summary?: string;
        notes?: Array<{ midi: number; startStep: number; durationSteps: number; velocity: number }>;
      };

      const reply = String(parsed.reply || '').trim().slice(0, 3500);
      if (!reply) {
        res.status(502).json({ error: 'O AI Agent não retornou uma resposta válida. Tente novamente.' });
        return;
      }

      let action: Record<string, unknown> | undefined;
      if (parsed.actionType === 'set_bpm' && Number.isFinite(Number(parsed.bpm))) {
        const nextBpm = Math.round(clampNum(parsed.bpm, 40, 240, bpm));
        action = {
          type: 'set_bpm',
          bpm: nextBpm,
          label: String(parsed.actionLabel || `Ajustar BPM para ${nextBpm}`).slice(0, 80),
        };
      } else if (parsed.actionType === 'set_swing' && Number.isFinite(Number(parsed.swing))) {
        const nextSwing = Number(clampNum(parsed.swing, 0, 0.65, swing).toFixed(2));
        const pct = Math.round((nextSwing / 0.65) * 100);
        action = {
          type: 'set_swing',
          swing: nextSwing,
          label: String(parsed.actionLabel || `Ajustar Swing para ${pct}%`).slice(0, 80),
        };
      } else if (parsed.actionType === 'add_channel' && parsed.channelName) {
        const kind = parsed.channelKind && allowedKinds.has(parsed.channelKind)
          ? parsed.channelKind
          : 'synth_lead';
        const name = String(parsed.channelName).trim().slice(0, 32) || 'Novo Canal';
        action = {
          type: 'add_channel',
          name,
          kind,
          label: String(parsed.actionLabel || `Adicionar canal "${name}"`).slice(0, 80),
        };
      } else if (parsed.actionType === 'compose_notes' && Array.isArray(parsed.notes)) {
        const notes = parsed.notes.slice(0, 96).map((n) => ({
          midi: Math.round(clampNum(n.midi, 24, 96, 60)),
          startStep: Number(clampNum(n.startStep, 0, Math.max(0, lengthSteps - 0.25), 0).toFixed(2)),
          durationSteps: Number(clampNum(n.durationSteps, 0.25, lengthSteps, 1).toFixed(2)),
          velocity: Number(clampNum(n.velocity, 0.1, 1, 0.8).toFixed(2)),
        }));
        if (notes.length > 0) {
          action = {
            type: 'compose_notes',
            summary: String(parsed.summary || `${notes.length} notas para ${selectedChannelName}`).slice(0, 120),
            notes,
            label: String(parsed.actionLabel || `Inserir ${notes.length} notas em ${selectedChannelName}`).slice(0, 80),
          };
        }
      }

      res.json({
        reply,
        ...(action ? { action } : {}),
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
