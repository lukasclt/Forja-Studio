import React, { useEffect, useRef } from 'react';
import { useDawStore } from '../../store/useDawStore';
import type { StudioAudioEngine } from '../../audio/engine';
import { gainToDbString } from '../../utils/music';

interface MixerProps {
  engineRef: React.MutableRefObject<StudioAudioEngine | null>;
}

export const Mixer: React.FC<MixerProps> = ({ engineRef }) => {
  const project = useDawStore((s) => s.project);
  const selectedMixerInsert = useDawStore((s) => s.selectedMixerInsert);
  const selectMixerInsert = useDawStore((s) => s.selectMixerInsert);
  const updateMixerInsert = useDawStore((s) => s.updateMixerInsert);

  const meterRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // Real-time AnalyserNode VU meters across Master + 8 Inserts
  useEffect(() => {
    let rafId = 0;
    const smooth: Record<number, number> = {};
    const tick = () => {
      for (const m of project.mixer) {
        const peak = engineRef.current?.getInsertPeak(m.index) ?? 0;
        const prev = smooth[m.index] ?? 0;
        const next = Math.max(peak, prev * 0.85);
        smooth[m.index] = next;
        const el = meterRefs.current[m.index];
        if (el) {
          el.style.transform = `scaleY(${Math.min(1, next)})`;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [engineRef, project.mixer]);

  const active = project.mixer.find((m) => m.index === selectedMixerInsert) ?? project.mixer[0];

  return (
    <section
      aria-label="Mixer e Efeitos"
      className="flex h-full flex-col lg:flex-row bg-[#121519] overflow-hidden"
    >
      {/* Left: Channel Strips */}
      <div className="flex flex-1 overflow-x-auto overflow-y-auto p-3 gap-1.5">
        {project.mixer.map((insert) => {
          const isMaster = insert.index === 0;
          const isSelected = insert.index === selectedMixerInsert;
          return (
            <div
              key={insert.index}
              className={`flex w-[84px] shrink-0 flex-col items-center justify-start gap-4 rounded border px-1.5 py-3 transition-colors ${
                isSelected
                  ? 'border-amber-500/60 bg-[#1e232b]'
                  : isMaster
                    ? 'border-[#3d3731] bg-[#1a1917]'
                    : 'border-[#252b34] bg-[#171b21]'
              }`}
            >
              {/* Header */}
              <button
                type="button"
                onClick={() => selectMixerInsert(insert.index)}
                className="w-full text-center"
              >
                <div className="font-mono text-[10px] text-[#7c8798]">
                  {isMaster ? 'MASTER' : `INS ${insert.index}`}
                </div>
                <div className="truncate text-[11px] font-semibold text-[#e6e9ee]">
                  {insert.name}
                </div>
              </button>

              {/* Mute / Solo */}
              <div className="my-1.5 flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => updateMixerInsert(insert.index, { mute: !insert.mute })}
                  aria-label={`Mute ${insert.name}`}
                  className={`h-5 w-7 rounded text-[10px] font-bold ${
                    insert.mute
                      ? 'bg-red-600/35 text-red-300'
                      : 'bg-[#252b34] text-[#8e98a8] hover:text-white'
                  }`}
                >
                  M
                </button>
                {!isMaster && (
                  <button
                    type="button"
                    onClick={() => updateMixerInsert(insert.index, { solo: !insert.solo })}
                    aria-label={`Solo ${insert.name}`}
                    className={`h-5 w-7 rounded text-[10px] font-bold ${
                      insert.solo
                        ? 'bg-amber-500/30 text-amber-300'
                        : 'bg-[#252b34] text-[#8e98a8] hover:text-white'
                    }`}
                  >
                    S
                  </button>
                )}
              </div>

              {/* Pan */}
              <div className="w-full px-1">
                <div className="flex justify-between text-[9px] text-[#6e7989] font-mono">
                  <span>L</span>
                  <span>Pan</span>
                  <span>R</span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={insert.pan}
                  onChange={(e) => updateMixerInsert(insert.index, { pan: Number(e.target.value) })}
                  aria-label={`Pan ${insert.name}`}
                  className="studio-slider w-full"
                />
              </div>

              {/* Fader + VU Meter */}
              <div className="my-2 flex items-center justify-center gap-2.5">
                <div className="relative h-[148px] w-3 overflow-hidden rounded-sm border border-[#252b34] bg-[#0e1013]">
                  <div
                    ref={(el) => {
                      meterRefs.current[insert.index] = el;
                    }}
                    className="absolute inset-0 origin-bottom bg-gradient-to-t from-emerald-500 via-amber-400 to-red-500"
                    style={{ transform: 'scaleY(0)' }}
                  />
                </div>
                <input
                  type="range"
                  min={0}
                  max={1.25}
                  step={0.01}
                  value={insert.volume}
                  onChange={(e) => updateMixerInsert(insert.index, { volume: Number(e.target.value) })}
                  aria-label={`Volume ${insert.name}`}
                  className="mixer-fader"
                />
              </div>

              {/* Gain Readout + FX Indicator */}
              <div className="w-full space-y-1 text-center">
                <div className="font-mono text-[10px] text-amber-300 tabular-nums">
                  {gainToDbString(insert.volume)}
                </div>
                <div className="font-mono text-[9px] text-[#6e7989]">
                  {[
                    insert.eq.enabled ? 'EQ' : '',
                    insert.filter.enabled ? 'FLT' : '',
                    insert.delay.enabled ? 'DLY' : '',
                    insert.reverb.enabled ? 'RVB' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Dry'}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Right: Effects Rack for Selected Insert */}
      <aside className="flex w-full lg:w-[272px] shrink-0 flex-col border-t lg:border-t-0 lg:border-l border-[#2a3039] bg-[#161a20] p-3.5 overflow-y-auto space-y-4">
        <div className="border-b border-[#262d37] pb-2">
          <div className="text-[11px] font-medium text-[#7c8798]">
            Rack de Efeitos · {active.index === 0 ? 'Master' : `Insert ${active.index}`}
          </div>
          <h2 className="text-sm font-semibold text-white">{active.name}</h2>
        </div>

        {/* 3-Band EQ */}
        <div className="space-y-2 border-b border-[#242a33] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#d1d7e0]">EQ de 3 Bandas</span>
            <button
              type="button"
              onClick={() =>
                updateMixerInsert(active.index, {
                  eq: { ...active.eq, enabled: !active.eq.enabled },
                })
              }
              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                active.eq.enabled
                  ? 'bg-amber-500 text-[#111315]'
                  : 'bg-[#252b34] text-[#8e98a8]'
              }`}
            >
              {active.eq.enabled ? 'Ligado' : 'Off'}
            </button>
          </div>
          {(
            [
              ['lowGain', 'Grave (180Hz)'],
              ['midGain', 'Médio (1.2kHz)'],
              ['highGain', 'Agudo (5.2kHz)'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
              <span className="w-24">{label}</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={active.eq[key]}
                onChange={(e) =>
                  updateMixerInsert(active.index, {
                    eq: { ...active.eq, [key]: Number(e.target.value) },
                  })
                }
                className="studio-slider flex-1"
              />
              <span className="w-10 text-right font-mono text-[10px] text-amber-300 tabular-nums">
                {active.eq[key] >= 0 ? `+${active.eq[key]}` : active.eq[key]}
              </span>
            </label>
          ))}
        </div>

        {/* Filter */}
        <div className="space-y-2 border-b border-[#242a33] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#d1d7e0]">Filtro Ressonante</span>
            <button
              type="button"
              onClick={() =>
                updateMixerInsert(active.index, {
                  filter: { ...active.filter, enabled: !active.filter.enabled },
                })
              }
              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                active.filter.enabled
                  ? 'bg-amber-500 text-[#111315]'
                  : 'bg-[#252b34] text-[#8e98a8]'
              }`}
            >
              {active.filter.enabled ? 'Ligado' : 'Off'}
            </button>
          </div>
          <div className="flex gap-1">
            {(['lowpass', 'highpass'] as const).map((ft) => (
              <button
                key={ft}
                type="button"
                onClick={() =>
                  updateMixerInsert(active.index, {
                    filter: { ...active.filter, type: ft },
                  })
                }
                className={`flex-1 rounded py-1 text-[10px] font-medium ${
                  active.filter.type === ft
                    ? 'bg-[#2d3542] text-amber-300'
                    : 'bg-[#1c2128] text-[#7c8798]'
                }`}
              >
                {ft === 'lowpass' ? 'Low-Pass' : 'High-Pass'}
              </button>
            ))}
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
            <span className="w-20">Frequência</span>
            <input
              type="range"
              min={100}
              max={16000}
              step={50}
              value={active.filter.frequency}
              onChange={(e) =>
                updateMixerInsert(active.index, {
                  filter: { ...active.filter, frequency: Number(e.target.value) },
                })
              }
              className="studio-slider flex-1"
            />
            <span className="w-12 text-right font-mono text-[10px] text-amber-300 tabular-nums">
              {active.filter.frequency >= 1000
                ? `${(active.filter.frequency / 1000).toFixed(1)}k`
                : `${active.filter.frequency}`}
            </span>
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
            <span className="w-20">Ressonância</span>
            <input
              type="range"
              min={0.5}
              max={12}
              step={0.1}
              value={active.filter.resonance}
              onChange={(e) =>
                updateMixerInsert(active.index, {
                  filter: { ...active.filter, resonance: Number(e.target.value) },
                })
              }
              className="studio-slider flex-1"
            />
            <span className="w-12 text-right font-mono text-[10px] text-amber-300 tabular-nums">
              Q {active.filter.resonance.toFixed(1)}
            </span>
          </label>
        </div>

        {/* Delay */}
        <div className="space-y-2 border-b border-[#242a33] pb-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#d1d7e0]">Delay Estéreo (BPM)</span>
            <button
              type="button"
              onClick={() =>
                updateMixerInsert(active.index, {
                  delay: { ...active.delay, enabled: !active.delay.enabled },
                })
              }
              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                active.delay.enabled
                  ? 'bg-amber-500 text-[#111315]'
                  : 'bg-[#252b34] text-[#8e98a8]'
              }`}
            >
              {active.delay.enabled ? 'Ligado' : 'Off'}
            </button>
          </div>
          <div className="flex gap-1">
            {(['1/4', '1/8', '3/16', '1/16'] as const).map((div) => (
              <button
                key={div}
                type="button"
                onClick={() =>
                  updateMixerInsert(active.index, {
                    delay: { ...active.delay, division: div },
                  })
                }
                className={`flex-1 rounded py-1 font-mono text-[10px] ${
                  active.delay.division === div
                    ? 'bg-[#2d3542] text-amber-300'
                    : 'bg-[#1c2128] text-[#7c8798]'
                }`}
              >
                {div}
              </button>
            ))}
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
            <span className="w-16">Feedback</span>
            <input
              type="range"
              min={0}
              max={0.82}
              step={0.02}
              value={active.delay.feedback}
              onChange={(e) =>
                updateMixerInsert(active.index, {
                  delay: { ...active.delay, feedback: Number(e.target.value) },
                })
              }
              className="studio-slider flex-1"
            />
            <span className="w-9 text-right font-mono text-[10px] text-amber-300 tabular-nums">
              {Math.round(active.delay.feedback * 100)}%
            </span>
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
            <span className="w-16">Mix</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={active.delay.mix}
              onChange={(e) =>
                updateMixerInsert(active.index, {
                  delay: { ...active.delay, mix: Number(e.target.value) },
                })
              }
              className="studio-slider flex-1"
            />
            <span className="w-9 text-right font-mono text-[10px] text-amber-300 tabular-nums">
              {Math.round(active.delay.mix * 100)}%
            </span>
          </label>
        </div>

        {/* Reverb */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#d1d7e0]">Reverb Sintético</span>
            <button
              type="button"
              onClick={() =>
                updateMixerInsert(active.index, {
                  reverb: { ...active.reverb, enabled: !active.reverb.enabled },
                })
              }
              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                active.reverb.enabled
                  ? 'bg-amber-500 text-[#111315]'
                  : 'bg-[#252b34] text-[#8e98a8]'
              }`}
            >
              {active.reverb.enabled ? 'Ligado' : 'Off'}
            </button>
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
            <span className="w-16">Decay</span>
            <input
              type="range"
              min={0.5}
              max={4.5}
              step={0.1}
              value={active.reverb.decay}
              onChange={(e) =>
                updateMixerInsert(active.index, {
                  reverb: { ...active.reverb, decay: Number(e.target.value) },
                })
              }
              className="studio-slider flex-1"
            />
            <span className="w-9 text-right font-mono text-[10px] text-amber-300 tabular-nums">
              {active.reverb.decay.toFixed(1)}s
            </span>
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#9aa4b2]">
            <span className="w-16">Mix</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={active.reverb.mix}
              onChange={(e) =>
                updateMixerInsert(active.index, {
                  reverb: { ...active.reverb, mix: Number(e.target.value) },
                })
              }
              className="studio-slider flex-1"
            />
            <span className="w-9 text-right font-mono text-[10px] text-amber-300 tabular-nums">
              {Math.round(active.reverb.mix * 100)}%
            </span>
          </label>
        </div>
      </aside>
    </section>
  );
};
