import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  ChevronDown,
  Download,
  Edit3,
  Eraser,
  Loader2,
  MessageSquare,
  Music,
  Piano,
  Plus,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { StudioAudioEngine } from '../../audio/engine';
import { getSupabaseClient } from '../../lib/supabase/client';
import { generateLocalAudioLoop } from '../../audio/localLoopGenerator';
import { makeId } from '../../utils/music';
import type { AudioAsset } from '../../types/daw';
import {
  createAgentConversation,
  deriveConversationTitle,
  loadAgentSessionFromCookies,
  saveAgentSessionToCookies,
  validateAgentAction,
  type AgentAction,
  type AgentConversation,
  type AgentMessage,
  type AgentSessionData,
} from '../../utils/agentCookieStore';

interface AiStudioDrawerProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
}

const CHAT_SUGGESTIONS = [
  'Dá 3 dicas rápidas para deixar o kick e o baixo 808 com mais peso',
  'Ajusta o BPM para 140',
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
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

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

  const handleApplyAgentAction = (convId: string, msgId: string, action: AgentAction) => {
    if (action.type === 'set_bpm') {
      setBpm(action.bpm);
      setToast(`BPM ajustado para ${action.bpm}.`, 'success');
    } else if (action.type === 'set_swing') {
      setSwing(action.swing);
      const pct = Math.round((action.swing / 0.65) * 100);
      setToast(`Swing ajustado para ${pct}%.`, 'success');
    } else if (action.type === 'add_channel') {
      addChannel({ name: action.name, kind: action.kind });
      setActiveView('rack');
      setToast(`Canal "${action.name}" adicionado ao Rack.`, 'success');
    } else if (action.type === 'compose_notes') {
      replaceChannelNotes(pattern.id, channel.id, action.notes);
      setActiveView('pianoroll');
      setToast(action.summary || `Notas inseridas em ${channel.name}.`, 'success');
    }

    updateAgentSession((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) =>
        c.id === convId
          ? {
              ...c,
              updatedAt: new Date().toISOString(),
              messages: c.messages.map((m) =>
                m.id === msgId ? { ...m, actionApplied: true } : m
              ),
            }
          : c
      ),
    }));
  };

  const sendChatMessage = async (textOverride?: string) => {
    const content = (textOverride ?? chatInput).trim();
    if (!content || chatLoading) return;

    const convId = activeConversation.id;
    const isFirstUserMessage = activeConversation.messages.length === 0;
    const now = new Date().toISOString();
    const userMsg: AgentMessage = {
      id: makeId('msg'),
      role: 'user',
      content: content.slice(0, 1200),
      createdAt: now,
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

    setChatInput('');
    setChatError(null);
    setChatLoading(true);

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 45_000);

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
      const validatedAction = validateAgentAction(data.action);
      const replyMsg: AgentMessage = {
        id: makeId('msg'),
        role: 'assistant',
        content: String(data.reply || '').trim(),
        createdAt: new Date().toISOString(),
        ...(validatedAction ? { action: validatedAction, actionApplied: false } : {}),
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

            {/* Messages Area */}
            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {activeConversation.messages.length === 0 ? (
                <div className="space-y-4 py-4">
                  <div className="rounded border border-[#252b34] bg-[#1a1f26] p-3.5 text-xs leading-relaxed text-[#b8c1ce]">
                    <p className="font-semibold text-white mb-1">
                      Converse sobre seu projeto ({project.bpm} BPM · {channel.name})
                    </p>
                    <p className="text-[#8e98a8]">
                      Peça dicas de mixagem, escalas, acordes ou comandos diretos para ajustar BPM, Swing, canais e notas. As conversas ficam salvas automaticamente via cookie neste navegador.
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
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[88%] rounded-md px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                          isUser
                            ? 'bg-amber-500/20 border border-amber-500/40 text-amber-50'
                            : 'bg-[#1d2229] border border-[#2a313c] text-[#e1e6ed]'
                        }`}
                      >
                        {msg.content}
                      </div>

                      {!isUser && msg.action && (
                        <button
                          type="button"
                          disabled={Boolean(msg.actionApplied)}
                          onClick={() =>
                            handleApplyAgentAction(activeConversation.id, msg.id, msg.action!)
                          }
                          className={`mt-1.5 flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            msg.actionApplied
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 cursor-default'
                              : 'border-amber-500/50 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                          }`}
                        >
                          {msg.actionApplied ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          <span>
                            {msg.actionApplied ? `Aplicado: ${msg.action.label}` : msg.action.label}
                          </span>
                        </button>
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

            {/* Chat Input Footer */}
            <form
              onSubmit={handleChatSubmit}
              className="border-t border-[#262d37] bg-[#13171c] p-3"
            >
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  aria-label="Mensagem para o AI Agent"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void sendChatMessage();
                    }
                  }}
                  placeholder="Pergunte algo ou peça uma alteração no beat… (Enter envia)"
                  className="min-h-[42px] max-h-28 flex-1 resize-none rounded border border-[#2e343e] bg-[#0f1216] px-3 py-2 text-xs text-white placeholder-[#5f6a79] outline-none focus:border-amber-500"
                />
                <button
                  type="submit"
                  disabled={chatLoading || !chatInput.trim()}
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
