import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input, Switch } from '@fluentui/react-components';
import {
  Phone20Regular,
  Pulse20Regular,
} from '@fluentui/react-icons';
import QRCode from 'qrcode';
import { openWindowsSoundSettings, probeWasapiExclusive, remoteApi } from '../../services/api';
import { EQ_FREQUENCIES, EQ_PRESETS, type EqPresetId } from '../../services/audio/dspChain';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import {
  DirectHardwareIcon,
  GaplessLinkIcon,
  HeadphonesCrossfeedIcon,
  RamPreloadIcon,
} from '../icons/CustomIcons';

export const AdvancedAudioAndRemoteSection: React.FC = () => {
  const {
    wasapiExclusiveEnabled,
    wasapiExclusiveActive,
    audioEngineStatus,
    setWasapiExclusiveEnabled,
    setWasapiExclusiveActive,
    setAudioEngineStatus,
    gaplessEnabled,
    setGaplessEnabled,
    ramPreloadEnabled,
    setRamPreloadEnabled,
    crossfeedMode,
    setCrossfeedMode,
    eqEnabled,
    setEqEnabled,
    eqPreset,
    setEqPreset,
    eqGains,
    setEqBandGain,
    audioOutputDeviceId,
    lanRemoteEnabled,
    setLanRemoteEnabled,
    listenBrainz,
    setListenBrainz,
    sidecarOnline,
    setSignalPathModalOpen,
    showToast,
  } = usePlayerStore();

  const [wasapiHint, setWasapiHint] = useState('');
  const [probing, setProbing] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [remotePin, setRemotePin] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');

  const eqCurve = useMemo(() => {
    const w = 520;
    const h = 88;
    const padX = 16;
    const padY = 12;
    const usableW = w - padX * 2;
    const usableH = h - padY * 2;
    const pts = EQ_FREQUENCIES.map((_, i) => {
      const gain = Math.max(-12, Math.min(12, eqGains[i] ?? 0));
      const x = padX + (i / (EQ_FREQUENCIES.length - 1)) * usableW;
      const y = padY + ((12 - gain) / 24) * usableH;
      return { x, y };
    });
    const linePath = pts
      .map((p, i) => (i === 0 ? `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}` : `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`))
      .join(' ');
    const midY = padY + usableH / 2;
    const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${midY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${midY.toFixed(1)} Z`;
    return { w, h, midY, pts, linePath, areaPath };
  }, [eqGains]);

  useEffect(() => {
    if (!lanRemoteEnabled || !sidecarOnline) {
      setRemoteUrl('');
      setRemotePin('');
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    remoteApi
      .toggle(true)
      .then(async (res) => {
        if (cancelled) return;
        setRemoteUrl(res.url || '');
        setRemotePin(res.pin || '');
        if (res.url) {
          const dataUrl = await QRCode.toDataURL(res.url, { width: 168, margin: 1 });
          if (!cancelled) setQrDataUrl(dataUrl);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lanRemoteEnabled, sidecarOnline]);

  const handleProbeWasapi = async () => {
    setProbing(true);
    try {
      const res = await probeWasapiExclusive(audioOutputDeviceId);
      setWasapiHint(res.message);
      setWasapiExclusiveActive(wasapiExclusiveEnabled && res.supported);
      showToast(res.message);
    } finally {
      setProbing(false);
    }
  };

  return (
    <>
      <section className="win-settings-section">
        <h2 className="win-settings-section-title">高阶声学与无损输出</h2>
        <div className="win-settings-stack">
          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-icon">
                <DirectHardwareIcon />
              </div>
              <div className="win-settings-text">
                <div className="win-settings-title">WASAPI 独占直通模式 (Bit-Perfect)</div>
                <div className="win-settings-desc">
                  {wasapiExclusiveActive && audioEngineStatus
                    ? `已直通：${audioEngineStatus.deviceName} · ${audioEngineStatus.bitDepth}-bit / ${(audioEngineStatus.sampleRateHz / 1000).toFixed(1)} kHz · ${audioEngineStatus.formatLabel} · ${
                        audioEngineStatus.bitPerfect ? 'Bit-Perfect 源码直出' : '直通 DAC（经原生 DSP）'
                      }`
                    : audioEngineStatus?.fallbackReason
                      ? `已回退至共享模式：${audioEngineStatus.fallbackReason}`
                      : wasapiHint ||
                        '由原生 Rust 音频引擎直通硬件 DAC（关闭 EQ/音效且满音量时自动走 Bit-Perfect；开启音效后仍经原生 32-bit DSP 直通 DAC）'}
                </div>
              </div>
            </div>
            <div className="win-settings-control" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Button
                size="small"
                appearance="subtle"
                onClick={() => {
                  openWindowsSoundSettings().catch(() => {
                    showToast('请按 Win+R 输入 mmsys.cpl 打开声音设置');
                  });
                }}
              >
                打开声音设置
              </Button>
              <Button size="small" appearance="secondary" disabled={probing} onClick={handleProbeWasapi}>
                {probing ? '检测中…' : '检测设备'}
              </Button>
              <Switch
                checked={wasapiExclusiveEnabled}
                onChange={async (_, d) => {
                  setWasapiExclusiveEnabled(d.checked);
                  if (d.checked) {
                    const res = await probeWasapiExclusive(audioOutputDeviceId);
                    setWasapiHint(res.message);
                    if (!res.supported) {
                      setWasapiExclusiveActive(false);
                      setAudioEngineStatus(null);
                      showToast(res.message);
                    }
                    await audioEngine.applyExclusiveModeChange(true);
                  } else {
                    setWasapiHint('');
                    await audioEngine.applyExclusiveModeChange(false);
                  }
                }}
              />
            </div>
          </div>

          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-icon">
                <GaplessLinkIcon />
              </div>
              <div className="win-settings-text">
                <div className="win-settings-title">无间隙衔接</div>
                <div className="win-settings-desc">
                  关闭切歌过渡时提前预载下一首，现场专辑与连贯曲目衔接零停顿
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              <Switch checked={gaplessEnabled} onChange={(_, d) => setGaplessEnabled(d.checked)} />
            </div>
          </div>

          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-icon">
                <RamPreloadIcon />
              </div>
              <div className="win-settings-text">
                <div className="win-settings-title">内存预载播放</div>
                <div className="win-settings-desc">
                  本地音乐整首预读至内存缓冲，切歌与拖动零等待（自动限制缓存数量防止占内存）
                </div>
              </div>
            </div>
            <div className="win-settings-control">
              <Switch checked={ramPreloadEnabled} onChange={(_, d) => setRamPreloadEnabled(d.checked)} />
            </div>
          </div>

          <div className="win-settings-card">
            <div className="win-settings-card-main">
              <div className="win-settings-icon">
                <HeadphonesCrossfeedIcon />
              </div>
              <div className="win-settings-text">
                <div className="win-settings-title">耳机声场与空间环绕</div>
                <div className="win-settings-desc">
                  交叉融合左右声道缓解耳机疲劳，或开启空间环绕增强纵深感（搭配系统 Dolby Access 空间音效效果更佳）
                </div>
              </div>
            </div>
            <div className="win-settings-control" style={{ display: 'flex', gap: 6 }}>
              {(
                [
                  ['off', '关'],
                  ['gentle', '柔和'],
                  ['standard', '标准'],
                  ['spatial', '空间环绕'],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  size="small"
                  appearance={crossfeedMode === id ? 'primary' : 'secondary'}
                  onClick={() => {
                    setCrossfeedMode(id);
                    audioEngine.syncDspSettings();
                  }}
                >
                  {label}
                </Button>
              ))}
              <Button size="small" appearance="subtle" onClick={() => setSignalPathModalOpen(true)}>
                音频链路
              </Button>
            </div>
          </div>

          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div className="win-settings-card-main">
                <div className="win-settings-icon">
                  <Pulse20Regular />
                </div>
                <div className="win-settings-text">
                  <div className="win-settings-title">10 段均衡器（EQ）</div>
                  <div className="win-settings-desc">按频段精细调整低频、人声与高频增益，实时生效</div>
                </div>
              </div>
              <Switch
                checked={eqEnabled}
                onChange={(_, d) => {
                  setEqEnabled(d.checked);
                  audioEngine.syncDspSettings();
                }}
              />
            </div>
            {eqEnabled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    borderRadius: 10,
                    background: 'var(--win-surface-2)',
                    border: '1px solid var(--win-stroke)',
                    padding: '6px 8px',
                  }}
                >
                  <svg width="100%" height={eqCurve.h} viewBox={`0 0 ${eqCurve.w} ${eqCurve.h}`}>
                    <defs>
                      <linearGradient id="meloSettingsEqGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--win-accent)" stopOpacity="0.34" />
                        <stop offset="100%" stopColor="var(--win-accent)" stopOpacity="0.02" />
                      </linearGradient>
                    </defs>
                    <line
                      x1="12"
                      y1={eqCurve.midY}
                      x2={eqCurve.w - 12}
                      y2={eqCurve.midY}
                      stroke="var(--win-stroke-strong)"
                      strokeDasharray="3 3"
                    />
                    <path d={eqCurve.areaPath} fill="url(#meloSettingsEqGrad)" />
                    <path
                      d={eqCurve.linePath}
                      fill="none"
                      stroke="var(--win-accent)"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {eqCurve.pts.map((p, idx) => (
                      <circle
                        key={idx}
                        cx={p.x}
                        cy={p.y}
                        r="3"
                        fill="var(--win-layer-bg)"
                        stroke="var(--win-accent)"
                        strokeWidth="1.6"
                      />
                    ))}
                  </svg>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {(Object.keys(EQ_PRESETS) as Array<Exclude<EqPresetId, 'custom'>>).map((pid) => (
                    <Button
                      key={pid}
                      size="small"
                      appearance={eqPreset === pid ? 'primary' : 'secondary'}
                      onClick={() => {
                        setEqPreset(pid, EQ_PRESETS[pid].gains);
                        audioEngine.syncDspSettings();
                      }}
                    >
                      {EQ_PRESETS[pid].label}
                    </Button>
                  ))}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 10 }}>
                  {EQ_FREQUENCIES.map((freq, idx) => (
                    <div
                      key={freq}
                      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, fontSize: 11.5 }}
                    >
                      <span style={{ color: 'var(--win-text-secondary)' }}>
                        {freq >= 1000 ? `${freq / 1000}k` : `${freq}`}Hz
                      </span>
                      <input
                        type="range"
                        className="win-range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={eqGains[idx] ?? 0}
                        style={{ width: '100%' }}
                        onChange={(e) => {
                          setEqBandGain(idx, Number(e.target.value));
                          audioEngine.syncDspSettings();
                        }}
                      />
                      <span style={{ color: 'var(--win-text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                        {(eqGains[idx] ?? 0) > 0 ? `+${eqGains[idx]}` : eqGains[idx] ?? 0} dB
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {(lanRemoteEnabled || listenBrainz.enabled) && (
        <section className="win-settings-section">
          <h2 className="win-settings-section-title">已启用联动组件</h2>
          <div className="win-settings-stack">
            {lanRemoteEnabled && (
              <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div className="win-settings-card-main">
                    <div className="win-settings-icon">
                      <Phone20Regular />
                    </div>
                    <div className="win-settings-text">
                      <div className="win-settings-title">手机扫码遥控</div>
                      <div className="win-settings-desc">同一 Wi-Fi 下手机扫码控制播放、歌词与队列</div>
                    </div>
                  </div>
                  <Switch
                    checked={lanRemoteEnabled}
                    onChange={async (_, d) => {
                      setLanRemoteEnabled(d.checked);
                      if (!d.checked) {
                        remoteApi.toggle(false).catch(() => {});
                      }
                    }}
                  />
                </div>

                {remoteUrl && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 16,
                      padding: '12px 14px',
                      borderRadius: 8,
                      background: 'var(--win-subtle-bg)',
                      border: '1px solid var(--win-stroke)',
                    }}
                  >
                    {qrDataUrl && (
                      <img
                        src={qrDataUrl}
                        alt="手机扫码遥控二维码"
                        style={{ width: 126, height: 126, borderRadius: 8, background: '#fff', padding: 4 }}
                      />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                        手机扫码直连遥控
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--win-text-secondary)',
                          wordBreak: 'break-all',
                          marginBottom: 6,
                        }}
                      >
                        {remoteUrl}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--win-text-tertiary)' }}>
                        配对码：<strong>{remotePin}</strong>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {listenBrainz.enabled && (
              <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div className="win-settings-card-main">
                    <div className="win-settings-icon">
                      <Pulse20Regular />
                    </div>
                    <div className="win-settings-text">
                      <div className="win-settings-title">听歌足迹同步（ListenBrainz）</div>
                    </div>
                  </div>
                  <Switch
                    checked={listenBrainz.enabled}
                    onChange={(_, d) => setListenBrainz({ enabled: d.checked })}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Input
                    type="password"
                    style={{ flex: 1 }}
                    placeholder="粘贴你的 User Token"
                    value={listenBrainz.token}
                    onChange={(_, d) => setListenBrainz({ token: d.value })}
                  />
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
};
