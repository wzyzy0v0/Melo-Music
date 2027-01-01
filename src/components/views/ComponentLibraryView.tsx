import React, { useEffect, useState } from 'react';
import { Button, Dropdown, Input, Option, Switch } from '@fluentui/react-components';
import {
  ArrowDownload16Regular,
  Delete16Regular,
  FolderOpen16Regular,
  Pause16Regular,
  Play16Filled,
  PlugConnected20Regular,
  Settings16Regular,
} from '@fluentui/react-icons';
import { open } from '@tauri-apps/plugin-dialog';
import { AUTO_EQ_PRESETS, parseAutoEqText } from '../../data/autoEqPresets';
import {
  automixAiApi,
  isTauri,
  pickTextFileForReadNative,
  readTextFileNative,
  type AutomixAiStatus,
} from '../../services/api';
import {
  rustAudioBridge,
  type ClapComponentStatus,
} from '../../services/audio/rustAudioBridge';
import {
  BUILTIN_COMPONENTS,
  PERMISSION_META,
  getComponentSettings,
  installExternalComponent,
  loadExternalComponents,
  parseExternalManifestFromJson,
  removeExternalComponent,
  setComponentSettings,
  toggleExternalComponent,
  type InstalledExternalComponent,
  type MeloComponentManifest,
} from '../../services/componentRegistry';
import { componentRuntime } from '../../services/componentRuntime';
import {
  AI_RADIO_SCENES,
  batchScrapeLocalLibrary,
  hexToRgb,
  launchAiAtmosphereRadio,
  loadAmbientLightingConfig,
  loadCloudSyncConfig,
  pullCloudSync,
  pushAmbientLightingColor,
  pushCloudSync,
  saveAmbientLightingConfig,
  saveCloudSyncConfig,
  type AmbientLightingConfig,
  type CloudSyncConfig,
} from '../../services/componentTools';
import { usePlayerStore } from '../../store/playerStore';
import { SpectrumOverlay } from '../SpectrumOverlay';
import { DesktopLyricsView } from './DesktopLyricsView';

const CATEGORY_LABELS: Record<string, string> = {
  lyrics: '歌词',
  ai: '智能分析',
  audio: '音频',
  integration: '联动',
  other: '扩展',
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export const ComponentLibraryView: React.FC = () => {
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const setSourceVisible = usePlayerStore((s) => s.setSourceVisible);
  const neteaseProfile = usePlayerStore((s) => s.neteaseProfile);
  const lxSources = usePlayerStore((s) => s.lxSources);
  const setActiveTab = usePlayerStore((s) => s.setActiveTab);
  const setOnboardingOpen = usePlayerStore((s) => s.setOnboardingOpen);
  const desktopLyrics = usePlayerStore((s) => s.desktopLyrics);
  const setDesktopLyrics = usePlayerStore((s) => s.setDesktopLyrics);
  const discordRpcEnabled = usePlayerStore((s) => s.discordRpcEnabled);
  const discordClientId = usePlayerStore((s) => s.discordClientId);
  const setDiscordRpc = usePlayerStore((s) => s.setDiscordRpc);
  const lastFm = usePlayerStore((s) => s.lastFm);
  const setLastFm = usePlayerStore((s) => s.setLastFm);
  const listenBrainz = usePlayerStore((s) => s.listenBrainz);
  const setListenBrainz = usePlayerStore((s) => s.setListenBrainz);
  const lanRemoteEnabled = usePlayerStore((s) => s.lanRemoteEnabled);
  const setLanRemoteEnabled = usePlayerStore((s) => s.setLanRemoteEnabled);
  const flowMixProfile = usePlayerStore((s) => s.flowMixProfile);
  const setFlowMixProfile = usePlayerStore((s) => s.setFlowMixProfile);
  const localTracks = usePlayerStore((s) => s.localTracks);
  const setEqEnabled = usePlayerStore((s) => s.setEqEnabled);
  const setEqPreset = usePlayerStore((s) => s.setEqPreset);
  const setCrossfeedMode = usePlayerStore((s) => s.setCrossfeedMode);
  const showToast = usePlayerStore((s) => s.showToast);

  const [clapStatus, setClapStatus] = useState<ClapComponentStatus | null>(null);
  const [ultraStatus, setUltraStatus] = useState<AutomixAiStatus | null>(null);
  const [externalList, setExternalList] = useState<InstalledExternalComponent[]>(() =>
    loadExternalComponents()
  );
  const [extSettingsTick, setExtSettingsTick] = useState(0);
  const [configuringLyrics, setConfiguringLyrics] = useState(false);

  // 1.1 Spectrum Overlay
  const [spectrumOpen, setSpectrumOpen] = useState(false);
  // 1.3 AutoEQ
  const [selectedAutoEqId, setSelectedAutoEqId] = useState<string>(AUTO_EQ_PRESETS[0].id);
  const [autoEqSearch, setAutoEqSearch] = useState('');
  // 2.2 Batch Local Scraper
  const [scraping, setScraping] = useState(false);
  const [scrapeProgress, setScrapeProgress] = useState<{
    done: number;
    total: number;
    matched: number;
  } | null>(null);
  // 2.3 AI Atmosphere Radio
  const [radioMood, setRadioMood] = useState('');
  const [radioLoading, setRadioLoading] = useState(false);
  // 3.3 Cloud Sync
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncCfg, setSyncCfg] = useState<CloudSyncConfig>(() => loadCloudSyncConfig());
  const [syncBusy, setSyncBusy] = useState(false);
  // 3.2 Ambient Lighting
  const [lightOpen, setLightOpen] = useState(false);
  const [lightCfg, setLightCfg] = useState<AmbientLightingConfig>(() => loadAmbientLightingConfig());
  const [pendingImport, setPendingImport] = useState<MeloComponentManifest | null>(null);

  const refreshStatuses = () => {
    rustAudioBridge.clapGetStatus().then(setClapStatus).catch(() => {});
    automixAiApi.status().then(setUltraStatus).catch(() => {});
  };

  useEffect(() => {
    refreshStatuses();
    const unsubClap = rustAudioBridge.subscribeClapStatus((st) => setClapStatus(st));
    const unsubRuntime = componentRuntime.subscribeStatus(() => setExtSettingsTick((t) => t + 1));
    return () => {
      unsubClap();
      unsubRuntime();
    };
  }, []);

  const handleClapDownload = async () => {
    try {
      const st = await rustAudioBridge.clapDownloadComponent();
      setClapStatus(st);
      showToast('CLAP 组件已就绪');
    } catch (err: any) {
      const msg = typeof err === 'string' ? err : err?.message || 'CLAP 组件下载失败';
      showToast(msg);
    }
  };

  const handleClapImportFile = async () => {
    if (!isTauri()) return;
    try {
      const picked = await open({
        multiple: false,
        filters: [{ name: 'CLAP 组件文件', extensions: ['onnx', 'dll'] }],
      });
      if (typeof picked === 'string' && picked) {
        const st = await rustAudioBridge.clapImportLocalFile(picked);
        setClapStatus(st);
        showToast('已导入本地组件文件');
      }
    } catch (err: any) {
      showToast(err?.message || '导入失败');
    }
  };

  const handleClapExtractAll = async () => {
    const items = localTracks
      .filter((t) => t.source === 'local' && t.localPath)
      .map((t) => ({ trackId: t.id, localPath: t.localPath! }));
    if (items.length === 0) {
      showToast('本地曲库暂无可分析的歌曲');
      return;
    }
    try {
      const st = await rustAudioBridge.clapStartExtraction(items);
      setClapStatus(st);
      showToast(`已开始后台提取 ${items.length} 首曲目指纹`);
    } catch (err: any) {
      showToast(err?.message || '启动提取失败');
    }
  };

  const handleImportExternalComponent = async () => {
    try {
      const path = await pickTextFileForReadNative();
      if (!path) return;
      const content = await readTextFileNative(path);
      const manifest = parseExternalManifestFromJson(content);
      setPendingImport(manifest);
    } catch (err: any) {
      showToast(err?.message || '组件清单解析失败');
    }
  };

  const confirmImportExternalComponent = () => {
    if (!pendingImport) return;
    const installed = installExternalComponent(pendingImport);
    setExternalList(loadExternalComponents());
    componentRuntime.syncFromStorage();
    setPendingImport(null);
    showToast(`已导入组件：${installed.name} v${installed.version}`);
  };

  if (configuringLyrics) {
    return (
      <div>
        <div style={{ marginBottom: 12 }}>
          <Button appearance="subtle" size="small" onClick={() => setConfiguringLyrics(false)}>
            ← 返回组件库
          </Button>
        </div>
        <DesktopLyricsView embedded />
      </div>
    );
  }

  const scrobblerEnabled = Boolean(lastFm.enabled || listenBrainz.enabled);

  return (
    <div>
      <section className="win-settings-section">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            marginBottom: 10,
          }}
        >
          <h2 className="win-settings-section-title" style={{ margin: 0 }}>
            内置可选组件
          </h2>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Button
              appearance="subtle"
              size="small"
              onClick={() => setOnboardingOpen(true)}
            >
              配置向导
            </Button>
            <Button
              appearance="secondary"
              size="small"
              icon={<FolderOpen16Regular />}
              onClick={handleImportExternalComponent}
            >
              导入外部组件
            </Button>
          </div>
        </div>

        <div className="win-settings-stack">
          {/* 0.1 网易云音乐 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  网易云音乐
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                  {visibleSources.netease && neteaseProfile && (
                    <span className="win-status-pill accent" style={{ marginLeft: 6 }}>
                      {neteaseProfile.nickname}
                    </span>
                  )}
                </div>
                <div className="win-settings-desc">
                  账号登录、同步歌单、每日推荐、私人漫游与音乐云盘
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              {visibleSources.netease && (
                <Button
                  appearance="subtle"
                  size="small"
                  onClick={() => setActiveTab('netease')}
                >
                  {neteaseProfile ? '账号管理' : '去登录'}
                </Button>
              )}
              <Switch
                checked={visibleSources.netease !== false}
                onChange={(_, d) => setSourceVisible('netease', d.checked)}
              />
            </div>
          </div>

          {/* 0.2 LX 自定义音源 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  LX 自定义音源
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                  {visibleSources.lx && lxSources.length > 0 && (
                    <span className="win-status-pill accent" style={{ marginLeft: 6 }}>
                      {lxSources.length} 个脚本
                    </span>
                  )}
                </div>
                <div className="win-settings-desc">
                  导入自定义音源脚本，支持多平台搜索与无损换源
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              {visibleSources.lx && (
                <Button
                  appearance="subtle"
                  size="small"
                  onClick={() => setActiveTab('lx')}
                >
                  管理音源
                </Button>
              )}
              <Switch
                checked={visibleSources.lx !== false}
                onChange={(_, d) => setSourceVisible('lx', d.checked)}
              />
            </div>
          </div>

          {/* 1. 状态栏与桌面歌词（默认关闭） */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  状态栏与桌面歌词
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.lyrics}
                  </span>
                </div>
                <div className="win-settings-desc">
                  任务栏与桌面逐字歌词浮窗 · {desktopLyrics.enabled ? '已启用' : '未启用'}
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              {desktopLyrics.enabled && (
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<Settings16Regular />}
                  onClick={() => setConfiguringLyrics(true)}
                >
                  样式设置
                </Button>
              )}
              <Switch
                checked={desktopLyrics.enabled}
                onChange={(_, d) => setDesktopLyrics({ enabled: d.checked })}
              />
            </div>
          </div>

          {/* 2. 智能风格分析（CLAP 可选下载组件） */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  智能风格分析（CLAP）
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.ai}
                  </span>
                  {clapStatus?.installed && (
                    <span className="win-status-pill accent" style={{ marginLeft: 6 }}>
                      已安装 · {formatBytes(clapStatus.diskBytes)}
                    </span>
                  )}
                </div>
                <div className="win-settings-desc">
                  {clapStatus?.downloading
                    ? clapStatus.downloadMessage || `下载中 ${clapStatus.downloadPercent}%`
                    : clapStatus?.extracting
                    ? `后台提取指纹 ${clapStatus.extractDone} / ${clapStatus.extractTotal}${
                        clapStatus.extractPaused ? '（已暂停）' : ''
                      }`
                    : clapStatus?.installed
                    ? `已缓存 ${clapStatus.cachedCount} 首指纹 · 512 维音频特征增强顺滑排序`
                    : '按需下载音频编码器与推理运行时（约 125 MB），未安装时自动使用轻量规则'}
                </div>
              </div>
            </div>
            <div className="win-settings-control" style={{ flexWrap: 'wrap' }}>
              {clapStatus?.downloading ? (
                <Button
                  appearance="secondary"
                  size="small"
                  onClick={() => rustAudioBridge.clapCancelDownload().then(setClapStatus)}
                >
                  取消 ({clapStatus.downloadPercent}%)
                </Button>
              ) : !clapStatus?.installed ? (
                <>
                  <Button
                    appearance="primary"
                    size="small"
                    icon={<ArrowDownload16Regular />}
                    onClick={handleClapDownload}
                  >
                    下载组件
                  </Button>
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<FolderOpen16Regular />}
                    onClick={handleClapImportFile}
                  >
                    本地导入
                  </Button>
                </>
              ) : (
                <>
                  {clapStatus.extracting ? (
                    <Button
                      appearance="secondary"
                      size="small"
                      icon={clapStatus.extractPaused ? <Play16Filled /> : <Pause16Regular />}
                      onClick={() =>
                        rustAudioBridge
                          .clapPauseExtraction(!clapStatus.extractPaused)
                          .then(setClapStatus)
                      }
                    >
                      {clapStatus.extractPaused ? '继续' : '暂停'}
                    </Button>
                  ) : (
                    <Button appearance="secondary" size="small" onClick={handleClapExtractAll}>
                      提取曲库指纹
                    </Button>
                  )}
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<Delete16Regular />}
                    title="卸载组件"
                    onClick={() =>
                      rustAudioBridge
                        .clapUninstall()
                        .then((st) => {
                          setClapStatus(st);
                          showToast('已卸载 CLAP 组件');
                        })
                        .catch(() => {})
                    }
                  />
                  <Switch
                    checked={clapStatus.enabled}
                    onChange={(_, d) =>
                      rustAudioBridge.clapSetEnabled(d.checked).then(setClapStatus)
                    }
                  />
                </>
              )}
            </div>
          </div>

          {/* 3. 智能过渡 Ultra（可选下载组件） */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  智能过渡 Ultra
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.audio}
                  </span>
                  {ultraStatus?.ready && (
                    <span className="win-status-pill accent" style={{ marginLeft: 6 }}>
                      已安装
                    </span>
                  )}
                </div>
                <div className="win-settings-desc">
                  {ultraStatus?.installing
                    ? ultraStatus.stage || `安装中 ${ultraStatus.progress ?? 0}%`
                    : ultraStatus?.ready
                    ? '人声与伴奏 4 轨分离 + 重拍检测'
                    : '按需下载音轨分离与节拍检测运行环境'}
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              {ultraStatus?.installing ? (
                <span className="win-status-pill accent">{ultraStatus.progress ?? 0}%</span>
              ) : !ultraStatus?.ready ? (
                <Button
                  appearance="secondary"
                  size="small"
                  icon={<ArrowDownload16Regular />}
                  onClick={() => {
                    automixAiApi.setup().catch(() => {});
                    showToast('已开始后台安装智能过渡 Ultra 组件');
                    window.setTimeout(refreshStatuses, 1200);
                  }}
                >
                  下载组件
                </Button>
              ) : (
                <>
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<Delete16Regular />}
                    title="清理音轨缓存"
                    onClick={async () => {
                      await automixAiApi.clearCache().catch(() => {});
                      if (flowMixProfile === 'ultra') setFlowMixProfile('pro');
                      refreshStatuses();
                      showToast('已清理智能过渡 Ultra 缓存');
                    }}
                  />
                  <Switch
                    checked={flowMixProfile === 'ultra'}
                    onChange={(_, d) => setFlowMixProfile(d.checked ? 'ultra' : 'pro')}
                  />
                </>
              )}
            </div>
          </div>

          {/* 4. Discord 状态同步 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  Discord 状态同步
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                </div>
                <div className="win-settings-desc">实时向 Discord 展示当前播放曲目</div>
              </div>
            </div>
            <div className="win-settings-control">
              <Switch
                checked={discordRpcEnabled}
                onChange={(_, d) => setDiscordRpc(d.checked, discordClientId)}
              />
            </div>
          </div>

          {/* 5. 第三方听歌足迹同步 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  第三方听歌足迹同步
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                </div>
                <div className="win-settings-desc">同步播放记录到 Last.fm 与 ListenBrainz</div>
              </div>
            </div>
            <div className="win-settings-control">
              <Switch
                checked={scrobblerEnabled}
                onChange={(_, d) => {
                  setLastFm({ enabled: d.checked });
                  setListenBrainz({ enabled: d.checked });
                }}
              />
            </div>
          </div>

          {/* 6. 局域网遥控器 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  局域网遥控器
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                </div>
                <div className="win-settings-desc">手机浏览器扫码控制本机播放与音量</div>
              </div>
            </div>
            <div className="win-settings-control">
              <Switch
                checked={lanRemoteEnabled}
                onChange={(_, d) => setLanRemoteEnabled(d.checked)}
              />
            </div>
          </div>

          {/* 7. 1.3 AutoEQ 耳机补偿与声场 */}
          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  AutoEQ 耳机补偿与声场
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.audio}
                  </span>
                </div>
                <div className="win-settings-desc">
                  内置 {AUTO_EQ_PRESETS.length} 款耳机与参考曲线，支持导入官方 AutoEQ 校准文件
                </div>
              </div>
              <div className="win-settings-control" style={{ flexWrap: 'wrap' }}>
                <Input
                  size="small"
                  placeholder="搜索型号（如 AirPods / XM6 / 水月雨）"
                  value={autoEqSearch}
                  onChange={(_, d) => setAutoEqSearch(d.value)}
                  style={{ width: 190 }}
                />
                <Dropdown
                  size="small"
                  value={(() => {
                    const p = AUTO_EQ_PRESETS.find((x) => x.id === selectedAutoEqId);
                    return p ? `${p.brand} · ${p.model}` : '选择耳机型号';
                  })()}
                  selectedOptions={[selectedAutoEqId]}
                  onOptionSelect={(_, d) => {
                    if (d.optionValue) setSelectedAutoEqId(d.optionValue);
                  }}
                  style={{ minWidth: 210 }}
                >
                  {AUTO_EQ_PRESETS.filter((p) => {
                    const kw = autoEqSearch.trim().toLowerCase();
                    if (!kw) return true;
                    return `${p.brand} ${p.model}`.toLowerCase().includes(kw);
                  }).map((p) => {
                    const text = `${p.brand} · ${p.model}`;
                    return (
                      <Option key={p.id} value={p.id} text={text}>
                        {text}
                      </Option>
                    );
                  })}
                </Dropdown>
                <Button
                  appearance="primary"
                  size="small"
                  onClick={() => {
                    const preset = AUTO_EQ_PRESETS.find((x) => x.id === selectedAutoEqId);
                    if (!preset) return;
                    setEqEnabled(true);
                    setEqPreset('custom', [...preset.gains]);
                    if (preset.recommendedCrossfeed) {
                      setCrossfeedMode(preset.recommendedCrossfeed);
                    }
                    const st = usePlayerStore.getState();
                    void rustAudioBridge.setDsp({
                      eqEnabled: true,
                      eqGains: [...preset.gains],
                      crossfeedMode: preset.recommendedCrossfeed || st.crossfeedMode,
                      loudnessNormalization: st.loudnessNormalization,
                      playbackRate: st.playbackRate,
                      preservePitch: st.preservePitch,
                      volume: st.volume,
                      muted: st.muted,
                      spectrumEnabled: rustAudioBridge.isSpectrumActive(),
                    });
                    showToast(`已应用 AutoEQ：${preset.brand} ${preset.model}`);
                  }}
                >
                  应用
                </Button>
                <Button
                  appearance="secondary"
                  size="small"
                  onClick={async () => {
                    try {
                      const path = await pickTextFileForReadNative();
                      if (!path) return;
                      const raw = await readTextFileNative(path);
                      const gains = parseAutoEqText(raw);
                      if (!gains) {
                        showToast('未识别到有效的 GraphicEQ 或 ParametricEQ 曲线');
                        return;
                      }
                      setEqEnabled(true);
                      setEqPreset('custom', gains);
                      const st = usePlayerStore.getState();
                      void rustAudioBridge.setDsp({
                        eqEnabled: true,
                        eqGains: gains,
                        crossfeedMode: st.crossfeedMode,
                        loudnessNormalization: st.loudnessNormalization,
                        playbackRate: st.playbackRate,
                        preservePitch: st.preservePitch,
                        volume: st.volume,
                        muted: st.muted,
                        spectrumEnabled: rustAudioBridge.isSpectrumActive(),
                      });
                      showToast('已导入并应用自定义 AutoEQ 曲线');
                    } catch (err: any) {
                      showToast(err?.message || '导入失败');
                    }
                  }}
                >
                  导入文件
                </Button>
              <Button
                appearance="subtle"
                size="small"
                onClick={() => {
                  setEqEnabled(false);
                  setEqPreset('flat', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
                  setCrossfeedMode('off');
                  const st = usePlayerStore.getState();
                  void rustAudioBridge.setDsp({
                    eqEnabled: false,
                    eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                    crossfeedMode: 'off',
                    loudnessNormalization: st.loudnessNormalization,
                    playbackRate: st.playbackRate,
                    preservePitch: st.preservePitch,
                    volume: st.volume,
                    muted: st.muted,
                    spectrumEnabled: rustAudioBridge.isSpectrumActive(),
                  });
                  showToast('已还原平直频响');
                }}
              >
                还原
              </Button>
            </div>
            </div>
          </div>

          {/* 8. 1.1 频谱氛围屏 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  频谱氛围屏
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.audio}
                  </span>
                </div>
                <div className="win-settings-desc">64 频段实时频谱律动与全屏氛围时钟</div>
              </div>
            </div>
            <div className="win-settings-control">
              <Button appearance="primary" size="small" onClick={() => setSpectrumOpen(true)}>
                打开氛围屏
              </Button>
            </div>
          </div>

          {/* 9. 2.3 AI 氛围电台 */}
          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  AI 氛围电台
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.ai}
                  </span>
                </div>
                <div className="win-settings-desc">按场景或心情一键编排顺滑播放队列</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Input
                  size="small"
                  placeholder="输入心情或曲风"
                  value={radioMood}
                  onChange={(_, d) => setRadioMood(d.value)}
                  style={{ width: 150 }}
                />
                <Button
                  appearance="primary"
                  size="small"
                  disabled={radioLoading || !radioMood.trim()}
                  onClick={async () => {
                    setRadioLoading(true);
                    try {
                      await launchAiAtmosphereRadio('late-night', radioMood);
                    } finally {
                      setRadioLoading(false);
                    }
                  }}
                >
                  生成电台
                </Button>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {AI_RADIO_SCENES.map((sc) => (
                <Button
                  key={sc.id}
                  appearance="secondary"
                  size="small"
                  disabled={radioLoading}
                  onClick={async () => {
                    setRadioLoading(true);
                    try {
                      await launchAiAtmosphereRadio(sc.id);
                    } finally {
                      setRadioLoading(false);
                    }
                  }}
                >
                  {sc.label}
                </Button>
              ))}
            </div>
          </div>

          {/* 10. 2.2 本地曲库批量刮削 */}
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  本地曲库批量刮削
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.ai}
                  </span>
                </div>
                <div className="win-settings-desc">
                  {scraping && scrapeProgress
                    ? `正在匹配 ${scrapeProgress.done} / ${scrapeProgress.total}（已补全 ${scrapeProgress.matched} 首）`
                    : `自动补全缺失封面、专辑与歌手信息的本地曲目（当前曲库 ${localTracks.length} 首）`}
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              <Button
                appearance="secondary"
                size="small"
                disabled={scraping || localTracks.length === 0}
                onClick={async () => {
                  setScraping(true);
                  setScrapeProgress({ done: 0, total: localTracks.length, matched: 0 });
                  try {
                    await batchScrapeLocalLibrary((p) => setScrapeProgress(p));
                  } finally {
                    setScraping(false);
                  }
                }}
              >
                {scraping ? '刮削中…' : '开始批量刮削'}
              </Button>
            </div>
          </div>

          {/* 11. 3.3 多端云同步（WebDAV / GitHub Gist） */}
          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  多端云同步
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                </div>
                <div className="win-settings-desc">通过 WebDAV 或 GitHub Gist 双向同步歌单、喜欢与维度偏好</div>
              </div>
              <Button appearance="subtle" size="small" onClick={() => setSyncOpen((v) => !v)}>
                {syncOpen ? '收起' : '配置'}
              </Button>
            </div>
            {syncOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    className={`win-pivot-btn ${syncCfg.provider === 'webdav' ? 'active' : ''}`}
                    onClick={() => {
                      const next = { ...syncCfg, provider: 'webdav' as const };
                      setSyncCfg(next);
                      saveCloudSyncConfig(next);
                    }}
                  >
                    WebDAV
                  </button>
                  <button
                    type="button"
                    className={`win-pivot-btn ${syncCfg.provider === 'gist' ? 'active' : ''}`}
                    onClick={() => {
                      const next = { ...syncCfg, provider: 'gist' as const };
                      setSyncCfg(next);
                      saveCloudSyncConfig(next);
                    }}
                  >
                    GitHub Gist
                  </button>
                </div>
                {syncCfg.provider === 'webdav' ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 8 }}>
                    <Input
                      size="small"
                      placeholder="WebDAV 目录 URL"
                      value={syncCfg.webdavUrl}
                      onChange={(_, d) => {
                        const next = { ...syncCfg, webdavUrl: d.value };
                        setSyncCfg(next);
                        saveCloudSyncConfig(next);
                      }}
                    />
                    <Input
                      size="small"
                      placeholder="用户名"
                      value={syncCfg.webdavUser}
                      onChange={(_, d) => {
                        const next = { ...syncCfg, webdavUser: d.value };
                        setSyncCfg(next);
                        saveCloudSyncConfig(next);
                      }}
                    />
                    <Input
                      size="small"
                      type="password"
                      placeholder="密码 / 应用密码"
                      value={syncCfg.webdavPass}
                      onChange={(_, d) => {
                        const next = { ...syncCfg, webdavPass: d.value };
                        setSyncCfg(next);
                        saveCloudSyncConfig(next);
                      }}
                    />
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <Input
                      size="small"
                      type="password"
                      placeholder="GitHub Token (gist 权限)"
                      value={syncCfg.gistToken}
                      onChange={(_, d) => {
                        const next = { ...syncCfg, gistToken: d.value };
                        setSyncCfg(next);
                        saveCloudSyncConfig(next);
                      }}
                    />
                    <Input
                      size="small"
                      placeholder="Gist ID（首次上传自动生成）"
                      value={syncCfg.gistId}
                      onChange={(_, d) => {
                        const next = { ...syncCfg, gistId: d.value };
                        setSyncCfg(next);
                        saveCloudSyncConfig(next);
                      }}
                    />
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Button
                    appearance="primary"
                    size="small"
                    disabled={syncBusy}
                    onClick={async () => {
                      setSyncBusy(true);
                      try {
                        const res = await pushCloudSync(syncCfg);
                        if (res.gistId) setSyncCfg(loadCloudSyncConfig());
                        showToast('云端备份上传成功');
                      } catch (err: any) {
                        showToast(err?.message || '上传失败');
                      } finally {
                        setSyncBusy(false);
                      }
                    }}
                  >
                    立即上传
                  </Button>
                  <Button
                    appearance="secondary"
                    size="small"
                    disabled={syncBusy}
                    onClick={async () => {
                      setSyncBusy(true);
                      try {
                        const res = await pullCloudSync(syncCfg);
                        showToast(`已拉取并合并：${res.playlists} 个歌单，${res.likes} 首喜欢`);
                      } catch (err: any) {
                        showToast(err?.message || '拉取失败');
                      } finally {
                        setSyncBusy(false);
                      }
                    }}
                  >
                    拉取并合并
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* 12. 3.2 智能灯光律动（Yeelight / OpenRGB / Home Assistant 米家） */}
          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div className="win-settings-text">
                <div className="win-settings-title" style={{ fontWeight: 600 }}>
                  智能灯光律动
                  <span className="win-status-pill" style={{ marginLeft: 8 }}>
                    {CATEGORY_LABELS.integration}
                  </span>
                </div>
                <div className="win-settings-desc">Yeelight 局域网直连 · OpenRGB 外设 · Home Assistant（米家）</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Button appearance="subtle" size="small" onClick={() => setLightOpen((v) => !v)}>
                  {lightOpen ? '收起' : '配置'}
                </Button>
                <Switch
                  checked={lightCfg.enabled}
                  onChange={(_, d) => {
                    const next = { ...lightCfg, enabled: d.checked };
                    setLightCfg(next);
                    saveAmbientLightingConfig(next);
                  }}
                />
              </div>
            </div>
            {lightOpen && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <Input
                    size="small"
                    placeholder="Yeelight 局域网 IP（如 192.168.1.50）"
                    value={lightCfg.yeelightHost}
                    onChange={(_, d) => {
                      const next = { ...lightCfg, yeelightHost: d.value };
                      setLightCfg(next);
                      saveAmbientLightingConfig(next);
                    }}
                  />
                  <Input
                    size="small"
                    placeholder="OpenRGB 地址（如 127.0.0.1）"
                    value={lightCfg.openRgbHost}
                    onChange={(_, d) => {
                      const next = { ...lightCfg, openRgbHost: d.value };
                      setLightCfg(next);
                      saveAmbientLightingConfig(next);
                    }}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: 8 }}>
                  <Input
                    size="small"
                    placeholder="Home Assistant URL"
                    value={lightCfg.haUrl}
                    onChange={(_, d) => {
                      const next = { ...lightCfg, haUrl: d.value };
                      setLightCfg(next);
                      saveAmbientLightingConfig(next);
                    }}
                  />
                  <Input
                    size="small"
                    type="password"
                    placeholder="HA 长期访问令牌"
                    value={lightCfg.haToken}
                    onChange={(_, d) => {
                      const next = { ...lightCfg, haToken: d.value };
                      setLightCfg(next);
                      saveAmbientLightingConfig(next);
                    }}
                  />
                  <Input
                    size="small"
                    placeholder="灯光实体 ID（如 light.desk）"
                    value={lightCfg.haEntityId}
                    onChange={(_, d) => {
                      const next = { ...lightCfg, haEntityId: d.value };
                      setLightCfg(next);
                      saveAmbientLightingConfig(next);
                    }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Button
                    appearance="secondary"
                    size="small"
                    onClick={async () => {
                      const accent =
                        getComputedStyle(document.documentElement)
                          .getPropertyValue('--win-accent')
                          .trim() || '#60a5fa';
                      try {
                        const hit = await pushAmbientLightingColor(lightCfg, hexToRgb(accent));
                        showToast(
                          hit.length > 0
                            ? `灯光已同步：${hit.join(' / ')}`
                            : '未检测到可连接灯具，请检查 IP 与局域网控制开关'
                        );
                      } catch (err: any) {
                        showToast(err?.message || '灯光测试失败');
                      }
                    }}
                  >
                    测试灯光同步
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <SpectrumOverlay open={spectrumOpen} onClose={() => setSpectrumOpen(false)} />

      {/* External Developer Components */}
      <section className="win-settings-section">
        <h2 className="win-settings-section-title">
          外部扩展组件 ({externalList.length})
        </h2>
        {externalList.length === 0 ? (
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <span className="win-settings-icon">
                <PlugConnected20Regular />
              </span>
              <div className="win-settings-text">
                <div className="win-settings-title">暂未导入外部组件</div>
                <div className="win-settings-desc">
                  支持 Melo Pulse 组件清单（JSON）
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="win-settings-stack">
            {externalList.map((comp) => {
              const rtStatus = componentRuntime.getStatus(comp.id);
              const settingDefs = comp.contributes?.settings || [];
              const settingVals =
                comp.enabled && settingDefs.length > 0
                  ? getComponentSettings(comp.id, settingDefs)
                  : {};
              void extSettingsTick;
              return (
                <div
                  key={comp.id}
                  className="win-settings-card"
                  style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div className="win-settings-text">
                      <div className="win-settings-title" style={{ fontWeight: 600 }}>
                        {comp.name}
                        <span className="win-status-pill" style={{ marginLeft: 8 }}>
                          v{comp.version}
                        </span>
                        <span className="win-status-pill" style={{ marginLeft: 6 }}>
                          Pulse
                        </span>
                        {comp.enabled && rtStatus.active && !rtStatus.error && (
                          <span className="win-status-pill accent" style={{ marginLeft: 6 }}>
                            运行中
                          </span>
                        )}
                        {comp.enabled && rtStatus.error && (
                          <span className="win-status-pill" style={{ marginLeft: 6 }}>
                            错误：{rtStatus.error}
                          </span>
                        )}
                      </div>
                      <div className="win-settings-desc">
                        {comp.description || comp.id}
                        {comp.permissions.length > 0
                          ? ` · 权限：${comp.permissions.join(', ')}`
                          : ''}
                      </div>
                    </div>
                    <div className="win-settings-control">
                      <Button
                        appearance="subtle"
                        size="small"
                        icon={<Delete16Regular />}
                        onClick={() => {
                          setExternalList(removeExternalComponent(comp.id));
                          componentRuntime.syncFromStorage();
                          showToast(`已移除组件：${comp.name}`);
                        }}
                      />
                      <Switch
                        checked={comp.enabled}
                        onChange={(_, d) => {
                          setExternalList(toggleExternalComponent(comp.id, d.checked));
                          componentRuntime.syncFromStorage();
                        }}
                      />
                    </div>
                  </div>

                  {comp.enabled && settingDefs.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        paddingTop: 8,
                        borderTop: '1px solid var(--win-stroke)',
                      }}
                    >
                      {settingDefs.map((field) => {
                        const val = settingVals[field.key];
                        const updateVal = (nextVal: string | number | boolean) => {
                          const merged = setComponentSettings(comp.id, { [field.key]: nextVal });
                          componentRuntime.notifySettingsChanged(comp.id, merged);
                          setExtSettingsTick((t) => t + 1);
                        };
                        return (
                          <div
                            key={field.key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 12,
                            }}
                          >
                            <div className="win-settings-text">
                              <div style={{ fontSize: 13, fontWeight: 500 }}>{field.title}</div>
                              {field.description && (
                                <div className="win-settings-desc">{field.description}</div>
                              )}
                            </div>
                            {field.type === 'boolean' ? (
                              <Switch
                                checked={Boolean(val)}
                                onChange={(_, d) => updateVal(d.checked)}
                              />
                            ) : field.type === 'select' && field.options?.length ? (
                              <Dropdown
                                size="small"
                                value={String(val ?? field.options[0])}
                                selectedOptions={[String(val ?? field.options[0])]}
                                onOptionSelect={(_, d) =>
                                  updateVal(d.optionValue || field.options![0])
                                }
                                style={{ minWidth: 160 }}
                              >
                                {field.options.map((opt) => (
                                  <Option key={opt} value={opt}>
                                    {opt}
                                  </Option>
                                ))}
                              </Dropdown>
                            ) : (
                              <Input
                                size="small"
                                type={
                                  field.secret
                                    ? 'password'
                                    : field.type === 'number'
                                    ? 'number'
                                    : 'text'
                                }
                                value={String(val ?? '')}
                                style={{ width: 220 }}
                                onChange={(_, d) =>
                                  updateVal(field.type === 'number' ? Number(d.value) || 0 : d.value)
                                }
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {pendingImport && (() => {
        const perms = pendingImport.permissions;
        const hasLibRead = perms.includes('library:read');
        const hasNet = perms.includes('network:fetch') || perms.includes('network:webhook');
        const hasExfilRisk = hasLibRead && hasNet;
        const domains = pendingImport.allowedDomains || [];
        const webhookUrls = (pendingImport.webhooks || []).map((w) => w.url);
        return (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1200,
              background: 'rgba(0, 0, 0, 0.52)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
            }}
            onClick={() => setPendingImport(null)}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 500,
                maxHeight: '82vh',
                overflowY: 'auto',
                background: 'var(--bg-elevated, #242424)',
                color: 'var(--text-primary, #f5f5f5)',
                border: '1px solid var(--border-subtle, rgba(255,255,255,0.12))',
                borderRadius: 12,
                padding: '20px 22px',
                boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>
                确认导入外部组件
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary, #a1a1aa)', marginBottom: 14 }}>
                {pendingImport.name} · v{pendingImport.version} · {pendingImport.author}
              </div>

              {hasExfilRisk && (
                <div
                  style={{
                    background: 'rgba(220, 38, 38, 0.14)',
                    border: '1px solid rgba(239, 68, 68, 0.5)',
                    color: '#ef4444',
                    borderRadius: 8,
                    padding: '10px 12px',
                    fontSize: 12.5,
                    lineHeight: 1.5,
                    marginBottom: 14,
                    fontWeight: 500,
                  }}
                >
                  高风险组合：该组件同时申请了「读取曲库与听歌统计」和「网络外发」权限，可将歌单与听歌记录发送到外部域名，请仅导入信任来源。
                </div>
              )}

              <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
                声明权限（{perms.length} 项）
              </div>
              {perms.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 14 }}>
                  无额外敏感权限
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
                  {perms.map((p) => {
                    const meta = PERMISSION_META[p];
                    const isRed = p === 'library:read' || p === 'network:fetch' || p === 'network:webhook';
                    return (
                      <div
                        key={p}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                          padding: '7px 10px',
                          borderRadius: 7,
                          background: isRed
                            ? 'rgba(220, 38, 38, 0.1)'
                            : 'var(--bg-subtle, rgba(128,128,128,0.08))',
                          border: isRed
                            ? '1px solid rgba(239, 68, 68, 0.35)'
                            : '1px solid transparent',
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              color: isRed ? '#ef4444' : 'inherit',
                            }}
                          >
                            {meta?.label || p}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-secondary, #a1a1aa)' }}>
                            {meta?.scope || ''}
                          </div>
                        </div>
                        <code
                          style={{
                            fontSize: 11.5,
                            color: isRed ? '#ef4444' : 'var(--text-secondary, #a1a1aa)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {p}
                        </code>
                      </div>
                    );
                  })}
                </div>
              )}

              {(domains.length > 0 || webhookUrls.length > 0) && (
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: '#ef4444', marginBottom: 6 }}>
                    外部通信目标（请核对域名）
                  </div>
                  <div
                    style={{
                      background: 'rgba(220, 38, 38, 0.08)',
                      border: '1px solid rgba(239, 68, 68, 0.35)',
                      borderRadius: 8,
                      padding: '8px 10px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 6,
                    }}
                  >
                    {domains.map((d) => (
                      <code
                        key={d}
                        style={{
                          fontSize: 12,
                          color: '#ef4444',
                          background: 'rgba(220, 38, 38, 0.12)',
                          padding: '2px 7px',
                          borderRadius: 5,
                        }}
                      >
                        {d}
                      </code>
                    ))}
                    {webhookUrls.map((u, idx) => (
                      <code
                        key={`${u}-${idx}`}
                        style={{
                          fontSize: 12,
                          color: '#ef4444',
                          background: 'rgba(220, 38, 38, 0.12)',
                          padding: '2px 7px',
                          borderRadius: 5,
                        }}
                      >
                        Webhook: {u}
                      </code>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <Button appearance="secondary" onClick={() => setPendingImport(null)}>
                  取消
                </Button>
                <Button appearance="primary" onClick={confirmImportExternalComponent}>
                  确认导入
                </Button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
