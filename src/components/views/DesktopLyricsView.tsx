import React, { useState } from 'react';
import { Button, Dropdown, Input, Option, Switch } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular,
  ArrowDown16Regular,
  ArrowExport16Regular,
  ArrowImport16Regular,
  ArrowUp16Regular,
  LockClosed16Regular,
  LockOpen16Regular,
} from '@fluentui/react-icons';
import { usePlayerStore } from '../../store/playerStore';
import { audioEngine } from '../../services/audioEngine';
import type { DesktopLyricsMode } from '../../services/api';
import type { LyricProviderId } from '../../types/music';

type SectionTab = 'window' | 'layout' | 'style' | 'effect' | 'background' | 'sync';

const SECTIONS: Array<{ id: SectionTab; label: string }> = [
  { id: 'window', label: '窗口' },
  { id: 'layout', label: '布局' },
  { id: 'style', label: '歌词样式' },
  { id: 'effect', label: '歌词特效' },
  { id: 'background', label: '背景图层' },
  { id: 'sync', label: '同步与热键' },
];

const MODE_PRESETS: Array<{ id: DesktopLyricsMode; label: string }> = [
  { id: 'taskbar', label: '任务栏' },
  { id: 'floating', label: '桌面悬浮' },
  { id: 'dock-top', label: '顶部停靠' },
  { id: 'dock-bottom', label: '底部停靠' },
  { id: 'dock-left', label: '左侧停靠' },
  { id: 'dock-right', label: '右侧停靠' },
  { id: 'wallpaper', label: '桌面壁纸' },
];

const PROVIDER_LABELS: Record<LyricProviderId, string> = {
  ttml: '精校逐字 (TTML)',
  local: '本地歌词',
  netease: '网易云',
  qq: 'QQ 音乐',
  lrclib: 'LRCLIB',
  kugou: '酷狗',
};

const FONT_LABELS: Record<string, string> = {
  'Microsoft YaHei UI': '微软雅黑 UI',
  'Segoe UI Variable Display': 'Segoe UI Variable',
  'PingFang SC': '苹方',
  'HarmonyOS Sans SC': 'HarmonyOS Sans',
  SimHei: '黑体',
  SimSun: '宋体',
  KaiTi: '楷体',
};

function rangeBg(val: number, min: number, max: number): string {
  const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
  return `linear-gradient(to right, var(--win-accent) 0%, var(--win-accent) ${pct}%, var(--win-stroke-strong) ${pct}%, var(--win-stroke-strong) 100%)`;
}

export const DesktopLyricsView: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const cfg = usePlayerStore((s) => s.desktopLyrics);
  const setCfg = usePlayerStore((s) => s.setDesktopLyrics);
  const applyPreset = usePlayerStore((s) => s.applyDesktopLyricsPreset);
  const resetCfg = usePlayerStore((s) => s.resetDesktopLyrics);
  const showToast = usePlayerStore((s) => s.showToast);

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

  const [section, setSection] = useState<SectionTab>('window');

  const moveProvider = (idx: number, dir: -1 | 1) => {
    const next = [...lyricProviderOrder];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setLyricProviderOrder(next);
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `melo-lyrics-config-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出歌词配置');
  };

  const handleImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed && typeof parsed === 'object') {
          setCfg(parsed);
          showToast('已导入歌词配置');
        }
      } catch {
        showToast('配置文件格式无效');
      }
    };
    input.click();
  };

  const isMultiLine =
    cfg.mode === 'dock-left' || cfg.mode === 'dock-right' || cfg.mode === 'wallpaper';

  return (
    <div style={{ maxWidth: 880 }}>
      {/* Header + Master Toggle */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 14,
          flexWrap: 'wrap',
        }}
      >
        {embedded ? (
          <div style={{ fontSize: 15, fontWeight: 600 }}>桌面歌词开关与模式</div>
        ) : (
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>桌面歌词</h2>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {cfg.mode === 'floating' && (
            <Button
              size="small"
              appearance="subtle"
              icon={cfg.locked ? <LockClosed16Regular /> : <LockOpen16Regular />}
              onClick={() => setCfg({ locked: !cfg.locked })}
            >
              {cfg.locked ? '已锁定' : '未锁定'}
            </Button>
          )}
          <Button
            size="small"
            appearance="subtle"
            icon={<ArrowClockwise16Regular />}
            onClick={() => {
              resetCfg();
              showToast('已恢复默认设置');
            }}
          >
            恢复默认
          </Button>
          <Switch
            checked={cfg.enabled}
            label={cfg.enabled ? '已开启' : '已关闭'}
            onChange={(_, d) => {
              setCfg({ enabled: d.checked });
              if (d.checked) {
                audioEngine.pushDesktopLyricsTimeline();
              }
            }}
          />
        </div>
      </div>

      {/* Mode Switcher Bar */}
      <section className="win-card" style={{ marginBottom: 14, padding: '12px 14px' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {MODE_PRESETS.map((m) => {
            const active = cfg.mode === m.id;
            return (
              <Button
                key={m.id}
                size="small"
                appearance={active ? 'primary' : 'subtle'}
                onClick={() => {
                  applyPreset(m.id);
                  if (cfg.enabled) {
                    audioEngine.pushDesktopLyricsTimeline();
                  }
                }}
              >
                {m.label}
              </Button>
            );
          })}
        </div>
      </section>

      {/* Section Segmented Navigation (6 BetterLyrics-aligned sections) */}
      <div
        style={{
          display: 'flex',
          gap: 6,
          flexWrap: 'wrap',
          marginBottom: 14,
          padding: 4,
          borderRadius: 10,
          background: 'var(--win-surface)',
          border: '1px solid var(--win-stroke)',
        }}
      >
        {SECTIONS.map((s) => {
          const active = section === s.id;
          return (
            <button
              key={s.id}
              onClick={() => setSection(s.id)}
              style={{
                flex: '1 1 auto',
                minWidth: 88,
                padding: '7px 12px',
                borderRadius: 7,
                border: 'none',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: active ? 600 : 500,
                background: active ? 'var(--win-accent)' : 'transparent',
                color: active ? '#fff' : 'var(--win-text-primary)',
                transition: 'background 0.14s ease, color 0.14s ease',
              }}
            >
              {s.label}
            </button>
          );
        })}
      </div>

      {/* ═══════════════ 1. 窗口 ═══════════════ */}
      {section === 'window' && (
        <section className="win-card">
          {cfg.mode === 'taskbar' && (
            <>
              <div className="win-setting-row">
                <span>任务栏停靠位置</span>
                <Dropdown
                  value={
                    cfg.taskbarAlign === 'auto'
                      ? '自动'
                      : cfg.taskbarAlign === 'left'
                      ? '左侧'
                      : cfg.taskbarAlign === 'center'
                      ? '居中'
                      : '托盘左侧'
                  }
                  selectedOptions={[cfg.taskbarAlign]}
                  onOptionSelect={(_, d) =>
                    setCfg({
                      taskbarAlign: (d.optionValue || 'auto') as
                        | 'auto'
                        | 'left'
                        | 'center'
                        | 'right',
                    })
                  }
                  style={{ minWidth: 160 }}
                >
                  <Option value="auto">自动</Option>
                  <Option value="left">左侧</Option>
                  <Option value="center">居中</Option>
                  <Option value="right">托盘左侧</Option>
                </Dropdown>
              </div>
              <div className="win-setting-row">
                <span>显示宽度 ({cfg.taskbarWidth} px)</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.taskbarWidth, 220, 760) }}
                  min={220}
                  max={760}
                  step={10}
                  value={cfg.taskbarWidth}
                  onChange={(e) => setCfg({ taskbarWidth: Number(e.target.value) })}
                />
              </div>
              <div className="win-setting-row">
                <span>
                  水平偏移 ({cfg.taskbarOffsetX >= 0 ? `+${cfg.taskbarOffsetX}` : cfg.taskbarOffsetX}{' '}
                  px)
                </span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.taskbarOffsetX, -320, 320) }}
                  min={-320}
                  max={320}
                  step={8}
                  value={cfg.taskbarOffsetX}
                  onChange={(e) => setCfg({ taskbarOffsetX: Number(e.target.value) })}
                />
              </div>
            </>
          )}

          {(cfg.mode === 'dock-top' || cfg.mode === 'dock-bottom') && (
            <div className="win-setting-row">
              <span>停靠栏高度 ({cfg.dockHeight} px)</span>
              <input
                type="range"
                className="win-range"
                style={{ maxWidth: 180, background: rangeBg(cfg.dockHeight, 36, 120) }}
                min={36}
                max={120}
                step={2}
                value={cfg.dockHeight}
                onChange={(e) => setCfg({ dockHeight: Number(e.target.value) })}
              />
            </div>
          )}

          {cfg.mode === 'floating' && (
            <div className="win-setting-row">
              <span>锁定鼠标穿透</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Switch
                  checked={cfg.locked}
                  onChange={(_, d) => setCfg({ locked: d.checked })}
                />
                <Button
                  appearance="subtle"
                  size="small"
                  onClick={() => setCfg({ floatingX: null, floatingY: null })}
                >
                  重置位置
                </Button>
              </div>
            </div>
          )}

          {(cfg.mode === 'floating' ||
            cfg.mode === 'taskbar' ||
            cfg.mode === 'dock-top' ||
            cfg.mode === 'dock-bottom') && (
            <div className="win-setting-row">
              <span>悬停显示播控按钮</span>
              <Switch
                checked={cfg.showHoverControls}
                onChange={(_, d) => setCfg({ showHoverControls: d.checked })}
              />
            </div>
          )}

          {cfg.mode !== 'wallpaper' && cfg.mode !== 'taskbar' && (
            <div className="win-setting-row">
              <span>窗口置顶</span>
              <Switch
                checked={cfg.alwaysOnTop}
                onChange={(_, d) => setCfg({ alwaysOnTop: d.checked })}
              />
            </div>
          )}

          <div className="win-setting-row">
            <span>环境明暗自适应</span>
            <Switch
              checked={cfg.adaptToEnvironment}
              onChange={(_, d) => setCfg({ adaptToEnvironment: d.checked })}
            />
          </div>

          <div className="win-setting-row">
            <span>暂停时自动隐藏</span>
            <Switch
              checked={cfg.autoHideWhenPaused}
              onChange={(_, d) => setCfg({ autoHideWhenPaused: d.checked })}
            />
          </div>

          {cfg.autoHideWhenPaused && (
            <div className="win-setting-row">
              <span>自动隐藏延迟 ({cfg.autoHideDelayMs} ms)</span>
              <input
                type="range"
                className="win-range"
                style={{ maxWidth: 180, background: rangeBg(cfg.autoHideDelayMs, 200, 5000) }}
                min={200}
                max={5000}
                step={100}
                value={cfg.autoHideDelayMs}
                onChange={(e) => setCfg({ autoHideDelayMs: Number(e.target.value) })}
              />
            </div>
          )}

          <div className="win-setting-row">
            <span>边缘羽化</span>
            <Switch
              checked={cfg.edgeFeatheringEnabled}
              onChange={(_, d) => setCfg({ edgeFeatheringEnabled: d.checked })}
            />
          </div>

          {cfg.edgeFeatheringEnabled && (
            <>
              <div className="win-setting-row">
                <span>左边缘羽化 ({cfg.edgeFeatheringLeft} px)</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.edgeFeatheringLeft, 0, 48) }}
                  min={0}
                  max={48}
                  step={2}
                  value={cfg.edgeFeatheringLeft}
                  onChange={(e) => setCfg({ edgeFeatheringLeft: Number(e.target.value) })}
                />
              </div>
              <div className="win-setting-row">
                <span>右边缘羽化 ({cfg.edgeFeatheringRight} px)</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.edgeFeatheringRight, 0, 48) }}
                  min={0}
                  max={48}
                  step={2}
                  value={cfg.edgeFeatheringRight}
                  onChange={(e) => setCfg({ edgeFeatheringRight: Number(e.target.value) })}
                />
              </div>
            </>
          )}

          <div className="win-setting-row" style={{ marginBottom: 0 }}>
            <span>渲染帧率</span>
            <Dropdown
              value={`${cfg.fps} FPS`}
              selectedOptions={[String(cfg.fps)]}
              onOptionSelect={(_, d) =>
                setCfg({ fps: Number(d.optionValue || 60) as 30 | 60 | 120 })
              }
              style={{ minWidth: 140 }}
            >
              <Option value="30">30 FPS</Option>
              <Option value="60">60 FPS</Option>
              <Option value="120">120 FPS</Option>
            </Dropdown>
          </div>
        </section>
      )}

      {/* ═══════════════ 2. 布局 ═══════════════ */}
      {section === 'layout' && (
        <section className="win-card">
          {!isMultiLine && (
            <>
              <div className="win-setting-row">
                <span>显示专辑封面</span>
                <Switch
                  checked={cfg.showAlbumArt}
                  onChange={(_, d) => setCfg({ showAlbumArt: d.checked })}
                />
              </div>
              {cfg.showAlbumArt && (
                <>
                  <div className="win-setting-row">
                    <span>封面圆角 ({cfg.albumArtRadius}%)</span>
                    <input
                      type="range"
                      className="win-range"
                      style={{ maxWidth: 180, background: rangeBg(cfg.albumArtRadius, 0, 50) }}
                      min={0}
                      max={50}
                      step={2}
                      value={cfg.albumArtRadius}
                      onChange={(e) => setCfg({ albumArtRadius: Number(e.target.value) })}
                    />
                  </div>
                  <div className="win-setting-row">
                    <span>封面阴影</span>
                    <Switch
                      checked={cfg.albumArtShadow}
                      onChange={(_, d) => setCfg({ albumArtShadow: d.checked })}
                    />
                  </div>
                </>
              )}
            </>
          )}

          <div className="win-setting-row">
            <span>双行显示</span>
            <Dropdown
              value={
                cfg.subLineMode === 'auto'
                  ? '自动（译文 / 音译）'
                  : cfg.subLineMode === 'translation'
                  ? '仅译文'
                  : cfg.subLineMode === 'roman'
                  ? '仅音译'
                  : cfg.subLineMode === 'next'
                  ? '下一句预告'
                  : '单行'
              }
              selectedOptions={[cfg.subLineMode]}
              onOptionSelect={(_, d) =>
                setCfg({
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
            <span>文字对齐</span>
            <Dropdown
              value={
                cfg.textAlign === 'auto'
                  ? '自动'
                  : cfg.textAlign === 'left'
                  ? '左对齐'
                  : cfg.textAlign === 'center'
                  ? '居中'
                  : '右对齐'
              }
              selectedOptions={[cfg.textAlign]}
              onOptionSelect={(_, d) =>
                setCfg({
                  textAlign: (d.optionValue || 'auto') as 'auto' | 'left' | 'center' | 'right',
                })
              }
              style={{ minWidth: 160 }}
            >
              <Option value="auto">自动</Option>
              <Option value="left">左对齐</Option>
              <Option value="center">居中</Option>
              <Option value="right">右对齐</Option>
            </Dropdown>
          </div>

          {cfg.mode !== 'taskbar' && (
            <div className="win-setting-row">
              <span>自动换行</span>
              <Switch
                checked={cfg.autoWrap}
                onChange={(_, d) => setCfg({ autoWrap: d.checked })}
              />
            </div>
          )}

          {isMultiLine && (
            <>
              <div className="win-setting-row">
                <span>行间距 ({cfg.lineSpacing.toFixed(2)})</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.lineSpacing, 0.2, 1.2) }}
                  min={0.2}
                  max={1.2}
                  step={0.05}
                  value={cfg.lineSpacing}
                  onChange={(e) => setCfg({ lineSpacing: Number(e.target.value) })}
                />
              </div>
              <div className="win-setting-row" style={{ marginBottom: 0 }}>
                <span>播放行纵向位置 ({cfg.playingLineAnchor}%)</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.playingLineAnchor, 15, 85) }}
                  min={15}
                  max={85}
                  step={5}
                  value={cfg.playingLineAnchor}
                  onChange={(e) => setCfg({ playingLineAnchor: Number(e.target.value) })}
                />
              </div>
            </>
          )}
        </section>
      )}

      {/* ═══════════════ 3. 歌词样式 ═══════════════ */}
      {section === 'style' && (
        <section className="win-card">
          <div className="win-setting-row">
            <span>字体</span>
            <Dropdown
              value={FONT_LABELS[cfg.fontFamily] || cfg.fontFamily}
              selectedOptions={[cfg.fontFamily]}
              onOptionSelect={(_, d) =>
                setCfg({ fontFamily: d.optionValue || 'Microsoft YaHei UI' })
              }
              style={{ minWidth: 180 }}
            >
              {Object.entries(FONT_LABELS).map(([k, v]) => (
                <Option key={k} value={k}>
                  {v}
                </Option>
              ))}
            </Dropdown>
          </div>

          <div className="win-setting-row">
            <span>原文字号 ({cfg.fontSize} px)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.fontSize, 12, 40) }}
              min={12}
              max={40}
              step={1}
              value={cfg.fontSize}
              onChange={(e) => setCfg({ fontSize: Number(e.target.value) })}
            />
          </div>

          <div className="win-setting-row">
            <span>副行字号 ({cfg.subFontSize} px)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.subFontSize, 10, 26) }}
              min={10}
              max={26}
              step={1}
              value={cfg.subFontSize}
              onChange={(e) => setCfg({ subFontSize: Number(e.target.value) })}
            />
          </div>

          <div className="win-setting-row">
            <span>字重</span>
            <Dropdown
              value={
                cfg.fontWeight >= 700
                  ? '粗体'
                  : cfg.fontWeight >= 600
                  ? '半粗'
                  : cfg.fontWeight >= 500
                  ? '中等'
                  : cfg.fontWeight >= 400
                  ? '标准'
                  : '细体'
              }
              selectedOptions={[String(cfg.fontWeight)]}
              onOptionSelect={(_, d) => setCfg({ fontWeight: Number(d.optionValue || 600) })}
              style={{ minWidth: 160 }}
            >
              <Option value="300">细体</Option>
              <Option value="400">标准</Option>
              <Option value="500">中等</Option>
              <Option value="600">半粗</Option>
              <Option value="700">粗体</Option>
            </Dropdown>
          </div>

          <div className="win-setting-row">
            <span>已播不透明度 ({cfg.playedOpacity}%)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.playedOpacity, 20, 100) }}
              min={20}
              max={100}
              step={5}
              value={cfg.playedOpacity}
              onChange={(e) => setCfg({ playedOpacity: Number(e.target.value) })}
            />
          </div>

          <div className="win-setting-row">
            <span>未播不透明度 ({cfg.unplayedOpacity}%)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.unplayedOpacity, 10, 100) }}
              min={10}
              max={100}
              step={5}
              value={cfg.unplayedOpacity}
              onChange={(e) => setCfg({ unplayedOpacity: Number(e.target.value) })}
            />
          </div>

          <div className="win-setting-row">
            <span>副行不透明度 ({cfg.subOpacity}%)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.subOpacity, 15, 100) }}
              min={15}
              max={100}
              step={5}
              value={cfg.subOpacity}
              onChange={(e) => setCfg({ subOpacity: Number(e.target.value) })}
            />
          </div>

          <div className="win-setting-row">
            <span>配色方案</span>
            <Dropdown
              value={
                cfg.colorMode === 'adaptive-gray'
                  ? '自适应灰度'
                  : cfg.colorMode === 'accent'
                  ? '系统强调色'
                  : cfg.colorMode === 'chameleon'
                  ? '专辑封面取色'
                  : cfg.colorMode === 'white'
                  ? '纯白'
                  : cfg.colorMode === 'dark'
                  ? '深炭'
                  : '自定义'
              }
              selectedOptions={[cfg.colorMode]}
              onOptionSelect={(_, d) =>
                setCfg({
                  colorMode: (d.optionValue || 'adaptive-gray') as
                    | 'adaptive-gray'
                    | 'accent'
                    | 'chameleon'
                    | 'white'
                    | 'dark'
                    | 'custom',
                })
              }
              style={{ minWidth: 180 }}
            >
              <Option value="adaptive-gray">自适应灰度</Option>
              <Option value="accent">系统强调色</Option>
              <Option value="chameleon">专辑封面取色</Option>
              <Option value="white">纯白</Option>
              <Option value="dark">深炭</Option>
              <Option value="custom">自定义</Option>
            </Dropdown>
          </div>

          {cfg.colorMode === 'custom' && (
            <div className="win-setting-row">
              <span>自定义已播 / 未播颜色</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="color"
                  value={cfg.customPlayedColor}
                  onChange={(e) => setCfg({ customPlayedColor: e.target.value })}
                  style={{ width: 32, height: 26, border: 'none', background: 'transparent' }}
                />
                <input
                  type="color"
                  value={cfg.customUnplayedColor}
                  onChange={(e) => setCfg({ customUnplayedColor: e.target.value })}
                  style={{ width: 32, height: 26, border: 'none', background: 'transparent' }}
                />
              </div>
            </div>
          )}

          <div className="win-setting-row" style={{ marginBottom: cfg.strokeWidth > 0 ? 12 : 0 }}>
            <span>文字描边 ({cfg.strokeWidth.toFixed(1)} px)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.strokeWidth, 0, 3) }}
              min={0}
              max={3}
              step={0.5}
              value={cfg.strokeWidth}
              onChange={(e) => setCfg({ strokeWidth: Number(e.target.value) })}
            />
          </div>

          {cfg.strokeWidth > 0 && (
            <div className="win-setting-row" style={{ marginBottom: 0 }}>
              <span>描边颜色</span>
              <input
                type="color"
                value={cfg.strokeColor}
                onChange={(e) => setCfg({ strokeColor: e.target.value })}
                style={{ width: 32, height: 26, border: 'none', background: 'transparent' }}
              />
            </div>
          )}
        </section>
      )}

      {/* ═══════════════ 4. 歌词特效 ═══════════════ */}
      {section === 'effect' && (
        <section className="win-card">
          <div className="win-setting-row">
            <span>逐字扫色模式</span>
            <Dropdown
              value={
                cfg.wordByWordMode === 'auto'
                  ? '自动'
                  : cfg.wordByWordMode === 'always'
                  ? '始终启用'
                  : '关闭'
              }
              selectedOptions={[cfg.wordByWordMode]}
              onOptionSelect={(_, d) =>
                setCfg({
                  wordByWordMode: (d.optionValue || 'auto') as 'auto' | 'always' | 'never',
                })
              }
              style={{ minWidth: 160 }}
            >
              <Option value="auto">自动</Option>
              <Option value="always">始终启用</Option>
              <Option value="never">关闭</Option>
            </Dropdown>
          </div>

          <div className="win-setting-row">
            <span>文字柔光</span>
            <Switch
              checked={cfg.glowEffect}
              onChange={(_, d) => setCfg({ glowEffect: d.checked })}
            />
          </div>

          {cfg.glowEffect && (
            <>
              <div className="win-setting-row">
                <span>柔光作用范围</span>
                <Dropdown
                  value={cfg.glowScope === 'long-syllable' ? '仅长音节' : '全部已播歌词'}
                  selectedOptions={[cfg.glowScope]}
                  onOptionSelect={(_, d) =>
                    setCfg({
                      glowScope: (d.optionValue || 'long-syllable') as 'long-syllable' | 'all',
                    })
                  }
                  style={{ minWidth: 160 }}
                >
                  <Option value="long-syllable">仅长音节</Option>
                  <Option value="all">全部已播歌词</Option>
                </Dropdown>
              </div>
              {cfg.glowScope === 'long-syllable' && (
                <div className="win-setting-row">
                  <span>长音节阈值 ({cfg.glowLongSyllableMs} ms)</span>
                  <input
                    type="range"
                    className="win-range"
                    style={{
                      maxWidth: 180,
                      background: rangeBg(cfg.glowLongSyllableMs, 300, 2000),
                    }}
                    min={300}
                    max={2000}
                    step={50}
                    value={cfg.glowLongSyllableMs}
                    onChange={(e) => setCfg({ glowLongSyllableMs: Number(e.target.value) })}
                  />
                </div>
              )}
              <div className="win-setting-row">
                <span>柔光强度 ({cfg.glowAmount})</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.glowAmount, 2, 20) }}
                  min={2}
                  max={20}
                  step={1}
                  value={cfg.glowAmount}
                  onChange={(e) => setCfg({ glowAmount: Number(e.target.value) })}
                />
              </div>
            </>
          )}

          <div className="win-setting-row">
            <span>柔和文字阴影</span>
            <Switch
              checked={cfg.shadowEffect}
              onChange={(_, d) => setCfg({ shadowEffect: d.checked })}
            />
          </div>

          {cfg.shadowEffect && (
            <div className="win-setting-row">
              <span>阴影强度 ({cfg.shadowAmount})</span>
              <input
                type="range"
                className="win-range"
                style={{ maxWidth: 180, background: rangeBg(cfg.shadowAmount, 2, 16) }}
                min={2}
                max={16}
                step={1}
                value={cfg.shadowAmount}
                onChange={(e) => setCfg({ shadowAmount: Number(e.target.value) })}
              />
            </div>
          )}

          <div className="win-setting-row">
            <span>逐字上浮动画</span>
            <Switch
              checked={cfg.floatAnimation}
              onChange={(_, d) => setCfg({ floatAnimation: d.checked })}
            />
          </div>

          {cfg.floatAnimation && (
            <div className="win-setting-row">
              <span>上浮幅度 ({cfg.floatAmount} px)</span>
              <input
                type="range"
                className="win-range"
                style={{ maxWidth: 180, background: rangeBg(cfg.floatAmount, 1, 12) }}
                min={1}
                max={12}
                step={1}
                value={cfg.floatAmount}
                onChange={(e) => setCfg({ floatAmount: Number(e.target.value) })}
              />
            </div>
          )}

          <div className="win-setting-row">
            <span>长音节缩放</span>
            <Switch
              checked={cfg.scaleEffect}
              onChange={(_, d) => setCfg({ scaleEffect: d.checked })}
            />
          </div>

          {cfg.scaleEffect && (
            <div className="win-setting-row">
              <span>缩放比例 ({cfg.scaleAmount}%)</span>
              <input
                type="range"
                className="win-range"
                style={{ maxWidth: 180, background: rangeBg(cfg.scaleAmount, 100, 130) }}
                min={100}
                max={130}
                step={1}
                value={cfg.scaleAmount}
                onChange={(e) => setCfg({ scaleAmount: Number(e.target.value) })}
              />
            </div>
          )}

          <div className="win-setting-row">
            <span>切行缓动曲线</span>
            <Dropdown
              value={
                cfg.scrollEasing === 'spring'
                  ? '弹簧 (Spring)'
                  : cfg.scrollEasing === 'sine'
                  ? '正弦 (Sine)'
                  : '三次方 (Cubic)'
              }
              selectedOptions={[cfg.scrollEasing]}
              onOptionSelect={(_, d) =>
                setCfg({
                  scrollEasing: (d.optionValue || 'spring') as 'spring' | 'sine' | 'cubic',
                })
              }
              style={{ minWidth: 160 }}
            >
              <Option value="spring">弹簧 (Spring)</Option>
              <Option value="sine">正弦 (Sine)</Option>
              <Option value="cubic">三次方 (Cubic)</Option>
            </Dropdown>
          </div>

          <div className="win-setting-row">
            <span>切行时长 ({cfg.scrollDurationMs} ms)</span>
            <input
              type="range"
              className="win-range"
              style={{ maxWidth: 180, background: rangeBg(cfg.scrollDurationMs, 200, 900) }}
              min={200}
              max={900}
              step={20}
              value={cfg.scrollDurationMs}
              onChange={(e) => setCfg({ scrollDurationMs: Number(e.target.value) })}
            />
          </div>

          {isMultiLine && (
            <>
              <div className="win-setting-row">
                <span>非当前行渐隐</span>
                <Switch
                  checked={cfg.fadeInactiveLines}
                  onChange={(_, d) => setCfg({ fadeInactiveLines: d.checked })}
                />
              </div>
              <div className="win-setting-row">
                <span>非当前行景深模糊</span>
                <Switch
                  checked={cfg.blurInactiveLines}
                  onChange={(_, d) => setCfg({ blurInactiveLines: d.checked })}
                />
              </div>
            </>
          )}

          <div
            className="win-setting-row"
            style={{ marginBottom: cfg.gapDotsEnabled ? 12 : 0 }}
          >
            <span>间奏呼吸三点</span>
            <Switch
              checked={cfg.gapDotsEnabled}
              onChange={(_, d) => setCfg({ gapDotsEnabled: d.checked })}
            />
          </div>

          {cfg.gapDotsEnabled && (
            <div className="win-setting-row" style={{ marginBottom: 0 }}>
              <span>间奏最小触发时长 ({Math.round(cfg.gapDotsMinMs / 1000)} 秒)</span>
              <input
                type="range"
                className="win-range"
                style={{ maxWidth: 180, background: rangeBg(cfg.gapDotsMinMs, 3000, 15000) }}
                min={3000}
                max={15000}
                step={1000}
                value={cfg.gapDotsMinMs}
                onChange={(e) => setCfg({ gapDotsMinMs: Number(e.target.value) })}
              />
            </div>
          )}
        </section>
      )}

      {/* ═══════════════ 5. 背景图层 ═══════════════ */}
      {section === 'background' && (
        <section className="win-card">
          <div className="win-setting-row">
            <span>纯色背景层</span>
            <Switch
              checked={cfg.bgPureEnabled}
              onChange={(_, d) => setCfg({ bgPureEnabled: d.checked })}
            />
          </div>

          {cfg.bgPureEnabled && (
            <>
              <div className="win-setting-row">
                <span>纯色不透明度 ({cfg.bgPureOpacity}%)</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.bgPureOpacity, 5, 90) }}
                  min={5}
                  max={90}
                  step={5}
                  value={cfg.bgPureOpacity}
                  onChange={(e) => setCfg({ bgPureOpacity: Number(e.target.value) })}
                />
              </div>
              <div className="win-setting-row">
                <span>纯色背景颜色</span>
                <input
                  type="color"
                  value={cfg.bgPureColor}
                  onChange={(e) => setCfg({ bgPureColor: e.target.value })}
                  style={{ width: 32, height: 26, border: 'none', background: 'transparent' }}
                />
              </div>
            </>
          )}

          {cfg.mode !== 'taskbar' && (
            <>
              <div className="win-setting-row">
                <span>专辑封面柔焦背景</span>
                <Switch
                  checked={cfg.bgCoverEnabled}
                  onChange={(_, d) => setCfg({ bgCoverEnabled: d.checked })}
                />
              </div>
              {cfg.bgCoverEnabled && (
                <>
                  <div className="win-setting-row">
                    <span>封面背景不透明度 ({cfg.bgCoverOpacity}%)</span>
                    <input
                      type="range"
                      className="win-range"
                      style={{ maxWidth: 180, background: rangeBg(cfg.bgCoverOpacity, 10, 100) }}
                      min={10}
                      max={100}
                      step={5}
                      value={cfg.bgCoverOpacity}
                      onChange={(e) => setCfg({ bgCoverOpacity: Number(e.target.value) })}
                    />
                  </div>
                  <div className="win-setting-row">
                    <span>封面模糊度 ({cfg.bgCoverBlur})</span>
                    <input
                      type="range"
                      className="win-range"
                      style={{ maxWidth: 180, background: rangeBg(cfg.bgCoverBlur, 2, 24) }}
                      min={2}
                      max={24}
                      step={2}
                      value={cfg.bgCoverBlur}
                      onChange={(e) => setCfg({ bgCoverBlur: Number(e.target.value) })}
                    />
                  </div>
                </>
              )}

              <div className="win-setting-row">
                <span>动态流体背景</span>
                <Switch
                  checked={cfg.bgFluidEnabled}
                  onChange={(_, d) => setCfg({ bgFluidEnabled: d.checked })}
                />
              </div>
              {cfg.bgFluidEnabled && (
                <>
                  <div className="win-setting-row">
                    <span>流体不透明度 ({cfg.bgFluidOpacity}%)</span>
                    <input
                      type="range"
                      className="win-range"
                      style={{ maxWidth: 180, background: rangeBg(cfg.bgFluidOpacity, 10, 100) }}
                      min={10}
                      max={100}
                      step={5}
                      value={cfg.bgFluidOpacity}
                      onChange={(e) => setCfg({ bgFluidOpacity: Number(e.target.value) })}
                    />
                  </div>
                  <div className="win-setting-row">
                    <span>流体流动速度 ({cfg.bgFluidSpeed}%)</span>
                    <input
                      type="range"
                      className="win-range"
                      style={{ maxWidth: 180, background: rangeBg(cfg.bgFluidSpeed, 20, 200) }}
                      min={20}
                      max={200}
                      step={10}
                      value={cfg.bgFluidSpeed}
                      onChange={(e) => setCfg({ bgFluidSpeed: Number(e.target.value) })}
                    />
                  </div>
                </>
              )}
            </>
          )}

          <div className="win-setting-row">
            <span>律动频谱</span>
            <Switch
              checked={cfg.bgSpectrumEnabled}
              onChange={(_, d) => setCfg({ bgSpectrumEnabled: d.checked })}
            />
          </div>

          {cfg.bgSpectrumEnabled && (
            <>
              <div className="win-setting-row">
                <span>频谱样式</span>
                <Dropdown
                  value={cfg.bgSpectrumStyle === 'curve' ? '平滑曲线' : '圆角柱状'}
                  selectedOptions={[cfg.bgSpectrumStyle]}
                  onOptionSelect={(_, d) =>
                    setCfg({ bgSpectrumStyle: (d.optionValue || 'bar') as 'bar' | 'curve' })
                  }
                  style={{ minWidth: 150 }}
                >
                  <Option value="bar">圆角柱状</Option>
                  <Option value="curve">平滑曲线</Option>
                </Dropdown>
              </div>
              <div className="win-setting-row">
                <span>频谱不透明度 ({cfg.bgSpectrumOpacity}%)</span>
                <input
                  type="range"
                  className="win-range"
                  style={{ maxWidth: 180, background: rangeBg(cfg.bgSpectrumOpacity, 10, 100) }}
                  min={10}
                  max={100}
                  step={5}
                  value={cfg.bgSpectrumOpacity}
                  onChange={(e) => setCfg({ bgSpectrumOpacity: Number(e.target.value) })}
                />
              </div>
            </>
          )}

          <div className="win-setting-row" style={{ marginBottom: 0 }}>
            <span>氛围特效层</span>
            <Dropdown
              value={
                cfg.bgAmbient === 'snow'
                  ? '飘雪'
                  : cfg.bgAmbient === 'rain'
                  ? '细雨'
                  : cfg.bgAmbient === 'fog'
                  ? '轻雾'
                  : '关闭'
              }
              selectedOptions={[cfg.bgAmbient]}
              onOptionSelect={(_, d) =>
                setCfg({
                  bgAmbient: (d.optionValue || 'none') as 'none' | 'snow' | 'rain' | 'fog',
                })
              }
              style={{ minWidth: 150 }}
            >
              <Option value="none">关闭</Option>
              <Option value="snow">飘雪</Option>
              <Option value="rain">细雨</Option>
              <Option value="fog">轻雾</Option>
            </Dropdown>
          </div>
        </section>
      )}

      {/* ═══════════════ 6. 同步与热键 ═══════════════ */}
      {section === 'sync' && (
        <>
          <section className="win-card" style={{ marginBottom: 14 }}>
            <div className="win-setting-row">
              <span>
                歌词时间轴偏移 (
                {cfg.lyricOffsetMs >= 0 ? `+${cfg.lyricOffsetMs}` : cfg.lyricOffsetMs} ms)
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Button
                  size="small"
                  appearance="subtle"
                  onClick={() =>
                    setCfg({ lyricOffsetMs: Math.max(-3000, cfg.lyricOffsetMs - 100) })
                  }
                >
                  -0.1s
                </Button>
                <Button
                  size="small"
                  appearance="subtle"
                  onClick={() => setCfg({ lyricOffsetMs: 0 })}
                >
                  归零
                </Button>
                <Button
                  size="small"
                  appearance="subtle"
                  onClick={() =>
                    setCfg({ lyricOffsetMs: Math.min(3000, cfg.lyricOffsetMs + 100) })
                  }
                >
                  +0.1s
                </Button>
              </div>
            </div>

            <div className="win-setting-row">
              <span>歌词源优先级</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {lyricProviderOrder.map((pid, i) => (
                  <div
                    key={pid}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 8px',
                      borderRadius: 6,
                      border: '1px solid var(--win-stroke)',
                      background: 'var(--win-surface)',
                      fontSize: 12,
                    }}
                  >
                    <span>
                      {i + 1}. {PROVIDER_LABELS[pid]}
                    </span>
                    <button
                      onClick={() => moveProvider(i, -1)}
                      disabled={i === 0}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        cursor: i === 0 ? 'default' : 'pointer',
                        opacity: i === 0 ? 0.3 : 0.85,
                        color: 'inherit',
                        padding: 0,
                        display: 'inline-flex',
                      }}
                    >
                      <ArrowUp16Regular />
                    </button>
                    <button
                      onClick={() => moveProvider(i, 1)}
                      disabled={i === lyricProviderOrder.length - 1}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        cursor: i === lyricProviderOrder.length - 1 ? 'default' : 'pointer',
                        opacity: i === lyricProviderOrder.length - 1 ? 0.3 : 0.85,
                        color: 'inherit',
                        padding: 0,
                        display: 'inline-flex',
                      }}
                    >
                      <ArrowDown16Regular />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="win-setting-row">
              <div>
                <span>监听外部播放器（SMTC）</span>
                {externalMedia?.active && (
                  <div style={{ fontSize: 12, color: 'var(--win-accent)', marginTop: 2 }}>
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
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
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

            <div className="win-setting-row" style={{ marginBottom: 0 }}>
              <span>配置备份</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<ArrowExport16Regular />}
                  onClick={handleExport}
                >
                  导出 JSON
                </Button>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<ArrowImport16Regular />}
                  onClick={handleImport}
                >
                  导入 JSON
                </Button>
              </div>
            </div>
          </section>

          <section className="win-card">
            <div className="win-setting-row">
              <span>全局热键</span>
              <Switch
                checked={cfg.globalHotkeys}
                onChange={(_, d) => setCfg({ globalHotkeys: d.checked })}
              />
            </div>
            <div className="win-shortcut-grid">
              <div className="win-shortcut-item">
                <span>歌词显隐</span>
                <kbd>Ctrl + Alt + H</kbd>
              </div>
              <div className="win-shortcut-item">
                <span>锁定穿透</span>
                <kbd>Ctrl + Alt + C</kbd>
              </div>
              <div className="win-shortcut-item">
                <span>切换模式</span>
                <kbd>Ctrl + Alt + M</kbd>
              </div>
              <div className="win-shortcut-item">
                <span>全局播控</span>
                <kbd>Ctrl + Alt + P</kbd>
              </div>
              <div className="win-shortcut-item">
                <span>全局上一首</span>
                <kbd>Ctrl + Alt + ←</kbd>
              </div>
              <div className="win-shortcut-item">
                <span>全局下一首</span>
                <kbd>Ctrl + Alt + →</kbd>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
