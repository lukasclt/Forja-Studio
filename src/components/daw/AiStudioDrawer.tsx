import React, { useState } from 'react';
import {
  AlertCircle,
  Download,
  Loader2,
  Music,
  Piano,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { StudioAudioEngine } from '../../audio/engine';
import { getSupabaseClient } from '../../lib/supabase/client';
import { generateLocalAudioLoop } from '../../audio/localLoopGenerator';
import { makeId } from '../../utils/music';
import type { AudioAsset } from '../../types/daw';

interface AiStudioDrawerProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
}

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

export const AiStudioDrawer: React.FC<AiStudioDrawerProps> = ({ engineRef }) => {
  const aiDrawerOpen = useDawStore((s) => s.aiDrawerOpen);
  const setAiDrawerOpen = useDawStore((s) => s.setAiDrawerOpen);
  const project = useDawStore((s) => s.project);
  const activePatternId = useDawStore((s) => s.activePatternId);
  const selectedChannelId = useDawStore((s) => s.selectedChannelId);
  const replaceChannelNotes = useDawStore((s) => s.replaceChannelNotes);
  const addAsset = useDawStore((s) => s.addAsset);
  const addPlaylistClip = useDawStore((s) => s.addPlaylistClip);
  const setActiveView = useDawStore((s) => s.setActiveView);
  const setToast = useDawStore((s) => s.setToast);

  const [tab, setTab] = useState<'compose' | 'music'>('compose');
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
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Falha ao compor notas.');
        return;
      }
      replaceChannelNotes(pattern.id, channel.id, data.notes);
      setLastSummary(data.summary || `${data.notes.length} notas inseridas em ${channel.name}.`);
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
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Falha ao gerar áudio com Lyria.');
        return;
      }
      const asset: AudioAsset = {
        id: data.id,
        name: data.name,
        source: 'gemini_ai',
        url: data.url,
        storagePath: data.storagePath,
        mimeType: data.mimeType,
        durationSec: data.durationSec,
        bpm: data.bpm,
        promptUsed: data.promptUsed,
        createdAt: data.createdAt,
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
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="IA Studio"
    >
      <div className="flex h-full w-full max-w-md flex-col border-l border-[#2e343e] bg-[#161a20] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#262d37] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">IA Studio</h2>
          </div>
          <button
            type="button"
            onClick={() => setAiDrawerOpen(false)}
            aria-label="Fechar IA Studio"
            className="rounded p-1 text-[#8e98a8] hover:bg-[#252b34] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-2 gap-1 border-b border-[#262d37] bg-[#121519] p-2">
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

        {/* Body */}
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
              {/* Engine Selector: Local Free vs Lyria Paid */}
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
      </div>
    </div>
  );
};
