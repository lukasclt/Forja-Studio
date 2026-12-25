import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileUp,
  Folder,
  Music2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { AudioAsset, SavedProjectSummary } from '../../types/daw';
import type { StudioAudioEngine } from '../../audio/engine';
import { makeId } from '../../utils/music';
import { parseProjectFile, triggerProjectJsonDownload } from '../../utils/projectFile';
import {
  deleteSavedProject,
  listSavedProjects,
  loadProjectById,
  renameSavedProject,
  uploadAudioToSupabaseIfAvailable,
} from '../../lib/supabase/client';

interface BrowserPanelProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
}

export const BrowserPanel: React.FC<BrowserPanelProps> = ({ engineRef }) => {
  const assets = useDawStore((s) => s.assets);
  const project = useDawStore((s) => s.project);
  const projectsVersion = useDawStore((s) => s.projectsVersion);
  const addAsset = useDawStore((s) => s.addAsset);
  const removeAsset = useDawStore((s) => s.removeAsset);
  const addChannel = useDawStore((s) => s.addChannel);
  const addPlaylistClip = useDawStore((s) => s.addPlaylistClip);
  const setActiveView = useDawStore((s) => s.setActiveView);
  const setToast = useDawStore((s) => s.setToast);
  const setProjectTitle = useDawStore((s) => s.setProjectTitle);
  const loadProject = useDawStore((s) => s.loadProject);
  const resetProject = useDawStore((s) => s.resetProject);
  const bumpProjectsVersion = useDawStore((s) => s.bumpProjectsVersion);

  const [query, setQuery] = useState('');
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({
    builtin: true,
    upload: true,
    gemini_ai: true,
    projects: true,
  });
  const [dragActive, setDragActive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [savedProjects, setSavedProjects] = useState<SavedProjectSummary[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const projectImportRef = useRef<HTMLInputElement | null>(null);

  const refreshProjects = async () => {
    const rows = await listSavedProjects();
    setSavedProjects(rows);
  };

  useEffect(() => {
    void refreshProjects();
  }, [project.projectId, projectsVersion]);

  const toggleFolder = (key: string) =>
    setOpenFolders((prev) => ({ ...prev, [key]: !prev[key] }));

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter((a) => a.name.toLowerCase().includes(q));
  }, [assets, query]);

  const grouped = useMemo(
    () => ({
      builtin: filteredAssets.filter((a) => a.source === 'builtin'),
      upload: filteredAssets.filter((a) => a.source === 'upload' || a.source === 'export'),
      gemini_ai: filteredAssets.filter((a) => a.source === 'gemini_ai'),
    }),
    [filteredAssets]
  );

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const valid = Array.from(files).filter((f) =>
      /\.(mp3|wav|ogg)$/i.test(f.name) || f.type.startsWith('audio/')
    );
    if (valid.length === 0) {
      setToast('Envie arquivos de áudio nos formatos .mp3, .wav ou .ogg.', 'error');
      return;
    }

    for (const file of valid) {
      setUploadProgress(15);
      const localUrl = URL.createObjectURL(file);
      const assetId = makeId('aud');
      let durationSec = 4;

      try {
        if (engineRef.current) {
          const decoded = await engineRef.current.loadAudioBuffer(assetId, file);
          durationSec = decoded.duration;
        }
        setUploadProgress(65);
      } catch {
        setToast(`Não foi possível decodificar "${file.name}".`, 'error');
        setUploadProgress(null);
        continue;
      }

      const cloudMeta = await uploadAudioToSupabaseIfAvailable(file, file.name, 'upload', project.bpm);
      setUploadProgress(100);

      addAsset({
        id: cloudMeta?.id || assetId,
        name: file.name,
        source: 'upload',
        url: cloudMeta?.url || localUrl,
        storagePath: cloudMeta?.storagePath,
        mimeType: file.type || 'audio/wav',
        durationSec,
        bpm: project.bpm,
        createdAt: cloudMeta?.createdAt || new Date().toISOString(),
      });

      setToast(
        cloudMeta?.storagePath
          ? `"${file.name}" enviado para a nuvem.`
          : `"${file.name}" carregado na biblioteca local.`,
        'success'
      );
      window.setTimeout(() => setUploadProgress(null), 500);
    }
  };

  const handleImportProjectFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseProjectFile(text);
      if (!parsed.ok) {
        setToast(parsed.error, 'error');
        return;
      }
      loadProject(parsed.project, { dirty: true });
      setActiveView('rack');
      setToast(`Projeto "${parsed.project.title}" importado. Clique em Salvar para guardar.`, 'success');
    } catch {
      setToast('Não foi possível ler o arquivo de projeto.', 'error');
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

  const handlePreview = (asset: AudioAsset) => {
    if (asset.builtinKind && engineRef.current) {
      engineRef.current.previewChannel(
        {
          id: asset.id,
          name: asset.name,
          color: '#f59e0b',
          kind: asset.builtinKind,
          mixerInsert: 0,
          volume: 0.85,
          pan: 0,
          mute: false,
          solo: false,
          synth: {
            waveform: asset.builtinKind === 'synth_pad' ? 'sawtooth' : 'square',
            cutoff: asset.builtinKind === 'synth_bass' ? 750 : 2800,
            resonance: 1.8,
            attack: asset.builtinKind === 'synth_pad' ? 0.14 : 0.008,
            decay: 0.28,
            sustain: 0.55,
            release: 0.24,
            detune: 6,
            pitchOffset: 0,
          },
        },
        asset.builtinKind === 'synth_bass' ? 40 : 60,
        0.85,
        asset.builtinKind === 'synth_pad' ? 1.1 : 0.4
      );
      return;
    }

    if (asset.url && engineRef.current) {
      void engineRef.current.previewAssetUrl(asset.id, asset.url).catch(() => {
        setToast('Erro ao reproduzir preview do áudio.', 'error');
      });
    }
  };

  const handleSendToRack = (asset: AudioAsset) => {
    addChannel({
      name: asset.name.replace(/\.(mp3|wav|ogg)$/i, '').slice(0, 26),
      kind: asset.builtinKind || 'sampler',
      sampleAssetId: asset.builtinKind ? undefined : asset.id,
      sampleUrl: asset.builtinKind ? undefined : asset.url,
    });
    setActiveView('rack');
    setToast(`"${asset.name}" adicionado ao Channel Rack.`, 'success');
  };

  const handleSendToPlaylist = (asset: AudioAsset) => {
    if (!asset.url) {
      handleSendToRack(asset);
      return;
    }
    const track = project.playlistTracks.find((t) => t.id === 'trk_3') ?? project.playlistTracks[0];
    if (!track) return;
    const barDur = (60 / project.bpm) * project.timeSignature.numerator;
    const bars = Math.max(1, Math.round((asset.durationSec / barDur) * 4) / 4);
    addPlaylistClip({
      trackId: track.id,
      kind: 'audio',
      label: asset.name.replace(/\.(mp3|wav|ogg)$/i, ''),
      color: asset.source === 'gemini_ai' ? '#7c3aed' : '#0d9488',
      startBar: 0,
      durationBars: bars,
      audioAssetId: asset.id,
      audioUrl: asset.url,
    });
    if (engineRef.current) {
      void engineRef.current.loadAudioBuffer(asset.id, asset.url).catch(() => undefined);
    }
    setActiveView('playlist');
    setToast(`"${asset.name}" inserido na Playlist.`, 'success');
  };

  const renderAssetRow = (asset: AudioAsset) => (
    <div
      key={asset.id}
      className="group flex items-center justify-between gap-1 rounded px-2 py-1.5 text-xs hover:bg-[#232830] transition-colors"
    >
      <button
        type="button"
        onClick={() => handlePreview(asset)}
        className="flex min-w-0 flex-1 items-center gap-2 text-left text-[#cfd6df] hover:text-amber-300"
        title="Clique para ouvir preview"
      >
        <Volume2 className="h-3.5 w-3.5 shrink-0 text-[#6e7989] group-hover:text-amber-400" />
        <span className="truncate">{asset.name}</span>
      </button>
      <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
        <button
          type="button"
          onClick={() => handleSendToRack(asset)}
          title="Enviar para Channel Rack"
          aria-label={`Enviar ${asset.name} para Channel Rack`}
          className="rounded px-1 py-0.5 text-[10px] font-medium text-[#9aa4b2] hover:bg-[#323a46] hover:text-amber-400"
        >
          <Plus className="h-3 w-3" />
        </button>
        {asset.url && (
          <button
            type="button"
            onClick={() => handleSendToPlaylist(asset)}
            title="Enviar para Playlist"
            aria-label={`Enviar ${asset.name} para Playlist`}
            className="rounded px-1 py-0.5 text-[10px] font-medium text-[#9aa4b2] hover:bg-[#323a46] hover:text-teal-300"
          >
            PL
          </button>
        )}
        {asset.source !== 'builtin' && (
          <button
            type="button"
            onClick={() => removeAsset(asset.id)}
            title="Excluir áudio"
            aria-label={`Excluir ${asset.name}`}
            className="rounded p-0.5 text-[#7c8798] hover:bg-red-500/20 hover:text-red-400"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );

  const visibleProjects = savedProjects.filter((p) =>
    p.title.toLowerCase().includes(query.trim().toLowerCase())
  );

  return (
    <aside
      aria-label="Navegador de biblioteca"
      className="flex h-full w-64 shrink-0 flex-col border-r border-[#2a3039] bg-[#15181d]"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        void handleFiles(e.dataTransfer.files);
      }}
    >
      {/* Search + Upload */}
      <div className="border-b border-[#252b34] p-2.5 space-y-2">
        <div className="flex items-center gap-2 rounded border border-[#2c333e] bg-[#111315] px-2 py-1.5">
          <Search className="h-3.5 w-3.5 text-[#6e7989]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar samples ou projetos..."
            aria-label="Buscar samples ou projetos"
            className="w-full bg-transparent text-xs text-[#e6e9ee] placeholder-[#646f80] outline-none"
          />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,.wav,.ogg,audio/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={projectImportRef}
          type="file"
          accept=".json,.forja.json,application/json"
          className="hidden"
          onChange={(e) => {
            void handleImportProjectFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className={`flex w-full items-center justify-center gap-1.5 rounded border border-dashed px-2 py-1.5 text-xs font-medium transition-colors ${
            dragActive
              ? 'border-amber-400 bg-amber-500/15 text-amber-300'
              : 'border-[#38414e] bg-[#1a1e24] text-[#b4beca] hover:border-amber-500/60 hover:text-amber-300'
          }`}
        >
          <Upload className="h-3.5 w-3.5" />
          <span>Enviar áudio (.wav/.mp3/.ogg)</span>
        </button>

        {uploadProgress !== null && (
          <div className="h-1.5 w-full overflow-hidden rounded bg-[#232830]">
            <div
              className="h-full bg-amber-500 transition-all duration-150"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        )}
      </div>

      {/* Folder Tree */}
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {/* Built-in Synths */}
        <section>
          <button
            type="button"
            onClick={() => toggleFolder('builtin')}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-xs font-semibold text-[#d1d7e0] hover:bg-[#1e232a]"
          >
            {openFolders.builtin ? <ChevronDown className="h-3.5 w-3.5 text-[#7c8798]" /> : <ChevronRight className="h-3.5 w-3.5 text-[#7c8798]" />}
            <Folder className="h-3.5 w-3.5 text-amber-400" />
            <span>Samples Padrão</span>
            <span className="ml-auto font-mono text-[10px] font-normal text-[#6e7989] tabular-nums">
              {grouped.builtin.length}
            </span>
          </button>
          {openFolders.builtin && <div className="mt-0.5 space-y-0.5 pl-2">{grouped.builtin.map(renderAssetRow)}</div>}
        </section>

        {/* Uploads */}
        <section>
          <button
            type="button"
            onClick={() => toggleFolder('upload')}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-xs font-semibold text-[#d1d7e0] hover:bg-[#1e232a]"
          >
            {openFolders.upload ? <ChevronDown className="h-3.5 w-3.5 text-[#7c8798]" /> : <ChevronRight className="h-3.5 w-3.5 text-[#7c8798]" />}
            <Music2 className="h-3.5 w-3.5 text-teal-400" />
            <span>Meus Uploads</span>
            <span className="ml-auto font-mono text-[10px] font-normal text-[#6e7989] tabular-nums">
              {grouped.upload.length}
            </span>
          </button>
          {openFolders.upload && (
            <div className="mt-0.5 space-y-0.5 pl-2">
              {grouped.upload.length === 0 ? (
                <p className="px-2 py-1 text-[11px] text-[#646f80]">Arraste arquivos de áudio aqui.</p>
              ) : (
                grouped.upload.map(renderAssetRow)
              )}
            </div>
          )}
        </section>

        {/* AI Generated */}
        <section>
          <button
            type="button"
            onClick={() => toggleFolder('gemini_ai')}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-xs font-semibold text-[#d1d7e0] hover:bg-[#1e232a]"
          >
            {openFolders.gemini_ai ? <ChevronDown className="h-3.5 w-3.5 text-[#7c8798]" /> : <ChevronRight className="h-3.5 w-3.5 text-[#7c8798]" />}
            <Sparkles className="h-3.5 w-3.5 text-violet-400" />
            <span>Gerados por IA</span>
            <span className="ml-auto font-mono text-[10px] font-normal text-[#6e7989] tabular-nums">
              {grouped.gemini_ai.length}
            </span>
          </button>
          {openFolders.gemini_ai && (
            <div className="mt-0.5 space-y-0.5 pl-2">
              {grouped.gemini_ai.length === 0 ? (
                <p className="px-2 py-1 text-[11px] text-[#646f80]">Use o botão IA Studio para gerar loops.</p>
              ) : (
                grouped.gemini_ai.map(renderAssetRow)
              )}
            </div>
          )}
        </section>

        {/* Saved Projects */}
        <section>
          <button
            type="button"
            onClick={() => {
              toggleFolder('projects');
              void refreshProjects();
            }}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-xs font-semibold text-[#d1d7e0] hover:bg-[#1e232a]"
          >
            {openFolders.projects ? <ChevronDown className="h-3.5 w-3.5 text-[#7c8798]" /> : <ChevronRight className="h-3.5 w-3.5 text-[#7c8798]" />}
            <Folder className="h-3.5 w-3.5 text-sky-400" />
            <span>Projetos Salvos</span>
            <span className="ml-auto font-mono text-[10px] font-normal text-[#6e7989] tabular-nums">
              {savedProjects.length}
            </span>
          </button>
          {openFolders.projects && (
            <div className="mt-1 space-y-1 pl-2">
              {/* Quick project actions: New empty / Import / Export current */}
              <div className="grid grid-cols-3 gap-1 px-1 pb-1">
                <button
                  type="button"
                  onClick={() => {
                    resetProject();
                    setActiveView('rack');
                    setToast('Novo projeto vazio iniciado.', 'info');
                  }}
                  title="Criar novo projeto vazio"
                  className="flex items-center justify-center gap-1 rounded border border-[#2c333e] bg-[#1a1f26] py-1 text-[10px] font-medium text-[#cfd6df] hover:border-amber-500/50 hover:text-amber-300"
                >
                  <FilePlus2 className="h-3 w-3" />
                  <span>Novo</span>
                </button>
                <button
                  type="button"
                  onClick={() => projectImportRef.current?.click()}
                  title="Importar projeto (.forja.json)"
                  className="flex items-center justify-center gap-1 rounded border border-[#2c333e] bg-[#1a1f26] py-1 text-[10px] font-medium text-[#cfd6df] hover:border-sky-500/50 hover:text-sky-300"
                >
                  <FileUp className="h-3 w-3" />
                  <span>Abrir</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const name = triggerProjectJsonDownload(project);
                    setToast(`Exportado: ${name}`, 'success');
                  }}
                  title="Exportar projeto atual (.forja.json)"
                  className="flex items-center justify-center gap-1 rounded border border-[#2c333e] bg-[#1a1f26] py-1 text-[10px] font-medium text-[#cfd6df] hover:border-emerald-500/50 hover:text-emerald-300"
                >
                  <Download className="h-3 w-3" />
                  <span>JSON</span>
                </button>
              </div>

              {visibleProjects.length === 0 ? (
                <p className="px-2 py-1 text-[11px] text-[#646f80]">Salve sua sessão para reabrir depois.</p>
              ) : (
                visibleProjects.map((p) => {
                  const isActive = project.projectId === p.id;
                  const isEditing = editingId === p.id;

                  return (
                    <div
                      key={p.id}
                      className={`group flex items-center justify-between gap-1 rounded px-2 py-1.5 text-xs transition-colors ${
                        isActive ? 'bg-amber-500/10 ring-1 ring-amber-500/35' : 'hover:bg-[#232830]'
                      }`}
                    >
                      {isEditing ? (
                        <div className="flex flex-1 items-center gap-1">
                          <input
                            type="text"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitRename(p.id);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            aria-label="Novo nome do projeto"
                            className="min-w-0 flex-1 rounded border border-amber-500/60 bg-[#111315] px-1.5 py-0.5 text-[11px] text-white outline-none"
                          />
                          <button
                            type="button"
                            aria-label="Confirmar nome"
                            onClick={() => void commitRename(p.id)}
                            className="rounded p-0.5 text-emerald-400 hover:bg-emerald-500/20"
                          >
                            <Check className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="Cancelar renomeação"
                            onClick={() => setEditingId(null)}
                            className="rounded p-0.5 text-[#8e98a8] hover:bg-[#323a46]"
                          >
                            <X className="h-3 w-3" />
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
                                setToast(`Projeto "${loaded.title}" aberto para edição.`, 'success');
                              }
                            }}
                            className="min-w-0 flex-1 text-left"
                            title="Clique para abrir e editar"
                          >
                            <div
                              className={`truncate ${
                                isActive ? 'text-amber-300 font-medium' : 'text-[#d1d7e0] group-hover:text-amber-300'
                              }`}
                            >
                              {p.title}
                            </div>
                            <div className="font-mono text-[10px] text-[#6e7989] tabular-nums">
                              {p.bpm} BPM · {p.storage === 'supabase' ? 'Nuvem' : 'Local'}
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                            <button
                              type="button"
                              aria-label={`Renomear projeto ${p.title}`}
                              title="Renomear"
                              onClick={() => {
                                setEditingId(p.id);
                                setEditingTitle(p.title);
                              }}
                              className="rounded p-0.5 text-[#7c8798] hover:bg-[#323a46] hover:text-amber-300"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Exportar projeto ${p.title}`}
                              title="Exportar .forja.json"
                              onClick={async () => {
                                const data = isActive ? project : await loadProjectById(p.id);
                                if (data) {
                                  const name = triggerProjectJsonDownload(data);
                                  setToast(`Exportado: ${name}`, 'success');
                                }
                              }}
                              className="rounded p-0.5 text-[#7c8798] hover:bg-[#323a46] hover:text-emerald-300"
                            >
                              <Download className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Excluir projeto ${p.title}`}
                              title="Excluir"
                              onClick={async () => {
                                await deleteSavedProject(p.id);
                                bumpProjectsVersion();
                                await refreshProjects();
                                setToast(`Projeto "${p.title}" removido.`, 'info');
                              }}
                              className="rounded p-0.5 text-[#6e7989] hover:bg-red-500/20 hover:text-red-400"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
};
