/**
 * Shared EQ & BS2B Crossfeed configuration constants/types.
 * Actual DSP processing runs inside the native Rust audio engine (src-tauri/src/audio_engine/dsp.rs).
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
