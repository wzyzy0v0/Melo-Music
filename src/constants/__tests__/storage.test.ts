import { describe, it, expect, beforeEach } from 'vitest';
import { STORAGE_KEY, readPersistedRaw, writePersistedRaw } from '../storage';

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

describe('storage key single source', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: ReturnType<typeof createMemoryStorage> }).localStorage =
      createMemoryStorage();
  });

  it('returns null when no persisted value exists', () => {
    expect(readPersistedRaw()).toBeNull();
  });

  it('writes and reads directly from canonical melo_persisted_v1', () => {
    writePersistedRaw('{"darkMode":true}');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('{"darkMode":true}');
    expect(readPersistedRaw()).toBe('{"darkMode":true}');
  });
});
