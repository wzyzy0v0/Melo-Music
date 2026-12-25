import React from 'react';
import { History20Regular, Play20Filled } from '@fluentui/react-icons';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import { TrackTable } from '../TrackTable';

export const RecentView: React.FC = () => {
  const recentTracks = usePlayerStore((s) => s.recentTracks);

  return (
    <div style={{ paddingBottom: 24 }}>
      <div className="win-page-header" style={{ marginBottom: 16 }}>
        <div>
          <h1 className="win-page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <History20Regular style={{ color: 'var(--win-accent)' }} />
            <span>最近播放</span>
          </h1>
          <div className="win-page-subtitle">
            {recentTracks.length > 0
              ? `共记录 ${recentTracks.length} 首最近聆听曲目`
              : '播放过的歌曲会自动出现在这里'}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {recentTracks.length > 0 && (
            <button
              className="win-btn-primary"
              onClick={() => audioEngine.playTrack(recentTracks[0], recentTracks)}
            >
              <Play20Filled style={{ width: 15, height: 15 }} />
              <span>播放全部</span>
            </button>
          )}
        </div>
      </div>

      <TrackTable tracks={recentTracks} emptyText="暂无播放记录，去发现喜欢的歌吧" />
    </div>
  );
};
