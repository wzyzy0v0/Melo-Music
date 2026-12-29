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
  const preservePitch = usePlayerStore((s) => s.preservePitch);
  const transitionMode = usePlayerStore((s) => s.transitionMode);
  const gaplessEnabled = usePlayerStore((s) => s.gaplessEnabled);
  const wasapiExclusiveEnabled = usePlayerStore((s) => s.wasapiExclusiveEnabled);
  const audioEngineStatus = usePlayerStore((s) => s.audioEngineStatus);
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

  nodes.push({
    title: '原生音频解码',
    detail: `${audioEngineStatus?.decoderLabel || 'Symphonia'} · 32-bit Float 内部管线`,
    quality: 'lossless',
  });

  if (
    audioEngineStatus &&
    audioEngineStatus.sourceSampleRateHz > 0 &&
    audioEngineStatus.sampleRateHz > 0 &&
    audioEngineStatus.sourceSampleRateHz !== audioEngineStatus.sampleRateHz
  ) {
    nodes.push({
      title: '高精度重采样',
      detail: `rubato FFT/Sinc 重采样 · ${(audioEngineStatus.sourceSampleRateHz / 1000).toFixed(1)} kHz → ${(audioEngineStatus.sampleRateHz / 1000).toFixed(1)} kHz`,
      quality: 'enhanced',
    });
  }

  if (audioEngineStatus?.bitPerfect) {
    nodes.push({
      title: 'Bit-Perfect 源码直通旁路',
      detail: '已跳过 EQ、响度与混音处理，按整数位宽直出 DAC',
      quality: 'lossless',
    });
  } else {
    if (loudnessNormalization) {
      nodes.push({
        title: '响度均衡 (RMS 软限幅)',
        detail: '原生 Rust 动态 RMS 目标增益平衡与防削波软限幅',
        quality: 'enhanced',
      });
    }

    if (eqEnabled) {
      nodes.push({
        title: '10 段参数均衡器 (Rust Biquad)',
        detail: `31Hz – 16kHz 实时二阶滤波 · 预设：${eqPreset}`,
        quality: 'enhanced',
      });
    }

    if (crossfeedMode !== 'off') {
      nodes.push({
        title: '耳机声场融合 (BS2B)',
        detail: `${
          crossfeedMode === 'spatial'
            ? '空间环绕增强'
            : crossfeedMode === 'standard'
              ? '标准 700Hz / 4.5dB'
              : '柔和 650Hz'
        } 缓解耳机头中效应`,
        quality: 'enhanced',
      });
    }

    if (Math.abs(playbackRate - 1) > 0.01) {
      nodes.push({
        title: preservePitch ? '倍速播放 (WSOLA 保调)' : '倍速播放 (变调)',
        detail: `${playbackRate.toFixed(2)}x 播放速度`,
        quality: 'enhanced',
      });
    }

    if (transitionMode !== 'off') {
      nodes.push({
        title: '过渡混音 (等功率双 Deck)',
        detail: '原生 Rust 等功率 Crossfade 混音引擎',
        quality: 'enhanced',
      });
    } else if (gaplessEnabled) {
      nodes.push({
        title: '无间隙衔接 (采样级 Gapless)',
        detail: '原生双缓冲预载 · 曲目衔接零停顿',
        quality: 'lossless',
      });
    }
  }

  nodes.push(
    audioEngineStatus?.outputMode === 'exclusive'
      ? {
          title: 'WASAPI 独占直通 DAC',
          detail: `${audioEngineStatus.deviceName} · ${audioEngineStatus.bitDepth}-bit / ${(audioEngineStatus.sampleRateHz / 1000).toFixed(1)} kHz · ${audioEngineStatus.formatLabel} · ${
            audioEngineStatus.bitPerfect ? 'Bit-Perfect 源码直出' : '直通 DAC（经原生 DSP）'
          }`,
          quality: 'lossless',
        }
      : {
          title: 'Windows WASAPI 共享输出',
          detail: audioEngineStatus
            ? `${audioEngineStatus.deviceName} · ${(audioEngineStatus.sampleRateHz / 1000).toFixed(1)} kHz · ${audioEngineStatus.formatLabel}${
                audioEngineStatus.fallbackReason ? `（已从独占回退：${audioEngineStatus.fallbackReason}）` : ''
              }`
            : wasapiExclusiveEnabled
              ? '独占直通待激活，播放时将尝试连接硬件 DAC'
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
