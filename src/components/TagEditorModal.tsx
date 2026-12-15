import React, { useEffect, useState } from 'react';
import { Button, Input } from '@fluentui/react-components';
import {
  Dismiss16Regular,
  Image16Regular,
  MusicNote224Regular,
  Save16Regular,
  Sparkle16Regular,
} from '@fluentui/react-icons';
import { open } from '@tauri-apps/plugin-dialog';
import { fingerprintApi, isTauri, toAssetUrl, writeLocalTrackTags } from '../services/api';
import { audioEngine } from '../services/audioEngine';
import { usePlayerStore } from '../store/playerStore';

export const TagEditorModal: React.FC = () => {
  const track = usePlayerStore((s) => s.tagEditorTrack);
  const openTagEditor = usePlayerStore((s) => s.openTagEditor);
  const updateLocalTrack = usePlayerStore((s) => s.updateLocalTrack);
  const showToast = usePlayerStore((s) => s.showToast);

  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [album, setAlbum] = useState('');
  const [coverSource, setCoverSource] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [identifying, setIdentifying] = useState(false);

  const handleFingerprintIdentify = async () => {
    if (!track?.localPath || identifying) return;
    setIdentifying(true);
    try {
      const fp = await fingerprintApi.identify(track.localPath).catch(() => null);
      if (fp?.ok && (fp.title || fp.artist || fp.album)) {
        if (fp.title) setTitle(fp.title);
        if (fp.artist) setArtist(fp.artist);
        if (fp.album) setAlbum(fp.album);
        showToast(`音频指纹识别成功：${fp.title || title}`);
        return;
      }
      // Fallback to multi-source intelligent match when fpcalc is not installed
      const res = await audioEngine.smartMatchLocalTrackMeta(track, false);
      if (res.matched) {
        setTitle(res.track.title);
        setArtist(res.track.artist);
        setAlbum(res.track.album);
        if (res.track.coverUrl) {
          setCoverSource(res.track.coverUrl);
          setPreviewUrl(res.track.coverUrl);
        }
        showToast(`已自动识曲补全：${res.track.title}`);
      } else {
        showToast(fp?.error || res.message || '暂未识别出该音频信息');
      }
    } finally {
      setIdentifying(false);
    }
  };
  const [matching, setMatching] = useState(false);

  useEffect(() => {
    if (!track) return;
    setTitle(track.title || '');
    setArtist(track.artist || '');
    setAlbum(track.album || '');
    setCoverSource('');
    setPreviewUrl(track.coverUrl || '');
  }, [track]);

  useEffect(() => {
    if (!track) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') openTagEditor(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [track, openTagEditor]);

  if (!track || !track.localPath) return null;

  const handlePickImage = async () => {
    if (!isTauri()) return;
    const selected = await open({
      multiple: false,
      title: '选择封面图片',
      filters: [{ name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
    });
    if (typeof selected === 'string' && selected) {
      setCoverSource(selected);
      setPreviewUrl(toAssetUrl(selected));
    }
  };

  const handleSmartMatch = async () => {
    setMatching(true);
    try {
      const res = await audioEngine.smartMatchLocalTrackMeta(
        { ...track, title: title || track.title, artist: artist || track.artist, album },
        false
      );
      if (res.matched) {
        setTitle(res.track.title || title);
        setArtist(res.track.artist || artist);
        setAlbum(res.track.album || album);
        if (res.track.coverUrl) {
          setCoverSource(res.track.coverUrl);
          setPreviewUrl(res.track.coverUrl);
        }
        showToast('已匹配到在线信息，确认后点击保存即可写回文件');
      } else {
        showToast(res.message);
      }
    } finally {
      setMatching(false);
    }
  };

  const handleSave = async () => {
    if (!track.localPath) return;
    setSaving(true);
    try {
      const updated = await writeLocalTrackTags({
        audioPath: track.localPath,
        title: title.trim() || track.title,
        artist: artist.trim() || track.artist,
        album: album.trim() || track.album,
        coverSource: coverSource.trim() || undefined,
      });
      updateLocalTrack(updated);
      showToast('已将标签与封面写回本地音频文件');
      openTagEditor(null);
    } catch (err: any) {
      showToast(err?.message || '写入标签失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="win-modal-backdrop" onClick={() => openTagEditor(null)}>
      <div
        className="win-modal-card"
        style={{ width: 460 }}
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
          <div style={{ fontWeight: 600, fontSize: 15.5 }}>编辑本地音频标签</div>
          <Button
            appearance="subtle"
            size="small"
            icon={<Dismiss16Regular />}
            onClick={() => openTagEditor(null)}
          />
        </div>

        <div style={{ display: 'flex', gap: 14, marginBottom: 14, alignItems: 'center' }}>
          <div
            style={{
              width: 92,
              height: 92,
              borderRadius: 10,
              overflow: 'hidden',
              background: 'var(--win-nav-active)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              border: '1px solid var(--win-stroke)',
            }}
          >
            {previewUrl ? (
              <img
                src={previewUrl}
                alt={title}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <MusicNote224Regular style={{ fontSize: 32, opacity: 0.45 }} />
            )}
          </div>

          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              className="win-ellipsis"
              style={{ fontSize: 11.5, color: 'var(--win-text-secondary)' }}
              title={track.localPath}
            >
              {track.localPath}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button
                appearance="secondary"
                size="small"
                icon={<Image16Regular />}
                onClick={handlePickImage}
              >
                选择封面图片
              </Button>
              <Button
                appearance="secondary"
                size="small"
                icon={<Sparkle16Regular />}
                disabled={matching}
                onClick={handleSmartMatch}
              >
                {matching ? '匹配中…' : '智能联网匹配'}
              </Button>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              歌曲名称
            </div>
            <Input
              style={{ width: '100%' }}
              value={title}
              onChange={(_, d) => setTitle(d.value)}
              placeholder="输入歌名"
            />
          </div>
          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              歌手
            </div>
            <Input
              style={{ width: '100%' }}
              value={artist}
              onChange={(_, d) => setArtist(d.value)}
              placeholder="输入歌手"
            />
          </div>
          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              专辑
            </div>
            <Input
              style={{ width: '100%' }}
              value={album}
              onChange={(_, d) => setAlbum(d.value)}
              placeholder="输入专辑名"
            />
          </div>
          <div>
            <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
              封面链接（可选，支持图片网址或本地路径）
            </div>
            <Input
              style={{ width: '100%' }}
              value={coverSource}
              onChange={(_, d) => {
                setCoverSource(d.value);
                if (/^https?:\/\//i.test(d.value.trim())) {
                  setPreviewUrl(d.value.trim());
                }
              }}
              placeholder="留空则保持原有封面"
            />
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 18 }}>
          <Button
            appearance="secondary"
            disabled={identifying || saving}
            onClick={handleFingerprintIdentify}
          >
            {identifying ? '识曲中…' : '音频指纹识曲'}
          </Button>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button appearance="subtle" onClick={() => openTagEditor(null)}>
              取消
            </Button>
            <Button
              appearance="primary"
              icon={<Save16Regular />}
              disabled={saving}
              onClick={handleSave}
            >
              {saving ? '写入中…' : '保存到音频文件'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
