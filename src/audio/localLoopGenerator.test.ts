import test from 'node:test';
import assert from 'node:assert/strict';
import { inferLoopStyle, parseKeyAndScale } from './localLoopGenerator';

test('parseKeyAndScale parses major and minor keys accurately', () => {
  const dm = parseKeyAndScale('Dm');
  assert.equal(dm.label, 'Dm');
  assert.equal(dm.isMinor, true);
  assert.equal(dm.rootSemitone, 2);

  const cmaj = parseKeyAndScale('Cmaj');
  assert.equal(cmaj.label, 'C');
  assert.equal(cmaj.isMinor, false);
  assert.equal(cmaj.rootSemitone, 0);

  const fsharp = parseKeyAndScale('F# minor');
  assert.equal(fsharp.label, 'F#m');
  assert.equal(fsharp.isMinor, true);
  assert.equal(fsharp.rootSemitone, 6);
});

test('inferLoopStyle matches prompt and genre keywords accurately', () => {
  assert.equal(inferLoopStyle('loop de guitarra lo-fi suave com vinil', ''), 'lofi');
  assert.equal(inferLoopStyle('arpejo retro anos 80', 'synthwave'), 'synthwave');
  assert.equal(inferLoopStyle('base funk carioca grave', ''), 'funk');
  assert.equal(inferLoopStyle('groove 4/4 club', 'house'), 'house');
  assert.equal(inferLoopStyle('pad escuro cinematográfico', ''), 'ambient');
  assert.equal(inferLoopStyle('beat pesado 808', 'trap'), 'trap');
});
