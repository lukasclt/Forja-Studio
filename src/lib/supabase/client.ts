import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AudioAsset, ProjectState, SavedProjectSummary } from '../../types/daw';

const LOCAL_PROJECTS_KEY = 'forja_studio_projects_v1';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL ||
  import.meta.env.VITE_PUBLIC_SUPABASE_URL ||
  import.meta.env.NEXT_PUBLIC_SUPABASE_URL) as string | undefined;
const supabaseKey = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_PUBLIC_SUPABASE_ANON_KEY ||
  import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) as string | undefined;

let cachedClient: SupabaseClient | null = null;

export function isSupabaseClientConfigured(): boolean {
  return Boolean(supabaseUrl && supabaseKey);
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseClientConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl!, supabaseKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  }
  return cachedClient;
}

function readLocalProjects(): Record<string, ProjectState & { updatedAt: string }> {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROJECTS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, ProjectState & { updatedAt: string }>;
  } catch {
    return {};
  }
}

function writeLocalProjects(data: Record<string, ProjectState & { updatedAt: string }>): void {
  window.localStorage.setItem(LOCAL_PROJECTS_KEY, JSON.stringify(data));
}

export async function listSavedProjects(): Promise<SavedProjectSummary[]> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData.session) {
      const { data, error } = await supabase
        .from('projects')
        .select('id, title, bpm, time_signature, updated_at')
        .order('updated_at', { ascending: false });
      if (!error && data) {
        return data.map((row) => ({
          id: String(row.id),
          title: String(row.title),
          bpm: Number(row.bpm),
          timeSignature: (row.time_signature as { numerator: number; denominator: number }) || {
            numerator: 4,
            denominator: 4,
          },
          updatedAt: String(row.updated_at),
          storage: 'supabase' as const,
        }));
      }
    }
  }

  const local = readLocalProjects();
  return Object.entries(local)
    .map(([id, proj]) => ({
      id,
      title: proj.title,
      bpm: proj.bpm,
      timeSignature: proj.timeSignature,
      updatedAt: proj.updatedAt,
      storage: 'local' as const,
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveProjectToCloudOrLocal(
  project: ProjectState
): Promise<{ id: string; storage: 'supabase' | 'local'; updatedAt: string }> {
  const supabase = getSupabaseClient();
  if (supabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData.session) {
      const userId = sessionData.session.user.id;
      const payload = {
        user_id: userId,
        title: project.title,
        bpm: project.bpm,
        time_signature: project.timeSignature,
        swing: project.swing,
        state_json: project,
      };
      if (project.projectId && !project.projectId.startsWith('local_')) {
        const { data, error } = await supabase
          .from('projects')
          .update(payload)
          .eq('id', project.projectId)
          .select('id, updated_at')
          .single();
        if (!error && data) {
          return {
            id: String(data.id),
            storage: 'supabase',
            updatedAt: String(data.updated_at),
          };
        }
      } else {
        const { data, error } = await supabase
          .from('projects')
          .insert(payload)
          .select('id, updated_at')
          .single();
        if (!error && data) {
          return {
            id: String(data.id),
            storage: 'supabase',
            updatedAt: String(data.updated_at),
          };
        }
      }
    }
  }

  const local = readLocalProjects();
  const id = project.projectId?.startsWith('local_')
    ? project.projectId
    : `local_${Date.now().toString(36)}`;
  const updatedAt = new Date().toISOString();
  local[id] = { ...project, projectId: id, updatedAt };
  writeLocalProjects(local);
  return { id, storage: 'local', updatedAt };
}

export async function loadProjectById(id: string): Promise<ProjectState | null> {
  if (!id.startsWith('local_')) {
    const supabase = getSupabaseClient();
    if (supabase) {
      const { data, error } = await supabase
        .from('projects')
        .select('id, state_json')
        .eq('id', id)
        .single();
      if (!error && data?.state_json) {
        return { ...(data.state_json as ProjectState), projectId: String(data.id) };
      }
    }
  }

  const local = readLocalProjects();
  const found = local[id];
  if (!found) return null;
  const { updatedAt: _ignore, ...proj } = found;
  return { ...proj, projectId: id };
}

export async function deleteSavedProject(id: string): Promise<void> {
  if (!id.startsWith('local_')) {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.from('projects').delete().eq('id', id);
      return;
    }
  }
  const local = readLocalProjects();
  delete local[id];
  writeLocalProjects(local);
}

export async function renameSavedProject(id: string, title: string): Promise<boolean> {
  const cleanTitle = title.trim().slice(0, 80);
  if (!cleanTitle) return false;

  if (!id.startsWith('local_')) {
    const supabase = getSupabaseClient();
    if (supabase) {
      const { data, error } = await supabase
        .from('projects')
        .select('state_json')
        .eq('id', id)
        .single();
      if (error || !data) return false;
      const nextState = {
        ...(data.state_json as ProjectState),
        projectId: id,
        title: cleanTitle,
      };
      const { error: updErr } = await supabase
        .from('projects')
        .update({ title: cleanTitle, state_json: nextState })
        .eq('id', id);
      return !updErr;
    }
  }

  const local = readLocalProjects();
  const found = local[id];
  if (!found) return false;
  local[id] = {
    ...found,
    projectId: id,
    title: cleanTitle,
    updatedAt: new Date().toISOString(),
  };
  writeLocalProjects(local);
  return true;
}

export async function uploadAudioToSupabaseIfAvailable(
  file: Blob,
  fileName: string,
  source: 'upload' | 'export',
  bpm?: number
): Promise<Partial<AudioAsset> | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return null;

  const userId = sessionData.session.user.id;
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `${userId}/${Date.now()}_${safeName}`;
  const mimeType = file.type || 'audio/wav';

  const { error: uploadError } = await supabase.storage
    .from('studio-audio')
    .upload(storagePath, file, { contentType: mimeType, upsert: false });
  if (uploadError) return null;

  const { data: signed } = await supabase.storage
    .from('studio-audio')
    .createSignedUrl(storagePath, 3600);

  const { data: row } = await supabase
    .from('audio_assets')
    .insert({
      user_id: userId,
      name: fileName,
      source,
      storage_path: storagePath,
      mime_type: mimeType,
      bpm: bpm ?? null,
    })
    .select('id, created_at')
    .single();

  return {
    id: row?.id ? String(row.id) : undefined,
    storagePath,
    url: signed?.signedUrl,
    createdAt: row?.created_at ? String(row.created_at) : new Date().toISOString(),
  };
}
