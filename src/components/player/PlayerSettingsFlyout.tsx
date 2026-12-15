import React from 'react';
import { Switch } from '@fluentui/react-components';
import { Dismiss16Regular } from '@fluentui/react-icons';
import { audioEngine } from '../../services/audioEngine';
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
    </div>
  );
};
