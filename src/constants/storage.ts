/**
 * Single source of truth for Melo persisted browser storage keys.
 * Automatically migrates legacy pre-rename keys on first read so upgrades never lose user data.
 */
export const STORAGE_KEY = 'melo_persisted_v1';
export const LEGACY_STORAGE_KEYS = ['aura_music_persisted_v1'] as const;
export const CURRENT_TERMS_VERSION = '2026-12-v2';

export function readPersistedRaw(): string | null {
  try {
    const existing = localStorage.getItem(STORAGE_KEY);
    if (existing !== null) return existing;

    for (const legacyKey of LEGACY_STORAGE_KEYS) {
      const legacyVal = localStorage.getItem(legacyKey);
      if (legacyVal !== null) {
        localStorage.setItem(STORAGE_KEY, legacyVal);
        localStorage.removeItem(legacyKey);
        return legacyVal;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function writePersistedRaw(raw: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore quota/storage errors
  }
}
