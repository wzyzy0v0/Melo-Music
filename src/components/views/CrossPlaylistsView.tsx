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
  Sparkle16Regular,
} from '@fluentui/react-icons';
import { save } from '@tauri-apps/plugin-dialog';
import { isTauri, playlistImportApi, writeTextFileNative } from '../../services/api';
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

        <div className="win-detail-hero">
          {cover && (
            <div
              className="win-detail-hero-bg"
              style={{ backgroundImage: `url("${cover}")` }}
            />
          )}

          <div
            style={{
              position: 'relative',
              zIndex: 1,
              display: 'flex',
              gap: 24,
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <div
              style={{
                width: 156,
                height: 156,
                borderRadius: 12,
                overflow: 'hidden',
                background: 'var(--win-nav-active)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
              }}
            >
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

            <div style={{ flex: 1, minWidth: 240 }}>
              {renaming ? (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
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
                <h2 className="win-ellipsis" style={{ margin: '0 0 6px', fontSize: 26 }}>
                  {selectedPlaylist.name}
                </h2>
              )}

              <div className="win-detail-hero-sub" style={{ fontSize: 13, marginBottom: 14 }}>
                {selectedPlaylist.sourcePlatform || 'Melo 跨源歌单'}
              </div>

              <div style={{ display: 'flex', gap: 28, marginBottom: 16 }}>
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700 }}>{selectedPlaylist.tracks.length}</div>
                  <div className="win-detail-hero-label">歌曲</div>
                </div>
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                    {totalDurText}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.58)', marginTop: 2 }}>时长</div>
                </div>
                <div>
                  <div style={{ fontSize: 17, fontWeight: 700 }}>
                    {selectedPlaylist.sourcePlatform || '跨源'}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.58)', marginTop: 2 }}>来源</div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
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

  return (
    <div className="win-page">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 16,
          flexWrap: 'wrap',
        }}
      >
        <h2 style={{ margin: 0, fontSize: 22 }}>跨源歌单</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => {
              setImportOpen((v) => !v);
              setCreating(false);
              setSmartCreating(false);
            }}
            style={{
              height: 34,
              padding: '0 14px',
              borderRadius: 999,
              border: 'none',
              background: 'var(--win-accent)',
              color: '#fff',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0, 120, 212, 0.24)',
            }}
          >
            <ArrowDownload16Regular />
            <span>导入平台歌单</span>
          </button>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: 3,
              borderRadius: 999,
              background: 'var(--win-card-bg)',
              border: '1px solid var(--win-stroke)',
              gap: 2,
            }}
          >
            {(
              [
                {
                  key: 'create',
                  label: '新建歌单',
                  active: creating,
                  icon: <Add16Regular />,
                  onClick: () => {
                    setCreating((v) => !v);
                    setImportOpen(false);
                    setSmartCreating(false);
                  },
                },
                {
                  key: 'smart',
                  label: '规则歌单',
                  active: smartCreating,
                  icon: <FilterPlaylistIcon width={15} height={15} strokeWidth={1.6} />,
                  onClick: () => {
                    setSmartCreating((v) => !v);
                    setImportOpen(false);
                    setCreating(false);
                  },
                },
                {
                  key: 'ai',
                  label: 'AI 建单',
                  active: aiModalOpen,
                  icon: <Sparkle16Regular />,
                  onClick: () => setAiModalOpen(true),
                },
              ] as const
            ).map((btn) => (
              <button
                key={btn.key}
                type="button"
                onClick={btn.onClick}
                style={{
                  height: 28,
                  padding: '0 12px',
                  borderRadius: 999,
                  border: 'none',
                  background: btn.active ? 'var(--win-nav-active)' : 'transparent',
                  color: btn.active ? 'var(--win-accent)' : 'var(--win-text-primary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12.5,
                  fontWeight: btn.active ? 600 : 500,
                  cursor: 'pointer',
                  transition: 'background 140ms ease, color 140ms ease',
                }}
              >
                <span style={{ display: 'inline-flex', opacity: btn.active ? 1 : 0.78 }}>{btn.icon}</span>
                <span>{btn.label}</span>
              </button>
            ))}
          </div>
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

      {smartPlaylists.length > 0 && (
        <div style={{ marginBottom: 22 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--win-text-secondary)', marginBottom: 10 }}>
            规则歌单（随曲库与听歌记录自动更新）
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
              gap: 10,
            }}
          >
            {smartPlaylists.map((rule) => {
              const count = (smartEvaluated.get(rule.id) || []).length;
              return (
                <div
                  key={rule.id}
                  className="win-card"
                  style={{
                    padding: '12px 14px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                  onClick={() => setSelectedSmartId(rule.id)}
                >
                  <div
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 10,
                      background: 'rgba(96, 205, 255, 0.14)',
                      color: 'var(--win-accent)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <FilterPlaylistIcon />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="win-ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {rule.name}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 2 }}>
                      自动匹配 {count} 首
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {localPlaylists.length === 0 ? (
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
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(176px, 1fr))',
            gap: 14,
          }}
        >
          {localPlaylists.map((pl) => {
            const cover = pl.coverUrl || pl.tracks[0]?.coverUrl || '';
            return (
              <div
                key={pl.id}
                className="win-card"
                style={{ padding: 10, cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 8 }}
                onClick={() => setSelectedId(pl.id)}
              >
                <div
                  style={{
                    width: '100%',
                    aspectRatio: '1 / 1',
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: 'var(--win-surface-2)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    position: 'relative',
                  }}
                >
                  {cover ? (
                    <img
                      src={cover}
                      alt={pl.name}
                      loading="lazy"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <MusicNote220Regular style={{ fontSize: 34, opacity: 0.45 }} />
                  )}
                  {pl.sourcePlatform && (
                    <span
                      style={{
                        position: 'absolute',
                        left: 6,
                        top: 6,
                        fontSize: 10.5,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'rgba(0,0,0,0.62)',
                        color: '#fff',
                        backdropFilter: 'blur(6px)',
                      }}
                    >
                      {pl.sourcePlatform}
                    </span>
                  )}
                </div>
                <div className="win-ellipsis" style={{ fontWeight: 600, fontSize: 13.5 }}>
                  {pl.name}
                </div>
                <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>
                  {pl.tracks.length} 首
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
