import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_COMPONENTS,
  MELO_COMPONENT_SDK_CODENAME,
  validateExternalManifest,
  type InstalledExternalComponent,
} from '../componentRegistry';
import { MeloComponentRuntime, type MeloHostAdapter } from '../componentRuntime';

function makeTestHost(overrides: Partial<MeloHostAdapter> = {}): MeloHostAdapter {
  return {
    getPlaybackState: () => ({
      track: { id: 't1', title: 'Song', artist: 'Artist', album: 'Alb', durationMs: 180000, source: 'local' },
      isPlaying: true,
      currentTimeMs: 1000,
      durationMs: 180000,
      volume: 0.8,
      playMode: 'sequence',
      playbackRate: 1,
    }),
    play: () => {},
    pause: () => {},
    togglePlay: () => {},
    next: () => {},
    previous: () => {},
    seek: () => {},
    setVolume: () => {},
    setPlayMode: () => {},
    setPlaybackRate: () => {},
    setSleepTimer: () => {},
    getQueue: () => [],
    playQueueIndex: () => {},
    removeQueueAt: () => {},
    reorderQueue: () => {},
    optimizeQueueFlowRank: async () => {},
    getLocalTracks: () => [],
    getPlaylists: () => [],
    getRecentTracks: () => [],
    isLiked: () => false,
    toggleLike: () => {},
    getListeningStats: () => ({ totalPlays: 12, totalSec: 3600 }),
    getCurrentLyricLine: () => null,
    getLyrics: () => [],
    getLyricOffset: () => 0,
    setLyricOffset: () => {},
    getSpectrum: () => [],
    getAccentColor: () => '#0067C0',
    getEngineStatus: () => null,
    setEq: () => {},
    setCrossfeed: () => {},
    getTransition: () => ({ mode: 'smart', flowMixProfile: 'pro', crossfadeSeconds: 5, expressive: false }),
    setTransition: () => {},
    getSmartShuffleDims: () => ({ familiarity: 0, styleJump: 0 }),
    setSmartShuffleDims: () => {},
    getTheme: () => ({ darkMode: true, accentHex: '#0067C0', backdrop: 'mica' }),
    setTheme: () => {},
    navigate: () => {},
    showToast: () => {},
    ...overrides,
  };
}

describe('componentRegistry Melo Pulse SDK', () => {
  it('defaults all built-in optional components to disabled', () => {
    expect(BUILTIN_COMPONENTS.length).toBeGreaterThanOrEqual(14);
    for (const c of BUILTIN_COMPONENTS) {
      expect(c.defaultEnabled).toBe(false);
    }
    expect(BUILTIN_COMPONENTS.some((c) => c.id === 'melo.netease-source')).toBe(true);
    expect(BUILTIN_COMPONENTS.some((c) => c.id === 'melo.lx-source')).toBe(true);
    expect(BUILTIN_COMPONENTS.some((c) => c.id === 'melo.desktop-lyrics')).toBe(true);
    expect(BUILTIN_COMPONENTS.some((c) => c.id === 'melo.clap-fingerprint')).toBe(true);
    expect(BUILTIN_COMPONENTS.some((c) => c.id === 'melo.automix-ultra')).toBe(true);
  });

  it('validates Pulse manifests with contributes, allowedDomains, and webhooks', () => {
    const full = validateExternalManifest({
      sdk: MELO_COMPONENT_SDK_CODENAME,
      id: 'com.dev.obs-overlay',
      name: 'OBS 叠加层',
      permissions: ['playback:read', 'network:webhook', 'network:fetch', 'ui:commands', 'audio:dsp', 'ui:customize'],
      allowedDomains: ['api.example.com', '*.musicbrainz.org'],
      contributes: {
        settings: [{ key: 'endpoint', title: '推送地址', type: 'string', default: 'http://127.0.0.1:9000' }],
        commands: [{ id: 'push-now', title: '立即推送当前曲目' }],
      },
      webhooks: [{ event: 'track:change', url: '{{settings.endpoint}}/hook', throttleMs: 300 }],
    });
    expect(full.sdk).toBe('pulse');
    expect(full.allowedDomains).toEqual(['api.example.com', '*.musicbrainz.org']);
    expect(full.contributes?.settings?.length).toBe(1);
    expect(full.contributes?.commands?.length).toBe(1);
  });

  it('rejects conflicting ids, unsupported sdk codenames, and unsafe webhook protocols', () => {
    expect(() =>
      validateExternalManifest({ sdk: 'pulse', id: 'melo.desktop-lyrics', name: 'Spoof' })
    ).toThrow();
    expect(() =>
      validateExternalManifest({ sdk: 'unknown-codename', id: 'com.dev.future', name: 'Future' })
    ).toThrow();
    expect(() =>
      validateExternalManifest({
        sdk: 'pulse',
        id: 'com.dev.bad-hook',
        name: 'Bad Hook',
        webhooks: [{ event: 'track:change', url: 'javascript:alert(1)' }],
      })
    ).toThrow();
  });

  it('enforces scoped permissions for commands, menus, transition/DSP isolation, and Disposable cleanup', async () => {
    const rt = new MeloComponentRuntime();
    const toastSpy = vi.fn();
    const transitionSpy = vi.fn();
    const eqSpy = vi.fn();
    const themeSpy = vi.fn();
    rt.setHostAdapter(
      makeTestHost({
        showToast: toastSpy,
        setTransition: transitionSpy,
        setEq: eqSpy,
        setTheme: themeSpy,
      })
    );

    const comp: InstalledExternalComponent = {
      ...validateExternalManifest({
        sdk: 'pulse',
        id: 'com.dev.power-ext',
        name: 'Power Ext',
        permissions: ['playback:read', 'audio:transition', 'ui:commands', 'ui:menus', 'ui:customize', 'network:fetch'],
        allowedDomains: ['api.example.com'],
        contributes: { commands: [{ id: 'switch-ultra', title: '切至智能过渡 Ultra' }] },
        entryScript: `
          exports.activate = function(ctx) {
            if (typeof ctx.audio.setEq !== 'undefined') {
              throw new Error('audio:transition must not expose setEq');
            }
            if (typeof ctx.ui.injectStyle !== 'undefined') {
              throw new Error('ui:customize must not expose injectStyle');
            }
            ctx.ui.registerCommand('switch-ultra', function() {
              ctx.audio.setTransition({ mode: 'smart', flowMixProfile: 'ultra', crossfadeSeconds: 8 });
              ctx.ui.setTheme({ darkMode: true });
              ctx.ui.showToast('Switched');
            });
            ctx.ui.registerTrackMenuItem({
              id: 'send-ext',
              label: '发送到外部脚本',
              onClick: function(track) {
                ctx.ui.showToast('Menu: ' + track.title);
              }
            });
          };
        `,
      }),
      kind: 'external',
      enabled: true,
      installedAt: Date.now(),
    };

    const st = await rt.activateComponentAsync(comp);
    expect(st.active).toBe(true);
    expect(st.error).toBeUndefined();
    expect(rt.getRegisteredCommands().length).toBe(1);
    expect(rt.getRegisteredTrackMenuItems().length).toBe(1);

    await rt.executeCommand('com.dev.power-ext', 'switch-ultra');
    expect(transitionSpy).toHaveBeenCalledWith({ mode: 'smart', flowMixProfile: 'ultra', crossfadeSeconds: 8 });
    expect(eqSpy).not.toHaveBeenCalled();
    expect(themeSpy).toHaveBeenCalledWith({ darkMode: true });
    expect(toastSpy).toHaveBeenCalledWith('Switched');

    await rt.executeTrackMenuItem('com.dev.power-ext', 'send-ext', {
      id: 't9',
      title: 'TestTrack',
      artist: 'A',
      album: 'B',
      durationMs: 1000,
      source: 'local',
    });
    expect(toastSpy).toHaveBeenCalledWith('Menu: TestTrack');

    rt.deactivateComponent('com.dev.power-ext');
    expect(rt.getRegisteredCommands().length).toBe(0);
    expect(rt.getRegisteredTrackMenuItems().length).toBe(0);
  });

  it('enforces network.fetch HTTPS, rate limit, and payload size caps', async () => {
    const rt = new MeloComponentRuntime();
    rt.setHostAdapter(makeTestHost());

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('ok', { status: 200 })) as unknown as typeof fetch;

    let capturedFetch: ((u: string, init?: RequestInit) => Promise<Response>) | null = null;
    const comp: InstalledExternalComponent = {
      ...validateExternalManifest({
        sdk: 'pulse',
        id: 'com.dev.net-guard',
        name: 'Net Guard',
        permissions: ['network:fetch'],
        allowedDomains: ['api.example.com'],
        entryScript: `
          exports.activate = function(ctx) {
            ctx.ui; // unused
            globalThis.__testPulseFetch = ctx.network.fetch;
          };
        `,
      }),
      kind: 'external',
      enabled: true,
      installedAt: Date.now(),
    };

    try {
      const st = await rt.activateComponentAsync(comp);
      expect(st.active).toBe(true);
      capturedFetch = (globalThis as any).__testPulseFetch;
      expect(typeof capturedFetch).toBe('function');

      // Plain HTTP on non-loopback rejected
      await expect(capturedFetch!('http://api.example.com/v1')).rejects.toThrow();

      // Oversized request body rejected (> 256 KB)
      await expect(
        capturedFetch!('https://api.example.com/v1', { method: 'POST', body: 'a'.repeat(300 * 1024) })
      ).rejects.toThrow();

      // 20 requests allowed, 21st within 1 minute rejected
      for (let i = 0; i < 20; i++) {
        const res = await capturedFetch!('https://api.example.com/v1');
        expect(res.status).toBe(200);
      }
      await expect(capturedFetch!('https://api.example.com/v1')).rejects.toThrow();
    } finally {
      delete (globalThis as any).__testPulseFetch;
      globalThis.fetch = origFetch;
      rt.deactivateComponent('com.dev.net-guard');
    }
  });
});
