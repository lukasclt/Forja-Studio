export type WorkspaceView = 'playlist' | 'rack' | 'pianoroll' | 'mixer';

export type TransportMode = 'pattern' | 'song';

export type InstrumentKind =
  | 'drum_kick'
  | 'drum_snare'
  | 'drum_hihat'
  | 'drum_clap'
  | 'synth_bass'
  | 'synth_lead'
  | 'synth_pad'
  | 'sampler';

export type SynthWaveform = 'sawtooth' | 'square' | 'triangle' | 'sine';

export interface SynthParams {
  waveform: SynthWaveform;
  cutoff: number; // Hz 80..12000
  resonance: number; // Q 0.5..16
  attack: number; // seconds
  decay: number;
  sustain: number; // 0..1
  release: number;
  detune: number; // cents
  pitchOffset: number; // semitones
}

export interface Channel {
  id: string;
  name: string;
  color: string;
  kind: InstrumentKind;
  mixerInsert: number; // 1..8
  volume: number; // 0..1
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  synth: SynthParams;
  sampleAssetId?: string;
  sampleUrl?: string;
}

export interface PianoNote {
  id: string;
  midi: number; // 24..96 (C1..C7)
  startStep: number; // in 16th-note steps (float allowed for free grid)
  durationSteps: number; // in 16th-note steps
  velocity: number; // 0.05..1
}

export interface Pattern {
  id: string;
  name: string;
  color: string;
  lengthSteps: 16 | 32 | 64;
  // channelId -> array of boolean or velocity (0..1, 0 means off)
  steps: Record<string, number[]>;
  // channelId -> Piano Roll MIDI notes
  notes: Record<string, PianoNote[]>;
}

export interface PlaylistTrack {
  id: string;
  name: string;
  color: string;
  mute: boolean;
  solo: boolean;
}

export type ClipKind = 'pattern' | 'audio';

export interface PlaylistClip {
  id: string;
  trackId: string;
  kind: ClipKind;
  label: string;
  color: string;
  startBar: number; // 0-indexed bar position (can be fractional in quarter steps)
  durationBars: number;
  patternId?: string;
  audioAssetId?: string;
  audioUrl?: string;
  trimStartSec?: number;
}

export interface EqEffect {
  enabled: boolean;
  lowGain: number; // -12..12 dB
  midGain: number; // -12..12 dB
  highGain: number; // -12..12 dB
}

export interface FilterEffect {
  enabled: boolean;
  type: 'lowpass' | 'highpass';
  frequency: number; // 80..18000 Hz
  resonance: number; // 0.5..14
}

export interface DelayEffect {
  enabled: boolean;
  division: '1/4' | '1/8' | '3/16' | '1/16';
  feedback: number; // 0..0.85
  mix: number; // 0..1
}

export interface ReverbEffect {
  enabled: boolean;
  decay: number; // 0.5..4.5 sec
  mix: number; // 0..1
}

export interface MixerInsert {
  index: number; // 0 = Master, 1..8 = Inserts
  name: string;
  volume: number; // 0..1.25 (1 = 0dB unity)
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  eq: EqEffect;
  filter: FilterEffect;
  delay: DelayEffect;
  reverb: ReverbEffect;
}

export type AssetSource = 'builtin' | 'upload' | 'gemini_ai' | 'export';

export interface AudioAsset {
  id: string;
  name: string;
  source: AssetSource;
  url?: string;
  storagePath?: string;
  mimeType: string;
  durationSec: number;
  bpm?: number;
  promptUsed?: string;
  createdAt: string;
  builtinKind?: InstrumentKind;
}

export interface TimeSignature {
  numerator: number;
  denominator: number;
}

export interface ProjectState {
  projectId: string | null;
  title: string;
  bpm: number;
  timeSignature: TimeSignature;
  swing: number; // 0..0.65
  channels: Channel[];
  patterns: Pattern[];
  playlistTracks: PlaylistTrack[];
  playlistClips: PlaylistClip[];
  mixer: MixerInsert[];
}

export type PianoTool = 'pencil' | 'eraser' | 'select';
export type PlaylistTool = 'draw' | 'slice' | 'erase';
export type QuantizeValue = '1/4' | '1/8' | '1/16' | '1/32' | 'free';

export interface ClipboardData {
  kind: 'notes' | 'clips';
  notes?: PianoNote[];
  clips?: PlaylistClip[];
  channelId?: string;
}

export interface SavedProjectSummary {
  id: string;
  title: string;
  bpm: number;
  timeSignature: TimeSignature;
  updatedAt: string;
  storage: 'local' | 'supabase';
}

export interface AppCapabilities {
  geminiConfigured: boolean;
  supabaseServerConfigured: boolean;
}
