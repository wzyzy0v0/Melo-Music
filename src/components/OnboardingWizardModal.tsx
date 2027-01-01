import React, { useState } from 'react';
import { Button, Switch } from '@fluentui/react-components';
import {
  Checkmark16Regular,
  Color20Regular,
  Folder20Regular,
  PaintBrush20Regular,
  PlugConnected20Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
} from '@fluentui/react-icons';
import { usePlayerStore } from '../store/playerStore';
import { MeloLogo } from './MeloLogo';

const STEPS = [
  { id: 0, title: '外观偏好' },
  { id: 1, title: '音乐来源' },
  { id: 2, title: '可选组件' },
] as const;

export const OnboardingWizardModal: React.FC = () => {
  const open = usePlayerStore((s) => s.onboardingOpen);
  const completeOnboarding = usePlayerStore((s) => s.completeOnboarding);
  const darkMode = usePlayerStore((s) => s.darkMode);
  const setDarkMode = usePlayerStore((s) => s.setDarkMode);
  const accentColorMode = usePlayerStore((s) => s.accentColorMode);
  const setAccentColorMode = usePlayerStore((s) => s.setAccentColorMode);
  const visibleSources = usePlayerStore((s) => s.visibleSources);
  const setSourceVisible = usePlayerStore((s) => s.setSourceVisible);
  const desktopLyrics = usePlayerStore((s) => s.desktopLyrics);
  const setDesktopLyrics = usePlayerStore((s) => s.setDesktopLyrics);
  const lanRemoteEnabled = usePlayerStore((s) => s.lanRemoteEnabled);
  const setLanRemoteEnabled = usePlayerStore((s) => s.setLanRemoteEnabled);
  const discordRpcEnabled = usePlayerStore((s) => s.discordRpcEnabled);
  const discordClientId = usePlayerStore((s) => s.discordClientId);
  const setDiscordRpc = usePlayerStore((s) => s.setDiscordRpc);
  const lastFm = usePlayerStore((s) => s.lastFm);
  const setLastFm = usePlayerStore((s) => s.setLastFm);
  const listenBrainz = usePlayerStore((s) => s.listenBrainz);
  const setListenBrainz = usePlayerStore((s) => s.setListenBrainz);
  const showToast = usePlayerStore((s) => s.showToast);

  const [step, setStep] = useState(0);

  if (!open) return null;

  const scrobblerOn = Boolean(lastFm.enabled || listenBrainz.enabled);
  const dialogBg = darkMode ? '#242424' : '#fbfbfb';
  const tileBg = darkMode ? '#2d2d2d' : '#ffffff';

  const handleFinish = () => {
    setStep(0);
    completeOnboarding();
    showToast('偏好配置已完成');
  };

  return (
    <div
      className="win-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1400,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.42)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Melo 配置向导"
        style={{
          width: 'min(560px, 94vw)',
          borderRadius: 12,
          border: '1px solid var(--win-stroke-strong)',
          background: dialogBg,
          color: 'var(--win-text-primary)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.36)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '20px 24px 16px',
            borderBottom: '1px solid var(--win-stroke)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <MeloLogo size={32} />
            <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em' }}>
              欢迎使用 Melo
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {STEPS.map((s) => {
              const active = step === s.id;
              const done = step > s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(s.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    height: 32,
                    padding: '0 12px',
                    borderRadius: 8,
                    whiteSpace: 'nowrap',
                    border: active
                      ? '1px solid var(--win-accent)'
                      : '1px solid var(--win-stroke)',
                    background: active
                      ? 'color-mix(in srgb, var(--win-accent) 16%, transparent)'
                      : tileBg,
                    color: active ? 'var(--win-accent)' : 'var(--win-text-secondary)',
                    fontSize: 12.5,
                    fontWeight: active ? 600 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {done ? <Checkmark16Regular style={{ width: 14, height: 14 }} /> : <span>{s.id + 1}.</span>}
                  <span>{s.title}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div
          style={{
            padding: '18px 24px 20px',
            minHeight: 260,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {step === 0 && (
            <>
              <div style={{ fontSize: 13, fontWeight: 600 }}>界面主题</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setDarkMode(true)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                    borderRadius: 8,
                    border: darkMode
                      ? '1.5px solid var(--win-accent)'
                      : '1px solid var(--win-stroke)',
                    background: darkMode
                      ? 'color-mix(in srgb, var(--win-accent) 12%, transparent)'
                      : tileBg,
                    color: 'var(--win-text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <WeatherMoon20Regular />
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>深色模式</div>
                </button>
                <button
                  type="button"
                  onClick={() => setDarkMode(false)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                    borderRadius: 8,
                    border: !darkMode
                      ? '1.5px solid var(--win-accent)'
                      : '1px solid var(--win-stroke)',
                    background: !darkMode
                      ? 'color-mix(in srgb, var(--win-accent) 12%, transparent)'
                      : tileBg,
                    color: 'var(--win-text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <WeatherSunny20Regular />
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>浅色模式</div>
                </button>
              </div>

              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>强调色</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setAccentColorMode('cover')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                    borderRadius: 8,
                    border:
                      accentColorMode === 'cover'
                        ? '1.5px solid var(--win-accent)'
                        : '1px solid var(--win-stroke)',
                    background:
                      accentColorMode === 'cover'
                        ? 'color-mix(in srgb, var(--win-accent) 12%, transparent)'
                        : tileBg,
                    color: 'var(--win-text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <Color20Regular />
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>跟随封面取色</div>
                </button>
                <button
                  type="button"
                  onClick={() => setAccentColorMode('custom')}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                    borderRadius: 8,
                    border:
                      accentColorMode !== 'cover'
                        ? '1.5px solid var(--win-accent)'
                        : '1px solid var(--win-stroke)',
                    background:
                      accentColorMode !== 'cover'
                        ? 'color-mix(in srgb, var(--win-accent) 12%, transparent)'
                        : tileBg,
                    color: 'var(--win-text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <PaintBrush20Regular />
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>固定强调色</div>
                </button>
              </div>
            </>
          )}

          {step === 1 && (
            <div className="win-settings-stack">
              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <span className="win-settings-icon">
                    <Folder20Regular />
                  </span>
                  <div className="win-settings-text">
                    <div className="win-settings-title">本地音乐</div>
                  </div>
                </div>
                <span className="win-status-pill accent">内置</span>
              </div>

              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <div className="win-settings-text">
                    <div className="win-settings-title">网易云音乐</div>
                  </div>
                </div>
                <Switch
                  checked={visibleSources.netease !== false}
                  onChange={(_, d) => setSourceVisible('netease', d.checked)}
                />
              </div>

              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <div className="win-settings-text">
                    <div className="win-settings-title">LX 自定义音源</div>
                  </div>
                </div>
                <Switch
                  checked={visibleSources.lx !== false}
                  onChange={(_, d) => setSourceVisible('lx', d.checked)}
                />
              </div>

              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <div className="win-settings-text">
                    <div className="win-settings-title">私有云 / NAS</div>
                  </div>
                </div>
                <Switch
                  checked={visibleSources.cloud !== false}
                  onChange={(_, d) => setSourceVisible('cloud', d.checked)}
                />
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="win-settings-stack">
              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <div className="win-settings-text">
                    <div className="win-settings-title">状态栏与桌面歌词</div>
                  </div>
                </div>
                <Switch
                  checked={desktopLyrics.enabled}
                  onChange={(_, d) => setDesktopLyrics({ enabled: d.checked })}
                />
              </div>

              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <div className="win-settings-text">
                    <div className="win-settings-title">局域网手机遥控</div>
                  </div>
                </div>
                <Switch
                  checked={lanRemoteEnabled}
                  onChange={(_, d) => setLanRemoteEnabled(d.checked)}
                />
              </div>

              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <div className="win-settings-text">
                    <div className="win-settings-title">Discord 状态同步</div>
                  </div>
                </div>
                <Switch
                  checked={discordRpcEnabled}
                  onChange={(_, d) => setDiscordRpc(d.checked, discordClientId)}
                />
              </div>

              <div className="win-settings-card" style={{ background: tileBg }}>
                <div className="win-settings-card-main">
                  <span className="win-settings-icon">
                    <PlugConnected20Regular />
                  </span>
                  <div className="win-settings-text">
                    <div className="win-settings-title">第三方听歌足迹</div>
                  </div>
                </div>
                <Switch
                  checked={scrobblerOn}
                  onChange={(_, d) => {
                    setLastFm({ enabled: d.checked });
                    setListenBrainz({ enabled: d.checked });
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '14px 24px',
            borderTop: '1px solid var(--win-stroke)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Button appearance="subtle" onClick={handleFinish}>
            跳过
          </Button>
          <div style={{ display: 'flex', gap: 8 }}>
            {step > 0 && (
              <Button appearance="secondary" onClick={() => setStep((s) => Math.max(0, s - 1))}>
                上一步
              </Button>
            )}
            {step < STEPS.length - 1 ? (
              <Button appearance="primary" onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
                下一步
              </Button>
            ) : (
              <Button appearance="primary" onClick={handleFinish}>
                开始使用
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
