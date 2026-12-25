import React, { useState } from 'react';
import {
  Copy,
  Eraser,
  Pencil,
  Plus,
  Scissors,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { PlaylistTool } from '../../types/daw';
import { clamp, stepsPerBar } from '../../utils/music';

interface PlaylistProps {
  playheadStep: number;
}

const TOTAL_BARS = 16;
const TRACK_H = 68;
const HEADER_W = 196;

export const Playlist: React.FC<PlaylistProps> = ({ playheadStep }) => {
  const project = useDawStore((s) => s.project);
  const activePatternId = useDawStore((s) => s.activePatternId);
  const playlistTool = useDawStore((s) => s.playlistTool);
  const playlistZoom = useDawStore((s) => s.playlistZoom);
  const selectedClipIds = useDawStore((s) => s.selectedClipIds);
  const isPlaying = useDawStore((s) => s.isPlaying);
  const transportMode = useDawStore((s) => s.transportMode);

  const setActivePattern = useDawStore((s) => s.setActivePattern);
  const setPlaylistTool = useDawStore((s) => s.setPlaylistTool);
  const setPlaylistZoom = useDawStore((s) => s.setPlaylistZoom);
  const addPlaylistTrack = useDawStore((s) => s.addPlaylistTrack);
  const updatePlaylistTrack = useDawStore((s) => s.updatePlaylistTrack);
  const addPlaylistClip = useDawStore((s) => s.addPlaylistClip);
  const updatePlaylistClip = useDawStore((s) => s.updatePlaylistClip);
  const slicePlaylistClip = useDawStore((s) => s.slicePlaylistClip);
  const deleteClips = useDawStore((s) => s.deleteClips);
  const duplicateClips = useDawStore((s) => s.duplicateClips);
  const setSelectedClipIds = useDawStore((s) => s.setSelectedClipIds);
  const setActiveView = useDawStore((s) => s.setActiveView);

  const [dragClip, setDragClip] = useState<{
    clipId: string;
    startX: number;
    origBar: number;
  } | null>(null);

  const barW = playlistZoom;
  const timelineW = TOTAL_BARS * barW;
  const spb = stepsPerBar(project.timeSignature);
  const playheadBar = isPlaying && transportMode === 'song' ? playheadStep / spb : -1;

  const activePattern = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];

  const handleTrackClick = (trackId: string, e: React.MouseEvent<HTMLDivElement>) => {
    if (playlistTool !== 'draw') return;
    if ((e.target as HTMLElement).dataset.clipEl) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rawBar = (e.clientX - rect.left) / barW;
    const snappedBar = Math.max(0, Math.floor(rawBar * 2) / 2);
    const durBars = Math.max(1, activePattern.lengthSteps / spb);

    addPlaylistClip({
      trackId,
      kind: 'pattern',
      label: activePattern.name,
      color: activePattern.color,
      startBar: snappedBar,
      durationBars: durBars,
      patternId: activePattern.id,
    });
  };

  const tools: Array<{ id: PlaylistTool; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'draw', label: 'Desenhar', icon: Pencil },
    { id: 'slice', label: 'Cortar', icon: Scissors },
    { id: 'erase', label: 'Apagar', icon: Eraser },
  ];

  return (
    <section
      aria-label="Playlist e Arranjo"
      className="flex h-full flex-col bg-[#121519]"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252b34] bg-[#181c22] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xs font-semibold text-[#9aa4b2] whitespace-nowrap">Playlist</h1>
          <span className="text-[#2e343e]">·</span>

          <select
            aria-label="Pattern pincel"
            value={activePattern.id}
            onChange={(e) => setActivePattern(e.target.value)}
            className="rounded border border-[#2e343e] bg-[#111315] px-2 py-1 text-xs font-medium text-[#e6e9ee] outline-none"
          >
            {project.patterns.map((p) => (
              <option key={p.id} value={p.id} className="bg-[#1b1f24]">
                {p.name}
              </option>
            ))}
          </select>

          <div className="flex items-center rounded border border-[#2a3039] bg-[#111315] p-0.5">
            {tools.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPlaylistTool(t.id)}
                  className={`flex items-center gap-1 rounded-sm px-2 py-1 text-[11px] font-medium transition-colors ${
                    playlistTool === t.id
                      ? 'bg-amber-500 text-[#111315]'
                      : 'text-[#9aa4b2] hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {selectedClipIds.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => duplicateClips(selectedClipIds)}
                title="Duplicar clipe selecionado"
                className="flex h-7 items-center gap-1 rounded border border-[#2e343e] bg-[#1e2228] px-2 text-xs text-[#d1d7e0] hover:text-amber-300"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Duplicar</span>
              </button>
              <button
                type="button"
                onClick={() => deleteClips(selectedClipIds)}
                title="Remover clipe selecionado"
                className="flex h-7 items-center gap-1 rounded border border-[#2e343e] bg-[#1e2228] px-2 text-xs text-[#d1d7e0] hover:bg-red-500/20 hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-[#9aa4b2]">
            <ZoomIn className="h-3.5 w-3.5" />
            <input
              type="range"
              min={64}
              max={240}
              step={8}
              value={playlistZoom}
              onChange={(e) => setPlaylistZoom(Number(e.target.value))}
              aria-label="Zoom horizontal da Playlist"
              className="studio-slider w-24"
            />
          </label>
          <button
            type="button"
            onClick={addPlaylistTrack}
            className="flex h-7 items-center gap-1 rounded bg-[#262d37] px-2.5 text-xs font-medium text-[#e6e9ee] hover:bg-[#313a46]"
          >
            <Plus className="h-3.5 w-3.5 text-amber-400" />
            <span>Track</span>
          </button>
        </div>
      </div>

      {/* Tracks + Timeline */}
      <div
        className="flex min-h-0 flex-1 overflow-auto"
        onPointerMove={(e) => {
          if (!dragClip) return;
          const dx = e.clientX - dragClip.startX;
          const nextBar = clamp(
            Math.round((dragClip.origBar + dx / barW) * 4) / 4,
            0,
            TOTAL_BARS - 0.5
          );
          updatePlaylistClip(dragClip.clipId, { startBar: nextBar });
        }}
        onPointerUp={() => setDragClip(null)}
      >
        {/* Left Track Headers */}
        <div
          className="sticky left-0 z-20 shrink-0 border-r border-[#2a3039] bg-[#15181d]"
          style={{ width: HEADER_W }}
        >
          <div className="sticky top-0 z-30 flex h-7 items-center border-b border-[#2a3039] bg-[#181c22] px-3 text-[10px] font-medium text-[#7c8798]">
            Compassos
          </div>
          {project.playlistTracks.map((trk) => (
            <div
              key={trk.id}
              style={{ height: TRACK_H }}
              className="flex items-center justify-between gap-1.5 border-b border-[#22272f] px-2.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-7 w-1 shrink-0 rounded-xs"
                  style={{ backgroundColor: trk.color }}
                />
                <span className="truncate text-xs font-medium text-[#d1d7e0]">
                  {trk.name}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => updatePlaylistTrack(trk.id, { mute: !trk.mute })}
                  aria-label={`Mute ${trk.name}`}
                  className={`h-5 w-5 rounded text-[10px] font-bold ${
                    trk.mute
                      ? 'bg-red-600/30 text-red-300'
                      : 'bg-[#262b33] text-[#7c8798] hover:text-white'
                  }`}
                >
                  M
                </button>
                <button
                  type="button"
                  onClick={() => updatePlaylistTrack(trk.id, { solo: !trk.solo })}
                  aria-label={`Solo ${trk.name}`}
                  className={`h-5 w-5 rounded text-[10px] font-bold ${
                    trk.solo
                      ? 'bg-amber-500/30 text-amber-300'
                      : 'bg-[#262b33] text-[#7c8798] hover:text-white'
                  }`}
                >
                  S
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Right Timeline Grid */}
        <div className="relative" style={{ width: timelineW }}>
          {/* Ruler */}
          <div className="sticky top-0 z-10 flex h-7 items-center border-b border-[#2a3039] bg-[#181c22]">
            {Array.from({ length: TOTAL_BARS }).map((_, bar) => (
              <div
                key={bar}
                style={{ width: barW }}
                className="flex h-full shrink-0 items-center border-r border-[#343c48] px-1.5 font-mono text-[11px] text-[#9aa4b2] tabular-nums"
              >
                {bar + 1}
              </div>
            ))}
          </div>

          {/* Track Lanes */}
          <div className="relative">
            {project.playlistTracks.map((trk) => {
              const clips = project.playlistClips.filter((c) => c.trackId === trk.id);
              return (
                <div
                  key={trk.id}
                  onClick={(e) => handleTrackClick(trk.id, e)}
                  style={{ height: TRACK_H }}
                  className="relative flex border-b border-[#22272f] bg-[#14171c] hover:bg-[#171b21]"
                >
                  {/* Vertical Bar Lines */}
                  {Array.from({ length: TOTAL_BARS }).map((_, bar) => (
                    <div
                      key={bar}
                      style={{ width: barW }}
                      className="pointer-events-none h-full shrink-0 border-r border-[#232933]"
                    />
                  ))}

                  {/* Clips */}
                  {clips.map((clip) => {
                    const isSelected = selectedClipIds.includes(clip.id);
                    return (
                      <div
                        key={clip.id}
                        data-clip-el="true"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          if (playlistTool === 'erase') {
                            deleteClips([clip.id]);
                            return;
                          }
                          if (playlistTool === 'slice') {
                            const parentRect = e.currentTarget.parentElement?.getBoundingClientRect();
                            if (!parentRect) return;
                            const cutBar = Math.round(((e.clientX - parentRect.left) / barW) * 4) / 4;
                            slicePlaylistClip(clip.id, cutBar);
                            return;
                          }
                          setSelectedClipIds([clip.id]);
                          setDragClip({
                            clipId: clip.id,
                            startX: e.clientX,
                            origBar: clip.startBar,
                          });
                        }}
                        onDoubleClick={() => {
                          if (clip.kind === 'pattern' && clip.patternId) {
                            setActivePattern(clip.patternId);
                            setActiveView('rack');
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          deleteClips([clip.id]);
                        }}
                        style={{
                          left: clip.startBar * barW,
                          width: Math.max(24, clip.durationBars * barW - 2),
                          backgroundColor: `${clip.color}28`,
                          borderColor: isSelected ? '#ffffff' : clip.color,
                        }}
                        className="absolute bottom-1.5 top-1.5 flex cursor-grab flex-col justify-between overflow-hidden rounded-sm border px-2 py-1 select-none"
                      >
                        <div className="flex items-center justify-between gap-1 text-[10px] font-semibold text-white">
                          <span className="truncate">{clip.label}</span>
                          <span className="font-mono text-[9px] font-normal text-white/70">
                            {clip.kind === 'audio' ? 'Audio' : 'Pat'}
                          </span>
                        </div>
                        {/* Visual waveform / block stripe */}
                        <div
                          className="h-3 w-full rounded-xs opacity-60"
                          style={{
                            backgroundImage:
                              clip.kind === 'audio'
                                ? `repeating-linear-gradient(90deg, ${clip.color} 0px, ${clip.color} 2px, transparent 2px, transparent 5px)`
                                : `repeating-linear-gradient(90deg, ${clip.color} 0px, ${clip.color} 10px, transparent 10px, transparent 14px)`,
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {/* Song Playhead */}
            {playheadBar >= 0 && (
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-20 w-[2px] bg-amber-400"
                style={{ left: playheadBar * barW }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Quick Hint Bar */}
      <div className="flex items-center justify-between border-t border-[#252b34] bg-[#161a20] px-4 py-1.5 text-[11px] text-[#7c8798]">
        <span>Clique na pista para inserir o pattern ativo · Duplo clique para editar · Botão direito apaga</span>
        <span className="font-mono tabular-nums">{project.playlistClips.length} clipes</span>
      </div>
    </section>
  );
};
