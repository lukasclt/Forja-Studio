import React, { useState } from 'react';
import {
  Copy,
  Edit3,
  Piano,
  Plus,
  Trash2,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { StudioAudioEngine } from '../../audio/engine';
import type { InstrumentKind } from '../../types/daw';

interface ChannelRackProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
  playheadStep: number;
  activeChannels: Set<string>;
}

const NEW_CHANNEL_OPTIONS: Array<{ kind: InstrumentKind; label: string }> = [
  { kind: 'drum_kick', label: 'Kick Sintético' },
  { kind: 'drum_snare', label: 'Snare Ruído' },
  { kind: 'drum_hihat', label: 'Hi-Hat Metálico' },
  { kind: 'drum_clap', label: 'Clap 808' },
  { kind: 'synth_bass', label: 'Baixo Analógico' },
  { kind: 'synth_lead', label: 'Lead Saw/Square' },
  { kind: 'synth_pad', label: 'Pad Polifônico' },
];

export const ChannelRack: React.FC<ChannelRackProps> = ({
  engineRef,
  playheadStep,
  activeChannels,
}) => {
  const project = useDawStore((s) => s.project);
  const activePatternId = useDawStore((s) => s.activePatternId);
  const selectedChannelId = useDawStore((s) => s.selectedChannelId);
  const isPlaying = useDawStore((s) => s.isPlaying);

  const setActivePattern = useDawStore((s) => s.setActivePattern);
  const createPattern = useDawStore((s) => s.createPattern);
  const duplicatePattern = useDawStore((s) => s.duplicatePattern);
  const renamePattern = useDawStore((s) => s.renamePattern);
  const setPatternLength = useDawStore((s) => s.setPatternLength);
  const deletePattern = useDawStore((s) => s.deletePattern);
  const setSwing = useDawStore((s) => s.setSwing);

  const selectChannel = useDawStore((s) => s.selectChannel);
  const toggleStep = useDawStore((s) => s.toggleStep);
  const setStepVelocity = useDawStore((s) => s.setStepVelocity);
  const updateChannel = useDawStore((s) => s.updateChannel);
  const addChannel = useDawStore((s) => s.addChannel);
  const removeChannel = useDawStore((s) => s.removeChannel);
  const setActiveView = useDawStore((s) => s.setActiveView);

  const [renamingPattern, setRenamingPattern] = useState(false);
  const [patternNameDraft, setPatternNameDraft] = useState('');
  const [renamingChannelId, setRenamingChannelId] = useState<string | null>(null);
  const [channelNameDraft, setChannelNameDraft] = useState('');
  const [showAddMenu, setShowAddMenu] = useState(false);

  const pattern = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];
  const currentStepIdx = isPlaying ? playheadStep % pattern.lengthSteps : -1;

  const startRenamePattern = () => {
    setPatternNameDraft(pattern.name);
    setRenamingPattern(true);
  };

  return (
    <section
      aria-label="Channel Rack e Step Sequencer"
      className="flex h-full flex-col bg-[#13161a]"
    >
      {/* Rack Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252b34] bg-[#181c22] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xs font-semibold text-[#9aa4b2] whitespace-nowrap">Channel Rack</h1>
          <span className="text-[#2e343e]">·</span>

          {renamingPattern ? (
            <input
              type="text"
              autoFocus
              aria-label="Nome do pattern"
              value={patternNameDraft}
              onChange={(e) => setPatternNameDraft(e.target.value)}
              onBlur={() => {
                renamePattern(pattern.id, patternNameDraft);
                setRenamingPattern(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  renamePattern(pattern.id, patternNameDraft);
                  setRenamingPattern(false);
                } else if (e.key === 'Escape') {
                  setRenamingPattern(false);
                }
              }}
              className="w-48 rounded border border-amber-500/60 bg-[#111315] px-2 py-1 text-xs text-white outline-none"
            />
          ) : (
            <select
              aria-label="Selecionar pattern ativo"
              value={pattern.id}
              onChange={(e) => setActivePattern(e.target.value)}
              className="rounded border border-[#2e343e] bg-[#111315] px-2 py-1 text-xs font-medium text-[#e6e9ee] outline-none cursor-pointer"
            >
              {project.patterns.map((p) => (
                <option key={p.id} value={p.id} className="bg-[#1b1f24]">
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => createPattern()}
            title="Criar novo pattern"
            aria-label="Criar novo pattern"
            className="flex h-7 items-center gap-1 rounded border border-[#2e343e] bg-[#20252d] px-2 text-xs text-[#d1d7e0] hover:border-amber-500/60 hover:text-amber-300"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Novo</span>
          </button>
          <button
            type="button"
            onClick={() => duplicatePattern(pattern.id)}
            title="Duplicar pattern atual"
            aria-label="Duplicar pattern atual"
            className="flex h-7 w-7 items-center justify-center rounded border border-[#2e343e] bg-[#20252d] text-[#9aa4b2] hover:text-white"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={startRenamePattern}
            title="Renomear pattern"
            aria-label="Renomear pattern"
            className="flex h-7 w-7 items-center justify-center rounded border border-[#2e343e] bg-[#20252d] text-[#9aa4b2] hover:text-white"
          >
            <Edit3 className="h-3.5 w-3.5" />
          </button>
          {project.patterns.length > 1 && (
            <button
              type="button"
              onClick={() => deletePattern(pattern.id)}
              title="Excluir pattern atual"
              aria-label="Excluir pattern atual"
              className="flex h-7 w-7 items-center justify-center rounded border border-[#2e343e] bg-[#20252d] text-[#9aa4b2] hover:bg-red-500/20 hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Step length */}
          <div className="flex items-center gap-1 rounded border border-[#2a3039] bg-[#111315] p-0.5">
            {([16, 32, 64] as const).map((len) => (
              <button
                key={len}
                type="button"
                onClick={() => setPatternLength(pattern.id, len)}
                className={`rounded-sm px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                  pattern.lengthSteps === len
                    ? 'bg-amber-500 text-[#111315] font-semibold'
                    : 'text-[#8e98a8] hover:text-white'
                }`}
              >
                {len}
              </button>
            ))}
          </div>

          {/* Global Swing */}
          <label className="flex items-center gap-2 text-xs text-[#9aa4b2]">
            <span>Swing</span>
            <input
              type="range"
              min={0}
              max={0.65}
              step={0.01}
              value={project.swing}
              onChange={(e) => setSwing(Number(e.target.value))}
              className="studio-slider w-20"
            />
            <span className="w-8 text-right font-mono text-[11px] text-amber-400 tabular-nums">
              {Math.round((project.swing / 0.65) * 100)}%
            </span>
          </label>

          {/* Add Channel Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowAddMenu((v) => !v)}
              className="flex h-7 items-center gap-1 rounded bg-[#262d37] px-2.5 text-xs font-medium text-[#e6e9ee] hover:bg-[#313a46]"
            >
              <Plus className="h-3.5 w-3.5 text-amber-400" />
              <span>Instrumento</span>
            </button>
            {showAddMenu && (
              <div className="absolute right-0 top-8 z-30 w-44 rounded border border-[#2e343e] bg-[#1a1e24] p-1 shadow-xl">
                {NEW_CHANNEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.kind}
                    type="button"
                    onClick={() => {
                      addChannel({ name: opt.label, kind: opt.kind });
                      setShowAddMenu(false);
                    }}
                    className="flex w-full items-center rounded px-2 py-1.5 text-left text-xs text-[#cfd6df] hover:bg-[#2a313b] hover:text-amber-300"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Scrollable Sequencer Grid */}
      <div className="flex-1 overflow-auto p-3">
        <div className="min-w-max space-y-1.5">
          {/* Step Ruler */}
          <div className="flex items-center">
            <div className="w-[434px] shrink-0 px-2 text-[10px] font-medium text-[#6e7989]">
              Canal · Insert · Vol · Pan
            </div>
            <div className="flex items-center gap-1">
              {Array.from({ length: pattern.lengthSteps }).map((_, sIdx) => {
                const isBeatStart = sIdx % 4 === 0;
                const isBarStart = sIdx % 16 === 0;
                const isPlayhead = sIdx === currentStepIdx;
                return (
                  <div
                    key={sIdx}
                    className={`w-7 text-center font-mono text-[10px] tabular-nums ${
                      isPlayhead
                        ? 'text-amber-400 font-bold'
                        : isBarStart
                          ? 'text-[#cfd6df]'
                          : isBeatStart
                            ? 'text-[#8e98a8]'
                            : 'text-[#4f5866]'
                    } ${sIdx > 0 && sIdx % 4 === 0 ? 'ml-1.5' : ''}`}
                  >
                    {sIdx + 1}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Channel Rows */}
          {project.channels.map((ch) => {
            const steps = pattern.steps[ch.id] ?? Array(pattern.lengthSteps).fill(0);
            const noteCount = (pattern.notes[ch.id] ?? []).length;
            const isSelected = ch.id === selectedChannelId;
            const isLit = activeChannels.has(ch.id);

            return (
              <div
                key={ch.id}
                className={`flex items-center rounded border px-1.5 py-1.5 transition-colors ${
                  isSelected
                    ? 'border-amber-500/45 bg-[#1d2229]'
                    : 'border-[#232830] bg-[#181c22] hover:bg-[#1c2128]'
                }`}
              >
                {/* Channel Controls */}
                <div className="flex w-[428px] shrink-0 items-center gap-1.5 pr-2">
                  {/* Mute / Solo */}
                  <button
                    type="button"
                    onClick={() => updateChannel(ch.id, { mute: !ch.mute })}
                    title="Mute"
                    aria-label={`Mute ${ch.name}`}
                    className={`h-5 w-5 shrink-0 rounded text-[10px] font-bold transition-colors ${
                      ch.mute
                        ? 'bg-red-600/30 text-red-300'
                        : 'bg-[#262b33] text-[#7c8798] hover:text-white'
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => updateChannel(ch.id, { solo: !ch.solo })}
                    title="Solo"
                    aria-label={`Solo ${ch.name}`}
                    className={`h-5 w-5 shrink-0 rounded text-[10px] font-bold transition-colors ${
                      ch.solo
                        ? 'bg-amber-500/30 text-amber-300'
                        : 'bg-[#262b33] text-[#7c8798] hover:text-white'
                    }`}
                  >
                    S
                  </button>

                  {/* Activity LED */}
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-1 shrink-0 rounded-xs transition-colors"
                    style={{
                      backgroundColor: isLit ? ch.color : '#2e343e',
                    }}
                  />

                  {/* Color + Name button (preview + select + double-click rename) */}
                  {renamingChannelId === ch.id ? (
                    <input
                      type="text"
                      autoFocus
                      aria-label={`Editar nome de ${ch.name}`}
                      value={channelNameDraft}
                      onChange={(e) => setChannelNameDraft(e.target.value)}
                      onBlur={() => {
                        if (channelNameDraft.trim()) {
                          updateChannel(ch.id, { name: channelNameDraft.trim().slice(0, 32) });
                        }
                        setRenamingChannelId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          if (channelNameDraft.trim()) {
                            updateChannel(ch.id, { name: channelNameDraft.trim().slice(0, 32) });
                          }
                          setRenamingChannelId(null);
                        } else if (e.key === 'Escape') {
                          setRenamingChannelId(null);
                        }
                      }}
                      className="h-7 min-w-[130px] flex-1 rounded border border-amber-500/60 bg-[#111315] px-2 text-xs text-white outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        selectChannel(ch.id);
                        engineRef.current?.previewChannel(ch, ch.kind === 'synth_bass' ? 40 : 60, 0.85, 0.35);
                      }}
                      onDoubleClick={() => {
                        setChannelNameDraft(ch.name);
                        setRenamingChannelId(ch.id);
                      }}
                      title="Clique para ouvir · Duplo clique para renomear"
                      className="flex h-7 min-w-[130px] flex-1 items-center gap-2 rounded border border-[#2d3440] bg-[#14171b] px-2 text-left text-xs font-medium text-[#e6e9ee] hover:border-[#495466]"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-xs"
                        style={{ backgroundColor: ch.color }}
                      />
                      <span className="truncate">{ch.name}</span>
                    </button>
                  )}

                  {/* Mixer insert routing */}
                  <select
                    aria-label={`Insert do mixer para ${ch.name}`}
                    value={ch.mixerInsert}
                    onChange={(e) => updateChannel(ch.id, { mixerInsert: Number(e.target.value) })}
                    className="w-9 rounded border border-[#2d3440] bg-[#111315] py-0.5 text-center font-mono text-[10px] text-[#cfd6df] outline-none tabular-nums"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                      <option key={n} value={n} className="bg-[#1b1f24]">
                        {n}
                      </option>
                    ))}
                  </select>

                  {/* Mini Volume */}
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={ch.volume}
                    onChange={(e) => updateChannel(ch.id, { volume: Number(e.target.value) })}
                    title={`Volume: ${Math.round(ch.volume * 100)}%`}
                    aria-label={`Volume ${ch.name}`}
                    className="studio-slider w-12"
                  />

                  {/* Mini Pan */}
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.02}
                    value={ch.pan}
                    onChange={(e) => updateChannel(ch.id, { pan: Number(e.target.value) })}
                    title={`Pan: ${Math.round(ch.pan * 100)}`}
                    aria-label={`Pan ${ch.name}`}
                    className="studio-slider w-9"
                  />

                  {/* Piano Roll shortcut */}
                  <button
                    type="button"
                    onClick={() => {
                      selectChannel(ch.id);
                      setActiveView('pianoroll');
                    }}
                    title="Abrir no Piano Roll"
                    aria-label={`Abrir Piano Roll de ${ch.name}`}
                    className={`flex h-6 items-center gap-1 rounded px-1.5 text-[10px] transition-colors ${
                      noteCount > 0
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-[#252b34] text-[#8e98a8] hover:text-white'
                    }`}
                  >
                    <Piano className="h-3 w-3" />
                    {noteCount > 0 && <span className="font-mono tabular-nums">{noteCount}</span>}
                  </button>

                  {project.channels.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeChannel(ch.id)}
                      title="Remover canal"
                      aria-label={`Remover canal ${ch.name}`}
                      className="rounded p-1 text-[#5f6a79] hover:bg-red-500/20 hover:text-red-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {/* Step Buttons */}
                <div className="flex items-center gap-1">
                  {Array.from({ length: pattern.lengthSteps }).map((_, sIdx) => {
                    const val = steps[sIdx] ?? 0;
                    const active = val > 0;
                    const beatGroup = Math.floor(sIdx / 4) % 2;
                    const isPlayhead = sIdx === currentStepIdx;
                    return (
                      <button
                        key={sIdx}
                        type="button"
                        aria-label={`${ch.name} step ${sIdx + 1} ${active ? 'ativo' : 'inativo'}`}
                        aria-pressed={active}
                        onClick={() => {
                          toggleStep(pattern.id, ch.id, sIdx, 0.85);
                          if (!active) {
                            engineRef.current?.previewChannel(ch, 60, 0.85, 0.25);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setStepVelocity(pattern.id, ch.id, sIdx, 0);
                        }}
                        className={`relative h-8 w-7 rounded-sm border transition-all ${
                          sIdx > 0 && sIdx % 4 === 0 ? 'ml-1.5' : ''
                        } ${
                          isPlayhead
                            ? 'ring-1 ring-amber-400 ring-offset-1 ring-offset-[#181c22]'
                            : ''
                        } ${
                          active
                            ? 'border-black/40 shadow-inner'
                            : beatGroup === 0
                              ? 'border-[#2f3641] bg-[#252b34] hover:bg-[#303844]'
                              : 'border-[#3a3632] bg-[#302c28] hover:bg-[#3d3731]'
                        }`}
                        style={
                          active
                            ? {
                                backgroundColor: ch.color,
                                opacity: 0.48 + val * 0.52,
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected channel synth quick bar */}
      {(() => {
        const ch = project.channels.find((c) => c.id === selectedChannelId);
        if (!ch || !ch.kind.startsWith('synth_')) return null;
        return (
          <div className="flex flex-wrap items-center gap-4 border-t border-[#252b34] bg-[#161a20] px-4 py-2 text-xs">
            <span className="font-semibold text-[#d1d7e0] whitespace-nowrap">
              Sintetizador · {ch.name}
            </span>
            <label className="flex items-center gap-1.5 text-[#9aa4b2]">
              <span>Onda</span>
              <select
                value={ch.synth.waveform}
                onChange={(e) =>
                  updateChannel(ch.id, {
                    synth: {
                      ...ch.synth,
                      waveform: e.target.value as 'sawtooth' | 'square' | 'triangle' | 'sine',
                    },
                  })
                }
                className="rounded border border-[#2e343e] bg-[#111315] px-1.5 py-0.5 text-[11px] text-[#e6e9ee]"
              >
                <option value="sawtooth">Saw</option>
                <option value="square">Square</option>
                <option value="triangle">Triangle</option>
                <option value="sine">Sine</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[#9aa4b2]">
              <span>Cutoff</span>
              <input
                type="range"
                min={120}
                max={9000}
                step={20}
                value={ch.synth.cutoff}
                onChange={(e) =>
                  updateChannel(ch.id, {
                    synth: { ...ch.synth, cutoff: Number(e.target.value) },
                  })
                }
                className="studio-slider w-20"
              />
              <span className="font-mono text-[10px] text-amber-400 tabular-nums">
                {Math.round(ch.synth.cutoff)}Hz
              </span>
            </label>
            <label className="flex items-center gap-1.5 text-[#9aa4b2]">
              <span>Attack</span>
              <input
                type="range"
                min={0.004}
                max={0.8}
                step={0.005}
                value={ch.synth.attack}
                onChange={(e) =>
                  updateChannel(ch.id, {
                    synth: { ...ch.synth, attack: Number(e.target.value) },
                  })
                }
                className="studio-slider w-16"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[#9aa4b2]">
              <span>Release</span>
              <input
                type="range"
                min={0.04}
                max={1.8}
                step={0.02}
                value={ch.synth.release}
                onChange={(e) =>
                  updateChannel(ch.id, {
                    synth: { ...ch.synth, release: Number(e.target.value) },
                  })
                }
                className="studio-slider w-16"
              />
            </label>
          </div>
        );
      })()}
    </section>
  );
};
