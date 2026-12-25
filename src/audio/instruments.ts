import type { Channel } from '../types/daw';
import { midiToFrequency } from '../utils/music';

let cachedNoiseBuffer: WeakMap<BaseAudioContext, AudioBuffer> = new WeakMap();

export function getNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const existing = cachedNoiseBuffer.get(ctx);
  if (existing) return existing;

  const length = Math.max(1, Math.floor(ctx.sampleRate * 1.5));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  cachedNoiseBuffer.set(ctx, buffer);
  return buffer;
}

export function createReverbImpulse(ctx: BaseAudioContext, decaySec = 2.0): AudioBuffer {
  const duration = Math.max(0.4, Math.min(4.8, decaySec));
  const length = Math.floor(ctx.sampleRate * duration);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const channelData = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, 2.4);
      channelData[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return impulse;
}

export function triggerMetronomeClick(
  ctx: BaseAudioContext,
  destination: AudioNode,
  when: number,
  accent: boolean
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(accent ? 1320 : 880, when);
  osc.frequency.exponentialRampToValueAtTime(accent ? 660 : 440, when + 0.04);

  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.linearRampToValueAtTime(accent ? 0.28 : 0.16, when + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.055);

  osc.connect(gain);
  gain.connect(destination);
  osc.start(when);
  osc.stop(when + 0.06);
}

export interface TriggerNoteOptions {
  channel: Channel;
  midi: number;
  when: number;
  durationSec: number;
  velocity: number;
  destination: AudioNode;
  sampleBuffer?: AudioBuffer | null;
}

export function triggerInstrument(ctx: BaseAudioContext, opts: TriggerNoteOptions): void {
  const { channel, midi, when, durationSec, velocity, destination, sampleBuffer } = opts;
  const vel = Math.max(0.02, Math.min(1, velocity));
  const safeDur = Math.max(0.04, Math.min(10, durationSec));
  const chGain = ctx.createGain();
  chGain.gain.setValueAtTime(Math.max(0.0001, channel.volume * vel), when);

  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(Math.max(-1, Math.min(1, channel.pan)), when);

  chGain.connect(panner);
  panner.connect(destination);

  switch (channel.kind) {
    case 'drum_kick': {
      const pitchShift = Math.pow(2, (midi - 60 + channel.synth.pitchOffset) / 12);
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155 * pitchShift, when);
      osc.frequency.exponentialRampToValueAtTime(48 * pitchShift, when + 0.09);
      osc.frequency.exponentialRampToValueAtTime(36 * pitchShift, when + 0.34);

      env.gain.setValueAtTime(0.001, when);
      env.gain.linearRampToValueAtTime(1.0, when + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0008, when + 0.38);

      // Subtle transient beater click
      const clickOsc = ctx.createOscillator();
      const clickEnv = ctx.createGain();
      clickOsc.type = 'triangle';
      clickOsc.frequency.setValueAtTime(340, when);
      clickOsc.frequency.exponentialRampToValueAtTime(60, when + 0.025);
      clickEnv.gain.setValueAtTime(0.42, when);
      clickEnv.gain.exponentialRampToValueAtTime(0.001, when + 0.03);

      osc.connect(env);
      env.connect(chGain);
      clickOsc.connect(clickEnv);
      clickEnv.connect(chGain);

      osc.start(when);
      osc.stop(when + 0.42);
      clickOsc.start(when);
      clickOsc.stop(when + 0.035);
      return;
    }

    case 'drum_snare': {
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1950, when);
      filter.Q.setValueAtTime(0.9, when);

      const nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(0.001, when);
      nEnv.gain.linearRampToValueAtTime(0.85, when + 0.003);
      nEnv.gain.exponentialRampToValueAtTime(0.0008, when + 0.21);

      const body = ctx.createOscillator();
      const bEnv = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(210, when);
      body.frequency.exponentialRampToValueAtTime(135, when + 0.08);
      bEnv.gain.setValueAtTime(0.55, when);
      bEnv.gain.exponentialRampToValueAtTime(0.001, when + 0.11);

      noise.connect(filter);
      filter.connect(nEnv);
      nEnv.connect(chGain);

      body.connect(bEnv);
      bEnv.connect(chGain);

      noise.start(when);
      noise.stop(when + 0.24);
      body.start(when);
      body.stop(when + 0.13);
      return;
    }

    case 'drum_hihat': {
      const noise = ctx.createBufferSource();
      noise.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(7400, when);
      hp.Q.setValueAtTime(1.1, when);

      const decay = Math.min(0.32, Math.max(0.045, safeDur * 0.45));
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, when);
      env.gain.linearRampToValueAtTime(0.55, when + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0008, when + decay);

      // Metallic shimmer partial
      const metal = ctx.createOscillator();
      const metalFilter = ctx.createBiquadFilter();
      const mEnv = ctx.createGain();
      metal.type = 'square';
      metal.frequency.setValueAtTime(3420, when);
      metalFilter.type = 'highpass';
      metalFilter.frequency.setValueAtTime(6000, when);
      mEnv.gain.setValueAtTime(0.08, when);
      mEnv.gain.exponentialRampToValueAtTime(0.0005, when + decay * 0.7);

      noise.connect(hp);
      hp.connect(env);
      env.connect(chGain);

      metal.connect(metalFilter);
      metalFilter.connect(mEnv);
      mEnv.connect(chGain);

      noise.start(when);
      noise.stop(when + decay + 0.02);
      metal.start(when);
      metal.stop(when + decay + 0.01);
      return;
    }

    case 'drum_clap': {
      const offsets = [0, 0.012, 0.024];
      offsets.forEach((off, idx) => {
        const noise = ctx.createBufferSource();
        noise.buffer = getNoiseBuffer(ctx);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1350 + idx * 180, when + off);
        bp.Q.setValueAtTime(1.8, when + off);
        const env = ctx.createGain();
        const peak = idx === offsets.length - 1 ? 0.65 : 0.42;
        const tail = idx === offsets.length - 1 ? 0.22 : 0.035;
        env.gain.setValueAtTime(0.001, when + off);
        env.gain.linearRampToValueAtTime(peak, when + off + 0.003);
        env.gain.exponentialRampToValueAtTime(0.0008, when + off + tail);

        noise.connect(bp);
        bp.connect(env);
        env.connect(chGain);
        noise.start(when + off);
        noise.stop(when + off + tail + 0.02);
      });
      return;
    }

    case 'synth_bass':
    case 'synth_lead': {
      const s = channel.synth;
      const freq = midiToFrequency(midi + s.pitchOffset);
      const osc = ctx.createOscillator();
      osc.type = s.waveform;
      osc.frequency.setValueAtTime(freq, when);
      osc.detune.setValueAtTime(s.detune, when);

      // Subtle second detuned voice for rich analog lead/bass
      const subOsc = ctx.createOscillator();
      subOsc.type = channel.kind === 'synth_bass' ? 'sine' : 'triangle';
      subOsc.frequency.setValueAtTime(channel.kind === 'synth_bass' ? freq * 0.5 : freq, when);
      subOsc.detune.setValueAtTime(-s.detune * 0.5, when);

      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(channel.kind === 'synth_bass' ? 0.45 : 0.28, when);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      const baseCut = Math.max(80, Math.min(12000, s.cutoff));
      filter.frequency.setValueAtTime(Math.min(14000, baseCut * 1.9), when);
      filter.frequency.exponentialRampToValueAtTime(baseCut, when + Math.max(0.05, s.decay));
      filter.Q.setValueAtTime(Math.max(0.5, Math.min(14, s.resonance)), when);

      const env = ctx.createGain();
      const att = Math.max(0.003, Math.min(0.8, s.attack));
      const dec = Math.max(0.02, Math.min(1.5, s.decay));
      const sus = Math.max(0.05, Math.min(1, s.sustain));
      const rel = Math.max(0.03, Math.min(2.0, s.release));
      const peak = channel.kind === 'synth_bass' ? 0.6 : 0.42;

      const noteEnd = when + Math.max(att + 0.02, safeDur);
      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(peak, when + att);
      env.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * sus), when + att + dec);
      env.gain.setValueAtTime(Math.max(0.001, peak * sus), noteEnd);
      env.gain.exponentialRampToValueAtTime(0.0001, noteEnd + rel);

      osc.connect(filter);
      subOsc.connect(subGain);
      subGain.connect(filter);
      filter.connect(env);
      env.connect(chGain);

      osc.start(when);
      subOsc.start(when);
      osc.stop(noteEnd + rel + 0.03);
      subOsc.stop(noteEnd + rel + 0.03);
      return;
    }

    case 'synth_pad': {
      const s = channel.synth;
      const freq = midiToFrequency(midi + s.pitchOffset);
      const detunes = [-9, 0, 9];
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.max(220, Math.min(8500, s.cutoff)), when);
      filter.Q.setValueAtTime(Math.max(0.5, Math.min(8, s.resonance)), when);

      const env = ctx.createGain();
      const att = Math.max(0.02, Math.min(1.2, s.attack));
      const dec = Math.max(0.06, Math.min(1.5, s.decay));
      const sus = Math.max(0.08, Math.min(1, s.sustain));
      const rel = Math.max(0.08, Math.min(2.5, s.release));
      const noteEnd = when + Math.max(att + 0.05, safeDur);

      env.gain.setValueAtTime(0.0001, when);
      env.gain.linearRampToValueAtTime(0.24, when + att);
      env.gain.linearRampToValueAtTime(0.24 * sus, when + att + dec);
      env.gain.setValueAtTime(0.24 * sus, noteEnd);
      env.gain.exponentialRampToValueAtTime(0.0001, noteEnd + rel);

      filter.connect(env);
      env.connect(chGain);

      detunes.forEach((d) => {
        const osc = ctx.createOscillator();
        osc.type = s.waveform;
        osc.frequency.setValueAtTime(freq, when);
        osc.detune.setValueAtTime(d + s.detune * 0.25, when);
        osc.connect(filter);
        osc.start(when);
        osc.stop(noteEnd + rel + 0.04);
      });
      return;
    }

    case 'sampler': {
      if (sampleBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = sampleBuffer;
        const rate = Math.pow(2, (midi - 60 + channel.synth.pitchOffset) / 12);
        src.playbackRate.setValueAtTime(rate, when);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.9, when);
        const maxDur = Math.min(sampleBuffer.duration / rate, Math.max(0.25, safeDur + 1.2));
        env.gain.setValueAtTime(0.9, when + Math.max(0.05, maxDur - 0.04));
        env.gain.linearRampToValueAtTime(0.0001, when + maxDur);
        src.connect(env);
        env.connect(chGain);
        src.start(when);
        src.stop(when + maxDur + 0.02);
      } else {
        // Gentle fallback chime if user created empty sampler before uploading audio
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(midiToFrequency(midi), when);
        env.gain.setValueAtTime(0.001, when);
        env.gain.linearRampToValueAtTime(0.22, when + 0.01);
        env.gain.exponentialRampToValueAtTime(0.0008, when + 0.2);
        osc.connect(env);
        env.connect(chGain);
        osc.start(when);
        osc.stop(when + 0.22);
      }
      return;
    }
  }
}
