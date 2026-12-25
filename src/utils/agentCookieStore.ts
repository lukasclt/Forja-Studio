import type { InstrumentKind } from '../types/daw';
import { clamp, makeId } from './music';

export const AGENT_COOKIE_META = 'forja_agent_meta';
export const AGENT_COOKIE_CHUNK_PREFIX = 'forja_agent_c';
export const AGENT_COOKIE_MAX_CHUNK_SIZE = 3200;
export const AGENT_COOKIE_MAX_CHUNKS = 3; // <= 9.6 KB total cookie payload (safe under 16 KB HTTP header limit)
const AGENT_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days

const ALLOWED_INSTRUMENT_KINDS: ReadonlySet<InstrumentKind> = new Set([
  'drum_kick',
  'drum_snare',
  'drum_hihat',
  'drum_clap',
  'synth_bass',
  'synth_lead',
  'synth_pad',
  'sampler',
]);

export type AgentThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export type AgentAction =
  | { type: 'set_bpm'; bpm: number; label: string }
  | { type: 'set_swing'; swing: number; label: string }
  | { type: 'add_channel'; name: string; kind: InstrumentKind; label: string }
  | {
      type: 'set_step_pattern';
      channelName: string;
      steps: number[];
      label: string;
    }
  | {
      type: 'compose_notes';
      summary: string;
      channelName?: string;
      notes: Array<{
        midi: number;
        startStep: number;
        durationSteps: number;
        velocity: number;
      }>;
      label: string;
    };

export interface AgentSource {
  url: string;
  title?: string;
}

export interface AgentAttachmentMeta {
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'audio' | 'video' | 'pdf' | 'text' | 'file';
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  thinking?: string;
  toolsUsed?: string[];
  sources?: AgentSource[];
  attachments?: AgentAttachmentMeta[];
  action?: AgentAction;
  actionApplied?: boolean;
  actions?: AgentAction[];
  appliedActionIndexes?: number[];
}

export interface AgentConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: AgentMessage[];
}

export interface AgentSessionData {
  activeConversationId: string;
  conversations: AgentConversation[];
}

export interface CookieWritePlan {
  chunks: Array<{ name: string; value: string }>;
  chunkCount: number;
  trimmed: boolean;
}

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeSources(raw: unknown): AgentSource[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AgentSource[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    if (!url || seen.has(url) || !isSafeHttpUrl(url)) continue;
    seen.add(url);
    out.push({
      url: url.slice(0, 500),
      ...(typeof obj.title === 'string' && obj.title.trim()
        ? { title: obj.title.trim().slice(0, 120) }
        : {}),
    });
    if (out.length >= 8) break;
  }
  return out;
}

export function sanitizeAttachmentMetaList(raw: unknown): AgentAttachmentMeta[] {
  if (!Array.isArray(raw)) return [];
  const allowedKinds = new Set(['image', 'audio', 'video', 'pdf', 'text', 'file']);
  return raw
    .slice(0, 6)
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 80) : '';
      if (!name) return null;
      const kind = typeof obj.kind === 'string' && allowedKinds.has(obj.kind)
        ? (obj.kind as AgentAttachmentMeta['kind'])
        : 'file';
      return {
        name,
        mimeType: typeof obj.mimeType === 'string' ? obj.mimeType.slice(0, 80) : 'application/octet-stream',
        size: Math.max(0, Math.round(Number(obj.size) || 0)),
        kind,
      };
    })
    .filter((a): a is AgentAttachmentMeta => a !== null);
}

export function deriveConversationTitle(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Nova conversa';
  if (cleaned.length <= 32) return cleaned;
  const cut = cleaned.slice(0, 32);
  const lastSpace = cut.lastIndexOf(' ');
  const trimmed = lastSpace >= 16 ? cut.slice(0, lastSpace) : cut;
  return `${trimmed.trim()}…`;
}

export function createAgentConversation(title = 'Nova conversa'): AgentConversation {
  const now = new Date().toISOString();
  return {
    id: makeId('conv'),
    title: title.trim().slice(0, 48) || 'Nova conversa',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export function createDefaultAgentSession(): AgentSessionData {
  const initial = createAgentConversation('Conversa inicial');
  return {
    activeConversationId: initial.id,
    conversations: [initial],
  };
}

export function validateAgentAction(raw: unknown): AgentAction | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const type = obj.type;

  if (type === 'set_bpm') {
    const bpm = Math.round(clamp(Number(obj.bpm) || 120, 40, 240));
    return {
      type: 'set_bpm',
      bpm,
      label: typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Ajustar BPM para ${bpm}`,
    };
  }

  if (type === 'set_swing') {
    const swing = Number(clamp(Number(obj.swing) || 0, 0, 0.65).toFixed(2));
    const pct = Math.round((swing / 0.65) * 100);
    return {
      type: 'set_swing',
      swing,
      label: typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Ajustar Swing para ${pct}%`,
    };
  }

  if (type === 'add_channel') {
    const kind = typeof obj.kind === 'string' && ALLOWED_INSTRUMENT_KINDS.has(obj.kind as InstrumentKind)
      ? (obj.kind as InstrumentKind)
      : 'synth_lead';
    const name = typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 32)
      : 'Novo Canal';
    return {
      type: 'add_channel',
      name,
      kind,
      label: typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Adicionar canal "${name}"`,
    };
  }

  if (type === 'set_step_pattern' && Array.isArray(obj.steps)) {
    const channelName = typeof obj.channelName === 'string' && obj.channelName.trim()
      ? obj.channelName.trim().slice(0, 40)
      : '';
    if (!channelName) return undefined;
    const steps = obj.steps
      .slice(0, 64)
      .map((v) => Number(clamp(Number(v) || 0, 0, 1).toFixed(2)));
    if (steps.length === 0) return undefined;
    const activeCount = steps.filter((v) => v > 0).length;
    return {
      type: 'set_step_pattern',
      channelName,
      steps,
      label: typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Aplicar ${activeCount} steps em ${channelName}`,
    };
  }

  if (type === 'compose_notes' && Array.isArray(obj.notes)) {
    const notes = obj.notes
      .slice(0, 96)
      .map((n) => {
        if (!n || typeof n !== 'object') return null;
        const item = n as Record<string, unknown>;
        return {
          midi: Math.round(clamp(Number(item.midi) || 60, 24, 96)),
          startStep: Number(clamp(Number(item.startStep) || 0, 0, 63.75).toFixed(2)),
          durationSteps: Number(clamp(Number(item.durationSteps) || 1, 0.25, 64).toFixed(2)),
          velocity: Number(clamp(Number(item.velocity) || 0.8, 0.1, 1).toFixed(2)),
        };
      })
      .filter((n): n is NonNullable<typeof n> => n !== null);

    if (notes.length === 0) return undefined;
    const channelName = typeof obj.channelName === 'string' && obj.channelName.trim()
      ? obj.channelName.trim().slice(0, 40)
      : undefined;
    const summary = typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 120)
      : `${notes.length} notas compostas`;
    return {
      type: 'compose_notes',
      summary,
      ...(channelName ? { channelName } : {}),
      notes,
      label: typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Inserir ${notes.length} notas no Piano Roll`,
    };
  }

  return undefined;
}

export function validateAgentActions(raw: unknown): AgentAction[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 10)
    .map((item) => validateAgentAction(item))
    .filter((a): a is AgentAction => Boolean(a));
}

export function sanitizeAgentSession(raw: unknown): AgentSessionData | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.conversations)) return null;

  const conversations: AgentConversation[] = obj.conversations
    .slice(0, 25)
    .map((c, cIdx) => {
      if (!c || typeof c !== 'object') return null;
      const conv = c as Record<string, unknown>;
      const id = typeof conv.id === 'string' && conv.id.trim() ? conv.id.trim().slice(0, 48) : `conv_${cIdx + 1}`;
      const title = typeof conv.title === 'string' && conv.title.trim()
        ? conv.title.trim().slice(0, 48)
        : 'Conversa';
      const now = new Date().toISOString();
      const createdAt = typeof conv.createdAt === 'string' ? conv.createdAt : now;
      const updatedAt = typeof conv.updatedAt === 'string' ? conv.updatedAt : createdAt;

      const messages: AgentMessage[] = Array.isArray(conv.messages)
        ? conv.messages
            .slice(-60)
            .map((m, mIdx) => {
              if (!m || typeof m !== 'object') return null;
              const msg = m as Record<string, unknown>;
              const role = msg.role === 'user' || msg.role === 'assistant' ? msg.role : null;
              const content = typeof msg.content === 'string' ? msg.content.slice(0, 4000) : '';
              if (!role || !content) return null;
              const action = validateAgentAction(msg.action);
              const actions = validateAgentActions(msg.actions);
              const sources = sanitizeSources(msg.sources);
              const attachments = sanitizeAttachmentMetaList(msg.attachments);
              const thinking = typeof msg.thinking === 'string' && msg.thinking.trim()
                ? msg.thinking.trim().slice(0, 600)
                : undefined;
              const toolsUsed = Array.isArray(msg.toolsUsed)
                ? msg.toolsUsed.slice(0, 12).map((t) => String(t).slice(0, 40))
                : undefined;
              const appliedActionIndexes = Array.isArray(msg.appliedActionIndexes)
                ? msg.appliedActionIndexes
                    .map((n) => Math.round(Number(n)))
                    .filter((n) => Number.isFinite(n) && n >= 0 && n < 20)
                : undefined;

              return {
                id: typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim().slice(0, 48) : `msg_${cIdx}_${mIdx}`,
                role,
                content,
                createdAt: typeof msg.createdAt === 'string' ? msg.createdAt : updatedAt,
                ...(thinking ? { thinking } : {}),
                ...(toolsUsed && toolsUsed.length > 0 ? { toolsUsed } : {}),
                ...(sources.length > 0 ? { sources } : {}),
                ...(attachments.length > 0 ? { attachments } : {}),
                ...(action ? { action, actionApplied: Boolean(msg.actionApplied) } : {}),
                ...(actions.length > 0
                  ? { actions, ...(appliedActionIndexes ? { appliedActionIndexes } : {}) }
                  : {}),
              };
            })
            .filter((m): m is AgentMessage => m !== null)
        : [];

      return { id, title, createdAt, updatedAt, messages };
    })
    .filter((c): c is AgentConversation => c !== null);

  if (conversations.length === 0) {
    return createDefaultAgentSession();
  }

  const activeConversationId =
    typeof obj.activeConversationId === 'string' &&
    conversations.some((c) => c.id === obj.activeConversationId)
      ? obj.activeConversationId
      : conversations[0].id;

  return { activeConversationId, conversations };
}

export function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

// Compact representation to maximize how many messages fit inside cookie header limits
function compactSessionForCookie(data: AgentSessionData) {
  return {
    a: data.activeConversationId,
    c: data.conversations.map((conv) => ({
      i: conv.id,
      t: conv.title,
      ca: conv.createdAt,
      ua: conv.updatedAt,
      m: conv.messages.map((msg) => ({
        i: msg.id,
        r: msg.role === 'user' ? 'u' : 'a',
        x: msg.content,
        t: msg.createdAt,
        ...(msg.thinking ? { th: msg.thinking.slice(0, 320) } : {}),
        ...(msg.toolsUsed?.length ? { tu: msg.toolsUsed } : {}),
        ...(msg.sources?.length ? { sr: msg.sources } : {}),
        ...(msg.attachments?.length ? { at: msg.attachments } : {}),
        ...(msg.action ? { k: msg.action, p: msg.actionApplied ? 1 : 0 } : {}),
        ...(msg.actions?.length
          ? { ks: msg.actions, pa: msg.appliedActionIndexes ?? [] }
          : {}),
      })),
    })),
  };
}

function expandSessionFromCookie(compact: unknown): AgentSessionData | null {
  if (!compact || typeof compact !== 'object') return null;
  const obj = compact as Record<string, unknown>;
  if (Array.isArray(obj.conversations)) {
    return sanitizeAgentSession(compact);
  }
  if (!Array.isArray(obj.c)) return null;
  const expanded = {
    activeConversationId: obj.a,
    conversations: obj.c.map((rawConv) => {
      const c = (rawConv && typeof rawConv === 'object' ? rawConv : {}) as Record<string, unknown>;
      return {
        id: c.i,
        title: c.t,
        createdAt: c.ca,
        updatedAt: c.ua,
        messages: Array.isArray(c.m)
          ? c.m.map((rawMsg) => {
              const m = (rawMsg && typeof rawMsg === 'object' ? rawMsg : {}) as Record<string, unknown>;
              return {
                id: m.i,
                role: m.r === 'u' ? 'user' : m.r === 'a' ? 'assistant' : m.r,
                content: m.x,
                createdAt: m.t,
                thinking: m.th,
                toolsUsed: m.tu,
                sources: m.sr,
                attachments: m.at,
                action: m.k,
                actionApplied: Boolean(m.p),
                actions: m.ks,
                appliedActionIndexes: m.pa,
              };
            })
          : [],
      };
    }),
  };
  return sanitizeAgentSession(expanded);
}

export function serializeAgentSessionToCookies(
  data: AgentSessionData,
  maxChunks = AGENT_COOKIE_MAX_CHUNKS,
  maxChunkSize = AGENT_COOKIE_MAX_CHUNK_SIZE
): CookieWritePlan {
  const maxTotal = maxChunks * maxChunkSize;
  let working: AgentSessionData = {
    activeConversationId: data.activeConversationId,
    conversations: data.conversations.map((c) => ({
      ...c,
      messages: c.messages.map((m) => ({ ...m })),
    })),
  };

  let encoded = encodeBase64Url(JSON.stringify(compactSessionForCookie(working)));
  let trimmed = false;

  // Step 1: Drop optional thinking summaries first (never alters visible chat text)
  if (encoded.length > maxTotal) {
    trimmed = true;
    for (const conv of working.conversations) {
      for (const m of conv.messages) {
        delete m.thinking;
      }
    }
    encoded = encodeBase64Url(JSON.stringify(compactSessionForCookie(working)));
  }

  // Step 2: Drop bulky action payloads from older messages
  if (encoded.length > maxTotal) {
    for (const conv of working.conversations) {
      for (let i = 0; i < conv.messages.length - 1; i += 1) {
        if (conv.messages[i].action?.type === 'compose_notes' || conv.messages[i].action?.type === 'set_step_pattern') {
          delete conv.messages[i].action;
        }
        if (conv.messages[i].actions?.length) {
          delete conv.messages[i].actions;
        }
      }
    }
    encoded = encodeBase64Url(JSON.stringify(compactSessionForCookie(working)));
  }

  // Step 3: Trim oldest messages from non-active conversations, then active conversation
  let guard = 0;
  while (encoded.length > maxTotal && guard < 200) {
    guard += 1;
    const otherWithMsgs = working.conversations
      .filter((c) => c.id !== working.activeConversationId && c.messages.length > 0)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];

    if (otherWithMsgs) {
      otherWithMsgs.messages.shift();
    } else {
      const active = working.conversations.find((c) => c.id === working.activeConversationId);
      if (active && active.messages.length > 1) {
        active.messages.shift();
      } else if (working.conversations.length > 1) {
        const idx = working.conversations.findIndex((c) => c.id !== working.activeConversationId);
        if (idx >= 0) working.conversations.splice(idx, 1);
      } else {
        const msg = active?.messages[0];
        if (msg && msg.content.length > 120) {
          msg.content = `${msg.content.slice(0, Math.floor(msg.content.length * 0.7))}…`;
        } else {
          break;
        }
      }
    }
    encoded = encodeBase64Url(JSON.stringify(compactSessionForCookie(working)));
  }

  const chunks: Array<{ name: string; value: string }> = [];
  for (let i = 0; i < encoded.length && chunks.length < maxChunks; i += maxChunkSize) {
    chunks.push({
      name: `${AGENT_COOKIE_CHUNK_PREFIX}${chunks.length}`,
      value: encoded.slice(i, i + maxChunkSize),
    });
  }

  return {
    chunks,
    chunkCount: chunks.length,
    trimmed,
  };
}

export function parseCookieHeader(cookieHeader: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (name) map[name] = value;
  }
  return map;
}

export function deserializeAgentSessionFromCookieHeader(cookieHeader: string): AgentSessionData | null {
  try {
    const map = parseCookieHeader(cookieHeader);
    const metaRaw = map[AGENT_COOKIE_META];
    if (!metaRaw) return null;
    const chunkCount = Number(metaRaw);
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > AGENT_COOKIE_MAX_CHUNKS) {
      return null;
    }
    let combined = '';
    for (let i = 0; i < chunkCount; i += 1) {
      const piece = map[`${AGENT_COOKIE_CHUNK_PREFIX}${i}`];
      if (!piece) return null;
      combined += piece;
    }
    const json = decodeBase64Url(combined);
    const parsed = JSON.parse(json) as unknown;
    return expandSessionFromCookie(parsed);
  } catch {
    return null;
  }
}

function getCookieAttributes(): string {
  const base = `Path=/; Max-Age=${AGENT_COOKIE_MAX_AGE_SEC}`;
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    return `${base}; SameSite=None; Secure; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

function getCookieExpireAttributes(): string {
  const base = 'Path=/; Max-Age=0';
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    return `${base}; SameSite=None; Secure; Partitioned`;
  }
  return `${base}; SameSite=Lax`;
}

export function loadAgentSessionFromCookies(): AgentSessionData {
  if (typeof document === 'undefined') return createDefaultAgentSession();
  const parsed = deserializeAgentSessionFromCookieHeader(document.cookie || '');
  return parsed ?? createDefaultAgentSession();
}

export function saveAgentSessionToCookies(data: AgentSessionData): { trimmed: boolean } {
  if (typeof document === 'undefined') return { trimmed: false };
  const plan = serializeAgentSessionToCookies(data);
  const attrs = getCookieAttributes();
  const expireAttrs = getCookieExpireAttributes();

  document.cookie = `${AGENT_COOKIE_META}=${plan.chunkCount}; ${attrs}`;
  for (const chunk of plan.chunks) {
    document.cookie = `${chunk.name}=${chunk.value}; ${attrs}`;
  }
  for (let i = plan.chunkCount; i < AGENT_COOKIE_MAX_CHUNKS; i += 1) {
    document.cookie = `${AGENT_COOKIE_CHUNK_PREFIX}${i}=; ${expireAttrs}`;
  }
  return { trimmed: plan.trimmed };
}

export function clearAgentSessionCookies(): void {
  if (typeof document === 'undefined') return;
  const expireAttrs = getCookieExpireAttributes();
  document.cookie = `${AGENT_COOKIE_META}=; ${expireAttrs}`;
  for (let i = 0; i < AGENT_COOKIE_MAX_CHUNKS; i += 1) {
    document.cookie = `${AGENT_COOKIE_CHUNK_PREFIX}${i}=; ${expireAttrs}`;
  }
}
