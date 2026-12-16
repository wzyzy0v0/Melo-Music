/**
 * Web Audio DSP chain helpers for Melo:
 * - 10-band Parametric Equalizer (ISO center frequencies) + curated presets
 * - BS2B (Bauer Stereophonic-to-Binaural) Headphone Crossfeed
 * - Procedural Ambient Noise Synthesizer (Rain / Vinyl / Fireplace / Cafe) - zero audio assets
 */

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export type EqPresetId =
  | 'flat'
  | 'pop'
  | 'vocal'
  | 'bass'
  | 'classical'
  | 'rock'
  | 'studio'
  | 'custom';

export const EQ_PRESETS: Record<Exclude<EqPresetId, 'custom'>, { label: string; gains: number[] }> = {
  flat: { label: '平直', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  pop: { label: '流行', gains: [-1, 1.5, 3, 2, 0.5, 0, 1.5, 2.5, 2, 1] },
  vocal: { label: '人声', gains: [-2, -1.5, 0, 2.5, 3.5, 3.5, 2, 0.5, -0.5, -1] },
  bass: { label: '重低音', gains: [5.5, 4.5, 3.5, 1.5, 0, 0, 0, 0.5, 1, 1] },
  classical: { label: '古典', gains: [2.5, 1.5, 0.5, 0, -0.5, 0, 1, 2, 3, 2.5] },
  rock: { label: '摇滚', gains: [3.5, 2.5, 1, -1, -1.5, 0.5, 2.5, 3.5, 3, 2] },
  studio: { label: '监听', gains: [0.5, 0, -0.5, 0, 0.5, 0.5, 0, 0.5, 1, 0.5] },
};

export type CrossfeedMode = 'off' | 'gentle' | 'standard' | 'spatial';

export interface EqAndCrossfeedRack {
  input: GainNode;
  output: GainNode;
  eqFilters: BiquadFilterNode[];
  setEq(enabled: boolean, gains: number[]): void;
  setCrossfeed(mode: CrossfeedMode): void;
}

/**
 * Create a reusable 10-band EQ + BS2B Crossfeed processing rack inside an AudioContext.
 */
export function createEqAndCrossfeedRack(ctx: AudioContext): EqAndCrossfeedRack {
  const input = ctx.createGain();
  const output = ctx.createGain();

  // 10-band Peaking EQ chain
  const eqFilters: BiquadFilterNode[] = EQ_FREQUENCIES.map((freq, idx) => {
    const filter = ctx.createBiquadFilter();
    filter.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
    filter.frequency.value = freq;
    filter.Q.value = 1.4;
    filter.gain.value = 0;
    return filter;
  });

  let prev: AudioNode = input;
  for (const f of eqFilters) {
    prev.connect(f);
    prev = f;
  }

  // BS2B Headphone Crossfeed network (Splitter -> Direct + Lowpassed Cross-channel -> Merger)
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);

  const directL = ctx.createGain();
  const directR = ctx.createGain();
  const crossLtoR = ctx.createGain();
  const crossRtoL = ctx.createGain();
  const lpL = ctx.createBiquadFilter();
  const lpR = ctx.createBiquadFilter();
  const delayL = ctx.createDelay(0.01);
  const delayR = ctx.createDelay(0.01);

  lpL.type = 'lowpass';
  lpL.frequency.value = 700;
  lpR.type = 'lowpass';
  lpR.frequency.value = 700;
  delayL.delayTime.value = 0.00026; // ~260us interaural time difference
  delayR.delayTime.value = 0.00026;

  directL.gain.value = 1;
  directR.gain.value = 1;
  crossLtoR.gain.value = 0;
  crossRtoL.gain.value = 0;

  prev.connect(splitter);
  // Direct paths
  splitter.connect(directL, 0);
  splitter.connect(directR, 1);
  directL.connect(merger, 0, 0);
  directR.connect(merger, 0, 1);

  // Crossfeed paths (L -> LP -> Delay -> Gain -> R, and R -> LP -> Delay -> Gain -> L)
  splitter.connect(lpL, 0);
  lpL.connect(delayL);
  delayL.connect(crossLtoR);
  crossLtoR.connect(merger, 0, 1);

  splitter.connect(lpR, 1);
  lpR.connect(delayR);
  delayR.connect(crossRtoL);
  crossRtoL.connect(merger, 0, 0);

  merger.connect(output);

  return {
    input,
    output,
    eqFilters,
    setEq(enabled: boolean, gains: number[]) {
      const now = ctx.currentTime;
      for (let i = 0; i < eqFilters.length; i++) {
        const g = enabled ? Math.max(-12, Math.min(12, Number(gains[i] ?? 0))) : 0;
        eqFilters[i].gain.setTargetAtTime(g, now, 0.03);
      }
    },
    setCrossfeed(mode: CrossfeedMode) {
      const now = ctx.currentTime;
      if (mode === 'off') {
        directL.gain.setTargetAtTime(1.0, now, 0.04);
        directR.gain.setTargetAtTime(1.0, now, 0.04);
        crossLtoR.gain.setTargetAtTime(0.0, now, 0.04);
        crossRtoL.gain.setTargetAtTime(0.0, now, 0.04);
      } else if (mode === 'gentle') {
        lpL.frequency.setTargetAtTime(650, now, 0.04);
        lpR.frequency.setTargetAtTime(650, now, 0.04);
        directL.gain.setTargetAtTime(0.88, now, 0.04);
        directR.gain.setTargetAtTime(0.88, now, 0.04);
        crossLtoR.gain.setTargetAtTime(0.22, now, 0.04);
        crossRtoL.gain.setTargetAtTime(0.22, now, 0.04);
      } else if (mode === 'spatial') {
        // Spatial surround widening: subtle phase/delay depth + warm low-mid cross-bleed
        lpL.frequency.setTargetAtTime(1400, now, 0.04);
        lpR.frequency.setTargetAtTime(1400, now, 0.04);
        delayL.delayTime.setTargetAtTime(0.00055, now, 0.04);
        delayR.delayTime.setTargetAtTime(0.00072, now, 0.04);
        directL.gain.setTargetAtTime(0.92, now, 0.04);
        directR.gain.setTargetAtTime(0.92, now, 0.04);
        crossLtoR.gain.setTargetAtTime(0.28, now, 0.04);
        crossRtoL.gain.setTargetAtTime(0.28, now, 0.04);
      } else {
        // Classic BS2B 700Hz / 4.5dB crossfeed
        lpL.frequency.setTargetAtTime(700, now, 0.04);
        lpR.frequency.setTargetAtTime(700, now, 0.04);
        delayL.delayTime.setTargetAtTime(0.00026, now, 0.04);
        delayR.delayTime.setTargetAtTime(0.00026, now, 0.04);
        directL.gain.setTargetAtTime(0.82, now, 0.04);
        directR.gain.setTargetAtTime(0.82, now, 0.04);
        crossLtoR.gain.setTargetAtTime(0.36, now, 0.04);
        crossRtoL.gain.setTargetAtTime(0.36, now, 0.04);
      }
    },
  };
}

export type AmbientSoundId = 'rain' | 'vinyl' | 'fireplace' | 'cafe';

/**
 * Lightweight procedural ambient noise layer (Rain / Vinyl / Fireplace / Cafe)
 * synthesized completely in Web Audio API with zero external audio files.
 */
export class AmbientNoiseEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeNodes = new Map<AmbientSoundId, { source: AudioBufferSourceNode; gain: GainNode }>();
  private volumes: Record<AmbientSoundId, number> = {
    rain: 0,
    vinyl: 0,
    fireplace: 0,
    cafe: 0,
  };

  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    this.ctx = new Ctx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1;
    this.masterGain.connect(this.ctx.destination);
    return this.ctx;
  }

  private buildBuffer(ctx: AudioContext, id: AmbientSoundId): AudioBuffer {
    const sr = ctx.sampleRate;
    const seconds = 6;
    const len = sr * seconds;
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      let lastOut = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        if (id === 'rain') {
          // Pink noise rain texture
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.05;
          b6 = white * 0.115926;
          data[i] = pink;
        } else if (id === 'vinyl') {
          // Warm low hiss + subtle random crackles
          lastOut = (lastOut + 0.08 * white) / 1.08;
          const crackle = Math.random() < 0.00045 ? (Math.random() * 2 - 1) * 0.55 : 0;
          data[i] = lastOut * 0.22 + crackle;
        } else if (id === 'fireplace') {
          // Brown noise rumble + warm pops
          lastOut = (lastOut + 0.02 * white) / 1.02;
          const pop = Math.random() < 0.00025 ? (Math.random() * 2 - 1) * 0.65 : 0;
          data[i] = lastOut * 1.6 + pop;
        } else {
          // Soft cafe murmur (band-limited pink noise with slow envelope)
          b0 = 0.997 * b0 + white * 0.04;
          b1 = 0.985 * b1 + white * 0.09;
          const mod = 0.7 + 0.3 * Math.sin((2 * Math.PI * i) / (sr * 2.4) + ch * 1.2);
          data[i] = (b0 + b1) * 0.22 * mod;
        }
      }
    }
    return buf;
  }

  setChannelVolume(id: AmbientSoundId, volume: number) {
    const clamped = Math.max(0, Math.min(1, Number(volume) || 0));
    this.volumes[id] = clamped;

    if (clamped <= 0.005) {
      const existing = this.activeNodes.get(id);
      if (existing && this.ctx) {
        existing.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
        setTimeout(() => {
          if (this.volumes[id] <= 0.005) {
            const cur = this.activeNodes.get(id);
            if (cur) {
              try { cur.source.stop(); } catch {}
              try { cur.source.disconnect(); } catch {}
              try { cur.gain.disconnect(); } catch {}
              this.activeNodes.delete(id);
            }
          }
        }, 250);
      }
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const existing = this.activeNodes.get(id);
    if (existing) {
      existing.gain.gain.setTargetAtTime(clamped * 0.45, ctx.currentTime, 0.08);
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = this.buildBuffer(ctx, id);
    source.loop = true;

    const filter = ctx.createBiquadFilter();
    if (id === 'rain') {
      filter.type = 'lowpass';
      filter.frequency.value = 3800;
    } else if (id === 'fireplace') {
      filter.type = 'lowpass';
      filter.frequency.value = 950;
    } else if (id === 'cafe') {
      filter.type = 'bandpass';
      filter.frequency.value = 620;
      filter.Q.value = 0.7;
    } else {
      filter.type = 'highpass';
      filter.frequency.value = 180;
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.setTargetAtTime(clamped * 0.45, ctx.currentTime, 0.12);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    source.start();
    this.activeNodes.set(id, { source, gain });
  }

  stopAll() {
    for (const id of ['rain', 'vinyl', 'fireplace', 'cafe'] as AmbientSoundId[]) {
      this.setChannelVolume(id, 0);
    }
  }
}

export const ambientNoiseEngine = new AmbientNoiseEngine();
