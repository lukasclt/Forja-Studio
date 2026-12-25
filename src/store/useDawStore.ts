import { create } from 'zustand';
import { temporal } from 'zundo';
import type {
  AudioAsset,
  Channel,
  ClipboardData,
  InstrumentKind,
  MixerInsert,
  Pattern,
  PianoNote,
  PianoTool,
  PlaylistClip,
  PlaylistTool,
  PlaylistTrack,
  ProjectState,
  QuantizeValue,
  TimeSignature,
  TransportMode,
  WorkspaceView,
} from '../types/daw';
import { BUILTIN_ASSETS, createDefaultProject, createEmptyProject } from '../data/defaultProject';
import { clamp, makeId, normalizeNotes, splitClipRange } from '../utils/music';
import { parseProjectFile, serializeProjectFile } from '../utils/projectFile';

interface DawUiState {
  activeView: WorkspaceView;
  browserOpen: boolean;
  aiDrawerOpen: boolean;
  authModalOpen: boolean;
  activePatternId: string;
  selectedChannelId: string;
  selectedMixerInsert: number;
  transportMode: TransportMode;
  isPlaying: boolean;
  isRecording: boolean;
  loopEnabled: boolean;
  metronomeEnabled: boolean;
  pianoTool: PianoTool;
  playlistTool: PlaylistTool;
  quantize: QuantizeValue;
  ghostNotes: boolean;
  playlistZoom: number; // px per bar
  selectedNoteIds: string[];
  selectedClipIds: string[];
  clipboard: ClipboardData | null;
  assets: AudioAsset[];
  dirty: boolean;
  projectsVersion: number;
  toast: { message: string; kind: 'info' | 'success' | 'error' } | null;
}

export interface DawStore extends DawUiState {
  project: ProjectState;

  // UI / View
  setActiveView: (view: WorkspaceView) => void;
  toggleBrowser: () => void;
  setAiDrawerOpen: (open: boolean) => void;
  setAuthModalOpen: (open: boolean) => void;
  setToast: (message: string | null, kind?: 'info' | 'success' | 'error') => void;
  setDirty: (dirty: boolean) => void;

  // Transport
  setTransportMode: (mode: TransportMode) => void;
  setIsPlaying: (playing: boolean) => void;
  setIsRecording: (recording: boolean) => void;
  toggleLoop: () => void;
  toggleMetronome: () => void;
  setBpm: (bpm: number) => void;
  setTimeSignature: (sig: TimeSignature) => void;
  setSwing: (swing: number) => void;
  setProjectTitle: (title: string) => void;

  // Patterns
  setActivePattern: (id: string) => void;
  createPattern: (name?: string) => string;
  duplicatePattern: (id: string) => string | null;
  renamePattern: (id: string, name: string) => void;
  setPatternLength: (id: string, lengthSteps: 16 | 32 | 64) => void;
  deletePattern: (id: string) => void;

  // Channels & Step Sequencer
  selectChannel: (id: string) => void;
  toggleStep: (patternId: string, channelId: string, stepIndex: number, velocity?: number) => void;
  setStepVelocity: (patternId: string, channelId: string, stepIndex: number, velocity: number) => void;
  setChannelSteps: (patternId: string, channelId: string, steps: number[]) => void;
  clearChannelSteps: (patternId: string, channelId: string) => void;
  updateChannel: (id: string, patch: Partial<Channel>) => void;
  addChannel: (opts: {
    name: string;
    kind: InstrumentKind;
    color?: string;
    sampleAssetId?: string;
    sampleUrl?: string;
  }) => string;
  removeChannel: (id: string) => void;

  // Piano Roll
  setPianoTool: (tool: PianoTool) => void;
  setQuantize: (q: QuantizeValue) => void;
  toggleGhostNotes: () => void;
  addNote: (patternId: string, channelId: string, note: Omit<PianoNote, 'id'>) => string;
  replaceChannelNotes: (patternId: string, channelId: string, notes: Omit<PianoNote, 'id'>[]) => void;
  updateNote: (patternId: string, channelId: string, noteId: string, patch: Partial<PianoNote>) => void;
  deleteNotes: (patternId: string, channelId: string, noteIds: string[]) => void;
  moveSelectedNotes: (patternId: string, channelId: string, deltaStep: number, deltaMidi: number) => void;
  setSelectedNoteIds: (ids: string[]) => void;

  // Playlist
  setPlaylistTool: (tool: PlaylistTool) => void;
  setPlaylistZoom: (zoom: number) => void;
  addPlaylistTrack: () => void;
  updatePlaylistTrack: (id: string, patch: Partial<PlaylistTrack>) => void;
  addPlaylistClip: (clip: Omit<PlaylistClip, 'id'>) => string;
  updatePlaylistClip: (id: string, patch: Partial<PlaylistClip>) => void;
  slicePlaylistClip: (id: string, cutBar: number) => void;
  deleteClips: (ids: string[]) => void;
  duplicateClips: (ids: string[]) => void;
  setSelectedClipIds: (ids: string[]) => void;

  // Copy / Paste
  copySelection: () => void;
  pasteSelection: () => void;
  deleteSelection: () => void;

  // Mixer
  selectMixerInsert: (index: number) => void;
  updateMixerInsert: (index: number, patch: Partial<MixerInsert>) => void;

  // Assets & Projects
  addAsset: (asset: AudioAsset) => void;
  removeAsset: (id: string) => void;
  bumpProjectsVersion: () => void;
  loadProject: (project: ProjectState, opts?: { dirty?: boolean }) => void;
  loadDemoProject: () => void;
  resetProject: () => void;
}

const CHANNEL_COLORS = [
  '#d97706',
  '#0284c7',
  '#059669',
  '#c2410c',
  '#7c3aed',
  '#0d9488',
  '#db2777',
  '#65a30d',
];

const ACTIVE_SESSION_KEY = 'forja_studio_active_session_v1';
const VALID_VIEWS: ReadonlySet<WorkspaceView> = new Set(['playlist', 'rack', 'pianoroll', 'mixer']);

interface PersistedSession {
  project: ProjectState;
  activePatternId: string;
  selectedChannelId: string;
  activeView: WorkspaceView;
  dirty: boolean;
}

function loadActiveSession(): PersistedSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession> & { project?: unknown };
    if (!parsed || typeof parsed !== 'object' || !parsed.project) return null;
    const validated = parseProjectFile(JSON.stringify(parsed.project), {
      preserveProjectId: true,
    });
    if (!validated.ok) return null;
    const project = validated.project;
    const activePatternId = project.patterns.some((p) => p.id === parsed.activePatternId)
      ? (parsed.activePatternId as string)
      : project.patterns[0].id;
    const selectedChannelId = project.channels.some((c) => c.id === parsed.selectedChannelId)
      ? (parsed.selectedChannelId as string)
      : project.channels[0]?.id ?? '';
    const activeView: WorkspaceView =
      typeof parsed.activeView === 'string' && VALID_VIEWS.has(parsed.activeView as WorkspaceView)
        ? (parsed.activeView as WorkspaceView)
        : 'rack';
    return {
      project,
      activePatternId,
      selectedChannelId,
      activeView,
      dirty: Boolean(parsed.dirty),
    };
  } catch {
    return null;
  }
}

function persistActiveSession(state: {
  project: ProjectState;
  activePatternId: string;
  selectedChannelId: string;
  activeView: WorkspaceView;
  dirty: boolean;
}): void {
  if (typeof window === 'undefined') return;
  try {
    const envelope = JSON.parse(serializeProjectFile(state.project)) as { project: ProjectState };
    const payload: PersistedSession = {
      project: envelope.project,
      activePatternId: state.activePatternId,
      selectedChannelId: state.selectedChannelId,
      activeView: state.activeView,
      dirty: state.dirty,
    };
    window.localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

const restoredSession = loadActiveSession();
const initialProject = restoredSession?.project ?? createDefaultProject();
const initialPatternId = restoredSession?.activePatternId ?? initialProject.patterns[0].id;
const initialChannelId =
  restoredSession?.selectedChannelId ??
  initialProject.channels[4]?.id ??
  initialProject.channels[0]?.id ??
  '';
const initialActiveView: WorkspaceView = restoredSession?.activeView ?? 'rack';
const initialDirty = restoredSession?.dirty ?? false;

function resizeSteps(arr: number[] | undefined, length: number): number[] {
  const base = arr ? arr.slice(0, length) : [];
  while (base.length < length) base.push(0);
  return base;
}

export const useDawStore = create<DawStore>()(
  temporal(
    (set, get) => ({
      project: initialProject,

      activeView: initialActiveView,
      browserOpen: typeof window === 'undefined' ? true : window.innerWidth >= 768,
      aiDrawerOpen: false,
      authModalOpen: false,
      activePatternId: initialPatternId,
      selectedChannelId: initialChannelId,
      selectedMixerInsert: 0,
      transportMode: 'pattern',
      isPlaying: false,
      isRecording: false,
      loopEnabled: true,
      metronomeEnabled: false,
      pianoTool: 'pencil',
      playlistTool: 'draw',
      quantize: '1/16',
      ghostNotes: true,
      playlistZoom: 120,
      selectedNoteIds: [],
      selectedClipIds: [],
      clipboard: null,
      assets: BUILTIN_ASSETS,
      dirty: initialDirty,
      projectsVersion: 0,
      toast: null,

      setActiveView: (view) => set({ activeView: view }),
      toggleBrowser: () => set((s) => ({ browserOpen: !s.browserOpen })),
      setAiDrawerOpen: (open) => set({ aiDrawerOpen: open }),
      setAuthModalOpen: (open) => set({ authModalOpen: open }),
      setToast: (message, kind = 'info') =>
        set({ toast: message ? { message, kind } : null }),
      setDirty: (dirty) => set({ dirty }),

      setTransportMode: (mode) => set({ transportMode: mode }),
      setIsPlaying: (playing) => set({ isPlaying: playing }),
      setIsRecording: (recording) => set({ isRecording: recording }),
      toggleLoop: () => set((s) => ({ loopEnabled: !s.loopEnabled })),
      toggleMetronome: () => set((s) => ({ metronomeEnabled: !s.metronomeEnabled })),

      setBpm: (bpm) =>
        set((s) => ({
          project: { ...s.project, bpm: clamp(Math.round(bpm), 40, 240) },
          dirty: true,
        })),

      setTimeSignature: (sig) =>
        set((s) => ({
          project: { ...s.project, timeSignature: sig },
          dirty: true,
        })),

      setSwing: (swing) =>
        set((s) => ({
          project: { ...s.project, swing: clamp(swing, 0, 0.65) },
          dirty: true,
        })),

      setProjectTitle: (title) =>
        set((s) => ({
          project: { ...s.project, title: title.slice(0, 80) },
          dirty: true,
        })),

      setActivePattern: (id) => set({ activePatternId: id, selectedNoteIds: [] }),

      createPattern: (name) => {
        const s = get();
        const id = makeId('pat');
        const nextNum = s.project.patterns.length + 1;
        const steps: Record<string, number[]> = {};
        const notes: Record<string, PianoNote[]> = {};
        for (const ch of s.project.channels) {
          steps[ch.id] = Array(16).fill(0);
          notes[ch.id] = [];
        }
        const newPat: Pattern = {
          id,
          name: name?.trim() || `Pattern ${nextNum}`,
          color: CHANNEL_COLORS[(nextNum - 1) % CHANNEL_COLORS.length],
          lengthSteps: 16,
          steps,
          notes,
        };
        set({
          project: {
            ...s.project,
            patterns: [...s.project.patterns, newPat],
          },
          activePatternId: id,
          dirty: true,
        });
        return id;
      },

      duplicatePattern: (id) => {
        const s = get();
        const source = s.project.patterns.find((p) => p.id === id);
        if (!source) return null;
        const newId = makeId('pat');
        const clonedSteps: Record<string, number[]> = {};
        const clonedNotes: Record<string, PianoNote[]> = {};
        for (const [k, v] of Object.entries(source.steps)) {
          clonedSteps[k] = [...v];
        }
        for (const [k, v] of Object.entries(source.notes)) {
          clonedNotes[k] = v.map((n) => ({ ...n, id: makeId('note') }));
        }
        const copy: Pattern = {
          ...source,
          id: newId,
          name: `${source.name} (Cópia)`,
          steps: clonedSteps,
          notes: clonedNotes,
        };
        set({
          project: { ...s.project, patterns: [...s.project.patterns, copy] },
          activePatternId: newId,
          dirty: true,
        });
        return newId;
      },

      renamePattern: (id, name) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) =>
              p.id === id ? { ...p, name: name.trim().slice(0, 60) || p.name } : p
            ),
            playlistClips: s.project.playlistClips.map((c) =>
              c.kind === 'pattern' && c.patternId === id
                ? { ...c, label: name.trim().slice(0, 60) || c.label }
                : c
            ),
          },
          dirty: true,
        })),

      setPatternLength: (id, lengthSteps) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== id) return p;
              const nextSteps: Record<string, number[]> = {};
              for (const ch of s.project.channels) {
                nextSteps[ch.id] = resizeSteps(p.steps[ch.id], lengthSteps);
              }
              return { ...p, lengthSteps, steps: nextSteps };
            }),
          },
          dirty: true,
        })),

      deletePattern: (id) =>
        set((s) => {
          if (s.project.patterns.length <= 1) return s;
          const remaining = s.project.patterns.filter((p) => p.id !== id);
          return {
            project: {
              ...s.project,
              patterns: remaining,
              playlistClips: s.project.playlistClips.filter((c) => c.patternId !== id),
            },
            activePatternId:
              s.activePatternId === id ? remaining[0].id : s.activePatternId,
            dirty: true,
          };
        }),

      selectChannel: (id) => set({ selectedChannelId: id, selectedNoteIds: [] }),

      toggleStep: (patternId, channelId, stepIndex, velocity = 0.85) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const current = resizeSteps(p.steps[channelId], p.lengthSteps);
              current[stepIndex] = current[stepIndex] > 0 ? 0 : clamp(velocity, 0.1, 1);
              return {
                ...p,
                steps: { ...p.steps, [channelId]: current },
              };
            }),
          },
          dirty: true,
        })),

      setStepVelocity: (patternId, channelId, stepIndex, velocity) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const current = resizeSteps(p.steps[channelId], p.lengthSteps);
              current[stepIndex] = velocity <= 0 ? 0 : clamp(velocity, 0.05, 1);
              return { ...p, steps: { ...p.steps, [channelId]: current } };
            }),
          },
          dirty: true,
        })),

      setChannelSteps: (patternId, channelId, steps) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const next = resizeSteps(
                steps.map((v) => clamp(Number(v) || 0, 0, 1)),
                p.lengthSteps
              );
              return { ...p, steps: { ...p.steps, [channelId]: next } };
            }),
          },
          dirty: true,
        })),

      clearChannelSteps: (patternId, channelId) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) =>
              p.id === patternId
                ? {
                    ...p,
                    steps: { ...p.steps, [channelId]: Array(p.lengthSteps).fill(0) },
                  }
                : p
            ),
          },
          dirty: true,
        })),

      updateChannel: (id, patch) =>
        set((s) => ({
          project: {
            ...s.project,
            channels: s.project.channels.map((ch) =>
              ch.id === id ? { ...ch, ...patch } : ch
            ),
          },
          dirty: true,
        })),

      addChannel: ({ name, kind, color, sampleAssetId, sampleUrl }) => {
        const s = get();
        const id = makeId('ch');
        const nextIdx = s.project.channels.length;
        const newChannel: Channel = {
          id,
          name: name.slice(0, 40),
          color: color ?? CHANNEL_COLORS[nextIdx % CHANNEL_COLORS.length],
          kind,
          mixerInsert: (nextIdx % 8) + 1,
          volume: 0.82,
          pan: 0,
          mute: false,
          solo: false,
          sampleAssetId,
          sampleUrl,
          synth: {
            waveform: kind === 'synth_pad' ? 'sawtooth' : kind === 'synth_bass' ? 'sawtooth' : 'square',
            cutoff: kind === 'synth_bass' ? 750 : 2800,
            resonance: kind === 'synth_bass' ? 2.4 : 1.2,
            attack: kind === 'synth_pad' ? 0.14 : 0.008,
            decay: 0.25,
            sustain: 0.55,
            release: kind === 'synth_pad' ? 0.5 : 0.16,
            detune: 5,
            pitchOffset: 0,
          },
        };
        set({
          project: {
            ...s.project,
            channels: [...s.project.channels, newChannel],
            patterns: s.project.patterns.map((p) => ({
              ...p,
              steps: { ...p.steps, [id]: Array(p.lengthSteps).fill(0) },
              notes: { ...p.notes, [id]: [] },
            })),
          },
          selectedChannelId: id,
          dirty: true,
        });
        return id;
      },

      removeChannel: (id) =>
        set((s) => {
          if (s.project.channels.length <= 1) return s;
          const remaining = s.project.channels.filter((c) => c.id !== id);
          return {
            project: {
              ...s.project,
              channels: remaining,
              patterns: s.project.patterns.map((p) => {
                const nextSteps = { ...p.steps };
                const nextNotes = { ...p.notes };
                delete nextSteps[id];
                delete nextNotes[id];
                return { ...p, steps: nextSteps, notes: nextNotes };
              }),
            },
            selectedChannelId:
              s.selectedChannelId === id ? remaining[0].id : s.selectedChannelId,
            dirty: true,
          };
        }),

      setPianoTool: (tool) => set({ pianoTool: tool }),
      setQuantize: (q) => set({ quantize: q }),
      toggleGhostNotes: () => set((s) => ({ ghostNotes: !s.ghostNotes })),

      addNote: (patternId, channelId, note) => {
        const id = makeId('note');
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const existing = p.notes[channelId] ?? [];
              const next = normalizeNotes(
                [...existing, { ...note, id }],
                p.lengthSteps
              );
              return { ...p, notes: { ...p.notes, [channelId]: next } };
            }),
          },
          dirty: true,
        }));
        return id;
      },

      replaceChannelNotes: (patternId, channelId, incoming) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const normalized = normalizeNotes(
                incoming.map((n) => ({ ...n, id: makeId('note') })),
                p.lengthSteps
              );
              return { ...p, notes: { ...p.notes, [channelId]: normalized } };
            }),
          },
          selectedNoteIds: [],
          dirty: true,
        })),

      updateNote: (patternId, channelId, noteId, patch) =>
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const list = (p.notes[channelId] ?? []).map((n) =>
                n.id === noteId ? { ...n, ...patch } : n
              );
              return {
                ...p,
                notes: {
                  ...p.notes,
                  [channelId]: normalizeNotes(list, p.lengthSteps),
                },
              };
            }),
          },
          dirty: true,
        })),

      deleteNotes: (patternId, channelId, noteIds) => {
        const idSet = new Set(noteIds);
        set((s) => ({
          project: {
            ...s.project,
            patterns: s.project.patterns.map((p) => {
              if (p.id !== patternId) return p;
              const next = (p.notes[channelId] ?? []).filter((n) => !idSet.has(n.id));
              return { ...p, notes: { ...p.notes, [channelId]: next } };
            }),
          },
          selectedNoteIds: s.selectedNoteIds.filter((id) => !idSet.has(id)),
          dirty: true,
        }));
      },

      moveSelectedNotes: (patternId, channelId, deltaStep, deltaMidi) =>
        set((s) => {
          const sel = new Set(s.selectedNoteIds);
          if (sel.size === 0) return s;
          return {
            project: {
              ...s.project,
              patterns: s.project.patterns.map((p) => {
                if (p.id !== patternId) return p;
                const moved = (p.notes[channelId] ?? []).map((n) =>
                  sel.has(n.id)
                    ? {
                        ...n,
                        startStep: clamp(n.startStep + deltaStep, 0, p.lengthSteps - 0.25),
                        midi: clamp(n.midi + deltaMidi, 24, 96),
                      }
                    : n
                );
                return {
                  ...p,
                  notes: { ...p.notes, [channelId]: normalizeNotes(moved, p.lengthSteps) },
                };
              }),
            },
            dirty: true,
          };
        }),

      setSelectedNoteIds: (ids) => set({ selectedNoteIds: ids }),

      setPlaylistTool: (tool) => set({ playlistTool: tool }),
      setPlaylistZoom: (zoom) => set({ playlistZoom: clamp(zoom, 64, 240) }),

      addPlaylistTrack: () =>
        set((s) => {
          const nextNum = s.project.playlistTracks.length + 1;
          return {
            project: {
              ...s.project,
              playlistTracks: [
                ...s.project.playlistTracks,
                {
                  id: makeId('trk'),
                  name: `Track ${nextNum}`,
                  color: CHANNEL_COLORS[(nextNum - 1) % CHANNEL_COLORS.length],
                  mute: false,
                  solo: false,
                },
              ],
            },
            dirty: true,
          };
        }),

      updatePlaylistTrack: (id, patch) =>
        set((s) => ({
          project: {
            ...s.project,
            playlistTracks: s.project.playlistTracks.map((t) =>
              t.id === id ? { ...t, ...patch } : t
            ),
          },
          dirty: true,
        })),

      addPlaylistClip: (clip) => {
        const id = makeId('clip');
        set((s) => ({
          project: {
            ...s.project,
            playlistClips: [...s.project.playlistClips, { ...clip, id }],
          },
          dirty: true,
        }));
        return id;
      },

      updatePlaylistClip: (id, patch) =>
        set((s) => ({
          project: {
            ...s.project,
            playlistClips: s.project.playlistClips.map((c) =>
              c.id === id ? { ...c, ...patch } : c
            ),
          },
          dirty: true,
        })),

      slicePlaylistClip: (id, cutBar) =>
        set((s) => {
          const target = s.project.playlistClips.find((c) => c.id === id);
          if (!target) return s;
          const split = splitClipRange(target.startBar, target.durationBars, cutBar);
          if (!split) return s;
          const leftClip: PlaylistClip = {
            ...target,
            startBar: split.left[0],
            durationBars: split.left[1],
          };
          const rightClip: PlaylistClip = {
            ...target,
            id: makeId('clip'),
            startBar: split.right[0],
            durationBars: split.right[1],
            trimStartSec:
              target.kind === 'audio'
                ? (target.trimStartSec ?? 0) +
                  split.left[1] * ((60 / s.project.bpm) * s.project.timeSignature.numerator)
                : undefined,
          };
          return {
            project: {
              ...s.project,
              playlistClips: s.project.playlistClips.flatMap((c) =>
                c.id === id ? [leftClip, rightClip] : [c]
              ),
            },
            dirty: true,
          };
        }),

      deleteClips: (ids) => {
        const setIds = new Set(ids);
        set((s) => ({
          project: {
            ...s.project,
            playlistClips: s.project.playlistClips.filter((c) => !setIds.has(c.id)),
          },
          selectedClipIds: s.selectedClipIds.filter((id) => !setIds.has(id)),
          dirty: true,
        }));
      },

      duplicateClips: (ids) => {
        const setIds = new Set(ids);
        set((s) => {
          const clones: PlaylistClip[] = s.project.playlistClips
            .filter((c) => setIds.has(c.id))
            .map((c) => ({
              ...c,
              id: makeId('clip'),
              startBar: c.startBar + c.durationBars,
            }));
          if (clones.length === 0) return s;
          return {
            project: {
              ...s.project,
              playlistClips: [...s.project.playlistClips, ...clones],
            },
            selectedClipIds: clones.map((c) => c.id),
            dirty: true,
          };
        });
      },

      setSelectedClipIds: (ids) => set({ selectedClipIds: ids }),

      copySelection: () => {
        const s = get();
        if (s.activeView === 'pianoroll' && s.selectedNoteIds.length > 0) {
          const pat = s.project.patterns.find((p) => p.id === s.activePatternId);
          const list = pat?.notes[s.selectedChannelId] ?? [];
          const sel = new Set(s.selectedNoteIds);
          const copied = list.filter((n) => sel.has(n.id)).map((n) => ({ ...n }));
          if (copied.length > 0) {
            set({
              clipboard: { kind: 'notes', notes: copied, channelId: s.selectedChannelId },
              toast: { message: `${copied.length} nota(s) copiada(s)`, kind: 'info' },
            });
          }
        } else if (s.activeView === 'playlist' && s.selectedClipIds.length > 0) {
          const sel = new Set(s.selectedClipIds);
          const copied = s.project.playlistClips.filter((c) => sel.has(c.id)).map((c) => ({ ...c }));
          if (copied.length > 0) {
            set({
              clipboard: { kind: 'clips', clips: copied },
              toast: { message: `${copied.length} clipe(s) copiado(s)`, kind: 'info' },
            });
          }
        }
      },

      pasteSelection: () => {
        const s = get();
        if (!s.clipboard) return;
        if (s.clipboard.kind === 'notes' && s.clipboard.notes?.length) {
          const pat = s.project.patterns.find((p) => p.id === s.activePatternId);
          if (!pat) return;
          const minStart = Math.min(...s.clipboard.notes.map((n) => n.startStep));
          const maxEnd = Math.max(...s.clipboard.notes.map((n) => n.startStep + n.durationSteps));
          const offset = Math.min(4, maxEnd - minStart);
          const pasted = s.clipboard.notes.map((n) => ({
            ...n,
            id: makeId('note'),
            startStep: clamp(n.startStep + offset, 0, pat.lengthSteps - 0.25),
          }));
          set({
            project: {
              ...s.project,
              patterns: s.project.patterns.map((p) =>
                p.id === s.activePatternId
                  ? {
                      ...p,
                      notes: {
                        ...p.notes,
                        [s.selectedChannelId]: normalizeNotes(
                          [...(p.notes[s.selectedChannelId] ?? []), ...pasted],
                          p.lengthSteps
                        ),
                      },
                    }
                  : p
              ),
            },
            selectedNoteIds: pasted.map((n) => n.id),
            dirty: true,
            toast: { message: `${pasted.length} nota(s) colada(s)`, kind: 'success' },
          });
        } else if (s.clipboard.kind === 'clips' && s.clipboard.clips?.length) {
          const pasted = s.clipboard.clips.map((c) => ({
            ...c,
            id: makeId('clip'),
            startBar: c.startBar + c.durationBars,
          }));
          set({
            project: {
              ...s.project,
              playlistClips: [...s.project.playlistClips, ...pasted],
            },
            selectedClipIds: pasted.map((c) => c.id),
            dirty: true,
            toast: { message: `${pasted.length} clipe(s) colado(s)`, kind: 'success' },
          });
        }
      },

      deleteSelection: () => {
        const s = get();
        if (s.activeView === 'pianoroll' && s.selectedNoteIds.length > 0) {
          s.deleteNotes(s.activePatternId, s.selectedChannelId, s.selectedNoteIds);
        } else if (s.activeView === 'playlist' && s.selectedClipIds.length > 0) {
          s.deleteClips(s.selectedClipIds);
        }
      },

      selectMixerInsert: (index) => set({ selectedMixerInsert: index }),

      updateMixerInsert: (index, patch) =>
        set((s) => ({
          project: {
            ...s.project,
            mixer: s.project.mixer.map((m) =>
              m.index === index ? { ...m, ...patch } : m
            ),
          },
          dirty: true,
        })),

      addAsset: (asset) =>
        set((s) => ({
          assets: [asset, ...s.assets.filter((a) => a.id !== asset.id)],
        })),

      removeAsset: (id) =>
        set((s) => ({
          assets: s.assets.filter((a) => a.id !== id),
        })),

      bumpProjectsVersion: () =>
        set((s) => ({ projectsVersion: s.projectsVersion + 1 })),

      loadProject: (project, opts) => {
        const nextPatternId = project.patterns[0]?.id ?? 'pat_1';
        const nextChannelId = project.channels[0]?.id ?? '';
        const nextDirty = opts?.dirty ?? false;
        set({
          project,
          activePatternId: nextPatternId,
          selectedChannelId: nextChannelId,
          selectedNoteIds: [],
          selectedClipIds: [],
          dirty: nextDirty,
        });
        persistActiveSession({
          project,
          activePatternId: nextPatternId,
          selectedChannelId: nextChannelId,
          activeView: get().activeView,
          dirty: nextDirty,
        });
        if (!opts?.dirty) {
          useDawStore.temporal.getState().clear();
        }
      },

      loadDemoProject: () => {
        const fresh = createDefaultProject();
        const nextPatternId = fresh.patterns[0].id;
        const nextChannelId = fresh.channels[4]?.id ?? fresh.channels[0].id;
        set({
          project: fresh,
          activePatternId: nextPatternId,
          selectedChannelId: nextChannelId,
          selectedNoteIds: [],
          selectedClipIds: [],
          dirty: false,
        });
        persistActiveSession({
          project: fresh,
          activePatternId: nextPatternId,
          selectedChannelId: nextChannelId,
          activeView: get().activeView,
          dirty: false,
        });
        useDawStore.temporal.getState().clear();
      },

      resetProject: () => {
        const empty = createEmptyProject();
        const nextPatternId = empty.patterns[0].id;
        const nextChannelId = empty.channels[0]?.id ?? '';
        set({
          project: empty,
          activePatternId: nextPatternId,
          selectedChannelId: nextChannelId,
          selectedNoteIds: [],
          selectedClipIds: [],
          dirty: false,
        });
        persistActiveSession({
          project: empty,
          activePatternId: nextPatternId,
          selectedChannelId: nextChannelId,
          activeView: get().activeView,
          dirty: false,
        });
        useDawStore.temporal.getState().clear();
      },
    }),
    {
      // Undo/Redo only tracks musical project state, never ephemeral playback/UI toggles
      partialize: (state) => ({ project: state.project }),
      limit: 60,
    }
  )
);

if (typeof window !== 'undefined') {
  let persistTimer: number | null = null;
  let lastSnapshot = {
    project: useDawStore.getState().project,
    activePatternId: useDawStore.getState().activePatternId,
    selectedChannelId: useDawStore.getState().selectedChannelId,
    activeView: useDawStore.getState().activeView,
    dirty: useDawStore.getState().dirty,
  };

  useDawStore.subscribe((state) => {
    if (
      state.project === lastSnapshot.project &&
      state.activePatternId === lastSnapshot.activePatternId &&
      state.selectedChannelId === lastSnapshot.selectedChannelId &&
      state.activeView === lastSnapshot.activeView &&
      state.dirty === lastSnapshot.dirty
    ) {
      return;
    }
    lastSnapshot = {
      project: state.project,
      activePatternId: state.activePatternId,
      selectedChannelId: state.selectedChannelId,
      activeView: state.activeView,
      dirty: state.dirty,
    };
    if (persistTimer !== null) {
      window.clearTimeout(persistTimer);
    }
    persistTimer = window.setTimeout(() => {
      persistTimer = null;
      persistActiveSession(useDawStore.getState());
    }, 200);
  });

  const flushSession = () => {
    if (persistTimer !== null) {
      window.clearTimeout(persistTimer);
      persistTimer = null;
      persistActiveSession(useDawStore.getState());
    }
  };
  window.addEventListener('pagehide', flushSession);
  window.addEventListener('beforeunload', flushSession);
}
