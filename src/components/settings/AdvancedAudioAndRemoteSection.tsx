import React, { useEffect, useState } from 'react';
import { Button, Input, Switch } from '@fluentui/react-components';
import {
  Phone20Regular,
  Pulse20Regular,
} from '@fluentui/react-icons';
import QRCode from 'qrcode';
import { openWindowsSoundSettings, probeWasapiExclusive, remoteApi } from '../../services/api';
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
    setWasapiExclusiveEnabled,
    setWasapiExclusiveActive,
    gaplessEnabled,
    setGaplessEnabled,
    ramPreloadEnabled,
    setRamPreloadEnabled,
    crossfeedMode,
    setCrossfeedMode,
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
                <div className="win-settings-title">硬件直通输出</div>
                <div className="win-settings-desc">
                  {wasapiHint || '开启后协商音频设备独占直通（若提示未允许，点右侧「打开声音设置」→ 双击当前设备 → 高级 → 勾选独占控制）'}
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
                    setWasapiExclusiveActive(res.supported);
                  } else {
                    setWasapiExclusiveActive(false);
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
        </div>
      </section>

      <section className="win-settings-section">
        <h2 className="win-settings-section-title">手机扫码遥控与听歌足迹</h2>
        <div className="win-settings-stack">
          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div className="win-settings-card-main">
                <div className="win-settings-icon">
                  <Phone20Regular />
                </div>
                <div className="win-settings-text">
                  <div className="win-settings-title">手机扫码遥控</div>
                  <div className="win-settings-desc">
                    同一 Wi-Fi 下手机扫码即可切歌、调音量和查看实时歌词，免装手机 App（关闭即停止端口）
                  </div>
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

            {lanRemoteEnabled && remoteUrl && (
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
                    请用手机相机或浏览器扫描二维码
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: 'var(--win-text-secondary)',
                      wordBreak: 'break-all',
                      marginBottom: 6,
                    }}
                  >
                    访问地址：{remoteUrl}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--win-text-tertiary)' }}>
                    本次随机配对码：<strong>{remotePin}</strong>（重启后自动重置）
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="win-settings-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div className="win-settings-card-main">
                <div className="win-settings-icon">
                  <Pulse20Regular />
                </div>
                <div className="win-settings-text">
                  <div className="win-settings-title">听歌足迹同步（开源开放协议）</div>
                  <div className="win-settings-desc">
                    填入你的开源听歌记录服务 User Token，切歌与播放满 30 秒自动记录历史
                  </div>
                </div>
              </div>
              <Switch
                checked={listenBrainz.enabled}
                onChange={(_, d) => setListenBrainz({ enabled: d.checked })}
              />
            </div>
            {listenBrainz.enabled && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <Input
                  type="password"
                  style={{ flex: 1 }}
                  placeholder="粘贴你的 User Token"
                  value={listenBrainz.token}
                  onChange={(_, d) => setListenBrainz({ token: d.value })}
                />
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
};
