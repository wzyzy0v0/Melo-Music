# Melo Pulse — 组件扩展开发文档

- 在线文档站：<https://wiki.wzy0v0.fun/>
- 项目仓库：<https://github.com/wzyzy0v0/Melo-Music>
- TypeScript 类型声明：[docs/melo-sdk.d.ts](./melo-sdk.d.ts)
- 开源协议：GNU AGPL-3.0

---

## 目录

1. [架构概览](#1-架构概览)
2. [3 分钟快速开始](#2-3-分钟快速开始)
3. [组件清单规范（melo-component.json）](#3-组件清单规范melo-componentjson)
4. [权限体系（17 项）](#4-权限体系17-项)
5. [运行时 API 参考（MeloPluginContext）](#5-运行时-api-参考meloplugincontext)
6. [事件总线与载荷格式（9 项）](#6-事件总线与载荷格式9-项)
7. [免代码 Webhook 指南](#7-免代码-webhook-指南)
8. [生命周期与资源回收](#8-生命周期与资源回收)
9. [完整实战示例](#9-完整实战示例)
10. [内置可选组件一览（14 项）](#10-内置可选组件一览14-项)
11. [常见问题与排查](#11-常见问题与排查)

---

## 1. 架构概览

Melo 的「设置 → 组件库」采用代号为 **Pulse** 的统一组件扩展接口，内置可选组件与第三方外部组件共用同一套注册、权限声明与启停机制：

- **声明式清单**：单个 `melo-component.json` 即可声明元信息、配置表单（`contributes.settings`）、命令面板动作（`contributes.commands`）、事件 Webhook（`webhooks`）与脚本入口（`entryScript`）。
- **最小权限裁剪**：运行时 `MeloComponentRuntime` 严格按照清单中的 `permissions` 动态构造 `ctx` 对象；未声明权限的命名空间和方法不会注入。
- **自动回收机制**：通过 `ctx.on`、`ctx.settings.onChange`、`ctx.ui.registerCommand`、`ctx.ui.registerTrackMenuItem`、`ctx.ui.setCssVars` 创建的资源会自动加入 `ctx.subscriptions`，在关闭或卸载组件时统一释放。
- **界面零污染**：新导入的外部组件默认关闭；未开启的组件不会在常规设置、命令面板或歌曲右键菜单中出现。

---

## 2. 3 分钟快速开始

1. 新建文件 `melo-component.json`，写入清单内容（可参考下方实战示例）。
2. 打开 Melo 客户端，进入 **设置 → 组件库 → 导入外部组件**，选择该 JSON 文件。
3. 在「外部扩展组件」列表中打开组件开关即可激活；状态胶囊显示 `运行中` 即代表加载成功，若脚本抛错会在卡片标题旁直接显示错误信息。
4. 开发调试时修改 JSON 后直接重新导入同 `id` 文件，会自动覆盖更新并热重载，保留已配置的开关和表单值。

---

## 3. 组件清单规范（`melo-component.json`）

### 3.1 顶层字段

| 字段 | 类型 | 必填 | 默认值 | 校验规则与说明 |
| --- | --- | --- | --- | --- |
| `sdk` | `string` | 是 | `"pulse"` | 固定为 `"pulse"` |
| `id` | `string` | 是 | - | 正则 `^[a-z0-9][a-z0-9._-]{2,63}$/i`，建议反向域名；禁止与内置 `melo.*` 冲突 |
| `name` | `string` | 是 | - | 组件显示名称，非空，上限 48 字符 |
| `version` | `string` | 否 | `"1.0.0"` | 语义化版本号，上限 24 字符 |
| `author` | `string` | 否 | `"第三方开发者"` | 作者或组织名，上限 40 字符 |
| `category` | `string` | 否 | `"other"` | `lyrics` / `ai` / `audio` / `integration` / `other` |
| `description` | `string` | 否 | `""` | 简短描述，上限 120 字符 |
| `sizeLabel` | `string` | 否 | `"外部扩展"` | 体积或来源标签，上限 24 字符 |
| `minAppVersion` | `string` | 否 | - | 最低客户端版本要求（如 `"2.2.0"`） |
| `permissions` | `string[]` | 否 | `[]` | 声明所需权限列表，非法项自动过滤并去重 |
| `allowedDomains` | `string[]` | 否 | `[]` | `network:fetch` 允许访问的域名白名单，最多 24 项，支持精确域名、带端口主机或通配符 `*.example.com` |
| `homepage` | `string` | 否 | - | 项目主页或仓库地址 |
| `contributes` | `object` | 否 | - | 声明式设置表单（`settings`）与命令面板动作（`commands`） |
| `webhooks` | `MeloWebhookRule[]` | 否 | - | 免代码事件 HTTP POST 推送规则，最多 8 条 |
| `entryScript` | `string` | 否 | - | 内联 JS 代码（上限 64 KB），在严格模式下执行，接收 `(ctx, exports)` |

### 3.2 `contributes.settings`（最多 24 项）

组件启用后，会在组件库卡片下方自动生成对应的原生设置表单，修改即刻持久化并触发 `ctx.settings.onChange`。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `key` | `string` | 是 | 配置键名，正则 `^[a-z0-9_.-]{1,40}$/i` |
| `title` | `string` | 是 | 显示标题，上限 48 字符 |
| `type` | `string` | 是 | `string` / `number` / `boolean` / `select` |
| `default` | `string \| number \| boolean` | 否 | 默认值 |
| `description` | `string` | 否 | 简短辅助说明，上限 120 字符 |
| `options` | `string[]` | 否 | 当 `type === "select"` 时的下拉选项列表（最多 20 项） |
| `secret` | `boolean` | 否 | 设为 `true` 时以密码框显示（适用于 Token / API Key） |

### 3.3 `contributes.commands`（最多 16 项）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 是 | 命令标识，正则 `^[a-z0-9._-]{1,48}$/i`，需与 `ctx.ui.registerCommand(id, fn)` 对应 |
| `title` | `string` | 是 | 在 `Ctrl+K` 命令面板中显示的标题，上限 48 字符 |
| `description` | `string` | 否 | 命令副标题，上限 100 字符 |

---

## 4. 权限体系（17 项）

| 权限标识 | 解锁的 API / 能力 | 解锁的事件 |
| --- | --- | --- |
| `playback:read` | `ctx.playback.getState()` | `track:change`、`playback:state`、`time:tick`、`volume:change` |
| `playback:control` | `play`、`pause`、`togglePlay`、`next`、`previous`、`seek`、`setVolume`、`setPlayMode`、`setRate`、`setSleepTimer` | - |
| `queue:read` | `ctx.queue.getQueue()` | `queue:change` |
| `queue:write` | `playIndex`、`removeAt`、`reorder`、`optimizeFlowRank` | - |
| `library:read` | `getLocalTracks`、`getPlaylists`、`getRecentTracks`、`isLiked`、`getListeningStats`（导入时标红提示） | `like:change` |
| `library:write` | `ctx.library.toggleLike(trackId?)` | - |
| `lyrics:read` | `getCurrentLine`、`getLines`、`getOffset` | `lyric:line` |
| `lyrics:write` | `ctx.lyrics.setOffset(trackId, offsetMs)` | - |
| `audio:features` | `getSpectrum`、`getAccentColor`、`getEngineStatus`、`getTransition`、`getSmartShuffleDims` | `accent:change` |
| `audio:transition` | `setTransition`（FlowMix 档位与衔接秒数）、`setSmartShuffleDims` | - |
| `audio:dsp` | `setEq`（10 段均衡器）、`setCrossfeed`（空间声场） | - |
| `storage` | `ctx.storage`（`get`、`set`、`remove`、`clear`） | - |
| `network:webhook` | 启用清单中声明的 `webhooks` 推送规则（导入时标红提示目标地址） | 对应事件 |
| `network:fetch` | `ctx.network.fetch(url, init?)`（仅放行 `allowedDomains` 白名单 HTTPS，20 次/分、请求 ≤ 256 KB、响应 ≤ 2 MB） | - |
| `ui:commands` | `ctx.ui.registerCommand`、`showToast`、`navigate`、`getTheme` | `theme:change` |
| `ui:menus` | `ctx.ui.registerTrackMenuItem`（向歌曲右键菜单注入动作） | - |
| `ui:customize` | `ctx.ui.setTheme`、`setCssVars`（仅允许白名单设计 Token，不开放任意 CSS 注入） | - |

---

## 5. 运行时 API 参考（`MeloPluginContext`）

完整 TypeScript 定义见 [docs/melo-sdk.d.ts](./melo-sdk.d.ts)。

### 5.1 基础属性与配置（无需额外权限）

- `ctx.sdk: string` — 当前接口代号（`"pulse"`）
- `ctx.manifest: Readonly<MeloComponentManifest>` — 只读组件清单
- `ctx.subscriptions: MeloDisposable[]` — 组件停用时统一调用 `.dispose()` 的资源队列
- `ctx.settings.get<T>(key: string): T | undefined` — 读取某项设置值（含默认值）
- `ctx.settings.getAll(): Record<string, string | number | boolean>` — 读取全部设置值
- `ctx.settings.onChange(cb): MeloDisposable` — 监听用户在组件库修改配置

### 5.2 独立存储 `ctx.storage`（需 `storage`）

数据按组件 ID 隔离保存在本地键 `melo_ext_kv:<componentId>` 中，卸载组件时自动清除。

- `get<T>(key: string): T | undefined`
- `set(key: string, value: unknown): void`
- `remove(key: string): void`
- `clear(): void`

### 5.3 播放控制 `ctx.playback`

- **需 `playback:read`**：
  - `getState(): MeloPlaybackSnapshot` — 返回 `{ track, isPlaying, currentTimeMs, durationMs, volume, playMode, playbackRate }`
- **需 `playback:control`**：
  - `play(): void` / `pause(): void` / `togglePlay(): void`
  - `next(): void` / `previous(): void`
  - `seek(ms: number): void`
  - `setVolume(vol: number): void`（自动限幅 `0..1`）
  - `setPlayMode(mode: 'sequence' | 'loop' | 'single' | 'shuffle'): void`
  - `setRate(rate: number, preservePitch?: boolean): void`（自动限幅 `0.5..2.0`）
  - `setSleepTimer(minutes: number | null): void`（传 `null` 取消定时）

### 5.4 播放队列 `ctx.queue`

- **需 `queue:read`**：
  - `getQueue(): MeloTrackSnapshot[]`
- **需 `queue:write`**：
  - `playIndex(index: number): void` — 立即播放队列第 `index` 首
  - `removeAt(index: number): void` — 移除队列第 `index` 首
  - `reorder(fromIndex: number, toIndex: number): void` — 移动队列曲目顺序
  - `optimizeFlowRank(): Promise<void>` — 调用内置 FlowRank 引擎按顺滑度重排后续待播队列

### 5.5 曲库与统计 `ctx.library`

- **需 `library:read`**：
  - `getLocalTracks(): MeloTrackSnapshot[]` — 本地曲库列表
  - `getPlaylists(): MeloPlaylistSnapshot[]` — 本地跨源歌单与已同步歌单摘要
  - `getRecentTracks(): MeloTrackSnapshot[]` — 最近播放列表
  - `isLiked(trackId: string): boolean` — 查询是否已红心收藏
  - `getListeningStats(): { totalPlays: number; totalSec: number }` — 累计听歌次数与时长
- **需 `library:write`**：
  - `toggleLike(trackId?: string): void` — 切换指定曲目或当前曲目的红心状态

### 5.6 歌词 `ctx.lyrics`

- **需 `lyrics:read`**：
  - `getCurrentLine(): MeloLyricLineSnapshot | null` — 当前时间点对应歌词行与译文
  - `getLines(): MeloLyricLineSnapshot[]` — 当前曲目完整歌词时间轴
  - `getOffset(trackId: string): number` — 读取单曲歌词时间轴微调偏移（毫秒）
- **需 `lyrics:write`**：
  - `setOffset(trackId: string, offsetMs: number): void` — 写入单曲歌词时间轴偏移

### 5.7 音频、DSP 与智能过渡 `ctx.audio`

- **需 `audio:features`**：
  - `getSpectrum(): number[]` — 返回 64 频段实时频谱数组（每项 `0..255`）
  - `getAccentColor(): string` — 当前界面强调色十六进制值（如 `"#0067C0"`）
  - `getEngineStatus(): MeloEngineStatusSnapshot | null` — 返回 `{ sampleRateHz, sourceSampleRateHz, channels, mode, deviceName }`
  - `getTransition(): MeloTransitionConfig` — 返回 `{ mode, flowMixProfile, crossfadeSeconds, expressive }`
  - `getSmartShuffleDims(): { familiarity: number; styleJump: number }` — 当前 2D 智能随机坐标（`-1..1`）
- **需 `audio:transition`**：
  - `setTransition(patch: Partial<MeloTransitionConfig>): void` — 修改过渡模式（`off | crossfade | smart`）、FlowMix 档位（`lite | pro | ultra`）、衔接秒数（`1..12`）与表现模式
  - `setSmartShuffleDims(patch: { familiarity?: number; styleJump?: number }): void` — 调节智能随机维度坐标
- **需 `audio:dsp`**：
  - `setEq(enabled: boolean, gains: number[]): void` — 控制 10 段均衡器（频点 `31 / 62 / 125 / 250 / 500 / 1k / 2k / 4k / 8k / 16k Hz`，每段自动限幅 `-12..+12 dB`）
  - `setCrossfeed(mode: 'off' | 'gentle' | 'standard' | 'spatial'): void` — 切换耳机声场模式

### 5.8 白名单网络请求 `ctx.network`（需 `network:fetch`）

- `fetch(url: string, init?: RequestInit): Promise<Response>`
  - 仅允许 `https://`（本地调试允许 `http://127.0.0.1` / `http://localhost`），且目标主机必须匹配清单 `allowedDomains` 中的某条规则（支持 `api.example.com`、`127.0.0.1:9000`、`*.musicbrainz.org`）。
  - 强制内置限流与体积上限：每组件每分钟最多 **20 次**请求、请求体 ≤ **256 KB**、响应体 ≤ **2 MB**。导入含网络权限或 `library:read` 的组件时，组件库会弹出权限确认框并标红显示域名与数据外发风险。

### 5.9 界面与交互定制 `ctx.ui`

- `getTheme(): { darkMode: boolean; accentHex: string; backdrop: string }`（拥有任一 `ui:*` 权限即可读取）
- **需 `ui:commands`**：
  - `showToast(message: string): void` — 显示顶部轻提示（上限 120 字）
  - `navigate(tab: string): void` — 切换主界面视图（如 `'home'`、`'local'`、`'playlists'`、`'search'`、`'stats'`、`'settings'`）
  - `registerCommand(commandId: string, handler: () => void | Promise<void>): MeloDisposable` — 绑定 `Ctrl+K` 命令面板动作
- **需 `ui:menus`**：
  - `registerTrackMenuItem({ id, label, onClick }): MeloDisposable` — 在歌曲右键菜单底部注入自定义项，点击时回调 `(track: MeloTrackSnapshot)`
- **需 `ui:customize`**：
  - `setTheme({ darkMode?, accentColorMode?, customAccentColor?, backdrop? }): void` — 切换深浅色、窗口材质（`mica | mica-alt | acrylic | none`）与强调色
  - `setCssVars(vars: Record<string, string>): MeloDisposable` — 仅允许修改白名单内的设计 Token 变量（`--accent*`、`--bg*`、`--surface*`、`--text*`、`--border*`、`--radius*`、`--font*`、`--win-*`、`--melo-*`），拒绝 `url()` / `@import` / `expression()`，不开放任意 CSS 注入，卸载时自动恢复原值

---

## 6. 事件总线与载荷格式（9 项）

通过 `ctx.on(event, handler)` 订阅，返回 `MeloDisposable`。

| 事件名 | 所需权限 | 典型载荷（`payload`） |
| --- | --- | --- |
| `track:change` | `playback:read` | `{ id, title, artist, album, durationMs, source }` |
| `playback:state` | `playback:read` | `{ isPlaying: boolean, trackId: string \| null }` |
| `time:tick` | `playback:read` | `{ currentTimeMs, durationMs }` |
| `volume:change` | `playback:read` | `{ volume: number, muted: boolean }` |
| `queue:change` | `queue:read` | `{ length: number, currentIndex: number }` |
| `like:change` | `library:read` | `{ count: number }` |
| `lyric:line` | `lyrics:read` | `{ startTimeMs, text, translation? }` |
| `accent:change` | `audio:features` | `{ hex: string }` |
| `theme:change` | `ui:commands` | `{ darkMode: boolean, backdrop: string }` |

---

## 7. 免代码 Webhook 指南

声明 `network:webhook` 权限后，无需编写 `entryScript`，直接在清单 `webhooks` 数组中配置规则即可：

- `url` 与 `headers` 中的值均支持 `{{settings.<key>}}` 模板插值，运行时自动替换为用户在组件库表单填写的值。
- `throttleMs` 控制同规则最小推送间隔（默认 `500` ms，范围 `100..60000` ms）。
- 仅允许 `http://` 与 `https://` 协议；每次推送均以 `POST` + `Content-Type: application/json` 发送如下统一信封：

```json
{
  "sdk": "pulse",
  "componentId": "com.example.obs-bridge",
  "event": "track:change",
  "timestamp": 1798793000000,
  "payload": {
    "id": "ncm_123456",
    "title": "我记得",
    "artist": "赵雷",
    "album": "署前街少年",
    "durationMs": 329000,
    "source": "netease"
  }
}
```

---

## 8. 生命周期与资源回收

```text
导入 JSON ──▶ validateExternalManifest 校验 ──▶ 存入本地注册表（默认关闭）
                                                        │
                                                 用户打开开关
                                                        ▼
                                            activateComponent(comp)
                                            ├── 按 permissions 裁剪构造 ctx
                                            └── 执行 entryScript 的 exports.activate(ctx)
                                                        │
                                                 用户关闭或卸载
                                                        ▼
                                            deactivateComponent(id)
                                            ├── 调用 exports.deactivate()
                                            └── 逆序执行 ctx.subscriptions 中全部 .dispose()
```

- 组件自行创建的定时器（`setInterval`）或临时资源，请调用 `ctx.subscriptions.push({ dispose: () => clearInterval(timer) })`，确保停用后零内存泄漏。

---

## 9. 完整实战示例

### 示例 A：免代码 OBS / ESP32 桌面副屏 Webhook 推送

```json
{
  "sdk": "pulse",
  "id": "com.example.obs-webhook",
  "name": "OBS 曲目推送",
  "version": "1.0.0",
  "author": "Melo Community",
  "category": "integration",
  "description": "切歌与播放状态变化时向本地 OBS 或硬件副屏推送 JSON",
  "permissions": ["playback:read", "network:webhook"],
  "contributes": {
    "settings": [
      {
        "key": "endpoint",
        "title": "接收端 URL",
        "type": "string",
        "default": "http://127.0.0.1:9000/melo"
      },
      {
        "key": "token",
        "title": "鉴权令牌",
        "type": "string",
        "secret": true
      }
    ]
  },
  "webhooks": [
    {
      "event": "track:change",
      "url": "{{settings.endpoint}}",
      "headers": { "Authorization": "Bearer {{settings.token}}" },
      "throttleMs": 300
    },
    {
      "event": "playback:state",
      "url": "{{settings.endpoint}}",
      "headers": { "Authorization": "Bearer {{settings.token}}" },
      "throttleMs": 300
    }
  ]
}
```

### 示例 B：智能过渡档位 + 自定义 UI 样式包

```json
{
  "sdk": "pulse",
  "id": "com.example.night-mix-preset",
  "name": "深夜混音场景包",
  "version": "1.0.0",
  "author": "Melo Community",
  "category": "audio",
  "description": "一键切换 FlowMix 档位、低频温和 EQ 并微调深色界面圆角与间距",
  "permissions": ["audio:transition", "audio:dsp", "ui:commands", "ui:customize"],
  "contributes": {
    "settings": [
      {
        "key": "profile",
        "title": "FlowMix 目标档位",
        "type": "select",
        "options": ["lite", "pro", "ultra"],
        "default": "pro"
      },
      {
        "key": "seconds",
        "title": "衔接秒数",
        "type": "number",
        "default": 7
      }
    ],
    "commands": [
      { "id": "enter-night-mix", "title": "开启深夜混音场景" }
    ]
  },
  "entryScript": "exports.activate = function(ctx) { ctx.ui.setCssVars({ '--accent-color': '#5E7CE2' }); ctx.ui.registerCommand('enter-night-mix', function() { var profile = ctx.settings.get('profile') || 'pro'; var sec = Number(ctx.settings.get('seconds')) || 7; ctx.audio.setTransition({ mode: 'smart', flowMixProfile: profile, crossfadeSeconds: sec }); ctx.audio.setEq(true, [1.5, 1.0, 0.2, -0.5, 0, 0, -0.4, -0.8, -1.2, -1.5]); ctx.ui.setTheme({ darkMode: true }); ctx.ui.showToast('已切换深夜混音：FlowMix ' + profile); }); };"
}
```

### 示例 C：右键歌曲菜单 + 白名单 API 查百科

```json
{
  "sdk": "pulse",
  "id": "com.example.musicbrainz-lookup",
  "name": "MusicBrainz 曲目查询",
  "version": "1.0.0",
  "author": "Melo Community",
  "category": "other",
  "description": "在歌曲右键菜单一键查询 MusicBrainz 发行信息",
  "permissions": ["ui:commands", "ui:menus", "network:fetch"],
  "allowedDomains": ["musicbrainz.org"],
  "entryScript": "exports.activate = function(ctx) { ctx.ui.registerTrackMenuItem({ id: 'mb-search', label: '查询 MusicBrainz 信息', onClick: async function(track) { var q = encodeURIComponent(track.title + ' ' + track.artist); var resp = await ctx.network.fetch('https://musicbrainz.org/ws/2/recording/?query=' + q + '&fmt=json&limit=1'); var data = await resp.json(); var hit = data && data.recordings && data.recordings[0]; ctx.ui.showToast(hit ? ('匹配：' + hit.title + ' (' + (hit['first-release-date'] || '未知年份') + ')') : '未查到发行记录'); } }); };"
}
```

---

## 10. 内置可选组件一览（14 项）

| 组件 ID | 名称 | 分类 | 说明 |
| --- | --- | --- | --- |
| `melo.netease-source` | 网易云音乐 | `integration` | 账号登录、同步歌单、每日推荐、私人漫游与音乐云盘 |
| `melo.lx-source` | LX 自定义音源 | `integration` | 导入自定义音源脚本，支持多平台搜索与无损换源 |
| `melo.desktop-lyrics` | 状态栏与桌面歌词 | `lyrics` | 任务栏与桌面逐字歌词浮窗 |
| `melo.clap-fingerprint` | 智能风格分析（CLAP） | `ai` | 按需下载，提取 512 维音频指纹增强队列顺滑排序 |
| `melo.automix-ultra` | 智能过渡 Ultra | `audio` | 按需下载，4 轨音轨分离与重拍检测 |
| `melo.discord-rpc` | Discord 状态同步 | `integration` | 在 Discord 个人状态实时展示当前播放曲目 |
| `melo.scrobbler-sync` | 第三方听歌足迹同步 | `integration` | 同步播放记录到 Last.fm 与 ListenBrainz |
| `melo.lan-remote` | 局域网遥控器 | `integration` | 手机浏览器扫码切歌、看歌词、调音量与管理队列 |
| `melo.autoeq-spatial` | AutoEQ 耳机补偿与声场 | `audio` | 按耳机型号一键应用 10 段频响校准曲线与空间声场 |
| `melo.spectrum-widget` | 频谱氛围屏 | `audio` | 64 频段实时频谱全屏律动与氛围时钟 |
| `melo.ai-radio` | AI 氛围电台 | `ai` | 按时段与心情场景一键编排顺滑播放队列 |
| `melo.local-scraper` | 本地曲库批量刮削 | `ai` | 批量识别补全缺失封面、专辑与规范歌名 |
| `melo.cloud-sync` | 多端云同步 | `integration` | 通过 WebDAV 或 GitHub Gist 双向同步歌单与统计 |
| `melo.ambient-lighting` | 智能灯光律动 | `integration` | 支持 Yeelight 局域网直连、OpenRGB 与 Home Assistant |

---

## 11. 常见问题与排查

- **导入时提示 `组件 id 与内置组件冲突`**：请勿使用 `melo.*` 作为第三方组件 ID，改为 `com.<你的名字>.<组件名>`。
- **脚本提示 `Cannot read properties of undefined`**：通常是调用了未在 `permissions` 中声明的模块（例如未声明 `audio:transition` 却调用 `ctx.audio.setTransition`，或未声明 `audio:dsp` 却调用 `ctx.audio.setEq`）。
- **`ctx.network.fetch` 被拦截**：检查目标域名是否已加入清单的 `allowedDomains` 数组、协议是否为 `https://`（本地调试仅允许 `http://127.0.0.1` / `localhost`），以及是否触发每分钟 20 次频控或 2 MB 响应上限。
- **关闭组件后外观变量或菜单仍存在**：确认自定义主题变量与菜单是通过 `ctx.ui.setCssVars` / `ctx.ui.registerTrackMenuItem` 注册，宿主会在停用组件时自动恢复与回收。
