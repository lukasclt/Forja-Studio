import type { PianoNote, QuantizeValue, TimeSignature } from '../types/daw';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const BLACK_KEY_CLASSES = new Set([1, 3, 6, 8, 10]);

export function makeId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 9);
  const stamp = Date.now().toString(36).slice(-4);
  return `${prefix}_${stamp}${rand}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi: number): string {
  const noteIndex = ((Math.round(midi) % 12) + 12) % 12;
  const octave = Math.floor(Math.round(midi) / 12) - 1;
  return `${NOTE_NAMES[noteIndex]}${octave}`;
}

export function isBlackKey(midi: number): boolean {
  return BLACK_KEY_CLASSES.has(((Math.round(midi) % 12) + 12) % 12);
}

export function quantizeStep(step: number, quantize: QuantizeValue): number {
  if (quantize === 'free') return Math.max(0, Number(step.toFixed(3)));
  const grid = getQuantizeStepSize(quantize);
  return Math.max(0, Math.round(step / grid) * grid);
}

export function getQuantizeStepSize(quantize: QuantizeValue): number {
  switch (quantize) {
    case '1/4':
      return 4;
    case '1/8':
      return 2;
    case '1/16':
      return 1;
    case '1/32':
      return 0.5;
    case 'free':
    default:
      return 0.25;
  }
}

export function stepDurationSec(bpm: number): number {
  const safeBpm = clamp(bpm || 120, 40, 240);
  // One 16th-note step = quarter note / 4
  return 60 / safeBpm / 4;
}

export function barDurationSec(bpm: number, timeSignature: TimeSignature): number {
  const safeBpm = clamp(bpm || 120, 40, 240);
  const beatsPerBar = Math.max(1, timeSignature.numerator || 4);
  const quarterFactor = 4 / Math.max(1, timeSignature.denominator || 4);
  return (60 / safeBpm) * beatsPerBar * quarterFactor;
}

export function stepsPerBar(timeSignature: TimeSignature): number {
  const beatsPerBar = Math.max(1, timeSignature.numerator || 4);
  const sixteenthsPerBeat = 16 / Math.max(1, timeSignature.denominator || 4);
  return Math.max(4, Math.round(beatsPerBar * sixteenthsPerBeat));
}

export function computeSwingOffsetSec(stepIndex: number, swing: number, bpm: number): number {
  const safeSwing = clamp(swing, 0, 0.65);
  // Delay every odd 16th-note step proportionally to step duration
  if (Math.floor(stepIndex) % 2 === 1 && stepIndex === Math.floor(stepIndex)) {
    return stepDurationSec(bpm) * safeSwing * 0.66;
  }
  return 0;
}

export function formatTransportPosition(
  totalSteps: number,
  timeSignature: TimeSignature = { numerator: 4, denominator: 4 }
): string {
  const spb = stepsPerBar(timeSignature);
  const safeSteps = Math.max(0, totalSteps);
  const bar = Math.floor(safeSteps / spb) + 1;
  const stepInBar = safeSteps % spb;
  const sixteenthsPerBeat = Math.max(1, Math.round(16 / Math.max(1, timeSignature.denominator || 4)));
  const beat = Math.floor(stepInBar / sixteenthsPerBeat) + 1;
  const tick = Math.floor((stepInBar % sixteenthsPerBeat) * 24 + (safeSteps % 1) * 24);
  return `${String(bar).padStart(2, '0')}:${String(beat).padStart(2, '0')}:${String(tick).padStart(2, '0')}`;
}

export function gainToDbString(gain: number): string {
  if (gain <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(gain);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function delayDivisionToSec(division: '1/4' | '1/8' | '3/16' | '1/16', bpm: number): number {
  const quarter = 60 / clamp(bpm || 120, 40, 240);
  switch (division) {
    case '1/4':
      return quarter;
    case '1/8':
      return quarter * 0.5;
    case '3/16':
      return quarter * 0.75;
    case '1/16':
      return quarter * 0.25;
  }
}

export function normalizeNotes(rawNotes: PianoNote[], maxLengthSteps = 64): PianoNote[] {
  return rawNotes
    .filter((n) => Number.isFinite(n.midi) && Number.isFinite(n.startStep) && Number.isFinite(n.durationSteps))
    .map((n) => ({
      id: n.id || makeId('note'),
      midi: clamp(Math.round(n.midi), 24, 96),
      startStep: clamp(n.startStep, 0, Math.max(0, maxLengthSteps - 0.25)),
      durationSteps: clamp(n.durationSteps, 0.25, maxLengthSteps),
      velocity: clamp(n.velocity ?? 0.85, 0.05, 1),
    }))
    .sort((a, b) => a.startStep - b.startStep || b.midi - a.midi);
}

export function splitClipRange(
  startBar: number,
  durationBars: number,
  cutBar: number,
  minDuration = 0.25
): { left: [number, number]; right: [number, number] } | null {
  const endBar = startBar + durationBars;
  if (cutBar - startBar < minDuration || endBar - cutBar < minDuration) {
    return null;
  }
  return {
    left: [startBar, Number((cutBar - startBar).toFixed(3))],
    right: [cutBar, Number((endBar - cutBar).toFixed(3))],
  };
}

// Computer keyboard -> MIDI mapping (FL Studio style: Z-M lower octave, Q-P upper octave)
export const COMPUTER_KEY_TO_MIDI: Record<string, number> = {
  // Lower octave (C4..B4)
  z: 60,
  s: 61,
  x: 62,
  d: 63,
  c: 64,
  v: 65,
  g: 66,
  b: 67,
  h: 68,
  n: 69,
  j: 70,
  m: 71,
  ',': 72,
  // Upper octave (C5..E6)
  q: 72,
  '2': 73,
  w: 74,
  '3': 75,
  e: 76,
  r: 77,
  '5': 78,
  t: 79,
  '6': 80,
  y: 81,
  '7': 82,
  u: 83,
  i: 84,
  '9': 85,
  o: 86,
  '0': 87,
  p: 88,
};

/**
 * Encode stereo or mono Float32 PCM channels into a 16-bit PCM WAV ArrayBuffer.
 */
export function encodeWavFromChannels(channels: Float32Array[], sampleRate: number): ArrayBuffer {
  const numChannels = Math.max(1, channels.length);
  const length = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat 1 = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = clamp(channels[ch]?.[i] ?? 0, -1, 1);
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return buffer;
}
