import React, { useState } from 'react';
import { Button, Dropdown, Input, Option } from '@fluentui/react-components';
import { Dismiss16Regular, Sparkle20Regular } from '@fluentui/react-icons';
import { aiPlaylistApi } from '../../services/api';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';

interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  modelPlaceholder: string;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'qwen',
    label: '阿里云 Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    modelPlaceholder: 'qwen-plus / qwen-turbo / qwen-max',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-haiku-latest',
    modelPlaceholder: 'claude-3-5-haiku-latest / claude-sonnet-4-20250514',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    modelPlaceholder: 'deepseek-chat / deepseek-reasoner',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    modelPlaceholder: 'gemini-2.5-flash / gemini-2.5-pro',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    modelPlaceholder: 'moonshot-v1-8k / kimi-k2-0711-preview',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    modelPlaceholder: 'gpt-4o-mini / gpt-4.1-mini',
  },
  {
    id: 'tokenhub',
    label: '腾讯云 TokenHub',
    baseUrl: 'https://api.lkeap.cloud.tencent.com/v1',
    defaultModel: 'deepseek-v3',
    modelPlaceholder: 'deepseek-v3 / hunyuan-turbos-latest',
  },
  {
    id: 'custom',
    label: '自定义兼容接口',
    baseUrl: '',
    defaultModel: '',
    modelPlaceholder: '填写模型名称',
  },
];

function inferProviderId(provider?: string, baseUrl?: string): string {
  if (provider && AI_PROVIDER_PRESETS.some((p) => p.id === provider)) return provider;
  const lower = (baseUrl || '').toLowerCase();
  if (lower.includes('dashscope.aliyuncs.com')) return 'qwen';
  if (lower.includes('anthropic.com')) return 'anthropic';
  if (lower.includes('deepseek.com')) return 'deepseek';
  if (lower.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (lower.includes('moonshot.cn')) return 'kimi';
  if (lower.includes('openai.com')) return 'openai';
  if (lower.includes('cloud.tencent.com')) return 'tokenhub';
  return 'custom';
}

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
  const [testing, setTesting] = useState(false);

  if (!open) return null;

  const activeProviderId = inferProviderId(aiPlaylistConfig.provider, aiPlaylistConfig.baseUrl);
  const activePreset =
    AI_PROVIDER_PRESETS.find((p) => p.id === activeProviderId) || AI_PROVIDER_PRESETS[AI_PROVIDER_PRESETS.length - 1];

  const handleSelectProvider = (providerId: string) => {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === providerId);
    if (!preset) return;
    if (preset.id === 'custom') {
      setAiPlaylistConfig({ provider: 'custom' });
    } else {
      setAiPlaylistConfig({
        provider: preset.id,
        baseUrl: preset.baseUrl,
        model: preset.defaultModel,
      });
    }
  };

  const handleTest = async () => {
    if (!aiPlaylistConfig.apiKey.trim()) {
      showToast('请先填写 API Key');
      return;
    }
    setTesting(true);
    try {
      const res = await aiPlaylistApi.test({
        provider: activeProviderId,
        baseUrl: aiPlaylistConfig.baseUrl,
        apiKey: aiPlaylistConfig.apiKey,
        model: aiPlaylistConfig.model,
      });
      if (res.ok) {
        showToast(`连接成功（${activePreset.label}）`);
      } else {
        showToast(res.error || '连接测试失败');
      }
    } catch (err: any) {
      showToast(err?.message || '连接测试失败');
    } finally {
      setTesting(false);
    }
  };

  const handleBuild = async () => {
    if (!aiPlaylistConfig.apiKey.trim()) {
      showToast('请先填写 API Key');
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
        provider: activeProviderId,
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
      const plName = res.name || 'AI 歌单';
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
      showToast(err?.message || 'AI 建单失败');
    } finally {
      setBuilding(false);
    }
  };

  return (
    <div className="win-modal-backdrop" onClick={onClose}>
      <div
        className="win-modal-card"
        style={{ width: 'min(500px, calc(100vw - 32px))' }}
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
            <span>AI 建单（按描述从曲库挑歌）</span>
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
                AI 供应商
              </div>
              <Dropdown
                style={{ width: '100%', minWidth: 0 }}
                value={activePreset.label}
                selectedOptions={[activeProviderId]}
                onOptionSelect={(_, d) => {
                  if (d.optionValue) handleSelectProvider(d.optionValue);
                }}
              >
                {AI_PROVIDER_PRESETS.map((p) => (
                  <Option key={p.id} value={p.id}>
                    {p.label}
                  </Option>
                ))}
              </Dropdown>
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
              模型名称
            </div>
            <Input
              style={{ width: '100%' }}
              value={aiPlaylistConfig.model}
              onChange={(_, d) => setAiPlaylistConfig({ model: d.value })}
              placeholder={activePreset.modelPlaceholder}
            />
          </div>

          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              接口地址（切换供应商会自动填充，也可改用中转站）
            </div>
            <Input
              style={{ width: '100%' }}
              value={aiPlaylistConfig.baseUrl}
              onChange={(_, d) => setAiPlaylistConfig({ baseUrl: d.value })}
              placeholder="https://api.deepseek.com/v1"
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

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 18 }}>
          <Button appearance="secondary" disabled={testing || building} onClick={handleTest}>
            {testing ? '测试中…' : '测试连接'}
          </Button>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button appearance="subtle" onClick={onClose}>
              取消
            </Button>
            <Button appearance="primary" disabled={building} onClick={handleBuild}>
              {building ? '正在从曲库挑歌…' : '生成歌单'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
