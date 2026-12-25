import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyProject } from '../data/defaultProject';
import {
  getProjectExportFilename,
  parseProjectFile,
  serializeProjectFile,
} from './projectFile';

test('getProjectExportFilename produces safe .forja.json slug', () => {
  assert.equal(getProjectExportFilename('Sessão Trap Noturna!'), 'sessão-trap-noturna.forja.json');
  assert.equal(getProjectExportFilename('   '), 'projeto-forja.forja.json');
});

test('serializeProjectFile strips volatile blob URLs and round-trips cleanly', () => {
  const empty = createEmptyProject();
  empty.projectId = 'cloud_123';
  empty.title = 'Meu Beat';
  empty.bpm = 142;
  empty.channels[0].sampleUrl = 'blob:http://localhost:3000/abc-123';

  const serialized = serializeProjectFile(empty);
  assert.equal(serialized.includes('blob:http://'), false);

  const parsed = parseProjectFile(serialized);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  // Imported copy clears projectId so it won't overwrite another cloud project on save
  assert.equal(parsed.project.projectId, null);
  assert.equal(parsed.project.title, 'Meu Beat');
  assert.equal(parsed.project.bpm, 142);
  assert.equal(parsed.project.channels.length, empty.channels.length);
  assert.equal(parsed.project.patterns.length, 1);

  const restored = parseProjectFile(serialized, { preserveProjectId: true });
  assert.equal(restored.ok, true);
  if (restored.ok) {
    assert.equal(restored.project.projectId, 'cloud_123');
  }
});

test('parseProjectFile rejects malformed JSON and missing channels/patterns', () => {
  const badJson = parseProjectFile('{not-json');
  assert.equal(badJson.ok, false);

  const missingData = parseProjectFile(JSON.stringify({ title: 'Vazio', channels: [], patterns: [] }));
  assert.equal(missingData.ok, false);
});

test('createEmptyProject starts completely blank with no prefilled steps, notes, or clips', () => {
  const empty = createEmptyProject();
  assert.equal(empty.projectId, null);
  assert.equal(empty.playlistClips.length, 0);
  assert.equal(empty.patterns.length, 1);
  for (const steps of Object.values(empty.patterns[0].steps)) {
    assert.equal(steps.every((v) => v === 0), true);
  }
  for (const notes of Object.values(empty.patterns[0].notes)) {
    assert.equal(notes.length, 0);
  }
});
