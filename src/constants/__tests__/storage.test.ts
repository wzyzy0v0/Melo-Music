import { describe, it, expect, beforeEach } from 'vitest';
import { STORAGE_KEY, LEGACY_STORAGE_KEYS, readPersistedRaw, writePersistedRaw } from '../storage';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

describe('storage key single source & legacy migration', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: ReturnType<typeof createMemoryStorage> }).localStorage =
      createMemoryStorage();
  });

  it('migrates aura_music_persisted_v1 to melo_persisted_v1 and removes old key', () => {
    const legacyKey = LEGACY_STORAGE_KEYS[0];
    localStorage.setItem(legacyKey, JSON.stringify({ volume: 0.72 }));

    const migrated = readPersistedRaw();
    expect(migrated).toBe(JSON.stringify({ volume: 0.72 }));
    expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({ volume: 0.72 }));
    expect(localStorage.getItem(legacyKey)).toBeNull();
  });

  it('writes and reads directly from canonical melo_persisted_v1', () => {
    writePersistedRaw('{"darkMode":true}');
    expect(readPersistedRaw()).toBe('{"darkMode":true}');
  });
});
