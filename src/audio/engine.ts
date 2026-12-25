import type {
  Channel,
  MixerInsert,
  Pattern,
  ProjectState,
  TransportMode,
} from '../types/daw';
import {
  barDurationSec,
  computeSwingOffsetSec,
  delayDivisionToSec,
  encodeWavFromChannels,
  stepDurationSec,
  stepsPerBar,
} from '../utils/music';
import { createReverbImpulse, triggerInstrument, triggerMetronomeClick } from './instruments';

interface InsertNodes {
  input: GainNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  filter: BiquadFilterNode;
  dryGain: GainNode;
  delayNode: DelayNode;
  delayFeedback: GainNode;
  delayWet: GainNode;
  convolver: ConvolverNode;
  reverbWet: GainNode;
  panner: StereoPannerNode;
  fader: GainNode;
  analyser: AnalyserNode;
  lastDecay: number;
}

export interface PlayheadSnapshot {
  step: number;
  bar: number;
  activeChannels: Set<string>;
}

const SCHEDULE_AHEAD_SEC = 0.12;
const LOOKAHEAD_MS = 25;

export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private inserts = new Map<number, InsertNodes>();
  private masterLeftAnalyser: AnalyserNode | null = null;
  private masterRightAnalyser: AnalyserNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;

  private audioBufferCache = new Map<string, AudioBuffer>();
  private peakBuf = new Uint8Array(128);

  // Lookahead scheduler state
  private timerId: number | null = null;
  private isPlaying = false;
  private currentStep = 0; // floating/int step index within pattern or song
  private nextNoteTime = 0;
  private lastScheduledStep = -1;
  private channelActivityUntil = new Map<string, number>();

  private getStateFn: () => {
    project: ProjectState;
    activePatternId: string;
    transportMode: TransportMode;
    loopEnabled: boolean;
    metronomeEnabled: boolean;
  };
  private onPlayheadTick?: (snap: PlayheadSnapshot) => void;

  constructor(
    getStateFn: () => {
      project: ProjectState;
      activePatternId: string;
      transportMode: TransportMode;
      loopEnabled: boolean;
      metronomeEnabled: boolean;
    }
  ) {
    this.getStateFn = getStateFn;
  }

  public setPlayheadListener(fn: (snap: PlayheadSnapshot) => void): void {
    this.onPlayheadTick = fn;
  }

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.buildMixerGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private buildInsertChain(
    ctx: BaseAudioContext,
    insert: MixerInsert,
    bpm: number,
    output: AudioNode
  ): InsertNodes {
    const input = ctx.createGain();
    input.gain.value = 1;

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 180;
    eqLow.gain.value = insert.eq.enabled ? insert.eq.lowGain : 0;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 1200;
    eqMid.Q.value = 1.1;
    eqMid.gain.value = insert.eq.enabled ? insert.eq.midGain : 0;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 5200;
    eqHigh.gain.value = insert.eq.enabled ? insert.eq.highGain : 0;

    const filter = ctx.createBiquadFilter();
    filter.type = insert.filter.type;
    filter.frequency.value = insert.filter.enabled
      ? insert.filter.frequency
      : insert.filter.type === 'lowpass'
        ? 20000
        : 20;
    filter.Q.value = insert.filter.enabled ? insert.filter.resonance : 0.7;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;

    const delayNode = ctx.createDelay(2.0);
    delayNode.delayTime.value = delayDivisionToSec(insert.delay.division, bpm);
    const delayFeedback = ctx.createGain();
    delayFeedback.gain.value = insert.delay.enabled ? Math.min(0.85, insert.delay.feedback) : 0;
    const delayWet = ctx.createGain();
    delayWet.gain.value = insert.delay.enabled ? insert.delay.mix : 0;

    const convolver = ctx.createConvolver();
    const reverbDecay = Math.max(0.5, Math.min(4.5, insert.reverb.decay));
    convolver.buffer = createReverbImpulse(ctx, reverbDecay);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = insert.reverb.enabled ? insert.reverb.mix : 0;

    const panner = ctx.createStereoPanner();
    panner.pan.value = insert.pan;

    const fader = ctx.createGain();
    fader.gain.value = insert.mute ? 0 : insert.volume;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;

    // Signal routing
    input.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(filter);

    // Dry path
    filter.connect(dryGain);
    dryGain.connect(panner);

    // Delay path
    filter.connect(delayNode);
    delayNode.connect(delayFeedback);
    delayFeedback.connect(delayNode);
    delayNode.connect(delayWet);
    delayWet.connect(panner);

    // Reverb path
    filter.connect(convolver);
    convolver.connect(reverbWet);
    reverbWet.connect(panner);

    panner.connect(fader);
    fader.connect(analyser);
    analyser.connect(output);

    return {
      input,
      eqLow,
      eqMid,
      eqHigh,
      filter,
      dryGain,
      delayNode,
      delayFeedback,
      delayWet,
      convolver,
      reverbWet,
      panner,
      fader,
      analyser,
      lastDecay: reverbDecay,
    };
  }

  private buildMixerGraph(ctx: AudioContext): void {
    const { project } = this.getStateFn();

    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = -2;
    masterLimiter.knee.value = 6;
    masterLimiter.ratio.value = 8;
    masterLimiter.attack.value = 0.004;
    masterLimiter.release.value = 0.08;
    this.masterLimiter = masterLimiter;

    const splitter = ctx.createChannelSplitter(2);
    const leftAnalyser = ctx.createAnalyser();
    const rightAnalyser = ctx.createAnalyser();
    leftAnalyser.fftSize = 256;
    rightAnalyser.fftSize = 256;
    leftAnalyser.smoothingTimeConstant = 0.72;
    rightAnalyser.smoothingTimeConstant = 0.72;
    this.masterLeftAnalyser = leftAnalyser;
    this.masterRightAnalyser = rightAnalyser;

    masterLimiter.connect(splitter);
    splitter.connect(leftAnalyser, 0);
    splitter.connect(rightAnalyser, 1);
    masterLimiter.connect(ctx.destination);

    const masterData = project.mixer.find((m) => m.index === 0);
    if (masterData) {
      const masterChain = this.buildInsertChain(ctx, masterData, project.bpm, masterLimiter);
      this.inserts.set(0, masterChain);
    }

    for (const insert of project.mixer) {
      if (insert.index === 0) continue;
      const masterInput = this.inserts.get(0)?.input ?? masterLimiter;
      const chain = this.buildInsertChain(ctx, insert, project.bpm, masterInput);
      this.inserts.set(insert.index, chain);
    }
  }

  public syncMixerParams(mixer: MixerInsert[], bpm: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const anySolo = mixer.some((m) => m.index > 0 && m.solo);

    for (const m of mixer) {
      const node = this.inserts.get(m.index);
      if (!node) continue;

      const isSilenced = m.mute || (m.index > 0 && anySolo && !m.solo);
      node.fader.gain.setTargetAtTime(isSilenced ? 0 : m.volume, now, 0.015);
      node.panner.pan.setTargetAtTime(m.pan, now, 0.015);

      node.eqLow.gain.setTargetAtTime(m.eq.enabled ? m.eq.lowGain : 0, now, 0.02);
      node.eqMid.gain.setTargetAtTime(m.eq.enabled ? m.eq.midGain : 0, now, 0.02);
      node.eqHigh.gain.setTargetAtTime(m.eq.enabled ? m.eq.highGain : 0, now, 0.02);

      if (node.filter.type !== m.filter.type) {
        node.filter.type = m.filter.type;
      }
      node.filter.frequency.setTargetAtTime(
        m.filter.enabled ? m.filter.frequency : m.filter.type === 'lowpass' ? 20000 : 20,
        now,
        0.02
      );
      node.filter.Q.setTargetAtTime(m.filter.enabled ? m.filter.resonance : 0.7, now, 0.02);

      node.delayNode.delayTime.setTargetAtTime(delayDivisionToSec(m.delay.division, bpm), now, 0.04);
      node.delayFeedback.gain.setTargetAtTime(m.delay.enabled ? Math.min(0.85, m.delay.feedback) : 0, now, 0.02);
      node.delayWet.gain.setTargetAtTime(m.delay.enabled ? m.delay.mix : 0, now, 0.02);

      if (Math.abs(node.lastDecay - m.reverb.decay) > 0.25) {
        node.convolver.buffer = createReverbImpulse(this.ctx, m.reverb.decay);
        node.lastDecay = m.reverb.decay;
      }
      node.reverbWet.gain.setTargetAtTime(m.reverb.enabled ? m.reverb.mix : 0, now, 0.02);
    }
  }

  public async loadAudioBuffer(cacheKey: string, urlOrBlob: string | Blob): Promise<AudioBuffer> {
    const cached = this.audioBufferCache.get(cacheKey);
    if (cached) return cached;

    const ctx = this.ensureContext();
    let arr: ArrayBuffer;
    if (typeof urlOrBlob === 'string') {
      const res = await fetch(urlOrBlob);
      if (!res.ok) throw new Error(`Falha ao carregar áudio (${res.status})`);
      arr = await res.arrayBuffer();
    } else {
      arr = await urlOrBlob.arrayBuffer();
    }

    const decoded = await ctx.decodeAudioData(arr.slice(0));
    this.audioBufferCache.set(cacheKey, decoded);
    return decoded;
  }

  public getCachedBuffer(cacheKey?: string): AudioBuffer | null {
    if (!cacheKey) return null;
    return this.audioBufferCache.get(cacheKey) ?? null;
  }

  public previewChannel(channel: Channel, midi = 60, velocity = 0.85, durationSec = 0.45): void {
    const ctx = this.ensureContext();
    const target = this.inserts.get(channel.mixerInsert)?.input ?? this.inserts.get(0)?.input ?? ctx.destination;
    const buffer = channel.sampleAssetId
      ? this.audioBufferCache.get(channel.sampleAssetId)
      : channel.sampleUrl
        ? this.audioBufferCache.get(channel.sampleUrl)
        : null;

    if (!buffer && channel.kind === 'sampler' && channel.sampleUrl) {
      const key = channel.sampleAssetId ?? channel.sampleUrl;
      void this.loadAudioBuffer(key, channel.sampleUrl).then((loaded) => {
        triggerInstrument(ctx, {
          channel,
          midi,
          when: ctx.currentTime + 0.005,
          durationSec,
          velocity,
          destination: target,
          sampleBuffer: loaded,
        });
      });
      return;
    }

    triggerInstrument(ctx, {
      channel,
      midi,
      when: ctx.currentTime + 0.005,
      durationSec,
      velocity,
      destination: target,
      sampleBuffer: buffer,
    });
    this.markChannelActive(channel.id, 140);
  }

  public async previewAssetUrl(cacheKey: string, url: string): Promise<void> {
    const ctx = this.ensureContext();
    const buf = await this.loadAudioBuffer(cacheKey, url);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.72;
    src.connect(gain);
    gain.connect(this.inserts.get(0)?.input ?? ctx.destination);
    src.start();
  }

  private markChannelActive(channelId: string, ms = 130): void {
    this.channelActivityUntil.set(channelId, performance.now() + ms);
  }

  public start(startStep = 0): void {
    const ctx = this.ensureContext();
    if (this.isPlaying) return;
    const { project } = this.getStateFn();
    this.syncMixerParams(project.mixer, project.bpm);

    this.isPlaying = true;
    this.currentStep = Math.max(0, startStep);
    this.lastScheduledStep = -1;
    this.nextNoteTime = ctx.currentTime + 0.03;

    this.timerId = window.setInterval(() => this.schedulerTick(), LOOKAHEAD_MS);
  }

  public pause(): void {
    this.isPlaying = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  public stop(): void {
    this.pause();
    this.currentStep = 0;
    this.lastScheduledStep = -1;
    this.onPlayheadTick?.({
      step: 0,
      bar: 0,
      activeChannels: new Set(),
    });
  }

  public getCurrentStep(): number {
    return this.currentStep;
  }

  private schedulerTick(): void {
    if (!this.isPlaying || !this.ctx) return;
    const { project, activePatternId, transportMode, loopEnabled, metronomeEnabled } =
      this.getStateFn();
    const spb = stepsPerBar(project.timeSignature);
    const baseStepDur = stepDurationSec(project.bpm);

    while (this.nextNoteTime < this.ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      if (transportMode === 'pattern') {
        const pattern = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];
        if (!pattern) break;
        const stepIdx = this.currentStep % pattern.lengthSteps;
        this.schedulePatternStep(this.ctx, project, pattern, stepIdx, this.nextNoteTime, metronomeEnabled);
        this.notifyStep(stepIdx, stepIdx / spb);
        this.nextNoteTime += baseStepDur;
        this.currentStep += 1;

        if (!loopEnabled && this.currentStep >= pattern.lengthSteps) {
          this.stop();
          return;
        }
        if (this.currentStep >= pattern.lengthSteps) {
          this.currentStep = 0;
        }
      } else {
        // Song Mode
        const maxClipEndBar = Math.max(
          4,
          ...project.playlistClips.map((c) => Math.ceil(c.startBar + c.durationBars))
        );
        const totalSongSteps = maxClipEndBar * spb;
        const songStep = this.currentStep;
        this.scheduleSongStep(this.ctx, project, songStep, spb, this.nextNoteTime, metronomeEnabled);
        this.notifyStep(songStep, songStep / spb);
        this.nextNoteTime += baseStepDur;
        this.currentStep += 1;

        if (this.currentStep >= totalSongSteps) {
          if (loopEnabled) {
            this.currentStep = 0;
          } else {
            this.stop();
            return;
          }
        }
      }
    }
  }

  private notifyStep(step: number, bar: number): void {
    const now = performance.now();
    const active = new Set<string>();
    for (const [id, until] of this.channelActivityUntil.entries()) {
      if (until > now) active.add(id);
    }
    if (step !== this.lastScheduledStep) {
      this.lastScheduledStep = step;
      this.onPlayheadTick?.({ step, bar, activeChannels: active });
    }
  }

  private getAudibleChannels(channels: Channel[]): Channel[] {
    const anySolo = channels.some((c) => c.solo);
    return channels.filter((c) => !c.mute && (!anySolo || c.solo));
  }

  private schedulePatternStep(
    ctx: BaseAudioContext,
    project: ProjectState,
    pattern: Pattern,
    stepIdx: number,
    baseTime: number,
    metronomeEnabled: boolean,
    customInserts?: Map<number, AudioNode>
  ): void {
    const spb = stepsPerBar(project.timeSignature);
    const stepDur = stepDurationSec(project.bpm);
    const swingOff = computeSwingOffsetSec(stepIdx, project.swing, project.bpm);
    const when = baseTime + swingOff;
    const audible = this.getAudibleChannels(project.channels);
    const masterDest = customInserts?.get(0) ?? this.inserts.get(0)?.input ?? ctx.destination;

    if (metronomeEnabled && stepIdx % 4 === 0) {
      triggerMetronomeClick(ctx, masterDest, baseTime, stepIdx % spb === 0);
    }

    for (const channel of audible) {
      const dest = customInserts?.get(channel.mixerInsert) ?? this.inserts.get(channel.mixerInsert)?.input ?? masterDest;
      const sampleKey = channel.sampleAssetId ?? channel.sampleUrl;
      const sampleBuf = sampleKey ? this.audioBufferCache.get(sampleKey) ?? null : null;

      // 1. Step Sequencer trigger
      const steps = pattern.steps[channel.id];
      const stepVel = steps?.[stepIdx] ?? 0;
      if (stepVel > 0) {
        triggerInstrument(ctx, {
          channel,
          midi: 60,
          when,
          durationSec: stepDur * 1.15,
          velocity: stepVel,
          destination: dest,
          sampleBuffer: sampleBuf,
        });
        if (!customInserts) this.markChannelActive(channel.id, 130);
      }

      // 2. Piano Roll notes starting inside [stepIdx, stepIdx + 1)
      const notes = pattern.notes[channel.id];
      if (notes && notes.length > 0) {
        for (const note of notes) {
          if (note.startStep >= stepIdx && note.startStep < stepIdx + 1) {
            const subOffset = (note.startStep - stepIdx) * stepDur;
            triggerInstrument(ctx, {
              channel,
              midi: note.midi,
              when: baseTime + subOffset + (note.startStep === stepIdx ? swingOff : 0),
              durationSec: Math.max(0.06, note.durationSteps * stepDur),
              velocity: note.velocity,
              destination: dest,
              sampleBuffer: sampleBuf,
            });
            if (!customInserts) this.markChannelActive(channel.id, Math.min(400, note.durationSteps * stepDur * 1000));
          }
        }
      }
    }
  }

  private scheduleSongStep(
    ctx: BaseAudioContext,
    project: ProjectState,
    songStep: number,
    spb: number,
    baseTime: number,
    metronomeEnabled: boolean,
    customInserts?: Map<number, AudioNode>
  ): void {
    const currentBar = songStep / spb;
    const stepDur = stepDurationSec(project.bpm);
    const barDur = barDurationSec(project.bpm, project.timeSignature);
    const masterDest = customInserts?.get(0) ?? this.inserts.get(0)?.input ?? ctx.destination;

    if (metronomeEnabled && songStep % 4 === 0) {
      triggerMetronomeClick(ctx, masterDest, baseTime, songStep % spb === 0);
    }

    const anyTrackSolo = project.playlistTracks.some((t) => t.solo);
    const audibleTrackIds = new Set(
      project.playlistTracks
        .filter((t) => !t.mute && (!anyTrackSolo || t.solo))
        .map((t) => t.id)
    );

    for (const clip of project.playlistClips) {
      if (!audibleTrackIds.has(clip.trackId)) continue;
      if (currentBar < clip.startBar || currentBar >= clip.startBar + clip.durationBars) continue;

      if (clip.kind === 'pattern' && clip.patternId) {
        const pattern = project.patterns.find((p) => p.id === clip.patternId);
        if (!pattern) continue;
        const offsetSteps = Math.round((currentBar - clip.startBar) * spb);
        const patStep = ((offsetSteps % pattern.lengthSteps) + pattern.lengthSteps) % pattern.lengthSteps;
        this.schedulePatternStep(ctx, project, pattern, patStep, baseTime, false, customInserts);
      } else if (clip.kind === 'audio' && Math.abs(currentBar - clip.startBar) < 0.001) {
        const key = clip.audioAssetId ?? clip.audioUrl;
        const buf = key ? this.audioBufferCache.get(key) : null;
        if (buf) {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const gain = ctx.createGain();
          gain.gain.value = 0.85;
          src.connect(gain);
          gain.connect(masterDest);
          const trimStart = Math.max(0, clip.trimStartSec ?? 0);
          const clipDur = Math.max(0.1, Math.min(buf.duration - trimStart, clip.durationBars * barDur));
          src.start(baseTime, trimStart, clipDur);
        }
      }
    }

    void stepDur;
  }

  private getAnalyserPeak(analyser: AnalyserNode | null): number {
    if (!analyser) return 0;
    analyser.getByteTimeDomainData(this.peakBuf);
    let maxDev = 0;
    for (let i = 0; i < this.peakBuf.length; i++) {
      const dev = Math.abs((this.peakBuf[i] - 128) / 128);
      if (dev > maxDev) maxDev = dev;
    }
    return Math.min(1, maxDev * 1.45);
  }

  public getMasterPeaks(): { left: number; right: number } {
    if (!this.ctx || this.ctx.state !== 'running') return { left: 0, right: 0 };
    return {
      left: this.getAnalyserPeak(this.masterLeftAnalyser),
      right: this.getAnalyserPeak(this.masterRightAnalyser),
    };
  }

  public getInsertPeak(index: number): number {
    if (!this.ctx || this.ctx.state !== 'running') return 0;
    const node = this.inserts.get(index);
    return this.getAnalyserPeak(node?.analyser ?? null);
  }

  public async renderOfflineWav(
    project: ProjectState,
    mode: TransportMode,
    activePatternId: string
  ): Promise<Blob> {
    const sampleRate = 44100;
    const spb = stepsPerBar(project.timeSignature);
    const stepDur = stepDurationSec(project.bpm);

    let totalSteps = 16;
    if (mode === 'pattern') {
      const pat = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];
      totalSteps = pat ? pat.lengthSteps : 16;
    } else {
      const maxBar = Math.max(
        4,
        ...project.playlistClips.map((c) => Math.ceil(c.startBar + c.durationBars))
      );
      totalSteps = maxBar * spb;
    }

    const tailSec = 1.8;
    const durationSec = Math.max(1, totalSteps * stepDur + tailSec);
    const totalFrames = Math.ceil(durationSec * sampleRate);
    const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

    // Build offline mixer chain mirroring live inserts
    const masterLimiter = offline.createDynamicsCompressor();
    masterLimiter.threshold.value = -2;
    masterLimiter.ratio.value = 8;
    masterLimiter.connect(offline.destination);

    const insertInputs = new Map<number, AudioNode>();
    const masterMeta = project.mixer.find((m) => m.index === 0);
    const masterChain = masterMeta
      ? this.buildInsertChain(offline, masterMeta, project.bpm, masterLimiter)
      : null;
    insertInputs.set(0, masterChain ? masterChain.input : masterLimiter);

    const anyInsertSolo = project.mixer.some((m) => m.index > 0 && m.solo);
    for (const m of project.mixer) {
      if (m.index === 0) continue;
      const muted = m.mute || (anyInsertSolo && !m.solo);
      const clone: MixerInsert = { ...m, mute: muted };
      const chain = this.buildInsertChain(offline, clone, project.bpm, insertInputs.get(0)!);
      insertInputs.set(m.index, chain.input);
    }

    if (mode === 'pattern') {
      const pat = project.patterns.find((p) => p.id === activePatternId) ?? project.patterns[0];
      if (pat) {
        for (let s = 0; s < totalSteps; s++) {
          this.schedulePatternStep(offline, project, pat, s, s * stepDur, false, insertInputs);
        }
      }
    } else {
      for (let s = 0; s < totalSteps; s++) {
        this.scheduleSongStep(offline, project, s, spb, s * stepDur, false, insertInputs);
      }
    }

    const rendered = await offline.startRendering();
    const channels: Float32Array[] = [
      rendered.getChannelData(0),
      rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : rendered.getChannelData(0),
    ];
    const wavBuffer = encodeWavFromChannels(channels, rendered.sampleRate);
    return new Blob([wavBuffer], { type: 'audio/wav' });
  }

  public dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.inserts.clear();
  }
}
