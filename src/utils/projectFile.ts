import type { ProjectState } from '../types/daw';
import { createDefaultMixer } from '../data/defaultProject';
import { clamp } from './music';

export interface ProjectFileEnvelope {
  format: 'forja-studio-project';
  version: 1;
  exportedAt: string;
  project: ProjectState;
}

export function getProjectExportFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .toLowerCase()
    .slice(0, 48);
  return `${cleaned || 'projeto-forja'}.forja.json`;
}

function stripVolatileUrl(url?: string): string | undefined {
  if (!url) return undefined;
  return url.startsWith('blob:') ? undefined : url;
}

export function serializeProjectFile(project: ProjectState): string {
  const cleanProject: ProjectState = {
    ...project,
    channels: project.channels.map((ch) => ({
      ...ch,
      sampleUrl: stripVolatileUrl(ch.sampleUrl),
    })),
    playlistClips: project.playlistClips.map((clip) => ({
      ...clip,
      audioUrl: stripVolatileUrl(clip.audioUrl),
    })),
  };

  const envelope: ProjectFileEnvelope = {
    format: 'forja-studio-project',
    version: 1,
    exportedAt: new Date().toISOString(),
    project: cleanProject,
  };

  return JSON.stringify(envelope, null, 2);
}

export function parseProjectFile(
  rawJson: string,
  opts?: { preserveProjectId?: boolean }
): { ok: true; project: ProjectState } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'O arquivo não contém um JSON válido.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Formato de projeto inválido.' };
  }

  const candidate =
    'format' in parsed &&
    (parsed as Record<string, unknown>).format === 'forja-studio-project' &&
    'project' in parsed
      ? (parsed as Record<string, unknown>).project
      : parsed;

  if (!candidate || typeof candidate !== 'object') {
    return { ok: false, error: 'Estrutura de projeto ausente no arquivo.' };
  }

  const obj = candidate as Partial<ProjectState>;
  if (!Array.isArray(obj.channels) || obj.channels.length === 0) {
    return { ok: false, error: 'O projeto importado não possui canais válidos.' };
  }
  if (!Array.isArray(obj.patterns) || obj.patterns.length === 0) {
    return { ok: false, error: 'O projeto importado não possui patterns válidos.' };
  }

  const numerator = Number(obj.timeSignature?.numerator);
  const denominator = Number(obj.timeSignature?.denominator);
  const safeTimeSig = {
    numerator: [3, 4, 6].includes(numerator) ? numerator : 4,
    denominator: [4, 8].includes(denominator) ? denominator : 4,
  };

  const sanitizedPatterns = obj.patterns.map((p, idx) => {
    const lengthSteps: 16 | 32 | 64 =
      p.lengthSteps === 32 || p.lengthSteps === 64 ? p.lengthSteps : 16;
    const steps: ProjectState['patterns'][number]['steps'] = {};
    const notes: ProjectState['patterns'][number]['notes'] = {};

    for (const ch of obj.channels!) {
      const rawSteps = Array.isArray(p.steps?.[ch.id]) ? p.steps[ch.id] : [];
      const resized = rawSteps.slice(0, lengthSteps).map((v) => clamp(Number(v) || 0, 0, 1));
      while (resized.length < lengthSteps) resized.push(0);
      steps[ch.id] = resized;

      const rawNotes = Array.isArray(p.notes?.[ch.id]) ? p.notes[ch.id] : [];
      notes[ch.id] = rawNotes.map((n, nIdx) => ({
        id: typeof n.id === 'string' && n.id ? n.id : `imp_n_${idx}_${nIdx}`,
        midi: Math.round(clamp(Number(n.midi) || 60, 24, 96)),
        startStep: clamp(Number(n.startStep) || 0, 0, lengthSteps - 0.25),
        durationSteps: clamp(Number(n.durationSteps) || 1, 0.25, lengthSteps),
        velocity: clamp(Number(n.velocity) || 0.8, 0.05, 1),
      }));
    }

    return {
      id: typeof p.id === 'string' && p.id ? p.id : `pat_${idx + 1}`,
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 60) : `Pattern ${idx + 1}`,
      color: typeof p.color === 'string' && p.color ? p.color : '#f59e0b',
      lengthSteps,
      steps,
      notes,
    };
  });

  const safeTracks =
    Array.isArray(obj.playlistTracks) && obj.playlistTracks.length > 0
      ? obj.playlistTracks
      : [
          { id: 'trk_1', name: 'Track 1', color: '#f59e0b', mute: false, solo: false },
          { id: 'trk_2', name: 'Track 2', color: '#0284c7', mute: false, solo: false },
          { id: 'trk_3', name: 'Track 3', color: '#7c3aed', mute: false, solo: false },
          { id: 'trk_4', name: 'Track 4', color: '#0d9488', mute: false, solo: false },
        ];

  const safeMixer =
    Array.isArray(obj.mixer) && obj.mixer.length >= 9 ? obj.mixer : createDefaultMixer();

  const project: ProjectState = {
    // Clear projectId on import so saving doesn't accidentally overwrite an existing cloud project
    projectId:
      opts?.preserveProjectId && typeof obj.projectId === 'string' && obj.projectId
        ? obj.projectId
        : null,
    title:
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim().slice(0, 80)
        : 'Projeto Importado',
    bpm: clamp(Math.round(Number(obj.bpm) || 120), 40, 240),
    timeSignature: safeTimeSig,
    swing: clamp(Number(obj.swing) || 0, 0, 0.65),
    channels: obj.channels,
    patterns: sanitizedPatterns,
    playlistTracks: safeTracks,
    playlistClips: Array.isArray(obj.playlistClips) ? obj.playlistClips : [],
    mixer: safeMixer,
  };

  return { ok: true, project };
}

export function triggerProjectJsonDownload(project: ProjectState): string {
  const json = serializeProjectFile(project);
  const filename = getProjectExportFilename(project.title);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return filename;
}
