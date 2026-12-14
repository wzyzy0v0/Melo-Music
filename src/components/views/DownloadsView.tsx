import React, { useEffect, useState } from 'react';
import { Button } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  ArrowDownload20Regular,
  Delete16Regular,
  FolderOpen16Regular,
  Play16Filled,
  Play20Filled,
} from '@fluentui/react-icons';
import {
  getCacheInfo,
  openDownloadFolder,
  revealInExplorer,
  scanLocalMusicDirs,
} from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { downloadTrackToLocal } from '../../services/trackActions';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

export const DownloadsView: React.FC = () => {
  const downloadTasks = usePlayerStore((s) => s.downloadTasks);
  const removeDownloadTask = usePlayerStore((s) => s.removeDownloadTask);
  const clearCompletedDownloads = usePlayerStore((s) => s.clearCompletedDownloads);

  const [tab, setTab] = useState<'files' | 'tasks'>(() =>
    downloadTasks.some((t) => t.status === 'downloading') ? 'tasks' : 'files'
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

  const doneCount = downloadTasks.filter((t) => t.status === 'done').length;
  const activeCount = downloadTasks.filter((t) => t.status === 'downloading').length;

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
              下载任务{activeCount > 0 ? ` (${activeCount} 进行中)` : ` (${downloadTasks.length})`}
            </button>
          </div>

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
            downloadTasks.some((t) => t.status !== 'downloading') && (
              <Button
                appearance="subtle"
                size="small"
                icon={<Delete16Regular />}
                onClick={clearCompletedDownloads}
              >
                清空记录
              </Button>
            )
          )}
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
          <TrackTable tracks={downloadedTracks} />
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
                  </div>
                  <div className="win-settings-desc">
                    {task.track.artist}
                    {task.track.album ? ` - ${task.track.album}` : ''}
                    {task.status === 'downloading'
                      ? ' · 正在下载…'
                      : task.status === 'done'
                      ? ' · 已完成'
                      : ` · 失败：${task.error || '请重试'}`}
                  </div>
                </div>
              </div>

              <div className="win-settings-control">
                {task.status === 'downloading' && (
                  <span className="win-status-pill accent">下载中</span>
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
                      <Button
                        appearance="subtle"
                        size="small"
                        icon={<FolderOpen16Regular />}
                        onClick={() => revealInExplorer(task.savedPath!).catch(() => {})}
                      >
                        定位
                      </Button>
                    )}
                  </>
                )}
                {task.status === 'error' && (
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={<ArrowClockwise16Regular />}
                    onClick={() => downloadTrackToLocal(task.track)}
                  >
                    重试
                  </Button>
                )}
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<Delete16Regular />}
                  onClick={() => removeDownloadTask(task.id)}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
