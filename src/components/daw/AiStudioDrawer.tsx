import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Bot,
  Brain,
  Check,
  CheckCheck,
  ChevronDown,
  Download,
  Edit3,
  Eraser,
  ExternalLink,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Music,
  Paperclip,
  Piano,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { StudioAudioEngine } from '../../audio/engine';
import { getSupabaseClient } from '../../lib/supabase/client';
import { generateLocalAudioLoop } from '../../audio/localLoopGenerator';
import { makeId } from '../../utils/music';
import type { AudioAsset, Channel } from '../../types/daw';
import {
  createAgentConversation,
  deriveConversationTitle,
  isSafeHttpUrl,
  loadAgentSessionFromCookies,
  sanitizeSources,
  saveAgentSessionToCookies,
  validateAgentAction,
  validateAgentActions,
  type AgentAction,
  type AgentAttachmentMeta,
  type AgentConversation,
  type AgentMessage,
  type AgentSessionData,
  type AgentThinkingLevel,
} from '../../utils/agentCookieStore';

interface AiStudioDrawerProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
}

interface PendingAttachment extends AgentAttachmentMeta {
  id: string;
  dataBase64?: string;
  textContent?: string;
  previewUrl?: string;
}

const MAX_ATTACHMENTS = 4;
const MAX_BINARY_BYTES = 2_800_000; // ~2.8 MB binary keeps base64 safely under Vercel 4.5 MB request cap
const MAX_TEXT_CHARS = 24_000;

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'json', 'csv', 'tsv', 'xml', 'svg', 'html', 'htm', 'css',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java',
  'c', 'cpp', 'h', 'sh', 'sql', 'yaml', 'yml', 'toml', 'ini', 'env', 'log',
  'srt', 'lrc', 'forja',
]);

function classifyAttachment(file: File): AgentAttachmentMeta['kind'] {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'image/svg+xml' ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    return 'text';
  }
  return 'file';
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Falha ao ler arquivo.'));
    reader.readAsDataURL(file);
  });
}

function findChannelByName(channels: Channel[], targetName?: string): Channel | undefined {
  if (!targetName) return undefined;
  const target = targetName.trim().toLowerCase();
  if (!target) return undefined;
  return (
    channels.find((c) => c.name.toLowerCase() === target) ??
    channels.find((c) => c.name.toLowerCase().includes(target) || target.includes(c.name.toLowerCase()))
  );
}

// Pure React JSX formatter for **bold** and `code` (zero HTML injection / no dangerouslySetInnerHTML)
function renderFormattedText(text: string): React.ReactNode {
  const tokens = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return tokens.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-[#11151b] px-1 py-0.5 font-mono text-[11px] text-amber-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const TOOL_LABELS: Record<string, string> = {
  set_bpm: 'BPM',
  set_swing: 'Swing',
  add_channel: 'Novo canal',
  set_step_pattern: 'Step Sequencer',
  compose_notes: 'Piano Roll',
  google_search: 'Busca Web',
  url_context: 'Link Web',
};

const THINKING_OPTIONS: Array<{ value: AgentThinkingLevel; label: string }> = [
  { value: 'minimal', label: 'Mínimo' },
  { value: 'low', label: 'Baixo' },
  { value: 'medium', label: 'Médio' },
  { value: 'high', label: 'Alto' },
];

const CHAT_SUGGESTIONS = [
  'Me dá um beat de trap brasileiro completo',
  'Dá 3 dicas rápidas para deixar o kick e o baixo 808 com mais peso',
  'Adiciona um canal de Lead Saw/Square para a melodia',
  'Cria uma progressão curta no canal selecionado',
];

const COMPOSE_PRESETS = [
  'Progressão de acordes trap sombria em Ré menor',
  'Linha de baixo house groove 124 BPM em Lá menor',
  'Melodia de sintetizador synthwave nostálgica',
  'Acordes lo-fi jazz com sétimas suaves',
];

const MUSIC_PRESETS = [
  'Loop de guitarra lo-fi suave com textura de vinil',
  'Pad atmosférico cinematográfico escuro',
  'Base funk carioca instrumental com graves fortes',
  'Arpejo synthwave retro anos 80 enérgico',
];

async function parseApiResponse(res: Response): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; error?: string }> {
  const raw = await res.text();
  let parsed: Record<string, unknown> = {};
  if (raw) {
    try {
      const json = JSON.parse(raw);
      if (json && typeof json === 'object') parsed = json as Record<string, unknown>;
    } catch {
      const snippet = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
      return {
        ok: false,
        status: res.status,
        data: {},
        error: snippet
          ? `Erro do servidor (${res.status}): ${snippet}`
          : `O servidor respondeu com erro (${res.status}).`,
      };
    }
  }
  if (!res.ok) {
    const msg = typeof parsed.error === 'string' && parsed.error.trim()
      ? parsed.error.trim()
      : `Erro do servidor (${res.status}).`;
    return { ok: false, status: res.status, data: parsed, error: msg };
  }
  return { ok: true, status: res.status, data: parsed };
}

export const AiStudioDrawer: React.FC<AiStudioDrawerProps> = ({ engineRef }) => {
  const aiDrawerOpen = useDawStore((s) => s.aiDrawerOpen);
  const setAiDrawerOpen = useDawStore((s) => s.setAiDrawerOpen);
  const project = useDawStore((s) => s.project);
  const activePatternId = useDawStore((s) => s.activePatternId);
  const selectedChannelId = useDawStore((s) => s.selectedChannelId);
  const replaceChannelNotes = useDawStore((s) => s.replaceChannelNotes);
  const setChannelSteps = useDawStore((s) => s.setChannelSteps);
  const addChannel = useDawStore((s) => s.addChannel);
  const setBpm = useDawStore((s) => s.setBpm);
  const setSwing = useDawStore((s) => s.setSwing);
  const addAsset = useDawStore((s) => s.addAsset);
  const addPlaylistClip = useDawStore((s) => s.addPlaylistClip);
  const setActiveView = useDawStore((s) => s.setActiveView);
  const setToast = useDawStore((s) => s.setToast);

  const [tab, setTab] = useState<'chat' | 'compose' | 'music'>('chat');

  // Cookie-persisted AI Agent conversations
  const [agentSession, setAgentSession] = useState<AgentSessionData>(() =>
    loadAgentSessionFromCookies()
  );
  const [conversationsOpen, setConversationsOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [renamingConvId, setRenamingConvId] = useState<string | null>(null);
  const [convTitleDraft, setConvTitleDraft] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<AgentThinkingLevel>('low');
  const [useTools, setUseTools] = useState(true);
  const [useWebSearch, setUseWebSearch] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({});
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlsRef = useRef<string[]>([]);

  // Compose & Audio generator state
  const [composePrompt, setComposePrompt] = useState('');
  const [musicPrompt, setMusicPrompt] = useState('');
  const [genre, setGenre] = useState('Trap / Eletrônico');
  const [musicalKey, setMusicalKey] = useState('Dm');
  const [musicType, setMusicType] = useState<'clip' | 'track'>('clip');
  const [audioEngineMode, setAudioEngineMode] = useState<'local' | 'lyria'>('local');
  const [localBars, setLocalBars] = useState<4 | 8>(4);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<string | null>(null);
  const [generatedAsset, setGeneratedAsset] = useState<AudioAsset | null>(null);

  const activeConversation: AgentConversation =
    agentSession.conversations.find((c) => c.id === agentSession.activeConversationId) ??
    agentSession.conversations[0];

  const updateAgentSession = (updater: (prev: AgentSessionData) => AgentSessionData) => {
    setAgentSession((prev) => {
      const next = updater(prev);
      saveAgentSessionToCookies(next);
      return next;
    });
  };

  // Reload cookie session whenever drawer opens (ensures sync across tabs)
  useEffect(() => {
    if (aiDrawerOpen) {
      setAgentSession(loadAgentSessionFromCookies());
    }
  }, [aiDrawerOpen]);

  useEffect(() => {
    if (aiDrawerOpen && tab === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [aiDrawerOpen, tab, activeConversation?.messages.length, chatLoading]);

  useEffect(() => {
    return () => {
      for (const url of previewUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      previewUrlsRef.current = [];
    };
  }, []);

  if (!aiDrawerOpen) return null;

  const pattern = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];
  const channel = project.channels.find((c) => c.id === selectedChannelId) ?? project.channels[0];

  const getAuthHeader = async (): Promise<Record<string, string>> => {
    const supabase = getSupabaseClient();
    if (!supabase) return {};
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  // Conversation CRUD handlers (persisted immediately to cookies)
  const handleNewConversation = () => {
    const created = createAgentConversation('Nova conversa');
    updateAgentSession((prev) => ({
      activeConversationId: created.id,
      conversations: [created, ...prev.conversations].slice(0, 25),
    }));
    setChatError(null);
    setChatInput('');
    setRenamingConvId(null);
    setConversationsOpen(false);
  };

  const handleSelectConversation = (id: string) => {
    updateAgentSession((prev) => ({
      ...prev,
      activeConversationId: id,
    }));
    setChatError(null);
    setRenamingConvId(null);
    setConversationsOpen(false);
  };

  const handleStartRename = (conv: AgentConversation) => {
    setRenamingConvId(conv.id);
    setConvTitleDraft(conv.title);
  };

  const handleCommitRename = (convId: string) => {
    const nextTitle = convTitleDraft.trim().slice(0, 48);
    if (nextTitle) {
      updateAgentSession((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === convId
            ? { ...c, title: nextTitle, updatedAt: new Date().toISOString() }
            : c
        ),
      }));
    }
    setRenamingConvId(null);
  };

  const handleDeleteConversation = (convId: string) => {
    updateAgentSession((prev) => {
      const remaining = prev.conversations.filter((c) => c.id !== convId);
      if (remaining.length === 0) {
        const fresh = createAgentConversation('Nova conversa');
        return {
          activeConversationId: fresh.id,
          conversations: [fresh],
        };
      }
      const nextActiveId =
        prev.activeConversationId === convId ? remaining[0].id : prev.activeConversationId;
      return {
        activeConversationId: nextActiveId,
        conversations: remaining,
      };
    });
    setChatError(null);
    setRenamingConvId(null);
    setToast('Conversa removida.', 'info');
  };

  const handleClearMessages = (convId: string) => {
    updateAgentSession((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === convId
          ? { ...c, messages: [], updatedAt: new Date().toISOString() }
          : c
      ),
    }));
    setChatError(null);
    setToast('Mensagens limpas.', 'info');
  };

  const revokePreviewUrl = (url?: string) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    previewUrlsRef.current = previewUrlsRef.current.filter((u) => u !== url);
  };

  const clearPendingAttachments = () => {
    setPendingAttachments((prev) => {
      for (const item of prev) revokePreviewUrl(item.previewUrl);
      return [];
    });
  };

  const removePendingAttachment = (id: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) revokePreviewUrl(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  const readFilesIntoPending = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const slotsLeft = MAX_ATTACHMENTS - pendingAttachments.length;
    if (slotsLeft <= 0) {
      setChatError(`Limite de ${MAX_ATTACHMENTS} arquivos por mensagem.`);
      return;
    }

    const toProcess = incoming.slice(0, slotsLeft);
    if (incoming.length > slotsLeft) {
      setChatError(`Apenas os primeiros ${slotsLeft} arquivo(s) foram anexados (máx. ${MAX_ATTACHMENTS}).`);
    } else {
      setChatError(null);
    }

    const added: PendingAttachment[] = [];

    for (const file of toProcess) {
      const kind = classifyAttachment(file);
      const mimeType = file.type || (kind === 'text' ? 'text/plain' : 'application/octet-stream');
      const baseMeta: PendingAttachment = {
        id: makeId('att'),
        name: file.name.slice(0, 80) || 'arquivo',
        mimeType: mimeType.slice(0, 80),
        size: file.size,
        kind,
      };

      try {
        if (kind === 'text') {
          const text = await file.text();
          added.push({ ...baseMeta, textContent: text.slice(0, MAX_TEXT_CHARS) });
        } else if (kind === 'image' || kind === 'audio' || kind === 'video' || kind === 'pdf') {
          if (file.size > MAX_BINARY_BYTES) {
            setChatError(`"${file.name}" excede o limite de 2,8 MB para envio inline.`);
            continue;
          }
          const dataBase64 = await fileToBase64(file);
          let previewUrl: string | undefined;
          if (kind === 'image') {
            previewUrl = URL.createObjectURL(file);
            previewUrlsRef.current.push(previewUrl);
          }
          added.push({ ...baseMeta, dataBase64, previewUrl });
        } else {
          // Arbitrary binary format (e.g. .zip, .mid, .flp, .als): send metadata safely
          added.push(baseMeta);
        }
      } catch {
        setChatError(`Não foi possível ler o arquivo "${file.name}".`);
      }
    }

    if (added.length > 0) {
      setPendingAttachments((prev) => [...prev, ...added].slice(0, MAX_ATTACHMENTS));
    }
  };

  const renderAttachmentIcon = (kind: AgentAttachmentMeta['kind'], className = 'h-3 w-3') => {
    if (kind === 'image') return <ImageIcon className={className} />;
    if (kind === 'audio') return <AudioLines className={className} />;
    if (kind === 'video') return <Film className={className} />;
    if (kind === 'pdf' || kind === 'text') return <FileText className={className} />;
    return <Paperclip className={className} />;
  };

  const getMessageActions = (msg: AgentMessage): AgentAction[] => {
    if (msg.actions && msg.actions.length > 0) return msg.actions;
    if (msg.action) return [msg.action];
    return [];
  };

  const isActionApplied = (msg: AgentMessage, idx: number): boolean => {
    if (msg.actions && msg.actions.length > 0) {
      return Boolean(msg.appliedActionIndexes?.includes(idx));
    }
    return Boolean(msg.actionApplied);
  };

  const applySingleActionToDaw = (action: AgentAction): string => {
    const state = useDawStore.getState();
    const freshProject = state.project;
    const freshPattern =
      freshProject.patterns.find((p) => p.id === state.activePatternId) ?? freshProject.patterns[0];
    const selectedCh =
      freshProject.channels.find((c) => c.id === state.selectedChannelId) ?? freshProject.channels[0];

    if (action.type === 'set_bpm') {
      setBpm(action.bpm);
      return `BPM → ${action.bpm}`;
    }
    if (action.type === 'set_swing') {
      setSwing(action.swing);
      const pct = Math.round((action.swing / 0.65) * 100);
      return `Swing → ${pct}%`;
    }
    if (action.type === 'add_channel') {
      addChannel({ name: action.name, kind: action.kind });
      return `Canal "${action.name}"`;
    }
    if (action.type === 'set_step_pattern') {
      const target = findChannelByName(freshProject.channels, action.channelName);
      if (target && freshPattern) {
        setChannelSteps(freshPattern.id, target.id, action.steps);
        return `Steps em ${target.name}`;
      }
      return `Canal "${action.channelName}" não encontrado`;
    }
    if (action.type === 'compose_notes') {
      const target = findChannelByName(freshProject.channels, action.channelName) ?? selectedCh;
      if (target && freshPattern) {
        replaceChannelNotes(freshPattern.id, target.id, action.notes);
        return `${action.notes.length} notas em ${target.name}`;
      }
    }
    return action.label;
  };

  const handleApplyAgentAction = (
    convId: string,
    msgId: string,
    action: AgentAction,
    actionIndex: number,
    isArrayMode: boolean
  ) => {
    const statusText = applySingleActionToDaw(action);
    if (action.type === 'compose_notes') setActiveView('pianoroll');
    if (action.type === 'add_channel' || action.type === 'set_step_pattern') setActiveView('rack');
    setToast(statusText.includes('não encontrado') ? statusText : `Aplicado: ${statusText}`, statusText.includes('não encontrado') ? 'info' : 'success');

    updateAgentSession((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === convId
          ? {
              ...c,
              updatedAt: new Date().toISOString(),
              messages: c.messages.map((m) => {
                if (m.id !== msgId) return m;
                if (isArrayMode) {
                  const prevApplied = m.appliedActionIndexes ?? [];
                  const nextApplied = prevApplied.includes(actionIndex)
                    ? prevApplied
                    : [...prevApplied, actionIndex];
                  return { ...m, appliedActionIndexes: nextApplied };
                }
                return { ...m, actionApplied: true };
              }),
            }
          : c
      ),
    }));
  };

  const handleApplyAllActions = (convId: string, msg: AgentMessage) => {
    const list = getMessageActions(msg);
    if (list.length === 0) return;

    const alreadyApplied = new Set(msg.appliedActionIndexes ?? []);
    const appliedIndexes: number[] = [];
    let hasRackChange = false;
    let hasNotesOnly = false;
    let appliedCount = 0;

    // Apply add_channel first so subsequent step/note actions can target newly created channels
    const ordered = list
      .map((action, idx) => ({ action, idx }))
      .sort((a, b) => (a.action.type === 'add_channel' ? -1 : b.action.type === 'add_channel' ? 1 : 0));

    for (const { action, idx } of ordered) {
      if (alreadyApplied.has(idx)) {
        appliedIndexes.push(idx);
        continue;
      }
      applySingleActionToDaw(action);
      appliedIndexes.push(idx);
      appliedCount += 1;
      if (action.type === 'set_step_pattern' || action.type === 'add_channel') hasRackChange = true;
      if (action.type === 'compose_notes') hasNotesOnly = true;
    }

    if (hasRackChange) setActiveView('rack');
    else if (hasNotesOnly) setActiveView('pianoroll');

    setToast(`${appliedCount} alteração(ões) aplicada(s) no projeto!`, 'success');

    updateAgentSession((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === convId
          ? {
              ...c,
              updatedAt: new Date().toISOString(),
              messages: c.messages.map((m) =>
                m.id === msg.id
                  ? {
                      ...m,
                      appliedActionIndexes: Array.from(new Set(appliedIndexes)),
                      ...(m.action ? { actionApplied: true } : {}),
                    }
                  : m
              ),
            }
          : c
      ),
    }));
  };

  const toggleThinking = (msgId: string) => {
    setExpandedThinkingIds((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const sendChatMessage = async (textOverride?: string) => {
    const rawText = (textOverride ?? chatInput).trim();
    const currentAttachments = textOverride ? [] : pendingAttachments;
    if ((!rawText && currentAttachments.length === 0) || chatLoading) return;

    const content = rawText || 'Analise os arquivos anexados.';
    const convId = activeConversation.id;
    const isFirstUserMessage = activeConversation.messages.length === 0;
    const now = new Date().toISOString();
    const attachmentMeta: AgentAttachmentMeta[] = currentAttachments.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      size: a.size,
      kind: a.kind,
    }));

    const userMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'user',
      content: content.slice(0, 1200),
      createdAt: now,
      ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {}),
    };

    const nextHistory = [...activeConversation.messages, userMsg];

    updateAgentSession((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === convId
          ? {
              ...c,
              title: isFirstUserMessage && (c.title === 'Nova conversa' || c.title === 'Conversa inicial')
                ? deriveConversationTitle(content)
                : c.title,
              updatedAt: now,
              messages: [...c.messages, userMsg],
            }
          : c
      ),
    }));

    const payloadAttachments = currentAttachments.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      size: a.size,
      ...(a.dataBase64 ? { dataBase64: a.dataBase64 } : {}),
      ...(a.textContent ? { textContent: a.textContent } : {}),
    }));

    if (!textOverride) {
      setChatInput('');
      clearPendingAttachments();
    }
    setChatError(null);
    setChatLoading(true);

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 90_000);

    try {
      const authHeader = await getAuthHeader();
      const res = await fetch('/api/ai/agent-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader },
        signal: controller.signal,
        body: JSON.stringify({
          messages: nextHistory.slice(-16).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          attachments: payloadAttachments,
          thinkingLevel,
          useTools,
          useWebSearch,
          projectContext: {
            title: project.title,
            bpm: project.bpm,
            swing: project.swing,
            activePatternName: pattern.name,
            lengthSteps: pattern.lengthSteps,
            selectedChannelName: channel.name,
            selectedChannelKind: channel.kind,
            channels: project.channels.map((c) => c.name),
            playlistClipCount: project.playlistClips.length,
          },
        }),
      });
      const result = await parseApiResponse(res);
      if (!result.ok) {
        setChatError(result.error || 'Falha ao conversar com o AI Agent.');
        return;
      }

      const data = result.data;
      const validatedActions = validateAgentActions(data.actions);
      const validatedSingle = validateAgentAction(data.action);
      const sources = sanitizeSources(data.sources);
      const thinking = typeof data.thinking === 'string' && data.thinking.trim()
        ? data.thinking.trim().slice(0, 1200)
        : undefined;
      const toolsUsed = Array.isArray(data.toolsUsed)
        ? data.toolsUsed.slice(0, 12).map((t) => String(t).slice(0, 40))
        : undefined;

      const replyMsg: AgentMessage = {
        id: makeId('msg'),
        role: 'assistant',
        content: String(data.reply || '').trim(),
        createdAt: new Date().toISOString(),
        ...(thinking ? { thinking } : {}),
        ...(toolsUsed && toolsUsed.length > 0 ? { toolsUsed } : {}),
        ...(sources.length > 0 ? { sources } : {}),
        ...(validatedActions.length > 0
          ? { actions: validatedActions, appliedActionIndexes: [] }
          : validatedSingle
            ? { action: validatedSingle, actionApplied: false }
            : {}),
      };

      updateAgentSession((prev) => ({
        ...prev,
        conversations: prev.conversations.map((c) =>
          c.id === convId
            ? {
                ...c,
                updatedAt: replyMsg.createdAt,
                messages: [...c.messages, replyMsg],
              }
            : c
        ),
      }));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setChatError('A resposta do AI Agent demorou demais. Tente novamente.');
      } else {
        setChatError('Não foi possível conectar ao servidor do AI Agent.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      setChatLoading(false);
    }
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendChatMessage();
  };

  const handleTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      void readFilesIntoPending(items);
    }
  };

  const handleCompose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!composePrompt.trim()) {
      setErrorMsg('Descreva a progressão, melodia ou linha de baixo desejada.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setLastSummary(null);
    try {
      const authHeader = await getAuthHeader();
      const res = await fetch('/api/ai/compose-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader },
        body: JSON.stringify({
          prompt: composePrompt.trim(),
          bpm: project.bpm,
          lengthSteps: pattern.lengthSteps,
          channelName: channel.name,
          instrumentKind: channel.kind,
          musicalKey: musicalKey.trim(),
        }),
      });
      const result = await parseApiResponse(res);
      if (!result.ok) {
        setErrorMsg(result.error || 'Falha ao compor notas.');
        return;
      }
      const notes = Array.isArray(result.data.notes) ? result.data.notes : [];
      replaceChannelNotes(pattern.id, channel.id, notes as Parameters<typeof replaceChannelNotes>[2]);
      setLastSummary(
        typeof result.data.summary === 'string'
          ? result.data.summary
          : `${notes.length} notas inseridas em ${channel.name}.`
      );
      setActiveView('pianoroll');
      setToast(`Notas inseridas em ${channel.name}!`, 'success');
    } catch {
      setErrorMsg('Não foi possível conectar ao servidor de IA.');
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateMusic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!musicPrompt.trim() && audioEngineMode === 'lyria') {
      setErrorMsg('Descreva o loop ou faixa musical desejada.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setGeneratedAsset(null);
    setLastSummary(null);

    if (audioEngineMode === 'local') {
      try {
        const res = await generateLocalAudioLoop({
          prompt: musicPrompt.trim() || genre,
          genre: genre.trim(),
          musicalKey: musicalKey.trim() || 'Dm',
          bpm: project.bpm,
          bars: localBars,
        });
        const assetId = makeId('loc');
        const asset: AudioAsset = {
          id: assetId,
          name: res.name,
          source: 'gemini_ai',
          url: res.url,
          mimeType: 'audio/wav',
          durationSec: res.durationSec,
          bpm: project.bpm,
          promptUsed: musicPrompt.trim() || genre,
          createdAt: new Date().toISOString(),
        };
        addAsset(asset);
        setGeneratedAsset(asset);
        setLastSummary(res.summary);
        if (engineRef.current) {
          void engineRef.current.loadAudioBuffer(assetId, res.blob).catch(() => undefined);
        }
        setToast('Loop .wav gerado localmente e pronto na biblioteca.', 'success');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Erro ao renderizar loop local.');
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      const authHeader = await getAuthHeader();
      const res = await fetch('/api/ai/generate-music', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader },
        body: JSON.stringify({
          prompt: musicPrompt.trim(),
          genre: genre.trim(),
          musicalKey: musicalKey.trim(),
          bpm: project.bpm,
          type: musicType,
        }),
      });
      const result = await parseApiResponse(res);
      if (!result.ok) {
        setErrorMsg(result.error || 'Falha ao gerar áudio com Lyria.');
        return;
      }
      const data = result.data;
      const asset: AudioAsset = {
        id: String(data.id ?? makeId('lyria')),
        name: String(data.name ?? 'Loop IA.mp3'),
        source: 'gemini_ai',
        url: typeof data.url === 'string' ? data.url : undefined,
        storagePath: typeof data.storagePath === 'string' ? data.storagePath : undefined,
        mimeType: String(data.mimeType ?? 'audio/mpeg'),
        durationSec: Number(data.durationSec) || 30,
        bpm: Number(data.bpm) || project.bpm,
        promptUsed: typeof data.promptUsed === 'string' ? data.promptUsed : musicPrompt.trim(),
        createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
      };
      addAsset(asset);
      setGeneratedAsset(asset);
      if (engineRef.current && asset.url) {
        void engineRef.current.loadAudioBuffer(asset.id, asset.url).catch(() => undefined);
      }
      setToast('Áudio gerado e salvo na pasta "Gerados por IA".', 'success');
    } catch {
      setErrorMsg('Erro de conexão ao gerar música com IA.');
    } finally {
      setLoading(false);
    }
  };

  const sendGeneratedToPlaylist = () => {
    if (!generatedAsset || !generatedAsset.url) return;
    const trk = project.playlistTracks.find((t) => t.id === 'trk_3') ?? project.playlistTracks[0];
    if (!trk) return;
    const barDur = (60 / project.bpm) * project.timeSignature.numerator;
    const bars = Math.max(2, Math.round(generatedAsset.durationSec / barDur));
    addPlaylistClip({
      trackId: trk.id,
      kind: 'audio',
      label: generatedAsset.name.replace(/\.(mp3|wav)$/i, ''),
      color: '#7c3aed',
      startBar: 0,
      durationBars: bars,
      audioAssetId: generatedAsset.id,
      audioUrl: generatedAsset.url,
    });
    setActiveView('playlist');
    setAiDrawerOpen(false);
    setToast('Loop inserido na Playlist.', 'success');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55"
      role="dialog"
      aria-modal="true"
      aria-label="AI Agent"
    >
      <div className="flex h-full w-full max-w-lg flex-col border-l border-[#2e343e] bg-[#161a20] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#262d37] px-4 py-3">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">AI Agent</h2>
          </div>
          <button
            type="button"
            onClick={() => setAiDrawerOpen(false)}
            aria-label="Fechar AI Agent"
            className="rounded p-1 text-[#8e98a8] hover:bg-[#252b34] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-3 gap-1 border-b border-[#262d37] bg-[#121519] p-1.5">
          <button
            type="button"
            onClick={() => {
              setTab('chat');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded py-1.5 text-xs font-medium transition-colors ${
              tab === 'chat'
                ? 'bg-amber-500 text-[#111315]'
                : 'text-[#9aa4b2] hover:bg-[#1e232a] hover:text-white'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>Chat</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('compose');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded py-1.5 text-xs font-medium transition-colors ${
              tab === 'compose'
                ? 'bg-amber-500 text-[#111315]'
                : 'text-[#9aa4b2] hover:bg-[#1e232a] hover:text-white'
            }`}
          >
            <Piano className="h-3.5 w-3.5" />
            <span>Compor Notas</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('music');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-1.5 rounded py-1.5 text-xs font-medium transition-colors ${
              tab === 'music'
                ? 'bg-amber-500 text-[#111315]'
                : 'text-[#9aa4b2] hover:bg-[#1e232a] hover:text-white'
            }`}
          >
            <Music className="h-3.5 w-3.5" />
            <span>Gerar Áudio</span>
          </button>
        </div>

        {tab === 'chat' ? (
          <div className="flex flex-1 flex-col overflow-hidden">
            {/* Conversation Switcher & CRUD Bar */}
            <div className="border-b border-[#252b34] bg-[#14181e] px-3 py-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConversationsOpen((v) => !v)}
                  aria-expanded={conversationsOpen}
                  aria-label="Alternar lista de conversas"
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded border border-[#2d3440] bg-[#1b2027] px-2.5 py-1.5 text-left text-xs text-[#e6e9ee] hover:border-amber-500/45"
                >
                  <span className="truncate font-medium">{activeConversation.title}</span>
                  <span className="flex shrink-0 items-center gap-1 text-[10px] text-[#8e98a8]">
                    <span className="font-mono tabular-nums">
                      {agentSession.conversations.length}
                    </span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${
                        conversationsOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleNewConversation}
                  title="Nova conversa"
                  aria-label="Nova conversa"
                  className="flex h-7 shrink-0 items-center gap-1 rounded bg-amber-500 px-2 text-xs font-semibold text-[#111315] hover:bg-amber-400"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Nova</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleClearMessages(activeConversation.id)}
                  disabled={activeConversation.messages.length === 0}
                  title="Limpar mensagens desta conversa"
                  aria-label="Limpar mensagens"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#2d3440] bg-[#1b2027] text-[#8e98a8] hover:text-white disabled:opacity-40"
                >
                  <Eraser className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => handleDeleteConversation(activeConversation.id)}
                  title="Excluir conversa atual"
                  aria-label="Excluir conversa atual"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#2d3440] bg-[#1b2027] text-[#8e98a8] hover:bg-red-500/20 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Collapsible Conversations List */}
              {conversationsOpen && (
                <div
                  className="mt-2 max-h-52 space-y-1 overflow-y-auto rounded border border-[#2a313c] bg-[#111418] p-1.5"
                  aria-label="Conversas salvas"
                >
                  {agentSession.conversations.map((conv) => {
                    const isActive = conv.id === activeConversation.id;
                    const isRenaming = renamingConvId === conv.id;
                    return (
                      <div
                        key={conv.id}
                        className={`flex items-center gap-1 rounded px-2 py-1.5 text-xs ${
                          isActive
                            ? 'bg-amber-500/15 text-amber-200 border border-amber-500/35'
                            : 'text-[#c5ccd6] border border-transparent hover:bg-[#1c2129]'
                        }`}
                      >
                        {isRenaming ? (
                          <input
                            type="text"
                            autoFocus
                            aria-label="Novo título da conversa"
                            value={convTitleDraft}
                            onChange={(e) => setConvTitleDraft(e.target.value)}
                            onBlur={() => handleCommitRename(conv.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitRename(conv.id);
                              if (e.key === 'Escape') setRenamingConvId(null);
                            }}
                            className="min-w-0 flex-1 rounded border border-amber-500/60 bg-[#0e1115] px-1.5 py-0.5 text-xs text-white outline-none"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSelectConversation(conv.id)}
                            className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                          >
                            <span className="truncate font-medium">{conv.title}</span>
                            <span className="shrink-0 font-mono text-[10px] text-[#7c8798] tabular-nums">
                              {conv.messages.length}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleStartRename(conv)}
                          title="Renomear conversa"
                          aria-label={`Renomear ${conv.title}`}
                          className="rounded p-1 text-[#7c8798] hover:text-amber-300"
                        >
                          <Edit3 className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConversation(conv.id)}
                          title="Excluir conversa"
                          aria-label={`Excluir ${conv.title}`}
                          className="rounded p-1 text-[#7c8798] hover:bg-red-500/20 hover:text-red-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Capabilities Bar: Tools, Web Search & Thinking Level */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252b34] bg-[#12161b] px-3 py-1.5 text-[11px]">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setUseTools((v) => !v)}
                  aria-pressed={useTools}
                  title="Permitir que o AI Agent use ferramentas do estúdio (BPM, Swing, Canais, Steps, Notas)"
                  className={`flex items-center gap-1 rounded border px-2 py-0.5 font-medium transition-colors ${
                    useTools
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                      : 'border-[#2b323d] bg-[#181c22] text-[#7c8798] hover:text-white'
                  }`}
                >
                  <Wrench className="h-3 w-3" />
                  <span>Tools</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUseWebSearch((v) => !v)}
                  aria-pressed={useWebSearch}
                  title="Ativar busca na web e leitura de links públicos"
                  className={`flex items-center gap-1 rounded border px-2 py-0.5 font-medium transition-colors ${
                    useWebSearch
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                      : 'border-[#2b323d] bg-[#181c22] text-[#7c8798] hover:text-white'
                  }`}
                >
                  <Globe className="h-3 w-3" />
                  <span>Web</span>
                </button>
              </div>
              <label className="flex items-center gap-1.5 text-[#8e98a8]">
                <Brain className="h-3 w-3 text-violet-400" />
                <span>Thinking</span>
                <select
                  aria-label="Nível de raciocínio (Thinking)"
                  value={thinkingLevel}
                  onChange={(e) => setThinkingLevel(e.target.value as AgentThinkingLevel)}
                  className="rounded border border-[#2b323d] bg-[#181c22] px-1.5 py-0.5 text-[11px] font-medium text-[#e1e6ed] outline-none focus:border-amber-500"
                >
                  {THINKING_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Messages Area (supports drag-and-drop of any file format) */}
            <div
              className="relative flex-1 space-y-3 overflow-y-auto p-4"
              onDragOver={(e) => {
                e.preventDefault();
                if (!isDraggingFile) setIsDraggingFile(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target) setIsDraggingFile(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                if (e.dataTransfer?.files?.length) {
                  void readFilesIntoPending(e.dataTransfer.files);
                }
              }}
            >
              {isDraggingFile && (
                <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center rounded-md border-2 border-dashed border-amber-400/80 bg-[#11151a]/90 text-xs font-medium text-amber-200">
                  <Paperclip className="mb-1.5 h-5 w-5 text-amber-400" />
                  <span>Solte arquivos aqui (imagem, áudio, vídeo, PDF, texto…)</span>
                </div>
              )}

              {activeConversation.messages.length === 0 ? (
                <div className="space-y-4 py-4">
                  <div className="rounded border border-[#252b34] bg-[#1a1f26] p-3.5 text-xs leading-relaxed text-[#b8c1ce]">
                    <p className="font-semibold text-white mb-1">
                      Converse sobre seu projeto ({project.bpm} BPM · {channel.name})
                    </p>
                    <p className="text-[#8e98a8]">
                      Usa <strong className="text-[#cfd6df]">Tools</strong> (BPM, Swing, canais, steps e notas),{' '}
                      <strong className="text-[#cfd6df]">Vision</strong>, <strong className="text-[#cfd6df]">Thinking</strong>{' '}
                      e arquivos de qualquer formato. As conversas ficam salvas via cookie neste navegador (somente metadados dos anexos).
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[#7c8798]">Comece por aqui</div>
                    {CHAT_SUGGESTIONS.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => void sendChatMessage(suggestion)}
                        className="block w-full rounded border border-[#252b34] bg-[#1a1f26] px-3 py-2 text-left text-xs text-[#c5ccd6] hover:border-amber-500/45 hover:text-amber-300"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                activeConversation.messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const msgActions = getMessageActions(msg);
                  const isArrayMode = Boolean(msg.actions && msg.actions.length > 0);
                  const allApplied =
                    msgActions.length > 0 && msgActions.every((_, i) => isActionApplied(msg, i));
                  const thinkingOpen = Boolean(expandedThinkingIds[msg.id]);

                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      {/* Collapsible Thinking Summary */}
                      {!isUser && msg.thinking && (
                        <div className="mb-1.5 max-w-[88%] rounded border border-violet-500/30 bg-violet-500/5">
                          <button
                            type="button"
                            onClick={() => toggleThinking(msg.id)}
                            aria-expanded={thinkingOpen}
                            className="flex w-full items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-violet-300 hover:text-violet-200"
                          >
                            <Brain className="h-3 w-3 shrink-0" />
                            <span>Raciocínio</span>
                            <ChevronDown
                              className={`ml-auto h-3 w-3 transition-transform ${
                                thinkingOpen ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                          {thinkingOpen && (
                            <div className="border-t border-violet-500/20 px-2.5 py-1.5 text-[11px] leading-relaxed text-[#b7bed0] whitespace-pre-wrap break-words">
                              {renderFormattedText(msg.thinking)}
                            </div>
                          )}
                        </div>
                      )}

                      {/* User Attachment Metadata Chips */}
                      {isUser && msg.attachments && msg.attachments.length > 0 && (
                        <div className="mb-1 flex max-w-[88%] flex-wrap justify-end gap-1">
                          {msg.attachments.map((att, idx) => (
                            <span
                              key={`${msg.id}_att_${idx}`}
                              className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-[#1b2027] px-2 py-0.5 text-[10px] text-amber-100"
                            >
                              {renderAttachmentIcon(att.kind, 'h-2.5 w-2.5 text-amber-400')}
                              <span className="max-w-[140px] truncate">{att.name}</span>
                              <span className="text-[#8e98a8]">{formatFileSize(att.size)}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Message Bubble */}
                      <div
                        className={`max-w-[88%] rounded-md px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                          isUser
                            ? 'bg-amber-500/20 border border-amber-500/40 text-amber-50'
                            : 'bg-[#1d2229] border border-[#2a313c] text-[#e1e6ed]'
                        }`}
                      >
                        {isUser ? msg.content : renderFormattedText(msg.content)}
                      </div>

                      {/* Tools Used Row */}
                      {!isUser && msg.toolsUsed && msg.toolsUsed.length > 0 && (
                        <div className="mt-1 flex max-w-[88%] flex-wrap items-center gap-1">
                          {msg.toolsUsed.map((toolName) => (
                            <span
                              key={toolName}
                              className="inline-flex items-center gap-1 rounded border border-[#2c3440] bg-[#14181e] px-1.5 py-0.5 font-mono text-[10px] text-[#8e98a8]"
                            >
                              <Wrench className="h-2.5 w-2.5 text-amber-400/80" />
                              <span>{TOOL_LABELS[toolName] ?? toolName}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Action Buttons (single or multi-tool + Apply All) */}
                      {!isUser && msgActions.length > 0 && (
                        <div className="mt-1.5 flex max-w-[92%] flex-wrap items-center gap-1.5">
                          {msgActions.length > 1 && (
                            <button
                              type="button"
                              disabled={allApplied}
                              onClick={() => handleApplyAllActions(activeConversation.id, msg)}
                              className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                                allApplied
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 cursor-default'
                                  : 'border-amber-400/70 bg-amber-500 text-[#111315] hover:bg-amber-400'
                              }`}
                            >
                              <CheckCheck className="h-3.5 w-3.5" />
                              <span>
                                {allApplied ? 'Tudo aplicado' : `Aplicar tudo (${msgActions.length})`}
                              </span>
                            </button>
                          )}

                          {msgActions.map((act, idx) => {
                            const applied = isActionApplied(msg, idx);
                            return (
                              <button
                                key={`${msg.id}_act_${idx}`}
                                type="button"
                                disabled={applied}
                                onClick={() =>
                                  handleApplyAgentAction(
                                    activeConversation.id,
                                    msg.id,
                                    act,
                                    idx,
                                    isArrayMode
                                  )
                                }
                                className={`flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                  applied
                                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 cursor-default'
                                    : 'border-amber-500/50 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                                }`}
                              >
                                {applied ? (
                                  <Check className="h-3 w-3" />
                                ) : (
                                  <Sparkles className="h-3 w-3" />
                                )}
                                <span>{applied ? `Aplicado: ${act.label}` : act.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Grounded Web Sources */}
                      {!isUser && msg.sources && msg.sources.length > 0 && (
                        <div className="mt-1.5 flex max-w-[90%] flex-wrap gap-1.5">
                          {msg.sources
                            .filter((s) => isSafeHttpUrl(s.url))
                            .map((s) => (
                              <a
                                key={s.url}
                                href={s.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20"
                              >
                                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                <span className="max-w-[180px] truncate">{s.title || s.url}</span>
                              </a>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {chatLoading && (
                <div className="flex items-center gap-2 text-xs text-[#9aa4b2]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  <span>AI Agent está pensando…</span>
                </div>
              )}

              {chatError && (
                <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <span>{chatError}</span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Chat Input Footer with File Attachments (All Formats) */}
            <form
              onSubmit={handleChatSubmit}
              className="border-t border-[#262d37] bg-[#13171c] p-3"
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                aria-label="Anexar arquivos de qualquer formato"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void readFilesIntoPending(e.target.files);
                  }
                  e.target.value = '';
                }}
              />

              {pendingAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {pendingAttachments.map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center gap-1.5 rounded border border-[#2f3744] bg-[#1a2028] px-2 py-1 text-[11px] text-[#dbe1ea]"
                    >
                      {att.previewUrl ? (
                        <img
                          src={att.previewUrl}
                          alt={att.name}
                          className="h-6 w-6 rounded object-cover"
                        />
                      ) : (
                        renderAttachmentIcon(att.kind, 'h-3.5 w-3.5 text-amber-400')
                      )}
                      <span className="max-w-[130px] truncate">{att.name}</span>
                      <span className="text-[10px] text-[#7c8798]">{formatFileSize(att.size)}</span>
                      <button
                        type="button"
                        onClick={() => removePendingAttachment(att.id)}
                        aria-label={`Remover ${att.name}`}
                        className="rounded p-0.5 text-[#7c8798] hover:text-red-400"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-end gap-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={chatLoading || pendingAttachments.length >= MAX_ATTACHMENTS}
                  title="Anexar arquivo (imagem, áudio, vídeo, PDF, texto ou qualquer formato)"
                  aria-label="Anexar arquivo"
                  className="flex h-[42px] w-[38px] shrink-0 items-center justify-center rounded border border-[#2e343e] bg-[#181c23] text-[#9aa4b2] hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-40"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <textarea
                  rows={2}
                  aria-label="Mensagem para o AI Agent"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onPaste={handleTextareaPaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void sendChatMessage();
                    }
                  }}
                  placeholder="Pergunte, cole uma imagem ou anexe arquivos… (Enter envia)"
                  className="min-h-[42px] max-h-28 flex-1 resize-none rounded border border-[#2e343e] bg-[#0f1216] px-3 py-2 text-xs text-white placeholder-[#5f6a79] outline-none focus:border-amber-500"
                />
                <button
                  type="submit"
                  disabled={chatLoading || (!chatInput.trim() && pendingAttachments.length === 0)}
                  aria-label="Enviar mensagem"
                  className="flex h-[42px] shrink-0 items-center justify-center gap-1.5 rounded bg-amber-500 px-3 text-xs font-semibold text-[#111315] hover:bg-amber-400 disabled:opacity-50"
                >
                  {chatLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">Enviar</span>
                </button>
              </div>
            </form>
          </div>
        ) : (
          /* Existing Compose Notes & Generate Audio Tools */
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {errorMsg && (
              <div className="flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{errorMsg}</span>
              </div>
            )}

            {tab === 'compose' ? (
              <form onSubmit={(e) => void handleCompose(e)} className="space-y-4">
                <div className="text-xs text-[#9aa4b2] leading-relaxed">
                  Gera notas MIDI estruturadas diretamente no canal{' '}
                  <strong className="text-white">{channel.name}</strong> ({pattern.name}).
                </div>

                <div>
                  <label htmlFor="ai-compose-prompt" className="mb-1.5 block text-xs font-medium text-[#cfd6df]">
                    Descreva o que deseja compor
                  </label>
                  <textarea
                    id="ai-compose-prompt"
                    rows={4}
                    value={composePrompt}
                    onChange={(e) => setComposePrompt(e.target.value)}
                    placeholder="Ex.: crie uma progressão de acordes trap em Ré menor com notas de passagem"
                    className="w-full rounded border border-[#2e343e] bg-[#111315] px-3 py-2 text-xs text-white placeholder-[#5f6a79] outline-none focus:border-amber-500"
                  />
                </div>

                <div>
                  <label htmlFor="ai-key" className="mb-1 block text-xs font-medium text-[#cfd6df]">
                    Tonalidade (opcional)
                  </label>
                  <input
                    id="ai-key"
                    type="text"
                    value={musicalKey}
                    onChange={(e) => setMusicalKey(e.target.value)}
                    placeholder="Ex.: Dm, Am, Cmaj"
                    className="w-full rounded border border-[#2e343e] bg-[#111315] px-3 py-1.5 font-mono text-xs text-white outline-none focus:border-amber-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[#7c8798]">Sugestões rápidas</div>
                  <div className="flex flex-col gap-1">
                    {COMPOSE_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setComposePrompt(preset)}
                        className="rounded border border-[#252b34] bg-[#1a1f26] px-2.5 py-1.5 text-left text-[11px] text-[#b8c1ce] hover:border-amber-500/40 hover:text-amber-300"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="flex w-full items-center justify-center gap-2 rounded bg-amber-500 py-2 text-xs font-semibold text-[#111315] hover:bg-amber-400 disabled:opacity-60"
                >
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  <span>{loading ? 'Compondo notas...' : 'Gerar e Injetar no Piano Roll'}</span>
                </button>

                {lastSummary && (
                  <div className="rounded border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                    {lastSummary}
                  </div>
                )}
              </form>
            ) : (
              <form onSubmit={(e) => void handleGenerateMusic(e)} className="space-y-4">
                <div className="flex gap-1 rounded border border-[#2a3039] bg-[#111315] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAudioEngineMode('local');
                      setErrorMsg(null);
                    }}
                    className={`flex-1 rounded py-1.5 text-xs font-medium ${
                      audioEngineMode === 'local'
                        ? 'bg-[#2a313c] text-amber-300'
                        : 'text-[#8e98a8] hover:text-white'
                    }`}
                  >
                    Local (Gratuito)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAudioEngineMode('lyria');
                      setErrorMsg(null);
                    }}
                    className={`flex-1 rounded py-1.5 text-xs font-medium ${
                      audioEngineMode === 'lyria'
                        ? 'bg-[#2a313c] text-amber-300'
                        : 'text-[#8e98a8] hover:text-white'
                    }`}
                  >
                    Lyria (API paga)
                  </button>
                </div>

                <div className="text-xs text-[#9aa4b2] leading-relaxed">
                  {audioEngineMode === 'local' ? (
                    <>
                      Renderiza um loop estéreo <strong className="text-white">.wav</strong> diretamente no navegador (Web Audio), sem custo e sem API key, sincronizado em{' '}
                      <strong className="font-mono text-amber-300">{project.bpm} BPM</strong>.
                    </>
                  ) : (
                    <>
                      Gera um loop de 30s (<span className="font-mono text-[#cfd6df]">lyria-3-clip-preview</span>) ou faixa completa (<span className="font-mono text-[#cfd6df]">lyria-4</span>) no andamento de <strong className="font-mono text-amber-300">{project.bpm} BPM</strong>. Requer chave Gemini com faturamento ativo.
                    </>
                  )}
                </div>

                <div>
                  <label htmlFor="ai-music-prompt" className="mb-1.5 block text-xs font-medium text-[#cfd6df]">
                    Descrição sonora
                  </label>
                  <textarea
                    id="ai-music-prompt"
                    rows={3}
                    value={musicPrompt}
                    onChange={(e) => setMusicPrompt(e.target.value)}
                    placeholder="Ex.: textura atmosférica com pad quente e grave profundo"
                    className="w-full rounded border border-[#2e343e] bg-[#111315] px-3 py-2 text-xs text-white placeholder-[#5f6a79] outline-none focus:border-amber-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="ai-genre" className="mb-1 block text-xs font-medium text-[#cfd6df]">
                      Estilo / Clima
                    </label>
                    <select
                      id="ai-genre"
                      value={genre}
                      onChange={(e) => setGenre(e.target.value)}
                      className="w-full rounded border border-[#2e343e] bg-[#111315] px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500"
                    >
                      <option value="Trap / Eletrônico">Trap / Eletrônico</option>
                      <option value="Lo-Fi / Chill">Lo-Fi / Chill</option>
                      <option value="House / Club">House / Club</option>
                      <option value="Synthwave / Retro">Synthwave / Retro</option>
                      <option value="Funk Carioca">Funk Carioca</option>
                      <option value="Ambient / Pad">Ambient / Pad</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ai-music-key" className="mb-1 block text-xs font-medium text-[#cfd6df]">
                      Tom
                    </label>
                    <input
                      id="ai-music-key"
                      type="text"
                      value={musicalKey}
                      onChange={(e) => setMusicalKey(e.target.value)}
                      placeholder="Dm, Am, Cmaj..."
                      className="w-full rounded border border-[#2e343e] bg-[#111315] px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                {audioEngineMode === 'local' ? (
                  <div className="flex gap-1.5 rounded border border-[#2a3039] bg-[#111315] p-1">
                    {([4, 8] as const).map((bars) => (
                      <button
                        key={bars}
                        type="button"
                        onClick={() => setLocalBars(bars)}
                        className={`flex-1 rounded py-1.5 text-xs font-medium ${
                          localBars === bars
                            ? 'bg-[#2a313c] text-amber-300'
                            : 'text-[#8e98a8] hover:text-white'
                        }`}
                      >
                        {bars} compassos
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex gap-1.5 rounded border border-[#2a3039] bg-[#111315] p-1">
                    <button
                      type="button"
                      onClick={() => setMusicType('clip')}
                      className={`flex-1 rounded py-1.5 text-xs font-medium ${
                        musicType === 'clip'
                          ? 'bg-[#2a313c] text-amber-300'
                          : 'text-[#8e98a8] hover:text-white'
                      }`}
                    >
                      Loop / Clip (30s)
                    </button>
                    <button
                      type="button"
                      onClick={() => setMusicType('track')}
                      className={`flex-1 rounded py-1.5 text-xs font-medium ${
                        musicType === 'track'
                          ? 'bg-[#2a313c] text-amber-300'
                          : 'text-[#8e98a8] hover:text-white'
                      }`}
                    >
                      Faixa Completa
                    </button>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[#7c8798]">Ideias prontas</div>
                  {MUSIC_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setMusicPrompt(preset)}
                      className="block w-full rounded border border-[#252b34] bg-[#1a1f26] px-2.5 py-1.5 text-left text-[11px] text-[#b8c1ce] hover:border-amber-500/40 hover:text-amber-300"
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="flex w-full items-center justify-center gap-2 rounded bg-amber-500 py-2 text-xs font-semibold text-[#111315] hover:bg-amber-400 disabled:opacity-60"
                >
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music className="h-4 w-4" />}
                  <span>
                    {loading
                      ? 'Renderizando áudio...'
                      : audioEngineMode === 'local'
                        ? 'Gerar Loop Local (.wav)'
                        : 'Gerar Áudio (Lyria)'}
                  </span>
                </button>

                {lastSummary && (
                  <div className="rounded border border-emerald-500/35 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
                    {lastSummary}
                  </div>
                )}

                {generatedAsset && generatedAsset.url && (
                  <div className="space-y-2 rounded border border-violet-500/40 bg-violet-500/10 p-3">
                    <div className="text-xs font-semibold text-white">{generatedAsset.name}</div>
                    <audio controls src={generatedAsset.url} className="w-full h-8" />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={sendGeneratedToPlaylist}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded bg-violet-600 py-1.5 text-xs font-medium text-white hover:bg-violet-500"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Inserir na Playlist</span>
                      </button>
                      <a
                        href={generatedAsset.url}
                        download={generatedAsset.name}
                        className="flex items-center justify-center gap-1 rounded border border-[#3a424f] bg-[#1e2228] px-3 py-1.5 text-xs font-medium text-[#e6e9ee] hover:bg-[#2a313c]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Baixar</span>
                      </a>
                    </div>
                  </div>
                )}
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
