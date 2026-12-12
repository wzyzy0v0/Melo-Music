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
import { audioEngine } from '../../services/audioEngine';
import type { BackdropMode, LyricProviderId } from '../../types/music';
import { MeloLogo } from '../MeloLogo';

const PROVIDER_LABELS: Record<LyricProviderId, string> = {
  local: '本地歌词',
  netease: '网易云',
  qq: 'QQ 音乐',
  lrclib: 'LRCLIB',
  kugou: '酷狗',
};

const APP_VERSION = '0.3.0-beta.1';

function compareSemver(a: string, b: string): number {
  const [coreA, preA = ''] = a.replace(/^v/i, '').split('-');
  const [coreB, preB = ''] = b.replace(/^v/i, '').split('-');
  const pa = coreA.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = coreB.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  return preA.localeCompare(preB, undefined, { numeric: true });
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
  const desktopLyrics = usePlayerStore((s) => s.desktopLyrics);
  const setDesktopLyrics = usePlayerStore((s) => s.setDesktopLyrics);
  const lyricProviderOrder = usePlayerStore((s) => s.lyricProviderOrder);
  const setLyricProviderOrder = usePlayerStore((s) => s.setLyricProviderOrder);
  const externalSmtcEnabled = usePlayerStore((s) => s.externalSmtcEnabled);
  const setExternalSmtcEnabled = usePlayerStore((s) => s.setExternalSmtcEnabled);
  const externalMedia = usePlayerStore((s) => s.externalMedia);
  const discordRpcEnabled = usePlayerStore((s) => s.discordRpcEnabled);
  const discordClientId = usePlayerStore((s) => s.discordClientId);
  const setDiscordRpc = usePlayerStore((s) => s.setDiscordRpc);
  const lastFm = usePlayerStore((s) => s.lastFm);
  const setLastFm = usePlayerStore((s) => s.setLastFm);
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const setSourceVisible = usePlayerStore((s) => s.setSourceVisible);
  const sidebarOnlineCollapsed = usePlayerStore((s) => s.sidebarOnlineCollapsed);
  const setSidebarOnlineCollapsed = usePlayerStore((s) => s.setSidebarOnlineCollapsed);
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

  const handleExportLyricsConfig = () => {
    const blob = new Blob([JSON.stringify(desktopLyrics, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'melo-lyrics-config.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出歌词配置');
  };

  const handleImportLyricsConfig = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        setDesktopLyrics(parsed);
        showToast('已导入歌词配置');
      } catch {
        showToast('配置文件格式无效');
      }
    };
    input.click();
  };

  const moveProvider = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= lyricProviderOrder.length) return;
    const copy = [...lyricProviderOrder];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    setLyricProviderOrder(copy);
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

      {/* Online Sources Visibility */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>在线登录与音源显示</h3>
        <div className="win-setting-row">
          <span>折叠侧栏在线分组</span>
          <Switch
            checked={sidebarOnlineCollapsed}
            onChange={(_, d) => setSidebarOnlineCollapsed(d.checked)}
          />
        </div>
        <div className="win-setting-row">
          <span>显示网易云音乐</span>
          <Switch
            checked={visibleSources.netease}
            onChange={(_, d) => setSourceVisible('netease', d.checked)}
          />
        </div>
        <div className="win-setting-row">
          <span>显示 QQ 音乐</span>
          <Switch
            checked={visibleSources.qq}
            onChange={(_, d) => setSourceVisible('qq', d.checked)}
          />
        </div>
        <div className="win-setting-row">
          <span>显示 Apple Music</span>
          <Switch
            checked={visibleSources.apple}
            onChange={(_, d) => setSourceVisible('apple', d.checked)}
          />
        </div>
        <div className="win-setting-row" style={{ marginBottom: 0 }}>
          <span>显示 LX 自定义音源</span>
          <Switch
            checked={visibleSources.lx}
            onChange={(_, d) => setSourceVisible('lx', d.checked)}
          />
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

      {/* Taskbar & Desktop Lyrics */}
      <section className="win-card" style={{ marginBottom: 14 }}>
        <h3 style={{ margin: '0 0 14px', fontSize: 15 }}>状态栏与桌面歌词</h3>
        <div className="win-setting-row">
          <span>启用状态栏 / 桌面歌词</span>
          <Switch
            checked={desktopLyrics.enabled}
            onChange={(_, d) => {
              setDesktopLyrics({ enabled: d.checked });
              if (d.checked) {
                audioEngine.pushDesktopLyricsTimeline();
              }
            }}
          />
        </div>

        <div className="win-setting-row">
          <span>显示模式</span>
          <Dropdown
            value={
              desktopLyrics.mode === 'taskbar'
                ? '任务栏嵌入'
                : desktopLyrics.mode === 'dock-top'
                ? '顶部停靠栏'
                : desktopLyrics.mode === 'dock-bottom'
                ? '底部停靠栏'
                : desktopLyrics.mode === 'dock-left'
                ? '左侧停靠栏'
                : desktopLyrics.mode === 'dock-right'
                ? '右侧停靠栏'
                : desktopLyrics.mode === 'wallpaper'
                ? '桌面壁纸模式'
                : '桌面悬浮'
            }
            selectedOptions={[desktopLyrics.mode]}
            onOptionSelect={(_, d) => {
              const mode = (d.optionValue || 'taskbar') as
                | 'taskbar'
                | 'floating'
                | 'dock-top'
                | 'dock-bottom'
                | 'dock-left'
                | 'dock-right'
                | 'wallpaper';
              setDesktopLyrics({ mode });
              if (desktopLyrics.enabled) {
                audioEngine.pushDesktopLyricsTimeline();
              }
            }}
            style={{ minWidth: 180 }}
          >
            <Option value="taskbar">任务栏嵌入</Option>
            <Option value="floating">桌面悬浮</Option>
            <Option value="dock-top">顶部停靠栏</Option>
            <Option value="dock-bottom">底部停靠栏</Option>
            <Option value="dock-left">左侧停靠栏</Option>
            <Option value="dock-right">右侧停靠栏</Option>
            <Option value="wallpaper">桌面壁纸模式</Option>
          </Dropdown>
        </div>

        {desktopLyrics.mode === 'taskbar' && (
          <>
            <div className="win-setting-row">
              <span>任务栏停靠位置</span>
              <Dropdown
                value={
                  desktopLyrics.taskbarAlign === 'left'
                    ? '左侧'
                    : desktopLyrics.taskbarAlign === 'center'
                    ? '居中'
                    : '托盘左侧'
                }
                selectedOptions={[desktopLyrics.taskbarAlign]}
                onOptionSelect={(_, d) =>
                  setDesktopLyrics({
                    taskbarAlign: (d.optionValue || 'left') as 'left' | 'center' | 'right',
                  })
                }
                style={{ minWidth: 180 }}
              >
                <Option value="left">左侧</Option>
                <Option value="center">居中</Option>
                <Option value="right">托盘左侧</Option>
              </Dropdown>
            </div>
            <div className="win-setting-row">
              <span>显示宽度 ({desktopLyrics.taskbarWidth} px)</span>
              <input
                type="range"
                className="win-range"
                style={{
                  maxWidth: 180,
                  background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                    ((desktopLyrics.taskbarWidth - 220) / 540) * 100
                  }%, var(--win-stroke-strong) ${
                    ((desktopLyrics.taskbarWidth - 220) / 540) * 100
                  }%, var(--win-stroke-strong) 100%)`,
                }}
                min={220}
                max={760}
                step={10}
                value={desktopLyrics.taskbarWidth}
                onChange={(e) => setDesktopLyrics({ taskbarWidth: Number(e.target.value) })}
              />
            </div>
            <div className="win-setting-row">
              <span>
                水平微调 (
                {desktopLyrics.taskbarOffsetX >= 0
                  ? `+${desktopLyrics.taskbarOffsetX}`
                  : desktopLyrics.taskbarOffsetX}{' '}
                px)
              </span>
              <input
                type="range"
                className="win-range"
                style={{
                  maxWidth: 180,
                  background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                    ((desktopLyrics.taskbarOffsetX + 320) / 640) * 100
                  }%, var(--win-stroke-strong) ${
                    ((desktopLyrics.taskbarOffsetX + 320) / 640) * 100
                  }%, var(--win-stroke-strong) 100%)`,
                }}
                min={-320}
                max={320}
                step={8}
                value={desktopLyrics.taskbarOffsetX}
                onChange={(e) => setDesktopLyrics({ taskbarOffsetX: Number(e.target.value) })}
              />
            </div>
          </>
        )}

        {desktopLyrics.mode === 'floating' && (
          <div className="win-setting-row">
            <span>锁定鼠标穿透</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Switch
                checked={desktopLyrics.locked}
                onChange={(_, d) => setDesktopLyrics({ locked: d.checked })}
              />
              <Button
                appearance="subtle"
                size="small"
                onClick={() => setDesktopLyrics({ floatingX: null, floatingY: null })}
              >
                重置位置
              </Button>
            </div>
          </div>
        )}

        {desktopLyrics.mode !== 'taskbar' && (
          <div className="win-setting-row">
            <span>背景不透明度 ({Math.round(desktopLyrics.bgOpacity * 100)}%)</span>
            <input
              type="range"
              className="win-range"
              style={{
                maxWidth: 180,
                background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                  (desktopLyrics.bgOpacity / 0.85) * 100
                }%, var(--win-stroke-strong) ${
                  (desktopLyrics.bgOpacity / 0.85) * 100
                }%, var(--win-stroke-strong) 100%)`,
              }}
              min={0}
              max={0.85}
              step={0.05}
              value={desktopLyrics.bgOpacity}
              onChange={(e) => setDesktopLyrics({ bgOpacity: Number(e.target.value) })}
            />
          </div>
        )}

        <div className="win-setting-row">
          <span>双行显示</span>
          <Dropdown
            value={
              desktopLyrics.subLineMode === 'auto'
                ? '自动（译文 / 音译）'
                : desktopLyrics.subLineMode === 'translation'
                ? '仅译文'
                : desktopLyrics.subLineMode === 'roman'
                ? '仅音译'
                : desktopLyrics.subLineMode === 'next'
                ? '下一句预告'
                : '单行'
            }
            selectedOptions={[desktopLyrics.subLineMode]}
            onOptionSelect={(_, d) =>
              setDesktopLyrics({
                subLineMode: (d.optionValue || 'auto') as
                  | 'auto'
                  | 'translation'
                  | 'roman'
                  | 'next'
                  | 'none',
              })
            }
            style={{ minWidth: 180 }}
          >
            <Option value="auto">自动（译文 / 音译）</Option>
            <Option value="translation">仅译文</Option>
            <Option value="roman">仅音译</Option>
            <Option value="next">下一句预告</Option>
            <Option value="none">单行</Option>
          </Dropdown>
        </div>

        <div className="win-setting-row">
          <span>显示专辑封面</span>
          <Switch
            checked={desktopLyrics.showAlbumArt}
            onChange={(_, d) => setDesktopLyrics({ showAlbumArt: d.checked })}
          />
        </div>
        <div className="win-setting-row">
          <span>逐字扫色高亮</span>
          <Switch
            checked={desktopLyrics.karaokeSweep}
            onChange={(_, d) => setDesktopLyrics({ karaokeSweep: d.checked })}
          />
        </div>
        <div className="win-setting-row">
          <span>文字柔光</span>
          <Switch
            checked={desktopLyrics.glowEffect}
            onChange={(_, d) => setDesktopLyrics({ glowEffect: d.checked })}
          />
        </div>
        <div className="win-setting-row">
          <span>文字描边</span>
          <Switch
            checked={desktopLyrics.textStroke}
            onChange={(_, d) => setDesktopLyrics({ textStroke: d.checked })}
          />
        </div>
        <div className="win-setting-row">
          <span>切行平滑过渡</span>
          <Switch
            checked={desktopLyrics.lineTransition}
            onChange={(_, d) => setDesktopLyrics({ lineTransition: d.checked })}
          />
        </div>
        <div className="win-setting-row">
          <span>暂停时自动隐藏</span>
          <Switch
            checked={desktopLyrics.autoHideWhenPaused}
            onChange={(_, d) => setDesktopLyrics({ autoHideWhenPaused: d.checked })}
          />
        </div>

        <div className="win-setting-row">
          <span>字体</span>
          <Dropdown
            value={
              desktopLyrics.fontFamily === 'Microsoft YaHei UI'
                ? '微软雅黑 UI'
                : desktopLyrics.fontFamily === 'Segoe UI Variable Display'
                ? 'Segoe UI Variable'
                : desktopLyrics.fontFamily === 'SimHei'
                ? '黑体'
                : desktopLyrics.fontFamily === 'SimSun'
                ? '宋体'
                : '楷体'
            }
            selectedOptions={[desktopLyrics.fontFamily]}
            onOptionSelect={(_, d) =>
              setDesktopLyrics({ fontFamily: d.optionValue || 'Microsoft YaHei UI' })
            }
            style={{ minWidth: 180 }}
          >
            <Option value="Microsoft YaHei UI">微软雅黑 UI</Option>
            <Option value="Segoe UI Variable Display">Segoe UI Variable</Option>
            <Option value="SimHei">黑体</Option>
            <Option value="SimSun">宋体</Option>
            <Option value="KaiTi">楷体</Option>
          </Dropdown>
        </div>

        <div className="win-setting-row">
          <span>字体大小 ({desktopLyrics.fontSize} px)</span>
          <input
            type="range"
            className="win-range"
            style={{
              maxWidth: 180,
              background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                ((desktopLyrics.fontSize - 12) / 22) * 100
              }%, var(--win-stroke-strong) ${
                ((desktopLyrics.fontSize - 12) / 22) * 100
              }%, var(--win-stroke-strong) 100%)`,
            }}
            min={12}
            max={34}
            step={1}
            value={desktopLyrics.fontSize}
            onChange={(e) => setDesktopLyrics({ fontSize: Number(e.target.value) })}
          />
        </div>

        <div className="win-setting-row">
          <span>字重</span>
          <Dropdown
            value={
              desktopLyrics.fontWeight >= 700
                ? '粗体'
                : desktopLyrics.fontWeight >= 600
                ? '半粗'
                : desktopLyrics.fontWeight >= 500
                ? '中等'
                : '标准'
            }
            selectedOptions={[String(desktopLyrics.fontWeight)]}
            onOptionSelect={(_, d) =>
              setDesktopLyrics({ fontWeight: Number(d.optionValue || 500) })
            }
            style={{ minWidth: 180 }}
          >
            <Option value="400">标准</Option>
            <Option value="500">中等</Option>
            <Option value="600">半粗</Option>
            <Option value="700">粗体</Option>
          </Dropdown>
        </div>

        <div className="win-setting-row">
          <span>文字配色</span>
          <Dropdown
            value={
              desktopLyrics.colorMode === 'auto'
                ? '跟随系统'
                : desktopLyrics.colorMode === 'accent'
                ? '系统强调色'
                : desktopLyrics.colorMode === 'chameleon'
                ? '封面取色'
                : desktopLyrics.colorMode === 'white'
                ? '纯白'
                : '深黑'
            }
            selectedOptions={[desktopLyrics.colorMode]}
            onOptionSelect={(_, d) =>
              setDesktopLyrics({
                colorMode: (d.optionValue || 'auto') as
                  | 'auto'
                  | 'accent'
                  | 'chameleon'
                  | 'white'
                  | 'dark',
              })
            }
            style={{ minWidth: 180 }}
          >
            <Option value="auto">跟随系统</Option>
            <Option value="accent">系统强调色</Option>
            <Option value="chameleon">封面取色</Option>
            <Option value="white">纯白</Option>
            <Option value="dark">深黑</Option>
          </Dropdown>
        </div>

        <div className="win-setting-row">
          <span>
            歌词时间偏移 (
            {desktopLyrics.lyricOffsetMs >= 0
              ? `+${(desktopLyrics.lyricOffsetMs / 1000).toFixed(1)}`
              : (desktopLyrics.lyricOffsetMs / 1000).toFixed(1)}{' '}
            s)
          </span>
          <input
            type="range"
            className="win-range"
            style={{
              maxWidth: 180,
              background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                ((desktopLyrics.lyricOffsetMs + 3000) / 6000) * 100
              }%, var(--win-stroke-strong) ${
                ((desktopLyrics.lyricOffsetMs + 3000) / 6000) * 100
              }%, var(--win-stroke-strong) 100%)`,
            }}
            min={-3000}
            max={3000}
            step={100}
            value={desktopLyrics.lyricOffsetMs}
            onChange={(e) => setDesktopLyrics({ lyricOffsetMs: Number(e.target.value) })}
          />
        </div>

        <div className="win-setting-row">
          <span>全局歌词快捷键</span>
          <Switch
            checked={desktopLyrics.globalHotkeys}
            onChange={(_, d) => setDesktopLyrics({ globalHotkeys: d.checked })}
          />
        </div>

        <div className="win-setting-row">
          <span>歌词源优先级</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {lyricProviderOrder.map((pid, idx) => (
              <Button
                key={pid}
                size="small"
                appearance="secondary"
                onClick={() => moveProvider(idx, idx === 0 ? 1 : -1)}
                title="点击调整顺序"
              >
                {idx + 1}. {PROVIDER_LABELS[pid]}
              </Button>
            ))}
          </div>
        </div>

        <div className="win-setting-row" style={{ marginBottom: 0 }}>
          <span>配置文件</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button appearance="secondary" size="small" onClick={handleExportLyricsConfig}>
              导出 JSON
            </Button>
            <Button appearance="secondary" size="small" onClick={handleImportLyricsConfig}>
              导入 JSON
            </Button>
          </div>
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
          <span>关闭窗口时最小化到托盘</span>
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
            <div>Windows 高清 SMTC</div>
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

        <div className="win-setting-row">
          <div>
            <div>外部播放器歌词同步</div>
            {externalMedia?.active && (
              <div style={{ fontSize: 12, color: 'var(--win-accent)' }}>
                {externalMedia.title} - {externalMedia.artist}
              </div>
            )}
          </div>
          <Switch
            checked={externalSmtcEnabled}
            onChange={(_, d) => setExternalSmtcEnabled(d.checked)}
          />
        </div>

        <div className="win-setting-row">
          <span>Discord Rich Presence</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {discordRpcEnabled && (
              <Input
                size="small"
                style={{ width: 170 }}
                placeholder="App Client ID（可选）"
                value={discordClientId}
                onChange={(_, d) => setDiscordRpc(true, d.value)}
              />
            )}
            <Switch
              checked={discordRpcEnabled}
              onChange={(_, d) => setDiscordRpc(d.checked)}
            />
          </div>
        </div>

        <div className="win-setting-row">
          <span>Last.fm Scrobble</span>
          <Switch
            checked={lastFm.enabled}
            onChange={(_, d) => setLastFm({ enabled: d.checked })}
          />
        </div>

        {lastFm.enabled && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
            <Input
              size="small"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="API Key"
              value={lastFm.apiKey}
              onChange={(_, d) => setLastFm({ apiKey: d.value })}
            />
            <Input
              size="small"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="API Secret"
              type="password"
              value={lastFm.apiSecret}
              onChange={(_, d) => setLastFm({ apiSecret: d.value })}
            />
            <Input
              size="small"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="Session Key"
              type="password"
              value={lastFm.sessionKey}
              onChange={(_, d) => setLastFm({ sessionKey: d.value })}
            />
          </div>
        )}

        <div className="win-shortcut-grid">
          <div className="win-shortcut-item"><span>播放 / 暂停</span><kbd>Space</kbd></div>
          <div className="win-shortcut-item"><span>全局搜索</span><kbd>Ctrl + F</kbd></div>
          <div className="win-shortcut-item"><span>播放页全屏</span><kbd>F11</kbd></div>
          <div className="win-shortcut-item"><span>退出全屏</span><kbd>Esc</kbd></div>
          <div className="win-shortcut-item"><span>歌词显隐</span><kbd>Ctrl + Alt + H</kbd></div>
          <div className="win-shortcut-item"><span>锁定穿透</span><kbd>Ctrl + Alt + C</kbd></div>
          <div className="win-shortcut-item"><span>切换模式</span><kbd>Ctrl + Alt + M</kbd></div>
          <div className="win-shortcut-item"><span>全局播控</span><kbd>Ctrl + Alt + P</kbd></div>
          <div className="win-shortcut-item"><span>全局上一首</span><kbd>Ctrl + Alt + ←</kbd></div>
          <div className="win-shortcut-item"><span>全局下一首</span><kbd>Ctrl + Alt + →</kbd></div>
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
            lineHeight: 1.7,
          }}
        >
          <div style={{ marginBottom: 6, fontWeight: 600, color: 'var(--win-text-primary)' }}>
            开源致谢
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px' }}>
            {[
              { name: 'Tauri 2', url: 'https://github.com/tauri-apps/tauri' },
              { name: 'Fluent UI', url: 'https://github.com/microsoft/fluentui' },
              { name: 'React', url: 'https://github.com/facebook/react' },
              { name: 'Vite', url: 'https://github.com/vitejs/vite' },
              { name: 'Zustand', url: 'https://github.com/pmndrs/zustand' },
              { name: 'window-vibrancy', url: 'https://github.com/tauri-apps/window-vibrancy' },
              { name: 'AMLL', url: 'https://github.com/amll-dev/applemusic-like-lyrics' },
              { name: 'NeteaseCloudMusicApiEnhanced', url: 'https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced' },
              { name: 'LX Music', url: 'https://github.com/lyswhut/lx-music-desktop' },
              { name: 'LRCLIB', url: 'https://github.com/tranxuanthang/lrclib' },
              { name: 'BetterLyrics', url: 'https://github.com/jayfunc/BetterLyrics' },
              { name: 'Folia', url: 'https://github.com/chthollyphile/folia-major' },
              { name: 'windows-rs', url: 'https://github.com/microsoft/windows-rs' },
              { name: 'lofty-rs', url: 'https://github.com/Serial-ATA/lofty-rs' },
              { name: 'Tokio', url: 'https://github.com/tokio-rs/tokio' },
              { name: 'Reqwest', url: 'https://github.com/seanmonstar/reqwest' },
              { name: 'Express', url: 'https://github.com/expressjs/express' },
            ].map((item) => (
              <a
                key={item.name}
                href={item.url}
                onClick={(e) => {
                  e.preventDefault();
                  handleOpenExternal(item.url);
                }}
                style={{
                  color: 'var(--win-accent)',
                  textDecoration: 'none',
                  cursor: 'pointer',
                }}
              >
                {item.name}
              </a>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
