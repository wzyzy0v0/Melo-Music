import type { ListeningStats, SmartPlaylistRule, Track } from '../types/music';

export function evaluateSmartPlaylist(
  rule: SmartPlaylistRule,
  ctx: {
    localTracks: Track[];
    recentTracks: Track[];
    localPlaylists: Array<{ tracks: Track[] }>;
    likedTrackIds: string[];
    listeningStats: ListeningStats;
  }
): Track[] {
  const likedSet = new Set(ctx.likedTrackIds);
  const poolMap = new Map<string, Track>();

  const add = (t: Track) => {
    if (!poolMap.has(t.id)) poolMap.set(t.id, t);
  };

  if (rule.sourceFilter === 'local') {
    ctx.localTracks.forEach(add);
  } else {
    ctx.localTracks.forEach(add);
    ctx.recentTracks.forEach(add);
    for (const pl of ctx.localPlaylists) {
      pl.tracks.forEach(add);
    }
    // Also synthesize entries from listening stats if not in local/recent pool
    for (const entry of Object.values(ctx.listeningStats.tracks || {})) {
      if (!poolMap.has(entry.id)) {
        poolMap.set(entry.id, {
          id: entry.id,
          source: entry.source,
          title: entry.title,
          artist: entry.artist,
          album: entry.album,
          durationMs: 0,
          coverUrl: entry.coverUrl,
        });
      }
    }
  }

  let list = Array.from(poolMap.values());

  if (rule.sourceFilter === 'liked') {
    list = list.filter((t) => likedSet.has(t.id));
  }

  if (rule.losslessOnly) {
    list = list.filter(
      (t) =>
        Boolean(t.lossless) ||
        ['FLAC', 'WAV', 'ALAC', 'AIFF', 'WV', 'APE'].includes((t.format || '').toUpperCase())
    );
  }

  if (rule.artistContains && rule.artistContains.trim()) {
    const kw = rule.artistContains.trim().toLowerCase();
    list = list.filter((t) => t.artist.toLowerCase().includes(kw));
  }

  if (rule.titleContains && rule.titleContains.trim()) {
    const kw = rule.titleContains.trim().toLowerCase();
    list = list.filter(
      (t) => t.title.toLowerCase().includes(kw) || t.album.toLowerCase().includes(kw)
    );
  }

  if (rule.minDurationSec && rule.minDurationSec > 0) {
    const minMs = rule.minDurationSec * 1000;
    list = list.filter((t) => t.durationMs >= minMs);
  }

  const statTracks = ctx.listeningStats.tracks || {};

  if (rule.minPlayCount && rule.minPlayCount > 0) {
    list = list.filter((t) => (statTracks[t.id]?.playCount || 0) >= rule.minPlayCount!);
  }

  if (rule.notPlayedDays && rule.notPlayedDays > 0) {
    const cutoff = Date.now() - rule.notPlayedDays * 86400 * 1000;
    list = list.filter((t) => {
      const last = statTracks[t.id]?.lastPlayedAt || 0;
      return last > 0 && last < cutoff;
    });
  }

  // Sort intelligently depending on rule intent
  if (rule.preset === 'topPlayed' || (rule.minPlayCount && rule.minPlayCount > 0)) {
    list.sort((a, b) => (statTracks[b.id]?.playCount || 0) - (statTracks[a.id]?.playCount || 0));
  } else if (rule.preset === 'lossless') {
    list.sort((a, b) => (b.sampleRateHz || 0) - (a.sampleRateHz || 0) || a.title.localeCompare(b.title));
  } else {
    list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  }

  if (rule.limit && rule.limit > 0) {
    list = list.slice(0, rule.limit);
  }
  return list;
}

export function buildM3u8Content(playlistName: string, tracks: Track[]): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${playlistName}`];
  for (const t of tracks) {
    const sec = Math.max(-1, Math.round((t.durationMs || 0) / 1000));
    lines.push(`#EXTINF:${sec},${t.artist} - ${t.title}`);
    if (t.localPath) {
      lines.push(t.localPath);
    } else if (t.audioUrl) {
      lines.push(t.audioUrl);
    } else {
      lines.push(`melo://${t.source}/${t.rawId || t.id}`);
    }
  }
  return lines.join('\r\n') + '\r\n';
}

export function formatKeyboardShortcutEvent(e: KeyboardEvent | React.KeyboardEvent): string | null {
  const key = e.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Win');
  if (parts.length === 0) return null;

  let main = key;
  if (key === ' ') main = 'Space';
  else if (key === 'ArrowLeft') main = 'Left';
  else if (key === 'ArrowRight') main = 'Right';
  else if (key === 'ArrowUp') main = 'Up';
  else if (key === 'ArrowDown') main = 'Down';
  else if (key.length === 1) main = key.toUpperCase();
  parts.push(main);
  return parts.join('+');
}
