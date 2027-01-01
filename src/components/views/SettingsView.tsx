import React, { useEffect, useState } from 'react';
import { Button, Checkbox, Dropdown, Input, Option, Switch } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  ChevronDown16Regular,
  ChevronUp16Regular,
  Cloud20Regular,
  Color20Regular,
  Delete16Regular,
  Desktop20Regular,
  Folder20Regular,
  FolderOpen16Regular,
  Heart20Regular,
  Info20Regular,
  Keyboard20Regular,
  Open16Regular,
  PlugConnected20Regular,
  ShieldCheckmark20Regular,
  SlideText20Regular,
  TextQuote20Regular,
  Window20Regular,
} from '@fluentui/react-icons';
import { open, save } from '@tauri-apps/plugin-dialog';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import {
  automixAiApi,
  cacheApi,
  clearCoverCache,
  getCacheInfo,
  getSmtcStatus,
  isTauri,
  openDownloadFolder,
  pickTextFileForReadNative,
  pickTextFileForWriteNative,
  pruneCoverCache,
  quitApp,
  readTextFileNative,
  setCloseToTray as syncCloseToTray,
  setWindowBackdrop,
  syncSmtcMetadata,
  writeTextFileNative,
  type AudioCacheStats,
  type AutomixAiStatus,
} from '../../services/api';
import { DEFAULT_GLOBAL_HOTKEYS, usePlayerStore } from '../../store/playerStore';
import { audioEngine } from '../../services/audioEngine';
import { rustAudioBridge, type MeloMlStatus } from '../../services/audio/rustAudioBridge';
import type { AccentColorMode, BackdropMode, GlobalHotkeysConfig } from '../../types/music';
import { formatKeyboardShortcutEvent } from '../../utils/smartPlaylists';
import { describeSmartShuffleDims } from '../../utils/smartShuffle';
import { MeloLogo } from '../MeloLogo';
import {
  getCustomFontFileName,
  UI_FONT_PRESETS,
  type UiFontPresetId,
} from '../../data/fontPresets';
import { ComponentLibraryView } from './ComponentLibraryView';
import { AdvancedAudioAndRemoteSection } from '../settings/AdvancedAudioAndRemoteSection';
import {
  APP_VERSION,
  DEFAULT_RELEASES_URL,
  UPDATE_REPO,
  checkLatestRelease,
  downloadVerifiedUpdate,
  isTrustedReleaseUrl,
  type ReleaseUpdateInfo,
} from '../../services/updater';
import {
  AudioCacheIcon,
  AudioOutputDeviceIcon,
  BackupTransferIcon,
  CoverImageCacheIcon,
  CrossfadeWaveIcon,
  FolderScanIcon,
  HiResQualityIcon,
  LoudnessBalanceIcon,
  StorageGaugeIcon,
} from '../icons/CustomIcons';

const OPEN_SOURCE_CREDITS: Array<{ name: string; url: string }> = [
  { name: 'Tauri 2', url: 'https://github.com/tauri-apps/tauri' },
  { name: 'Fluent UI', url: 'https://github.com/microsoft/fluentui' },
  { name: 'React', url: 'https://github.com/facebook/react' },
  { name: 'Vite', url: 'https://github.com/vitejs/vite' },
  { name: 'Zustand', url: 'https://github.com/pmndrs/zustand' },
  { name: 'window-vibrancy', url: 'https://github.com/tauri-apps/window-vibrancy' },
  { name: 'SaltUI', url: 'https://github.com/Moriafly/SaltUI' },
  { name: 'AMLL Lyric', url: 'https://github.com/amll-dev/applemusic-like-lyrics' },
  { name: 'AMLL TTML Database', url: 'https://github.com/amll-dev/amll-ttml-db' },
  { name: 'NeteaseCloudMusicApiEnhanced', url: 'https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced' },
  { name: 'LX Music', url: 'https://github.com/lyswhut/lx-music-desktop' },
  { name: 'LRCLIB', url: 'https://github.com/tranxuanthang/lrclib' },
  { name: 'BetterLyrics', url: 'https://github.com/jayfunc/BetterLyrics' },
  { name: 'Folia', url: 'https://github.com/chthollyphile/folia-major' },
  { name: 'YumaPlayer', url: 'https://github.com/MuwMx/YumaPlayer' },
  { name: 'Mixxx', url: 'https://github.com/mixxxdj/mixxx' },
  { name: 'Demucs', url: 'https://github.com/facebookresearch/demucs' },
  { name: 'beat_this', url: 'https://github.com/CPJKU/beat_this' },
  { name: 'LAION-AI CLAP', url: 'https://github.com/LAION-AI/CLAP' },
  { name: 'ONNX Runtime (ort)', url: 'https://github.com/pykeio/ort' },
  { name: 'tract', url: 'https://github.com/sonos/tract' },
  { name: 'AutoEq', url: 'https://github.com/jaakkopasanen/AutoEq' },
  { name: 'OpenRGB', url: 'https://gitlab.com/CalcProgrammer1/OpenRGB' },
  { name: 'Home Assistant', url: 'https://github.com/home-assistant/core' },
  { name: 'audioMotion-analyzer', url: 'https://github.com/hvianna/audioMotion-analyzer' },
  { name: 'Inter', url: 'https://github.com/rsms/inter' },
  { name: 'Noto Sans SC', url: 'https://github.com/notofonts/noto-cjk' },
  { name: 'uv', url: 'https://github.com/astral-sh/uv' },
  { name: 'windows-rs', url: 'https://github.com/microsoft/windows-rs' },
  { name: 'lofty-rs', url: 'https://github.com/Serial-ATA/lofty-rs' },
  { name: 'Tokio', url: 'https://github.com/tokio-rs/tokio' },
  { name: 'Reqwest', url: 'https://github.com/seanmonstar/reqwest' },
  { name: 'Express', url: 'https://github.com/expressjs/express' },
];

interface SettingsCardProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
}

const SettingsCard: React.FC<SettingsCardProps> = ({ icon, title, description, control }) => (
  <div className="win-settings-card">
    <div className="win-settings-card-main">
      {icon && <span className="win-settings-icon">{icon}</span>}
      <div className="win-settings-text">
        <div className="win-settings-title">{title}</div>
        {description && <div className="win-settings-desc">{description}</div>}
      </div>
    </div>
    {control && <div className="win-settings-control">{control}</div>}
  </div>
);

interface SettingsExpanderProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  headerControl?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onToggle?: (next: boolean) => void;
  children: React.ReactNode;
}

const SettingsExpander: React.FC<SettingsExpanderProps> = ({
  icon,
  title,
  description,
  headerControl,
  defaultOpen = false,
  open,
  onToggle,
  children,
}) => {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open !== undefined ? open : internalOpen;
  const toggle = () => {
    const next = !isOpen;
    if (onToggle) onToggle(next);
    else setInternalOpen(next);
  };

  return (
    <div className="win-settings-expander">
      <div className="win-settings-expander-header" onClick={toggle}>
        <div className="win-settings-card-main">
          {icon && <span className="win-settings-icon">{icon}</span>}
          <div className="win-settings-text">
            <div className="win-settings-title">{title}</div>
            {description && <div className="win-settings-desc">{description}</div>}
          </div>
        </div>
        <div className="win-settings-control" onClick={(e) => e.stopPropagation()}>
          {headerControl}
          <button
            type="button"
            className="win-settings-chevron"
            aria-label={isOpen ? '收起' : '展开'}
            onClick={toggle}
          >
            {isOpen ? <ChevronUp16Regular /> : <ChevronDown16Regular />}
          </button>
        </div>
      </div>
      {isOpen && <div className="win-settings-expander-body">{children}</div>}
    </div>
  );
};

interface SettingsSubRowProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
}

const SettingsSubRow: React.FC<SettingsSubRowProps> = ({ title, description, control }) => (
  <div className="win-settings-subrow">
    <div className="win-settings-text">
      <div className="win-settings-title">{title}</div>
      {description && <div className="win-settings-desc">{description}</div>}
    </div>
    {control && <div className="win-settings-control">{control}</div>}
  </div>
);

export const SettingsView: React.FC = () => {
  const darkMode = usePlayerStore((s) => s.darkMode);
  const setDarkMode = usePlayerStore((s) => s.setDarkMode);
  const backdrop = usePlayerStore((s) => s.backdrop);
  const setBackdrop = usePlayerStore((s) => s.setBackdrop);
  const accentColorMode = usePlayerStore((s) => s.accentColorMode);
  const setAccentColorMode = usePlayerStore((s) => s.setAccentColorMode);
  const customAccentColor = usePlayerStore((s) => s.customAccentColor);
  const setCustomAccentColor = usePlayerStore((s) => s.setCustomAccentColor);
  const uiFontPreset = usePlayerStore((s) => s.uiFontPreset);
  const customUiFont = usePlayerStore((s) => s.customUiFont);
  const setUiFont = usePlayerStore((s) => s.setUiFont);
  const autoScanLocal = usePlayerStore((s) => s.autoScanLocal);
  const setAutoScanLocal = usePlayerStore((s) => s.setAutoScanLocal);
  const neteaseQuality = usePlayerStore((s) => s.neteaseQuality);
  const setNeteaseQuality = usePlayerStore((s) => s.setNeteaseQuality);
  const lxQuality = usePlayerStore((s) => s.lxQuality);
  const setLxQuality = usePlayerStore((s) => s.setLxQuality);
  const autoLxFallback = usePlayerStore((s) => s.autoLxFallback);
  const setAutoLxFallback = usePlayerStore((s) => s.setAutoLxFallback);
  const transitionMode = usePlayerStore((s) => s.transitionMode);
  const setTransitionMode = usePlayerStore((s) => s.setTransitionMode);
  const flowMixProfile = usePlayerStore((s) => s.flowMixProfile);
  const setFlowMixProfile = usePlayerStore((s) => s.setFlowMixProfile);
  const lastMixStatus = usePlayerStore((s) => s.lastMixStatus);
  const smartShuffleDims = usePlayerStore((s) => s.smartShuffleDims);
  const setSmartShuffleModalOpen = usePlayerStore((s) => s.setSmartShuffleModalOpen);
  const crossfadeSeconds = usePlayerStore((s) => s.crossfadeSeconds);
  const setCrossfadeSeconds = usePlayerStore((s) => s.setCrossfadeSeconds);
  const automixExpressive = usePlayerStore((s) => s.automixExpressive);
  const setAutomixExpressive = usePlayerStore((s) => s.setAutomixExpressive);
  const automixVisualRing = usePlayerStore((s) => s.automixVisualRing);
  const setAutomixVisualRing = usePlayerStore((s) => s.setAutomixVisualRing);
  const automixVisualBorder = usePlayerStore((s) => s.automixVisualBorder);
  const setAutomixVisualBorder = usePlayerStore((s) => s.setAutomixVisualBorder);
  const autoBestLyrics = usePlayerStore((s) => s.autoBestLyrics);
  const setAutoBestLyrics = usePlayerStore((s) => s.setAutoBestLyrics);
  const keepNativeWordLyrics = usePlayerStore((s) => s.keepNativeWordLyrics);
  const setKeepNativeWordLyrics = usePlayerStore((s) => s.setKeepNativeWordLyrics);
  const likeTargetMode = usePlayerStore((s) => s.likeTargetMode);
  const setLikeTargetMode = usePlayerStore((s) => s.setLikeTargetMode);
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const setCloseToTray = usePlayerStore((s) => s.setCloseToTray);
  const desktopLyrics = usePlayerStore((s) => s.desktopLyrics);
  const setDesktopLyrics = usePlayerStore((s) => s.setDesktopLyrics);
  const externalSmtcEnabled = usePlayerStore((s) => s.externalSmtcEnabled);
  const setExternalSmtcEnabled = usePlayerStore((s) => s.setExternalSmtcEnabled);
  const externalMedia = usePlayerStore((s) => s.externalMedia);
  const discordRpcEnabled = usePlayerStore((s) => s.discordRpcEnabled);
  const discordClientId = usePlayerStore((s) => s.discordClientId);
  const setDiscordRpc = usePlayerStore((s) => s.setDiscordRpc);
  const lastFm = usePlayerStore((s) => s.lastFm);
  const setLastFm = usePlayerStore((s) => s.setLastFm);
  const neteaseScrobbleEnabled = usePlayerStore((s) => s.neteaseScrobbleEnabled);
  const setNeteaseScrobbleEnabled = usePlayerStore((s) => s.setNeteaseScrobbleEnabled);
  const primarySource = usePlayerStore((s) => s.primarySource);
  const setPrimarySource = usePlayerStore((s) => s.setPrimarySource);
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
  const cacheMaxBytes = usePlayerStore((s) => s.cacheMaxBytes);
  const setCacheMaxBytes = usePlayerStore((s) => s.setCacheMaxBytes);
  const audioCacheEnabled = usePlayerStore((s) => s.audioCacheEnabled);
  const setAudioCacheEnabled = usePlayerStore((s) => s.setAudioCacheEnabled);
  const downloadSubfolderByCollection = usePlayerStore((s) => s.downloadSubfolderByCollection);
  const setDownloadSubfolderByCollection = usePlayerStore(
    (s) => s.setDownloadSubfolderByCollection
  );
  const downloadWithLyrics = usePlayerStore((s) => s.downloadWithLyrics);
  const setDownloadWithLyrics = usePlayerStore((s) => s.setDownloadWithLyrics);
  const loudnessNormalization = usePlayerStore((s) => s.loudnessNormalization);
  const setLoudnessNormalization = usePlayerStore((s) => s.setLoudnessNormalization);
  const audioOutputDeviceId = usePlayerStore((s) => s.audioOutputDeviceId);
  const globalHotkeys = usePlayerStore((s) => s.globalHotkeys);
  const setGlobalHotkeys = usePlayerStore((s) => s.setGlobalHotkeys);
  const exportBackupData = usePlayerStore((s) => s.exportBackupData);
  const importBackupData = usePlayerStore((s) => s.importBackupData);
  const showToast = usePlayerStore((s) => s.showToast);

  const [recordingHotkey, setRecordingHotkey] = useState<keyof Omit<GlobalHotkeysConfig, 'enabled'> | null>(null);

  const [settingsTab, setSettingsTab] = useState<'general' | 'components' | 'about'>('general');
  const [transitionOpen, setTransitionOpen] = useState(transitionMode !== 'off');
  const [cacheInfo, setCacheInfo] = useState({
    cacheBytes: 0,
    cacheFiles: 0,
    downloadDir: 'Music\\MeloMusic',
  });
  const [audioCacheStats, setAudioCacheStats] = useState<AudioCacheStats | null>(null);
  const [outputDevices, setOutputDevices] = useState<
    Array<{ deviceId: string; label: string; isDefault?: boolean }>
  >([]);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [checkingAi, setCheckingAi] = useState(false);
  const [aiStatus, setAiStatus] = useState<AutomixAiStatus | null>(null);
  const [mlStatus, setMlStatus] = useState<MeloMlStatus | null>(null);

  useEffect(() => {
    rustAudioBridge.getMlStatus().then(setMlStatus).catch(() => {});
  }, []);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<{
    status: 'latest' | 'available' | 'error';
    text: string;
    url?: string;
    info?: ReleaseUpdateInfo;
  } | null>(null);

  const refreshCache = () => {
    getCacheInfo().then(setCacheInfo).catch(() => {});
    cacheApi.stats().then(setAudioCacheStats).catch(() => {});
  };

  const handleChangeCacheLimit = async (nextBytes: number) => {
    setCacheMaxBytes(nextBytes);
    try {
      const updated = await cacheApi.setConfig({ maxBytes: nextBytes, audioCacheEnabled });
      setAudioCacheStats(updated);
      if (nextBytes > 0) {
        await pruneCoverCache(nextBytes);
      }
      refreshCache();
      showToast(
        nextBytes === 0
          ? '缓存上限已设为不限制'
          : `缓存上限已调整为 ${nextBytes >= 1073741824 ? `${nextBytes / 1073741824} GB` : `${Math.round(nextBytes / 1048576)} MB`}`
      );
    } catch {
      showToast('已保存缓存上限设置');
    }
  };

  const handleToggleAudioCache = async (enabled: boolean) => {
    setAudioCacheEnabled(enabled);
    try {
      const updated = await cacheApi.setConfig({ maxBytes: cacheMaxBytes, audioCacheEnabled: enabled });
      setAudioCacheStats(updated);
    } catch {}
  };

  const handleClearAudioCache = async () => {
    try {
      await cacheApi.clearAudioCache();
      refreshCache();
      showToast('已清理音频缓存');
    } catch {
      showToast('清理音频缓存失败');
    }
  };

  const handleExportBackup = async () => {
    const content = exportBackupData();
    const defaultName = `Melo-Backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (!isTauri()) {
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = defaultName;
      a.click();
      showToast('已导出备份文件');
      return;
    }
    try {
      const path = await pickTextFileForWriteNative('导出 Melo 备份文件', defaultName, ['json']);
      if (!path) return;
      await writeTextFileNative(path, content);
      showToast('已导出完整歌单与设置备份');
    } catch (err: any) {
      showToast(err?.message || '导出备份失败');
    }
  };

  const handleImportBackup = async () => {
    if (!isTauri()) {
      showToast('请在桌面端导入备份文件');
      return;
    }
    try {
      const selected = await pickTextFileForReadNative('选择 Melo 备份文件 (.json)', ['json']);
      if (!selected) return;
      const raw = await readTextFileNative(selected);
      const res = importBackupData(raw);
      audioEngine.syncGlobalHotkeys();
      showToast(`已恢复备份：${res.playlists} 个歌单、${res.smarts} 个智能歌单、${res.likes} 首收藏`);
    } catch (err: any) {
      showToast(err?.message || '导入备份失败');
    }
  };

  const updateHotkeyField = (patch: Partial<GlobalHotkeysConfig>) => {
    setGlobalHotkeys(patch);
    window.setTimeout(() => {
      audioEngine.syncGlobalHotkeys().then((res) => {
        if (res && res.failed.length > 0) {
          showToast(`部分快捷键格式无效：${res.failed.join(', ')}`);
        }
      });
    }, 30);
  };

  const refreshAiStatus = async (manual = false) => {
    if (manual) setCheckingAi(true);
    try {
      const res = await automixAiApi.status();
      setAiStatus(res);
      if (manual) {
        if (res.ready) {
          showToast('AI 混音组件已就绪，可以直接使用 Ultra 模式');
        } else if (res.installing) {
          showToast('AI 混音组件正在后台下载配置中…');
        } else {
          showToast('尚未安装 AI 混音组件，可点击「一键下载组件」自动配置');
        }
      }
    } catch {
      if (manual) showToast('检测失败，请确认后台服务已启动');
    } finally {
      if (manual) setCheckingAi(false);
    }
  };

  useEffect(() => {
    getSmtcStatus().then(setSmtcStatus).catch(() => {});
    refreshCache();
    refreshAiStatus();
    audioEngine.listAudioOutputDevices().then(setOutputDevices).catch(() => {});
  }, []);

  useEffect(() => {
    if (!aiStatus?.installing) return;
    const id = window.setInterval(() => {
      refreshAiStatus();
    }, 2000);
    return () => window.clearInterval(id);
  }, [aiStatus?.installing]);

  const handleSetupAi = async () => {
    try {
      await automixAiApi.setup();
      refreshAiStatus();
      showToast('已开始在后台自动下载配置 AI 混音组件');
    } catch (err: any) {
      showToast(err?.message || '启动下载失败');
    }
  };

  const handleClearStemCache = async () => {
    try {
      await automixAiApi.clearCache();
      refreshAiStatus();
      showToast('已清理 AI 分轨缓存');
    } catch {
      showToast('清理失败');
    }
  };

  const handleBackdropChange = (mode: BackdropMode) => {
    setBackdrop(mode);
    setWindowBackdrop(mode, darkMode);
  };

  const handleThemeToggle = (checked: boolean) => {
    setDarkMode(checked);
    setWindowBackdrop(backdrop, checked);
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
    setCheckingUpdate(true);
    setUpdateResult(null);
    try {
      const info = await checkLatestRelease();
      if (!info) throw new Error('未获取到版本信息');
      if (info.hasUpdate) {
        const safeUrl = isTrustedReleaseUrl(info.releaseUrl)
          ? info.releaseUrl
          : DEFAULT_RELEASES_URL;
        setUpdateResult({
          status: 'available',
          text: info.expectedSha256
            ? `发现新版本 ${info.version}（当前 v${APP_VERSION}，已获取 SHA256 校验值）`
            : `发现新版本 ${info.version}（当前 v${APP_VERSION}，未提供 SHA256，请前往 Release 页下载）`,
          url: safeUrl,
          info,
        });
      } else {
        setUpdateResult({ status: 'latest', text: `当前已是最新版本 v${APP_VERSION}` });
      }
    } catch (err: any) {
      setUpdateResult({
        status: 'error',
        text: `检查更新失败：${err?.message || '网络异常'}`,
        url: `https://github.com/${UPDATE_REPO}/releases`,
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallVerifiedUpdate = async () => {
    const info = updateResult?.info;
    if (!info) return;
    if (!isTauri() || !info.downloadUrl || !info.assetName || !info.expectedSha256) {
      const safeUrl = isTrustedReleaseUrl(info.releaseUrl)
        ? info.releaseUrl
        : DEFAULT_RELEASES_URL;
      await handleOpenExternal(safeUrl);
      return;
    }
    setDownloadingUpdate(true);
    try {
      const verifiedPath = await downloadVerifiedUpdate(info);
      showToast('安装包 SHA256 校验通过，正在启动安装程序');
      await openPath(verifiedPath);
    } catch (err: any) {
      const msg = String(err?.message || err || '更新下载或校验失败');
      showToast(msg);
      setUpdateResult({
        status: 'error',
        text: msg,
        url: isTrustedReleaseUrl(info.releaseUrl) ? info.releaseUrl : DEFAULT_RELEASES_URL,
      });
    } finally {
      setDownloadingUpdate(false);
    }
  };

  const backdropLabel =
    backdrop === 'mica'
      ? 'Mica'
      : backdrop === 'mica-alt'
      ? 'Mica Alt'
      : backdrop === 'acrylic'
      ? 'Acrylic'
      : '纯色';

  const neteaseQualityLabel =
    neteaseQuality === 'standard'
      ? '标准 (128k)'
      : neteaseQuality === 'exhigh'
      ? '极高 (HQ 320k)'
      : neteaseQuality === 'lossless'
      ? '无损 (SQ FLAC)'
      : neteaseQuality === 'hires'
      ? 'Hi-Res'
      : neteaseQuality === 'sky'
      ? '沉浸环绕声 (杜比/空间)'
      : '超清母带';

  const lxQualityLabel =
    lxQuality === '128k'
      ? '128k'
      : lxQuality === '320k'
      ? '320k (HQ)'
      : lxQuality === 'flac'
      ? 'FLAC (SQ)'
      : 'FLAC 24-bit (Hi-Res)';

  const likeTargetLabel =
    likeTargetMode === 'auto'
      ? '跟随歌曲原平台'
      : likeTargetMode === 'netease'
      ? '优先同步网易云 + 本地'
      : likeTargetMode === 'local'
      ? '仅收藏到本地喜欢'
      : '每次弹窗选择歌单';

  return (
    <div className="win-settings-shell">
      <div className="win-settings-topbar">
        <h1 className="win-page-title" style={{ margin: 0 }}>
          设置
        </h1>
        <div className="win-pivot-bar" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'general'}
            className={`win-pivot-btn ${settingsTab === 'general' ? 'active' : ''}`}
            onClick={() => setSettingsTab('general')}
          >
            常规
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'components'}
            className={`win-pivot-btn ${settingsTab === 'components' ? 'active' : ''}`}
            onClick={() => setSettingsTab('components')}
          >
            组件库
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'about'}
            className={`win-pivot-btn ${settingsTab === 'about' ? 'active' : ''}`}
            onClick={() => setSettingsTab('about')}
          >
            关于
          </button>
        </div>
      </div>

      {settingsTab === 'components' ? (
        <ComponentLibraryView />
      ) : settingsTab === 'about' ? (
        <div>
          <section className="win-settings-section">
            <h2 className="win-settings-section-title">应用信息与更新</h2>
            <div className="win-settings-stack">
              <div className="win-settings-card" style={{ padding: '16px 18px' }}>
                <div className="win-settings-card-main">
                  <MeloLogo size={44} />
                  <div className="win-settings-text">
                    <div style={{ fontSize: 17, fontWeight: 600 }}>Melo</div>
                    <div className="win-settings-desc">
                      版本 v{APP_VERSION} · GNU AGPL-3.0 · 开源免费软件（禁止闭源商用）
                    </div>
                  </div>
                </div>
                <div className="win-settings-control">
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

              <SettingsCard
                icon={<Info20Regular />}
                title="官方网站与开源仓库"
                description={
                  updateResult ? (
                    <span
                      style={{
                        color:
                          updateResult.status === 'available'
                            ? 'var(--win-accent)'
                            : updateResult.status === 'error'
                            ? '#ef4444'
                            : '#10b981',
                      }}
                    >
                      {updateResult.text}
                    </span>
                  ) : (
                    'wzy0v0.fun/#/melo · github.com/wzyzy0v0/Melo-Music'
                  )
                }
                control={
                  <>
                    {updateResult?.status === 'available' && updateResult.info ? (
                      <Button
                        appearance="primary"
                        size="small"
                        disabled={downloadingUpdate}
                        onClick={handleInstallVerifiedUpdate}
                      >
                        {downloadingUpdate
                          ? '下载并校验中…'
                          : isTauri() && updateResult.info.expectedSha256
                          ? '下载并校验安装包'
                          : '前往 Release 页'}
                      </Button>
                    ) : updateResult?.url ? (
                      <Button
                        appearance="primary"
                        size="small"
                        onClick={() => handleOpenExternal(updateResult.url!)}
                      >
                        前往 Release 页
                      </Button>
                    ) : null}
                    <Button
                      appearance="secondary"
                      size="small"
                      icon={<Open16Regular />}
                      onClick={() => handleOpenExternal('https://wzy0v0.fun/#/melo')}
                    >
                      官方网站
                    </Button>
                    <Button
                      appearance="subtle"
                      size="small"
                      icon={<Open16Regular />}
                      onClick={() => handleOpenExternal('https://github.com/wzyzy0v0/Melo-Music')}
                    >
                      GitHub 仓库
                    </Button>
                  </>
                }
              />
            </div>
          </section>

          <section className="win-settings-section">
            <h2 className="win-settings-section-title">法律免责声明与合规说明</h2>
            <div className="win-settings-expander">
              <div style={{ padding: '14px 18px', fontSize: 12.5, lineHeight: 1.75, color: 'var(--win-text-secondary)' }}>
                <div>1. <strong>AGPL-3.0 与非营利定位</strong>：Melo 遵循 GNU AGPL-3.0 协议开源，仅用于学习交流与个人曲库管理，不以营利为目的，不接受任何形式的捐赠、打赏、广告或商业合作，禁止闭源商用与收费倒卖。</div>
                <div>2. <strong>零版权托管与合规边界</strong>：软件自身不包含、不托管、不分发任何音频文件、歌词或第三方音源脚本；所有在线接口仅在本机作用于用户自有账号，严禁用于公开传播、屏蔽广告、绕过会员鉴权或破坏平台正常经营秩序。</div>
                <div>3. <strong>本地加密与零遥测</strong>：登录凭证与私有云密码经 Windows DPAPI + AES-256-GCM 加密后仅保存在本机用户目录，零云端收集与遥测；可选 Ultra 音轨分离模型由用户按需拉取并全程离线推理。</div>
                <div>4. <strong>第三方脚本与缓存清理</strong>：用户自行导入的脚本及私有云曲库权属责任由使用者自行承担；如因学习测试缓存了受版权保护的音频或歌词，请于 24 小时内彻底删除并支持正版。</div>
                <div>5. <strong>非官方隶属与侵权响应</strong>：本项目与各音乐服务商无任何隶属或赞助关系；权利人如有侵权疑虑，请通过 GitHub Issue 或 Security Advisory 联系，核实后第一时间配合处理。</div>
              </div>
            </div>
          </section>

          <section className="win-settings-section">
            <h2 className="win-settings-section-title">开源项目致谢</h2>
            <div className="win-settings-expander">
              <div style={{ padding: '14px 18px', display: 'flex', flexWrap: 'wrap', gap: '8px 16px', fontSize: 12.5 }}>
                {OPEN_SOURCE_CREDITS.map((item) => (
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
      ) : (
        <div>
          {/* Section 1: Appearance & Personalization */}
          <section className="win-settings-section">
            <h2 className="win-settings-section-title">外观与个性化</h2>
            <div className="win-settings-stack">
              <SettingsCard
                icon={<Color20Regular />}
                title="深色模式"
                control={
                  <Switch checked={darkMode} onChange={(_, d) => handleThemeToggle(d.checked)} />
                }
              />

              <SettingsCard
                icon={<Window20Regular />}
                title="窗口材质"
                control={
                  <div className="win-segmented">
                    {(
                      [
                        { id: 'mica', label: 'Mica' },
                        { id: 'mica-alt', label: 'Mica Alt' },
                        { id: 'acrylic', label: 'Acrylic' },
                        { id: 'none', label: '纯色' },
                      ] as Array<{ id: BackdropMode; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`win-segmented-btn ${backdrop === opt.id ? 'active' : ''}`}
                        onClick={() => handleBackdropChange(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                }
              />

              <SettingsCard
                icon={<TextQuote20Regular />}
                title="界面字体"
                control={
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    {uiFontPreset === 'custom' && (
                      <Button
                        appearance="secondary"
                        icon={<FolderOpen16Regular />}
                        onClick={async () => {
                          if (!isTauri()) return;
                          try {
                            const picked = await open({
                              multiple: false,
                              filters: [
                                { name: '字体文件', extensions: ['ttf', 'otf', 'woff2', 'woff'] },
                              ],
                            });
                            if (typeof picked === 'string' && picked) {
                              setUiFont('custom', picked);
                              showToast(`已应用字体：${getCustomFontFileName(picked)}`);
                            }
                          } catch {}
                        }}
                      >
                        {getCustomFontFileName(customUiFont) || '选择字体文件'}
                      </Button>
                    )}
                    <div className="win-segmented">
                      {UI_FONT_PRESETS.map((p) => {
                        const active =
                          (UI_FONT_PRESETS.some((x) => x.id === uiFontPreset)
                            ? uiFontPreset
                            : 'modern') === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`win-segmented-btn ${active ? 'active' : ''}`}
                            onClick={() => {
                              setUiFont(p.id);
                              if (p.id !== 'custom') {
                                showToast(`已切换字体：${p.label}`);
                              }
                            }}
                          >
                            {p.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                }
              />

              <SettingsExpander
                icon={<Color20Regular />}
                title="强调色"
                description={
                  accentColorMode === 'cover'
                    ? '跟随当前播放专辑封面动态取色'
                    : accentColorMode === 'system'
                    ? '跟随 Windows 系统主题色'
                    : `自定义色值 ${customAccentColor.toUpperCase()}`
                }
                defaultOpen={true}
              >
                <div style={{ padding: '4px 0 10px' }}>
                  <div className="win-accent-mode-group" role="radiogroup" aria-label="强调色来源">
                    {(
                      [
                        { id: 'cover', label: '专辑取色' },
                        { id: 'system', label: '跟随系统' },
                        { id: 'custom', label: '自定义' },
                      ] as Array<{ id: AccentColorMode; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={accentColorMode === opt.id}
                        className={`win-accent-mode-btn ${accentColorMode === opt.id ? 'active' : ''}`}
                        onClick={() => setAccentColorMode(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {accentColorMode === 'custom' && (
                    <div className="win-color-swatches-row">
                      <div className="win-color-swatches">
                        {[
                          { hex: '#0067C0', label: 'WinUI 蓝' },
                          { hex: '#3A587A', label: '雾蓝' },
                          { hex: '#2563EB', label: '钴蓝' },
                          { hex: '#0284C7', label: '天青' },
                          { hex: '#1F7A7A', label: '松石青' },
                          { hex: '#0D9488', label: '薄荷青' },
                          { hex: '#2E7D5B', label: '森林绿' },
                          { hex: '#657A34', label: '橄榄绿' },
                          { hex: '#B87A1E', label: '琥珀金' },
                          { hex: '#C86428', label: '焦糖橙' },
                          { hex: '#C84B52', label: '珊瑚红' },
                          { hex: '#DC2626', label: '绯红' },
                          { hex: '#BE3E74', label: '玫瑰粉' },
                          { hex: '#7C5CBF', label: '薰衣草' },
                          { hex: '#6E56CF', label: '紫罗兰' },
                          { hex: '#525866', label: '石墨灰' },
                        ].map((sw) => {
                          const selected =
                            customAccentColor.toUpperCase() === sw.hex.toUpperCase();
                          return (
                            <button
                              key={sw.hex}
                              type="button"
                              className={`win-color-swatch ${selected ? 'active' : ''}`}
                              style={{ background: sw.hex }}
                              title={sw.label}
                              aria-label={sw.label}
                              onClick={() => setCustomAccentColor(sw.hex)}
                            />
                          );
                        })}
                      </div>
                      <label className="win-custom-color-picker" title="打开系统取色器">
                        <input
                          type="color"
                          value={customAccentColor}
                          onChange={(e) => setCustomAccentColor(e.target.value.toUpperCase())}
                        />
                        <span>{customAccentColor.toUpperCase()}</span>
                      </label>
                    </div>
                  )}
                </div>
              </SettingsExpander>

              <SettingsCard
                icon={<FolderScanIcon />}
                title="启动时自动扫描本地音乐"
                control={
                  <Switch checked={autoScanLocal} onChange={(_, d) => setAutoScanLocal(d.checked)} />
                }
              />

              <SettingsExpander
                icon={<Cloud20Regular />}
                title="音源与侧栏"
                description="设置主音源与侧栏分组显示，更多音源可在组件库开启"
                defaultOpen={false}
              >
                {visibleSources.netease !== false && (
                  <div style={{ padding: '4px 0 12px' }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>选择主音源</div>
                    <div className="win-primary-picker">
                      {(
                        [
                          { id: 'netease', label: '网易云音乐', desc: '推荐 / 心动 / 云盘' },
                          { id: 'local', label: '本地音乐', desc: '无损 FLAC 与专辑墙' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`win-primary-option ${primarySource === opt.id ? 'active' : ''}`}
                          onClick={() => {
                            setPrimarySource(opt.id);
                            showToast(`已将「${opt.label}」设为主音源`);
                          }}
                        >
                          <span style={{ fontSize: 13, fontWeight: 600 }}>{opt.label}</span>
                          <span style={{ fontSize: 11.5, color: 'var(--win-text-secondary)' }}>
                            {opt.desc}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {(visibleSources.netease !== false ||
                  visibleSources.lx !== false ||
                  visibleSources.cloud !== false) && (
                  <SettingsSubRow
                    title="默认折叠侧栏「补充音源」分组"
                    control={
                      <Switch
                        checked={sidebarOnlineCollapsed}
                        onChange={(_, d) => setSidebarOnlineCollapsed(d.checked)}
                      />
                    }
                  />
                )}
                <SettingsSubRow
                  title="显示私有云 / NAS (WebDAV & Subsonic)"
                  control={
                    <Switch
                      checked={visibleSources.cloud !== false}
                      onChange={(_, d) => setSourceVisible('cloud', d.checked)}
                    />
                  }
                />
              </SettingsExpander>
            </div>
          </section>

          {/* Section 2: Playback & Transition */}
          <section className="win-settings-section">
            <h2 className="win-settings-section-title">播放与切歌过渡</h2>
            <div className="win-settings-stack">
              <SettingsExpander
                icon={<CrossfadeWaveIcon />}
                title="切歌过渡"
                description={
                  transitionMode === 'off'
                    ? '已关闭，曲目播完后直接切换下一首'
                    : transitionMode === 'crossfade'
                    ? `Crossfade · 固定 ${crossfadeSeconds} 秒等功率淡入淡出`
                    : `FlowMix ${
                        flowMixProfile === 'ultra'
                          ? 'Ultra'
                          : flowMixProfile === 'pro'
                          ? 'Pro'
                          : 'Lite'
                      } · ${
                        flowMixProfile === 'ultra'
                          ? 'AI 拆分人声与伴奏分别混音，衔接最自然'
                          : flowMixProfile === 'pro'
                          ? '自动识别节奏与静音，对齐鼓点平滑切歌'
                          : '极低占用，自动平滑衔接尾奏'
                      }`
                }
                open={transitionMode !== 'off' && transitionOpen}
                onToggle={(next) => {
                  if (transitionMode === 'off') {
                    setTransitionMode('smart');
                    setTransitionOpen(true);
                  } else {
                    setTransitionOpen(next);
                  }
                }}
                headerControl={
                  <Switch
                    checked={transitionMode !== 'off'}
                    onChange={(_, d) => {
                      setTransitionMode(d.checked ? 'smart' : 'off');
                      setTransitionOpen(d.checked);
                    }}
                  />
                }
              >
                <SettingsSubRow
                  title="过渡模式"
                  description={
                    transitionMode === 'smart'
                      ? 'FlowMix：按尾奏结构智能切入并做低频错峰，两首歌衔接干净不打架'
                      : 'Crossfade：按设定秒数匀速交叉淡入淡出'
                  }
                  control={
                    <div className="win-segmented">
                      <button
                        type="button"
                        className={`win-segmented-btn ${transitionMode === 'crossfade' ? 'active' : ''}`}
                        onClick={() => setTransitionMode('crossfade')}
                      >
                        Crossfade
                      </button>
                      <button
                        type="button"
                        className={`win-segmented-btn ${transitionMode === 'smart' ? 'active' : ''}`}
                        onClick={() => setTransitionMode('smart')}
                      >
                        FlowMix
                      </button>
                    </div>
                  }
                />

                {transitionMode === 'smart' && (
                  <>
                    <SettingsSubRow
                      title={
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span>FlowMix 档位</span>
                          {lastMixStatus && (
                            <span className="win-status-pill accent" title={lastMixStatus}>
                              {lastMixStatus}
                            </span>
                          )}
                          {mlStatus && (
                            <span
                              className={`win-status-pill ${mlStatus.melofluxLoaded ? 'accent' : ''}`}
                            >
                              {mlStatus.melofluxLoaded ? '智能混音已就绪' : '模型未就绪'}
                            </span>
                          )}
                        </div>
                      }
                      description={
                        flowMixProfile === 'ultra'
                          ? 'Ultra（极致）：AI 拆分人声与伴奏分别混音并自动对拍，未安装组件时自动使用 Pro'
                          : flowMixProfile === 'pro'
                          ? 'Pro（深度）：自动识别节奏与静音，对齐鼓点、跳过前奏空白并平衡音量'
                          : 'Lite（轻量）：极低占用，自动平滑衔接尾奏，不让两首歌低音打架'
                      }
                      control={
                        <div className="win-segmented">
                          <button
                            type="button"
                            className={`win-segmented-btn ${flowMixProfile === 'lite' ? 'active' : ''}`}
                            onClick={() => setFlowMixProfile('lite')}
                          >
                            Lite
                          </button>
                          <button
                            type="button"
                            className={`win-segmented-btn ${flowMixProfile === 'pro' ? 'active' : ''}`}
                            onClick={() => {
                              setFlowMixProfile('pro');
                              audioEngine.reanalyzeCurrentTrackForFlowMix();
                            }}
                          >
                            Pro
                          </button>
                          {(aiStatus?.ready || flowMixProfile === 'ultra') && (
                            <button
                              type="button"
                              className={`win-segmented-btn ${flowMixProfile === 'ultra' ? 'active' : ''}`}
                              onClick={() => {
                                setFlowMixProfile('ultra');
                                refreshAiStatus();
                                audioEngine.reanalyzeCurrentTrackForFlowMix();
                              }}
                            >
                              Ultra
                            </button>
                          )}
                        </div>
                      }
                    />

                    <SettingsSubRow
                      title="智能随机维度"
                      description={describeSmartShuffleDims(smartShuffleDims)}
                      control={
                        <Button
                          appearance="secondary"
                          size="small"
                          onClick={() => setSmartShuffleModalOpen(true)}
                        >
                          调节
                        </Button>
                      }
                    />

                    {flowMixProfile === 'ultra' && (
                      <SettingsSubRow
                        title="AI 混音组件"
                        description={
                          aiStatus?.installing ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4, maxWidth: 360 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                <span>{aiStatus.stage || '正在下载配置组件…'}</span>
                                <strong style={{ color: 'var(--win-accent)' }}>{aiStatus.progress ?? 0}%</strong>
                              </div>
                              <div
                                style={{
                                  height: 5,
                                  borderRadius: 99,
                                  background: 'var(--win-stroke-strong)',
                                  overflow: 'hidden',
                                }}
                              >
                                <div
                                  style={{
                                    width: `${Math.max(2, Math.min(100, aiStatus.progress ?? 0))}%`,
                                    height: '100%',
                                    borderRadius: 99,
                                    background: 'var(--win-accent)',
                                    transition: 'width 320ms ease',
                                  }}
                                />
                              </div>
                            </div>
                          ) : aiStatus?.ready ? (
                            `已就绪 · 已缓存 ${aiStatus.cacheCount} 首 (${(aiStatus.cacheBytes / (1024 * 1024)).toFixed(1)} MB)`
                          ) : aiStatus?.error ? (
                            `配置失败：${aiStatus.error}`
                          ) : (
                            '未安装（未就绪前自动使用 Pro）'
                          )
                        }
                        control={
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                            {aiStatus?.ready ? (
                              <span className="win-status-pill">已就绪</span>
                            ) : (
                              <Button
                                appearance="primary"
                                size="small"
                                disabled={Boolean(aiStatus?.installing)}
                                onClick={handleSetupAi}
                              >
                                {aiStatus?.installing
                                  ? `下载中 ${aiStatus.progress ?? 0}%`
                                  : '一键下载组件'}
                              </Button>
                            )}
                            <Button
                              appearance="subtle"
                              size="small"
                              disabled={checkingAi}
                              icon={<ArrowClockwise16Regular />}
                              onClick={() => refreshAiStatus(true)}
                            >
                              {checkingAi ? '检测中…' : '重新检测'}
                            </Button>
                            {(aiStatus?.cacheCount || 0) > 0 && (
                              <Button
                                appearance="secondary"
                                size="small"
                                icon={<Delete16Regular />}
                                onClick={handleClearStemCache}
                              >
                                清缓存
                              </Button>
                            )}
                          </div>
                        }
                      />
                    )}
                  </>
                )}

                <SettingsSubRow
                  title={`衔接时长（${crossfadeSeconds} 秒）`}
                  control={
                    <input
                      type="range"
                      className="win-range"
                      style={{
                        width: 180,
                        background: `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${
                          ((crossfadeSeconds - 1) / 11) * 100
                        }%, var(--win-stroke-strong) ${
                          ((crossfadeSeconds - 1) / 11) * 100
                        }%, var(--win-stroke-strong) 100%)`,
                      }}
                      min={1}
                      max={12}
                      step={1}
                      value={crossfadeSeconds}
                      onChange={(e) => setCrossfadeSeconds(Number(e.target.value))}
                    />
                  }
                />

                {transitionMode === 'smart' && (
                  <SettingsSubRow
                    title="表现模式"
                    control={
                      <Switch
                        checked={automixExpressive}
                        onChange={(_, d) => setAutomixExpressive(d.checked)}
                      />
                    }
                  />
                )}

                <SettingsSubRow
                  title="过渡动画"
                  description="短于 5 秒不显示"
                  control={
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                      <Checkbox
                        checked={automixVisualRing}
                        label="屏幕圆环"
                        onChange={(_, d) => setAutomixVisualRing(Boolean(d.checked))}
                      />
                      <Checkbox
                        checked={automixVisualBorder}
                        label="卡片描边"
                        onChange={(_, d) => setAutomixVisualBorder(Boolean(d.checked))}
                      />
                    </div>
                  }
                />
              </SettingsExpander>

              {(visibleSources.netease !== false || visibleSources.lx !== false) && (
                <SettingsExpander
                  icon={<HiResQualityIcon />}
                  title="音质与换源"
                  description={[
                    visibleSources.netease !== false ? `网易云优先 ${neteaseQualityLabel}` : '',
                    visibleSources.lx !== false ? `LX 目标 ${lxQualityLabel}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  defaultOpen={false}
                >
                  {visibleSources.netease !== false && (
                    <SettingsSubRow
                      title="网易云优先音质"
                      control={
                        <Dropdown
                          value={neteaseQualityLabel}
                          selectedOptions={[neteaseQuality]}
                          onOptionSelect={(_, d) => setNeteaseQuality(d.optionValue || 'exhigh')}
                          style={{ minWidth: 185 }}
                        >
                          <Option value="standard">标准 (128k)</Option>
                          <Option value="exhigh">极高 (HQ 320k)</Option>
                          <Option value="lossless">无损 (SQ FLAC)</Option>
                          <Option value="hires">Hi-Res</Option>
                          <Option value="sky">沉浸环绕声 (杜比/空间)</Option>
                          <Option value="jymaster">超清母带</Option>
                        </Dropdown>
                      }
                    />
                  )}
                  {visibleSources.lx !== false && (
                    <>
                      <SettingsSubRow
                        title="LX 音源目标音质"
                        control={
                          <div className="win-segmented">
                            {(
                              [
                                { id: '128k', label: '128k' },
                                { id: '320k', label: '320k' },
                                { id: 'flac', label: 'FLAC' },
                                { id: 'flac24bit', label: '24-bit' },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                className={`win-segmented-btn ${lxQuality === opt.id ? 'active' : ''}`}
                                onClick={() => setLxQuality(opt.id)}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        }
                      />
                      <SettingsSubRow
                        title="灰歌 / 试听自动走 LX 换源"
                        control={
                          <Switch
                            checked={autoLxFallback}
                            onChange={(_, d) => setAutoLxFallback(d.checked)}
                          />
                        }
                      />
                    </>
                  )}
                </SettingsExpander>
              )}

              {visibleSources.netease !== false && (
                <SettingsCard
                  icon={<Heart20Regular />}
                  title="红心收藏目标平台"
                  control={
                    <Dropdown
                      value={likeTargetLabel}
                      selectedOptions={[likeTargetMode]}
                      onOptionSelect={(_, d) =>
                        setLikeTargetMode((d.optionValue || 'auto') as 'auto' | 'netease' | 'local' | 'ask')
                      }
                      style={{ minWidth: 200 }}
                    >
                      <Option value="auto">跟随歌曲原平台</Option>
                      <Option value="netease">优先同步网易云 + 本地</Option>
                      <Option value="local">仅收藏到本地喜欢</Option>
                      <Option value="ask">每次弹窗选择歌单</Option>
                    </Dropdown>
                  }
                />
              )}
            </div>
          </section>

          {/* Section 3: Lyrics */}
          <section className="win-settings-section">
            <h2 className="win-settings-section-title">歌词</h2>
            <div className="win-settings-stack">
              {desktopLyrics.enabled && (
                <SettingsCard
                  icon={<SlideText20Regular />}
                  title="状态栏与桌面歌词"
                  control={
                    <>
                      <Switch
                        checked={desktopLyrics.enabled}
                        onChange={(_, d) => {
                          setDesktopLyrics({ enabled: d.checked });
                          if (d.checked) {
                            audioEngine.pushDesktopLyricsTimeline();
                          }
                        }}
                      />
                      <Button appearance="secondary" size="small" onClick={() => setSettingsTab('components')}>
                        组件库
                      </Button>
                    </>
                  }
                />
              )}

              <SettingsCard
                icon={<LoudnessBalanceIcon />}
                title="响度均衡（自动音量平衡）"
                control={
                  <Switch
                    checked={loudnessNormalization}
                    onChange={(_, d) => setLoudnessNormalization(d.checked)}
                  />
                }
              />

              {outputDevices.length > 0 && (
                <SettingsCard
                  icon={<AudioOutputDeviceIcon />}
                  title="音频输出设备"
                  control={
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <Dropdown
                        size="small"
                        value={
                          outputDevices.find((d) => d.deviceId === audioOutputDeviceId)?.label ||
                          outputDevices.find((d) => d.isDefault)?.label ||
                          outputDevices[0]?.label ||
                          '系统默认输出设备'
                        }
                        selectedOptions={[
                          outputDevices.some((d) => d.deviceId === audioOutputDeviceId)
                            ? audioOutputDeviceId
                            : outputDevices.find((d) => d.isDefault)?.deviceId ||
                              outputDevices[0]?.deviceId ||
                              'default',
                        ]}
                        onOptionSelect={(_, d) => {
                          const id = d.optionValue || 'default';
                          audioEngine.setOutputDevice(id);
                          showToast('已切换音频输出设备');
                        }}
                        style={{ minWidth: 240 }}
                      >
                        {outputDevices.map((d) => (
                          <Option key={d.deviceId} value={d.deviceId}>
                            {d.label}
                          </Option>
                        ))}
                      </Dropdown>
                      <Button
                        appearance="subtle"
                        size="small"
                        icon={<ArrowClockwise16Regular />}
                        title="刷新音频设备列表"
                        onClick={() => {
                          audioEngine.listAudioOutputDevices().then((list) => {
                            setOutputDevices(list);
                            showToast(`已刷新，检测到 ${list.length} 个音频输出设备`);
                          });
                        }}
                      />
                    </div>
                  }
                />
              )}

              <SettingsExpander
                icon={<TextQuote20Regular />}
                title="歌词匹配与显示"
                defaultOpen={false}
              >
                <SettingsSubRow
                  title="自动使用最佳歌词"
                  description="优先采用 AMLL TTML、网易云、QQ 音乐、酷狗与 LRCLIB 中的逐字歌词"
                  control={
                    <Switch checked={autoBestLyrics} onChange={(_, d) => setAutoBestLyrics(d.checked)} />
                  }
                />
                <SettingsSubRow
                  title="保留平台自带的逐字歌词"
                  control={
                    <Switch
                      checked={keepNativeWordLyrics}
                      onChange={(_, d) => setKeepNativeWordLyrics(d.checked)}
                    />
                  }
                />
                <SettingsSubRow
                  title="默认显示歌词译文"
                  control={
                    <Switch checked={showTranslation} onChange={(_, d) => setShowTranslation(d.checked)} />
                  }
                />
                <SettingsSubRow
                  title="默认显示歌词音译（罗马音）"
                  control={<Switch checked={showRoman} onChange={(_, d) => setShowRoman(d.checked)} />}
                />
              </SettingsExpander>
            </div>
          </section>

          {/* Section 4: Storage & Downloads */}
          <AdvancedAudioAndRemoteSection />

          <section className="win-settings-section">
            <h2 className="win-settings-section-title">存储与下载</h2>
            <div className="win-settings-stack">
              <SettingsCard
                icon={<Folder20Regular />}
                title="下载保存路径"
                description={cacheInfo.downloadDir.replace(/^\\\\\?\\/, '')}
                control={
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={<FolderOpen16Regular />}
                    onClick={() => openDownloadFolder().catch(() => {})}
                  >
                    打开目录
                  </Button>
                }
              />
              <SettingsCard
                icon={<FolderScanIcon />}
                title="批量下载按歌单/专辑建子文件夹"
                description="整张歌单或专辑批量下载时自动按名称归类到子目录"
                control={
                  <Switch
                    checked={downloadSubfolderByCollection}
                    onChange={(_, d) => setDownloadSubfolderByCollection(d.checked)}
                  />
                }
              />
              <SettingsCard
                icon={<TextQuote20Regular />}
                title="下载歌曲时同时保存 .lrc 歌词"
                description="音频落盘后自动匹配并保存同名 .lrc 歌词文件"
                control={
                  <Switch
                    checked={downloadWithLyrics}
                    onChange={(_, d) => setDownloadWithLyrics(d.checked)}
                  />
                }
              />
              <SettingsCard
                icon={<StorageGaugeIcon />}
                title="缓存上限"
                description="音频、封面与 AI 分轨缓存超出上限后自动清理最早文件"
                control={
                  <Dropdown
                    size="small"
                    value={
                      cacheMaxBytes === 0
                        ? '不限制'
                        : cacheMaxBytes >= 1073741824
                        ? `${Math.round(cacheMaxBytes / 1073741824)} GB`
                        : `${Math.round(cacheMaxBytes / 1048576)} MB`
                    }
                    selectedOptions={[String(cacheMaxBytes)]}
                    onOptionSelect={(_, d) => handleChangeCacheLimit(Number(d.optionValue || 0))}
                    style={{ minWidth: 140 }}
                  >
                    <Option value={String(512 * 1024 * 1024)}>512 MB</Option>
                    <Option value={String(1024 * 1024 * 1024)}>1 GB</Option>
                    <Option value={String(2 * 1024 * 1024 * 1024)}>2 GB</Option>
                    <Option value={String(5 * 1024 * 1024 * 1024)}>5 GB</Option>
                    <Option value={String(10 * 1024 * 1024 * 1024)}>10 GB</Option>
                    <Option value="0">不限制</Option>
                  </Dropdown>
                }
              />
              <SettingsCard
                icon={<AudioCacheIcon />}
                title="在线听歌自动缓存音频"
                description={
                  audioCacheStats
                    ? `已缓存 ${audioCacheStats.audioFiles} 首 · ${(
                        audioCacheStats.audioBytes /
                        (1024 * 1024)
                      ).toFixed(1)} MB`
                    : '重复听同一首歌秒开，断网也可播放'
                }
                control={
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                    <Switch
                      checked={audioCacheEnabled}
                      onChange={(_, d) => handleToggleAudioCache(d.checked)}
                    />
                    {(audioCacheStats?.audioFiles || 0) > 0 && (
                      <Button
                        appearance="secondary"
                        size="small"
                        icon={<Delete16Regular />}
                        onClick={handleClearAudioCache}
                      >
                        清理
                      </Button>
                    )}
                  </div>
                }
              />
              <SettingsCard
                icon={<CoverImageCacheIcon />}
                title="高清封面缓存"
                description={`${cacheInfo.cacheFiles} 个文件 · ${(cacheInfo.cacheBytes / (1024 * 1024)).toFixed(2)} MB`}
                control={
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={<Delete16Regular />}
                    onClick={handleClearCache}
                  >
                    清理缓存
                  </Button>
                }
              />
              <SettingsCard
                icon={<BackupTransferIcon />}
                title="数据备份与换机迁移"
                description="导出或恢复全部跨源歌单、智能歌单、收藏、歌词微调偏移与偏好设置"
                control={
                  <div style={{ display: 'inline-flex', gap: 8 }}>
                    <Button appearance="secondary" size="small" onClick={handleExportBackup}>
                      导出备份
                    </Button>
                    <Button appearance="secondary" size="small" onClick={handleImportBackup}>
                      导入恢复
                    </Button>
                  </div>
                }
              />
            </div>
          </section>

          {/* Section 5: System Integration & Advanced */}
          <section className="win-settings-section">
            <h2 className="win-settings-section-title">系统集成与高级</h2>
            <div className="win-settings-stack">
              <SettingsExpander
                icon={<Keyboard20Regular />}
                title="快捷键与全局热键"
                description={globalHotkeys.enabled ? '全局热键已启用，缩到托盘也能盲操切歌 · 展开查看全部快捷键' : '全局热键未启用 · 展开配置热键与查看应用内快捷键'}
                headerControl={
                  <Switch
                    checked={globalHotkeys.enabled}
                    onChange={(_, d) => {
                      updateHotkeyField({ enabled: d.checked });
                      showToast(d.checked ? '已开启全局快捷键' : '已关闭全局快捷键');
                    }}
                  />
                }
              >
                {(
                  [
                    ['togglePlay', '播放 / 暂停'],
                    ['previous', '上一首'],
                    ['next', '下一首'],
                    ['toggleLike', '喜欢 / 取消喜欢'],
                    ['toggleLyrics', '开关状态栏 / 桌面歌词'],
                    ['volumeUp', '增大音量'],
                    ['volumeDown', '减小音量'],
                    ['toggleMini', '切换迷你悬浮小窗'],
                  ] as Array<[keyof Omit<GlobalHotkeysConfig, 'enabled'>, string]>
                ).map(([field, label]) => {
                  const isRec = recordingHotkey === field;
                  return (
                    <SettingsSubRow
                      key={field}
                      title={label}
                      control={
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <Button
                            appearance={isRec ? 'primary' : 'secondary'}
                            size="small"
                            style={{ minWidth: 132, fontFamily: 'monospace' }}
                            onClick={() => setRecordingHotkey(isRec ? null : field)}
                            onKeyDown={(e) => {
                              if (!isRec) return;
                              e.preventDefault();
                              e.stopPropagation();
                              if (e.key === 'Escape') {
                                setRecordingHotkey(null);
                                return;
                              }
                              const formatted = formatKeyboardShortcutEvent(e);
                              if (formatted) {
                                updateHotkeyField({ [field]: formatted });
                                setRecordingHotkey(null);
                                showToast(`${label} 已设为 ${formatted}`);
                              }
                            }}
                          >
                            {isRec ? '请按组合键…' : globalHotkeys[field] || '未设置'}
                          </Button>
                          {globalHotkeys[field] && (
                            <Button
                              appearance="subtle"
                              size="small"
                              onClick={() => updateHotkeyField({ [field]: '' })}
                            >
                              清除
                            </Button>
                          )}
                        </div>
                      }
                    />
                  );
                })}
                <SettingsSubRow
                  title="恢复默认全局快捷键"
                  control={
                    <Button
                      appearance="subtle"
                      size="small"
                      onClick={() => {
                        updateHotkeyField({ ...DEFAULT_GLOBAL_HOTKEYS, enabled: globalHotkeys.enabled });
                        showToast('已恢复默认全局快捷键');
                      }}
                    >
                      恢复默认
                    </Button>
                  }
                />
                <div style={{ padding: '10px 18px 14px 52px', borderTop: '1px solid var(--win-stroke)' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--win-text-secondary)', marginBottom: 8 }}>
                    应用内快捷键一览
                  </div>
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
                </div>
              </SettingsExpander>
              <SettingsCard
                icon={<Desktop20Regular />}
                title="关闭窗口时最小化到托盘"
                control={
                  <>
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
                  </>
                }
              />

              <SettingsExpander
                icon={<PlugConnected20Regular />}
                title="系统媒体与外部联动"
                description={`SMTC ${smtcStatus?.enabled ? '已启用' : '待播放'}`}
                defaultOpen={false}
              >
                <SettingsSubRow
                  title="Windows 高清 SMTC"
                  description={
                    smtcStatus?.lastCoverBytes
                      ? `已启用 · 最近原图 ${(smtcStatus.lastCoverBytes / 1024).toFixed(1)} KB`
                      : undefined
                  }
                  control={
                    <Button appearance="secondary" size="small" onClick={handleTestHdSmtc}>
                      推送测试
                    </Button>
                  }
                />
                <SettingsSubRow
                  title="外部播放器歌词同步"
                  description={
                    externalMedia?.active
                      ? `正在同步：${externalMedia.title} - ${externalMedia.artist}`
                      : undefined
                  }
                  control={
                    <Switch
                      checked={externalSmtcEnabled}
                      onChange={(_, d) => setExternalSmtcEnabled(d.checked)}
                    />
                  }
                />
                {discordRpcEnabled && (
                  <SettingsSubRow
                    title="Discord Rich Presence"
                    control={
                      <>
                        <Input
                          size="small"
                          style={{ width: 180 }}
                          placeholder="App Client ID（可选）"
                          value={discordClientId}
                          onChange={(_, d) => setDiscordRpc(true, d.value)}
                        />
                        <Switch
                          checked={discordRpcEnabled}
                          onChange={(_, d) => setDiscordRpc(d.checked)}
                        />
                      </>
                    }
                  />
                )}
                {visibleSources.netease !== false && (
                  <SettingsSubRow
                    title="网易云听歌记录上报"
                    description="播放达标时自动同步至网易云音乐「最近播放」与听歌排行"
                    control={
                      <Switch
                        checked={neteaseScrobbleEnabled}
                        onChange={(_, d) => setNeteaseScrobbleEnabled(d.checked)}
                      />
                    }
                  />
                )}
                {lastFm.enabled && (
                  <>
                    <SettingsSubRow
                      title="Last.fm Scrobble"
                      control={
                        <Switch
                          checked={lastFm.enabled}
                          onChange={(_, d) => setLastFm({ enabled: d.checked })}
                        />
                      }
                    />
                    <div style={{ padding: '10px 18px 14px 52px', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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
                  </>
                )}
              </SettingsExpander>

            </div>
          </section>
        </div>
      )}
    </div>
  );
};
