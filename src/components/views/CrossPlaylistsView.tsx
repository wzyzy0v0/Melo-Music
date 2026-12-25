import React, { useMemo, useState } from 'react';
import { Button, Checkbox, Dropdown, Input, Option, Spinner, Textarea } from '@fluentui/react-components';
import {
  Add16Regular,
  ArrowDownload16Regular,
  ArrowDownload20Regular,
  ArrowExportUp20Regular,
  ArrowRepeatAll20Regular,
  ArrowShuffle20Regular,
  ArrowSortDownLines20Regular,
  ArrowSync20Regular,
  ChevronLeft20Regular,
  Delete20Regular,
  Edit20Regular,
  MusicNote220Regular,
  Pin20Filled,
  Pin20Regular,
  Play16Filled,
  Sparkle16Regular,
} from '@fluentui/react-icons';
import { save } from '@tauri-apps/plugin-dialog';
import { isTauri, neteaseApi, playlistImportApi, qqApi, writeTextFileNative } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { CrossPlaylist, SmartPlaylistRule, Track } from '../../types/music';
import { buildM3u8Content, evaluateSmartPlaylist } from '../../utils/smartPlaylists';
import { formatMs } from '../PlayerBar';
import { TrackTable } from '../TrackTable';
import { AiPlaylistModal } from '../playlists/AiPlaylistModal';
import { FilterPlaylistIcon } from '../icons/CustomIcons';

const SOURCE_LABELS: Record<string, string> = {
  local: '本地',
  netease: '网易云',
  qq: 'QQ 音乐',
  apple: 'Apple',
  lx: '跨源',
};

export const CrossPlaylistsView: React.FC = () => {
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const smartPlaylists = usePlayerStore((s) => s.smartPlaylists);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const neteasePlaylists = usePlayerStore((s) => s.neteasePlaylists);
  const qqPlaylists = usePlayerStore((s) => s.qqPlaylists);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const addSmartPlaylist = usePlayerStore((s) => s.addSmartPlaylist);
  const deleteSmartPlaylist = usePlayerStore((s) => s.deleteSmartPlaylist);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const recentTracks = usePlayerStore((s) => s.recentTracks);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const listeningStats = usePlayerStore((s) => s.listeningStats);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const createLocalPlaylist = usePlayerStore((s) => s.createLocalPlaylist);
  const importCrossPlaylist = usePlayerStore((s) => s.importCrossPlaylist);
  const removeTrackFromLocalPlaylist = usePlayerStore((s) => s.removeTrackFromLocalPlaylist);
  const renameLocalPlaylist = usePlayerStore((s) => s.renameLocalPlaylist);
  const deleteLocalPlaylist = usePlayerStore((s) => s.deleteLocalPlaylist);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
  const showToast = usePlayerStore((s) => s.showToast);

  const [categoryTab, setCategoryTab] = useState<'primary' | 'cross' | 'aggregate'>('cross');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedSmartId, setSelectedSmartId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importName, setImportName] = useState('');
  const [importing, setImporting] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');

  const [smartCreating, setSmartCreating] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [spName, setSpName] = useState('');
  const [spSource, setSpSource] = useState<'all' | 'local' | 'liked'>('all');
  const [spLossless, setSpLossless] = useState(false);
  const [spArtist, setSpArtist] = useState('');
  const [spMinPlay, setSpMinPlay] = useState('');
  const [spNotDays, setSpNotDays] = useState('');

  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');

  const smartEvaluated = useMemo(() => {
    const map = new Map<string, Track[]>();
    for (const r of smartPlaylists) {
      map.set(
        r.id,
        evaluateSmartPlaylist(r, {
          localTracks,
          recentTracks,
          localPlaylists,
          likedTrackIds,
          listeningStats,
        })
      );
    }
    return map;
  }, [smartPlaylists, localTracks, recentTracks, localPlaylists, likedTrackIds, listeningStats]);

  const selectedSmartRule: SmartPlaylistRule | null = useMemo(
    () => smartPlaylists.find((r) => r.id === selectedSmartId) || null,
    [smartPlaylists, selectedSmartId]
  );

  const handleExportM3u8 = async (name: string, tracks: Track[]) => {
    const content = buildM3u8Content(name, tracks);
    if (!isTauri()) {
      const blob = new Blob([content], { type: 'audio/x-mpegurl;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${name}.m3u8`;
      a.click();
      return;
    }
    try {
      const target = await save({
        title: '导出 M3U8 歌单',
        defaultPath: `${name.replace(/[<>:"/\\|?*]/g, '_')}.m3u8`,
        filters: [{ name: 'M3U8 播放列表', extensions: ['m3u8'] }],
      });
      if (!target) return;
      await writeTextFileNative(target, content);
      showToast(`已导出歌单：${name}.m3u8`);
    } catch (err: any) {
      showToast(err?.message || '导出失败');
    }
  };

  const handleCreateSmart = () => {
    const trimmed = spName.trim();
    if (!trimmed) {
      showToast('请输入规则歌单名称');
      return;
    }
    const rule: SmartPlaylistRule = {
      id: `sp_${Date.now()}`,
      name: trimmed,
      preset: 'custom',
      sourceFilter: spSource,
      losslessOnly: spLossless || undefined,
      artistContains: spArtist.trim() || undefined,
      minPlayCount: Number(spMinPlay) > 0 ? Number(spMinPlay) : undefined,
      notPlayedDays: Number(spNotDays) > 0 ? Number(spNotDays) : undefined,
    };
    addSmartPlaylist(rule);
    setSpName('');
    setSpArtist('');
    setSpMinPlay('');
    setSpNotDays('');
    setSpLossless(false);
    setSmartCreating(false);
    setSelectedSmartId(rule.id);
    showToast(`已创建规则歌单「${trimmed}」`);
  };

  const selectedPlaylist: CrossPlaylist | null = useMemo(
    () => localPlaylists.find((p) => p.id === selectedId) || null,
    [localPlaylists, selectedId]
  );

  const handleImport = async () => {
    const raw = importInput.trim();
    if (!raw) {
      showToast('请粘贴歌单链接、分享文案或歌曲列表');
      return;
    }
    setImporting(true);
    try {
      const res = await playlistImportApi.importPlaylist(raw, importName.trim() || undefined);
      const saved = importCrossPlaylist({
        name: res.name,
        tracks: res.tracks,
        coverUrl: res.coverUrl,
        description: res.description,
        sourcePlatform: res.platformLabel,
        sourceUrl: res.sourceUrl,
      });
      setImportInput('');
      setImportName('');
      setImportOpen(false);
      setSelectedId(saved.id);
      showToast(`已导入「${saved.name}」（${saved.tracks.length} 首）`);
    } catch (err: any) {
      showToast(err?.message || '歌单导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleResync = async (pl: CrossPlaylist) => {
    if (!pl.sourceUrl) return;
    setSyncing(true);
    try {
      const res = await playlistImportApi.importPlaylist(pl.sourceUrl, pl.name);
      importCrossPlaylist({
        name: pl.name,
        tracks: res.tracks,
        coverUrl: res.coverUrl || pl.coverUrl,
        description: res.description || pl.description,
        sourcePlatform: res.platformLabel || pl.sourcePlatform,
        sourceUrl: pl.sourceUrl,
      });
      showToast(`已重新同步「${pl.name}」（${res.tracks.length} 首）`);
    } catch (err: any) {
      showToast(err?.message || '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleCreate = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    createLocalPlaylist(trimmed);
    setNewName('');
    setCreating(false);
    showToast(`已创建跨源歌单「${trimmed}」`);
  };

  const handlePlayTrack = (tracks: Track[], idx: number) => {
    const target = tracks[idx];
    if (target) audioEngine.playTrack(target, tracks);
  };

  if (selectedSmartRule) {
    const matchedTracks = smartEvaluated.get(selectedSmartRule.id) || [];
    return (
      <div className="win-page">
        <div style={{ marginBottom: 14, display: 'flex', alignItems: 'center', gap: 10 }}>
          <Button
            appearance="subtle"
            size="small"
            icon={<ChevronLeft20Regular />}
            onClick={() => setSelectedSmartId(null)}
          >
            返回歌单
          </Button>
        </div>

        <div className="win-card" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <FilterPlaylistIcon style={{ color: 'var(--win-accent)' }} />
              <h2 style={{ margin: 0, fontSize: 22 }}>{selectedSmartRule.name}</h2>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)', marginTop: 4 }}>
              规则歌单 · 当前实时匹配 {matchedTracks.length} 首歌曲
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {matchedTracks.length > 0 && (
              <>
                <Button
                  appearance="primary"
                  size="small"
                  icon={<ArrowRepeatAll20Regular />}
                  onClick={() => handlePlayTrack(matchedTracks, 0)}
                >
                  播放全部
                </Button>
                <Button
                  appearance="secondary"
                  size="small"
                  icon={<ArrowExportUp20Regular />}
                  onClick={() => handleExportM3u8(selectedSmartRule.name, matchedTracks)}
                >
                  导出 M3U8
                </Button>
              </>
            )}
            <Button
              appearance="subtle"
              size="small"
              icon={<Delete20Regular />}
              onClick={() => {
                deleteSmartPlaylist(selectedSmartRule.id);
                setSelectedSmartId(null);
                showToast(`已删除智能歌单「${selectedSmartRule.name}」`);
              }}
            >
              删除规则
            </Button>
          </div>
        </div>

        <TrackTable tracks={matchedTracks} emptyText="暂无符合该规则的歌曲，听歌或扫描本地库后会自动更新" />
      </div>
    );
  }

  if (selectedPlaylist) {
    const isPinned = pinnedPlaylists.some(
      (p) => p.source === 'local' && p.id === selectedPlaylist.id
    );
    const cover = selectedPlaylist.coverUrl || selectedPlaylist.tracks[0]?.coverUrl || '';
    const totalDurText = (() => {
      const totalSec = Math.floor(
        selectedPlaylist.tracks.reduce((acc, s) => acc + (s.durationMs || 0), 0) / 1000
      );
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const sec = totalSec % 60;
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${pad(h)}:${pad(m)}:${pad(sec)}`;
    })();
    const pillBtnStyle: React.CSSProperties = {
      height: 36,
      padding: '0 14px',
      borderRadius: 999,
      border: '1px solid var(--win-stroke-strong)',
      background: 'var(--win-nav-hover)',
      color: 'var(--win-text-primary)',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      fontSize: 13,
      fontWeight: 500,
      cursor: 'pointer',
    };

    return (
      <div className="win-page">
        <div style={{ marginBottom: 14 }}>
          <Button
            appearance="subtle"
            size="small"
            icon={<ChevronLeft20Regular />}
            onClick={() => {
              setSelectedId(null);
              setRenaming(false);
            }}
          >
            返回跨源歌单
          </Button>
        </div>

        <div className="win-detail-hero win-playlist-hero">
          {cover && (
            <div
              className="win-detail-hero-bg"
              style={{ backgroundImage: `url("${cover}")` }}
            />
          )}

          <div className="win-playlist-hero-content">
            <div className="win-playlist-hero-cover">
              {cover ? (
                <img
                  src={cover}
                  alt={selectedPlaylist.name}
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <MusicNote220Regular style={{ fontSize: 44, opacity: 0.5 }} />
              )}
            </div>

            <div className="win-playlist-hero-info">
              {renaming ? (
                <div className="win-playlist-hero-rename">
                  <Input
                    size="small"
                    value={renameText}
                    onChange={(_, d) => setRenameText(d.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        renameLocalPlaylist(selectedPlaylist.id, renameText);
                        setRenaming(false);
                      }
                    }}
                  />
                  <Button
                    appearance="primary"
                    size="small"
                    onClick={() => {
                      renameLocalPlaylist(selectedPlaylist.id, renameText);
                      setRenaming(false);
                    }}
                  >
                    保存
                  </Button>
                  <Button appearance="subtle" size="small" onClick={() => setRenaming(false)}>
                    取消
                  </Button>
                </div>
              ) : (
                <h2 className="win-playlist-hero-title">
                  {selectedPlaylist.name}
                </h2>
              )}

              <div className="win-detail-hero-sub win-playlist-hero-subtitle">
                {selectedPlaylist.sourcePlatform || 'Melo 跨源歌单'}
              </div>

              <div className="win-playlist-hero-stats">
                <div className="win-playlist-hero-stat">
                  <div className="win-playlist-hero-stat-value">
                    {selectedPlaylist.tracks.length}
                  </div>
                  <div className="win-detail-hero-label">歌曲</div>
                </div>
                <div className="win-playlist-hero-stat">
                  <div className="win-playlist-hero-stat-value">
                    {totalDurText}
                  </div>
                  <div className="win-detail-hero-label">时长</div>
                </div>
                <div className="win-playlist-hero-stat">
                  <div className="win-playlist-hero-stat-value">
                    {selectedPlaylist.sourcePlatform || '跨源'}
                  </div>
                  <div className="win-detail-hero-label">来源</div>
                </div>
              </div>

              <div className="win-playlist-hero-actions">
                <button
                  style={pillBtnStyle}
                  disabled={selectedPlaylist.tracks.length === 0}
                  onClick={() => {
                    setPlayMode('loop');
                    handlePlayTrack(selectedPlaylist.tracks, 0);
                  }}
                >
                  <ArrowRepeatAll20Regular />
                  <span>列表循环</span>
                </button>
                <button
                  style={{ ...pillBtnStyle, width: 38, padding: 0 }}
                  disabled={selectedPlaylist.tracks.length === 0}
                  title="顺序播放"
                  onClick={() => {
                    setPlayMode('sequence');
                    handlePlayTrack(selectedPlaylist.tracks, 0);
                  }}
                >
                  <ArrowSortDownLines20Regular />
                </button>
                <button
                  style={{ ...pillBtnStyle, width: 38, padding: 0 }}
                  disabled={selectedPlaylist.tracks.length === 0}
                  title="智能随机播放"
                  onClick={() => {
                    setPlayMode('shuffle');
                    const rand = Math.floor(Math.random() * selectedPlaylist.tracks.length);
                    handlePlayTrack(selectedPlaylist.tracks, rand);
                  }}
                >
                  <ArrowShuffle20Regular />
                </button>
                <button
                  style={pillBtnStyle}
                  onClick={() => {
                    const pinned = togglePinPlaylist({
                      id: selectedPlaylist.id,
                      name: selectedPlaylist.name,
                      coverUrl: cover,
                      source: 'local',
                    });
                    showToast(pinned ? '已固定到侧栏' : '已取消固定');
                  }}
                >
                  {isPinned ? <Pin20Filled /> : <Pin20Regular />}
                  <span>{isPinned ? '已固定' : '固定到侧栏'}</span>
                </button>
                {selectedPlaylist.sourceUrl && (
                  <button
                    style={pillBtnStyle}
                    disabled={syncing}
                    onClick={() => handleResync(selectedPlaylist)}
                  >
                    {syncing ? <Spinner size="tiny" /> : <ArrowSync20Regular />}
                    <span>同步</span>
                  </button>
                )}
                <button
                  style={pillBtnStyle}
                  disabled={selectedPlaylist.tracks.length === 0}
                  title="导出 M3U8 歌单文件"
                  onClick={() => handleExportM3u8(selectedPlaylist.name, selectedPlaylist.tracks)}
                >
                  <ArrowExportUp20Regular />
                  <span>导出 M3U8</span>
                </button>
                <button
                  style={{ ...pillBtnStyle, width: 38, padding: 0 }}
                  title="重命名"
                  onClick={() => {
                    setRenameText(selectedPlaylist.name);
                    setRenaming(true);
                  }}
                >
                  <Edit20Regular />
                </button>
                <button
                  style={{ ...pillBtnStyle, width: 38, padding: 0 }}
                  title="删除歌单"
                  onClick={() => {
                    deleteLocalPlaylist(selectedPlaylist.id);
                    setSelectedId(null);
                    showToast(`已删除「${selectedPlaylist.name}」`);
                  }}
                >
                  <Delete20Regular />
                </button>
              </div>
            </div>
          </div>
        </div>

        {selectedPlaylist.tracks.length === 0 ? (
          <div className="win-card" style={{ textAlign: 'center', padding: 36, opacity: 0.72 }}>
            歌单里还没有歌曲，可以在任意页面右键歌曲添加到这里。
          </div>
        ) : (
          <div className="win-track-list">
            {selectedPlaylist.tracks.map((track, idx) => {
              const active = currentTrack?.id === track.id;
              return (
                <div
                  key={`${track.id}_${idx}`}
                  className={`win-track-row ${active ? 'active' : ''}`}
                  onDoubleClick={() => handlePlayTrack(selectedPlaylist.tracks, idx)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openContextMenu(e.clientX, e.clientY, track, selectedPlaylist.tracks);
                  }}
                >
                  <span className="win-track-index">{idx + 1}</span>
                  <div
                    className="win-track-cover"
                    onClick={() => handlePlayTrack(selectedPlaylist.tracks, idx)}
                  >
                    {track.coverUrl ? (
                      <img src={track.coverUrl} alt="" loading="lazy" />
                    ) : (
                      <MusicNote220Regular />
                    )}
                  </div>
                  <div
                    className="win-track-main"
                    onClick={() => handlePlayTrack(selectedPlaylist.tracks, idx)}
                  >
                    <div className="win-track-title win-ellipsis">{track.title}</div>
                    <div className="win-track-sub win-ellipsis">
                      {track.artist}
                      {track.album ? ` · ${track.album}` : ''}
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: 11,
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: 'var(--win-surface-2)',
                      color: 'var(--win-text-secondary)',
                      flexShrink: 0,
                    }}
                  >
                    {SOURCE_LABELS[track.source] || track.source}
                  </span>
                  <span className="win-track-dur">{formatMs(track.durationMs)}</span>
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<Delete20Regular />}
                    title="从歌单移出"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeTrackFromLocalPlaylist(selectedPlaylist.id, track.id);
                    }}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  const primarySourcePlaylists = useMemo(() => {
    if (primarySource === 'netease') return neteasePlaylists;
    if (primarySource === 'qq') return qqPlaylists;
    return neteasePlaylists.length > 0 ? neteasePlaylists : qqPlaylists;
  }, [primarySource, neteasePlaylists, qqPlaylists]);

  const primarySourceLabel =
    primarySource === 'netease'
      ? '网易云音乐'
      : primarySource === 'qq'
      ? 'QQ 音乐'
      : primarySource === 'apple'
      ? 'Apple Music'
      : '本地音乐';

  const handleQuickPlayPrimary = async (
    e: React.MouseEvent,
    pl: { id: string; source: string; name: string }
  ) => {
    e.stopPropagation();
    try {
      const data =
        pl.source === 'qq'
          ? await qqApi.playlistTracks(pl.id)
          : await neteaseApi.playlistTracks(pl.id);
      if (data.songs?.length) {
        await audioEngine.playTrack(data.songs[0], data.songs);
      } else {
        showToast('歌单暂无可播放曲目');
      }
    } catch {
      showToast('歌单曲目加载失败');
    }
  };

  return (
    <div className="win-page" style={{ paddingBottom: 24 }}>
      <div className="win-page-header" style={{ marginBottom: 14 }}>
        <div>
          <h1 className="win-page-title">我的歌单</h1>
          <div className="win-page-subtitle">
            主源歌单 {primarySourcePlaylists.length} · 跨源歌单 {localPlaylists.length} · 聚合歌单 {smartPlaylists.length}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="win-btn-primary"
            onClick={() => {
              setCategoryTab('cross');
              setImportOpen((v) => !v);
              setCreating(false);
              setSmartCreating(false);
            }}
          >
            <ArrowDownload16Regular />
            <span>导入平台歌单</span>
          </button>

          <button
            type="button"
            className="win-btn-subtle"
            onClick={() => {
              setCategoryTab('cross');
              setCreating((v) => !v);
              setImportOpen(false);
              setSmartCreating(false);
            }}
          >
            <Add16Regular />
            <span>新建歌单</span>
          </button>

          <button
            type="button"
            className="win-btn-subtle"
            onClick={() => {
              setCategoryTab('aggregate');
              setSmartCreating((v) => !v);
              setImportOpen(false);
              setCreating(false);
            }}
          >
            <FilterPlaylistIcon width={15} height={15} strokeWidth={1.6} />
            <span>新建聚合规则</span>
          </button>

          <button
            type="button"
            className="win-btn-subtle"
            onClick={() => setAiModalOpen(true)}
          >
            <Sparkle16Regular />
            <span>AI 建单</span>
          </button>
        </div>
      </div>

      {/* WinUI 3 Three-Category Switcher */}
      <div style={{ marginBottom: 18 }}>
        <div className="win-pl-tabs" role="tablist" aria-label="歌单分类">
          {(
            [
              { id: 'primary', label: '主源歌单', count: primarySourcePlaylists.length },
              { id: 'cross', label: '跨源歌单', count: localPlaylists.length },
              { id: 'aggregate', label: '聚合歌单', count: smartPlaylists.length },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={categoryTab === t.id}
              className={`win-pl-tab-btn ${categoryTab === t.id ? 'active' : ''}`}
              onClick={() => setCategoryTab(t.id)}
            >
              <span>{t.label}</span>
              <span className="win-pl-tab-count">{t.count}</span>
            </button>
          ))}
        </div>
      </div>

      <AiPlaylistModal
        open={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        onCreated={(plId) => setSelectedId(plId)}
      />

      {smartCreating && (
        <div className="win-card" style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>创建规则歌单（按条件自动更新）</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
            <Input
              placeholder="规则名称（如：林俊杰无损合集）"
              value={spName}
              onChange={(_, d) => setSpName(d.value)}
            />
            <Dropdown
              value={spSource === 'local' ? '仅本地曲库' : spSource === 'liked' ? '仅我的收藏' : '全部曲库与听歌记录'}
              selectedOptions={[spSource]}
              onOptionSelect={(_, d) => setSpSource((d.optionValue as 'all' | 'local' | 'liked') || 'all')}
            >
              <Option value="all">全部曲库与听歌记录</Option>
              <Option value="local">仅本地曲库</Option>
              <Option value="liked">仅我的收藏</Option>
            </Dropdown>
            <Input
              placeholder="包含歌手关键词（可选）"
              value={spArtist}
              onChange={(_, d) => setSpArtist(d.value)}
            />
            <Input
              placeholder="最少播放次数（可选，如 3）"
              value={spMinPlay}
              onChange={(_, d) => setSpMinPlay(d.value)}
            />
            <Input
              placeholder="超过 N 天未播（可选，如 30）"
              value={spNotDays}
              onChange={(_, d) => setSpNotDays(d.value)}
            />
            <Checkbox
              checked={spLossless}
              label="仅包含无损音频 (FLAC / WAV / Hi-Res)"
              onChange={(_, d) => setSpLossless(Boolean(d.checked))}
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button appearance="primary" size="small" onClick={handleCreateSmart}>
              创建规则
            </Button>
            <Button appearance="subtle" size="small" onClick={() => setSmartCreating(false)}>
              取消
            </Button>
          </div>
        </div>
      )}

      {importOpen && (
        <div className="win-card" style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>导入其他平台歌单</div>
          <Textarea
            placeholder="粘贴网易云、QQ 音乐、酷狗、酷我、Apple Music 的歌单链接或分享文案；也可以直接粘贴多行「歌名 - 歌手」文本"
            rows={3}
            value={importInput}
            onChange={(_, d) => setImportInput(d.value)}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input
              placeholder="自定义歌单名（留空自动读取原名）"
              value={importName}
              onChange={(_, d) => setImportName(d.value)}
              style={{ flex: 1, minWidth: 200 }}
            />
            <Button
              appearance="primary"
              disabled={importing}
              icon={importing ? <Spinner size="tiny" /> : <ArrowDownload20Regular />}
              onClick={handleImport}
            >
              {importing ? '正在解析…' : '解析并导入'}
            </Button>
            <Button appearance="subtle" onClick={() => setImportOpen(false)}>
              取消
            </Button>
          </div>
        </div>
      )}

      {creating && (
        <div className="win-card" style={{ marginBottom: 16, display: 'flex', gap: 8, alignItems: 'center' }}>
          <Input
            placeholder="输入跨源歌单名称"
            value={newName}
            onChange={(_, d) => setNewName(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
            style={{ flex: 1 }}
          />
          <Button appearance="primary" onClick={handleCreate}>
            创建
          </Button>
          <Button appearance="subtle" onClick={() => setCreating(false)}>
            取消
          </Button>
        </div>
      )}

      {/* Category 1: Primary Source Playlists */}
      {categoryTab === 'primary' && (
        primarySourcePlaylists.length === 0 ? (
          <div className="win-card" style={{ textAlign: 'center', padding: 44 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>
              暂无{primarySourceLabel}歌单
            </div>
            <div style={{ fontSize: 13, color: 'var(--win-text-secondary)', marginBottom: 16 }}>
              登录后会自动同步主音源歌单，侧边栏支持按住拖动自由排序。
            </div>
            <Button
              appearance="primary"
              onClick={() =>
                setActiveTab(primarySource === 'qq' ? 'qq' : primarySource === 'apple' ? 'apple' : 'netease')
              }
            >
              前往{primarySourceLabel}
            </Button>
          </div>
        ) : (
          <div className="win-grid-cards">
            {primarySourcePlaylists.map((pl) => {
              const pinned = pinnedPlaylists.some((p) => p.id === pl.id && p.source === pl.source);
              return (
                <div
                  key={`${pl.source}_${pl.id}`}
                  className="home-pl-card"
                  style={{ width: 'auto', position: 'relative' }}
                  onClick={() =>
                    openDetail({
                      type: 'playlist',
                      id: pl.id,
                      name: pl.name,
                      coverUrl: pl.coverUrl,
                      source: pl.source === 'qq' ? 'qq' : 'netease',
                    })
                  }
                >
                  <div className="home-pl-cover-wrap">
                    {pl.coverUrl ? (
                      <img src={pl.coverUrl} alt={pl.name} loading="lazy" decoding="async" />
                    ) : (
                      <div
                        style={{
                          width: '100%',
                          height: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--win-surface-2)',
                        }}
                      >
                        <MusicNote220Regular style={{ fontSize: 34, opacity: 0.45 }} />
                      </div>
                    )}
                    <button
                      type="button"
                      className="win-card-pin-btn"
                      style={{ top: 8, right: 8, opacity: pinned ? 1 : undefined }}
                      title={pinned ? '已固定在侧边栏' : '固定到侧边栏'}
                      onClick={(e) => {
                        e.stopPropagation();
                        const nowPinned = togglePinPlaylist({
                          id: pl.id,
                          name: pl.name,
                          coverUrl: pl.coverUrl,
                          source: pl.source === 'qq' ? 'qq' : 'netease',
                        });
                        showToast(nowPinned ? `已固定「${pl.name}」` : `已取消固定「${pl.name}」`);
                      }}
                    >
                      {pinned ? <Pin20Filled style={{ width: 14, height: 14 }} /> : <Pin20Regular style={{ width: 14, height: 14 }} />}
                    </button>
                    <button
                      type="button"
                      className="home-pl-play-btn"
                      title="播放歌单"
                      onClick={(e) => handleQuickPlayPrimary(e, pl)}
                    >
                      <Play16Filled />
                    </button>
                  </div>
                  <div className="win-playlist-name">{pl.name}</div>
                  <div className="win-playlist-meta">
                    {pl.trackCount ? `${pl.trackCount} 首` : pl.creator || primarySourceLabel}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* Category 3: Aggregate / Smart Dynamic Playlists */}
      {categoryTab === 'aggregate' && (
        smartPlaylists.length === 0 ? (
          <div className="win-card" style={{ textAlign: 'center', padding: 44 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>还没有聚合歌单</div>
            <div style={{ fontSize: 13, color: 'var(--win-text-secondary)', marginBottom: 16 }}>
              按无损音质、播放次数、未播天数或歌手关键词自动聚合生成动态歌单。
            </div>
            <Button appearance="primary" onClick={() => setSmartCreating(true)}>
              创建聚合规则
            </Button>
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(248px, 1fr))',
              gap: 14,
            }}
          >
            {smartPlaylists.map((rule) => {
              const matched = smartEvaluated.get(rule.id) || [];
              const tags: string[] = [];
              if (rule.losslessOnly) tags.push('无损音质');
              if (rule.sourceFilter === 'local') tags.push('仅本地');
              else if (rule.sourceFilter === 'liked') tags.push('仅收藏');
              if (rule.artistContains) tags.push(`歌手：${rule.artistContains}`);
              if (rule.minPlayCount) tags.push(`≥ ${rule.minPlayCount} 次播放`);
              if (rule.notPlayedDays) tags.push(`${rule.notPlayedDays} 天未播`);
              if (tags.length === 0) tags.push('自动聚合');
              return (
                <div
                  key={rule.id}
                  className="win-agg-card"
                  onClick={() => setSelectedSmartId(rule.id)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div className="win-agg-icon-box">
                      <FilterPlaylistIcon width={20} height={20} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="win-ellipsis" style={{ fontWeight: 600, fontSize: 14.5 }}>
                        {rule.name}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 2 }}>
                        自动匹配 {matched.length} 首
                      </div>
                    </div>
                    {matched.length > 0 && (
                      <button
                        type="button"
                        className="win-btn-subtle"
                        style={{ width: 32, height: 32, padding: 0, borderRadius: '50%' }}
                        title="播放全部"
                        onClick={(e) => {
                          e.stopPropagation();
                          audioEngine.playTrack(matched[0], matched);
                        }}
                      >
                        <Play16Filled />
                      </button>
                    )}
                  </div>
                  <div className="win-wiki-tags">
                    {tags.map((tg) => (
                      <span key={tg} className="win-wiki-tag" style={{ fontSize: 11 }}>
                        {tg}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* Category 2: Cross-Source Playlists */}
      {categoryTab === 'cross' && (
        localPlaylists.length === 0 ? (
          <div className="win-card" style={{ textAlign: 'center', padding: 44 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>还没有跨源歌单</div>
            <div style={{ fontSize: 13, color: 'var(--win-text-secondary)', marginBottom: 16 }}>
              支持把网易云、QQ 音乐、酷狗、酷我、Apple Music 歌单一键导进来，也能混合收藏本地和各平台歌曲。
            </div>
            <Button
              appearance="primary"
              icon={<ArrowDownload20Regular />}
              onClick={() => setImportOpen(true)}
            >
              导入第一个歌单
            </Button>
          </div>
        ) : (
          <div className="win-grid-cards">
            {localPlaylists.map((pl) => {
              const cover = pl.coverUrl || pl.tracks[0]?.coverUrl || '';
              return (
                <div
                  key={pl.id}
                  className="home-pl-card"
                  style={{ width: 'auto' }}
                  onClick={() => setSelectedId(pl.id)}
                >
                  <div className="home-pl-cover-wrap">
                    {cover ? (
                      <img src={cover} alt={pl.name} loading="lazy" decoding="async" />
                    ) : (
                      <div
                        style={{
                          width: '100%',
                          height: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--win-surface-2)',
                        }}
                      >
                        <MusicNote220Regular style={{ fontSize: 34, opacity: 0.45 }} />
                      </div>
                    )}
                    {pl.sourcePlatform && (
                      <span
                        className="home-pl-playcount"
                        style={{ right: 'auto', left: 8 }}
                      >
                        {pl.sourcePlatform}
                      </span>
                    )}
                    {pl.tracks.length > 0 && (
                      <button
                        type="button"
                        className="home-pl-play-btn"
                        title="播放歌单"
                        onClick={(e) => {
                          e.stopPropagation();
                          audioEngine.playTrack(pl.tracks[0], pl.tracks);
                        }}
                      >
                        <Play16Filled />
                      </button>
                    )}
                  </div>
                  <div className="win-playlist-name">{pl.name}</div>
                  <div className="win-playlist-meta">{pl.tracks.length} 首</div>
                </div>
              );
            })}
          </div>
        )
      )}
    </div>
  );
};
