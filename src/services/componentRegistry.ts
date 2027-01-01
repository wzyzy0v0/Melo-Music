/**
 * Melo Pulse Component SDK & Unified Extension Registry
 * -----------------------------------------------------
 * Provides a single contract for both built-in optional components and third-party
 * external components imported via `melo-component.json`:
 * - Declarative `contributes` (settings schema & command palette commands)
 * - Scoped `permissions` enforced at runtime by `componentRuntime.ts`
 * - Zero-code `webhooks` & domain-allowlisted `network:fetch`
 * - Optional `entryScript` lifecycle (`activate(ctx)` / `deactivate()`)
 */

export const MELO_COMPONENT_SDK_CODENAME = 'pulse';
export const MELO_COMPONENT_API_VERSION = 1;
const SUPPORTED_SDK_CODENAMES = new Set(['pulse']);

export type MeloComponentCategory = 'lyrics' | 'ai' | 'audio' | 'integration' | 'other';

export type MeloComponentPermission =
  | 'playback:read'
  | 'playback:control'
  | 'queue:read'
  | 'queue:write'
  | 'library:read'
  | 'library:write'
  | 'lyrics:read'
  | 'lyrics:write'
  | 'audio:features'
  | 'audio:transition'
  | 'audio:dsp'
  | 'storage'
  | 'network:webhook'
  | 'network:fetch'
  | 'ui:commands'
  | 'ui:menus'
  | 'ui:customize';

export interface MeloPermissionMeta {
  label: string;
  scope: string;
  risk: 'normal' | 'sensitive' | 'high';
}

export const PERMISSION_META: Record<MeloComponentPermission, MeloPermissionMeta> = {
  'playback:read': { label: '读取播放状态', scope: '当前曲目、进度、音量与播放模式', risk: 'normal' },
  'playback:control': { label: '控制播放', scope: '切歌、暂停、跳转、音量、倍速与定时', risk: 'sensitive' },
  'queue:read': { label: '读取播放队列', scope: '读取当前待播列表', risk: 'normal' },
  'queue:write': { label: '修改播放队列', scope: '排序、移除或触发 FlowRank 重排', risk: 'sensitive' },
  'library:read': { label: '读取曲库与听歌统计', scope: '本地曲库、歌单、最近播放、红心与听歌时长', risk: 'high' },
  'library:write': { label: '修改喜欢状态', scope: '切换歌曲红心喜欢状态', risk: 'normal' },
  'lyrics:read': { label: '读取歌词', scope: '当前歌词行与完整歌词时间轴', risk: 'normal' },
  'lyrics:write': { label: '调整歌词偏移', scope: '写入单曲歌词时间偏移', risk: 'normal' },
  'audio:features': { label: '读取音频特征', scope: '频谱、封面主题色、引擎状态与过渡配置', risk: 'normal' },
  'audio:transition': { label: '控制智能过渡与维度', scope: '切换过渡模式、FlowMix 档位与随机维度', risk: 'sensitive' },
  'audio:dsp': { label: '控制均衡器与声场', scope: '修改 10 段 EQ 增益与耳机空间声场', risk: 'sensitive' },
  storage: { label: '组件独立存储', scope: '仅限本组件隔离的键值持久化空间', risk: 'normal' },
  'network:webhook': { label: '事件 Webhook 推送', scope: '向指定地址单向推送播放事件', risk: 'high' },
  'network:fetch': { label: '白名单网络请求', scope: '仅限声明的域名（20 次/分，响应 ≤ 2 MB）', risk: 'high' },
  'ui:commands': { label: '注册命令与提示', scope: '注册命令、弹窗提示与页面跳转', risk: 'normal' },
  'ui:menus': { label: '扩展歌曲右键菜单', scope: '向歌曲右键菜单追加自定义动作', risk: 'normal' },
  'ui:customize': { label: '定制外观与主题色', scope: '切换深浅色、材质与白名单 CSS 变量', risk: 'sensitive' },
};

export type MeloComponentEventName =
  | 'track:change'
  | 'playback:state'
  | 'time:tick'
  | 'queue:change'
  | 'lyric:line'
  | 'accent:change'
  | 'like:change'
  | 'volume:change'
  | 'theme:change';

export interface MeloSettingSchema {
  key: string;
  title: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  default?: string | number | boolean;
  description?: string;
  options?: string[];
  secret?: boolean;
}

export interface MeloCommandSchema {
  id: string;
  title: string;
  description?: string;
}

export interface MeloWebhookRule {
  event: MeloComponentEventName;
  url: string;
  headers?: Record<string, string>;
  throttleMs?: number;
}

export interface MeloComponentContributes {
  settings?: MeloSettingSchema[];
  commands?: MeloCommandSchema[];
}

export interface MeloComponentManifest {
  sdk?: string;
  apiVersion: number;
  id: string;
  name: string;
  version: string;
  author: string;
  category: MeloComponentCategory;
  description: string;
  kind: 'builtin' | 'external';
  sizeLabel?: string;
  defaultEnabled?: boolean;
  requiresDownload?: boolean;
  minAppVersion?: string;
  permissions: MeloComponentPermission[];
  allowedDomains?: string[];
  homepage?: string;
  contributes?: MeloComponentContributes;
  webhooks?: MeloWebhookRule[];
  entryScript?: string;
}

export interface InstalledExternalComponent extends MeloComponentManifest {
  kind: 'external';
  enabled: boolean;
  installedAt: number;
}

const EXTERNAL_COMPONENTS_STORAGE_KEY = 'melo_external_components_v1';
const EXTERNAL_SETTINGS_PREFIX = 'melo_ext_settings:';

export const BUILTIN_COMPONENTS: MeloComponentManifest[] = [
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.netease-source',
    name: '网易云音乐',
    version: '2.2.0',
    author: 'Melo',
    category: 'integration',
    description: '账号登录、同步歌单、每日推荐、私人漫游与音乐云盘',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read', 'queue:read', 'queue:write', 'library:read', 'library:write'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.lx-source',
    name: 'LX 自定义音源',
    version: '2.2.0',
    author: 'Melo',
    category: 'integration',
    description: '导入自定义音源脚本，支持多平台搜索与无损换源',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read', 'queue:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.desktop-lyrics',
    name: '状态栏与桌面歌词',
    version: '2.2.0',
    author: 'Melo',
    category: 'lyrics',
    description: '任务栏与桌面逐字歌词浮窗',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read', 'lyrics:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.clap-fingerprint',
    name: '智能风格分析（CLAP）',
    version: '1.0.0',
    author: 'Melo',
    category: 'ai',
    description: '提取 512 维音频指纹，增强队列顺滑排序与维度推荐',
    kind: 'builtin',
    sizeLabel: '约 125 MB',
    defaultEnabled: false,
    requiresDownload: true,
    permissions: ['audio:features', 'queue:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.automix-ultra',
    name: '智能过渡 Ultra',
    version: '1.0.0',
    author: 'Melo',
    category: 'audio',
    description: 'AI 4 轨音轨分离与重拍检测，用于 Ultra 档位过渡',
    kind: 'builtin',
    sizeLabel: '按需下载',
    defaultEnabled: false,
    requiresDownload: true,
    permissions: ['audio:features', 'playback:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.discord-rpc',
    name: 'Discord 状态同步',
    version: '2.2.0',
    author: 'Melo',
    category: 'integration',
    description: '在 Discord 个人状态实时展示当前播放曲目',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.scrobbler-sync',
    name: '第三方听歌足迹同步',
    version: '2.2.0',
    author: 'Melo',
    category: 'integration',
    description: '同步播放记录到 Last.fm 与 ListenBrainz',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.lan-remote',
    name: '局域网遥控器',
    version: '2.2.0',
    author: 'Melo',
    category: 'integration',
    description: '局域网内用手机浏览器扫码切歌与调音量',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read', 'playback:control', 'queue:read', 'queue:write'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.autoeq-spatial',
    name: 'AutoEQ 耳机补偿与声场',
    version: '1.0.0',
    author: 'Melo',
    category: 'audio',
    description: '按耳机型号一键应用 10 段频响校准曲线与空间声场',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['audio:features', 'audio:dsp'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.spectrum-widget',
    name: '频谱氛围屏',
    version: '1.0.0',
    author: 'Melo',
    category: 'audio',
    description: '64 频段实时频谱全屏律动与氛围时钟',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read', 'audio:features', 'lyrics:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.ai-radio',
    name: 'AI 氛围电台',
    version: '1.0.0',
    author: 'Melo',
    category: 'ai',
    description: '按时段与心情场景一键编排顺滑播放队列',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:control', 'queue:write', 'library:read'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.local-scraper',
    name: '本地曲库批量刮削',
    version: '1.0.0',
    author: 'Melo',
    category: 'ai',
    description: '批量识别补全缺失封面、专辑与规范歌名的本地曲目',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['library:read', 'library:write'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.cloud-sync',
    name: '多端云同步',
    version: '1.0.0',
    author: 'Melo',
    category: 'integration',
    description: '通过 WebDAV 或 GitHub Gist 双向同步歌单、喜欢与听歌统计',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['library:read', 'library:write', 'network:fetch'],
  },
  {
    sdk: MELO_COMPONENT_SDK_CODENAME,
    apiVersion: MELO_COMPONENT_API_VERSION,
    id: 'melo.ambient-lighting',
    name: '智能灯光律动',
    version: '1.0.0',
    author: 'Melo',
    category: 'integration',
    description: '支持 Yeelight 局域网直连、OpenRGB 外设与 Home Assistant 米家联动',
    kind: 'builtin',
    sizeLabel: '内置',
    defaultEnabled: false,
    requiresDownload: false,
    permissions: ['playback:read', 'audio:features'],
  },
];

const VALID_CATEGORIES = new Set<MeloComponentCategory>([
  'lyrics',
  'ai',
  'audio',
  'integration',
  'other',
]);

const VALID_PERMISSIONS = new Set<MeloComponentPermission>([
  'playback:read',
  'playback:control',
  'queue:read',
  'queue:write',
  'library:read',
  'library:write',
  'lyrics:read',
  'lyrics:write',
  'audio:features',
  'audio:transition',
  'audio:dsp',
  'storage',
  'network:webhook',
  'network:fetch',
  'ui:commands',
  'ui:menus',
  'ui:customize',
]);

const VALID_EVENTS = new Set<MeloComponentEventName>([
  'track:change',
  'playback:state',
  'time:tick',
  'queue:change',
  'lyric:line',
  'accent:change',
  'like:change',
  'volume:change',
  'theme:change',
]);

const VALID_SETTING_TYPES = new Set<MeloSettingSchema['type']>([
  'string',
  'number',
  'boolean',
  'select',
]);

function isSafeWebhookUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^\{\{settings\.[a-z0-9_.-]+\}\}/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateExternalManifest(raw: unknown): MeloComponentManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('组件清单格式无效，需为 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;
  const sdk = String(obj.sdk || MELO_COMPONENT_SDK_CODENAME).trim().toLowerCase();
  if (!SUPPORTED_SDK_CODENAMES.has(sdk)) {
    throw new Error(`不支持的组件接口代号：${sdk}（当前支持 ${MELO_COMPONENT_SDK_CODENAME}）`);
  }
  const apiVersion = Number(obj.apiVersion ?? MELO_COMPONENT_API_VERSION);
  if (apiVersion !== MELO_COMPONENT_API_VERSION) {
    throw new Error(`不支持的组件接口代号版本：${apiVersion}`);
  }
  const id = String(obj.id || '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/i.test(id)) {
    throw new Error('组件 id 格式不合法（3~64 位字母、数字、点、横线或下划线）');
  }
  if (BUILTIN_COMPONENTS.some((c) => c.id === id)) {
    throw new Error(`组件 id 与内置组件冲突：${id}`);
  }
  const name = String(obj.name || '').trim();
  if (!name) throw new Error('缺少组件名称 (name)');
  const version = String(obj.version || '1.0.0').trim();
  const author = String(obj.author || '第三方开发者').trim();
  const description = String(obj.description || '').trim();
  const rawCat = String(obj.category || 'other') as MeloComponentCategory;
  const category: MeloComponentCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : 'other';
  const permsRaw = Array.isArray(obj.permissions) ? obj.permissions : [];
  const permissions = Array.from(
    new Set(
      permsRaw
        .map((p) => String(p) as MeloComponentPermission)
        .filter((p) => VALID_PERMISSIONS.has(p))
    )
  );

  // Optional domain allowlist for `network:fetch`
  let allowedDomains: string[] | undefined;
  if (Array.isArray(obj.allowedDomains)) {
    const cleaned = Array.from(
      new Set(
        obj.allowedDomains
          .map((d) => String(d || '').trim().toLowerCase())
          .filter((d) => /^[a-z0-9.*:-]{2,128}$/.test(d))
      )
    ).slice(0, 24);
    if (cleaned.length > 0) allowedDomains = cleaned;
  }

  // Optional contributes
  let contributes: MeloComponentContributes | undefined;
  if (obj.contributes && typeof obj.contributes === 'object') {
    const cObj = obj.contributes as Record<string, unknown>;
    const settings: MeloSettingSchema[] = [];
    if (Array.isArray(cObj.settings)) {
      for (const item of cObj.settings.slice(0, 24)) {
        if (!item || typeof item !== 'object') continue;
        const s = item as Record<string, unknown>;
        const key = String(s.key || '').trim();
        const title = String(s.title || '').trim();
        const type = String(s.type || 'string') as MeloSettingSchema['type'];
        if (!/^[a-z0-9_.-]{1,40}$/i.test(key) || !title || !VALID_SETTING_TYPES.has(type)) {
          continue;
        }
        settings.push({
          key,
          title: title.slice(0, 48),
          type,
          default:
            typeof s.default === 'string' ||
            typeof s.default === 'number' ||
            typeof s.default === 'boolean'
              ? s.default
              : undefined,
          description:
            typeof s.description === 'string' ? s.description.trim().slice(0, 120) : undefined,
          options: Array.isArray(s.options)
            ? s.options.map((o) => String(o).slice(0, 48)).slice(0, 20)
            : undefined,
          secret: Boolean(s.secret),
        });
      }
    }

    const commands: MeloCommandSchema[] = [];
    if (Array.isArray(cObj.commands)) {
      for (const item of cObj.commands.slice(0, 16)) {
        if (!item || typeof item !== 'object') continue;
        const cmd = item as Record<string, unknown>;
        const cid = String(cmd.id || '').trim();
        const title = String(cmd.title || '').trim();
        if (!/^[a-z0-9._-]{1,48}$/i.test(cid) || !title) continue;
        commands.push({
          id: cid,
          title: title.slice(0, 48),
          description:
            typeof cmd.description === 'string' ? cmd.description.trim().slice(0, 100) : undefined,
        });
      }
    }

    if (settings.length > 0 || commands.length > 0) {
      contributes = {
        ...(settings.length > 0 ? { settings } : {}),
        ...(commands.length > 0 ? { commands } : {}),
      };
    }
  }

  // Optional webhooks
  let webhooks: MeloWebhookRule[] | undefined;
  if (Array.isArray(obj.webhooks)) {
    const validHooks: MeloWebhookRule[] = [];
    for (const item of obj.webhooks.slice(0, 8)) {
      if (!item || typeof item !== 'object') continue;
      const w = item as Record<string, unknown>;
      const event = String(w.event || '') as MeloComponentEventName;
      const url = String(w.url || '').trim();
      if (!VALID_EVENTS.has(event)) {
        throw new Error(`Webhook 事件类型无效：${event}`);
      }
      if (!isSafeWebhookUrl(url)) {
        throw new Error(`Webhook 地址仅支持 http/https 或设置模板：${url}`);
      }
      let headers: Record<string, string> | undefined;
      if (w.headers && typeof w.headers === 'object') {
        headers = {};
        for (const [k, v] of Object.entries(w.headers as Record<string, unknown>)) {
          if (k.trim()) headers[k.trim().slice(0, 64)] = String(v ?? '').slice(0, 256);
        }
      }
      validHooks.push({
        event,
        url,
        headers,
        throttleMs: Math.max(100, Math.min(60000, Number(w.throttleMs ?? 500) || 500)),
      });
    }
    if (validHooks.length > 0) {
      webhooks = validHooks;
    }
  }

  const entryScript =
    typeof obj.entryScript === 'string' && obj.entryScript.trim()
      ? obj.entryScript.slice(0, 65536)
      : undefined;

  return {
    sdk,
    apiVersion,
    id,
    name: name.slice(0, 48),
    version: version.slice(0, 24),
    author: author.slice(0, 40),
    category,
    description: description.slice(0, 120),
    kind: 'external',
    sizeLabel: typeof obj.sizeLabel === 'string' ? obj.sizeLabel.slice(0, 24) : '外部扩展',
    defaultEnabled: false,
    requiresDownload: false,
    minAppVersion:
      typeof obj.minAppVersion === 'string' ? obj.minAppVersion.trim().slice(0, 24) : undefined,
    permissions,
    allowedDomains,
    homepage: typeof obj.homepage === 'string' ? obj.homepage.trim() : undefined,
    contributes,
    webhooks,
    entryScript,
  };
}

export function loadExternalComponents(): InstalledExternalComponent[] {
  try {
    const raw = localStorage.getItem(EXTERNAL_COMPONENTS_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string');
  } catch {
    return [];
  }
}

export function saveExternalComponents(list: InstalledExternalComponent[]): void {
  try {
    localStorage.setItem(EXTERNAL_COMPONENTS_STORAGE_KEY, JSON.stringify(list));
  } catch {}
}

export function getComponentSettings(
  componentId: string,
  schema?: MeloSettingSchema[]
): Record<string, string | number | boolean> {
  const defaults: Record<string, string | number | boolean> = {};
  if (schema) {
    for (const s of schema) {
      if (s.default !== undefined) defaults[s.key] = s.default;
      else if (s.type === 'boolean') defaults[s.key] = false;
      else if (s.type === 'number') defaults[s.key] = 0;
      else defaults[s.key] = '';
    }
  }
  try {
    const raw = localStorage.getItem(EXTERNAL_SETTINGS_PREFIX + componentId);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...defaults, ...parsed };
    }
  } catch {}
  return defaults;
}

export function setComponentSettings(
  componentId: string,
  patch: Record<string, string | number | boolean>
): Record<string, string | number | boolean> {
  const next = { ...getComponentSettings(componentId), ...patch };
  try {
    localStorage.setItem(EXTERNAL_SETTINGS_PREFIX + componentId, JSON.stringify(next));
  } catch {}
  return next;
}

export function parseExternalManifestFromJson(jsonText: string): MeloComponentManifest {
  const parsed = JSON.parse(jsonText);
  return validateExternalManifest(parsed);
}

export function installExternalComponent(manifest: MeloComponentManifest): InstalledExternalComponent {
  const existing = loadExternalComponents();
  const prev = existing.find((c) => c.id === manifest.id);
  const item: InstalledExternalComponent = {
    ...manifest,
    kind: 'external',
    enabled: prev ? prev.enabled : false,
    installedAt: Date.now(),
  };
  const next = [item, ...existing.filter((c) => c.id !== item.id)];
  saveExternalComponents(next);
  return item;
}

export function installExternalComponentFromJson(jsonText: string): InstalledExternalComponent {
  return installExternalComponent(parseExternalManifestFromJson(jsonText));
}

export function toggleExternalComponent(id: string, enabled: boolean): InstalledExternalComponent[] {
  const next = loadExternalComponents().map((c) => (c.id === id ? { ...c, enabled } : c));
  saveExternalComponents(next);
  return next;
}

export function removeExternalComponent(id: string): InstalledExternalComponent[] {
  const next = loadExternalComponents().filter((c) => c.id !== id);
  saveExternalComponents(next);
  try {
    localStorage.removeItem(EXTERNAL_SETTINGS_PREFIX + id);
    localStorage.removeItem(`melo_ext_kv:${id}`);
  } catch {}
  return next;
}
