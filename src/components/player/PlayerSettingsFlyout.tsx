import React from 'react';
import { Switch } from '@fluentui/react-components';
import { Dismiss16Regular } from '@fluentui/react-icons';
import { audioEngine } from '../../services/audioEngine';
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  type AmbientSoundId,
  type EqPresetId,
} from '../../services/audio/dspChain';
import type { BgEffectStyle } from '../../services/fluidShader';
import { usePlayerStore } from '../../store/playerStore';
import type { CoverStyle, LyricAnimStyle } from './playerConstants';

export interface PlayerSettingsFlyoutProps {
  onClose: () => void;
  outputDevices: Array<{ deviceId: string; label: string; isDefault?: boolean }>;
  sleepTick: number;
  currentLyricOffsetMs: number;
  coverStyle: CoverStyle;
  setCoverStyle: (style: CoverStyle) => void;
  bgEffectStyle: BgEffectStyle;
  setBgEffectStyle: (style: BgEffectStyle) => void;
  lyricAnimStyle: LyricAnimStyle;
  setLyricAnimStyle: (style: LyricAnimStyle) => void;
  pinControls: boolean;
  setPinControls: (pin: boolean) => void;
}

export const PlayerSettingsFlyout: React.FC<PlayerSettingsFlyoutProps> = ({
  onClose,
  outputDevices,
  sleepTick,
  currentLyricOffsetMs,
  coverStyle,
  setCoverStyle,
  bgEffectStyle,
  setBgEffectStyle,
  lyricAnimStyle,
  setLyricAnimStyle,
  pinControls,
  setPinControls,
}) => {
  const {
    transitionMode,
    setTransitionMode,
    flowMixProfile,
    setFlowMixProfile,
    loudnessNormalization,
    setLoudnessNormalization,
    audioOutputDeviceId,
    sleepTimerEndAt,
    sleepTimerAfterTrack,
    setSleepTimer,
    clearSleepTimer,
    playerLayout,
    setPlayerLayout,
    lyricFontSize,
    setLyricFontSize,
    bgFlowSpeed,
    setBgFlowSpeed,
    lyricEnableBlur,
    setLyricEnableBlur,
    showRoman,
    setShowRoman,
    bgStaticMode,
    setBgStaticMode,
    playerSpectrumEnabled,
    setPlayerSpectrumEnabled,
    playerSpectrumStyle,
    setPlayerSpectrumStyle,
    waveformSeekbarEnabled,
    setWaveformSeekbarEnabled,
    waveformStyle,
    setWaveformStyle,
    eqEnabled,
    setEqEnabled,
    eqPreset,
    setEqPreset,
    eqGains,
    setEqBandGain,
    crossfeedMode,
    setCrossfeedMode,
    playbackRate,
    setPlaybackRate,
    preservePitch,
    setPreservePitch,
    abLoopStartMs,
    abLoopEndMs,
    setAbLoop,
    clearAbLoop,
    currentTimeMs,
    ambientVolumes,
    guestDjMode,
    setGuestDjMode,
    setSignalPathModalOpen,
    showToast,
  } = usePlayerStore();

  return (
    <div
      className="melo-player-winui-flyout"
      style={{ top: 52, right: 18, width: 396, maxHeight: 'calc(100vh - 80px)', overflowY: 'auto' }}
    >
      <div className="melo-player-flyout-header">
        <span>播放设置</span>
        <button
          className="melo-player-ctrl-btn"
          style={{ width: 26, height: 26 }}
          onClick={onClose}
        >
          <Dismiss16Regular />
        </button>
      </div>

      {/* Playback & Audio Controls */}
      <div className="melo-player-setting-row">
        <span>智能过渡</span>
        <div className="melo-player-winui-seg">
          {(
            [
              ['off', '关闭'],
              ['crossfade', '淡化'],
              ['lite', 'Lite'],
              ['pro', 'Pro'],
              ['ultra', 'Ultra'],
            ] as const
          ).map(([id, label]) => {
            const active =
              id === 'off'
                ? transitionMode === 'off'
                : id === 'crossfade'
                ? transitionMode === 'crossfade'
                : transitionMode === 'smart' && flowMixProfile === id;
            return (
              <button
                key={id}
                className={active ? 'active' : ''}
                onClick={() => {
                  if (id === 'off' || id === 'crossfade') {
                    setTransitionMode(id);
                  } else {
                    setTransitionMode('smart');
                    setFlowMixProfile(id);
                    audioEngine.reanalyzeCurrentTrackForFlowMix();
                  }
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>响度均衡</span>
        <Switch
          checked={loudnessNormalization}
          onChange={(_, d) => setLoudnessNormalization(d.checked)}
        />
      </div>

      {outputDevices.length > 0 && (
        <div className="melo-player-setting-row">
          <span>输出设备</span>
          <select
            className="melo-player-select"
            value={
              outputDevices.some((d) => d.deviceId === audioOutputDeviceId)
                ? audioOutputDeviceId
                : outputDevices.find((d) => d.isDefault)?.deviceId ||
                  outputDevices[0]?.deviceId ||
                  'default'
            }
            onChange={(e) => {
              audioEngine.setOutputDevice(e.target.value);
              showToast('已切换音频输出设备');
            }}
          >
            {outputDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="melo-player-setting-row">
        <span>
          睡眠定时
          {sleepTimerAfterTrack
            ? ' (播完本首)'
            : sleepTimerEndAt && sleepTick >= 0
            ? ` (${Math.max(1, Math.ceil((sleepTimerEndAt - Date.now()) / 60000))}分)`
            : ''}
        </span>
        <div className="melo-player-winui-seg">
          <button
            className={!sleepTimerEndAt && !sleepTimerAfterTrack ? 'active' : ''}
            onClick={() => {
              clearSleepTimer();
              showToast('已关闭睡眠定时');
            }}
          >
            关
          </button>
          <button
            className={sleepTimerAfterTrack ? 'active' : ''}
            onClick={() => {
              setSleepTimer(null, true);
              showToast('将在播完当前歌曲后暂停');
            }}
          >
            本首
          </button>
          {[15, 30, 60].map((min) => (
            <button
              key={min}
              onClick={() => {
                setSleepTimer(min, false);
                showToast(`睡眠定时：${min} 分钟后淡出暂停`);
              }}
            >
              {min}分
            </button>
          ))}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>
          歌词时间微调 ({currentLyricOffsetMs >= 0 ? '+' : ''}
          {(currentLyricOffsetMs / 1000).toFixed(1)}s)
        </span>
        <div className="melo-player-winui-seg">
          <button onClick={() => audioEngine.adjustCurrentLyricOffset(-500)}>-0.5</button>
          <button onClick={() => audioEngine.adjustCurrentLyricOffset(-100)}>-0.1</button>
          <button onClick={() => audioEngine.resetCurrentLyricOffset()}>重置</button>
          <button onClick={() => audioEngine.adjustCurrentLyricOffset(100)}>+0.1</button>
          <button onClick={() => audioEngine.adjustCurrentLyricOffset(500)}>+0.5</button>
        </div>
      </div>

      <div className="melo-player-section-label">外观与歌词</div>

      <div className="melo-player-setting-row">
        <span>封面样式</span>
        <div className="melo-player-winui-seg">
          <button
            className={coverStyle === 'card' ? 'active' : ''}
            onClick={() => {
              setCoverStyle('card');
              localStorage.setItem('melo_player_cover_style', 'card');
            }}
          >
            圆角封面
          </button>
          <button
            className={coverStyle === 'vinyl' ? 'active' : ''}
            onClick={() => {
              setCoverStyle('vinyl');
              localStorage.setItem('melo_player_cover_style', 'vinyl');
            }}
          >
            黑胶旋转
          </button>
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>页面布局</span>
        <div className="melo-player-winui-seg">
          <button
            className={playerLayout === 'split' ? 'active' : ''}
            onClick={() => setPlayerLayout('split')}
          >
            双栏
          </button>
          <button
            className={playerLayout === 'lyrics' ? 'active' : ''}
            onClick={() => setPlayerLayout('lyrics')}
          >
            居中
          </button>
          <button
            className={playerLayout === 'cover' ? 'active' : ''}
            onClick={() => setPlayerLayout('cover')}
          >
            仅封面
          </button>
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>背景动效</span>
        <div className="melo-player-winui-seg">
          {(
            [
              ['soft', '流光'],
              ['fluid', '液态'],
              ['aurora', '极光'],
              ['cover', '漫射'],
              ['particles', '星尘'],
              ['gradient', '渐变'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={bgEffectStyle === id ? 'active' : ''}
              onClick={() => {
                setBgEffectStyle(id);
                localStorage.setItem('melo_bg_effect_style', id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>歌词动效</span>
        <div className="melo-player-winui-seg">
          {(
            [
              ['smooth', '柔光'],
              ['bounce', '跃动'],
              ['glow', '辉光'],
              ['minimal', '极简'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={lyricAnimStyle === id ? 'active' : ''}
              onClick={() => {
                setLyricAnimStyle(id);
                localStorage.setItem('melo_lyric_anim_style', id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>歌词字号 ({lyricFontSize}px)</span>
        <input
          type="range"
          className="melo-player-slider"
          min={20}
          max={42}
          value={lyricFontSize}
          style={{
            maxWidth: 126,
            background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${
              ((lyricFontSize - 20) / 22) * 100
            }%, rgba(255,255,255,0.22) ${((lyricFontSize - 20) / 22) * 100}%, rgba(255,255,255,0.22) 100%)`,
          }}
          onChange={(e) => setLyricFontSize(Number(e.target.value))}
        />
      </div>

      <div className="melo-player-setting-row">
        <span>流光速度 ({bgFlowSpeed.toFixed(1)}x)</span>
        <input
          type="range"
          className="melo-player-slider"
          min={0.4}
          max={3}
          step={0.2}
          value={bgFlowSpeed}
          style={{
            maxWidth: 126,
            background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${
              ((bgFlowSpeed - 0.4) / 2.6) * 100
            }%, rgba(255,255,255,0.22) ${((bgFlowSpeed - 0.4) / 2.6) * 100}%, rgba(255,255,255,0.22) 100%)`,
          }}
          onChange={(e) => setBgFlowSpeed(Number(e.target.value))}
        />
      </div>

      <div className="melo-player-setting-row">
        <span>底栏自动隐藏</span>
        <Switch
          checked={!pinControls}
          onChange={(_, d) => {
            const nextPin = !d.checked;
            setPinControls(nextPin);
            localStorage.setItem('melo_player_pin_controls', nextPin ? '1' : '0');
          }}
        />
      </div>

      <div className="melo-player-setting-row">
        <span>歌词景深模糊</span>
        <Switch checked={lyricEnableBlur} onChange={(_, d) => setLyricEnableBlur(d.checked)} />
      </div>

      <div className="melo-player-setting-row">
        <span>显示罗马音</span>
        <Switch checked={showRoman} onChange={(_, d) => setShowRoman(d.checked)} />
      </div>

      <div className="melo-player-setting-row">
        <span>动态流光</span>
        <Switch checked={!bgStaticMode} onChange={(_, d) => setBgStaticMode(!d.checked)} />
      </div>

      <div className="melo-player-setting-row">
        <span>底部音频频谱</span>
        <Switch
          checked={playerSpectrumEnabled}
          onChange={(_, d) => setPlayerSpectrumEnabled(d.checked)}
        />
      </div>

      {playerSpectrumEnabled && (
        <div className="melo-player-setting-row">
          <span>频谱样式</span>
          <div className="melo-player-winui-seg">
            {(
              [
                ['bars', '柱状'],
                ['wave', '山脉'],
                ['dots', '粒子'],
                ['mirror', '光带'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                className={playerSpectrumStyle === id ? 'active' : ''}
                onClick={() => setPlayerSpectrumStyle(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="melo-player-setting-row">
        <span>全景波形进度条</span>
        <Switch
          checked={waveformSeekbarEnabled}
          onChange={(_, d) => setWaveformSeekbarEnabled(d.checked)}
        />
      </div>

      {waveformSeekbarEnabled && (
        <div className="melo-player-setting-row">
          <span>波形样式</span>
          <div className="melo-player-winui-seg">
            {(
              [
                ['bars', '条形'],
                ['mirror', '镜像'],
                ['line', '折线'],
                ['dots', '点阵'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                className={waveformStyle === id ? 'active' : ''}
                onClick={() => setWaveformStyle(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="melo-player-section-label">声学与听感</div>

      <div className="melo-player-setting-row">
        <span>音频链路详情</span>
        <button
          className="melo-player-select"
          style={{ cursor: 'pointer' }}
          onClick={() => {
            onClose();
            setSignalPathModalOpen(true);
          }}
        >
          查看完整链路
        </button>
      </div>

      <div className="melo-player-setting-row">
        <span>耳机声场融合</span>
        <div className="melo-player-winui-seg">
          {(
            [
              ['off', '关'],
              ['gentle', '柔和'],
              ['standard', '标准'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={crossfeedMode === id ? 'active' : ''}
              onClick={() => {
                setCrossfeedMode(id);
                audioEngine.syncDspSettings();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>倍速 ({playbackRate.toFixed(2)}x)</span>
        <div className="melo-player-winui-seg">
          {[0.75, 1, 1.25, 1.5, 2].map((r) => (
            <button
              key={r}
              className={Math.abs(playbackRate - r) < 0.02 ? 'active' : ''}
              onClick={() => {
                setPlaybackRate(r);
                audioEngine.applyPlaybackRate();
              }}
            >
              {r}x
            </button>
          ))}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>变速不变调</span>
        <Switch
          checked={preservePitch}
          onChange={(_, d) => {
            setPreservePitch(d.checked);
            audioEngine.applyPlaybackRate();
          }}
        />
      </div>

      <div className="melo-player-setting-row">
        <span>
          区间复读
          {abLoopStartMs !== null
            ? ` (${Math.floor(abLoopStartMs / 1000)}s${abLoopEndMs !== null ? `–${Math.floor(abLoopEndMs / 1000)}s` : '…'})`
            : ''}
        </span>
        <div className="melo-player-winui-seg">
          <button
            className={abLoopStartMs !== null && abLoopEndMs === null ? 'active' : ''}
            onClick={() => {
              setAbLoop(currentTimeMs, null);
              showToast('已标记复读起点 A');
            }}
          >
            设 A
          </button>
          <button
            className={abLoopStartMs !== null && abLoopEndMs !== null ? 'active' : ''}
            onClick={() => {
              if (abLoopStartMs === null) {
                showToast('请先设置起点 A');
                return;
              }
              if (currentTimeMs <= abLoopStartMs + 500) {
                showToast('终点 B 需大于起点 A');
                return;
              }
              setAbLoop(abLoopStartMs, currentTimeMs);
              showToast('已开启 A-B 区间循环复读');
            }}
          >
            设 B
          </button>
          <button
            onClick={() => {
              clearAbLoop();
              showToast('已清除 A-B 复读');
            }}
          >
            清除
          </button>
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>智能续播</span>
        <div className="melo-player-winui-seg">
          {(
            [
              ['off', '关'],
              ['similar-artist', '同艺人'],
              ['forgotten', '遗珠'],
              ['shuffle-library', '随心'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={guestDjMode === id ? 'active' : ''}
              onClick={() => setGuestDjMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="melo-player-setting-row">
        <span>10 段均衡器</span>
        <Switch
          checked={eqEnabled}
          onChange={(_, d) => {
            setEqEnabled(d.checked);
            audioEngine.syncDspSettings();
          }}
        />
      </div>

      {eqEnabled && (
        <div style={{ padding: '4px 0 8px' }}>
          <div className="melo-player-winui-seg" style={{ width: '100%', flexWrap: 'wrap', marginBottom: 8 }}>
            {(Object.keys(EQ_PRESETS) as Array<Exclude<EqPresetId, 'custom'>>).map((pid) => (
              <button
                key={pid}
                style={{ flex: '1 1 auto' }}
                className={eqPreset === pid ? 'active' : ''}
                onClick={() => {
                  setEqPreset(pid, EQ_PRESETS[pid].gains);
                  audioEngine.syncDspSettings();
                }}
              >
                {EQ_PRESETS[pid].label}
              </button>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
            {EQ_FREQUENCIES.map((freq, idx) => (
              <div key={freq} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', fontSize: 10.5 }}>
                <span style={{ opacity: 0.72 }}>{freq >= 1000 ? `${freq / 1000}k` : freq}</span>
                <input
                  type="range"
                  className="melo-player-slider"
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
                <span style={{ opacity: 0.6 }}>{(eqGains[idx] ?? 0) > 0 ? `+${eqGains[idx]}` : eqGains[idx]}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="melo-player-section-label">环境音叠听</div>
      {(
        [
          ['rain', '细雨'],
          ['vinyl', '黑胶'],
          ['fireplace', '壁炉'],
          ['cafe', '咖啡馆'],
        ] as Array<[AmbientSoundId, string]>
      ).map(([id, label]) => {
        const val = Math.round((ambientVolumes[id] || 0) * 100);
        return (
          <div key={id} className="melo-player-setting-row">
            <span>
              {label} ({val}%)
            </span>
            <input
              type="range"
              className="melo-player-slider"
              min={0}
              max={100}
              value={val}
              style={{ maxWidth: 136 }}
              onChange={(e) => audioEngine.setAmbientSoundVolume(id, Number(e.target.value) / 100)}
            />
          </div>
        );
      })}
    </div>
  );
};
