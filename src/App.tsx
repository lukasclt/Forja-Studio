import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StudioAudioEngine } from './audio/engine';
import { useDawStore } from './store/useDawStore';
import { TopBar } from './components/daw/TopBar';
import { BrowserPanel } from './components/daw/BrowserPanel';
import { ChannelRack } from './components/daw/ChannelRack';
import { PianoRoll } from './components/daw/PianoRoll';
import { Playlist } from './components/daw/Playlist';
import { Mixer } from './components/daw/Mixer';
import { AiStudioDrawer } from './components/daw/AiStudioDrawer';
import { AuthProjectsModal } from './components/daw/AuthProjectsModal';
import { COMPUTER_KEY_TO_MIDI, quantizeStep } from './utils/music';
import {
  getSupabaseClient,
  saveProjectToCloudOrLocal,
  uploadAudioToSupabaseIfAvailable,
} from './lib/supabase/client';

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export default function App() {
  const activeView = useDawStore((s) => s.activeView);
  const browserOpen = useDawStore((s) => s.browserOpen);
  const mixer = useDawStore((s) => s.project.mixer);
  const bpm = useDawStore((s) => s.project.bpm);
  const toast = useDawStore((s) => s.toast);
  const setToast = useDawStore((s) => s.setToast);
  const setIsPlaying = useDawStore((s) => s.setIsPlaying);
  const setActiveView = useDawStore((s) => s.setActiveView);
  const setDirty = useDawStore((s) => s.setDirty);

  const engineRef = useRef<StudioAudioEngine | null>(null);
  const playheadRef = useRef(0);
  const heldKeysRef = useRef<Set<string>>(new Set());

  const [playheadStep, setPlayheadStep] = useState(0);
  const [activeChannels, setActiveChannels] = useState<Set<string>>(new Set());
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const refreshAuthUser = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setUserEmail(null);
      return;
    }
    const { data } = await supabase.auth.getSession();
    setUserEmail(data.session?.user?.email ?? null);
  }, []);

  // Initialize StudioAudioEngine once
  useEffect(() => {
    const engine = new StudioAudioEngine(() => {
      const s = useDawStore.getState();
      return {
        project: s.project,
        activePatternId: s.activePatternId,
        transportMode: s.transportMode,
        loopEnabled: s.loopEnabled,
        metronomeEnabled: s.metronomeEnabled,
      };
    });

    engine.setPlayheadListener((snap) => {
      playheadRef.current = snap.step;
      setPlayheadStep(snap.step);
      setActiveChannels(snap.activeChannels);
    });

    engineRef.current = engine;
    void refreshAuthUser();

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [refreshAuthUser]);

  // Keep live mixer FX and BPM-synced Delay in sync
  useEffect(() => {
    engineRef.current?.syncMixerParams(mixer, bpm);
  }, [mixer, bpm]);

  // Auto-dismiss toast after 3.4s
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3400);
    return () => window.clearTimeout(t);
  }, [toast, setToast]);

  const handleTogglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const currentlyPlaying = useDawStore.getState().isPlaying;
    if (currentlyPlaying) {
      engine.pause();
      setIsPlaying(false);
    } else {
      engine.start(playheadRef.current);
      setIsPlaying(true);
    }
  }, [setIsPlaying]);

  const handleStop = useCallback(() => {
    engineRef.current?.stop();
    playheadRef.current = 0;
    setPlayheadStep(0);
    setActiveChannels(new Set());
    setIsPlaying(false);
  }, [setIsPlaying]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      const current = useDawStore.getState().project;
      const result = await saveProjectToCloudOrLocal(current);
      if (current.projectId !== result.id) {
        useDawStore.getState().loadProject({ ...current, projectId: result.id });
      }
      setDirty(false);
      useDawStore.getState().bumpProjectsVersion();
      setToast(
        result.storage === 'supabase'
          ? 'Projeto salvo na nuvem Supabase.'
          : 'Projeto salvo localmente no navegador.',
        'success'
      );
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Erro ao salvar projeto.', 'error');
    } finally {
      setIsSaving(false);
    }
  }, [setDirty, setToast]);

  const handleExportWav = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setIsExporting(true);
    try {
      const s = useDawStore.getState();
      const wavBlob = await engine.renderOfflineWav(
        s.project,
        s.transportMode,
        s.activePatternId
      );
      const safeName = s.project.title.replace(/[^\w\s-]/g, '').trim() || 'forja-session';
      const fileName = `${safeName}-${s.transportMode}-${s.project.bpm}bpm.wav`;

      const url = URL.createObjectURL(wavBlob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);

      // Optional backup upload if authenticated on Supabase
      void uploadAudioToSupabaseIfAvailable(wavBlob, fileName, 'export', s.project.bpm);

      setToast(`Exportado: ${fileName}`, 'success');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Falha ao renderizar áudio WAV.', 'error');
    } finally {
      setIsExporting(false);
    }
  }, [setToast]);

  // Global DAW Keyboard Shortcuts + Computer Keyboard Synth/Recording
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();

      // View switching (F5 / F6 / F7 / F9)
      if (e.key === 'F5') {
        e.preventDefault();
        setActiveView('playlist');
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        setActiveView('rack');
        return;
      }
      if (e.key === 'F7') {
        e.preventDefault();
        setActiveView('pianoroll');
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        setActiveView('mixer');
        return;
      }

      if (isTypingTarget(e.target)) return;

      const mod = e.ctrlKey || e.metaKey;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (mod && lower === 's') {
        e.preventDefault();
        void handleSave();
        return;
      }
      if (mod && lower === 'z' && !e.shiftKey) {
        e.preventDefault();
        useDawStore.temporal.getState().undo();
        return;
      }
      if ((mod && e.shiftKey && lower === 'z') || (mod && lower === 'y')) {
        e.preventDefault();
        useDawStore.temporal.getState().redo();
        return;
      }
      if (mod && lower === 'c') {
        e.preventDefault();
        useDawStore.getState().copySelection();
        return;
      }
      if (mod && lower === 'v') {
        e.preventDefault();
        useDawStore.getState().pasteSelection();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        useDawStore.getState().deleteSelection();
        return;
      }

      // Musical typing keyboard (Z-M, Q-P)
      if (!mod && !e.altKey && lower in COMPUTER_KEY_TO_MIDI && !heldKeysRef.current.has(lower)) {
        heldKeysRef.current.add(lower);
        const midi = COMPUTER_KEY_TO_MIDI[lower];
        const s = useDawStore.getState();
        const ch = s.project.channels.find((c) => c.id === s.selectedChannelId) ?? s.project.channels[0];
        if (!ch) return;

        engineRef.current?.previewChannel(ch, midi, 0.85, 0.45);

        if (s.isRecording && s.isPlaying) {
          const pat = s.project.patterns.find((p) => p.id === s.activePatternId) ?? s.project.patterns[0];
          if (pat) {
            const stepPos = quantizeStep(playheadRef.current % pat.lengthSteps, s.quantize);
            s.addNote(pat.id, ch.id, {
              midi,
              startStep: Math.min(stepPos, pat.lengthSteps - 0.5),
              durationSteps: 1,
              velocity: 0.85,
            });
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      heldKeysRef.current.delete(e.key.toLowerCase());
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleSave, handleTogglePlay, setActiveView]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#111315] text-[#e6e9ee]">
      <TopBar
        engineRef={engineRef}
        playheadStep={playheadStep}
        onTogglePlay={handleTogglePlay}
        onStop={handleStop}
        onSave={handleSave}
        onExportWav={handleExportWav}
        isSaving={isSaving}
        isExporting={isExporting}
        userEmail={userEmail}
      />

      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        {browserOpen && (
          <>
            <div className="hidden md:flex h-full shrink-0">
              <BrowserPanel engineRef={engineRef} />
            </div>
            <div className="fixed inset-y-13 left-0 z-40 flex md:hidden shadow-2xl">
              <BrowserPanel engineRef={engineRef} />
            </div>
          </>
        )}

        <div className="min-w-0 flex-1 h-full overflow-hidden">
          {activeView === 'rack' && (
            <ChannelRack
              engineRef={engineRef}
              playheadStep={playheadStep}
              activeChannels={activeChannels}
            />
          )}
          {activeView === 'pianoroll' && (
            <PianoRoll engineRef={engineRef} playheadStep={playheadStep} />
          )}
          {activeView === 'playlist' && <Playlist playheadStep={playheadStep} />}
          {activeView === 'mixer' && <Mixer engineRef={engineRef} />}
        </div>
      </main>

      {/* Subtle shortcut footer inside workspace */}
      <footer className="hidden sm:flex h-6 shrink-0 items-center justify-between border-t border-[#22272f] bg-[#14171b] px-3 text-[10px] text-[#6e7989]">
        <span>
          Espaço: Play/Pause · F5: Playlist · F6: Rack · F7: Piano Roll · F9: Mixer · Ctrl+Z: Desfazer
        </span>
        <span className="font-mono">Z–M / Q–P: Teclado Musical</span>
      </footer>

      {/* Modals / Drawers */}
      <AiStudioDrawer engineRef={engineRef} />
      <AuthProjectsModal userEmail={userEmail} onAuthChange={refreshAuthUser} />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-8 left-4 z-[60] rounded border px-3.5 py-2 text-xs font-medium shadow-xl transition-opacity ${
            toast.kind === 'error'
              ? 'border-red-500/50 bg-[#2a1618] text-red-200'
              : toast.kind === 'success'
                ? 'border-emerald-500/50 bg-[#13241c] text-emerald-200'
                : 'border-[#3a424f] bg-[#1d222a] text-[#e6e9ee]'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
