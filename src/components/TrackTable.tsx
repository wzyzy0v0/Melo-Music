import React, { useMemo, useState } from 'react';
import { Button, Checkbox, Dropdown, Input, Option } from '@fluentui/react-components';
import {
  AddSquareMultiple16Regular,
  ArrowDownload16Regular,
  CheckmarkCircle16Regular,
  Delete16Regular,
  FolderOpen16Regular,
  Heart16Filled,
  Heart16Regular,
  MusicNote220Regular,
  Next16Regular,
  Play16Filled,
} from '@fluentui/react-icons';
import { audioEngine } from '../services/audioEngine';
import { downloadTrackToLocal, toggleLikeTrack } from '../services/trackActions';
import { usePlayerStore } from '../store/playerStore';
import { resolveQualityBadge } from '../utils/quality';
import type { Track } from '../types/music';
import { formatMs } from './PlayerBar';

interface TrackTableProps {
  tracks: Track[];
  emptyText?: string;
  onRemoveTrack?: (track: Track) => void;
  removeLabel?: string;
  onDeleteFile?: (track: Track) => void;
}

export const TrackTable: React.FC<TrackTableProps> = ({
  tracks,
  emptyText = '暂无曲目',
  onRemoveTrack,
  removeLabel,
  onDeleteFile,
}) => {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedTrackIds = usePlayerStore((s) => s.likedTrackIds);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
  const openPlaylistPicker = usePlayerStore((s) => s.openPlaylistPicker);
  const insertPlayNext = usePlayerStore((s) => s.insertPlayNext);
  const localPlaylists = usePlayerStore((s) => s.localPlaylists);
  const addTracksToLocalPlaylist = usePlayerStore((s) => s.addTracksToLocalPlaylist);
  const importCrossPlaylist = usePlayerStore((s) => s.importCrossPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [targetPlId, setTargetPlId] = useState<string>('');
  const [newPlName, setNewPlName] = useState('');

  const allSelected = useMemo(
    () => tracks.length > 0 && selectedIds.size === tracks.length,
    [tracks.length, selectedIds.size]
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(tracks.map((t) => t.id)));
    }
  };

  const handleBatchAdd = () => {
    const picked = tracks.filter((t) => selectedIds.has(t.id));
    if (picked.length === 0) {
      showToast('请先勾选至少一首歌曲');
      return;
    }
    if (targetPlId === '__new__' || localPlaylists.length === 0) {
      const name = newPlName.trim() || `跨源歌单 (${picked.length} 首)`;
      importCrossPlaylist({ name, tracks: picked });
      showToast(`已新建跨源歌单「${name}」并加入 ${picked.length} 首歌曲`);
      setNewPlName('');
      setSelectMode(false);
      setSelectedIds(new Set());
      return;
    }
    const pid = targetPlId || localPlaylists[0]?.id;
    if (!pid) return;
    const pl = localPlaylists.find((p) => p.id === pid);
    const added = addTracksToLocalPlaylist(pid, picked);
    showToast(`已添加 ${added} 首到「${pl?.name || '跨源歌单'}」`);
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  if (tracks.length === 0) {
    return (
      <div
        className="win-card"
        style={{
          textAlign: 'center',
          padding: '40px 20px',
          color: 'var(--win-text-secondary)',
        }}
      >
        {emptyText}
      </div>
    );
  }

  return (
    <div className="win-track-list">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 8,
          flexWrap: 'wrap',
        }}
      >
        {!selectMode ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
            <Button
              appearance="subtle"
              size="small"
              icon={<CheckmarkCircle16Regular />}
              onClick={() => {
                setSelectMode(true);
                setSelectedIds(new Set());
                if (!targetPlId && localPlaylists[0]) setTargetPlId(localPlaylists[0].id);
              }}
            >
              批量多选
            </Button>
          </div>
        ) : (
          <div
            className="win-card"
            style={{
              width: '100%',
              padding: '8px 12px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <Checkbox
              checked={allSelected}
              label={`全选（已选 ${selectedIds.size} / ${tracks.length}）`}
              onChange={handleToggleAll}
            />
            <div style={{ flex: 1 }} />
            <Dropdown
              size="small"
              value={
                targetPlId === '__new__' || localPlaylists.length === 0
                  ? '+ 新建跨源歌单'
                  : localPlaylists.find((p) => p.id === (targetPlId || localPlaylists[0]?.id))
                      ?.name || '选择跨源歌单'
              }
              selectedOptions={[
                localPlaylists.length === 0 ? '__new__' : targetPlId || localPlaylists[0]?.id || '__new__',
              ]}
              onOptionSelect={(_, d) => setTargetPlId(d.optionValue || '')}
              style={{ minWidth: 165 }}
            >
              {localPlaylists.map((pl) => (
                <Option key={pl.id} value={pl.id}>
                  {pl.name}
                </Option>
              ))}
              <Option value="__new__">+ 新建跨源歌单</Option>
            </Dropdown>
            {(targetPlId === '__new__' || localPlaylists.length === 0) && (
              <Input
                size="small"
                placeholder="新歌单名称"
                value={newPlName}
                onChange={(_, d) => setNewPlName(d.value)}
                style={{ width: 140 }}
              />
            )}
            <Button
              appearance="primary"
              size="small"
              icon={<AddSquareMultiple16Regular />}
              disabled={selectedIds.size === 0}
              onClick={handleBatchAdd}
            >
              添加到跨源歌单
            </Button>
            <Button
              appearance="subtle"
              size="small"
              onClick={() => {
                setSelectMode(false);
                setSelectedIds(new Set());
              }}
            >
              完成
            </Button>
          </div>
        )}
      </div>

      {tracks.map((track, idx) => {
        const isCurrent = currentTrack?.id === track.id;
        const isLiked = likedTrackIds.includes(track.id);
        const isChecked = selectedIds.has(track.id);
        const qBadge =
          track.source === 'local'
            ? resolveQualityBadge({
                format: track.format,
                bitrateKbps: track.bitrateKbps,
                sampleRateHz: track.sampleRateHz,
                bitDepth: track.bitDepth,
                lossless: track.lossless,
              })
            : null;
        const artistList =
          track.artists && track.artists.length > 0
            ? track.artists
            : track.artist
                .split(/\s*[/、]\s*/)
                .filter(Boolean)
                .map((name) => ({ id: undefined, name }));

        return (
          <div
            key={`${track.id}_${idx}`}
            className={`win-track-row ${isCurrent ? 'playing' : ''}`}
            onClick={() =>
              selectMode ? toggleSelect(track.id) : audioEngine.playTrack(track, tracks)
            }
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const rmAction = onDeleteFile || onRemoveTrack;
              const rmLabel = onDeleteFile ? '删除本地文件（移入回收站）' : removeLabel || '从列表移除';
              openContextMenu(
                e.clientX,
                e.clientY,
                track,
                tracks,
                rmAction ? { removeLabel: rmLabel, onRemove: () => rmAction(track) } : undefined
              );
            }}
          >
            <div
              style={{
                textAlign: 'center',
                fontSize: 12.5,
                color: isCurrent ? 'var(--win-accent)' : 'var(--win-text-tertiary)',
                fontWeight: isCurrent ? 700 : 400,
              }}
              onClick={(e) => {
                if (selectMode) {
                  e.stopPropagation();
                  toggleSelect(track.id);
                }
              }}
            >
              {selectMode ? (
                <Checkbox checked={isChecked} onChange={() => toggleSelect(track.id)} />
              ) : isCurrent && isPlaying ? (
                <Play16Filled />
              ) : (
                idx + 1
              )}
            </div>

            <div className="win-track-cover">
              {track.coverUrl ? (
                <img src={track.coverUrl} alt={track.title} loading="lazy" />
              ) : (
                <MusicNote220Regular />
              )}
            </div>

            <div style={{ minWidth: 0 }}>
              <div
                className="win-ellipsis"
                style={{
                  fontSize: 13.5,
                  fontWeight: isCurrent ? 600 : 500,
                  color: isCurrent ? 'var(--win-accent)' : 'var(--win-text-primary)',
                }}
              >
                {track.title}
              </div>
              <div
                className="win-ellipsis"
                style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 1 }}
              >
                {artistList.map((ar, i) => (
                  <React.Fragment key={`${ar.name}_${i}`}>
                    {i > 0 && ' / '}
                    <span
                      className="win-link-text"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDetail({
                          type: 'artist',
                          id: ar.id,
                          name: ar.name,
                          source: track.source,
                        });
                      }}
                    >
                      {ar.name}
                    </span>
                  </React.Fragment>
                ))}
              </div>
            </div>

            <div
              className="win-ellipsis"
              style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}
            >
              {track.album ? (
                <span
                  className="win-link-text"
                  onClick={(e) => {
                    e.stopPropagation();
                    openDetail({
                      type: 'album',
                      id: track.albumId,
                      name: track.album,
                      artist: track.artist,
                      source: track.source,
                    });
                  }}
                >
                  {track.album}
                </span>
              ) : (
                '—'
              )}
            </div>

            {/* Row Quick Actions: Like, Add to Playlist, Download, Play Next */}
            <div className="win-track-actions" onClick={(e) => e.stopPropagation()}>
              <button
                className={`win-row-icon-btn ${isLiked ? 'liked' : ''}`}
                title={isLiked ? '取消收藏' : '收藏'}
                onClick={() => toggleLikeTrack(track)}
              >
                {isLiked ? <Heart16Filled /> : <Heart16Regular />}
              </button>
              <button
                className="win-row-icon-btn"
                title="添加到歌单"
                onClick={() => openPlaylistPicker(track)}
              >
                <AddSquareMultiple16Regular />
              </button>
              <button
                className="win-row-icon-btn"
                title={track.source === 'local' ? '打开文件位置' : '下载歌曲'}
                onClick={() => downloadTrackToLocal(track)}
              >
                {track.source === 'local' ? <FolderOpen16Regular /> : <ArrowDownload16Regular />}
              </button>
              <button
                className="win-row-icon-btn"
                title="下一首播放"
                onClick={() => {
                  insertPlayNext(track);
                  showToast(`已添加到下一首播放：${track.title}`);
                }}
              >
                <Next16Regular />
              </button>
              {onDeleteFile && (
                <button
                  className="win-row-icon-btn"
                  title="删除本地文件（移入回收站）"
                  style={{ color: '#d84e5a' }}
                  onClick={() => onDeleteFile(track)}
                >
                  <Delete16Regular />
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 5 }}>
              {qBadge && <span className={`q-badge ${qBadge.tier}`}>{qBadge.label}</span>}
              <span className={`win-source-tag ${track.source}`}>
                {track.source === 'local'
                  ? track.format || '本地'
                  : track.source === 'cloud'
                  ? track.format || '私有云'
                  : track.source === 'netease'
                  ? '网易云'
                  : track.source === 'qq'
                  ? 'QQ 音乐'
                  : track.source === 'apple'
                  ? 'Apple'
                  : track.lxPlatform === 'kw'
                  ? '酷我 · LX'
                  : track.lxPlatform === 'kg'
                  ? '酷狗 · LX'
                  : track.lxPlatform === 'tx'
                  ? 'QQ · LX'
                  : 'LX'}
              </span>
            </div>

            <div
              style={{
                textAlign: 'right',
                fontSize: 12,
                color: 'var(--win-text-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatMs(track.durationMs)}
            </div>
          </div>
        );
      })}
    </div>
  );
};
