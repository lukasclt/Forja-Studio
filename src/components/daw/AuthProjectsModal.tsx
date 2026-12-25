import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Download,
  FilePlus2,
  FileUp,
  Loader2,
  LogOut,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import {
  deleteSavedProject,
  getSupabaseClient,
  isSupabaseClientConfigured,
  listSavedProjects,
  loadProjectById,
  renameSavedProject,
} from '../../lib/supabase/client';
import { parseProjectFile, triggerProjectJsonDownload } from '../../utils/projectFile';
import type { SavedProjectSummary } from '../../types/daw';

interface AuthProjectsModalProps {
  userEmail: string | null;
  onAuthChange: () => Promise<void>;
}

export const AuthProjectsModal: React.FC<AuthProjectsModalProps> = ({
  userEmail,
  onAuthChange,
}) => {
  const authModalOpen = useDawStore((s) => s.authModalOpen);
  const setAuthModalOpen = useDawStore((s) => s.setAuthModalOpen);
  const project = useDawStore((s) => s.project);
  const projectsVersion = useDawStore((s) => s.projectsVersion);
  const setProjectTitle = useDawStore((s) => s.setProjectTitle);
  const loadProject = useDawStore((s) => s.loadProject);
  const loadDemoProject = useDawStore((s) => s.loadDemoProject);
  const resetProject = useDawStore((s) => s.resetProject);
  const bumpProjectsVersion = useDawStore((s) => s.bumpProjectsVersion);
  const setToast = useDawStore((s) => s.setToast);

  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; kind: 'error' | 'ok' } | null>(null);
  const [savedProjects, setSavedProjects] = useState<SavedProjectSummary[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const refreshProjects = async () => {
    const rows = await listSavedProjects();
    setSavedProjects(rows);
  };

  useEffect(() => {
    if (authModalOpen) {
      void refreshProjects();
    }
  }, [authModalOpen, projectsVersion, project.projectId]);

  if (!authModalOpen) return null;

  const configured = isSupabaseClientConfigured();

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const supabase = getSupabaseClient();
    if (!supabase) return;

    setLoading(true);
    setFeedback(null);
    try {
      const redirectUrl = 'https://forja-studio-omega.vercel.app/';
      if (mode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        await onAuthChange();
        await refreshProjects();
        bumpProjectsVersion();
        setFeedback({ text: 'Login realizado com sucesso.', kind: 'ok' });
        setToast('Conectado à nuvem Supabase.', 'success');
      } else if (mode === 'signup') {
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: redirectUrl },
        });
        if (error) throw error;
        setFeedback({
          text: 'Conta criada! Verifique seu e-mail para confirmar o cadastro.',
          kind: 'ok',
        });
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: redirectUrl,
        });
        if (error) throw error;
        setFeedback({
          text: 'Link de recuperação enviado para seu e-mail.',
          kind: 'ok',
        });
      }
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Erro na autenticação.',
        kind: 'error',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    await supabase.auth.signOut();
    await onAuthChange();
    await refreshProjects();
    bumpProjectsVersion();
    setToast('Sessão encerrada.', 'info');
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseProjectFile(text);
      if (!parsed.ok) {
        setFeedback({ text: parsed.error, kind: 'error' });
        return;
      }
      loadProject(parsed.project, { dirty: true });
      setAuthModalOpen(false);
      setToast(`Projeto "${parsed.project.title}" importado.`, 'success');
    } catch {
      setFeedback({ text: 'Falha ao ler arquivo de projeto.', kind: 'error' });
    }
  };

  const commitRename = async (id: string) => {
    const clean = editingTitle.trim();
    if (!clean) {
      setEditingId(null);
      return;
    }
    const ok = await renameSavedProject(id, clean);
    setEditingId(null);
    if (ok) {
      if (project.projectId === id) {
        setProjectTitle(clean);
      }
      bumpProjectsVersion();
      await refreshProjects();
      setToast(`Projeto renomeado para "${clean}".`, 'success');
    } else {
      setToast('Não foi possível renomear o projeto.', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Projeto e Conta na Nuvem"
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded border border-[#2e343e] bg-[#161a20] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#252b34] px-5 py-3.5 shrink-0">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">Sessão, Projetos & Nuvem</h2>
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(false)}
            aria-label="Fechar janela de conta"
            className="rounded p-1 text-[#8e98a8] hover:bg-[#252b34] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 space-y-5">
          {/* Current project metadata + New / Demo / Import / Export */}
          <div className="space-y-3 border-b border-[#252b34] pb-4">
            <label htmlFor="project-title-input" className="block text-xs font-medium text-[#cfd6df]">
              Nome do projeto atual
            </label>
            <input
              id="project-title-input"
              type="text"
              value={project.title}
              onChange={(e) => setProjectTitle(e.target.value)}
              className="w-full rounded border border-[#2e343e] bg-[#111315] px-3 py-1.5 text-xs text-white outline-none focus:border-amber-500"
            />
            <input
              ref={importInputRef}
              type="file"
              accept=".json,.forja.json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleImportFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => {
                  resetProject();
                  setAuthModalOpen(false);
                  setToast('Novo projeto vazio iniciado.', 'info');
                }}
                className="flex items-center justify-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>Novo</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  loadDemoProject();
                  setAuthModalOpen(false);
                  setToast('Projeto demo carregado.', 'info');
                }}
                className="flex items-center justify-center gap-1.5 rounded border border-[#2e343e] bg-[#20252d] py-1.5 text-xs font-medium text-[#cfd6df] hover:text-amber-300"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Demo</span>
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="flex items-center justify-center gap-1.5 rounded border border-[#2e343e] bg-[#20252d] py-1.5 text-xs font-medium text-[#cfd6df] hover:text-sky-300"
              >
                <FileUp className="h-3.5 w-3.5" />
                <span>Importar</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const name = triggerProjectJsonDownload(project);
                  setToast(`Exportado: ${name}`, 'success');
                }}
                className="flex items-center justify-center gap-1.5 rounded border border-[#2e343e] bg-[#20252d] py-1.5 text-xs font-medium text-[#cfd6df] hover:text-emerald-300"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Exportar</span>
              </button>
            </div>
          </div>

          {/* Saved Projects List (Open / Edit / Rename / Export / Delete) */}
          <div className="space-y-2 border-b border-[#252b34] pb-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#e6e9ee]">Projetos salvos</h3>
              <span className="font-mono text-[10px] text-[#7c8798] tabular-nums">
                {savedProjects.length}
              </span>
            </div>
            {savedProjects.length === 0 ? (
              <p className="text-xs text-[#7c8798]">
                Nenhum projeto salvo ainda. Use <strong className="text-[#cfd6df]">Salvar</strong> na barra superior ou importe um arquivo <span className="font-mono">.forja.json</span>.
              </p>
            ) : (
              <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                {savedProjects.map((p) => {
                  const isActive = project.projectId === p.id;
                  const isEditing = editingId === p.id;
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center justify-between gap-2 rounded border px-2.5 py-2 text-xs ${
                        isActive
                          ? 'border-amber-500/40 bg-amber-500/10'
                          : 'border-[#252b34] bg-[#121519] hover:border-[#343c48]'
                      }`}
                    >
                      {isEditing ? (
                        <div className="flex flex-1 items-center gap-1.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitRename(p.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            aria-label="Editar nome do projeto salvo"
                            className="min-w-0 flex-1 rounded border border-amber-500/60 bg-[#111315] px-2 py-1 text-xs text-white outline-none"
                          />
                          <button
                            type="button"
                            aria-label="Salvar novo nome"
                            onClick={() => void commitRename(p.id)}
                            className="rounded p-1 text-emerald-400 hover:bg-emerald-500/20"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Cancelar"
                            onClick={() => setEditingId(null)}
                            className="rounded p-1 text-[#8e98a8] hover:bg-[#2a3039]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              const loaded = await loadProjectById(p.id);
                              if (loaded) {
                                loadProject(loaded);
                                setAuthModalOpen(false);
                                setToast(`Projeto "${loaded.title}" aberto para edição.`, 'success');
                              }
                            }}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className={`truncate font-medium ${isActive ? 'text-amber-300' : 'text-white hover:text-amber-300'}`}>
                              {p.title}
                            </div>
                            <div className="font-mono text-[10px] text-[#7c8798] tabular-nums">
                              {p.bpm} BPM · {p.storage === 'supabase' ? 'Nuvem' : 'Local'}
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Renomear ${p.title}`}
                              title="Renomear"
                              onClick={() => {
                                setEditingId(p.id);
                                setEditingTitle(p.title);
                              }}
                              className="rounded p-1 text-[#8e98a8] hover:bg-[#252b34] hover:text-amber-300"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Exportar ${p.title}`}
                              title="Exportar .forja.json"
                              onClick={async () => {
                                const data = isActive ? project : await loadProjectById(p.id);
                                if (data) {
                                  const name = triggerProjectJsonDownload(data);
                                  setToast(`Exportado: ${name}`, 'success');
                                }
                              }}
                              className="rounded p-1 text-[#8e98a8] hover:bg-[#252b34] hover:text-emerald-300"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Excluir ${p.title}`}
                              title="Excluir"
                              onClick={async () => {
                                await deleteSavedProject(p.id);
                                bumpProjectsVersion();
                                await refreshProjects();
                                setToast(`Projeto "${p.title}" removido.`, 'info');
                              }}
                              className="rounded p-1 text-[#8e98a8] hover:bg-red-500/20 hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Supabase Auth */}
          {!configured ? (
            <div className="space-y-1.5 text-xs text-[#9aa4b2] leading-relaxed">
              <p className="font-semibold text-[#e6e9ee]">Modo local ativo</p>
              <p>
                Projetos salvos ficam no navegador. Configure as variáveis do Supabase na Vercel para sincronizar entre dispositivos.
              </p>
            </div>
          ) : userEmail ? (
            <div className="flex items-center justify-between gap-3 rounded border border-[#252b34] bg-[#121519] p-3">
              <div className="min-w-0">
                <div className="text-[11px] text-[#7c8798]">Conectado via Supabase Auth</div>
                <div className="truncate text-xs font-semibold text-white">{userEmail}</div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="flex items-center gap-1 rounded border border-[#3a424f] bg-[#1e2228] px-2.5 py-1.5 text-xs text-[#d1d7e0] hover:bg-red-500/20 hover:text-red-300"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sair</span>
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-3">
              <div className="flex gap-1 rounded border border-[#2a3039] bg-[#111315] p-0.5">
                {(['login', 'signup', 'reset'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setMode(m);
                      setFeedback(null);
                    }}
                    className={`flex-1 rounded-sm py-1 text-[11px] font-medium ${
                      mode === m ? 'bg-[#2a313c] text-amber-300' : 'text-[#8e98a8] hover:text-white'
                    }`}
                  >
                    {m === 'login' ? 'Entrar' : m === 'signup' ? 'Cadastrar' : 'Recuperar'}
                  </button>
                ))}
              </div>

              <input
                type="email"
                required
                placeholder="seu@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded border border-[#2e343e] bg-[#111315] px-3 py-2 text-xs text-white outline-none focus:border-amber-500"
              />
              {mode !== 'reset' && (
                <input
                  type="password"
                  required
                  minLength={6}
                  placeholder="Senha"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded border border-[#2e343e] bg-[#111315] px-3 py-2 text-xs text-white outline-none focus:border-amber-500"
                />
              )}

              {feedback && (
                <div
                  className={`rounded border p-2 text-xs ${
                    feedback.kind === 'error'
                      ? 'border-red-500/40 bg-red-500/10 text-red-200'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded bg-amber-500 py-2 text-xs font-semibold text-[#111315] hover:bg-amber-400 disabled:opacity-60"
              >
                {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {mode === 'login'
                    ? 'Entrar na nuvem'
                    : mode === 'signup'
                      ? 'Criar conta'
                      : 'Enviar link de recuperação'}
                </span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
