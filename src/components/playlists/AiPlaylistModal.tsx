import React, { useState } from 'react';
import { Button, Input } from '@fluentui/react-components';
import { Dismiss16Regular, Sparkle20Regular } from '@fluentui/react-icons';
import { aiPlaylistApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';

interface AiPlaylistModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (playlistId: string) => void;
}

export const AiPlaylistModal: React.FC<AiPlaylistModalProps> = ({ open, onClose, onCreated }) => {
  const {
    aiPlaylistConfig,
    setAiPlaylistConfig,
    localTracks,
    recentTracks,
    localPlaylists,
    createLocalPlaylist,
    addTrackToLocalPlaylist,
    showToast,
  } = usePlayerStore();

  const [prompt, setPrompt] = useState('');
  const [limit, setLimit] = useState('15');
  const [building, setBuilding] = useState(false);

  if (!open) return null;

  const handleBuild = async () => {
    if (!aiPlaylistConfig.apiKey.trim()) {
      showToast('请先填写兼容接口的 API Key');
      return;
    }
    if (!prompt.trim()) {
      showToast('请输入你想要的歌单心情或场景描述');
      return;
    }
    const poolMap = new Map<string, Track>();
    localTracks.forEach((t) => poolMap.set(t.id, t));
    recentTracks.forEach((t) => poolMap.set(t.id, t));
    localPlaylists.forEach((pl) => pl.tracks.forEach((t) => poolMap.set(t.id, t)));
    const pool = Array.from(poolMap.values());
    if (pool.length === 0) {
      showToast('你的本地或最近曲库还是空的，先听几首歌或扫描本地曲库吧');
      return;
    }

    setBuilding(true);
    try {
      const res = await aiPlaylistApi.build({
        baseUrl: aiPlaylistConfig.baseUrl,
        apiKey: aiPlaylistConfig.apiKey,
        model: aiPlaylistConfig.model,
        prompt: prompt.trim(),
        limit: Number(limit) || 15,
        catalog: pool.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
        })),
      });
      const picked = res.trackIds
        .map((id) => poolMap.get(id))
        .filter((t): t is Track => Boolean(t));
      if (picked.length === 0) {
        showToast('曲库里暂未挑出匹配的歌曲，换个描述试试');
        return;
      }
      const plName = res.name || `智能歌单`;
      createLocalPlaylist(plName);
      const created = usePlayerStore.getState().localPlaylists[0];
      if (created) {
        for (const t of picked) {
          addTrackToLocalPlaylist(created.id, t);
        }
        showToast(`已生成歌单「${created.name}」（共 ${picked.length} 首）`);
        onCreated(created.id);
      }
      onClose();
    } catch (err: any) {
      showToast(err?.message || '智能建单失败');
    } finally {
      setBuilding(false);
    }
  };

  return (
    <div className="win-modal-backdrop" onClick={onClose}>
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15.5 }}>
            <Sparkle20Regular style={{ color: 'var(--win-accent)' }} />
            <span>智能建单（从我的曲库挑歌）</span>
          </div>
          <Button appearance="subtle" size="small" icon={<Dismiss16Regular />} onClick={onClose} />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              你想听什么感觉？（例如：深夜写代码听的安静歌、开车提神的节奏感华语）
            </div>
            <Input
              style={{ width: '100%' }}
              placeholder="输入心情、场景或风格描述…"
              value={prompt}
              onChange={(_, d) => setPrompt(d.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 8 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                模型名称
              </div>
              <Input
                style={{ width: '100%' }}
                value={aiPlaylistConfig.model}
                onChange={(_, d) => setAiPlaylistConfig({ model: d.value })}
                placeholder="如 gpt-4o-mini / deepseek-chat"
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                歌曲数量
              </div>
              <Input
                style={{ width: '100%' }}
                value={limit}
                onChange={(_, d) => setLimit(d.value)}
              />
            </div>
          </div>

          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              接口地址（支持任意 OpenAI 兼容端点）
            </div>
            <Input
              style={{ width: '100%' }}
              value={aiPlaylistConfig.baseUrl}
              onChange={(_, d) => setAiPlaylistConfig({ baseUrl: d.value })}
              placeholder="https://api.openai.com/v1"
            />
          </div>

          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              API Key（仅保存在本机）
            </div>
            <Input
              type="password"
              style={{ width: '100%' }}
              value={aiPlaylistConfig.apiKey}
              onChange={(_, d) => setAiPlaylistConfig({ apiKey: d.value })}
              placeholder="sk-..."
            />
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <Button appearance="subtle" onClick={onClose}>
            取消
          </Button>
          <Button appearance="primary" disabled={building} onClick={handleBuild}>
            {building ? '正在从曲库挑歌…' : '生成歌单'}
          </Button>
        </div>
      </div>
    </div>
  );
};
