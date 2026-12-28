import React from 'react';
import { Button } from '@fluentui/react-components';
import {
  CheckmarkCircle20Regular,
  Dismiss16Regular,
  SoundWaveCircle20Regular,
  Sparkle20Regular,
} from '@fluentui/react-icons';
import { usePlayerStore } from '../store/playerStore';

interface SignalNode {
  title: string;
  detail: string;
  quality: 'lossless' | 'enhanced' | 'standard';
}

export const SignalPathModal: React.FC = () => {
  const open = usePlayerStore((s) => s.signalPathModalOpen);
  const setOpen = usePlayerStore((s) => s.setSignalPathModalOpen);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const meta = usePlayerStore((s) => s.activePlaybackMeta);
  const ramPreloadEnabled = usePlayerStore((s) => s.ramPreloadEnabled);
  const loudnessNormalization = usePlayerStore((s) => s.loudnessNormalization);
  const eqEnabled = usePlayerStore((s) => s.eqEnabled);
  const eqPreset = usePlayerStore((s) => s.eqPreset);
  const crossfeedMode = usePlayerStore((s) => s.crossfeedMode);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const transitionMode = usePlayerStore((s) => s.transitionMode);
  const flowMixProfile = usePlayerStore((s) => s.flowMixProfile);
  const gaplessEnabled = usePlayerStore((s) => s.gaplessEnabled);
  const wasapiExclusiveEnabled = usePlayerStore((s) => s.wasapiExclusiveEnabled);
  const wasapiExclusiveActive = usePlayerStore((s) => s.wasapiExclusiveActive);
  const wasapiExclusiveDetail = usePlayerStore((s) => s.wasapiExclusiveDetail);
  const audioOutputDeviceId = usePlayerStore((s) => s.audioOutputDeviceId);

  if (!open) return null;

  const nodes: SignalNode[] = [];
  if (currentTrack) {
    const srText = currentTrack.sampleRateHz
      ? `${Number((currentTrack.sampleRateHz / 1000).toFixed(1))} kHz`
      : '44.1 kHz';
    const bitText = currentTrack.bitDepth ? `${currentTrack.bitDepth}-bit` : '16-bit';
    const fmt = (currentTrack.format || meta?.badgeLabel || 'AUDIO').toUpperCase();
    nodes.push({
      title: '音源输入',
      detail: `${meta?.sourceName || currentTrack.source} · ${fmt} · ${bitText} / ${srText}${
        currentTrack.bitrateKbps ? ` · ${currentTrack.bitrateKbps} kbps` : ''
      }`,
      quality: currentTrack.lossless || meta?.badgeTier === 'hires' || meta?.badgeTier === 'sq' ? 'lossless' : 'standard',
    });
  } else {
    nodes.push({
      title: '音源输入',
      detail: '当前未播放曲目',
      quality: 'standard',
    });
  }

  if (currentTrack?.source === 'local' && ramPreloadEnabled) {
    nodes.push({
      title: '内存预载缓冲',
      detail: '整曲预读至内存 · 零磁盘寻道',
      quality: 'lossless',
    });
  }

  if (currentTrack?.cueSheetPath) {
    nodes.push({
      title: 'CUE 整轨虚拟分轨',
      detail: `精确起止区间切片播放（无损直读原整轨）`,
      quality: 'lossless',
    });
  }

  if (wasapiExclusiveActive && wasapiExclusiveDetail) {
    nodes.push({
      title: '独占直通旁路',
      detail: '已跳过前端混音、EQ 与重采样处理',
      quality: 'lossless',
    });
  } else {
    if (loudnessNormalization) {
      nodes.push({
        title: '响度均衡 (ReplayGain)',
        detail: '动态 RMS 目标增益平衡（Web Audio 32-bit Float）',
        quality: 'enhanced',
      });
    }

    if (eqEnabled) {
      nodes.push({
        title: '10 段参数均衡器 (EQ)',
        detail: `31Hz – 16kHz 实时二阶滤波 · 预设：${eqPreset}`,
        quality: 'enhanced',
      });
    }

    if (crossfeedMode !== 'off') {
      nodes.push({
        title: '耳机声场融合',
        detail: `${crossfeedMode === 'standard' ? '标准 700Hz / 4.5dB' : '柔和 650Hz'} 缓解耳机头中效应`,
        quality: 'enhanced',
      });
    }

    if (Math.abs(playbackRate - 1) > 0.01) {
      nodes.push({
        title: '倍速重采样',
        detail: `${playbackRate.toFixed(2)}x 播放速度`,
        quality: 'enhanced',
      });
    }

    if (transitionMode !== 'off') {
      nodes.push({
        title: transitionMode === 'smart' ? `FlowMix (${flowMixProfile.toUpperCase()})` : '平滑淡入淡出 (Crossfade)',
        detail: '等功率双 Deck 混音引擎',
        quality: 'enhanced',
      });
    } else if (gaplessEnabled) {
      nodes.push({
        title: '无间隙衔接',
        detail: '双缓冲预载 · 曲目衔接零停顿',
        quality: 'lossless',
      });
    }
  }

  nodes.push(
    wasapiExclusiveActive && wasapiExclusiveDetail
      ? {
          title: 'WASAPI 独占直通 DAC',
          detail: `${wasapiExclusiveDetail.deviceName} · ${wasapiExclusiveDetail.bitDepth}-bit / ${(wasapiExclusiveDetail.sampleRateHz / 1000).toFixed(1)} kHz · ${
            wasapiExclusiveDetail.bitPerfect ? 'Bit-Perfect 源码直出' : '硬件采样率适配'
          }`,
          quality: 'lossless',
        }
      : {
          title: 'Windows 音频输出（系统共享）',
          detail: wasapiExclusiveEnabled
            ? '独占直通未激活，当前经系统共享输出'
            : `设备：${audioOutputDeviceId === 'default' ? '系统默认输出设备' : '已选定物理输出设备'}`,
          quality: 'standard',
        }
  );

  const dotColor = (q: SignalNode['quality']) =>
    q === 'lossless' ? '#10b981' : q === 'enhanced' ? '#3b82f6' : '#f59e0b';

  return (
    <div className="win-modal-backdrop" onClick={() => setOpen(false)}>
      <div
        className="win-modal-card"
        style={{ width: 'min(480px, calc(100vw - 32px))' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
            <SoundWaveCircle20Regular style={{ color: 'var(--win-accent)' }} />
            <span>音频链路详情</span>
          </div>
          <Button
            appearance="subtle"
            size="small"
            icon={<Dismiss16Regular />}
            onClick={() => setOpen(false)}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          {nodes.map((node, idx) => (
            <div key={idx} style={{ display: 'flex', gap: 12, alignItems: 'stretch' }}>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  width: 20,
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    width: 11,
                    height: 11,
                    borderRadius: '50%',
                    background: dotColor(node.quality),
                    boxShadow: `0 0 8px ${dotColor(node.quality)}88`,
                    marginTop: 5,
                  }}
                />
                {idx < nodes.length - 1 && (
                  <div
                    style={{
                      width: 2,
                      flex: 1,
                      minHeight: 24,
                      background: 'var(--win-stroke-strong)',
                      margin: '4px 0',
                    }}
                  />
                )}
              </div>
              <div style={{ paddingBottom: idx < nodes.length - 1 ? 14 : 4, minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  {node.title}
                  {node.quality === 'lossless' ? (
                    <CheckmarkCircle20Regular style={{ color: '#10b981', width: 15, height: 15 }} />
                  ) : node.quality === 'enhanced' ? (
                    <Sparkle20Regular style={{ color: '#3b82f6', width: 15, height: 15 }} />
                  ) : null}
                </div>
                <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 2 }}>
                  {node.detail}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: '1px solid var(--win-stroke)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 11.5,
            color: 'var(--win-text-tertiary)',
          }}
        >
          <span>绿点：无损直通 · 蓝点：声学处理 · 橙点：标准输出</span>
          <Button appearance="primary" size="small" onClick={() => setOpen(false)}>
            完成
          </Button>
        </div>
      </div>
    </div>
  );
};
