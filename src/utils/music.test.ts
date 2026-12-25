import test from 'node:test';
import assert from 'node:assert/strict';
import {
  barDurationSec,
  computeSwingOffsetSec,
  encodeWavFromChannels,
  formatTransportPosition,
  gainToDbString,
  midiToFrequency,
  midiToNoteName,
  normalizeNotes,
  quantizeStep,
  splitClipRange,
  stepDurationSec,
} from './music';

test('midiToFrequency and midiToNoteName match concert pitch', () => {
  assert.equal(Math.round(midiToFrequency(69)), 440);
  assert.equal(Math.round(midiToFrequency(60) * 100) / 100, 261.63);
  assert.equal(midiToNoteName(60), 'C4');
  assert.equal(midiToNoteName(69), 'A4');
  assert.equal(midiToNoteName(61), 'C#4');
});

test('step and bar durations scale accurately with BPM and meter', () => {
  assert.equal(stepDurationSec(120), 0.125);
  assert.equal(barDurationSec(120, { numerator: 4, denominator: 4 }), 2);
  assert.equal(barDurationSec(120, { numerator: 3, denominator: 4 }), 1.5);
});

test('swing only offsets odd 16th steps and clamps extreme values', () => {
  assert.equal(computeSwingOffsetSec(0, 0.5, 120), 0);
  assert.equal(computeSwingOffsetSec(2, 0.5, 120), 0);
  assert.ok(computeSwingOffsetSec(1, 0.5, 120) > 0);
  assert.equal(
    computeSwingOffsetSec(1, 2, 120),
    computeSwingOffsetSec(1, 0.65, 120)
  );
});

test('quantizeStep snaps to requested rhythmic grid', () => {
  assert.equal(quantizeStep(1.4, '1/16'), 1);
  assert.equal(quantizeStep(1.6, '1/16'), 2);
  assert.equal(quantizeStep(2.9, '1/8'), 2);
  assert.equal(quantizeStep(3.1, '1/4'), 4);
  assert.equal(quantizeStep(1.23, '1/32'), 1);
  assert.equal(quantizeStep(1.2346, 'free'), 1.235);
});

test('formatTransportPosition renders bar:beat:tick accurately', () => {
  assert.equal(formatTransportPosition(0), '01:01:00');
  assert.equal(formatTransportPosition(4), '01:02:00');
  assert.equal(formatTransportPosition(16), '02:01:00');
  assert.equal(formatTransportPosition(17), '02:01:24');
});

test('splitClipRange slices clip cleanly or rejects too-short cuts', () => {
  const result = splitClipRange(2, 4, 3.5);
  assert.deepEqual(result, { left: [2, 1.5], right: [3.5, 2.5] });
  assert.equal(splitClipRange(2, 4, 2.1), null);
  assert.equal(splitClipRange(2, 4, 5.9), null);
});

test('normalizeNotes clamps invalid ranges and sorts chronologically', () => {
  const notes = normalizeNotes([
    { id: 'b', midi: 120, startStep: 8, durationSteps: 2, velocity: 2 },
    { id: 'a', midi: 10, startStep: -3, durationSteps: 0, velocity: 0 },
  ]);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].id, 'a');
  assert.equal(notes[0].midi, 24);
  assert.equal(notes[0].startStep, 0);
  assert.equal(notes[0].durationSteps, 0.25);
  assert.equal(notes[0].velocity, 0.05);
  assert.equal(notes[1].midi, 96);
  assert.equal(notes[1].velocity, 1);
});

test('encodeWavFromChannels generates valid 16-bit PCM RIFF/WAVE header', () => {
  const left = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const right = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const wav = encodeWavFromChannels([left, right], 44100);
  const bytes = new Uint8Array(wav);
  const riff = String.fromCharCode(...bytes.slice(0, 4));
  const wave = String.fromCharCode(...bytes.slice(8, 12));
  const view = new DataView(wav);
  assert.equal(riff, 'RIFF');
  assert.equal(wave, 'WAVE');
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(wav.byteLength, 44 + 5 * 2 * 2);
});

test('gainToDbString formats dB values and floor', () => {
  assert.equal(gainToDbString(0), '-∞ dB');
  assert.equal(gainToDbString(1), '+0.0 dB');
  assert.equal(gainToDbString(0.5), '-6.0 dB');
});
