import type { Channel } from '../types/daw';
import { clamp, encodeWavFromChannels, stepDurationSec } from '../utils/music';
import { createReverbImpulse, triggerInstrument } from './instruments';

export type LoopStyle = 'trap' | 'house' | 'lofi' | 'synthwave' | 'funk' | 'ambient';

const KEY_TO_SEMITONE: Record<string, number> = {
  c: 0,
  'c#': 1,
  db: 1,
  d: 2,
  'd#': 3,
  eb: 3,
  e: 4,
  f: 5,
  'f#': 6,
  gb: 6,
  g: 7,
  'g#': 8,
  ab: 8,
  a: 9,
  'a#': 10,
  bb: 10,
  b: 11,
};

export interface ParsedScale {
  rootSemitone: number;
  isMinor: boolean;
  intervals: number[];
  label: string;
}

export function parseKeyAndScale(rawKey: string): ParsedScale {
  const clean = rawKey.trim();
  const match = clean.match(/^([A-Ga-g][#b]?)\s*(minor|menor|major|maior|min|maj|m)?/i);
  const rootToken = match ? match[1].toLowerCase() : 'd';
  const qualityToken = match?.[2]?.toLowerCase() ?? 'm';
  const rootSemitone = KEY_TO_SEMITONE[rootToken] ?? 2; // Default D
  const isMinor =
    qualityToken === 'm' ||
    qualityToken === 'min' ||
    qualityToken === 'minor' ||
    qualityToken === 'menor';

  const intervals = isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const displayRoot = (match?.[1] ?? 'D').replace(/^./, (c) => c.toUpperCase());
  return {
    rootSemitone,
    isMinor,
    intervals,
    label: `${displayRoot}${isMinor ? 'm' : ''}`,
  };
}

export function inferLoopStyle(prompt: string, genre: string): LoopStyle {
  const text = `${prompt} ${genre}`.toLowerCase();
  if (/(funk|carioca|tambor|150)/.test(text)) return 'funk';
  if (/(house|techno|club|4\/4|disco)/.test(text)) return 'house';
  if (/(lo-fi|lofi|jazz|vinil|rhodes|suave|chill)/.test(text)) return 'lofi';
  if (/(synthwave|retro|80s|anos\s*80|arpej|neon|vapor)/.test(text)) return 'synthwave';
  if (/(ambient|pad|atmo|cinema|escuro|drone|textura)/.test(text)) return 'ambient';
  if (/(trap|808|drill|boom\s*bap)/.test(text)) return 'trap';
  return 'trap';
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed || 123456789;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function degreeMidi(scale: ParsedScale, octave: number, degree: number): number {
  const len = scale.intervals.length;
  const wrappedDeg = ((degree % len) + len) % len;
  const octShift = Math.floor(degree / len);
  return 12 * (octave + 1 + octShift) + scale.rootSemitone + scale.intervals[wrappedDeg];
}

function makeTempChannel(
  id: string,
  kind: Channel['kind'],
  volume: number,
  pan = 0,
  synthOverride?: Partial<Channel['synth']>
): Channel {
  return {
    id,
    name: id,
    color: '#f59e0b',
    kind,
    mixerInsert: 0,
    volume,
    pan,
    mute: false,
    solo: false,
    synth: {
      waveform: kind === 'synth_pad' || kind === 'synth_bass' ? 'sawtooth' : 'square',
      cutoff: kind === 'synth_bass' ? 680 : 2400,
      resonance: 1.8,
      attack: kind === 'synth_pad' ? 0.12 : 0.008,
      decay: 0.28,
      sustain: 0.55,
      release: kind === 'synth_pad' ? 0.5 : 0.18,
      detune: 6,
      pitchOffset: 0,
      ...synthOverride,
    },
  };
}

export interface LocalLoopOptions {
  prompt: string;
  genre: string;
  musicalKey: string;
  bpm: number;
  bars: 4 | 8;
}

export interface LocalLoopResult {
  blob: Blob;
  url: string;
  name: string;
  durationSec: number;
  style: LoopStyle;
  summary: string;
}

export async function generateLocalAudioLoop(opts: LocalLoopOptions): Promise<LocalLoopResult> {
  const bpm = clamp(Math.round(opts.bpm || 128), 50, 220);
  const bars = opts.bars === 8 ? 8 : 4;
  const style = inferLoopStyle(opts.prompt, opts.genre);
  const scale = parseKeyAndScale(opts.musicalKey);
  const rng = createRng(hashSeed(`${opts.prompt}|${opts.genre}|${scale.label}|${bpm}|${bars}`));

  const stepDur = stepDurationSec(bpm);
  const totalSteps = bars * 16;
  const loopDurationSec = totalSteps * stepDur;
  const sampleRate = 44100;
  const totalFrames = Math.ceil(loopDurationSec * sampleRate);
  const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

  // Master gentle limiter + subtle room reverb bus
  const masterGain = offline.createGain();
  masterGain.gain.value = 0.88;
  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -2.5;
  limiter.ratio.value = 6;
  masterGain.connect(limiter);
  limiter.connect(offline.destination);

  const reverb = offline.createConvolver();
  reverb.buffer = createReverbImpulse(offline, style === 'ambient' ? 3.2 : style === 'lofi' ? 1.8 : 1.3);
  const reverbWet = offline.createGain();
  reverbWet.gain.value = style === 'ambient' ? 0.42 : style === 'lofi' ? 0.25 : 0.16;
  reverb.connect(reverbWet);
  reverbWet.connect(masterGain);

  const kick = makeTempChannel('kick', 'drum_kick', style === 'lofi' ? 0.72 : 0.9);
  const snare = makeTempChannel('snare', 'drum_snare', 0.68);
  const hat = makeTempChannel('hat', 'drum_hihat', style === 'trap' ? 0.46 : 0.4, 0.14);
  const clap = makeTempChannel('clap', 'drum_clap', 0.56, -0.08);
  const bass = makeTempChannel('bass', 'synth_bass', 0.68, 0, {
    waveform: style === 'lofi' || style === 'ambient' ? 'triangle' : 'sawtooth',
    cutoff: style === 'house' ? 920 : style === 'lofi' ? 460 : 620,
    resonance: style === 'synthwave' ? 3.4 : 2.2,
  });
  const pad = makeTempChannel('pad', 'synth_pad', style === 'ambient' ? 0.52 : 0.38, 0, {
    waveform: style === 'lofi' ? 'triangle' : 'sawtooth',
    cutoff: style === 'lofi' ? 1250 : style === 'ambient' ? 1600 : 2100,
    attack: style === 'ambient' ? 0.35 : 0.12,
    release: style === 'ambient' ? 0.9 : 0.45,
  });
  const lead = makeTempChannel('lead', 'synth_lead', 0.36, 0.08, {
    waveform: style === 'synthwave' ? 'sawtooth' : 'triangle',
    cutoff: style === 'synthwave' ? 3200 : 1900,
    attack: 0.01,
    decay: 0.2,
    sustain: 0.35,
    release: 0.22,
  });

  // Chord progression degrees (4 chords across 4 bars)
  const progPool = scale.isMinor
    ? [
        [0, 5, 6, 4],
        [0, 3, 5, 4],
        [0, 5, 2, 6],
      ]
    : [
        [0, 4, 5, 3],
        [0, 3, 4, 0],
        [0, 5, 3, 4],
      ];
  const prog = progPool[Math.floor(rng() * progPool.length)];

  for (let bar = 0; bar < bars; bar++) {
    const barBaseStep = bar * 16;
    const barTime = barBaseStep * stepDur;
    const deg = prog[bar % prog.length];

    // 1. Pad chords
    if (style !== 'funk') {
      const chordDegrees = [deg, deg + 2, deg + 4, ...(style === 'lofi' || style === 'ambient' ? [deg + 6] : [])];
      for (const cd of chordDegrees) {
        triggerInstrument(offline, {
          channel: pad,
          midi: degreeMidi(scale, 3, cd),
          when: barTime,
          durationSec: stepDur * 15.2,
          velocity: 0.56 + rng() * 0.14,
          destination: style === 'ambient' || style === 'lofi' ? reverb : masterGain,
        });
        if (style !== 'ambient') {
          triggerInstrument(offline, {
            channel: pad,
            midi: degreeMidi(scale, 3, cd),
            when: barTime,
            durationSec: stepDur * 15.2,
            velocity: 0.36,
            destination: masterGain,
          });
        }
      }
    }

    // 2. Bassline
    if (style === 'ambient') {
      triggerInstrument(offline, {
        channel: bass,
        midi: degreeMidi(scale, 2, deg),
        when: barTime,
        durationSec: stepDur * 15.5,
        velocity: 0.65,
        destination: masterGain,
      });
    } else if (style === 'house') {
      for (const s of [2, 6, 10, 14]) {
        triggerInstrument(offline, {
          channel: bass,
          midi: degreeMidi(scale, 2, deg + (s === 14 && rng() > 0.5 ? 2 : 0)),
          when: (barBaseStep + s) * stepDur,
          durationSec: stepDur * 1.6,
          velocity: 0.85,
          destination: masterGain,
        });
      }
    } else if (style === 'synthwave') {
      for (let s = 0; s < 16; s += 2) {
        const oct = s % 4 === 2 ? 2 : 1;
        triggerInstrument(offline, {
          channel: bass,
          midi: degreeMidi(scale, oct + 1, deg),
          when: (barBaseStep + s) * stepDur,
          durationSec: stepDur * 1.4,
          velocity: s % 4 === 0 ? 0.88 : 0.68,
          destination: masterGain,
        });
      }
    } else {
      const hits = style === 'trap' ? [0, 7, 10] : [0, 6, 12];
      hits.forEach((s, idx) => {
        triggerInstrument(offline, {
          channel: bass,
          midi: degreeMidi(scale, 2, deg + (idx === 2 && rng() > 0.55 ? 2 : 0)),
          when: (barBaseStep + s) * stepDur,
          durationSec: stepDur * 3.2,
          velocity: 0.88,
          destination: masterGain,
        });
      });
    }

    // 3. Arpeggio / Melody
    if (style === 'synthwave' || style === 'lofi' || style === 'ambient') {
      const patternStep = style === 'synthwave' ? 2 : 4;
      for (let s = 0; s < 16; s += patternStep) {
        if (style === 'lofi' && rng() < 0.35) continue;
        const noteDeg = deg + [0, 2, 4, 2, 5, 4, 2, 0][(s / patternStep + bar) % 8];
        triggerInstrument(offline, {
          channel: lead,
          midi: degreeMidi(scale, style === 'lofi' ? 4 : 4, noteDeg),
          when: (barBaseStep + s) * stepDur,
          durationSec: stepDur * (style === 'ambient' ? 3.4 : 1.5),
          velocity: 0.42 + rng() * 0.28,
          destination: reverb,
        });
      }
    }

    // 4. Drums
    if (style !== 'ambient') {
      for (let s = 0; s < 16; s++) {
        const t = (barBaseStep + s) * stepDur;
        const playKick =
          style === 'house'
            ? s % 4 === 0
            : style === 'funk'
              ? s === 0 || s === 6 || s === 10
              : style === 'lofi'
                ? s === 0 || s === 10 || (s === 7 && rng() > 0.45)
                : s === 0 || s === 7 || (s === 10 && rng() > 0.25);

        const playSnare =
          style === 'house'
            ? s === 4 || s === 12
            : style === 'funk'
              ? s === 3 || s === 8 || s === 14
              : s === 4 || s === 12;

        const playHat =
          style === 'trap'
            ? s % 2 === 0 || (s >= 12 && rng() > 0.35)
            : style === 'house'
              ? s % 4 === 2
              : style === 'funk'
                ? s % 2 === 0
                : s % 2 === 0;

        if (playKick) {
          triggerInstrument(offline, {
            channel: kick,
            midi: 60,
            when: t,
            durationSec: 0.35,
            velocity: s === 0 ? 0.96 : 0.8,
            destination: masterGain,
          });
        }
        if (playSnare) {
          triggerInstrument(offline, {
            channel: snare,
            midi: 60,
            when: t,
            durationSec: 0.22,
            velocity: 0.82,
            destination: style === 'lofi' ? reverb : masterGain,
          });
          if (style === 'trap' || style === 'house') {
            triggerInstrument(offline, {
              channel: clap,
              midi: 60,
              when: t,
              durationSec: 0.24,
              velocity: 0.6,
              destination: reverb,
            });
          }
        }
        if (playHat) {
          triggerInstrument(offline, {
            channel: hat,
            midi: 60,
            when: t,
            durationSec: 0.09,
            velocity: s % 4 === 0 ? 0.72 : 0.5,
            destination: masterGain,
          });
        }
      }
    }
  }

  const rendered = await offline.startRendering();
  const wavBuffer = encodeWavFromChannels(
    [rendered.getChannelData(0), rendered.getChannelData(1)],
    rendered.sampleRate
  );
  const blob = new Blob([wavBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);

  const labelStyle: Record<LoopStyle, string> = {
    trap: 'Trap',
    house: 'House',
    lofi: 'Lo-Fi',
    synthwave: 'Synthwave',
    funk: 'Funk',
    ambient: 'Ambient',
  };
  const sanitizedPrompt = opts.prompt.trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, ' ').trim();
  let baseName = sanitizedPrompt;
  if (baseName.length > 28) {
    const sliced = baseName.slice(0, 28);
    const lastSpace = sliced.lastIndexOf(' ');
    baseName = (lastSpace >= 12 ? sliced.slice(0, lastSpace) : sliced).trim();
  }
  if (!baseName) {
    baseName = `Loop ${labelStyle[style]}`;
  }
  const name = `${baseName} (${scale.label} · ${bpm} BPM).wav`;

  return {
    blob,
    url,
    name,
    durationSec: loopDurationSec,
    style,
    summary: `Loop ${labelStyle[style]} renderizado localmente em ${scale.label}, ${bpm} BPM (${bars} compassos, .wav estéreo 44.1kHz).`,
  };
}
