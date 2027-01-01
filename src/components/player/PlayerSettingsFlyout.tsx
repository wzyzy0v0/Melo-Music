import React, { useEffect, useMemo, useState } from 'react';
import { Checkmark16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { lxApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import { describeSmartShuffleDims } from '../../utils/smartShuffle';
import { formatMs } from '../PlayerBar';
import type { QualityOption } from './playerConstants';

export type FlyoutTab = 'track' | 'visual' | 'lyrics';
export type LyricSizePreset = 'small' | 'default' | 'large';

export interface PlayerSettingsFlyoutProps {
  onClose: () => void;
  initialTab?: FlyoutTab;
  loadingQualities: boolean;
  availableQualities: QualityOption[];
  loadingLyricsList: boolean;
  onRefreshLyricsList: () => void;
  currentLyricOffsetMs: number;
  lyricSizePreset: LyricSizePreset;
  setLyricSizePreset: (preset: LyricSizePreset) => void;
  pinControls: boolean;
  setPinControls: (pin: boolean) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  local: '本地曲库',
  netease: '网易云音乐',
  lx: 'LX 自定义音源',
  cloud: '私有云 / NAS',
};

const NAV_ITEMS: Array<{ id: FlyoutTab; label: string }> = [
  { id: 'track', label: '当前曲目' },
  { id: 'visual', label: '画面' },
  { id: 'lyrics', label: '歌词' },
];

const MicaSwitch: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    className={`melo-mica-switch ${checked ? 'is-on' : ''}`}
    onClick={() => onChange(!checked)}
  />
);

export const PlayerSettingsFlyout: React.FC<PlayerSettingsFlyoutProps> = ({
  onClose,
  initialTab = 'visual',
  loadingQualities,
  availableQualities,
  loadingLyricsList,
  onRefreshLyricsList,
  currentLyricOffsetMs,
  lyricSizePreset,
  setLyricSizePreset,
  pinControls,
  setPinControls,
}) => {
  const [activeTab, setActiveTab] = useState<FlyoutTab>(initialTab);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const {
    currentTrack,
    activePlaybackMeta,
    neteaseQuality,
    lxQuality,
    lxSources,
    sidecarOnline,
    setLxState,
    lyricCandidates,
    activeLyricLabel,
    playerLayout,
    setPlayerLayout,
    lyricEnableBlur,
    setLyricEnableBlur,
    showTranslation,
    setShowTranslation,
    showRoman,
    setShowRoman,
    bgStaticMode,
    setBgStaticMode,
    guestDjMode,
    setGuestDjMode,
    smartShuffleDims,
    setSmartShuffleModalOpen,
    durationMs,
  } = usePlayerStore();

  useEffect(() => {
    if (activeTab === 'track' && sidecarOnline && lxSources.length === 0) {
      lxApi
        .listSources()
        .then((res) => setLxState(res.activeId, res.sources))
        .catch(() => {});
    }
  }, [activeTab, sidecarOnline, lxSources.length, setLxState]);

  const runSwitch = async (key: string, fn: () => Promise<void>) => {
    if (switchingKey) return;
    setSwitchingKey(key);
    try {
      await fn();
    } finally {
      setSwitchingKey(null);
    }
  };

  const autoplayOn = guestDjMode !== 'off';

  return (
    <aside className="melo-mica-drawer" role="dialog" aria-label="播放设置">
      <div className="melo-mica-drawer-head">
        <span className="melo-mica-drawer-title">播放设置</span>
        <button
          type="button"
          className="melo-player-ghost-btn"
          style={{ width: 28, height: 28 }}
          onClick={onClose}
          aria-label="关闭播放设置"
        >
          <Dismiss16Regular />
        </button>
      </div>

      <div className="melo-mica-drawer-split">
        <nav className="melo-mica-nav" aria-label="设置分类">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`melo-mica-nav-item ${activeTab === item.id ? 'is-active' : ''}`}
              onClick={() => {
                setActiveTab(item.id);
                if (item.id === 'lyrics' && lyricCandidates.length === 0) {
                  onRefreshLyricsList();
                }
              }}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="melo-mica-content">
          {activeTab === 'track' && (
            <div className="melo-mica-stack">
              <div className="melo-mica-group-label">音质选择</div>
              <div className="melo-mica-group">
                {loadingQualities ? (
                  <div className="melo-mica-empty">正在检测当前曲目可用音质…</div>
                ) : availableQualities.length === 0 ? (
                  <div className="melo-mica-empty">当前音源暂不支持手动切换音质</div>
                ) : (
                  availableQualities.map((q) => {
                    const active = activePlaybackMeta?.level
                      ? activePlaybackMeta.level.toLowerCase() === q.id.toLowerCase()
                      : activePlaybackMeta?.activeEngine === 'netease'
                      ? neteaseQuality === q.id
                      : lxQuality === q.id;
                    const rowKey = `q:${q.id}`;
                    const isBusy = switchingKey === rowKey;
                    return (
                      <button
                        key={q.id}
                        type="button"
                        disabled={Boolean(switchingKey)}
                        className={`melo-mica-list-row ${active ? 'is-active' : ''}`}
                        onClick={() => runSwitch(rowKey, () => audioEngine.switchCurrentQuality(q.id))}
                      >
                        <span>
                          {q.label}
                          {q.desc && <span className="melo-mica-dim"> · {q.desc}</span>}
                        </span>
                        {isBusy ? (
                          <span className="melo-mica-dim">切换中…</span>
                        ) : (
                          active && <Checkmark16Regular />
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              <div className="melo-mica-group-label">播放源</div>
              <div className="melo-mica-group">
                <button
                  type="button"
                  disabled={Boolean(switchingKey)}
                  className={`melo-mica-list-row ${
                    activePlaybackMeta?.activeEngine === 'netease' ? 'is-active' : ''
                  }`}
                  onClick={() =>
                    runSwitch('src:netease', () =>
                      audioEngine.switchCurrentSource({ engine: 'netease' })
                    )
                  }
                >
                  <span>网易云音乐</span>
                  {switchingKey === 'src:netease' ? (
                    <span className="melo-mica-dim">切换中…</span>
                  ) : (
                    activePlaybackMeta?.activeEngine === 'netease' && <Checkmark16Regular />
                  )}
                </button>
                {lxSources.map((src) => {
                  const active =
                    activePlaybackMeta?.activeEngine === 'lx' &&
                    activePlaybackMeta.lxSourceId === src.id;
                  const rowKey = `src:lx:${src.id}`;
                  const isBusy = switchingKey === rowKey;
                  const notReady = src.status !== 'ready';
                  return (
                    <button
                      key={src.id}
                      type="button"
                      disabled={Boolean(switchingKey)}
                      className={`melo-mica-list-row ${active ? 'is-active' : ''}`}
                      onClick={() =>
                        runSwitch(rowKey, () =>
                          audioEngine.switchCurrentSource({ engine: 'lx', lxSourceId: src.id })
                        )
                      }
                    >
                      <span>
                        LX · {src.name}
                        {notReady && (
                          <span className="melo-mica-dim">
                            {src.status === 'error' ? '（初始化异常，可重试）' : '（未就绪）'}
                          </span>
                        )}
                      </span>
                      {isBusy ? (
                        <span className="melo-mica-dim">切换中…</span>
                      ) : (
                        active && <Checkmark16Regular />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="melo-mica-group-label">自动播放与智能随机</div>
              <div className="melo-mica-group">
                <div className="melo-mica-row">
                  <div>
                    <div>自动续播</div>
                    <div className="melo-mica-sub">队列播完后自动补充相似曲目</div>
                  </div>
                  <MicaSwitch
                    label="自动续播"
                    checked={autoplayOn}
                    onChange={(on) => setGuestDjMode(on ? 'autoplay' : 'off')}
                  />
                </div>
                <div className="melo-mica-row">
                  <div>
                    <div>智能随机维度</div>
                    <div className="melo-mica-sub">{describeSmartShuffleDims(smartShuffleDims)}</div>
                  </div>
                  <button
                    type="button"
                    className="melo-mica-text-btn"
                    onClick={() => {
                      onClose();
                      setSmartShuffleModalOpen(true);
                    }}
                  >
                    调节
                  </button>
                </div>
              </div>

              {currentTrack && (
                <>
                  <div className="melo-mica-group-label">音频信息</div>
                  <div className="melo-mica-group">
                    <div className="melo-mica-row">
                      <span>当前播放源</span>
                      <span className="melo-mica-val">
                        {activePlaybackMeta?.sourceName ||
                          SOURCE_LABELS[currentTrack.source] ||
                          currentTrack.source}
                      </span>
                    </div>
                    <div className="melo-mica-row">
                      <span>格式 / 采样率</span>
                      <span className="melo-mica-val melo-mica-mono">
                        {activePlaybackMeta?.detailText
                          ? [
                              activePlaybackMeta.badgeLabel,
                              activePlaybackMeta.detailText,
                              currentTrack.sampleRateHz
                                ? `${(currentTrack.sampleRateHz / 1000).toFixed(1)}kHz`
                                : '',
                              currentTrack.bitDepth ? `${currentTrack.bitDepth}-bit` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : [
                              currentTrack.format || (currentTrack.lossless ? 'FLAC' : 'AAC / MP3'),
                              currentTrack.sampleRateHz
                                ? `${(currentTrack.sampleRateHz / 1000).toFixed(1)}kHz`
                                : '',
                              currentTrack.bitDepth ? `${currentTrack.bitDepth}-bit` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                      </span>
                    </div>
                    <div className="melo-mica-row">
                      <span>码率</span>
                      <span className="melo-mica-val melo-mica-mono">
                        {(() => {
                          const m = (activePlaybackMeta?.detailText || '').match(/(\d+(?:\.\d+)?)\s*kbps/i);
                          if (m) return `${Math.round(Number(m[1]))} kbps`;
                          if (currentTrack.bitrateKbps) return `${currentTrack.bitrateKbps} kbps`;
                          return activePlaybackMeta?.badgeLabel || '自动';
                        })()}
                      </span>
                    </div>
                    <div className="melo-mica-row">
                      <span>时长</span>
                      <span className="melo-mica-val melo-mica-mono">
                        {formatMs(durationMs || currentTrack.durationMs)}
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'visual' && (
            <div className="melo-mica-stack">
              <div className="melo-mica-group-label">页面布局</div>
              <div className="melo-mica-group">
                <div className="melo-mica-row">
                  <span>显示模式</span>
                  <div className="melo-mica-seg">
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
                        className={playerLayout === id ? 'is-active' : ''}
                        onClick={() => setPlayerLayout(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="melo-mica-group-label">动态背景</div>
              <div className="melo-mica-group">
                <div className="melo-mica-row">
                  <div>
                    <div>动态流光</div>
                    <div className="melo-mica-sub">关闭后保持静态画面以节省资源</div>
                  </div>
                  <MicaSwitch
                    label="动态流光"
                    checked={!bgStaticMode}
                    onChange={(on) => setBgStaticMode(!on)}
                  />
                </div>
              </div>

              <div className="melo-mica-group-label">界面行为</div>
              <div className="melo-mica-group">
                <div className="melo-mica-row">
                  <div>
                    <div>控件自动隐藏</div>
                    <div className="melo-mica-sub">指针静止时淡出顶栏按钮</div>
                  </div>
                  <MicaSwitch
                    label="控件自动隐藏"
                    checked={!pinControls}
                    onChange={(autoHide) => {
                      const nextPin = !autoHide;
                      setPinControls(nextPin);
                      localStorage.setItem('melo_player_pin_controls', nextPin ? '1' : '0');
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'lyrics' && (
            <div className="melo-mica-stack">
              <div className="melo-mica-group-label">显示</div>
              <div className="melo-mica-group">
                <div className="melo-mica-row">
                  <span>歌词字号</span>
                  <div className="melo-mica-seg">
                    {(
                      [
                        ['small', '小'],
                        ['default', '默认'],
                        ['large', '大'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={lyricSizePreset === id ? 'is-active' : ''}
                        onClick={() => {
                          setLyricSizePreset(id);
                          localStorage.setItem('melo_lyric_size_preset', id);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="melo-mica-row">
                  <span>显示歌词翻译</span>
                  <MicaSwitch
                    label="显示歌词翻译"
                    checked={showTranslation}
                    onChange={setShowTranslation}
                  />
                </div>
                <div className="melo-mica-row">
                  <span>显示罗马音</span>
                  <MicaSwitch
                    label="显示罗马音"
                    checked={showRoman}
                    onChange={setShowRoman}
                  />
                </div>
                <div className="melo-mica-row">
                  <span>景深模糊</span>
                  <MicaSwitch
                    label="景深模糊"
                    checked={lyricEnableBlur}
                    onChange={setLyricEnableBlur}
                  />
                </div>
              </div>

              <div className="melo-mica-group-label">时间微调</div>
              <div className="melo-mica-group">
                <div className="melo-mica-row">
                  <span className="melo-mica-val melo-mica-mono">
                    {currentLyricOffsetMs >= 0 ? '+' : ''}
                    {(currentLyricOffsetMs / 1000).toFixed(1)}s
                  </span>
                  <div className="melo-mica-seg">
                    <button type="button" onClick={() => audioEngine.adjustCurrentLyricOffset(-500)}>
                      -0.5
                    </button>
                    <button type="button" onClick={() => audioEngine.adjustCurrentLyricOffset(-100)}>
                      -0.1
                    </button>
                    <button type="button" onClick={() => audioEngine.resetCurrentLyricOffset()}>
                      重置
                    </button>
                    <button type="button" onClick={() => audioEngine.adjustCurrentLyricOffset(100)}>
                      +0.1
                    </button>
                    <button type="button" onClick={() => audioEngine.adjustCurrentLyricOffset(500)}>
                      +0.5
                    </button>
                  </div>
                </div>
              </div>

              <div className="melo-mica-group-label-row">
                <span className="melo-mica-group-label" style={{ margin: 0 }}>
                  歌词来源{activeLyricLabel ? ` · ${activeLyricLabel}` : ''}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    type="button"
                    className="melo-mica-text-btn"
                    onClick={() => {
                      audioEngine
                        .clearCurrentTrackLyricsCache()
                        .then(() => onRefreshLyricsList())
                        .catch(() => {});
                    }}
                  >
                    清除缓存
                  </button>
                  <button
                    type="button"
                    className="melo-mica-text-btn"
                    onClick={onRefreshLyricsList}
                  >
                    重新搜索
                  </button>
                </div>
              </div>
              <div className="melo-mica-group">
                {loadingLyricsList ? (
                  <div className="melo-mica-empty">正在匹配歌词源…</div>
                ) : lyricCandidates.length === 0 ? (
                  <div className="melo-mica-empty">未找到其他候选歌词</div>
                ) : (
                  lyricCandidates.map((cand) => {
                    const isWordByWord =
                      cand.type === 'ttml' ||
                      cand.sourceLabel.includes('逐字') ||
                      Boolean(cand.lrcText && /<span\b|\(\d+,\d+,\d+\)/.test(cand.lrcText));
                    const cleanSource = cand.sourceLabel.replace(/\s*·\s*逐字/g, '').trim();
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        className="melo-mica-list-row"
                        onClick={() => audioEngine.applyLyricCandidate(cand)}
                      >
                        <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              minWidth: 0,
                            }}
                          >
                            <span className="melo-mica-ellipsis">{cand.title}</span>
                            {isWordByWord && (
                              <span
                                style={{
                                  flexShrink: 0,
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  lineHeight: '16px',
                                  padding: '0 6px',
                                  borderRadius: 4,
                                  background: 'color-mix(in srgb, var(--win-accent) 18%, transparent)',
                                  color: 'var(--win-accent)',
                                  border: '1px solid color-mix(in srgb, var(--win-accent) 36%, transparent)',
                                }}
                              >
                                逐字
                              </span>
                            )}
                          </div>
                          <div className="melo-mica-sub">
                            {cand.artist} · {cleanSource}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
