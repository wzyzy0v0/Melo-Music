import React, { useEffect, useState } from 'react';
import { Button, Dropdown, Input, Option } from '@fluentui/react-components';
import {
  Add16Regular,
  ArrowClockwise16Regular,
  ArrowLeft16Regular,
  Cloud20Regular,
  Delete16Regular,
  Folder20Regular,
  Play20Filled,
  PlugConnected16Regular,
  Search20Regular,
} from '@fluentui/react-icons';
import { cloudLibraryApi } from '../../services/api';
import { audioEngine } from '../../services/audioEngine';
import { usePlayerStore } from '../../store/playerStore';
import type { CloudServerInfo, Track } from '../../types/music';
import { TrackTable } from '../TrackTable';

export const CloudLibraryView: React.FC = () => {
  const cloudServers = usePlayerStore((s) => s.cloudServers);
  const setCloudServers = usePlayerStore((s) => s.setCloudServers);
  const showToast = usePlayerStore((s) => s.showToast);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  // Add / Edit server form
  const [formType, setFormType] = useState<'subsonic' | 'webdav'>('subsonic');
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formUser, setFormUser] = useState('');
  const [formPass, setFormPass] = useState('');
  const [formRoot, setFormRoot] = useState('/');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  // Browsing state
  const [relPath, setRelPath] = useState('');
  const [searchText, setSearchText] = useState('');
  const [loading, setLoading] = useState(false);
  const [dirs, setDirs] = useState<Array<{ name: string; path: string }>>([]);
  const [tracks, setTracks] = useState<Track[]>([]);

  const activeServer: CloudServerInfo | undefined =
    cloudServers.find((s) => s.id === selectedId) || cloudServers[0];

  const loadServers = async () => {
    try {
      const res = await cloudLibraryApi.listServers();
      setCloudServers(res.servers || []);
      if (!selectedId && res.servers?.length) {
        setSelectedId(res.servers[0].id);
      }
    } catch {}
  };

  useEffect(() => {
    loadServers();
  }, []);

  const browseServer = async (srvId: string, pathStr = '', q = '') => {
    setLoading(true);
    try {
      const res = await cloudLibraryApi.browse(srvId, pathStr, q);
      setDirs(res.dirs || []);
      setTracks(res.tracks || []);
      setRelPath(res.currentPath || '');
    } catch (err: any) {
      showToast(err?.message || '读取私有云曲库失败');
      setDirs([]);
      setTracks([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeServer) {
      setRelPath('');
      setSearchText('');
      browseServer(activeServer.id, '', '');
    } else {
      setDirs([]);
      setTracks([]);
    }
  }, [activeServer?.id]);

  const handleTestForm = async () => {
    if (!formUrl.trim()) {
      showToast('请先填写服务器地址');
      return;
    }
    setTesting(true);
    try {
      const res = await cloudLibraryApi.testConnection({
        type: formType,
        url: formUrl.trim(),
        username: formUser.trim(),
        password: formPass,
        rootPath: formRoot.trim() || '/',
      });
      showToast(res.message || '连接测试成功');
    } catch (err: any) {
      showToast(err?.message || '连接失败，请检查地址与账号密码');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveServer = async () => {
    if (!formUrl.trim()) {
      showToast('请填写服务器地址');
      return;
    }
    setSaving(true);
    try {
      const res = await cloudLibraryApi.saveServer({
        name: formName.trim() || (formType === 'subsonic' ? 'Navidrome / Subsonic' : 'WebDAV 音乐库'),
        type: formType,
        url: formUrl.trim(),
        username: formUser.trim(),
        password: formPass,
        rootPath: formRoot.trim() || '/',
      });
      setCloudServers(res.servers || []);
      setSelectedId(res.server.id);
      setShowAddForm(false);
      setFormName('');
      setFormUrl('');
      setFormUser('');
      setFormPass('');
      setFormRoot('/');
      showToast(`已添加私有云：${res.server.name}`);
    } catch (err: any) {
      showToast(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteServer = async (srv: CloudServerInfo) => {
    try {
      const res = await cloudLibraryApi.deleteServer(srv.id);
      setCloudServers(res.servers || []);
      if (selectedId === srv.id) {
        setSelectedId(res.servers?.[0]?.id || null);
      }
      showToast(`已移除服务器：${srv.name}`);
    } catch {
      showToast('移除失败');
    }
  };

  const parentPath = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';

  return (
    <div>
      <div className="win-view-head">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="win-page-title">私有云音乐库</h1>
            <span className="win-source-role-pill">补充音源 · NAS / WebDAV</span>
          </div>
          <p className="win-page-subtitle">连接 Navidrome / Subsonic 或 WebDAV，与本地与主音源统一播放</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button
            appearance="primary"
            icon={<Add16Regular />}
            onClick={() => setShowAddForm((v) => !v)}
          >
            {showAddForm ? '收起表单' : '添加服务器'}
          </Button>
          {activeServer && (
            <>
              <Button
                appearance="secondary"
                icon={<ArrowClockwise16Regular />}
                disabled={loading}
                onClick={() => browseServer(activeServer.id, relPath, searchText)}
              >
                {loading ? '刷新中…' : '刷新'}
              </Button>
              {tracks.length > 0 && (
                <Button
                  appearance="subtle"
                  icon={<Play20Filled />}
                  onClick={() => audioEngine.playTrack(tracks[0], tracks)}
                >
                  播放当前 ({tracks.length})
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {showAddForm && (
        <div className="win-card" style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 12 }}>
            挂载 Navidrome / OpenSubsonic 或 WebDAV（如 Alist / NAS）
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 10,
              marginBottom: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                协议类型
              </div>
              <Dropdown
                style={{ width: '100%' }}
                value={formType === 'subsonic' ? 'Navidrome / Subsonic' : 'WebDAV (Alist / NAS)'}
                selectedOptions={[formType]}
                onOptionSelect={(_, d) =>
                  setFormType((d.optionValue as 'subsonic' | 'webdav') || 'subsonic')
                }
              >
                <Option value="subsonic">Navidrome / Subsonic</Option>
                <Option value="webdav">WebDAV (Alist / NAS)</Option>
              </Dropdown>
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                显示名称
              </div>
              <Input
                style={{ width: '100%' }}
                placeholder={formType === 'subsonic' ? '例如：家里 Navidrome' : '例如：Alist 无损曲库'}
                value={formName}
                onChange={(_, d) => setFormName(d.value)}
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                服务器地址
              </div>
              <Input
                style={{ width: '100%' }}
                placeholder={
                  formType === 'subsonic' ? 'http://192.168.1.10:4533' : 'http://192.168.1.10:5244/dav'
                }
                value={formUrl}
                onChange={(_, d) => setFormUrl(d.value)}
              />
            </div>
            {formType === 'webdav' && (
              <div>
                <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                  音乐根目录路径
                </div>
                <Input
                  style={{ width: '100%' }}
                  placeholder="/Music"
                  value={formRoot}
                  onChange={(_, d) => setFormRoot(d.value)}
                />
              </div>
            )}
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                用户名
              </div>
              <Input
                style={{ width: '100%' }}
                placeholder="账号（无需认证可留空）"
                value={formUser}
                onChange={(_, d) => setFormUser(d.value)}
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--win-text-secondary)', marginBottom: 4 }}>
                密码
              </div>
              <Input
                type="password"
                style={{ width: '100%' }}
                placeholder="密码或访问令牌"
                value={formPass}
                onChange={(_, d) => setFormPass(d.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              appearance="secondary"
              icon={<PlugConnected16Regular />}
              disabled={testing}
              onClick={handleTestForm}
            >
              {testing ? '测试中…' : '测试连接'}
            </Button>
            <Button appearance="primary" disabled={saving} onClick={handleSaveServer}>
              {saving ? '保存中…' : '保存并挂载'}
            </Button>
          </div>
        </div>
      )}

      {cloudServers.length === 0 ? (
        <div className="win-card" style={{ textAlign: 'center', padding: '56px 24px' }}>
          <Cloud20Regular style={{ fontSize: 38, opacity: 0.45, marginBottom: 10 }} />
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>还没有挂载私有云音乐库</div>
          <div style={{ fontSize: 12.5, color: 'var(--win-text-secondary)', marginBottom: 16 }}>
            支持直连家里的 Navidrome、OpenSubsonic 服务器，或 Alist / NAS 的 WebDAV 无损目录
          </div>
          <Button appearance="primary" icon={<Add16Regular />} onClick={() => setShowAddForm(true)}>
            立即添加服务器
          </Button>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14, alignItems: 'center' }}>
            {cloudServers.map((srv) => (
              <div
                key={srv.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 10px',
                  borderRadius: 8,
                  border:
                    activeServer?.id === srv.id
                      ? '1px solid var(--win-accent)'
                      : '1px solid var(--win-stroke)',
                  background:
                    activeServer?.id === srv.id ? 'var(--win-nav-active)' : 'var(--win-card-bg)',
                  cursor: 'pointer',
                }}
                onClick={() => setSelectedId(srv.id)}
              >
                <Cloud20Regular style={{ width: 16, height: 16 }} />
                <span style={{ fontSize: 13, fontWeight: activeServer?.id === srv.id ? 600 : 400 }}>
                  {srv.name}
                </span>
                <span style={{ fontSize: 10.5, opacity: 0.65 }}>
                  {srv.type === 'subsonic' ? 'Subsonic' : 'WebDAV'}
                </span>
                <button
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--win-text-secondary)',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    padding: 2,
                  }}
                  title="删除服务器"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteServer(srv);
                  }}
                >
                  <Delete16Regular />
                </button>
              </div>
            ))}
          </div>

          {activeServer && (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
                {activeServer.type === 'webdav' && relPath && (
                  <Button
                    appearance="secondary"
                    size="small"
                    icon={<ArrowLeft16Regular />}
                    onClick={() => browseServer(activeServer.id, parentPath, '')}
                  >
                    返回上级
                  </Button>
                )}
                {activeServer.type === 'webdav' && (
                  <span style={{ fontSize: 12.5, color: 'var(--win-text-secondary)' }}>
                    当前目录：/{relPath}
                  </span>
                )}
                <div style={{ marginLeft: 'auto', minWidth: 260 }}>
                  <Input
                    style={{ width: '100%' }}
                    size="small"
                    contentBefore={<Search20Regular />}
                    placeholder={
                      activeServer.type === 'subsonic'
                        ? '搜索服务器曲库，按回车确认…'
                        : '筛选当前目录歌曲…'
                    }
                    value={searchText}
                    onChange={(_, d) => setSearchText(d.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        browseServer(activeServer.id, relPath, searchText);
                      }
                    }}
                  />
                </div>
              </div>

              {dirs.length > 0 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                    gap: 10,
                    marginBottom: 14,
                  }}
                >
                  {dirs.map((dir) => (
                    <button
                      key={dir.path}
                      type="button"
                      className="win-card"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '10px 12px',
                        cursor: 'pointer',
                        textAlign: 'left',
                        color: 'var(--win-text-primary)',
                        fontFamily: 'inherit',
                      }}
                      onClick={() => browseServer(activeServer.id, dir.path, '')}
                    >
                      <Folder20Regular style={{ flexShrink: 0, color: 'var(--win-accent)' }} />
                      <span className="win-ellipsis" style={{ fontSize: 13, fontWeight: 500 }}>
                        {dir.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <TrackTable
                tracks={tracks}
                emptyText={
                  loading
                    ? '正在加载私有云曲库…'
                    : dirs.length > 0
                    ? '当前目录暂无音频文件，请点进上方文件夹浏览'
                    : '未获取到歌曲'
                }
              />
            </>
          )}
        </>
      )}
    </div>
  );
};
