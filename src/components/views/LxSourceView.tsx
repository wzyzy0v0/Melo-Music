import React, { useRef, useState } from 'react';
import { Button, Dropdown, Input, Option, Switch, Textarea } from '@fluentui/react-components';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  ArrowExportUp20Regular,
  ArrowSync20Regular,
  CheckmarkCircle20Filled,
  Delete20Regular,
  DocumentAdd20Regular,
  Globe20Regular,
  Play20Filled,
  Search20Regular,
} from '@fluentui/react-icons';
import {
  isTauri,
  lxApi,
  neteaseApi,
  pickDirForExportNative,
  pickTextFileForWriteNative,
  writeTextFileInDirNative,
  writeTextFileNative,
} from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

const PLATFORM_NAMES: Record<string, string> = {
  wy: '网易云',
  tx: 'QQ 音乐',
  kw: '酷我',
  kg: '酷狗',
  mg: '咪咕',
};

export const LxSourceView: React.FC = () => {
  const lxSources = usePlayerStore((s) => s.lxSources);
  const activeLxSourceId = usePlayerStore((s) => s.activeLxSourceId);
  const setLxState = usePlayerStore((s) => s.setLxState);
  const autoLxFallback = usePlayerStore((s) => s.autoLxFallback);
  const setAutoLxFallback = usePlayerStore((s) => s.setAutoLxFallback);
  const lxAutoSelectFastest = usePlayerStore((s) => s.lxAutoSelectFastest);
  const setLxAutoSelectFastest = usePlayerStore((s) => s.setLxAutoSelectFastest);
  const lxQuality = usePlayerStore((s) => s.lxQuality);
  const setLxQuality = usePlayerStore((s) => s.setLxQuality);
  const showToast = usePlayerStore((s) => s.showToast);

  const [remoteUrl, setRemoteUrl] = useState('');
  const [importFeedback, setImportFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [pasteScript, setPasteScript] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [importing, setImporting] = useState(false);

  const [testKeyword, setTestKeyword] = useState('');
  const [testPlatform, setTestPlatform] = useState('wy');
  const [testTracks, setTestTracks] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [probingAll, setProbingAll] = useState(false);
  const [probingIds, setProbingIds] = useState<Record<string, boolean>>({});
  const [probeResults, setProbeResults] = useState<
    Record<
      string,
      {
        reachable: boolean;
        latencyMs: number;
        platform: string;
        quality: string;
        reason: string;
        verifiedQualities?: Array<{
          quality: string;
          ok: boolean;
          format: string;
          sizeMB: number;
          latencyMs: number;
          fakeLossless?: boolean;
          reason?: string;
        }>;
      }
    >
  >({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);

  const readyCount = lxSources.filter((s) => s.status === 'ready').length;
  const activeSource = lxSources.find((s) => s.id === activeLxSourceId);

  const handleImportUrl = async () => {
    const cleaned = remoteUrl.trim();
    if (!cleaned) {
      setImportFeedback({ ok: false, text: '请先在左侧输入框粘贴 http(s):// 开头的 LX 音源 .js 直链' });
      showToast('请先输入 LX 音源 .js 链接');
      urlInputRef.current?.focus();
      return;
    }
    setImporting(true);
    setImportFeedback({ ok: true, text: '正在下载并初始化音源脚本…' });
    try {
      const res = await lxApi.importScript({ url: cleaned });
      setLxState(res.activeId, res.sources);
      setRemoteUrl('');
      const ok = res.source.status === 'ready';
      setImportFeedback({
        ok,
        text: ok
          ? `导入成功：${res.source.name} (v${res.source.version})`
          : `已导入但初始化异常：${res.source.error || '未知错误'}`,
      });
      showToast(ok ? `已导入：${res.source.name}` : res.source.error || '音源初始化失败');
    } catch (err: any) {
      const msg = err?.message || '在线导入失败';
      setImportFeedback({ ok: false, text: msg });
      showToast(msg);
    } finally {
      setImporting(false);
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const script = String(reader.result || '');
      setImporting(true);
      try {
        const res = await lxApi.importScript({ script, filename: file.name });
        setLxState(res.activeId, res.sources);
        showToast(`已导入：${res.source.name}`);
      } catch (err: any) {
        showToast(err?.message || '导入失败');
      } finally {
        setImporting(false);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleImportPaste = async () => {
    if (!pasteScript.trim()) return;
    setImporting(true);
    try {
      const res = await lxApi.importScript({ script: pasteScript, filename: 'pasted-source.js' });
      setLxState(res.activeId, res.sources);
      setPasteScript('');
      setShowPaste(false);
      showToast(`已导入：${res.source.name}`);
    } catch (err: any) {
      showToast(err?.message || '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleSetActive = async (id: string) => {
    const res = await lxApi.setActive(id);
    setLxState(res.activeId, res.sources);
    showToast('已切换当前音源');
  };

  const handleRemove = async (id: string) => {
    const res = await lxApi.removeSource(id);
    setLxState(res.activeId, res.sources);
    showToast('已移除音源');
  };

  const handleReinitAll = async () => {
    for (const s of lxSources) {
      const res = await lxApi.reinitSource(s.id).catch(() => null);
      if (res) setLxState(res.activeId, res.sources);
    }
    showToast('已重新检测所有音源');
  };

  const handleProbeOne = async (id: string, name: string) => {
    setProbingIds((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await lxApi.probeSources(id);
      const item = res.results?.[0];
      if (item) {
        setProbeResults((prev) => ({ ...prev, [id]: item }));
        showToast(
          item.reachable
            ? `${name} 可用 · ${item.latencyMs}ms (${item.quality})`
            : `${name} 不可用：${item.reason}`
        );
      }
    } catch (err: any) {
      showToast(err?.message || `探测 ${name} 失败`);
    } finally {
      setProbingIds((prev) => ({ ...prev, [id]: false }));
    }
  };

  const handleProbeAll = async () => {
    if (lxSources.length === 0 || probingAll) return;
    setProbingAll(true);
    const nextBusy: Record<string, boolean> = {};
    for (const s of lxSources) nextBusy[s.id] = true;
    setProbingIds(nextBusy);
    try {
      const res = await lxApi.probeSources();
      const map: typeof probeResults = { ...probeResults };
      for (const item of res.results || []) {
        map[item.id] = item;
      }
      setProbeResults(map);
      const okList = (res.results || [])
        .filter((r) => r.reachable)
        .sort((a, b) => a.latencyMs - b.latencyMs);
      if (okList.length > 0) {
        const fastest = okList[0];
        if (lxAutoSelectFastest && fastest.id !== activeLxSourceId) {
          const switched = await lxApi.setActive(fastest.id).catch(() => null);
          if (switched) setLxState(switched.activeId, switched.sources);
          showToast(
            `探测完成：${okList.length}/${res.results.length} 可用，已自动切到最快源 ${fastest.name} (${fastest.latencyMs}ms)`
          );
        } else {
          showToast(
            `探测完成：${okList.length}/${res.results.length} 个源可用，最快 ${fastest.name} (${fastest.latencyMs}ms)`
          );
        }
      } else {
        showToast(`探测完成：当前 ${res.results.length} 个源均不可用`);
      }
    } catch (err: any) {
      showToast(err?.message || '批量探测失败');
    } finally {
      setProbingAll(false);
      setProbingIds({});
    }
  };

  const downloadBlobText = (filename: string, text: string) => {
    const blob = new Blob([text], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportOne = async (id: string) => {
    try {
      const res = await lxApi.exportSource(id);
      if (!isTauri()) {
        downloadBlobText(res.filename, res.script);
        showToast(`已导出：${res.filename}`);
        return;
      }
      const targetPath = await pickTextFileForWriteNative('导出 LX 音源脚本', res.filename, ['js']);
      if (!targetPath) return;
      await writeTextFileNative(targetPath, res.script);
      showToast(`已导出音源脚本：${res.name}`);
    } catch (err: any) {
      showToast(err?.message || '导出音源失败');
    }
  };

  const handleExportAll = async () => {
    if (lxSources.length === 0) return;
    if (lxSources.length === 1) {
      await handleExportOne(lxSources[0].id);
      return;
    }
    try {
      const res = await lxApi.exportAllSources();
      const items = res.sources || [];
      if (!items.length) {
        showToast('没有可导出的音源');
        return;
      }
      if (!isTauri()) {
        for (const item of items) downloadBlobText(item.filename, item.script);
        showToast(`已导出 ${items.length} 个音源脚本`);
        return;
      }
      const dir = await pickDirForExportNative('选择 LX 音源导出目录');
      if (!dir) return;
      for (const item of items) {
        const baseName = String(item.filename || 'source.js').replace(/^.*[\\/]/, '');
        await writeTextFileInDirNative(dir, baseName, item.script);
      }
      showToast(`已批量导出 ${items.length} 个音源脚本`);
    } catch (err: any) {
      showToast(err?.message || '批量导出失败');
    }
  };

  const handleLxSearch = async () => {
    if (!testKeyword.trim()) return;
    setSearching(true);
    try {
      const res = await neteaseApi.search(testKeyword.trim(), 25);
      const tracks: Track[] = (res.songs || []).map((s) => ({
        ...s,
        id: `lx_${testPlatform}_${s.rawId}`,
        source: 'lx',
        lxPlatform: testPlatform,
        format: `LX·${(PLATFORM_NAMES[testPlatform] || testPlatform)}`,
      }));
      setTestTracks(tracks);
    } catch (err: any) {
      showToast(err?.message || '搜索失败');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div>
      <div className="win-view-head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="win-page-title">LX 音源</h1>
            <span className="win-source-role-pill">补充音源 · 自动补位</span>
          </div>
          <p className="win-page-subtitle">专用于无版权或主音源无法播放的曲目自动换源</p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Switch
            checked={autoLxFallback}
            onChange={(_, d) => setAutoLxFallback(d.checked)}
            label="自动换源"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept=".js"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />
          <button className="win-btn-primary" onClick={() => fileInputRef.current?.click()}>
            <DocumentAdd20Regular />
            <span>导入 .js</span>
          </button>
          <button className="win-btn-subtle" onClick={() => setShowPaste((v) => !v)}>
            粘贴脚本
          </button>
          {lxSources.length > 0 && (
            <>
              <button
                className="win-btn-subtle"
                onClick={handleProbeAll}
                disabled={probingAll}
              >
                <Globe20Regular />
                <span>{probingAll ? '探测中…' : '探测可用性'}</span>
              </button>
              <button className="win-btn-subtle" onClick={handleExportAll}>
                <ArrowExportUp20Regular />
                <span>导出全部</span>
              </button>
              <button className="win-btn-subtle" onClick={handleReinitAll}>
                <ArrowSync20Regular />
                <span>全部重载</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Overview Stat Bar */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: 10,
          marginBottom: 16,
        }}
      >
        <div className="win-card">
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>已导入音源</div>
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>
            {lxSources.length} <span style={{ fontSize: 12, color: '#34d399' }}>({readyCount} 就绪)</span>
          </div>
        </div>
        <div className="win-card">
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)' }}>当前激活</div>
          <div className="win-ellipsis" style={{ fontSize: 16, fontWeight: 600, marginTop: 6 }}>
            {activeSource ? activeSource.name : '未选择'}
          </div>
        </div>
        <div className="win-card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>探测后自动切最快源</div>
          <Switch
            checked={lxAutoSelectFastest}
            onChange={(_, d) => setLxAutoSelectFastest(d.checked)}
            label={lxAutoSelectFastest ? '已开启' : '已关闭'}
          />
        </div>
        <div
          className="win-card"
          style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', minWidth: 0 }}
        >
          <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>目标音质</div>
          <Dropdown
            size="small"
            style={{ width: '100%', minWidth: 0 }}
            value={
              lxQuality === 'flac24bit'
                ? 'FLAC 24-bit (Hi-Res)'
                : lxQuality === 'flac'
                  ? 'FLAC (SQ)'
                  : lxQuality === '320k'
                    ? '320k (HQ)'
                    : '128k (标准)'
            }
            selectedOptions={[lxQuality]}
            onOptionSelect={(_, d) => setLxQuality(d.optionValue || 'flac')}
          >
            <Option value="128k">128k (标准)</Option>
            <Option value="320k">320k (HQ)</Option>
            <Option value="flac">FLAC (SQ)</Option>
            <Option value="flac24bit">FLAC 24-bit (Hi-Res)</Option>
          </Dropdown>
        </div>
      </div>

      {/* URL / Paste Import */}
      <div className="win-card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <Input
            ref={urlInputRef}
            style={{ flex: 1 }}
            contentBefore={<Globe20Regular />}
            placeholder="输入 LX 音源 .js 链接（http/https Raw 直链）…"
            value={remoteUrl}
            onChange={(_, d) => setRemoteUrl(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleImportUrl()}
          />
          <Button appearance="primary" onClick={handleImportUrl} disabled={importing}>
            {importing ? '导入中…' : '在线导入'}
          </Button>
        </div>

        {importFeedback && (
          <div
            style={{
              marginTop: 8,
              fontSize: 12.5,
              color: importFeedback.ok ? '#10b981' : '#ef4444',
            }}
          >
            {importFeedback.text}
          </div>
        )}

        {showPaste && (
          <div style={{ marginTop: 12 }}>
            <Textarea
              style={{ width: '100%', minHeight: 120 }}
              placeholder="粘贴 LX 音源 JavaScript 代码…"
              value={pasteScript}
              onChange={(_, d) => setPasteScript(d.value)}
            />
            <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
              <Button appearance="primary" onClick={handleImportPaste} disabled={importing}>
                导入并初始化
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Installed Sources */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 24 }}>
        {lxSources.length === 0 ? (
          <div className="win-card" style={{ color: 'var(--win-text-secondary)', fontSize: 13 }}>
            尚未导入 LX 音源脚本
          </div>
        ) : (
          lxSources.map((src) => {
            const isActive = src.id === activeLxSourceId;
            const platforms = Object.entries(src.sources || {});
            return (
              <div
                key={src.id}
                className="win-card"
                style={{
                  borderColor: isActive ? 'var(--win-accent)' : undefined,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 16,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: 1, minWidth: 240 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {isActive && <CheckmarkCircle20Filled style={{ color: 'var(--win-accent)' }} />}
                    <span style={{ fontWeight: 600, fontSize: 15 }}>{src.name}</span>
                    <span className="win-source-tag">v{src.version}</span>
                    <span className={`win-source-tag ${src.status === 'ready' ? 'lx' : 'netease'}`}>
                      {src.status === 'ready' ? '就绪' : src.status === 'loading' ? '加载中' : '失败'}
                    </span>
                    {probingIds[src.id] ? (
                      <span className="win-source-tag local">探测中…</span>
                    ) : probeResults[src.id] ? (
                      <span
                        className="win-source-tag"
                        style={{
                          background: probeResults[src.id].reachable
                            ? 'rgba(16, 185, 129, 0.14)'
                            : 'rgba(239, 68, 68, 0.14)',
                          color: probeResults[src.id].reachable ? '#10b981' : '#ef4444',
                          borderColor: probeResults[src.id].reachable
                            ? 'rgba(16, 185, 129, 0.35)'
                            : 'rgba(239, 68, 68, 0.35)',
                        }}
                        title={probeResults[src.id].reason}
                      >
                        {probeResults[src.id].reachable
                          ? `可用 · ${probeResults[src.id].latencyMs}ms${probeResults[src.id].quality ? ` (${probeResults[src.id].quality})` : ''}`
                          : `不可用 · ${probeResults[src.id].reason}`}
                      </span>
                    ) : null}
                  </div>
                  {(src.error || src.author) && (
                    <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginTop: 4 }}>
                      {src.error || `${src.author} · ${src.description}`}
                    </div>
                  )}
                  {probeResults[src.id]?.verifiedQualities &&
                    probeResults[src.id].verifiedQualities!.length > 0 && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        {probeResults[src.id].verifiedQualities!.map((vq) => (
                          <span
                            key={vq.quality}
                            className="win-source-tag"
                            style={{
                              background: !vq.ok
                                ? 'rgba(148, 163, 184, 0.12)'
                                : vq.fakeLossless
                                  ? 'rgba(245, 158, 11, 0.16)'
                                  : 'rgba(16, 185, 129, 0.14)',
                              color: !vq.ok
                                ? 'var(--win-text-tertiary)'
                                : vq.fakeLossless
                                  ? '#d97706'
                                  : '#10b981',
                              textDecoration: vq.ok ? undefined : 'line-through',
                            }}
                            title={vq.reason || `${vq.quality} · ${vq.format} ${vq.sizeMB}MB · ${vq.latencyMs}ms`}
                          >
                            {vq.ok
                              ? `${vq.quality}${vq.fakeLossless ? `→${vq.format}(伪无损)` : ` · ${vq.format}`}${vq.sizeMB > 0 ? ` ${vq.sizeMB}MB` : ''}`
                              : `${vq.quality} 不可用`}
                          </span>
                        ))}
                      </div>
                    )}
                  {platforms.length > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {platforms.map(([code, cfg]) => (
                        <span key={code} className="win-source-tag local">
                          {PLATFORM_NAMES[code] || code} · {(cfg.qualitys || []).join('/')}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  {!isActive && (
                    <Button appearance="primary" size="small" onClick={() => handleSetActive(src.id)}>
                      启用
                    </Button>
                  )}
                  <Button
                    appearance="subtle"
                    size="small"
                    disabled={Boolean(probingIds[src.id])}
                    onClick={() => handleProbeOne(src.id, src.name)}
                  >
                    {probingIds[src.id] ? '探测中…' : '探测'}
                  </Button>
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<ArrowExportUp20Regular />}
                    title="导出 .js 脚本"
                    aria-label={`导出 ${src.name}`}
                    onClick={() => handleExportOne(src.id)}
                  />
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<ArrowSync20Regular />}
                    title="重新初始化"
                    onClick={async () => {
                      const res = await lxApi.reinitSource(src.id);
                      setLxState(res.activeId, res.sources);
                    }}
                  />
                  <Button
                    appearance="subtle"
                    size="small"
                    icon={<Delete20Regular />}
                    onClick={() => handleRemove(src.id)}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* LX Resolution Workbench */}
      <section>
        <div className="home-sec-head">
          <h2>音源解析试播</h2>
          {testTracks.length > 0 && (
            <Button
              appearance="subtle"
              size="small"
              icon={<Play20Filled />}
              onClick={() => audioEngine.playTrack(testTracks[0], testTracks)}
            >
              播放全部
            </Button>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
          <Dropdown
            style={{ width: 130 }}
            value={PLATFORM_NAMES[testPlatform] || testPlatform}
            selectedOptions={[testPlatform]}
            onOptionSelect={(_, d) => setTestPlatform(d.optionValue || 'wy')}
          >
            <Option value="wy">网易云 (wy)</Option>
            <Option value="tx">QQ 音乐 (tx)</Option>
            <Option value="kw">酷我 (kw)</Option>
            <Option value="kg">酷狗 (kg)</Option>
            <Option value="mg">咪咕 (mg)</Option>
          </Dropdown>
          <Input
            style={{ flex: 1, minWidth: 240, maxWidth: 420 }}
            contentBefore={<Search20Regular />}
            placeholder="搜歌并用当前 LX 音源解析播放…"
            value={testKeyword}
            onChange={(_, d) => setTestKeyword(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleLxSearch()}
          />
          <Button appearance="secondary" onClick={handleLxSearch} disabled={searching}>
            {searching ? '搜索中…' : '搜索'}
          </Button>
        </div>
        {testTracks.length > 0 && <TrackTable tracks={testTracks} />}
      </section>
    </div>
  );
};
