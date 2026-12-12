import React, { useEffect, useState } from 'react';
import { Button, Dropdown, Input, Option, Switch } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  Delete16Regular,
  FolderOpen16Regular,
  Open16Regular,
  ShieldCheckmark20Regular,
} from '@fluentui/react-icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  appleApi,
  clearCoverCache,
  getCacheInfo,
  getSmtcStatus,
  isTauri,
  openDownloadFolder,
  quitApp,
  setCloseToTray as syncCloseToTray,
  setWindowBackdrop,
  syncSmtcMetadata,
} from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { BackdropMode } from '../../types/music';
import { MeloLogo } from '../MeloLogo';

const APP_VERSION = '0.2.0';

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map(Number);
  const pb = b.replace(/^v/i, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export const SettingsView: React.FC = () => {
  const darkMode = usePlayerStore((s) => s.darkMode);
  const setDarkMode = usePlayerStore((s) => s.setDarkMode);
  const backdrop = usePlayerStore((s) => s.backdrop);
  const setBackdrop = usePlayerStore((s) => s.setBackdrop);
  const autoScanLocal = usePlayerStore((s) => s.autoScanLocal);
  const setAutoScanLocal = usePlayerStore((s) => s.setAutoScanLocal);
  const neteaseQuality = usePlayerStore((s) => s.neteaseQuality);
  const setNeteaseQuality = usePlayerStore((s) => s.setNeteaseQuality);
  const lxQuality = usePlayerStore((s) => s.lxQuality);
  const setLxQuality = usePlayerStore((s) => s.setLxQuality);
  const autoLxFallback = usePlayerStore((s) => s.autoLxFallback);
  const setAutoLxFallback = usePlayerStore((s) => s.setAutoLxFallback);
  const smartCrossfade = usePlayerStore((s) => s.smartCrossfade);
  const setSmartCrossfade = usePlayerStore((s) => s.setSmartCrossfade);
  const crossfadeSeconds = usePlayerStore((s) => s.crossfadeSeconds);
  const setCrossfadeSeconds = usePlayerStore((s) => s.setCrossfadeSeconds);
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const setCloseToTray = usePlayerStore((s) => s.setCloseToTray);
  const showTranslation = usePlayerStore((s) => s.showTranslation);
  const setShowTranslation = usePlayerStore((s) => s.setShowTranslation);
  const showRoman = usePlayerStore((s) => s.showRoman);
  const setShowRoman = usePlayerStore((s) => s.setShowRoman);
  const smtcStatus = usePlayerStore((s) => s.smtcStatus);
  const setSmtcStatus = usePlayerStore((s) => s.setSmtcStatus);
  const setTermsModalOpen = usePlayerStore((s) => s.setTermsModalOpen);
  const githubRepo = usePlayerStore((s) => s.githubRepo);
  const setGithubRepo = usePlayerStore((s) => s.setGithubRepo);
  const showToast = usePlayerStore((s) => s.showToast);

  const [devToken, setDevToken] = useState('');
  const [userToken, setUserToken] = useState('');
  const [storefront, setStorefront] = useState('cn');
  const [cacheInfo, setCacheInfo] = useState({
    cacheBytes: 0,
    cacheFiles: 0,
    downloadDir: 'Music\\MeloMusic',
  });
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<{
    status: 'latest' | 'available' | 'error';
    text: string;
    url?: string;
  } | null>(null);

  const refreshCache = () => {
    getCacheInfo().then(setCacheInfo).catch(() => {});
  };

  useEffect(() => {
    getSmtcStatus().then(setSmtcStatus).catch(() => {});
    refreshCache();
    appleApi
      .getConfig()
      .then((cfg) => {
        setDevToken(cfg.developerToken || '');
        setUserToken(cfg.musicUserToken || '');
        setStorefront(cfg.storefront || 'cn');
      })
      .catch(() => {});
  }, []);

  const handleBackdropChange = (mode: BackdropMode) => {
    setBackdrop(mode);
    setWindowBackdrop(mode, darkMode);
  };

  const handleThemeToggle = (checked: boolean) => {
    setDarkMode(checked);
    setWindowBackdrop(backdrop, checked);
  };

  const handleSaveAppleConfig = async () => {
    try {
      await appleApi.saveConfig({
        developerToken: devToken,
        musicUserToken: userToken,
        storefront,
      });
      showToast('已保存 Apple Music 配置');
    } catch (err: any) {
      showToast(err?.message || '保存失败');
    }
  };

  const handleTestHdSmtc = async () => {
    await syncSmtcMetadata({
      title: 'Melo 高清 SMTC 测试',
      artist: 'WinRT Original HD Stream',
      album: 'Lossless Cover',
      coverUrl: 'https://p2.music.126.net/6y-UleORITEDbvrOLV0Q8A==/5639395138885805.jpg?param=1080y1080',
      durationMs: 240000,
      positionMs: 42000,
      isPlaying: true,
    });
    window.setTimeout(async () => {
      const s = await getSmtcStatus().catch(() => null);
      if (s) setSmtcStatus(s);
      showToast('已推送 1080×1080 高清封面，按 Win+A 查看');
    }, 900);
  };

  const handleClearCache = async () => {
    await clearCoverCache().catch(() => {});
    refreshCache();
    showToast('已清理封面缓存');
  };

  const handleOpenExternal = async (url: string) => {
    if (isTauri()) {
      await openUrl(url).catch(() => window.open(url, '_blank'));
    } else {
      window.open(url, '_blank');
    }
  };

  const handleCheckUpdate = async () => {
    const repo = githubRepo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '');
    if (!repo || !repo.includes('/')) {
      setUpdateResult({ status: 'error', text: '请先填入正确的 GitHub 仓库（如 owner/repo）' });
      return;
    }
    setCheckingUpdate(true);
    setUpdateResult(null);
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (res.status === 404) {
        setUpdateResult({ status: 'latest', text: `当前已是最新版本 v${APP_VERSION}（仓库暂无已发布 Release）` });
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const latestTag = String(data.tag_name || '');
      if (latestTag && compareSemver(latestTag, APP_VERSION) > 0) {
        setUpdateResult({
          status: 'available',
          text: `发现新版本 ${latestTag}`,
          url: data.html_url || `https://github.com/${repo}/releases`,
        });
      } else {
        setUpdateResult({ status: 'latest', text: `当前已是最新版本 v${APP_VERSION}` });
      }
    } catch (err: any) {
      setUpdateResult({ status: 'error', text: `检查更新失败：${err?.message || '网络异常'}` });
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div style={{ maxWidth: 820 }}>
      <div className="win-page-header">
        <h1 className="win-page-title">设置</h1>
      </div>

      {/* Appearance */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>外观</h3>
        <div className="win-setting-row">
          <span>深色模式</span>
          <Switch checked={darkMode} onChange={(_, d) => handleThemeToggle(d.checked)} />
        </div>
        <div className="win-setting-row">
          <span>窗口材质</span>
          <Dropdown
            value={backdrop}
            selectedOptions={[backdrop]}
            onOptionSelect={(_, d) => handleBackdropChange((d.optionValue || 'mica') as BackdropMode)}
            style={{ minWidth: 160 }}
          >
            <Option value="mica">Mica</Option>
            <Option value="mica-alt">Mica Alt</Option>
            <Option value="acrylic">Acrylic</Option>
            <Option value="none">纯色</Option>
          </Dropdown>
        </div>
        <div className="win-setting-row" style={{ marginBottom: 0 }}>
          <span>启动时自动扫描本地音乐</span>
          <Switch checked={autoScanLocal} onChange={(_, d) => setAutoScanLocal(d.checked)} />
        </div>
      </section>

      {/* Playback & Lyrics */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>播放与音质</h3>
        <div className="win-setting-row">
          <span>网易云优先音质</span>
          <Dropdown
            value={neteaseQuality}
            selectedOptions={[neteaseQuality]}
            onOptionSelect={(_, d) => setNeteaseQuality(d.optionValue || 'exhigh')}
            style={{ minWidth: 160 }}
          >
            <Option value="standard">标准 (128k)</Option>
            <Option value="exhigh">极高 (HQ 320k)</Option>
            <Option value="lossless">无损 (SQ FLAC)</Option>
            <Option value="hires">Hi-Res</Option>
            <Option value="jymaster">超清母带</Option>
          </Dropdown>
        </div>
        <div className="win-setting-row">
          <span>LX 音源目标音质</span>
          <Dropdown
            value={lxQuality}
            selectedOptions={[lxQuality]}
            onOptionSelect={(_, d) => setLxQuality(d.optionValue || 'flac')}
            style={{ minWidth: 160 }}
          >
            <Option value="128k">128k</Option>
            <Option value="320k">320k (HQ)</Option>
            <Option value="flac">FLAC (SQ)</Option>
            <Option value="flac24bit">FLAC 24-bit (Hi-Res)</Option>
          </Dropdown>
        </div>
        <div className="win-setting-row">
          <span>灰歌 / 试听自动走 LX 换源</span>
          <Switch checked={autoLxFallback} onChange={(_, d) => setAutoLxFallback(d.checked)} />
        </div>
        <div className="win-setting-row">
          <span>智能过渡（等功率交叉淡入淡出）</span>
          <Switch checked={smartCrossfade} onChange={(_, d) => setSmartCrossfade(d.checked)} />
        </div>
        {smartCrossfade && (
          <div className="win-setting-row">
            <span>过渡衔接时长 ({crossfadeSeconds} 秒)</span>
            <input
              type="range"
              className="win-range"
              style={{
                maxWidth: 160,
                background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                  ((crossfadeSeconds - 1) / 9) * 100
                }%, var(--win-stroke-strong) ${
                  ((crossfadeSeconds - 1) / 9) * 100
                }%, var(--win-stroke-strong) 100%)`,
              }}
              min={1}
              max={10}
              step={1}
              value={crossfadeSeconds}
              onChange={(e) => setCrossfadeSeconds(Number(e.target.value))}
            />
          </div>
        )}
        <div className="win-setting-row">
          <span>默认显示歌词译文</span>
          <Switch checked={showTranslation} onChange={(_, d) => setShowTranslation(d.checked)} />
        </div>
        <div className="win-setting-row" style={{ marginBottom: 0 }}>
          <span>默认显示歌词音译</span>
          <Switch checked={showRoman} onChange={(_, d) => setShowRoman(d.checked)} />
        </div>
      </section>

      {/* Storage & Downloads */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>存储与下载</h3>
        <div className="win-setting-row">
          <div>
            <div>下载保存路径</div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>{cacheInfo.downloadDir}</div>
          </div>
          <Button
            appearance="secondary"
            size="small"
            icon={<FolderOpen16Regular />}
            onClick={() => openDownloadFolder().catch(() => {})}
          >
            打开目录
          </Button>
        </div>
        <div className="win-setting-row" style={{ marginBottom: 0 }}>
          <div>
            <div>高清封面缓存</div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>
              {cacheInfo.cacheFiles} 个文件 · {(cacheInfo.cacheBytes / (1024 * 1024)).toFixed(2)} MB
            </div>
          </div>
          <Button
            appearance="secondary"
            size="small"
            icon={<Delete16Regular />}
            onClick={handleClearCache}
          >
            清理缓存
          </Button>
        </div>
      </section>

      {/* System Integration & Shortcuts */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>系统集成与快捷键</h3>
        <div className="win-setting-row">
          <div>
            <div>关闭窗口时后台播放</div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>
              点击关闭按钮最小化到系统托盘，右键托盘图标可播控或彻底退出
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Switch
              checked={closeToTray}
              onChange={(_, d) => {
                setCloseToTray(d.checked);
                syncCloseToTray(d.checked);
              }}
            />
            <Button appearance="subtle" size="small" onClick={() => quitApp()}>
              退出应用
            </Button>
          </div>
        </div>
        <div className="win-setting-row">
          <div>
            <div>Windows 原生高清 SMTC</div>
            <div style={{ fontSize: 12, color: 'var(--win-accent)' }}>
              {smtcStatus?.enabled ? '已启用' : '未启用'} · 原图：
              {smtcStatus?.lastCoverBytes
                ? `${(smtcStatus.lastCoverBytes / 1024).toFixed(1)} KB`
                : '待播放'}
            </div>
          </div>
          <Button appearance="secondary" size="small" onClick={handleTestHdSmtc}>
            推送测试
          </Button>
        </div>

        <div className="win-shortcut-grid">
          <div className="win-shortcut-item"><span>播放 / 暂停</span><kbd>Space</kbd></div>
          <div className="win-shortcut-item"><span>全局搜索</span><kbd>Ctrl + F</kbd></div>
          <div className="win-shortcut-item"><span>播放页全屏</span><kbd>F11</kbd></div>
          <div className="win-shortcut-item"><span>退出全屏 / 关闭浮层</span><kbd>Esc</kbd></div>
        </div>
      </section>

      {/* Apple Music Token */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Apple Music Token（可选）</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input
            placeholder="Developer Token (JWT)"
            value={devToken}
            onChange={(_, d) => setDevToken(d.value)}
          />
          <Input
            placeholder="Music-User-Token"
            value={userToken}
            onChange={(_, d) => setUserToken(d.value)}
          />
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Input
              style={{ width: 120 }}
              placeholder="地区 (cn/us)"
              value={storefront}
              onChange={(_, d) => setStorefront(d.value)}
            />
            <Button appearance="primary" size="small" onClick={handleSaveAppleConfig}>
              保存
            </Button>
          </div>
        </div>
      </section>

      {/* About, Updates & Legal Disclaimer */}
      <section className="win-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
            marginBottom: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <MeloLogo size={44} />
            <div>
              <div style={{ fontSize: 17, fontWeight: 700 }}>Melo</div>
              <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                版本 v{APP_VERSION} · MIT License
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button
              appearance="primary"
              size="small"
              icon={<ArrowClockwise16Regular />}
              disabled={checkingUpdate}
              onClick={handleCheckUpdate}
            >
              {checkingUpdate ? '检查中…' : '检查更新'}
            </Button>
            <Button
              appearance="secondary"
              size="small"
              icon={<ShieldCheckmark20Regular />}
              onClick={() => setTermsModalOpen(true)}
            >
              免责声明与条款
            </Button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <Input
            style={{ flex: 1, maxWidth: 320 }}
            size="small"
            placeholder="GitHub 仓库（owner/repo）"
            value={githubRepo}
            onChange={(_, d) => setGithubRepo(d.value)}
          />
          <Button
            appearance="subtle"
            size="small"
            icon={<Open16Regular />}
            onClick={() => handleOpenExternal(`https://github.com/${githubRepo.trim()}`)}
          >
            打开 GitHub
          </Button>
        </div>

        {updateResult && (
          <div
            style={{
              fontSize: 12.5,
              marginBottom: 12,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              color:
                updateResult.status === 'available'
                  ? 'var(--win-accent)'
                  : updateResult.status === 'error'
                  ? '#ef4444'
                  : '#10b981',
            }}
          >
            <span>{updateResult.text}</span>
            {updateResult.url && (
              <Button
                size="small"
                appearance="primary"
                onClick={() => handleOpenExternal(updateResult.url!)}
              >
                前往下载
              </Button>
            )}
          </div>
        )}

        <div
          style={{
            paddingTop: 12,
            borderTop: '1px solid var(--win-stroke)',
            fontSize: 12,
            color: 'var(--win-text-secondary)',
            lineHeight: 1.6,
          }}
        >
          开源致谢：Tauri 2 · Fluent UI · Apple Music-like Lyrics (AMLL) · NeteaseCloudMusicApiEnhanced · lofty · windows-rs
        </div>
      </section>
    </div>
  );
};
