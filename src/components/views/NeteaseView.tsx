import React, { useEffect, useRef, useState } from 'react';
import { Button, Input, Tab, TabList } from '@fluentui/react-components';
import {
  ArrowDownload16Regular,
  Pin16Filled,
  Pin16Regular,
  Play20Filled,
  QrCode20Regular,
  RadioButton20Regular,
  SignOut20Regular,
} from '@fluentui/react-icons';
import { neteaseApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { downloadTracksBatch } from '../../services/trackActions';
import { usePlayerStore } from '../../store/playerStore';
import type { PlaylistSummary, Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

type NcmTab = 'daily' | 'playlists' | 'cloud' | 'toplists' | 'recommend' | 'fm';

const CLOUD_PAGE_SIZE = 200;
const CLOUD_MAX_SONGS = 5000;

async function fetchAllCloudSongs(): Promise<{ songs: Track[]; count: number }> {
  const first = await neteaseApi.cloud(CLOUD_PAGE_SIZE, 0);
  const songs = [...(first.songs || [])];
  const total = Math.max(Number(first.count) || 0, songs.length);

  while (songs.length > 0 && songs.length < total && songs.length < CLOUD_MAX_SONGS) {
    const page = await neteaseApi.cloud(CLOUD_PAGE_SIZE, songs.length);
    const batch = page.songs || [];
    if (batch.length === 0) break;
    songs.push(...batch);
    if (batch.length < CLOUD_PAGE_SIZE) break;
  }

  return { songs, count: Math.max(total, songs.length) };
}

interface NeteaseViewProps {
  initialSubTab?: NcmTab;
}

export const NeteaseView: React.FC<NeteaseViewProps> = ({ initialSubTab }) => {
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const setNeteaseProfile = usePlayerStore((s) => s.setNeteaseProfile);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const setPrimarySource = usePlayerStore((s) => s.setPrimarySource);
  const neteasePlaylists = usePlayerStore((s) => s.neteasePlaylists);
  const setNeteasePlaylists = usePlayerStore((s) => s.setNeteasePlaylists);
  const neteaseDailySongs = usePlayerStore((s) => s.neteaseDailySongs);
  const setNeteaseDailySongs = usePlayerStore((s) => s.setNeteaseDailySongs);
  const neteaseRecommendPlaylists = usePlayerStore((s) => s.neteaseRecommendPlaylists);
  const setNeteaseRecommendPlaylists = usePlayerStore((s) => s.setNeteaseRecommendPlaylists);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);

  const isCloudDirect = initialSubTab === 'cloud';
  const [subTab, setSubTab] = useState<NcmTab>(
    initialSubTab || (neteaseProfile ? 'daily' : 'toplists')
  );
  const [toplists, setToplists] = useState<PlaylistSummary[]>([]);
  const [fmSongs, setFmSongs] = useState<Track[]>([]);
  const [cloudSongs, setCloudSongs] = useState<Track[]>([]);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [qrImg, setQrImg] = useState('');
  const [qrStatus, setQrStatus] = useState('');
  const [cookieInput, setCookieInput] = useState('');
  const [showCookieBox, setShowCookieBox] = useState(false);
  const pollRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => () => stopPolling(), []);

  useEffect(() => {
    if (toplists.length === 0) {
      neteaseApi.toplists().then(setToplists).catch(() => {});
    }
    if (neteaseRecommendPlaylists.length === 0) {
      neteaseApi.recommendPlaylists().then(setNeteaseRecommendPlaylists).catch(() => {});
    }
  }, []);

  const refreshCloudSongs = async () => {
    setCloudLoading(true);
    setCloudError(null);
    try {
      const res = await fetchAllCloudSongs();
      setCloudSongs(res.songs || []);
    } catch (err) {
      const message = err instanceof Error ? err.message : '音乐云盘加载失败';
      setCloudError(message);
      showToast(`音乐云盘加载失败：${message}`);
    } finally {
      setCloudLoading(false);
    }
  };

  const refreshUserContent = async (uid: number) => {
    setLoading(true);
    setCloudError(null);
    try {
      const [daily, pls, fm, cloud] = await Promise.all([
        neteaseApi.recommendSongs().catch(() => ({ songs: [] })),
        neteaseApi.userPlaylists(uid).catch(() => []),
        neteaseApi.personalFm().catch(() => ({ songs: [] })),
        fetchAllCloudSongs().catch((err) => {
          const message = err instanceof Error ? err.message : '音乐云盘加载失败';
          setCloudError(message);
          return { songs: [] as Track[], count: 0 };
        }),
      ]);
      setNeteaseDailySongs(daily.songs || []);
      setNeteasePlaylists(pls || []);
      setFmSongs(fm.songs || []);
      setCloudSongs(cloud.songs || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!neteaseProfile) return;
    if (isCloudDirect) {
      if (cloudSongs.length === 0 && !cloudLoading) refreshCloudSongs();
      return;
    }
    if (neteasePlaylists.length === 0 || neteaseDailySongs.length === 0) {
      refreshUserContent(neteaseProfile.userId);
    }
  }, [neteaseProfile, isCloudDirect]);

  const startQrLogin = async () => {
    stopPolling();
    setQrStatus('正在生成二维码…');
    try {
      const { key, qrimg } = await neteaseApi.createQr();
      setQrImg(qrimg);
      setQrStatus('打开网易云 App 扫码');

      pollRef.current = window.setInterval(async () => {
        try {
          const res = await neteaseApi.checkQr(key);
          if (res.code === 800) {
            setQrStatus('二维码已过期');
            stopPolling();
          } else if (res.code === 802) {
            setQrStatus(`已扫码（${res.nickname || '待确认'}）`);
          } else if (res.code === 803) {
            stopPolling();
            setQrImg('');
            setQrStatus('');
            const acc = await neteaseApi.getAccount();
            if (acc.loggedIn && acc.profile) {
              setNeteaseProfile(acc.profile);
              setSubTab('daily');
              showToast(`已登录：${acc.profile.nickname}`);
              refreshUserContent(acc.profile.userId);
            }
          }
        } catch {}
      }, 2200);
    } catch (err: any) {
      setQrStatus(err?.message || '生成失败');
    }
  };

  const handleCookieLogin = async () => {
    if (!cookieInput.trim()) return;
    try {
      const res = await neteaseApi.loginCookie(cookieInput.trim());
      if (res.ok && res.profile) {
        const acc = await neteaseApi.getAccount();
        if (acc.profile) {
          setNeteaseProfile(acc.profile);
          setShowCookieBox(false);
          setCookieInput('');
          setSubTab('daily');
          showToast(`已登录：${acc.profile.nickname}`);
          refreshUserContent(acc.profile.userId);
        }
      } else {
        showToast('Cookie 无效');
      }
    } catch (err: any) {
      showToast(err?.message || '登录失败');
    }
  };

  const handleLogout = async () => {
    await neteaseApi.logout().catch(() => {});
    setNeteaseProfile(null);
    setNeteasePlaylists([]);
    setNeteaseDailySongs([]);
    setFmSongs([]);
    setCloudSongs([]);
    setCloudError(null);
    showToast('已退出登录');
  };

  const handleRefreshFm = async () => {
    const songs = await audioEngine.startPersonalFm();
    if (songs.length > 0) {
      setFmSongs(songs);
    }
  };

  const renderPlaylistGrid = (items: PlaylistSummary[]) => (
    <div className="win-grid-cards">
      {items.map((pl) => {
        const pinned = pinnedPlaylists.some((p) => p.id === pl.id && p.source === 'netease');
        return (
          <div
            key={pl.id}
            className="win-playlist-card"
            style={{ position: 'relative' }}
            onClick={() =>
              openDetail({
                type: 'playlist',
                id: pl.id,
                name: pl.name,
                coverUrl: pl.coverUrl,
                source: 'netease',
              })
            }
          >
            <button
              className={`win-card-pin-btn ${pinned ? 'pinned' : ''}`}
              title={pinned ? '取消侧栏固定' : '固定到侧栏'}
              onClick={(e) => {
                e.stopPropagation();
                const nowPinned = togglePinPlaylist({
                  id: pl.id,
                  name: pl.name,
                  coverUrl: pl.coverUrl,
                  source: 'netease',
                });
                showToast(nowPinned ? `已固定「${pl.name}」到侧栏` : `已取消固定「${pl.name}」`);
              }}
            >
              {pinned ? <Pin16Filled /> : <Pin16Regular />}
            </button>
            <img className="win-playlist-cover" src={pl.coverUrl} alt={pl.name} loading="lazy" />
            <div className="win-playlist-name">{pl.name}</div>
            <div className="win-playlist-meta">
              {pl.description || (pl.trackCount ? `${pl.trackCount} 首` : '')}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div>
      {isCloudDirect ? (
        <div className="win-view-head">
          <div>
            <h1 className="win-page-title">我的音乐网盘</h1>
            <p className="win-page-subtitle">
              {neteaseProfile
                ? `${neteaseProfile.nickname} 的网易云音乐云盘${cloudSongs.length > 0 ? ` · ${cloudSongs.length} 首` : ''}`
                : '登录网易云音乐账号后即可查看与播放云盘歌曲'}
            </p>
          </div>
          {!neteaseProfile && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button className="win-btn-primary" onClick={startQrLogin}>
                <QrCode20Regular />
                <span>扫码登录</span>
              </button>
              <button className="win-btn-subtle" onClick={() => setShowCookieBox((v) => !v)}>
                Cookie 登录
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="win-view-head">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h1 className="win-page-title">网易云音乐</h1>
              <span className={`win-source-role-pill ${primarySource === 'netease' ? 'primary' : ''}`}>
                {primarySource === 'netease' ? '主音源' : '补充音源 · 自动补位'}
              </span>
            </div>
            <p className="win-page-subtitle">
              {primarySource === 'netease'
                ? '当前主页与侧边栏歌单优先展示网易云音乐'
                : '用于无版权曲目自动补源与跨源搜索'}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {primarySource !== 'netease' && (
              <button
                className="win-btn-subtle"
                onClick={() => {
                  setPrimarySource('netease');
                  showToast('已将网易云音乐设为主音源');
                }}
              >
                设为主音源
              </button>
            )}
            {neteaseProfile ? (
              <>
                <button className="win-btn-subtle" onClick={handleRefreshFm}>
                  <RadioButton20Regular />
                  <span>私人 FM</span>
                </button>
                <button className="win-btn-subtle" onClick={handleLogout}>
                  <SignOut20Regular />
                  <span>退出</span>
                </button>
              </>
            ) : (
              <>
                <button className="win-btn-primary" onClick={startQrLogin}>
                  <QrCode20Regular />
                  <span>扫码登录</span>
                </button>
                <button className="win-btn-subtle" onClick={() => setShowCookieBox((v) => !v)}>
                  Cookie 登录
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Logged-in Profile Card */}
      {neteaseProfile && !isCloudDirect && (
        <div
          className="win-card"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            marginBottom: 18,
          }}
        >
          <img
            src={neteaseProfile.avatarUrl}
            alt={neteaseProfile.nickname}
            style={{ width: 52, height: 52, borderRadius: '50%', objectFit: 'cover' }}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 700 }}>{neteaseProfile.nickname}</span>
              {neteaseProfile.vipType > 0 && <span className="q-badge master">黑胶 VIP</span>}
            </div>
            {neteaseProfile.signature && (
              <div
                className="win-ellipsis"
                style={{ fontSize: 12.5, color: 'var(--win-text-secondary)', marginTop: 2 }}
              >
                {neteaseProfile.signature}
              </div>
            )}
          </div>
          {neteaseDailySongs.length > 0 && (
            <Button
              appearance="primary"
              icon={<Play20Filled />}
              onClick={() => audioEngine.playTrack(neteaseDailySongs[0], neteaseDailySongs)}
            >
              播放日推
            </Button>
          )}
        </div>
      )}

      {/* QR Login */}
      {!neteaseProfile && (qrImg || qrStatus) && (
        <div
          className="win-card"
          style={{ display: 'flex', alignItems: 'center', gap: 20, marginBottom: 18, maxWidth: 460 }}
        >
          {qrImg && (
            <img
              src={qrImg}
              alt="QR"
              style={{ width: 144, height: 144, borderRadius: 10, background: '#fff', padding: 6 }}
            />
          )}
          <div>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>{qrStatus}</div>
            <Button size="small" onClick={startQrLogin}>
              刷新二维码
            </Button>
          </div>
        </div>
      )}

      {/* Cookie Login */}
      {!neteaseProfile && showCookieBox && (
        <div className="win-card" style={{ marginBottom: 18, maxWidth: 600 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              style={{ flex: 1 }}
              placeholder="MUSIC_U=xxxx; __csrf=xxxx"
              value={cookieInput}
              onChange={(_, d) => setCookieInput(d.value)}
            />
            <Button appearance="primary" onClick={handleCookieLogin}>
              登录
            </Button>
          </div>
        </div>
      )}

      {/* Rich Tabs */}
      {!isCloudDirect && (
        <div style={{ marginBottom: 16 }}>
          <TabList
            selectedValue={subTab}
            onTabSelect={(_, d) => {
              const next = d.value as NcmTab;
              setSubTab(next);
              if (next === 'cloud' && cloudSongs.length === 0 && neteaseProfile) {
                refreshCloudSongs();
              }
            }}
          >
            {neteaseProfile && <Tab value="daily">每日推荐 ({neteaseDailySongs.length})</Tab>}
            {neteaseProfile && <Tab value="playlists">我的歌单 ({neteasePlaylists.length})</Tab>}
            {neteaseProfile && <Tab value="cloud">音乐云盘 ({cloudSongs.length})</Tab>}
            <Tab value="toplists">热门榜单</Tab>
            <Tab value="recommend">推荐歌单</Tab>
            {neteaseProfile && <Tab value="fm">私人 FM</Tab>}
          </TabList>
        </div>
      )}

      {subTab === 'daily' && (
        <div>
          {neteaseDailySongs.length > 0 && (
            <div style={{ marginBottom: 12, display: 'flex', gap: 8 }}>
              <Button
                appearance="primary"
                size="small"
                icon={<Play20Filled />}
                onClick={() => audioEngine.playTrack(neteaseDailySongs[0], neteaseDailySongs)}
              >
                播放全部 ({neteaseDailySongs.length})
              </Button>
              <Button
                appearance="secondary"
                size="small"
                icon={<ArrowDownload16Regular />}
                onClick={() =>
                  downloadTracksBatch(neteaseDailySongs, { collectionName: '每日推荐' })
                }
              >
                下载全部
              </Button>
            </div>
          )}
          <TrackTable
            tracks={neteaseDailySongs}
            collectionName="每日推荐"
            emptyText={loading ? '加载中…' : '暂无每日推荐'}
          />
        </div>
      )}
      {subTab === 'playlists' && renderPlaylistGrid(neteasePlaylists)}
      {subTab === 'cloud' && (
        <div>
          <div style={{ marginBottom: 12, display: 'flex', gap: 8 }}>
            <Button appearance="secondary" size="small" disabled={cloudLoading} onClick={refreshCloudSongs}>
              {cloudLoading ? '刷新中…' : '刷新云盘'}
            </Button>
            {cloudSongs.length > 0 && (
              <>
                <Button
                  appearance="primary"
                  size="small"
                  icon={<Play20Filled />}
                  onClick={() => audioEngine.playTrack(cloudSongs[0], cloudSongs)}
                >
                  播放全部 ({cloudSongs.length})
                </Button>
                <Button
                  appearance="secondary"
                  size="small"
                  icon={<ArrowDownload16Regular />}
                  onClick={() =>
                    downloadTracksBatch(cloudSongs, { collectionName: '音乐云盘' })
                  }
                >
                  下载全部
                </Button>
              </>
            )}
          </div>
          {cloudError && (
            <div
              role="alert"
              style={{
                marginBottom: 12,
                padding: '9px 12px',
                borderRadius: 8,
                border: '1px solid rgba(196, 43, 28, 0.28)',
                background: 'rgba(196, 43, 28, 0.08)',
                color: 'var(--win-text-primary)',
                fontSize: 12.5,
              }}
            >
              音乐云盘加载失败：{cloudError}
            </div>
          )}
          <TrackTable
            tracks={cloudSongs}
            emptyText={
              cloudLoading
                ? '正在加载音乐云盘…'
                : cloudError
                ? '音乐云盘加载失败，请重试'
                : '音乐云盘里还没有歌曲'
            }
          />
        </div>
      )}
      {subTab === 'toplists' && renderPlaylistGrid(toplists)}
      {subTab === 'recommend' && renderPlaylistGrid(neteaseRecommendPlaylists)}
      {subTab === 'fm' && (
        <div>
          <div style={{ marginBottom: 12 }}>
            <Button appearance="secondary" onClick={handleRefreshFm}>
              换一批私人 FM
            </Button>
          </div>
          <TrackTable tracks={fmSongs} emptyText="点击「换一批私人 FM」获取歌曲" />
        </div>
      )}
    </div>
  );
};
