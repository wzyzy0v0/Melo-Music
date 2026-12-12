import { listen } from '@tauri-apps/api/event';
import {
  appleApi,
  appleMusicExec,
  clearSmtc,
  extraLyricsApi,
  getLocalLyrics,
  getSmtcStatus,
  isTauri,
  lastFmApi,
  lxApi,
  neteaseApi,
  openAppleMusicWindow,
  qqApi,
  setDesktopLyricsAccent,
  setDesktopLyricsCover,
  setDiscordRpcConfig,
  setExternalSmtcEnabled,
  syncDesktopLyricsClock,
  syncDesktopLyricsConfig,
  syncDesktopLyricsTimeline,
  syncSmtcMetadata,
  syncSmtcPlayback,
  toAssetUrl,
  updateDiscordRpcActivity,
  type SyncLyricLinePayload,
} from './api';
import { extractCoverArtAndAccent, parseLyricBundle } from './lyrics';
import { usePlayerStore } from '../store/playerStore';
import { resolveQualityBadge } from '../utils/quality';
import { buildSmartShuffleOrder } from '../utils/smartShuffle';
import type {
  ExternalMediaState,
  LyricCandidate,
  LyricProviderId,
  PlaybackMetaBadge,
  Track,
} from '../types/music';

class AuraAudioEngine {
  private audio: HTMLAudioElement;
  private outgoingAudio: HTMLAudioElement | null = null;
  private fadeTimerId: number | null = null;
  private autoCrossfadeTriggeredFor = '';
  private smtcTickAt = 0;
  private applePollTimer: number | null = null;
  private initialized = false;
  private lastAppleTrackId = '';
  private playSeq = 0;
  private shuffleOrder: number[] = [];
  private shufflePos = 0;
  private shuffleQueueSig = '';
  private pendingResumeSec = 0;
  private lastPersistAt = 0;
  private lastStatsTickAt = 0;
  private scrobbledKey = '';
  private lastExternalKey = '';

  constructor() {
    this.audio = this.createDeck();
  }

  private createDeck(): HTMLAudioElement {
    const el = new Audio();
    el.preload = 'auto';
    this.bindDeckEvents(el);
    return el;
  }

  private stopOutgoingFade() {
    if (this.fadeTimerId !== null) {
      window.clearInterval(this.fadeTimerId);
      this.fadeTimerId = null;
    }
    if (this.outgoingAudio) {
      this.outgoingAudio.pause();
      this.outgoingAudio.src = '';
      this.outgoingAudio = null;
    }
  }

  /**
   * Equal-Power Crossfade between outgoing deck and incoming deck:
   * gainOut = cos(t * pi / 2), gainIn = sin(t * pi / 2)
   * Uses setInterval instead of rAF so background/tray playback never stalls fades.
   */
  private runEqualPowerFade(
    outEl: HTMLAudioElement | null,
    inEl: HTMLAudioElement,
    durationMs: number
  ) {
    if (this.fadeTimerId !== null) {
      window.clearInterval(this.fadeTimerId);
      this.fadeTimerId = null;
    }
    const startAt = performance.now();
    const outStartVol = outEl ? outEl.volume : 0;

    const step = () => {
      const store = usePlayerStore.getState();
      const targetVol = store.muted ? 0 : store.volume;
      const t = Math.min(1, Math.max(0, (performance.now() - startAt) / Math.max(120, durationMs)));
      const inGain = Math.sin((t * Math.PI) / 2);
      const outGain = Math.cos((t * Math.PI) / 2);

      inEl.volume = Math.max(0, Math.min(1, targetVol * inGain));
      if (outEl) {
        outEl.volume = Math.max(0, Math.min(1, outStartVol * outGain));
      }

      if (t >= 1) {
        if (this.fadeTimerId !== null) {
          window.clearInterval(this.fadeTimerId);
          this.fadeTimerId = null;
        }
        inEl.volume = targetVol;
        if (outEl) {
          outEl.pause();
          outEl.src = '';
          if (this.outgoingAudio === outEl) this.outgoingAudio = null;
        }
      }
    };

    inEl.volume = 0;
    this.fadeTimerId = window.setInterval(step, 25);
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;

    const store = usePlayerStore.getState();
    this.audio.volume = store.volume;

    // Restore last playback session (paused, ready to resume from exact position)
    const saved = store.getSavedPlaybackSnapshot();
    if (saved && saved.currentTrack) {
      const q = saved.queue && saved.queue.length > 0 ? saved.queue : [saved.currentTrack];
      const idx = Math.max(
        0,
        q.findIndex((t) => t.id === saved.currentTrack.id)
      );
      store.setQueueAndTrack(q, idx);
      store.setProgress(saved.currentTimeMs || 0, saved.durationMs || saved.currentTrack.durationMs);
      if (saved.activePlaybackLabel) store.setActivePlaybackLabel(saved.activePlaybackLabel);
      if (saved.activePlaybackMeta) store.setActivePlaybackMeta(saved.activePlaybackMeta);
      this.pendingResumeSec = Math.max(0, (saved.currentTimeMs || 0) / 1000);
      this.pushSmtc(saved.currentTrack, false, saved.currentTimeMs || 0).catch(() => {});
      this.loadLyricsForTrack(saved.currentTrack).catch(() => {});
      this.syncCoverToDesktopLyrics(saved.currentTrack.coverUrl);
    }

    window.addEventListener('beforeunload', () => {
      usePlayerStore.getState().persistPlaybackSnapshot();
    });

    if (isTauri()) {
      syncDesktopLyricsConfig(store.desktopLyrics);
      setExternalSmtcEnabled(store.externalSmtcEnabled);
      setDiscordRpcConfig(store.discordRpcEnabled, store.discordClientId);

      listen<ExternalMediaState>('external-smtc-update', (event) => {
        const ext = event.payload;
        const st = usePlayerStore.getState();
        st.setExternalMedia(ext?.active ? ext : null);
        // Only drive lyrics from external player when Melo itself is not actively playing
        if (st.isPlaying || !ext?.active) return;
        const key = `${ext.sourceApp}|${ext.title}|${ext.artist}`;
        if (key !== this.lastExternalKey) {
          this.lastExternalKey = key;
          this.loadLyricsForExternal(ext).catch(() => {});
        }
        syncDesktopLyricsClock(ext.positionMs, ext.isPlaying);
      }).catch(() => {});

      listen<{ action: string; positionMs?: number }>('smtc-action', (event) => {
        const { action, positionMs } = event.payload || {};
        if (action === 'play') this.play();
        else if (action === 'pause') this.pause();
        else if (action === 'toggle') this.togglePlay();
        else if (action === 'next') this.next();
        else if (action === 'previous') this.previous();
        else if (action === 'stop') this.pause();
        else if (action === 'seek' && typeof positionMs === 'number') {
          this.seek(positionMs);
        }
      }).catch(() => {});

      listen<{ x: number; y: number }>('desktop-lyrics-moved', (event) => {
        const { x, y } = event.payload || {};
        if (typeof x === 'number' && typeof y === 'number') {
          const cur = usePlayerStore.getState().desktopLyrics;
          const next = { ...cur, floatingX: x, floatingY: y };
          usePlayerStore.setState({ desktopLyrics: next });
          try {
            const raw = localStorage.getItem('aura_music_persisted_v1');
            const parsed = raw ? JSON.parse(raw) : {};
            localStorage.setItem(
              'aura_music_persisted_v1',
              JSON.stringify({ ...parsed, desktopLyrics: next })
            );
          } catch {}
        }
      }).catch(() => {});

      listen<{ action: string }>('lyrics-tray-action', (event) => {
        const action = event.payload?.action;
        const st = usePlayerStore.getState();
        if (action === 'toggle') {
          const nextEnabled = !st.desktopLyrics.enabled;
          st.setDesktopLyrics({ enabled: nextEnabled });
          if (nextEnabled) {
            this.pushDesktopLyricsTimeline();
            syncDesktopLyricsClock(st.currentTimeMs, st.isPlaying);
          }
        } else if (action === 'switchMode') {
          const order: Array<
            'taskbar' | 'floating' | 'dock-top' | 'dock-bottom' | 'dock-left' | 'dock-right' | 'wallpaper'
          > = [
            'taskbar',
            'floating',
            'dock-top',
            'dock-bottom',
            'dock-left',
            'dock-right',
            'wallpaper',
          ];
          const nextMode = order[(order.indexOf(st.desktopLyrics.mode) + 1) % order.length];
          st.applyDesktopLyricsPreset(nextMode);
          st.setDesktopLyrics({ enabled: true });
          this.pushDesktopLyricsTimeline();
          syncDesktopLyricsClock(st.currentTimeMs, st.isPlaying);
          const labels = {
            taskbar: '任务栏嵌入',
            floating: '桌面悬浮',
            'dock-top': '顶部停靠栏',
            'dock-bottom': '底部停靠栏',
            'dock-left': '左侧停靠栏',
            'dock-right': '右侧停靠栏',
            wallpaper: '桌面壁纸模式',
          };
          st.showToast(`已切换为：${labels[nextMode]}`);
        } else if (action === 'toggleLock') {
          const nextLocked = !st.desktopLyrics.locked;
          st.setDesktopLyrics({ locked: nextLocked });
          st.showToast(nextLocked ? '已锁定悬浮歌词穿透' : '已解锁悬浮歌词拖拽');
        }
      }).catch(() => {});

      listen('qq-login-updated', () => {
        qqApi
          .getAccount()
          .then((acc) => {
            const st = usePlayerStore.getState();
            if (acc.loggedIn && acc.profile) {
              st.setQqProfile(acc.profile);
              st.setQqPlaylists(acc.playlists || []);
              st.showToast(`QQ 音乐已登录：${acc.profile.nickname}`);
            }
          })
          .catch(() => {});
      }).catch(() => {});
    }

    this.applePollTimer = window.setInterval(() => this.pollAppleBridge(), 1000);
  }

  private bindDeckEvents(el: HTMLAudioElement) {
    el.addEventListener('play', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      if (store.currentTrack?.source === 'apple') return;
      store.setIsPlaying(true);
      syncSmtcPlayback(
        true,
        el.currentTime * 1000,
        (el.duration || store.durationMs / 1000) * 1000
      );
    });

    el.addEventListener('pause', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      if (store.currentTrack?.source === 'apple') return;
      store.setIsPlaying(false);
      syncSmtcPlayback(
        false,
        el.currentTime * 1000,
        (el.duration || store.durationMs / 1000) * 1000
      );
    });

    el.addEventListener('loadedmetadata', () => {
      if (el !== this.audio) return;
      const durMs = Math.floor((el.duration || 0) * 1000);
      if (durMs > 0) {
        usePlayerStore.getState().setProgress(Math.floor(el.currentTime * 1000), durMs);
        syncSmtcPlayback(!el.paused, el.currentTime * 1000, durMs);
      }
    });

    el.addEventListener('timeupdate', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      if (store.currentTrack?.source === 'apple') return;
      const posMs = Math.floor(el.currentTime * 1000);
      const durMs = Math.floor((el.duration || 0) * 1000) || store.durationMs;
      store.setProgress(posMs, durMs);

      // Smart Auto-Crossfade near track ending
      if (
        store.smartCrossfade &&
        store.playMode !== 'single' &&
        store.queue.length > 1 &&
        !el.paused &&
        Number.isFinite(el.duration) &&
        el.duration > store.crossfadeSeconds + 6
      ) {
        const remainingSec = el.duration - el.currentTime;
        const trackKey = `${store.currentTrack?.id || ''}_${this.playSeq}`;
        if (
          remainingSec <= store.crossfadeSeconds &&
          remainingSec > 0.4 &&
          this.autoCrossfadeTriggeredFor !== trackKey
        ) {
          this.autoCrossfadeTriggeredFor = trackKey;
          this.next(true);
          return;
        }
      }

      const now = Date.now();
      if (now - this.smtcTickAt > 1500) {
        this.smtcTickAt = now;
        syncSmtcPlayback(!el.paused, posMs, durMs);
      }
      if (now - this.lastPersistAt > 3000) {
        this.lastPersistAt = now;
        store.persistPlaybackSnapshot(posMs);
      }
      if (!el.paused && store.currentTrack && now - this.lastStatsTickAt >= 5000) {
        this.lastStatsTickAt = now;
        store.addListeningSeconds(store.currentTrack, 5);
        // Trigger Last.fm scrobble once played past 30s
        const lf = store.lastFm;
        const scrobbleId = `${store.currentTrack.id}_${this.playSeq}`;
        if (
          lf.enabled &&
          lf.apiKey &&
          lf.apiSecret &&
          lf.sessionKey &&
          posMs >= 30000 &&
          this.scrobbledKey !== scrobbleId
        ) {
          this.scrobbledKey = scrobbleId;
          lastFmApi
            .scrobble({
              apiKey: lf.apiKey,
              apiSecret: lf.apiSecret,
              sessionKey: lf.sessionKey,
              artist: store.currentTrack.artist,
              track: store.currentTrack.title,
              album: store.currentTrack.album,
              method: 'track.scrobble',
            })
            .catch(() => {});
        }
      }
    });

    el.addEventListener('ended', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      if (store.playMode === 'single') {
        el.currentTime = 0;
        el.play().catch(() => {});
      } else {
        this.next(false);
      }
    });

    el.addEventListener('error', () => {
      if (el !== this.audio) return;
      const store = usePlayerStore.getState();
      store.setIsLoadingTrack(false);
      store.setIsPlaying(false);
    });
  }

  private async pollAppleBridge() {
    const store = usePlayerStore.getState();
    if (!store.sidecarOnline) return;
    try {
      const st = await appleApi.status();
      store.setAppleStatus(st);

      if (st.bridgeConnected && st.nowPlaying && (st.isPlaying || store.currentTrack?.source === 'apple')) {
        if (st.isPlaying && !this.audio.paused) {
          this.audio.pause();
        }
        const np = st.nowPlaying;
        const appleTrack: Track = {
          id: `am_${np.id}`,
          rawId: np.id,
          source: 'apple',
          title: np.title,
          artist: np.artist,
          album: np.album,
          durationMs: np.durationMs || st.durationMs,
          coverUrl: np.coverUrl,
          format: 'Apple Music',
        };
        if (this.lastAppleTrackId !== appleTrack.id) {
          this.lastAppleTrackId = appleTrack.id;
          store.setCurrentTrack(appleTrack);
          store.setActivePlaybackLabel('Apple Music');
          store.setActivePlaybackMeta({
            sourceName: 'Apple Music',
            badgeLabel: 'HQ',
            badgeTier: 'hq',
            detailText: 'AAC 256kbps',
            activeEngine: 'apple',
          });
          store.pushRecentTrack(appleTrack);
          this.pushSmtc(appleTrack, st.isPlaying, st.currentTimeMs);
          this.loadLyricsForTrack(appleTrack).catch(() => {});
        }
        store.setIsPlaying(st.isPlaying);
        store.setProgress(st.currentTimeMs, st.durationMs || np.durationMs);
        syncSmtcPlayback(st.isPlaying, st.currentTimeMs, st.durationMs || np.durationMs);
      }
    } catch {}
  }

  private async pushSmtc(track: Track, isPlaying: boolean, positionMs = 0) {
    await syncSmtcMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || track.artist,
      coverUrl: track.coverUrl.startsWith('http') ? track.coverUrl : undefined,
      localCoverPath: track.localCoverPath,
      durationMs: track.durationMs,
      positionMs,
      isPlaying,
    });
    window.setTimeout(async () => {
      try {
        const s = await getSmtcStatus();
        usePlayerStore.getState().setSmtcStatus(s);
      } catch {}
    }, 600);
  }

  pushDesktopLyricsTimeline() {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    const fallbackTitle = track ? track.title : 'Melo';
    const fallbackSub = track ? track.artist : '';

    const payload: SyncLyricLinePayload[] = store.lyrics
      .filter((l) => !l.isBG)
      .map((l) => {
        const text = (l.words || []).map((w) => w.word).join('').trim();
        return {
          startMs: Math.max(0, Math.floor(l.startTime || 0)),
          endMs: Math.max(0, Math.floor(l.endTime || l.startTime || 0)),
          text,
          translation: (l.translatedLyric || '').trim(),
          roman: (l.romanLyric || '').trim(),
          words: (l.words || []).map((w) => ({
            text: w.word || '',
            startMs: Math.max(0, Math.floor(w.startTime || l.startTime || 0)),
            endMs: Math.max(0, Math.floor(w.endTime || w.startTime || l.endTime || 0)),
          })),
        };
      })
      .filter((l) => l.text.length > 0);

    syncDesktopLyricsTimeline(fallbackTitle, fallbackSub, payload);
    syncDesktopLyricsClock(store.currentTimeMs, store.isPlaying);
  }

  private async tryProviderLyrics(
    provider: LyricProviderId,
    meta: {
      title: string;
      artist: string;
      album?: string;
      durationMs?: number;
      source?: string;
      rawId?: string;
      localPath?: string;
    }
  ): Promise<{ lines: ReturnType<typeof parseLyricBundle>; label: string } | null> {
    try {
      if (provider === 'local' && meta.localPath) {
        const localLrc = await getLocalLyrics(meta.localPath);
        if (localLrc) {
          const lines = parseLyricBundle({ lrc: localLrc });
          if (lines.length > 0) return { lines, label: '本地歌词' };
        }
        return null;
      }
      if (provider === 'netease') {
        if (meta.source === 'netease' && meta.rawId) {
          const bundle = await neteaseApi.lyric(meta.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) return { lines, label: bundle.yrc ? '网易云 · 逐字' : '网易云' };
        }
        const q = `${meta.title} ${meta.artist}`.trim();
        if (!q) return null;
        const search = await neteaseApi.search(q, 5);
        const matched = search.songs?.[0];
        if (matched?.rawId) {
          const bundle = await neteaseApi.lyric(matched.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) return { lines, label: bundle.yrc ? '网易云 · 逐字' : '网易云' };
        }
        return null;
      }
      if (provider === 'qq') {
        if (meta.source === 'qq' && meta.rawId) {
          const bundle = await qqApi.lyric(meta.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) return { lines, label: 'QQ 音乐' };
        }
        const q = `${meta.title} ${meta.artist}`.trim();
        if (!q) return null;
        const search = await qqApi.search(q, 5);
        const matched = search.songs?.[0];
        if (matched?.rawId) {
          const bundle = await qqApi.lyric(matched.rawId);
          const lines = parseLyricBundle(bundle);
          if (lines.length > 0) return { lines, label: 'QQ 音乐' };
        }
        return null;
      }
      if (provider === 'lrclib') {
        const res = await extraLyricsApi.lrclib({
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          duration: (meta.durationMs || 0) / 1000,
        });
        if (res.lrc) {
          const lines = parseLyricBundle({ lrc: res.lrc });
          if (lines.length > 0) return { lines, label: 'LRCLIB' };
        }
        return null;
      }
      if (provider === 'kugou') {
        const res = await extraLyricsApi.kugou(meta.title, meta.artist);
        if (res.lrc) {
          const lines = parseLyricBundle({ lrc: res.lrc });
          if (lines.length > 0) return { lines, label: '酷狗歌词' };
        }
        return null;
      }
    } catch {}
    return null;
  }

  private async loadLyricsForExternal(ext: ExternalMediaState) {
    const store = usePlayerStore.getState();
    const order = store.lyricProviderOrder;
    syncDesktopLyricsTimeline(ext.title, ext.artist, []);
    if (!store.sidecarOnline) return;

    for (const provider of order) {
      if (provider === 'local') continue;
      const hit = await this.tryProviderLyrics(provider, {
        title: ext.title,
        artist: ext.artist,
        album: ext.album,
        durationMs: ext.durationMs,
      });
      if (hit && hit.lines.length > 0) {
        const payload: SyncLyricLinePayload[] = hit.lines
          .filter((l) => !l.isBG)
          .map((l) => ({
            startMs: Math.max(0, Math.floor(l.startTime || 0)),
            endMs: Math.max(0, Math.floor(l.endTime || l.startTime || 0)),
            text: (l.words || []).map((w) => w.word).join('').trim(),
            translation: (l.translatedLyric || '').trim(),
            roman: (l.romanLyric || '').trim(),
            words: (l.words || []).map((w) => ({
              text: w.word || '',
              startMs: Math.max(0, Math.floor(w.startTime || l.startTime || 0)),
              endMs: Math.max(0, Math.floor(w.endTime || w.startTime || l.endTime || 0)),
            })),
          }))
          .filter((l) => l.text.length > 0);
        syncDesktopLyricsTimeline(ext.title, ext.artist, payload);
        syncDesktopLyricsClock(ext.positionMs, ext.isPlaying);
        return;
      }
    }
  }

  private async loadLyricsForTrack(track: Track) {
    const store = usePlayerStore.getState();
    store.setLyrics([]);
    store.setLyricCandidates([]);
    this.pushDesktopLyricsTimeline();

    // Build effective failover order: put track's native provider first, then user-configured order
    const baseOrder = [...store.lyricProviderOrder];
    const preferred: LyricProviderId[] = [];
    if (track.source === 'local') preferred.push('local');
    else if (track.source === 'netease') preferred.push('netease');
    else if (track.source === 'qq') preferred.push('qq');
    for (const p of baseOrder) {
      if (!preferred.includes(p)) preferred.push(p);
    }

    for (const provider of preferred) {
      if (provider !== 'local' && !store.sidecarOnline) continue;
      const hit = await this.tryProviderLyrics(provider, {
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationMs: track.durationMs,
        source: track.source,
        rawId: track.rawId,
        localPath: track.localPath,
      });
      if (hit && hit.lines.length > 0) {
        if (usePlayerStore.getState().currentTrack?.id !== track.id) return;
        store.setLyrics(hit.lines);
        store.setActiveLyricLabel(hit.label);
        this.pushDesktopLyricsTimeline();
        return;
      }
    }
  }

  async fetchLyricCandidates(track?: Track): Promise<LyricCandidate[]> {
    const store = usePlayerStore.getState();
    const target = track || store.currentTrack;
    if (!target) return [];

    const candidates: LyricCandidate[] = [];
    if (target.localPath) {
      const localLrc = await getLocalLyrics(target.localPath).catch(() => null);
      if (localLrc) {
        candidates.push({
          id: `local_${target.id}`,
          title: target.title,
          artist: target.artist,
          album: target.album,
          sourceLabel: '本地歌词',
          type: 'local',
          localPath: target.localPath,
        });
      }
    }

    if (store.sidecarOnline) {
      const q = `${target.title} ${target.artist}`.trim();
      const [ncmRes, qqRes, lrcRes, kgRes] = await Promise.all([
        neteaseApi.search(q, 5).catch(() => ({ songs: [] })),
        qqApi.search(q, 4).catch(() => ({ songs: [] })),
        extraLyricsApi
          .lrclib({
            title: target.title,
            artist: target.artist,
            album: target.album,
            duration: target.durationMs / 1000,
          })
          .catch(() => ({ lrc: '', candidates: [] })),
        extraLyricsApi.kugou(target.title, target.artist).catch(() => ({ lrc: '', item: null })),
      ]);

      for (const s of ncmRes.songs || []) {
        if (!s.rawId) continue;
        candidates.push({
          id: `ncm_lrc_${s.rawId}`,
          title: s.title,
          artist: s.artist,
          album: s.album,
          sourceLabel: '网易云',
          type: 'netease',
          rawId: s.rawId,
        });
      }
      for (const s of qqRes.songs || []) {
        if (!s.rawId) continue;
        candidates.push({
          id: `qq_lrc_${s.rawId}`,
          title: s.title,
          artist: s.artist,
          album: s.album,
          sourceLabel: 'QQ 音乐',
          type: 'qq',
          rawId: s.rawId,
        });
      }
      for (const c of lrcRes.candidates || []) {
        candidates.push({
          id: `lrclib_${c.id}_${c.title}`,
          title: c.title || target.title,
          artist: c.artist || target.artist,
          album: c.album || target.album,
          sourceLabel: c.synced ? 'LRCLIB · 同步' : 'LRCLIB',
          type: 'lrclib',
          lrcText: c.lrc,
        });
      }
      if (kgRes.lrc) {
        candidates.push({
          id: `kg_lrc_${kgRes.item?.id || target.id}`,
          title: kgRes.item?.title || target.title,
          artist: kgRes.item?.artist || target.artist,
          album: target.album,
          sourceLabel: '酷狗',
          type: 'kugou',
          lrcText: kgRes.lrc,
        });
      }
    }

    store.setLyricCandidates(candidates);
    return candidates;
  }

  async applyLyricCandidate(candidate: LyricCandidate) {
    const store = usePlayerStore.getState();
    try {
      if (candidate.type === 'local' && candidate.localPath) {
        const lrc = await getLocalLyrics(candidate.localPath);
        if (lrc) {
          store.setLyrics(parseLyricBundle({ lrc }));
          store.setActiveLyricLabel('本地歌词');
          this.pushDesktopLyricsTimeline();
          store.showToast('已切换到本地歌词');
        }
        return;
      }
      if (candidate.type === 'netease' && candidate.rawId) {
        const bundle = await neteaseApi.lyric(candidate.rawId);
        const parsed = parseLyricBundle(bundle);
        store.setLyrics(parsed);
        store.setActiveLyricLabel(`网易云 (${bundle.yrc ? '逐字' : 'LRC'})`);
        this.pushDesktopLyricsTimeline();
        store.showToast(`已切换歌词：${candidate.title}`);
        return;
      }
      if (candidate.type === 'qq' && candidate.rawId) {
        const bundle = await qqApi.lyric(candidate.rawId);
        const parsed = parseLyricBundle(bundle);
        store.setLyrics(parsed);
        store.setActiveLyricLabel('QQ 音乐');
        this.pushDesktopLyricsTimeline();
        store.showToast(`已切换歌词：${candidate.title}`);
        return;
      }
      if ((candidate.type === 'lrclib' || candidate.type === 'kugou') && candidate.lrcText) {
        store.setLyrics(parseLyricBundle({ lrc: candidate.lrcText }));
        store.setActiveLyricLabel(candidate.sourceLabel);
        this.pushDesktopLyricsTimeline();
        store.showToast(`已切换歌词：${candidate.sourceLabel}`);
      }
    } catch (err: any) {
      store.showToast(err?.message || '加载歌词失败');
    }
  }

  private syncCoverToDesktopLyrics(coverUrl?: string) {
    if (!coverUrl) {
      setDesktopLyricsCover(0, 0, []);
      return;
    }
    const resolved = /^https?:\/\/|^data:|^blob:|^asset:/i.test(coverUrl)
      ? coverUrl
      : toAssetUrl(coverUrl);
    extractCoverArtAndAccent(resolved).then((res) => {
      if (res) {
        setDesktopLyricsAccent(res.rgb[0], res.rgb[1], res.rgb[2]);
        setDesktopLyricsCover(res.width, res.height, res.bgra);
      } else {
        setDesktopLyricsCover(0, 0, []);
      }
    });
  }

  private async startStreamAt(
    url: string,
    meta: PlaybackMetaBadge,
    seq: number,
    seekToSec = 0,
    fadeDurationMs = 0
  ) {
    const store = usePlayerStore.getState();
    if (seq !== this.playSeq) return;

    store.setActivePlaybackMeta(meta);
    store.setActivePlaybackLabel(`${meta.sourceName} · ${meta.badgeLabel} ${meta.detailText}`.trim());

    const prevDeck = this.audio;
    const useCrossfade =
      fadeDurationMs > 0 && store.smartCrossfade && !prevDeck.paused && Boolean(prevDeck.src);

    if (useCrossfade) {
      this.stopOutgoingFade();
      this.outgoingAudio = prevDeck;
      this.audio = this.createDeck();
    } else {
      this.stopOutgoingFade();
    }

    const activeDeck = this.audio;
    activeDeck.src = url;
    activeDeck.volume = useCrossfade ? 0 : store.muted ? 0 : store.volume;

    if (seekToSec > 0.5) {
      const onMeta = () => {
        if (Number.isFinite(activeDeck.duration)) {
          activeDeck.currentTime = Math.min(seekToSec, Math.max(0, activeDeck.duration - 1));
        }
        activeDeck.removeEventListener('loadedmetadata', onMeta);
      };
      activeDeck.addEventListener('loadedmetadata', onMeta);
    }

    await activeDeck.play();
    if (seq !== this.playSeq) return;

    if (useCrossfade) {
      this.runEqualPowerFade(this.outgoingAudio, activeDeck, fadeDurationMs);
    }

    store.setIsLoadingTrack(false);
    store.setIsPlaying(true);
  }

  async playTrack(
    track: Track,
    queue?: Track[],
    options?: { autoCrossfade?: boolean; resumePositionSec?: number }
  ) {
    const seq = ++this.playSeq;
    const store = usePlayerStore.getState();
    const resumeSec = Math.max(0, options?.resumePositionSec || 0);
    this.pendingResumeSec = 0;

    if (queue && queue.length > 0) {
      const idx = queue.findIndex((t) => t.id === track.id);
      store.setQueueAndTrack(queue, idx >= 0 ? idx : 0);
    } else {
      const existingIdx = store.queue.findIndex((t) => t.id === track.id);
      if (existingIdx >= 0) {
        store.setQueueAndTrack(store.queue, existingIdx);
      } else {
        store.setQueueAndTrack([track, ...store.queue], 0);
      }
    }

    const fadeMs =
      resumeSec > 0 || !store.smartCrossfade
        ? 0
        : options?.autoCrossfade
        ? store.crossfadeSeconds * 1000
        : 550;

    store.setIsLoadingTrack(true);
    store.setProgress(Math.floor(resumeSec * 1000), track.durationMs);
    store.pushRecentTrack(track);
    store.recordTrackPlay(track);
    store.persistPlaybackSnapshot(Math.floor(resumeSec * 1000));
    this.lastStatsTickAt = Date.now();
    this.lastExternalKey = '';

    this.syncCoverToDesktopLyrics(track.coverUrl);
    if (store.discordRpcEnabled) {
      updateDiscordRpcActivity({
        title: track.title,
        artist: track.artist,
        album: track.album || '',
        isPlaying: true,
        remainingSec: Math.max(0, Math.floor((track.durationMs - resumeSec * 1000) / 1000)),
      });
    }
    if (store.lastFm.enabled && store.lastFm.apiKey && store.lastFm.apiSecret && store.lastFm.sessionKey) {
      lastFmApi
        .scrobble({
          apiKey: store.lastFm.apiKey,
          apiSecret: store.lastFm.apiSecret,
          sessionKey: store.lastFm.sessionKey,
          artist: track.artist,
          track: track.title,
          album: track.album,
          method: 'track.updateNowPlaying',
        })
        .catch(() => {});
    }
    if (!store.smartCrossfade || resumeSec > 0 || track.source === 'apple') {
      this.stopOutgoingFade();
      this.audio.pause();
    }

    this.pushSmtc(track, true, Math.floor(resumeSec * 1000));
    this.loadLyricsForTrack(track).catch(() => {});

    try {
      if (track.source === 'apple') {
        this.lastAppleTrackId = track.id;
        await openAppleMusicWindow(false);
        await appleMusicExec({
          type: 'playSong',
          songId: track.rawId || track.libraryId,
        });
        store.setActivePlaybackMeta({
          sourceName: 'Apple Music',
          badgeLabel: 'HQ',
          badgeTier: 'hq',
          detailText: 'AAC',
          activeEngine: 'apple',
        });
        store.setActivePlaybackLabel('Apple Music');
        store.setIsLoadingTrack(false);
        store.setIsPlaying(true);
        return;
      }

      if (store.appleStatus?.isPlaying) {
        appleMusicExec({ type: 'pause' }).catch(() => {});
      }

      if (track.source === 'local' && track.localPath) {
        const badge = resolveQualityBadge({
          format: track.format,
          bitrateKbps: track.bitrateKbps,
          sampleRateHz: track.sampleRateHz,
          bitDepth: track.bitDepth,
          lossless: track.lossless,
        });
        const detail = [
          track.format,
          track.bitrateKbps ? `${track.bitrateKbps}kbps` : '',
          track.sampleRateHz ? `${(track.sampleRateHz / 1000).toFixed(1)}kHz` : '',
        ]
          .filter(Boolean)
          .join(' ');
        await this.startStreamAt(
          toAssetUrl(track.localPath),
          {
            sourceName: '本地',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: detail,
            activeEngine: 'local',
          },
          seq,
          resumeSec,
          fadeMs
        );
        return;
      }

      if (track.source === 'lx') {
        const res = await lxApi.resolveMusicUrl({
          platform: track.lxPlatform || 'wy',
          quality: store.lxQuality,
          musicInfo: {
            songmid: track.rawId || track.id,
            id: track.rawId || track.id,
            name: track.title,
            singer: track.artist,
            albumName: track.album,
            interval: track.durationMs,
          },
        });
        const badge = resolveQualityBadge({ level: res.quality });
        await this.startStreamAt(
          res.url,
          {
            sourceName: res.sourceName,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: res.quality.toUpperCase(),
            level: res.quality,
            activeEngine: 'lx',
            lxSourceId: store.activeLxSourceId || undefined,
            lxPlatform: track.lxPlatform || 'wy',
          },
          seq,
          resumeSec,
          fadeMs
        );
        return;
      }

      if (track.source === 'qq' && track.rawId) {
        const res = await qqApi.songUrl(track.rawId, store.lxQuality === 'flac' ? 'flac' : '320k');
        if (res.url) {
          const badge = resolveQualityBadge({
            level: res.quality || '320k',
            format: res.type,
            bitrateKbps: res.bitrate,
          });
          await this.startStreamAt(
            res.url,
            {
              sourceName: 'QQ 音乐',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.bitrate ? `${res.bitrate}kbps` : (res.type || '').toUpperCase(),
              level: res.quality || '320k',
              activeEngine: 'qq',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
        if (store.autoLxFallback && store.activeLxSourceId) {
          const lxRes = await lxApi.resolveMusicUrl({
            platform: 'tx',
            quality: store.lxQuality,
            musicInfo: {
              songmid: track.rawId,
              id: track.rawId,
              name: track.title,
              singer: track.artist,
              albumName: track.album,
              interval: track.durationMs,
            },
          });
          const badge = resolveQualityBadge({ level: lxRes.quality });
          await this.startStreamAt(
            lxRes.url,
            {
              sourceName: `LX·${lxRes.sourceName}`,
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: lxRes.quality.toUpperCase(),
              level: lxRes.quality,
              activeEngine: 'lx',
              lxSourceId: store.activeLxSourceId,
              lxPlatform: 'tx',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
        throw new Error('该 QQ 音乐曲目需要登录绿钻账号或启用 LX 音源换源');
      }

      if (track.source === 'netease' && track.rawId) {
        const res = await neteaseApi.songUrl(track.rawId, store.neteaseQuality);
        if (res.url && !res.isTrial) {
          const badge = resolveQualityBadge({
            level: res.level || store.neteaseQuality,
            format: res.type,
            bitrateKbps: res.bitrate,
          });
          await this.startStreamAt(
            res.url,
            {
              sourceName: '网易云',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.bitrate ? `${res.bitrate}kbps` : (res.type || '').toUpperCase(),
              level: res.level || store.neteaseQuality,
              activeEngine: 'netease',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
        if (store.autoLxFallback && store.activeLxSourceId) {
          try {
            const lxRes = await lxApi.resolveMusicUrl({
              platform: 'wy',
              quality: store.lxQuality,
              musicInfo: {
                songmid: track.rawId,
                id: track.rawId,
                name: track.title,
                singer: track.artist,
                albumName: track.album,
                interval: track.durationMs,
              },
            });
            const badge = resolveQualityBadge({ level: lxRes.quality });
            await this.startStreamAt(
              lxRes.url,
              {
                sourceName: `LX·${lxRes.sourceName}`,
                badgeLabel: badge.label,
                badgeTier: badge.tier,
                detailText: lxRes.quality.toUpperCase(),
                level: lxRes.quality,
                activeEngine: 'lx',
                lxSourceId: store.activeLxSourceId,
                lxPlatform: 'wy',
              },
              seq,
              resumeSec,
              fadeMs
            );
            return;
          } catch {}
        }
        if (res.url) {
          const badge = resolveQualityBadge({ level: res.level, bitrateKbps: res.bitrate });
          await this.startStreamAt(
            res.url,
            {
              sourceName: res.isTrial ? '网易云·试听' : '网易云',
              badgeLabel: badge.label,
              badgeTier: badge.tier,
              detailText: res.bitrate ? `${res.bitrate}kbps` : '',
              level: res.level || store.neteaseQuality,
              activeEngine: 'netease',
            },
            seq,
            resumeSec,
            fadeMs
          );
          return;
        }
      }

      throw new Error('未获取到有效播放链接');
    } catch (err: any) {
      if (seq !== this.playSeq) return;
      const msg = String(err?.message || '');
      if (err?.name === 'AbortError' || msg.includes('interrupted by a new load request')) {
        return;
      }
      store.setIsLoadingTrack(false);
      store.setIsPlaying(false);
      store.showToast(msg || '播放失败');
    }
  }

  /** Seamlessly switch audio quality while keeping playback position */
  async switchCurrentQuality(level: string) {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    const meta = store.activePlaybackMeta;
    if (!track || !meta) return;

    const resumeSec = this.audio.currentTime || store.currentTimeMs / 1000;
    const seq = ++this.playSeq;

    try {
      if (meta.activeEngine === 'netease' && track.rawId) {
        store.setNeteaseQuality(level);
        const res = await neteaseApi.songUrl(track.rawId, level);
        if (!res.url) throw new Error('该音质暂不可用');
        const badge = resolveQualityBadge({
          level: res.level || level,
          format: res.type,
          bitrateKbps: res.bitrate,
        });
        await this.startStreamAt(
          res.url,
          {
            ...meta,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: res.bitrate ? `${res.bitrate}kbps` : '',
            level: res.level || level,
          },
          seq,
          resumeSec
        );
        store.showToast(`已切换音质：${badge.label} ${res.bitrate ? `${res.bitrate}kbps` : ''}`);
        return;
      }

      if (meta.activeEngine === 'lx') {
        store.setLxQuality(level);
        const lxRes = await lxApi.resolveMusicUrl({
          sourceId: meta.lxSourceId || store.activeLxSourceId || undefined,
          platform: meta.lxPlatform || 'wy',
          quality: level,
          musicInfo: {
            songmid: track.rawId || track.id,
            id: track.rawId || track.id,
            name: track.title,
            singer: track.artist,
            albumName: track.album,
            interval: track.durationMs,
          },
        });
        const badge = resolveQualityBadge({ level: lxRes.quality });
        await this.startStreamAt(
          lxRes.url,
          {
            ...meta,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: lxRes.quality.toUpperCase(),
            level: lxRes.quality,
          },
          seq,
          resumeSec
        );
        store.showToast(`已切换 LX 音质：${badge.label}`);
      }
    } catch (err: any) {
      store.showToast(err?.message || '切换音质失败');
    }
  }

  /** Seamlessly switch audio source (NetEase / LX source / Local match) while keeping position */
  async switchCurrentSource(opts: {
    engine: 'netease' | 'lx' | 'local';
    lxSourceId?: string;
    lxPlatform?: string;
  }) {
    const store = usePlayerStore.getState();
    const track = store.currentTrack;
    if (!track) return;

    const resumeSec = this.audio.currentTime || store.currentTimeMs / 1000;
    const seq = ++this.playSeq;

    try {
      if (opts.engine === 'local') {
        const matched = store.localTracks.find(
          (t) =>
            t.id === track.id ||
            (t.title.toLowerCase() === track.title.toLowerCase() &&
              t.artist.toLowerCase().includes(track.artist.split('/')[0].trim().toLowerCase()))
        );
        if (!matched?.localPath) throw new Error('本地库未找到匹配曲目');
        const badge = resolveQualityBadge({
          format: matched.format,
          bitrateKbps: matched.bitrateKbps,
          sampleRateHz: matched.sampleRateHz,
          bitDepth: matched.bitDepth,
          lossless: matched.lossless,
        });
        await this.startStreamAt(
          toAssetUrl(matched.localPath),
          {
            sourceName: '本地',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: matched.format || '',
            activeEngine: 'local',
          },
          seq,
          resumeSec
        );
        store.showToast('已切换至本地无损音源');
        return;
      }

      if (opts.engine === 'netease') {
        let rawId = track.source === 'netease' ? track.rawId : undefined;
        if (!rawId) {
          const sr = await neteaseApi.search(`${track.title} ${track.artist}`, 1);
          rawId = sr.songs?.[0]?.rawId;
        }
        if (!rawId) throw new Error('网易云未匹配到该歌曲');
        const res = await neteaseApi.songUrl(rawId, store.neteaseQuality);
        if (!res.url) throw new Error('网易云无可用播链');
        const badge = resolveQualityBadge({
          level: res.level || store.neteaseQuality,
          format: res.type,
          bitrateKbps: res.bitrate,
        });
        await this.startStreamAt(
          res.url,
          {
            sourceName: '网易云',
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: res.bitrate ? `${res.bitrate}kbps` : '',
            level: res.level || store.neteaseQuality,
            activeEngine: 'netease',
          },
          seq,
          resumeSec
        );
        store.showToast('已切换至网易云音源');
        return;
      }

      if (opts.engine === 'lx') {
        const platform = opts.lxPlatform || 'wy';
        const lxRes = await lxApi.resolveMusicUrl({
          sourceId: opts.lxSourceId || store.activeLxSourceId || undefined,
          platform,
          quality: store.lxQuality,
          musicInfo: {
            songmid: track.rawId || track.id,
            id: track.rawId || track.id,
            name: track.title,
            singer: track.artist,
            albumName: track.album,
            interval: track.durationMs,
          },
        });
        const badge = resolveQualityBadge({ level: lxRes.quality });
        await this.startStreamAt(
          lxRes.url,
          {
            sourceName: `LX·${lxRes.sourceName}`,
            badgeLabel: badge.label,
            badgeTier: badge.tier,
            detailText: lxRes.quality.toUpperCase(),
            level: lxRes.quality,
            activeEngine: 'lx',
            lxSourceId: opts.lxSourceId || store.activeLxSourceId || undefined,
            lxPlatform: platform,
          },
          seq,
          resumeSec
        );
        store.showToast(`已切换至 LX 音源：${lxRes.sourceName}`);
      }
    } catch (err: any) {
      store.showToast(err?.message || '切换音源失败');
    }
  }

  async play() {
    const store = usePlayerStore.getState();
    if (!store.currentTrack) return;
    if (store.currentTrack.source === 'apple') {
      await appleMusicExec({ type: 'play' }).catch(() => {});
      store.setIsPlaying(true);
      return;
    }
    if (!this.audio.src) {
      const resumeSec = this.pendingResumeSec;
      this.pendingResumeSec = 0;
      await this.playTrack(store.currentTrack, store.queue, { resumePositionSec: resumeSec });
      return;
    }
    try {
      await this.audio.play();
      store.setIsPlaying(true);
    } catch {}
  }

  async pause() {
    const store = usePlayerStore.getState();
    store.persistPlaybackSnapshot();
    if (store.currentTrack?.source === 'apple') {
      await appleMusicExec({ type: 'pause' }).catch(() => {});
      store.setIsPlaying(false);
      return;
    }
    this.audio.pause();
    store.setIsPlaying(false);
  }

  togglePlay() {
    if (usePlayerStore.getState().isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  seek(positionMs: number) {
    const store = usePlayerStore.getState();
    const clamped = Math.max(0, Math.min(store.durationMs || positionMs, positionMs));
    store.setProgress(clamped);
    store.persistPlaybackSnapshot(clamped);
    if (store.currentTrack?.source === 'apple') {
      appleMusicExec({ type: 'seek', positionSec: clamped / 1000 }).catch(() => {});
      return;
    }
    if (!this.audio.src) {
      this.pendingResumeSec = clamped / 1000;
      return;
    }
    if (Number.isFinite(this.audio.duration)) {
      this.audio.currentTime = clamped / 1000;
    }
    syncSmtcPlayback(!this.audio.paused, clamped, store.durationMs);
  }

  setVolume(vol: number) {
    const store = usePlayerStore.getState();
    store.setVolume(vol);
    this.audio.volume = Math.max(0, Math.min(1, vol));
    if (store.currentTrack?.source === 'apple') {
      appleMusicExec({ type: 'volume', volume: vol }).catch(() => {});
    }
  }

  toggleMute() {
    const store = usePlayerStore.getState();
    const nextMuted = !store.muted;
    store.setMuted(nextMuted);
    this.audio.volume = nextMuted ? 0 : store.volume;
  }

  private ensureSmartShuffle(queue: Track[], currentIndex: number) {
    const sig = `${queue.length}:${queue[0]?.id || ''}:${queue[queue.length - 1]?.id || ''}`;
    if (this.shuffleQueueSig !== sig || this.shuffleOrder.length !== queue.length) {
      const recentIds = usePlayerStore.getState().recentTracks.map((t) => t.id);
      this.shuffleOrder = buildSmartShuffleOrder(queue, currentIndex, recentIds);
      this.shufflePos = Math.max(0, this.shuffleOrder.indexOf(currentIndex));
      this.shuffleQueueSig = sig;
    } else {
      const idxInShuffle = this.shuffleOrder.indexOf(currentIndex);
      if (idxInShuffle >= 0) {
        this.shufflePos = idxInShuffle;
      }
    }
  }

  next(autoCrossfade = false) {
    const store = usePlayerStore.getState();
    if (store.currentTrack?.source === 'apple' && store.queue.length <= 1) {
      appleMusicExec({ type: 'next' }).catch(() => {});
      return;
    }
    if (store.queue.length === 0) return;

    if (store.playMode === 'shuffle' && store.queue.length > 1) {
      this.ensureSmartShuffle(store.queue, store.currentIndex);
      this.shufflePos += 1;
      if (this.shufflePos >= this.shuffleOrder.length) {
        const recentIds = store.recentTracks.map((t) => t.id);
        this.shuffleOrder = buildSmartShuffleOrder(store.queue, store.currentIndex, recentIds);
        this.shufflePos = this.shuffleOrder.length > 1 ? 1 : 0;
      }
      const nextIdx = this.shuffleOrder[this.shufflePos];
      const target = store.queue[nextIdx];
      if (target) this.playTrack(target, undefined, { autoCrossfade });
      return;
    }

    let nextIdx = store.currentIndex + 1;
    if (nextIdx >= store.queue.length) {
      if (store.playMode === 'sequence') {
        if (!autoCrossfade) this.pause();
        return;
      }
      nextIdx = 0;
    }
    const target = store.queue[nextIdx];
    if (target) this.playTrack(target, undefined, { autoCrossfade });
  }

  previous() {
    const store = usePlayerStore.getState();
    if (store.currentTrack?.source === 'apple' && store.queue.length <= 1) {
      appleMusicExec({ type: 'previous' }).catch(() => {});
      return;
    }
    if (store.currentTimeMs > 4000) {
      this.seek(0);
      return;
    }
    if (store.queue.length === 0) return;

    if (store.playMode === 'shuffle' && store.queue.length > 1) {
      this.ensureSmartShuffle(store.queue, store.currentIndex);
      this.shufflePos =
        this.shufflePos > 0 ? this.shufflePos - 1 : this.shuffleOrder.length - 1;
      const prevIdx = this.shuffleOrder[this.shufflePos];
      const target = store.queue[prevIdx];
      if (target) this.playTrack(target);
      return;
    }

    const prevIdx =
      store.currentIndex > 0 ? store.currentIndex - 1 : store.queue.length - 1;
    const target = store.queue[prevIdx];
    if (target) this.playTrack(target);
  }

  stopAndClear() {
    this.audio.pause();
    this.audio.src = '';
    usePlayerStore.getState().setIsPlaying(false);
    clearSmtc();
  }
}

export const audioEngine = new AuraAudioEngine();
