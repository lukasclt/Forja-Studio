import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Eraser,
  Ghost,
  MousePointer2,
  Pencil,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useDawStore } from '../../store/useDawStore';
import type { StudioAudioEngine } from '../../audio/engine';
import type { PianoNote, PianoTool, QuantizeValue } from '../../types/daw';
import {
  clamp,
  getQuantizeStepSize,
  isBlackKey,
  midiToNoteName,
  quantizeStep,
} from '../../utils/music';

interface PianoRollProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
  playheadStep: number;
}

const MIN_MIDI = 36; // C2
const MAX_MIDI = 83; // B5
const ROW_H = 18;
const STEP_W = 66;
const KEY_W = 68;

const PIANO_KEYS: number[] = [];
for (let m = MAX_MIDI; m >= MIN_MIDI; m--) {
  PIANO_KEYS.push(m);
}

export const PianoRoll: React.FC<PianoRollProps> = ({ engineRef, playheadStep }) => {
  const project = useDawStore((s) => s.project);
  const activePatternId = useDawStore((s) => s.activePatternId);
  const selectedChannelId = useDawStore((s) => s.selectedChannelId);
  const isPlaying = useDawStore((s) => s.isPlaying);
  const pianoTool = useDawStore((s) => s.pianoTool);
  const quantize = useDawStore((s) => s.quantize);
  const ghostNotes = useDawStore((s) => s.ghostNotes);
  const selectedNoteIds = useDawStore((s) => s.selectedNoteIds);

  const selectChannel = useDawStore((s) => s.selectChannel);
  const setPianoTool = useDawStore((s) => s.setPianoTool);
  const setQuantize = useDawStore((s) => s.setQuantize);
  const toggleGhostNotes = useDawStore((s) => s.toggleGhostNotes);
  const addNote = useDawStore((s) => s.addNote);
  const updateNote = useDawStore((s) => s.updateNote);
  const deleteNotes = useDawStore((s) => s.deleteNotes);
  const setSelectedNoteIds = useDawStore((s) => s.setSelectedNoteIds);
  const replaceChannelNotes = useDawStore((s) => s.replaceChannelNotes);
  const setAiDrawerOpen = useDawStore((s) => s.setAiDrawerOpen);

  const pattern = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];
  const channel = project.channels.find((c) => c.id === selectedChannelId) ?? project.channels[0];
  const notes = pattern.notes[channel.id] ?? [];
  const totalSteps = pattern.lengthSteps;
  const gridWidth = totalSteps * STEP_W;
  const gridHeight = PIANO_KEYS.length * ROW_H;

  const gridRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll vertically so active channel's notes are immediately centered in view
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const targetMidi =
      notes.length > 0
        ? notes.reduce((acc, n) => acc + n.midi, 0) / notes.length
        : channel.kind === 'synth_bass'
          ? 45
          : 64;
    const targetY = (MAX_MIDI - targetMidi) * ROW_H;
    scroller.scrollTop = Math.max(0, targetY - scroller.clientHeight * 0.42);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id, pattern.id]);
  const [resizeState, setResizeState] = useState<{
    noteId: string;
    startX: number;
    origDur: number;
  } | null>(null);
  const [moveState, setMoveState] = useState<{
    noteId: string;
    startX: number;
    startY: number;
    origStart: number;
    origMidi: number;
  } | null>(null);
  const [selectBox, setSelectBox] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);

  const ghostList = useMemo(() => {
    if (!ghostNotes) return [];
    const list: Array<PianoNote & { chId: string }> = [];
    for (const ch of project.channels) {
      if (ch.id === channel.id) continue;
      for (const n of pattern.notes[ch.id] ?? []) {
        list.push({ ...n, chId: ch.id });
      }
    }
    return list;
  }, [ghostNotes, project.channels, pattern.notes, channel.id]);

  const handleGridPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!gridRef.current) return;
    if ((e.target as HTMLElement).dataset.noteHandle) return;
    const rect = gridRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (pianoTool === 'select') {
      setSelectBox({ x1: x, y1: y, x2: x, y2: y });
      setSelectedNoteIds([]);
      return;
    }

    if (pianoTool === 'pencil' && e.button === 0) {
      const rowIdx = Math.floor(y / ROW_H);
      const midi = MAX_MIDI - rowIdx;
      if (midi < MIN_MIDI || midi > MAX_MIDI) return;
      const rawStep = x / STEP_W;
      const startStep = quantizeStep(rawStep, quantize);
      const dur = Math.max(getQuantizeStepSize(quantize), 1);
      addNote(pattern.id, channel.id, {
        midi,
        startStep: clamp(startStep, 0, totalSteps - 0.25),
        durationSteps: Math.min(dur, totalSteps - startStep),
        velocity: 0.82,
      });
      engineRef.current?.previewChannel(channel, midi, 0.82, 0.3);
    }
  };

  const handleGridPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (resizeState) {
      const dx = e.clientX - resizeState.startX;
      const gridStep = getQuantizeStepSize(quantize);
      const deltaSteps = dx / STEP_W;
      const nextDur = Math.max(
        gridStep,
        quantizeStep(resizeState.origDur + deltaSteps, quantize)
      );
      updateNote(pattern.id, channel.id, resizeState.noteId, {
        durationSteps: clamp(nextDur, 0.25, totalSteps),
      });
      return;
    }

    if (moveState) {
      const dx = e.clientX - moveState.startX;
      const dy = e.clientY - moveState.startY;
      const nextStart = quantizeStep(moveState.origStart + dx / STEP_W, quantize);
      const nextMidi = clamp(Math.round(moveState.origMidi - dy / ROW_H), MIN_MIDI, MAX_MIDI);
      updateNote(pattern.id, channel.id, moveState.noteId, {
        startStep: clamp(nextStart, 0, totalSteps - 0.25),
        midi: nextMidi,
      });
      return;
    }

    if (selectBox && gridRef.current) {
      const rect = gridRef.current.getBoundingClientRect();
      setSelectBox({
        ...selectBox,
        x2: e.clientX - rect.left,
        y2: e.clientY - rect.top,
      });
    }
  };

  const handleGridPointerUp = () => {
    if (selectBox) {
      const minX = Math.min(selectBox.x1, selectBox.x2);
      const maxX = Math.max(selectBox.x1, selectBox.x2);
      const minY = Math.min(selectBox.y1, selectBox.y2);
      const maxY = Math.max(selectBox.y1, selectBox.y2);
      const picked = notes
        .filter((n) => {
          const nx = n.startStep * STEP_W;
          const nw = n.durationSteps * STEP_W;
          const ny = (MAX_MIDI - n.midi) * ROW_H;
          return nx + nw >= minX && nx <= maxX && ny + ROW_H >= minY && ny <= maxY;
        })
        .map((n) => n.id);
      setSelectedNoteIds(picked);
      setSelectBox(null);
    }
    setResizeState(null);
    setMoveState(null);
  };

  const handleVelocityChange = (noteId: string, e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = clamp(1 - (e.clientY - rect.top) / rect.height, 0.08, 1);
    updateNote(pattern.id, channel.id, noteId, { velocity: Number(ratio.toFixed(2)) });
  };

  const toolButtons: Array<{ id: PianoTool; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'pencil', label: 'Lápis', icon: Pencil },
    { id: 'eraser', label: 'Borracha', icon: Eraser },
    { id: 'select', label: 'Selecionar', icon: MousePointer2 },
  ];

  const currentStep = isPlaying ? playheadStep % totalSteps : -1;

  return (
    <section
      aria-label="Piano Roll"
      className="flex h-full flex-col bg-[#121519]"
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#252b34] bg-[#181c22] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xs font-semibold text-[#9aa4b2] whitespace-nowrap">Piano Roll</h1>
          <span className="text-[#2e343e]">·</span>

          <select
            aria-label="Canal no Piano Roll"
            value={channel.id}
            onChange={(e) => selectChannel(e.target.value)}
            className="rounded border border-[#2e343e] bg-[#111315] px-2 py-1 text-xs font-medium text-[#e6e9ee] outline-none"
          >
            {project.channels.map((ch) => (
              <option key={ch.id} value={ch.id} className="bg-[#1b1f24]">
                {ch.name}
              </option>
            ))}
          </select>

          <div className="flex items-center rounded border border-[#2a3039] bg-[#111315] p-0.5">
            {toolButtons.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPianoTool(t.id)}
                  className={`flex items-center gap-1 rounded-sm px-2 py-1 text-[11px] font-medium transition-colors ${
                    pianoTool === t.id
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

          <label className="flex items-center gap-1.5 text-xs text-[#9aa4b2]">
            <span>Snap</span>
            <select
              aria-label="Quantização"
              value={quantize}
              onChange={(e) => setQuantize(e.target.value as QuantizeValue)}
              className="rounded border border-[#2e343e] bg-[#111315] px-1.5 py-1 font-mono text-[11px] text-[#e6e9ee] outline-none"
            >
              <option value="1/4">1/4</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="1/32">1/32</option>
              <option value="free">Sem grade</option>
            </select>
          </label>

          <button
            type="button"
            onClick={toggleGhostNotes}
            className={`flex h-7 items-center gap-1 rounded border px-2 text-xs transition-colors ${
              ghostNotes
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : 'border-[#2e343e] bg-[#1e2228] text-[#8e98a8] hover:text-white'
            }`}
          >
            <Ghost className="h-3.5 w-3.5" />
            <span>Ghost Notes</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-[#7c8798] tabular-nums" data-testid="pianoroll-note-count">
            {notes.length} notas
          </span>
          <button
            type="button"
            onClick={() => setAiDrawerOpen(true)}
            className="flex h-7 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 text-xs font-medium text-amber-300 hover:bg-amber-500/25"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Compor IA</span>
          </button>
          {notes.length > 0 && (
            <button
              type="button"
              onClick={() => replaceChannelNotes(pattern.id, channel.id, [])}
              title="Limpar todas as notas deste canal"
              aria-label="Limpar notas do canal"
              className="flex h-7 items-center gap-1 rounded border border-[#2e343e] bg-[#1e2228] px-2 text-xs text-[#9aa4b2] hover:bg-red-500/20 hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Piano Keys + Grid */}
      <div ref={scrollContainerRef} className="flex min-h-0 flex-1 overflow-auto">
        {/* Vertical Keyboard */}
        <div
          className="sticky left-0 z-20 shrink-0 border-r border-[#2a3039] bg-[#14171b]"
          style={{ width: KEY_W, marginTop: 22 }}
        >
          {PIANO_KEYS.map((midi) => {
            const black = isBlackKey(midi);
            const isC = midi % 12 === 0;
            return (
              <button
                key={midi}
                type="button"
                onMouseDown={() => engineRef.current?.previewChannel(channel, midi, 0.85, 0.35)}
                style={{ height: ROW_H }}
                className={`flex w-full items-center justify-end border-b px-1.5 font-mono text-[10px] transition-colors ${
                  black
                    ? 'border-[#1f242c] bg-[#1a1e24] text-[#8e98a8] hover:bg-[#2a313c]'
                    : 'border-[#252b34] bg-[#2a3039] text-[#e6e9ee] hover:bg-amber-500/30'
                }`}
              >
                {isC || midi === 69 ? midiToNoteName(midi) : ''}
              </button>
            );
          })}
        </div>

        {/* Ruler + Grid */}
        <div className="relative" style={{ width: gridWidth }}>
          {/* Step Ruler */}
          <div className="sticky top-0 z-10 flex h-[22px] items-center border-b border-[#2a3039] bg-[#181c22]">
            {Array.from({ length: totalSteps }).map((_, s) => (
              <div
                key={s}
                style={{ width: STEP_W }}
                className={`flex h-full shrink-0 items-center border-r px-1 font-mono text-[10px] tabular-nums ${
                  s % 4 === 0
                    ? 'border-[#39414e] text-[#cfd6df]'
                    : 'border-[#22272f] text-[#5e6877]'
                }`}
              >
                {s % 16 === 0
                  ? `${Math.floor(s / 16) + 1}`
                  : s % 4 === 0
                    ? `.${Math.floor((s % 16) / 4) + 1}`
                    : ''}
              </div>
            ))}
          </div>

          {/* Interactive Note Canvas */}
          <div
            ref={gridRef}
            data-testid="pianoroll-grid"
            onPointerDown={handleGridPointerDown}
            onPointerMove={handleGridPointerMove}
            onPointerUp={handleGridPointerUp}
            className="relative cursor-crosshair select-none"
            style={{ width: gridWidth, height: gridHeight }}
          >
            {/* Horizontal key rows */}
            {PIANO_KEYS.map((midi) => {
              const black = isBlackKey(midi);
              return (
                <div
                  key={midi}
                  style={{ height: ROW_H }}
                  className={`border-b ${
                    black
                      ? 'border-[#1d2229] bg-[#111418]'
                      : 'border-[#20262e] bg-[#161a1f]'
                  }`}
                />
              );
            })}

            {/* Vertical grid lines */}
            <div className="pointer-events-none absolute inset-0 flex">
              {Array.from({ length: totalSteps }).map((_, s) => (
                <div
                  key={s}
                  style={{ width: STEP_W }}
                  className={`h-full shrink-0 border-r ${
                    s % 16 === 0
                      ? 'border-[#454f5e]'
                      : s % 4 === 0
                        ? 'border-[#2d3540]'
                        : 'border-[#1e232b]'
                  }`}
                />
              ))}
            </div>

            {/* Playhead */}
            {currentStep >= 0 && (
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-10 w-[2px] bg-amber-400"
                style={{ left: currentStep * STEP_W }}
              />
            )}

            {/* Ghost Notes */}
            {ghostList.map((gn) => {
              if (gn.midi < MIN_MIDI || gn.midi > MAX_MIDI) return null;
              return (
                <div
                  key={`g_${gn.chId}_${gn.id}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute rounded-[2px] border border-white/10 bg-slate-400/15"
                  style={{
                    left: gn.startStep * STEP_W,
                    top: (MAX_MIDI - gn.midi) * ROW_H + 1,
                    width: Math.max(8, gn.durationSteps * STEP_W - 1),
                    height: ROW_H - 2,
                  }}
                />
              );
            })}

            {/* Active Channel Notes */}
            {notes.map((n) => {
              if (n.midi < MIN_MIDI || n.midi > MAX_MIDI) return null;
              const selected = selectedNoteIds.includes(n.id);
              return (
                <div
                  key={n.id}
                  data-note-handle="body"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    if (pianoTool === 'eraser') {
                      deleteNotes(pattern.id, channel.id, [n.id]);
                      return;
                    }
                    setSelectedNoteIds([n.id]);
                    engineRef.current?.previewChannel(channel, n.midi, n.velocity, 0.25);
                    setMoveState({
                      noteId: n.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      origStart: n.startStep,
                      origMidi: n.midi,
                    });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    deleteNotes(pattern.id, channel.id, [n.id]);
                  }}
                  style={{
                    left: n.startStep * STEP_W,
                    top: (MAX_MIDI - n.midi) * ROW_H + 1,
                    width: Math.max(10, n.durationSteps * STEP_W - 1),
                    height: ROW_H - 2,
                    backgroundColor: channel.color,
                    opacity: 0.55 + n.velocity * 0.45,
                  }}
                  className={`group absolute z-10 flex cursor-grab items-center justify-between overflow-hidden rounded-[2px] border px-1 text-[9px] font-mono text-white shadow-sm ${
                    selected ? 'border-white ring-1 ring-amber-300' : 'border-black/40'
                  }`}
                >
                  <span className="truncate pointer-events-none drop-shadow">
                    {midiToNoteName(n.midi)}
                  </span>
                  <div
                    data-note-handle="resize"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setResizeState({
                        noteId: n.id,
                        startX: e.clientX,
                        origDur: n.durationSteps,
                      });
                    }}
                    className="h-full w-2 shrink-0 cursor-ew-resize hover:bg-white/30"
                  />
                </div>
              );
            })}

            {/* Multi-select box */}
            {selectBox && (
              <div
                className="pointer-events-none absolute z-20 border border-amber-400 bg-amber-400/15"
                style={{
                  left: Math.min(selectBox.x1, selectBox.x2),
                  top: Math.min(selectBox.y1, selectBox.y2),
                  width: Math.abs(selectBox.x2 - selectBox.x1),
                  height: Math.abs(selectBox.y2 - selectBox.y1),
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Bottom Velocity Lane */}
      <div className="flex h-20 shrink-0 border-t border-[#2a3039] bg-[#15181d]">
        <div
          className="flex shrink-0 flex-col justify-between border-r border-[#2a3039] px-2 py-2 text-[10px] text-[#7c8798]"
          style={{ width: KEY_W }}
        >
          <span className="font-semibold text-[#b4beca]">Velocity</span>
          <span className="leading-tight text-[9px]">Z–M / Q–P toca</span>
        </div>
        <div className="relative flex-1 overflow-x-auto">
          <div className="relative h-full" style={{ width: gridWidth }}>
            {notes.map((n) => (
              <button
                key={`vel_${n.id}`}
                type="button"
                aria-label={`Velocity ${midiToNoteName(n.midi)}`}
                onClick={(e) => handleVelocityChange(n.id, e)}
                style={{
                  left: n.startStep * STEP_W + 2,
                  width: Math.max(8, Math.min(18, n.durationSteps * STEP_W - 4)),
                }}
                className="absolute bottom-0 top-1 flex items-end rounded-t-sm hover:bg-white/5"
              >
                <div
                  className="w-full rounded-t-xs transition-all"
                  style={{
                    height: `${Math.round(n.velocity * 100)}%`,
                    backgroundColor: channel.color,
                  }}
                />
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
