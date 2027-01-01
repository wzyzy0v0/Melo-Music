import React, { useEffect, useState } from 'react';
import { Button, Dropdown, Option, Switch } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  ArrowDownload20Regular,
  Delete16Regular,
  Dismiss16Regular,
  FolderOpen16Regular,
  FolderSwap16Regular,
  Pause16Regular,
  Play16Filled,
  Play16Regular,
  Play20Filled,
} from '@fluentui/react-icons';
import {
  getCacheInfo,
  moveFileToTrash,
  openDownloadFolder,
  pickDirForExportNative,
  revealInExplorer,
  scanLocalMusicDirs,
  setDownloadDir as setDownloadDirNative,
} from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import {
  cancelAllDownloads,
  cancelDownloadTask,
  downloadTrackToLocal,
  pauseAllDownloads,
  resumeAllDownloads,
  retryFailedDownloads,
} from '../../services/trackActions';
import { usePlayerStore } from '../../store/playerStore';
import type { DownloadNameFormat, DownloadQuality, Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

const QUALITY_OPTIONS: { value: DownloadQuality; label: string }[] = [
  { value: 'follow', label: '跟随播放音质' },
  { value: 'standard', label: '标准 (128k)' },
  { value: 'exhigh', label: '极高 (320k)' },
  { value: 'lossless', label: '无损 (FLAC)' },
  { value: 'hires', label: 'Hi-Res (24bit)' },
  { value: 'jymaster', label: '超清母带' },
];

const NAME_FORMAT_OPTIONS: { value: DownloadNameFormat; label: string }[] = [
  { value: 'artist-title', label: '歌手 - 歌名' },
  { value: 'title-artist', label: '歌名 - 歌手' },
  { value: 'index-artist-title', label: '序号. 歌手 - 歌名' },
];

export const DownloadsView: React.FC = () => {
  const downloadTasks = usePlayerStore((s) => s.downloadTasks);
  const removeDownloadTask = usePlayerStore((s) => s.removeDownloadTask);
  const clearCompletedDownloads = usePlayerStore((s) => s.clearCompletedDownloads);
  const downloadSubfolderByCollection = usePlayerStore((s) => s.downloadSubfolderByCollection);
  const setDownloadSubfolderByCollection = usePlayerStore(
    (s) => s.setDownloadSubfolderByCollection
  );
  const downloadWithLyrics = usePlayerStore((s) => s.downloadWithLyrics);
  const setDownloadWithLyrics = usePlayerStore((s) => s.setDownloadWithLyrics);
  const downloadQuality = usePlayerStore((s) => s.downloadQuality);
  const setDownloadQuality = usePlayerStore((s) => s.setDownloadQuality);
  const downloadConcurrency = usePlayerStore((s) => s.downloadConcurrency);
  const setDownloadConcurrency = usePlayerStore((s) => s.setDownloadConcurrency);
  const downloadNameFormat = usePlayerStore((s) => s.downloadNameFormat);
  const setDownloadNameFormat = usePlayerStore((s) => s.setDownloadNameFormat);
  const downloadEmbedMetadata = usePlayerStore((s) => s.downloadEmbedMetadata);
  const setDownloadEmbedMetadata = usePlayerStore((s) => s.setDownloadEmbedMetadata);
  const downloadsPaused = usePlayerStore((s) => s.downloadsPaused);
  const showToast = usePlayerStore((s) => s.showToast);

  const [tab, setTab] = useState<'files' | 'tasks'>(() =>
    downloadTasks.some((t) => t.status === 'downloading' || t.status === 'queued')
      ? 'tasks'
      : 'files'
  );
  const [downloadDir, setDownloadDir] = useState('');
  const [downloadedTracks, setDownloadedTracks] = useState<Track[]>([]);
  const [scanning, setScanning] = useState(false);

  const loadDownloadedFiles = async () => {
    setScanning(true);
    try {
      const info = await getCacheInfo();
      setDownloadDir(info.downloadDir || '');
      if (info.downloadDir) {
        const tracks = await scanLocalMusicDirs([info.downloadDir]);
        setDownloadedTracks(tracks);
      }
    } catch {
      setDownloadedTracks([]);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    loadDownloadedFiles();
  }, []);

  const handleChangeDownloadDir = async () => {
    try {
      const picked = await pickDirForExportNative('选择下载保存目录');
      if (!picked) return;
      const saved = await setDownloadDirNative(picked);
      setDownloadDir(saved);
      showToast(`下载目录已切换至：${saved}`);
      loadDownloadedFiles();
    } catch (err: any) {
      showToast(err?.message || '更改下载目录失败');
    }
  };

  const handleDeleteDownloadedTrack = async (track: Track) => {
    if (!track.localPath) return;
    try {
      await moveFileToTrash(track.localPath);
      setDownloadedTracks((prev) => prev.filter((t) => t.id !== track.id && t.localPath !== track.localPath));
      showToast(`已删除文件（移入回收站）：${track.title}`);
    } catch (err: any) {
      showToast(err?.message || '删除文件失败');
    }
  };

  const doneCount = downloadTasks.filter((t) => t.status === 'done').length;
  const downloadingCount = downloadTasks.filter((t) => t.status === 'downloading').length;
  const queuedCount = downloadTasks.filter((t) => t.status === 'queued').length;
  const activeCount = downloadingCount + queuedCount;
  const retryableCount = downloadTasks.filter(
    (t) => t.status === 'error' || t.status === 'cancelled'
  ).length;
  const finishedCount = downloadTasks.filter(
    (t) => t.status !== 'downloading' && t.status !== 'queued'
  ).length;

  useEffect(() => {
    if (doneCount > 0) {
      loadDownloadedFiles();
    }
  }, [doneCount]);

  return (
    <div style={{ width: '100%', maxWidth: 1180, margin: '0 auto' }}>
      <div className="win-settings-topbar">
        <div>
          <h1 className="win-page-title" style={{ margin: 0 }}>
            下载管理
          </h1>
          {downloadDir && (
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 4 }}>
              保存位置：{downloadDir}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="win-pivot-bar" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'files'}
              className={`win-pivot-btn ${tab === 'files' ? 'active' : ''}`}
              onClick={() => setTab('files')}
            >
              已下载歌曲 ({downloadedTracks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'tasks'}
              className={`win-pivot-btn ${tab === 'tasks' ? 'active' : ''}`}
              onClick={() => setTab('tasks')}
            >
              下载任务
              {activeCount > 0
                ? ` (${downloadingCount} 下载中${queuedCount > 0 ? ` · ${queuedCount} 排队` : ''})`
                : ` (${downloadTasks.length})`}
            </button>
          </div>

          <Button
            appearance="secondary"
            size="small"
            icon={<FolderSwap16Regular />}
            onClick={handleChangeDownloadDir}
          >
            更改目录
          </Button>
          <Button
            appearance="secondary"
            size="small"
            icon={<FolderOpen16Regular />}
            onClick={() => openDownloadFolder().catch(() => {})}
          >
            打开目录
          </Button>
          {tab === 'files' ? (
            <>
              <Button
                appearance="subtle"
                size="small"
                icon={<ArrowClockwise16Regular />}
                disabled={scanning}
                onClick={loadDownloadedFiles}
              >
                {scanning ? '刷新中…' : '刷新'}
              </Button>
              {downloadedTracks.length > 0 && (
                <Button
                  appearance="primary"
                  size="small"
                  icon={<Play20Filled />}
                  onClick={() => audioEngine.playTrack(downloadedTracks[0], downloadedTracks)}
                >
                  全部播放
                </Button>
              )}
            </>
          ) : (
            <>
              {activeCount > 0 && (
                <>
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={downloadsPaused ? <Play16Regular /> : <Pause16Regular />}
                    onClick={() =>
                      downloadsPaused ? resumeAllDownloads() : pauseAllDownloads()
                    }
                  >
                    {downloadsPaused ? '继续下载' : '暂停队列'}
                  </Button>
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={<Dismiss16Regular />}
                    onClick={() => cancelAllDownloads()}
                  >
                    全部取消
                  </Button>
                </>
              )}
              {retryableCount > 0 && (
                <Button
                  appearance="secondary"
                  size="small"
                  icon={<ArrowClockwise16Regular />}
                  onClick={() => retryFailedDownloads()}
                >
                  重试失败 ({retryableCount})
                </Button>
              )}
              {finishedCount > 0 && (
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<Delete16Regular />}
                  onClick={clearCompletedDownloads}
                >
                  清空记录
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      <div
        className="win-card"
        style={{
          padding: '10px 14px',
          marginBottom: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>下载音质</span>
            <Dropdown
              size="small"
              style={{ minWidth: 136, maxWidth: 160 }}
              value={QUALITY_OPTIONS.find((o) => o.value === downloadQuality)?.label || '跟随播放音质'}
              selectedOptions={[downloadQuality]}
              onOptionSelect={(_, d) => {
                if (d.optionValue) setDownloadQuality(d.optionValue as DownloadQuality);
              }}
            >
              {QUALITY_OPTIONS.map((o) => (
                <Option key={o.value} value={o.value}>
                  {o.label}
                </Option>
              ))}
            </Dropdown>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>并发数</span>
            <Dropdown
              size="small"
              style={{ minWidth: 74, maxWidth: 92 }}
              value={`${downloadConcurrency} 首`}
              selectedOptions={[String(downloadConcurrency)]}
              onOptionSelect={(_, d) => {
                if (d.optionValue) setDownloadConcurrency(Number(d.optionValue));
              }}
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <Option key={n} value={String(n)}>
                  {`${n} 首`}
                </Option>
              ))}
            </Dropdown>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>文件命名</span>
            <Dropdown
              size="small"
              style={{ minWidth: 148, maxWidth: 180 }}
              value={NAME_FORMAT_OPTIONS.find((o) => o.value === downloadNameFormat)?.label || '歌手 - 歌名'}
              selectedOptions={[downloadNameFormat]}
              onOptionSelect={(_, d) => {
                if (d.optionValue) setDownloadNameFormat(d.optionValue as DownloadNameFormat);
              }}
            >
              {NAME_FORMAT_OPTIONS.map((o) => (
                <Option key={o.value} value={o.value}>
                  {o.label}
                </Option>
              ))}
            </Dropdown>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
          <Switch
            label="按歌单/专辑建子文件夹"
            checked={downloadSubfolderByCollection}
            onChange={(_, d) => setDownloadSubfolderByCollection(d.checked)}
          />
          <Switch
            label="同步保存 .lrc 歌词"
            checked={downloadWithLyrics}
            onChange={(_, d) => setDownloadWithLyrics(d.checked)}
          />
          <Switch
            label="内嵌封面与元数据标签"
            checked={downloadEmbedMetadata}
            onChange={(_, d) => setDownloadEmbedMetadata(d.checked)}
          />
        </div>
      </div>

      {tab === 'files' ? (
        downloadedTracks.length === 0 ? (
          <div className="win-card" style={{ textAlign: 'center', padding: '56px 24px' }}>
            <ArrowDownload20Regular style={{ fontSize: 36, opacity: 0.45, marginBottom: 10 }} />
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>还没有已下载的歌曲</div>
            <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
              在歌曲列表、右键菜单或播放页点击下载图标，文件会自动保存到这里
            </div>
          </div>
        ) : (
          <TrackTable
            tracks={downloadedTracks}
            onDeleteFile={handleDeleteDownloadedTrack}
          />
        )
      ) : downloadTasks.length === 0 ? (
        <div className="win-card" style={{ textAlign: 'center', padding: '56px 24px' }}>
          <ArrowDownload20Regular style={{ fontSize: 36, opacity: 0.45, marginBottom: 10 }} />
          <div style={{ fontSize: 15, fontWeight: 600 }}>暂无下载任务</div>
        </div>
      ) : (
        <div className="win-settings-stack">
          {downloadTasks.map((task) => (
            <div key={task.id} className="win-settings-card">
              <div className="win-settings-card-main">
                {task.track.coverUrl ? (
                  <img
                    src={task.track.coverUrl}
                    alt={task.track.title}
                    style={{ width: 40, height: 40, borderRadius: 6, objectFit: 'cover', flexShrink: 0 }}
                  />
                ) : (
                  <span className="win-settings-icon">
                    <ArrowDownload20Regular />
                  </span>
                )}
                <div className="win-settings-text">
                  <div className="win-settings-title" style={{ fontWeight: 600 }}>
                    {task.track.title}
                    {task.format && (
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: 10.5,
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: 'var(--win-nav-active)',
                          color: 'var(--win-text-secondary)',
                        }}
                      >
                        {task.format}
                      </span>
                    )}
                    {task.metadataEmbedded && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 10.5,
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: 'var(--win-nav-active)',
                          color: 'var(--win-text-secondary)',
                        }}
                      >
                        TAG
                      </span>
                    )}
                    {task.lyricsSaved && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 10.5,
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: 'var(--win-nav-active)',
                          color: 'var(--win-text-secondary)',
                        }}
                      >
                        LRC
                      </span>
                    )}
                    {task.subfolder && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 10.5,
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: 'var(--win-nav-active)',
                          color: 'var(--win-text-tertiary)',
                        }}
                      >
                        {task.subfolder}
                      </span>
                    )}
                  </div>
                  <div className="win-settings-desc">
                    {task.track.artist}
                    {task.track.album ? ` - ${task.track.album}` : ''}
                    {task.status === 'queued'
                      ? ' · 排队等待中'
                      : task.status === 'downloading'
                      ? ` · 下载中 ${Math.round(task.progress ?? 0)}%${
                          task.totalBytes && task.totalBytes > 0
                            ? ` (${((task.downloadedBytes || 0) / 1048576).toFixed(1)} / ${(
                                task.totalBytes / 1048576
                              ).toFixed(1)} MB)`
                            : ''
                        }`
                      : task.status === 'done'
                      ? ' · 已完成'
                      : task.status === 'cancelled'
                      ? ' · 已取消'
                      : ` · 失败：${task.error || '请重试'}`}
                  </div>
                  {task.status === 'downloading' && (
                    <div
                      style={{
                        marginTop: 6,
                        width: '100%',
                        maxWidth: 320,
                        height: 4,
                        borderRadius: 999,
                        background: 'var(--win-stroke)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.max(3, Math.min(100, task.progress ?? 0))}%`,
                          borderRadius: 999,
                          background: 'var(--win-accent)',
                          transition: 'width 0.14s linear',
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="win-settings-control">
                {task.status === 'queued' && (
                  <>
                    <span className="win-status-pill">排队中</span>
                    <Button
                      appearance="subtle"
                      size="small"
                      icon={<Dismiss16Regular />}
                      onClick={() => cancelDownloadTask(task.id)}
                    >
                      取消
                    </Button>
                  </>
                )}
                {task.status === 'downloading' && (
                  <>
                    <span className="win-status-pill accent" style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {Math.round(task.progress ?? 0)}%
                    </span>
                    <Button
                      appearance="subtle"
                      size="small"
                      icon={<Dismiss16Regular />}
                      onClick={() => cancelDownloadTask(task.id)}
                    >
                      取消
                    </Button>
                  </>
                )}
                {task.status === 'done' && (
                  <>
                    <Button
                      appearance="subtle"
                      size="small"
                      icon={<Play16Filled />}
                      onClick={() =>
                        audioEngine.playTrack(
                          task.savedPath
                            ? { ...task.track, source: 'local', localPath: task.savedPath }
                            : task.track
                        )
                      }
                    >
                      播放
                    </Button>
                    {task.savedPath && (
                      <>
                        <Button
                          appearance="subtle"
                          size="small"
                          icon={<FolderOpen16Regular />}
                          onClick={() => revealInExplorer(task.savedPath!).catch(() => {})}
                        >
                          定位
                        </Button>
                        <Button
                          appearance="subtle"
                          size="small"
                          icon={<Delete16Regular />}
                          onClick={async () => {
                            try {
                              await moveFileToTrash(task.savedPath!);
                              removeDownloadTask(task.id);
                              loadDownloadedFiles();
                              showToast(`已删除文件（移入回收站）：${task.track.title}`);
                            } catch (err: any) {
                              showToast(err?.message || '删除文件失败');
                            }
                          }}
                        >
                          删文件
                        </Button>
                      </>
                    )}
                  </>
                )}
                {(task.status === 'error' || task.status === 'cancelled') && (
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={<ArrowClockwise16Regular />}
                    onClick={() =>
                      downloadTrackToLocal(task.track, { subfolder: task.subfolder })
                    }
                  >
                    重试
                  </Button>
                )}
                {task.status !== 'downloading' && task.status !== 'queued' && (
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<Delete16Regular />}
                    onClick={() => removeDownloadTask(task.id)}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
