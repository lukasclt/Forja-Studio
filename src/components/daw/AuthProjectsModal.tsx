import React, { useState } from 'react';
import { Cloud, Loader2, LogOut, RotateCcw, X } from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import { getSupabaseClient, isSupabaseClientConfigured } from '../../lib/supabase/client';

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
  const setProjectTitle = useDawStore((s) => s.setProjectTitle);
  const resetProject = useDawStore((s) => s.resetProject);
  const setToast = useDawStore((s) => s.setToast);

  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; kind: 'error' | 'ok' } | null>(null);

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
    setToast('Sessão encerrada.', 'info');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Projeto e Conta na Nuvem"
    >
      <div className="w-full max-w-md rounded border border-[#2e343e] bg-[#161a20] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#252b34] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">Sessão & Nuvem</h2>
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

        <div className="p-5 space-y-5">
          {/* Current project metadata */}
          <div className="space-y-2 border-b border-[#252b34] pb-4">
            <label htmlFor="project-title-input" className="block text-xs font-medium text-[#cfd6df]">
              Nome do projeto atual
            </label>
            <div className="flex gap-2">
              <input
                id="project-title-input"
                type="text"
                value={project.title}
                onChange={(e) => setProjectTitle(e.target.value)}
                className="flex-1 rounded border border-[#2e343e] bg-[#111315] px-3 py-1.5 text-xs text-white outline-none focus:border-amber-500"
              />
              <button
                type="button"
                onClick={() => {
                  resetProject();
                  setToast('Projeto restaurado para o modelo inicial.', 'info');
                }}
                title="Resetar sessão para o beat demo"
                className="flex items-center gap-1 rounded border border-[#2e343e] bg-[#20252d] px-2.5 text-xs text-[#cfd6df] hover:text-amber-300"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Novo</span>
              </button>
            </div>
          </div>

          {/* Supabase Auth */}
          {!configured ? (
            <div className="space-y-2 text-xs text-[#9aa4b2] leading-relaxed">
              <p className="font-semibold text-[#e6e9ee]">Modo local ativo</p>
              <p>
                Os projetos são salvos automaticamente no navegador. Para ativar login, sincronização
                em Postgres e Storage privado na nuvem, defina{' '}
                <span className="font-mono text-amber-300">VITE_SUPABASE_URL</span> e{' '}
                <span className="font-mono text-amber-300">VITE_SUPABASE_PUBLISHABLE_KEY</span>{' '}
                conforme o <span className="font-mono text-[#d1d7e0]">README.md</span> e execute{' '}
                <span className="font-mono text-[#d1d7e0]">supabase/schema.sql</span>.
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
