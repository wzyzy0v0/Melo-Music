/**
 * Single source of truth for Melo persisted browser storage keys.
 */
export const STORAGE_KEY = 'melo_persisted_v1';
export const CURRENT_TERMS_VERSION = '2026-12-v2';

export function readPersistedRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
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
