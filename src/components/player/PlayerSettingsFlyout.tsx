import React, { useEffect, useMemo, useState } from 'react';
import { Switch } from '@fluentui/react-components';
import { Checkmark16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { audioEngine } from '../../services/audioEngine';
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  type AmbientSoundId,
  type EqPresetId,
} from '../../services/audio/dspChain';
import type { BgEffectStyle } from '../../services/fluidShader';
import { usePlayerStore } from '../../store/playerStore';
import { formatMs } from '../PlayerBar';
import type { CoverStyle, LyricAnimStyle, QualityOption } from './playerConstants';

export type FlyoutTab = 'source' | 'visual' | 'lyrics' | 'audio' | 'playback';
export type SourceSubTab = 'quality' | 'source' | 'lyrics' | 'info';

export interface PlayerSettingsFlyoutProps {
  onClose: () => void;
  initialTab?: FlyoutTab;
  initialSourceSubTab?: SourceSubTab;
  loadingQualities: boolean;
  availableQualities: QualityOption[];
  loadingLyricsList: boolean;
  onRefreshLyricsList: () => void;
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

const BG_PREVIEW_STYLES: Record<BgEffectStyle, { label: string; background: string }> = {
  soft: {
    label: '流光',
    background:
      'radial-gradient(circle at 25% 30%, #3b82f6 0%, transparent 62%), radial-gradient(circle at 80% 75%, #ec4899 0%, transparent 60%), #111827',
  },
  fluid: {
    label: '液态',
    background:
      'radial-gradient(ellipse at 30% 65%, #06b6d4 0%, transparent 58%), radial-gradient(ellipse at 72% 25%, #8b5cf6 0%, transparent 60%), #0f172a',
  },
  aurora: {
    label: '极光',
    background:
      'linear-gradient(125deg, #064e3b 0%, #10b981 36%, #38bdf8 68%, #1e1b4b 100%)',
  },
  cover: {
    label: '漫射',
    background:
      'radial-gradient(circle at 50% 45%, rgba(251,146,60,0.85) 0%, rgba(124,45,18,0.65) 55%, #1c1917 100%)',
  },
  particles: {
    label: '星尘',
    background:
      'radial-gradient(1.5px 1.5px at 22% 30%, #fff 90%, transparent 100%), radial-gradient(1.5px 1.5px at 70% 25%, #93c5fd 90%, transparent 100%), radial-gradient(2px 2px at 52% 68%, #f9a8d4 90%, transparent 100%), radial-gradient(1.5px 1.5px at 82% 72%, #fff 90%, transparent 100%), linear-gradient(160deg, #0f172a, #1e1b4b)',
  },
  gradient: {
    label: '渐变',
    background: 'linear-gradient(135deg, #1d4ed8 0%, #4338ca 52%, #0f172a 100%)',
  },
};

const SOURCE_LABELS: Record<string, string> = {
  local: '本地曲库',
  netease: '网易云音乐',
  qq: 'QQ 音乐',
  apple: 'Apple Music',
  lx: 'LX 自定义音源',
  cloud: '私有云 / NAS',
};

const cardStyle = (active: boolean): React.CSSProperties => ({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  padding: '8px 6px',
  borderRadius: 10,
  cursor: 'pointer',
  border: active ? '1.5px solid rgba(96, 205, 255, 0.92)' : '1px solid rgba(255, 255, 255, 0.1)',
  background: active ? 'rgba(96, 205, 255, 0.16)' : 'rgba(255, 255, 255, 0.045)',
  color: '#fff',
  fontSize: 12,
  fontWeight: active ? 600 : 400,
  transition: 'all 140ms ease',
});

const sectionBoxStyle: React.CSSProperties = {
  background: 'rgba(255, 255, 255, 0.045)',
  border: '1px solid rgba(255, 255, 255, 0.08)',
  borderRadius: 12,
  padding: '10px 12px',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
};

const subLabelStyle: React.CSSProperties = {
  fontSize: 11.5,
  fontWeight: 600,
  color: 'rgba(255, 255, 255, 0.62)',
  letterSpacing: 0.3,
};

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  minHeight: 30,
  fontSize: 13,
};

export const PlayerSettingsFlyout: React.FC<PlayerSettingsFlyoutProps> = ({
  onClose,
  initialTab = 'visual',
  initialSourceSubTab = 'quality',
  loadingQualities,
  availableQualities,
  loadingLyricsList,
  onRefreshLyricsList,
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
  const [activeTab, setActiveTab] = useState<FlyoutTab>(initialTab);
  const [sourceSubTab, setSourceSubTab] = useState<SourceSubTab>(initialSourceSubTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setSourceSubTab(initialSourceSubTab);
  }, [initialSourceSubTab]);

  const {
    currentTrack,
    activePlaybackMeta,
    neteaseQuality,
    lxQuality,
    lxSources,
    lyricCandidates,
    activeLyricLabel,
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
    durationMs,
    ambientVolumes,
    guestDjMode,
    setGuestDjMode,
    setSignalPathModalOpen,
    showToast,
  } = usePlayerStore();

  const eqCurve = useMemo(() => {
    const w = 356;
    const h = 76;
    const padX = 12;
    const padY = 10;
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

  return (
    <div
      className="melo-player-winui-flyout"
      style={{
        top: 52,
        right: 18,
        width: 432,
        maxHeight: 'calc(100vh - 82px)',
        display: 'flex',
        flexDirection: 'column',
        padding: 0,
        overflow: 'hidden',
        background: 'rgba(15, 19, 29, 0.93)',
        backdropFilter: 'blur(32px) saturate(165%)',
        WebkitBackdropFilter: 'blur(32px) saturate(165%)',
        border: '1px solid rgba(255, 255, 255, 0.13)',
        boxShadow: '0 22px 54px rgba(0, 0, 0, 0.56)',
        borderRadius: 14,
      }}
    >
      {/* Fixed Header */}
      <div
        style={{
          padding: '12px 14px 10px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.09)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 14.5, fontWeight: 600, color: '#fff' }}>播放设置</span>
          <button
            className="melo-player-ctrl-btn"
            style={{ width: 26, height: 26 }}
            onClick={onClose}
            aria-label="关闭播放设置"
          >
            <Dismiss16Regular />
          </button>
        </div>

        {/* 5-Tab Bar */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, 1fr)',
            gap: 4,
            padding: 3,
            borderRadius: 10,
            background: 'rgba(255, 255, 255, 0.06)',
          }}
        >
          {(
            [
              ['source', '音源'],
              ['visual', '外观'],
              ['lyrics', '歌词'],
              ['audio', '音效'],
              ['playback', '播放'],
            ] as Array<[FlyoutTab, string]>
          ).map(([id, label]) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                style={{
                  border: 'none',
                  borderRadius: 7,
                  padding: '6px 0',
                  fontSize: 12.5,
                  fontWeight: active ? 600 : 500,
                  cursor: 'pointer',
                  color: active ? '#fff' : 'rgba(255, 255, 255, 0.68)',
                  background: active ? 'rgba(96, 205, 255, 0.24)' : 'transparent',
                  boxShadow: active ? 'inset 0 0 0 1px rgba(96, 205, 255, 0.45)' : 'none',
                  transition: 'all 140ms ease',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Body */}
      <div
        style={{
          padding: 12,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          flex: 1,
        }}
      >
        {/* TAB 0: SOURCE / QUALITY / LYRICS CANDIDATES / TRACK DETAILS */}
        {activeTab === 'source' && (
          <>
            <div
              className="melo-player-winui-seg"
              style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}
            >
              {(
                [
                  ['quality', '音质'],
                  ['source', '换源'],
                  ['lyrics', '歌词源'],
                  ['info', '歌曲详情'],
                ] as Array<[SourceSubTab, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={sourceSubTab === id ? 'active' : ''}
                  onClick={() => {
                    setSourceSubTab(id);
                    if (id === 'lyrics' && lyricCandidates.length === 0) {
                      onRefreshLyricsList();
                    }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {sourceSubTab === 'quality' && (
              <div style={sectionBoxStyle}>
                <div style={subLabelStyle}>切换当前歌曲音质</div>
                {loadingQualities ? (
                  <div style={{ padding: 10, opacity: 0.7, fontSize: 12.5 }}>
                    正在检测该歌曲可用音质…
                  </div>
                ) : availableQualities.length === 0 ? (
                  <div style={{ padding: 10, opacity: 0.7, fontSize: 12.5 }}>
                    当前音源暂不支持手动切换音质
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {availableQualities.map((q) => {
                      const active =
                        activePlaybackMeta?.activeEngine === 'netease'
                          ? neteaseQuality === q.id
                          : lxQuality === q.id;
                      return (
                        <button
                          key={q.id}
                          className={`melo-player-list-item ${active ? 'active' : ''}`}
                          onClick={() => {
                            audioEngine.switchCurrentQuality(q.id);
                          }}
                        >
                          <span>
                            {q.label}{' '}
                            {q.desc && <span style={{ opacity: 0.6, fontSize: 11.5 }}>{q.desc}</span>}
                          </span>
                          {active && <Checkmark16Regular />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {sourceSubTab === 'source' && (
              <div style={sectionBoxStyle}>
                <div style={subLabelStyle}>切换当前歌曲播放源</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button
                    className={`melo-player-list-item ${
                      activePlaybackMeta?.activeEngine === 'netease' ? 'active' : ''
                    }`}
                    onClick={() => audioEngine.switchCurrentSource({ engine: 'netease' })}
                  >
                    <span>网易云音乐</span>
                    {activePlaybackMeta?.activeEngine === 'netease' && <Checkmark16Regular />}
                  </button>
                  {lxSources
                    .filter((s) => s.status === 'ready')
                    .map((src) => {
                      const active =
                        activePlaybackMeta?.activeEngine === 'lx' &&
                        activePlaybackMeta.lxSourceId === src.id;
                      return (
                        <button
                          key={src.id}
                          className={`melo-player-list-item ${active ? 'active' : ''}`}
                          onClick={() =>
                            audioEngine.switchCurrentSource({ engine: 'lx', lxSourceId: src.id })
                          }
                        >
                          <span>LX · {src.name}</span>
                          {active && <Checkmark16Regular />}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

            {sourceSubTab === 'lyrics' && (
              <div style={sectionBoxStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={subLabelStyle}>
                    切换歌词来源{activeLyricLabel ? ` · 当前：${activeLyricLabel}` : ''}
                  </span>
                  <button
                    className="melo-player-select"
                    style={{ cursor: 'pointer', padding: '2px 8px', fontSize: 11.5 }}
                    onClick={onRefreshLyricsList}
                  >
                    重新搜索
                  </button>
                </div>
                {loadingLyricsList ? (
                  <div style={{ padding: 10, opacity: 0.7, fontSize: 12.5 }}>正在匹配歌词源…</div>
                ) : lyricCandidates.length === 0 ? (
                  <div style={{ padding: 10, opacity: 0.7, fontSize: 12.5 }}>未找到其他歌词</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {lyricCandidates.map((cand) => (
                      <button
                        key={cand.id}
                        className="melo-player-list-item"
                        onClick={() => audioEngine.applyLyricCandidate(cand)}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>{cand.title}</div>
                          <div style={{ fontSize: 11.5, opacity: 0.68 }}>
                            {cand.artist} · {cand.sourceLabel}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {sourceSubTab === 'info' && (
              <div style={sectionBoxStyle}>
                <div style={subLabelStyle}>歌曲详细信息</div>
                {!currentTrack ? (
                  <div style={{ padding: 8, opacity: 0.68, fontSize: 12.5 }}>当前未在播放歌曲</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
                    {[
                      ['歌名', currentTrack.title],
                      ['歌手', currentTrack.artist || '未知艺术家'],
                      ['专辑', currentTrack.album || '未知专辑'],
                      ['曲库来源', SOURCE_LABELS[currentTrack.source] || currentTrack.source],
                      [
                        '当前播放源',
                        activePlaybackMeta?.sourceName ||
                          SOURCE_LABELS[currentTrack.source] ||
                          currentTrack.source,
                      ],
                      [
                        '音质等级',
                        activePlaybackMeta
                          ? `${activePlaybackMeta.badgeLabel}${
                              activePlaybackMeta.detailText ? ` (${activePlaybackMeta.detailText})` : ''
                            }`
                          : currentTrack.lossless
                          ? '无损'
                          : '标准',
                      ],
                      ['音频格式', currentTrack.format || (currentTrack.lossless ? 'FLAC' : 'MP3 / AAC')],
                      [
                        '码率',
                        currentTrack.bitrateKbps ? `${currentTrack.bitrateKbps} kbps` : '自动协商',
                      ],
                      [
                        '采样率 / 位深',
                        `${
                          currentTrack.sampleRateHz
                            ? `${(currentTrack.sampleRateHz / 1000).toFixed(1)} kHz`
                            : '44.1 kHz'
                        }${currentTrack.bitDepth ? ` / ${currentTrack.bitDepth}-bit` : ''}`,
                      ],
                      ['时长', formatMs(durationMs || currentTrack.durationMs)],
                      ['当前歌词源', activeLyricLabel || '未匹配'],
                      [
                        currentTrack.localPath ? '本地路径' : '曲目 ID',
                        currentTrack.localPath || currentTrack.rawId || currentTrack.id,
                      ],
                    ].map(([k, v]) => (
                      <div
                        key={k}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          gap: 12,
                          borderBottom: '1px solid rgba(255,255,255,0.06)',
                          paddingBottom: 6,
                        }}
                      >
                        <span style={{ color: 'rgba(255,255,255,0.56)', flexShrink: 0 }}>{k}</span>
                        <span
                          style={{
                            color: '#fff',
                            textAlign: 'right',
                            wordBreak: 'break-all',
                            fontFamily: k === '本地路径' || k === '曲目 ID' ? 'monospace' : 'inherit',
                            fontSize: k === '本地路径' ? 11.5 : 12.5,
                          }}
                        >
                          {v}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* TAB 1: VISUAL & LAYOUT */}
        {activeTab === 'visual' && (
          <>
            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>页面布局</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                {(
                  [
                    ['split', '双栏'],
                    ['lyrics', '居中歌词'],
                    ['cover', '纯净封面'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    style={cardStyle(playerLayout === id)}
                    onClick={() => setPlayerLayout(id)}
                  >
                    <svg width="56" height="32" viewBox="0 0 56 32" fill="none">
                      <rect x="1" y="1" width="54" height="30" rx="5" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
                      {id === 'split' && (
                        <>
                          <rect x="6" y="6" width="18" height="18" rx="3" fill="rgba(96,205,255,0.55)" />
                          <rect x="29" y="8" width="18" height="2.6" rx="1.3" fill="rgba(255,255,255,0.4)" />
                          <rect x="29" y="14" width="21" height="3.2" rx="1.6" fill="#fff" />
                          <rect x="29" y="21" width="15" height="2.6" rx="1.3" fill="rgba(255,255,255,0.35)" />
                        </>
                      )}
                      {id === 'lyrics' && (
                        <>
                          <rect x="14" y="7" width="28" height="2.6" rx="1.3" fill="rgba(255,255,255,0.35)" />
                          <rect x="9" y="14" width="38" height="3.6" rx="1.8" fill="#fff" />
                          <rect x="16" y="22" width="24" height="2.6" rx="1.3" fill="rgba(255,255,255,0.35)" />
                        </>
                      )}
                      {id === 'cover' && (
                        <>
                          <rect x="19" y="5" width="18" height="18" rx="3" fill="rgba(96,205,255,0.65)" />
                          <rect x="16" y="26" width="24" height="2.2" rx="1.1" fill="rgba(255,255,255,0.55)" />
                        </>
                      )}
                    </svg>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>封面样式</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                <button
                  type="button"
                  style={cardStyle(coverStyle === 'card')}
                  onClick={() => {
                    setCoverStyle('card');
                    localStorage.setItem('melo_player_cover_style', 'card');
                  }}
                >
                  <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
                    <rect x="4" y="4" width="28" height="28" rx="6" fill="rgba(96,205,255,0.38)" stroke="rgba(255,255,255,0.65)" strokeWidth="1.4" />
                    <circle cx="14" cy="14" r="2.6" fill="#fff" fillOpacity="0.8" />
                    <path d="M8 26l6-6 4 4 4-4 6 6" stroke="#fff" strokeOpacity="0.8" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>圆角封面</span>
                </button>
                <button
                  type="button"
                  style={cardStyle(coverStyle === 'vinyl')}
                  onClick={() => {
                    setCoverStyle('vinyl');
                    localStorage.setItem('melo_player_cover_style', 'vinyl');
                  }}
                >
                  <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
                    <circle cx="18" cy="18" r="14" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.65)" strokeWidth="1.4" />
                    <circle cx="18" cy="18" r="9.5" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
                    <circle cx="18" cy="18" r="5" fill="rgba(96,205,255,0.65)" />
                    <circle cx="18" cy="18" r="1.6" fill="#0f172a" />
                  </svg>
                  <span>黑胶旋转</span>
                </button>
              </div>
            </div>

            <div style={sectionBoxStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={subLabelStyle}>背景动效</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'rgba(255,255,255,0.75)' }}>
                  <span>动态流光</span>
                  <Switch checked={!bgStaticMode} onChange={(_, d) => setBgStaticMode(!d.checked)} />
                </label>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                {(Object.keys(BG_PREVIEW_STYLES) as BgEffectStyle[]).map((id) => {
                  const item = BG_PREVIEW_STYLES[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      style={cardStyle(bgEffectStyle === id)}
                      onClick={() => {
                        setBgEffectStyle(id);
                        localStorage.setItem('melo_bg_effect_style', id);
                      }}
                    >
                      <div
                        style={{
                          width: '100%',
                          height: 26,
                          borderRadius: 6,
                          background: item.background,
                          border: '1px solid rgba(255,255,255,0.16)',
                        }}
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              <div style={{ ...rowStyle, opacity: bgStaticMode ? 0.45 : 1 }}>
                <span>流光速度 ({bgFlowSpeed.toFixed(1)}x)</span>
                <input
                  type="range"
                  className="melo-player-slider"
                  disabled={bgStaticMode}
                  min={0.4}
                  max={3}
                  step={0.2}
                  value={bgFlowSpeed}
                  style={{
                    maxWidth: 160,
                    background: `linear-gradient(to right, rgba(96,205,255,0.95) 0%, rgba(96,205,255,0.95) ${
                      ((bgFlowSpeed - 0.4) / 2.6) * 100
                    }%, rgba(255,255,255,0.2) ${((bgFlowSpeed - 0.4) / 2.6) * 100}%, rgba(255,255,255,0.2) 100%)`,
                  }}
                  onChange={(e) => setBgFlowSpeed(Number(e.target.value))}
                />
              </div>

              <div style={rowStyle}>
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
            </div>

            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>音频可视化</div>
              <div style={rowStyle}>
                <span>底部音频频谱</span>
                <Switch
                  checked={playerSpectrumEnabled}
                  onChange={(_, d) => setPlayerSpectrumEnabled(d.checked)}
                />
              </div>
              {playerSpectrumEnabled && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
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
                      type="button"
                      style={cardStyle(playerSpectrumStyle === id)}
                      onClick={() => setPlayerSpectrumStyle(id)}
                    >
                      <svg width="34" height="18" viewBox="0 0 34 18" fill="none">
                        {id === 'bars' && (
                          <>
                            <rect x="3" y="9" width="3.5" height="7" rx="1" fill="#60cdff" />
                            <rect x="9" y="4" width="3.5" height="12" rx="1" fill="#60cdff" />
                            <rect x="15" y="7" width="3.5" height="9" rx="1" fill="#60cdff" />
                            <rect x="21" y="2" width="3.5" height="14" rx="1" fill="#60cdff" />
                            <rect x="27" y="8" width="3.5" height="8" rx="1" fill="#60cdff" />
                          </>
                        )}
                        {id === 'wave' && (
                          <path d="M2 15 Q9 3 17 9 T32 15 L32 16 L2 16 Z" fill="rgba(96,205,255,0.55)" stroke="#60cdff" strokeWidth="1.2" />
                        )}
                        {id === 'dots' && (
                          <>
                            <circle cx="5" cy="12" r="2" fill="#60cdff" />
                            <circle cx="11" cy="6" r="2" fill="#60cdff" />
                            <circle cx="17" cy="9" r="2" fill="#60cdff" />
                            <circle cx="23" cy="4" r="2" fill="#60cdff" />
                            <circle cx="29" cy="10" r="2" fill="#60cdff" />
                          </>
                        )}
                        {id === 'mirror' && (
                          <>
                            <rect x="3" y="6" width="28" height="6" rx="3" fill="rgba(96,205,255,0.35)" />
                            <rect x="8" y="8" width="18" height="2" rx="1" fill="#fff" />
                          </>
                        )}
                      </svg>
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              )}

              <div style={rowStyle}>
                <span>全景波形进度条</span>
                <Switch
                  checked={waveformSeekbarEnabled}
                  onChange={(_, d) => setWaveformSeekbarEnabled(d.checked)}
                />
              </div>
              {waveformSeekbarEnabled && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                  {(
                    [
                      ['bars', '脉冲条形'],
                      ['mirror', '镜像声波'],
                      ['line', '心电折线'],
                      ['curve', '平滑曲线'],
                      ['dots', '发光点阵'],
                      ['ribbon', '流光波带'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      style={cardStyle(waveformStyle === id)}
                      onClick={() => setWaveformStyle(id)}
                    >
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* TAB 2: LYRICS */}
        {activeTab === 'lyrics' && (
          <>
            <div
              style={{
                ...sectionBoxStyle,
                background: 'linear-gradient(145deg, rgba(59,130,246,0.16), rgba(15,23,42,0.55))',
                alignItems: 'center',
                textAlign: 'center',
                padding: '14px 12px',
                gap: 5,
              }}
            >
              <div
                style={{
                  fontSize: Math.max(11, Math.round(lyricFontSize * 0.42)),
                  color: 'rgba(255,255,255,0.36)',
                  filter: lyricEnableBlur ? 'blur(1.4px)' : 'none',
                  transition: 'all 180ms ease',
                }}
              >
                窗外的麻雀 在电线杆上多嘴
              </div>
              <div
                style={{
                  fontSize: Math.max(14, Math.round(lyricFontSize * 0.62)),
                  fontWeight: 700,
                  color: '#fff',
                  textShadow:
                    lyricAnimStyle === 'glow'
                      ? '0 0 14px rgba(96,205,255,0.85)'
                      : lyricAnimStyle === 'smooth'
                      ? '0 2px 10px rgba(255,255,255,0.22)'
                      : 'none',
                  transition: 'all 180ms ease',
                }}
              >
                你说这一句 很有夏天的感觉
              </div>
              {showRoman && (
                <div style={{ fontSize: 11, color: 'rgba(96,205,255,0.82)', letterSpacing: 0.4 }}>
                  ni shuo zhe yi ju · hen you xia tian de gan jue
                </div>
              )}
              <div
                style={{
                  fontSize: Math.max(11, Math.round(lyricFontSize * 0.42)),
                  color: 'rgba(255,255,255,0.36)',
                  filter: lyricEnableBlur ? 'blur(1.4px)' : 'none',
                  transition: 'all 180ms ease',
                }}
              >
                手中的铅笔 在纸上来来回回
              </div>
            </div>

            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>歌词动效</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                {(
                  [
                    ['smooth', '柔光', '平滑缩放渐亮'],
                    ['bounce', '跃动', '轻盈弹性节拍'],
                    ['glow', '辉光', '逐字霓虹光晕'],
                    ['minimal', '极简', '零干扰利落切换'],
                  ] as const
                ).map(([id, label, desc]) => (
                  <button
                    key={id}
                    type="button"
                    style={{
                      ...cardStyle(lyricAnimStyle === id),
                      alignItems: 'flex-start',
                      padding: '9px 11px',
                      gap: 2,
                    }}
                    onClick={() => {
                      setLyricAnimStyle(id);
                      localStorage.setItem('melo_lyric_anim_style', id);
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{label}</span>
                    <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.58)' }}>{desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div style={sectionBoxStyle}>
              <div style={rowStyle}>
                <span>歌词字号 ({lyricFontSize}px)</span>
                <input
                  type="range"
                  className="melo-player-slider"
                  min={20}
                  max={42}
                  value={lyricFontSize}
                  style={{
                    maxWidth: 170,
                    background: `linear-gradient(to right, rgba(96,205,255,0.95) 0%, rgba(96,205,255,0.95) ${
                      ((lyricFontSize - 20) / 22) * 100
                    }%, rgba(255,255,255,0.2) ${((lyricFontSize - 20) / 22) * 100}%, rgba(255,255,255,0.2) 100%)`,
                  }}
                  onChange={(e) => setLyricFontSize(Number(e.target.value))}
                />
              </div>

              <div style={rowStyle}>
                <span>歌词景深模糊</span>
                <Switch checked={lyricEnableBlur} onChange={(_, d) => setLyricEnableBlur(d.checked)} />
              </div>

              <div style={rowStyle}>
                <span>显示罗马音</span>
                <Switch checked={showRoman} onChange={(_, d) => setShowRoman(d.checked)} />
              </div>
            </div>

            <div style={sectionBoxStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={subLabelStyle}>歌词时间微调</span>
                <span style={{ fontSize: 12, fontFamily: 'monospace', color: '#60cdff' }}>
                  {currentLyricOffsetMs >= 0 ? '+' : ''}
                  {(currentLyricOffsetMs / 1000).toFixed(1)}s
                </span>
              </div>
              <div
                className="melo-player-winui-seg"
                style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)' }}
              >
                <button onClick={() => audioEngine.adjustCurrentLyricOffset(-500)}>-0.5s</button>
                <button onClick={() => audioEngine.adjustCurrentLyricOffset(-100)}>-0.1s</button>
                <button onClick={() => audioEngine.resetCurrentLyricOffset()}>重置</button>
                <button onClick={() => audioEngine.adjustCurrentLyricOffset(100)}>+0.1s</button>
                <button onClick={() => audioEngine.adjustCurrentLyricOffset(500)}>+0.5s</button>
              </div>
            </div>
          </>
        )}

        {/* TAB 3: AUDIO & EQ */}
        {activeTab === 'audio' && (
          <>
            <div style={sectionBoxStyle}>
              <div style={rowStyle}>
                <span style={{ fontWeight: 600 }}>10 段均衡器 (EQ)</span>
                <Switch
                  checked={eqEnabled}
                  onChange={(_, d) => {
                    setEqEnabled(d.checked);
                    audioEngine.syncDspSettings();
                  }}
                />
              </div>

              {eqEnabled && (
                <>
                  <div
                    style={{
                      borderRadius: 10,
                      background: 'rgba(0, 0, 0, 0.3)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      padding: '4px 4px 2px',
                    }}
                  >
                    <svg width="100%" height={eqCurve.h} viewBox={`0 0 ${eqCurve.w} ${eqCurve.h}`}>
                      <defs>
                        <linearGradient id="meloEqGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#60cdff" stopOpacity="0.42" />
                          <stop offset="100%" stopColor="#60cdff" stopOpacity="0.02" />
                        </linearGradient>
                      </defs>
                      <line
                        x1="8"
                        y1={eqCurve.midY}
                        x2={eqCurve.w - 8}
                        y2={eqCurve.midY}
                        stroke="rgba(255,255,255,0.16)"
                        strokeDasharray="3 3"
                      />
                      <path d={eqCurve.areaPath} fill="url(#meloEqGrad)" />
                      <path
                        d={eqCurve.linePath}
                        fill="none"
                        stroke="#60cdff"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      {eqCurve.pts.map((p, idx) => (
                        <circle key={idx} cx={p.x} cy={p.y} r="3" fill="#fff" stroke="#60cdff" strokeWidth="1.5" />
                      ))}
                    </svg>
                  </div>

                  <div className="melo-player-winui-seg" style={{ width: '100%', flexWrap: 'wrap' }}>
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

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 8 }}>
                    {EQ_FREQUENCIES.map((freq, idx) => (
                      <div key={freq} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', fontSize: 10.5, gap: 2 }}>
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
                        <span style={{ opacity: 0.6, fontFamily: 'monospace' }}>
                          {(eqGains[idx] ?? 0) > 0 ? `+${eqGains[idx]}` : eqGains[idx]}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>声场、空间环绕与输出</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 13 }}>声场与空间音效</span>
                <div
                  className="melo-player-winui-seg"
                  style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}
                >
                  {(
                    [
                      ['off', '关'],
                      ['gentle', '柔和'],
                      ['standard', '标准'],
                      ['spatial', '空间环绕'],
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

              <div style={rowStyle}>
                <span>响度均衡</span>
                <Switch
                  checked={loudnessNormalization}
                  onChange={(_, d) => setLoudnessNormalization(d.checked)}
                />
              </div>

              {outputDevices.length > 0 && (
                <div style={rowStyle}>
                  <span style={{ flexShrink: 0 }}>输出设备</span>
                  <select
                    className="melo-player-select"
                    style={{ maxWidth: 230 }}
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

              <div style={rowStyle}>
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
            </div>
          </>
        )}

        {/* TAB 4: PLAYBACK & AMBIENCE */}
        {activeTab === 'playback' && (
          <>
            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>切歌与续播</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 13 }}>智能过渡</span>
                <div
                  className="melo-player-winui-seg"
                  style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)' }}
                >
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

              <div style={rowStyle}>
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
            </div>

            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>播控工具</div>
              <div style={rowStyle}>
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

              <div style={rowStyle}>
                <span>变速不变调</span>
                <Switch
                  checked={preservePitch}
                  onChange={(_, d) => {
                    setPreservePitch(d.checked);
                    audioEngine.applyPlaybackRate();
                  }}
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>睡眠定时</span>
                  <span style={{ fontSize: 11.5, color: '#60cdff' }}>
                    {sleepTimerAfterTrack
                      ? '播完本首暂停'
                      : sleepTimerEndAt && sleepTick >= 0
                      ? `剩余 ${Math.max(1, Math.ceil((sleepTimerEndAt - Date.now()) / 60000))} 分钟`
                      : '未开启'}
                  </span>
                </div>
                <div
                  className="melo-player-winui-seg"
                  style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)' }}
                >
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

              <div style={rowStyle}>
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
            </div>

            <div style={sectionBoxStyle}>
              <div style={subLabelStyle}>环境音叠听</div>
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
                  <div key={id} style={rowStyle}>
                    <span style={{ color: val > 0 ? '#60cdff' : '#fff', fontWeight: val > 0 ? 600 : 400 }}>
                      {label} ({val}%)
                    </span>
                    <input
                      type="range"
                      className="melo-player-slider"
                      min={0}
                      max={100}
                      value={val}
                      style={{
                        maxWidth: 170,
                        background: `linear-gradient(to right, rgba(96,205,255,0.95) 0%, rgba(96,205,255,0.95) ${val}%, rgba(255,255,255,0.2) ${val}%, rgba(255,255,255,0.2) 100%)`,
                      }}
                      onChange={(e) => audioEngine.setAmbientSoundVolume(id, Number(e.target.value) / 100)}
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
