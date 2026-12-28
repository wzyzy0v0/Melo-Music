import React from 'react';
import { Checkmark16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { QualityOption, SwitcherTab } from './playerConstants';

export interface PlayerSwitcherFlyoutProps {
  switcherTab: SwitcherTab;
  setSwitcherTab: (tab: SwitcherTab) => void;
  openSwitcher: (tab: SwitcherTab) => void;
  onClose: () => void;
  loadingQualities: boolean;
  availableQualities: QualityOption[];
  loadingLyricsList: boolean;
}

export const PlayerSwitcherFlyout: React.FC<PlayerSwitcherFlyoutProps> = ({
  switcherTab,
  setSwitcherTab,
  openSwitcher,
  onClose,
  loadingQualities,
  availableQualities,
  loadingLyricsList,
}) => {
  const { activePlaybackMeta, neteaseQuality, lxQuality, lxSources, lyricCandidates } =
    usePlayerStore();

  return (
    <div
      className="melo-player-winui-flyout"
      style={{
        top: 52,
        right: 18,
        width: 340,
        maxHeight: '72vh',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div className="melo-player-flyout-header">
        <span>切换音质 / 音源 / 歌词</span>
        <button
          className="melo-player-ctrl-btn"
          style={{ width: 26, height: 26 }}
          onClick={onClose}
        >
          <Dismiss16Regular />
        </button>
      </div>

      <div className="melo-player-winui-seg" style={{ width: '100%', marginBottom: 10 }}>
        <button
          style={{ flex: 1 }}
          className={switcherTab === 'quality' ? 'active' : ''}
          onClick={() => setSwitcherTab('quality')}
        >
          音质
        </button>
        <button
          style={{ flex: 1 }}
          className={switcherTab === 'source' ? 'active' : ''}
          onClick={() => setSwitcherTab('source')}
        >
          音源
        </button>
        <button
          style={{ flex: 1 }}
          className={switcherTab === 'lyrics' ? 'active' : ''}
          onClick={() => openSwitcher('lyrics')}
        >
          歌词
        </button>
      </div>

      <div style={{ overflowY: 'auto', flex: 1 }}>
        {switcherTab === 'quality' && (
          <div>
            {loadingQualities ? (
              <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>
                正在检测该歌曲可用音质…
              </div>
            ) : availableQualities.length === 0 ? (
              <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>
                当前音源暂不支持手动切换音质
              </div>
            ) : (
              availableQualities.map((q) => {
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
                      onClose();
                    }}
                  >
                    <span>
                      {q.label}{' '}
                      {q.desc && <span style={{ opacity: 0.6 }}>{q.desc}</span>}
                    </span>
                    {active && <Checkmark16Regular />}
                  </button>
                );
              })
            )}
          </div>
        )}

        {switcherTab === 'source' && (
          <div>
            <button
              className={`melo-player-list-item ${
                activePlaybackMeta?.activeEngine === 'netease' ? 'active' : ''
              }`}
              onClick={() => {
                audioEngine.switchCurrentSource({ engine: 'netease' });
                onClose();
              }}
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
                    onClick={() => {
                      audioEngine.switchCurrentSource({ engine: 'lx', lxSourceId: src.id });
                      onClose();
                    }}
                  >
                    <span>LX · {src.name}</span>
                    {active && <Checkmark16Regular />}
                  </button>
                );
              })}
          </div>
        )}

        {switcherTab === 'lyrics' && (
          <div>
            <button
              type="button"
              className="melo-player-list-item"
              onClick={() => {
                audioEngine.clearCurrentTrackLyricsCache().catch(() => {});
                onClose();
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>清除当前歌词缓存并重新匹配</div>
                <div style={{ fontSize: 11.5, opacity: 0.68 }}>
                  丢弃本地与内存缓存，重新拉取匹配歌词
                </div>
              </div>
            </button>
            {loadingLyricsList ? (
              <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>正在匹配歌词源…</div>
            ) : lyricCandidates.length === 0 ? (
              <div style={{ padding: 14, opacity: 0.7, fontSize: 12.5 }}>未找到其他歌词</div>
            ) : (
              lyricCandidates.map((cand) => (
                <button
                  key={cand.id}
                  className="melo-player-list-item"
                  onClick={() => {
                    audioEngine.applyLyricCandidate(cand);
                    onClose();
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{cand.title}</div>
                    <div style={{ fontSize: 11.5, opacity: 0.68 }}>
                      {cand.artist} · {cand.sourceLabel}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
