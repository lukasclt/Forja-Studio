import React, { useEffect, useRef, useState } from 'react';
import {
  Cloud,
  Download,
  FolderOpen,
  Grid3X3,
  Layers,
  Loader2,
  Pause,
  Piano,
  Play,
  Radio,
  Redo2,
  Repeat,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Timer,
  Undo2,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import { formatTransportPosition } from '../../utils/music';
import type { StudioAudioEngine } from '../../audio/engine';
import type { WorkspaceView } from '../../types/daw';

interface TopBarProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
  playheadStep: number;
  onTogglePlay: () => void;
  onStop: () => void;
  onSave: () => Promise<void>;
  onExportWav: () => Promise<void>;
  isSaving: boolean;
  isExporting: boolean;
  userEmail: string | null;
}

const VIEWS: Array<{ id: WorkspaceView; label: string; keyHint: string; icon: React.FC<{ className?: string }> }> = [
  { id: 'playlist', label: 'Playlist', keyHint: 'F5', icon: Layers },
  { id: 'rack', label: 'Rack', keyHint: 'F6', icon: Grid3X3 },
  { id: 'pianoroll', label: 'Piano', keyHint: 'F7', icon: Piano },
  { id: 'mixer', label: 'Mixer', keyHint: 'F9', icon: SlidersHorizontal },
];

export const TopBar: React.FC<TopBarProps> = ({
  engineRef,
  playheadStep,
  onTogglePlay,
  onStop,
  onSave,
  onExportWav,
  isSaving,
  isExporting,
  userEmail,
}) => {
  const project = useDawStore((s) => s.project);
  const activeView = useDawStore((s) => s.activeView);
  const browserOpen = useDawStore((s) => s.browserOpen);
  const transportMode = useDawStore((s) => s.transportMode);
  const isPlaying = useDawStore((s) => s.isPlaying);
  const isRecording = useDawStore((s) => s.isRecording);
  const loopEnabled = useDawStore((s) => s.loopEnabled);
  const metronomeEnabled = useDawStore((s) => s.metronomeEnabled);
  const dirty = useDawStore((s) => s.dirty);

  const setActiveView = useDawStore((s) => s.setActiveView);
  const toggleBrowser = useDawStore((s) => s.toggleBrowser);
  const setTransportMode = useDawStore((s) => s.setTransportMode);
  const setIsRecording = useDawStore((s) => s.setIsRecording);
  const toggleLoop = useDawStore((s) => s.toggleLoop);
  const toggleMetronome = useDawStore((s) => s.toggleMetronome);
  const setBpm = useDawStore((s) => s.setBpm);
  const setTimeSignature = useDawStore((s) => s.setTimeSignature);
  const setAiDrawerOpen = useDawStore((s) => s.setAiDrawerOpen);
  const setAuthModalOpen = useDawStore((s) => s.setAuthModalOpen);

  const leftBarRef = useRef<HTMLDivElement | null>(null);
  const rightBarRef = useRef<HTMLDivElement | null>(null);
  const [bpmEditing, setBpmEditing] = useState(false);
  const [bpmDraft, setBpmDraft] = useState(String(project.bpm));
  const dragStartRef = useRef<{ y: number; bpm: number } | null>(null);

  useEffect(() => {
    setBpmDraft(String(project.bpm));
  }, [project.bpm]);

  // Real-time Master L/R VU meter via direct DOM transform (no React re-render overhead)
  useEffect(() => {
    let rafId = 0;
    let peakL = 0;
    let peakR = 0;
    const tick = () => {
      const peaks = engineRef.current?.getMasterPeaks() ?? { left: 0, right: 0 };
      peakL = Math.max(peaks.left, peakL * 0.86);
      peakR = Math.max(peaks.right, peakR * 0.86);
      if (leftBarRef.current) {
        leftBarRef.current.style.transform = `scaleX(${Math.min(1, peakL)})`;
      }
      if (rightBarRef.current) {
        rightBarRef.current.style.transform = `scaleX(${Math.min(1, peakR)})`;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [engineRef]);

  const handleBpmPointerDown = (e: React.PointerEvent) => {
    if (bpmEditing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { y: e.clientY, bpm: project.bpm };
  };

  const handleBpmPointerMove = (e: React.PointerEvent) => {
    if (!dragStartRef.current) return;
    const delta = Math.round((dragStartRef.current.y - e.clientY) / 3);
    setBpm(dragStartRef.current.bpm + delta);
  };

  const handleBpmPointerUp = () => {
    dragStartRef.current = null;
  };

  const handleUndo = () => {
    useDawStore.temporal.getState().undo();
  };

  const handleRedo = () => {
    useDawStore.temporal.getState().redo();
  };

  const positionLabel = formatTransportPosition(playheadStep, project.timeSignature);

  return (
    <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[#2a3039] bg-[#16191e] px-3 overflow-x-auto">
      {/* Left: Brand & Browser Toggle */}
      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={toggleBrowser}
          title="Alternar Navegador de Samples"
          aria-label={browserOpen ? 'Fechar navegador de samples' : 'Abrir navegador de samples'}
          className={`flex h-8 w-8 items-center justify-center rounded border transition-colors ${
            browserOpen
              ? 'border-amber-500/50 bg-amber-500/15 text-amber-400'
              : 'border-[#2e343e] bg-[#1e2228] text-[#9aa4b2] hover:text-white'
          }`}
        >
          <FolderOpen className="h-4 w-4" />
        </button>

        <span className="text-sm font-bold tracking-tight text-white whitespace-nowrap shrink-0">
          Forja Studio
        </span>

        <div className="hidden xl:flex items-center gap-1 border-l border-[#2a3039] pl-3">
          <button
            type="button"
            onClick={handleUndo}
            title="Desfazer (Ctrl+Z)"
            aria-label="Desfazer"
            className="flex h-7 w-7 items-center justify-center rounded text-[#9aa4b2] hover:bg-[#232830] hover:text-white"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            title="Refazer (Ctrl+Shift+Z)"
            aria-label="Refazer"
            className="flex h-7 w-7 items-center justify-center rounded text-[#9aa4b2] hover:bg-[#232830] hover:text-white"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Transport, Mode, BPM, LCD Counter & Master VU */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Pattern / Song Mode */}
        <div
          className="flex items-center rounded border border-[#2a3039] bg-[#111315] p-0.5"
          role="group"
          aria-label="Modo de reprodução"
        >
          <button
            type="button"
            onClick={() => setTransportMode('pattern')}
            className={`px-2 py-1 text-[11px] font-medium rounded-sm whitespace-nowrap shrink-0 transition-colors ${
              transportMode === 'pattern'
                ? 'bg-amber-500 text-[#111315]'
                : 'text-[#9aa4b2] hover:text-white'
            }`}
          >
            Pattern
          </button>
          <button
            type="button"
            onClick={() => setTransportMode('song')}
            className={`px-2 py-1 text-[11px] font-medium rounded-sm whitespace-nowrap shrink-0 transition-colors ${
              transportMode === 'song'
                ? 'bg-amber-500 text-[#111315]'
                : 'text-[#9aa4b2] hover:text-white'
            }`}
          >
            Song
          </button>
        </div>

        {/* Transport buttons */}
        <div className="flex items-center gap-1 rounded border border-[#2a3039] bg-[#111315] p-0.5">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pausar reprodução' : 'Iniciar reprodução'}
            title="Reproduzir / Pausar (Espaço)"
            className={`flex h-7 w-8 items-center justify-center rounded-sm transition-colors ${
              isPlaying
                ? 'bg-amber-500 text-[#111315]'
                : 'text-[#d1d7e0] hover:bg-[#232830] hover:text-white'
            }`}
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          </button>
          <button
            type="button"
            onClick={onStop}
            aria-label="Parar reprodução"
            title="Parar"
            className="flex h-7 w-7 items-center justify-center rounded-sm text-[#d1d7e0] hover:bg-[#232830] hover:text-white"
          >
            <Square className="h-3 w-3 fill-current" />
          </button>
          <button
            type="button"
            onClick={() => setIsRecording(!isRecording)}
            aria-label={isRecording ? 'Desativar gravação' : 'Ativar gravação'}
            title="Gravar notas pelo teclado do PC"
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors ${
              isRecording
                ? 'bg-red-600/25 text-red-400'
                : 'text-[#9aa4b2] hover:bg-[#232830] hover:text-white'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleLoop}
            aria-label="Alternar loop"
            title="Loop"
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors ${
              loopEnabled
                ? 'bg-amber-500/20 text-amber-400'
                : 'text-[#7c8798] hover:bg-[#232830] hover:text-white'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleMetronome}
            aria-label="Alternar metrônomo"
            title="Metrônomo"
            className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors ${
              metronomeEnabled
                ? 'bg-amber-500/20 text-amber-400'
                : 'text-[#7c8798] hover:bg-[#232830] hover:text-white'
            }`}
          >
            <Timer className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* BPM & Time Signature */}
        <div className="flex items-center gap-1.5 rounded border border-[#2a3039] bg-[#111315] px-2 h-8">
          {bpmEditing ? (
            <input
              type="number"
              min={40}
              max={240}
              autoFocus
              aria-label="Editar BPM"
              value={bpmDraft}
              onChange={(e) => setBpmDraft(e.target.value)}
              onBlur={() => {
                const n = Number(bpmDraft);
                if (Number.isFinite(n)) setBpm(n);
                setBpmEditing(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const n = Number(bpmDraft);
                  if (Number.isFinite(n)) setBpm(n);
                  setBpmEditing(false);
                } else if (e.key === 'Escape') {
                  setBpmEditing(false);
                }
              }}
              className="w-12 bg-transparent font-mono text-sm font-semibold text-amber-400 outline-none tabular-nums"
            />
          ) : (
            <button
              type="button"
              onDoubleClick={() => setBpmEditing(true)}
              onPointerDown={handleBpmPointerDown}
              onPointerMove={handleBpmPointerMove}
              onPointerUp={handleBpmPointerUp}
              title="Arraste verticalmente ou dê duplo clique para editar o BPM"
              className="cursor-ns-resize font-mono text-sm font-semibold text-amber-400 tabular-nums select-none whitespace-nowrap"
            >
              {project.bpm}
            </button>
          )}
          <span className="text-[10px] text-[#7c8798]">BPM</span>
          <span className="text-[#2e343e]">/</span>
          <select
            aria-label="Compasso"
            value={`${project.timeSignature.numerator}/${project.timeSignature.denominator}`}
            onChange={(e) => {
              const [num, den] = e.target.value.split('/').map(Number);
              setTimeSignature({ numerator: num, denominator: den });
            }}
            className="bg-transparent font-mono text-[11px] text-[#c5ccd6] outline-none cursor-pointer tabular-nums"
          >
            <option className="bg-[#1b1f24]" value="4/4">4/4</option>
            <option className="bg-[#1b1f24]" value="3/4">3/4</option>
            <option className="bg-[#1b1f24]" value="6/8">6/8</option>
          </select>
        </div>

        {/* LCD Position Display */}
        <div
          className="hidden sm:flex h-8 items-center rounded border border-[#2a3039] bg-[#0c0e10] px-2.5 font-mono text-sm font-semibold tracking-wider text-amber-300 tabular-nums whitespace-nowrap shrink-0"
          aria-label="Posição atual de reprodução"
          data-testid="transport-counter"
        >
          {positionLabel}
        </div>

        {/* Master L/R Peak Meter */}
        <div
          className="hidden lg:flex h-8 w-24 flex-col justify-center gap-1 rounded border border-[#2a3039] bg-[#0c0e10] px-2 shrink-0"
          title="Medidor de pico Master L/R"
        >
          <div className="flex items-center gap-1">
            <span className="text-[9px] font-mono text-[#7c8798]">L</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-[#1f242b]">
              <div
                ref={leftBarRef}
                className="h-full w-full origin-left bg-gradient-to-r from-emerald-500 via-amber-400 to-red-500"
                style={{ transform: 'scaleX(0)' }}
              />
            </div>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[9px] font-mono text-[#7c8798]">R</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-sm bg-[#1f242b]">
              <div
                ref={rightBarRef}
                className="h-full w-full origin-left bg-gradient-to-r from-emerald-500 via-amber-400 to-red-500"
                style={{ transform: 'scaleX(0)' }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Right: View Tabs + AI + Save + Export + Account */}
      <div className="flex items-center gap-2 shrink-0">
        <nav
          className="flex items-center rounded border border-[#2a3039] bg-[#111315] p-0.5"
          aria-label="Janelas do estúdio"
        >
          {VIEWS.map((view) => {
            const Icon = view.icon;
            const active = activeView === view.id;
            return (
              <button
                key={view.id}
                type="button"
                onClick={() => setActiveView(view.id)}
                title={`${view.label} (${view.keyHint})`}
                className={`flex items-center gap-1.5 rounded-sm px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#2a313c] text-amber-400'
                    : 'text-[#9aa4b2] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{view.label}</span>
              </button>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={() => setAiDrawerOpen(true)}
          className="flex h-8 items-center gap-1.5 rounded bg-amber-500 px-2.5 text-xs font-semibold text-[#111315] hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>IA Studio</span>
        </button>

        <button
          type="button"
          onClick={() => void onSave()}
          disabled={isSaving}
          title={dirty ? 'Alterações não salvas — Salvar (Ctrl+S)' : 'Salvar projeto (Ctrl+S)'}
          className="flex h-8 items-center gap-1.5 rounded border border-[#2e343e] bg-[#1e2228] px-2.5 text-xs font-medium text-[#e6e9ee] hover:bg-[#272d36] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span className="hidden sm:inline">{dirty ? 'Salvar*' : 'Salvar'}</span>
        </button>

        <button
          type="button"
          onClick={() => void onExportWav()}
          disabled={isExporting}
          title="Exportar áudio renderizado em WAV"
          className="flex h-8 items-center gap-1.5 rounded border border-[#2e343e] bg-[#1e2228] px-2.5 text-xs font-medium text-[#e6e9ee] hover:bg-[#272d36] transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          {isExporting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <span className="hidden lg:inline">.wav</span>
        </button>

        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          title={userEmail ? `Conectado como ${userEmail}` : 'Conta e Projetos na Nuvem'}
          aria-label="Conta e projetos na nuvem"
          className="flex h-8 w-8 items-center justify-center rounded border border-[#2e343e] bg-[#1e2228] text-[#9aa4b2] hover:bg-[#272d36] hover:text-amber-400 transition-colors shrink-0"
        >
          <Cloud className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
};
