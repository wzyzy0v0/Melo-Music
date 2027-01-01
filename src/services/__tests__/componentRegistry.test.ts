import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_COMPONENTS,
  MELO_COMPONENT_SDK_CODENAME,
  validateExternalManifest,
  type InstalledExternalComponent,
} from '../componentRegistry';
import { MeloComponentRuntime } from '../componentRuntime';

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

  it('validates Pulse manifests with contributes and webhooks', () => {
    const basic = validateExternalManifest({
      sdk: MELO_COMPONENT_SDK_CODENAME,
      id: 'com.dev.osc-bridge',
      name: 'OSC Bridge',
      permissions: ['playback:read', 'lyrics:read', 'unknown:perm'],
    });
    expect(basic.sdk).toBe('pulse');
    expect(basic.permissions).toEqual(['playback:read', 'lyrics:read']);

    const full = validateExternalManifest({
      sdk: MELO_COMPONENT_SDK_CODENAME,
      id: 'com.dev.obs-overlay',
      name: 'OBS 叠加层',
      permissions: ['playback:read', 'network:webhook', 'ui:commands'],
      contributes: {
        settings: [{ key: 'endpoint', title: '推送地址', type: 'string', default: 'http://127.0.0.1:9000' }],
        commands: [{ id: 'push-now', title: '立即推送当前曲目' }],
      },
      webhooks: [{ event: 'track:change', url: '{{settings.endpoint}}/hook', throttleMs: 300 }],
    });
    expect(full.sdk).toBe('pulse');
    expect(full.contributes?.settings?.length).toBe(1);
    expect(full.contributes?.commands?.length).toBe(1);
    expect(full.webhooks?.[0].throttleMs).toBe(300);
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

  it('enforces permission-scoped context, commands, and Disposable cleanup on deactivate', async () => {
    const rt = new MeloComponentRuntime();
    const toastSpy = vi.fn();
    rt.setHostAdapter({
      getPlaybackState: () => ({
        track: { id: 't1', title: 'Song', artist: 'Artist', album: 'Alb', durationMs: 180000, source: 'local' },
        isPlaying: true,
        currentTimeMs: 1000,
        durationMs: 180000,
        volume: 0.8,
        playMode: 'sequence',
      }),
      play: () => {},
      pause: () => {},
      togglePlay: () => {},
      next: () => {},
      previous: () => {},
      seek: () => {},
      setVolume: () => {},
      getQueue: () => [],
      getCurrentLyricLine: () => null,
      getLyrics: () => [],
      getSpectrum: () => [],
      getAccentColor: () => '#0067C0',
      showToast: toastSpy,
    });

    const comp: InstalledExternalComponent = {
      ...validateExternalManifest({
        sdk: 'pulse',
        id: 'com.dev.hello-cmd',
        name: 'Hello Cmd',
        permissions: ['playback:read', 'ui:commands'],
        contributes: { commands: [{ id: 'say-song', title: '播报当前曲目' }] },
        entryScript: `
          exports.activate = function(ctx) {
            ctx.ui.registerCommand('say-song', function() {
              var st = ctx.playback.getState();
              ctx.ui.showToast('Playing: ' + st.track.title);
            });
            ctx.on('track:change', function(p) {
              ctx.ui.showToast('Changed: ' + p.title);
            });
          };
        `,
      }),
      kind: 'external',
      enabled: true,
      installedAt: Date.now(),
    };

    const st = rt.activateComponent(comp);
    expect(st.active).toBe(true);
    expect(st.error).toBeUndefined();
    expect(rt.getRegisteredCommands().length).toBe(1);

    await rt.executeCommand('com.dev.hello-cmd', 'say-song');
    expect(toastSpy).toHaveBeenCalledWith('Playing: Song');

    rt.emitEvent('track:change', { title: 'NextSong' });
    expect(toastSpy).toHaveBeenCalledWith('Changed: NextSong');

    // Deactivate must clean up commands and event listeners
    rt.deactivateComponent('com.dev.hello-cmd');
    expect(rt.getRegisteredCommands().length).toBe(0);
    toastSpy.mockClear();
    rt.emitEvent('track:change', { title: 'AfterUnload' });
    expect(toastSpy).not.toHaveBeenCalled();
  });
});
