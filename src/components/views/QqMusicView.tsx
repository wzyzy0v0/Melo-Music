import React, { useEffect, useState } from 'react';
import { Button, Input, Tab, TabList } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  Open16Regular,
  Pin16Filled,
  Pin16Regular,
  SignOut20Regular,
} from '@fluentui/react-icons';
import { openQqMusicLogin, qqApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { PlaylistSummary } from '../../types/music';

type QqTab = 'playlists' | 'toplists';

export const QqMusicView: React.FC = () => {
  const qqProfile = usePlayerStore((s) => s.qqProfile);
  const setQqProfile = usePlayerStore((s) => s.setQqProfile);
  const qqPlaylists = usePlayerStore((s) => s.qqPlaylists);
  const setQqPlaylists = usePlayerStore((s) => s.setQqPlaylists);
  const openDetail = usePlayerStore((s) => s.openDetail);
  const pinnedPlaylists = usePlayerStore((s) => s.pinnedPlaylists);
  const togglePinPlaylist = usePlayerStore((s) => s.togglePinPlaylist);
  const showToast = usePlayerStore((s) => s.showToast);

  const [subTab, setSubTab] = useState<QqTab>(qqProfile ? 'playlists' : 'toplists');
  const [toplists, setToplists] = useState<PlaylistSummary[]>([]);
  const [showCookieBox, setShowCookieBox] = useState(false);
  const [cookieInput, setCookieInput] = useState('');
  const [loading, setLoading] = useState(false);

  const refreshAccount = async () => {
    setLoading(true);
    try {
      const acc = await qqApi.getAccount();
      if (acc.loggedIn && acc.profile) {
        setQqProfile(acc.profile);
        setQqPlaylists(acc.playlists || []);
        setSubTab('playlists');
      } else {
        setQqProfile(null);
        setQqPlaylists([]);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (toplists.length === 0) {
      qqApi.toplists().then(setToplists).catch(() => {});
    }
    if (!qqProfile) {
      qqApi
        .getAccount()
        .then((acc) => {
          if (acc.loggedIn && acc.profile) {
            setQqProfile(acc.profile);
            setQqPlaylists(acc.playlists || []);
            setSubTab('playlists');
          }
        })
        .catch(() => {});
    }
  }, []);

  const handleOpenWebLogin = async () => {
    try {
      await openQqMusicLogin();
      showToast('请在弹出的窗口中点击右上角登录（支持 QQ / 微信扫码），登录成功后自动同步');
    } catch (err: any) {
      showToast(err?.message || '无法打开 QQ 音乐登录窗口');
    }
  };

  const handleCookieLogin = async () => {
    if (!cookieInput.trim()) return;
    setLoading(true);
    try {
      const res = await qqApi.loginCookie(cookieInput.trim());
      if (res.ok && res.profile) {
        setQqProfile(res.profile);
        setQqPlaylists(res.playlists || []);
        setShowCookieBox(false);
        setCookieInput('');
        setSubTab('playlists');
        showToast(`QQ 音乐已登录：${res.profile.nickname}`);
      }
    } catch (err: any) {
      showToast(err?.message || 'Cookie 无效');
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    await qqApi.logout().catch(() => {});
    setQqProfile(null);
    setQqPlaylists([]);
    setSubTab('toplists');
    showToast('已退出 QQ 音乐');
  };

  const renderPlaylistGrid = (items: PlaylistSummary[]) => (
    <div className="win-grid-cards">
      {items.map((pl) => {
        const pinned = pinnedPlaylists.some((p) => p.id === pl.id && p.source === 'qq');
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
                source: 'qq',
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
                  source: 'qq',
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
      <div className="win-page-header">
        <h1 className="win-page-title">QQ 音乐</h1>

        {qqProfile ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button
              appearance="secondary"
              icon={<ArrowClockwise16Regular />}
              disabled={loading}
              onClick={refreshAccount}
            >
              刷新
            </Button>
            <Button appearance="subtle" icon={<SignOut20Regular />} onClick={handleLogout}>
              退出
            </Button>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8 }}>
            <Button appearance="primary" icon={<Open16Regular />} onClick={handleOpenWebLogin}>
              QQ / 微信扫码登录
            </Button>
            <Button appearance="secondary" onClick={() => setShowCookieBox((v) => !v)}>
              Cookie 登录
            </Button>
          </div>
        )}
      </div>

      {qqProfile && (
        <div
          className="win-card"
          style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 18 }}
        >
          <img
            src={qqProfile.avatarUrl}
            alt={qqProfile.nickname}
            style={{ width: 52, height: 52, borderRadius: '50%', objectFit: 'cover' }}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 700 }}>{qqProfile.nickname}</span>
              {qqProfile.isVip && (
                <span
                  style={{
                    fontSize: 11,
                    padding: '1px 7px',
                    borderRadius: 99,
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#10b981',
                    fontWeight: 600,
                  }}
                >
                  绿钻 VIP
                </span>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)', marginTop: 2 }}>
              UIN: {qqProfile.uin} · 已同步 {qqPlaylists.length} 个歌单
            </div>
          </div>
        </div>
      )}

      {showCookieBox && !qqProfile && (
        <div className="win-card" style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
            粘贴 QQ 音乐网页端 Cookie（需包含 uin 与 qm_keyst / qqmusic_key）
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              style={{ flex: 1 }}
              placeholder="uin=...; qm_keyst=..."
              value={cookieInput}
              onChange={(_, d) => setCookieInput(d.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCookieLogin()}
            />
            <Button appearance="primary" onClick={handleCookieLogin} disabled={loading}>
              确认登录
            </Button>
          </div>
        </div>
      )}

      <div style={{ marginBottom: 16 }}>
        <TabList selectedValue={subTab} onTabSelect={(_, d) => setSubTab(d.value as QqTab)}>
          {qqProfile && <Tab value="playlists">我的歌单 ({qqPlaylists.length})</Tab>}
          <Tab value="toplists">热门榜单 ({toplists.length})</Tab>
        </TabList>
      </div>

      {subTab === 'playlists' && qqProfile ? (
        qqPlaylists.length > 0 ? (
          renderPlaylistGrid(qqPlaylists)
        ) : (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            暂未读取到个人歌单，可点击右上角「刷新」重试
          </div>
        )
      ) : (
        renderPlaylistGrid(toplists)
      )}
    </div>
  );
};
