# Melo Pulse — 组件扩展接口

在线文档：https://wiki.wzy0v0.fun
仓库：https://github.com/wzyzy0v0/Melo-Music
类型声明：`docs/melo-sdk.d.ts`
协议：GNU AGPL-3.0

## 1. 清单规范（melo-component.json）

在 Melo「设置 → 组件库 → 导入外部组件」选择 JSON 文件即可注册。

```json
{
  "sdk": "pulse",
  "id": "com.example.obs-bridge",
  "name": "OBS 曲目推送",
  "version": "1.0.0",
  "author": "YourName",
  "category": "integration",
  "description": "切歌时将曲目信息推送至本地 OBS 或脚本服务",
  "permissions": ["playback:read", "network:webhook", "ui:commands"],
  "contributes": {
    "settings": [
      {
        "key": "endpoint",
        "title": "推送地址",
        "type": "string",
        "default": "http://127.0.0.1:9000/melo"
      },
      {
        "key": "token",
        "title": "访问令牌",
        "type": "string",
        "secret": true
      }
    ],
    "commands": [
      {
        "id": "push-now",
        "title": "立即推送当前曲目"
      }
    ]
  },
  "webhooks": [
    {
      "event": "track:change",
      "url": "{{settings.endpoint}}",
      "headers": {
        "Authorization": "Bearer {{settings.token}}"
      },
      "throttleMs": 500
    }
  ]
}
```

### 字段

- `sdk`: 固定为 `"pulse"`（必填）
- `id`: 3~64 位字母、数字、`.`、`-`、`_`，不可与内置 `melo.*` 冲突（必填）
- `name`: 显示名称，最多 48 字（必填）
- `version`: 语义化版本，默认 `1.0.0`
- `author`: 开发者或组织名
- `category`: `lyrics | ai | audio | integration | other`
- `description`: 简短说明，最多 120 字
- `minAppVersion`: 最低客户端版本
- `permissions`: 权限数组
- `contributes.settings`: 声明式配置项，支持 `string | number | boolean | select`
- `contributes.commands`: 命令面板动作列表
- `webhooks`: 免代码事件推送规则，仅支持 `http://`、`https://` 或 `{{settings.key}}`
- `entryScript`: 可选内联脚本，导出 `exports.activate(ctx)` 与 `exports.deactivate()`

## 2. 权限列表

- `playback:read`: 读取曲目、播放状态、进度与音量，订阅 `track:change` / `playback:state`
- `playback:control`: 播放、暂停、切歌、跳转与调音量
- `queue:read`: 读取当前播放队列
- `queue:write`: 修改或重排播放队列
- `lyrics:read`: 读取当前歌词行与时间轴，订阅 `lyric:line`
- `audio:features`: 读取 64 频段频谱与封面主色，订阅 `accent:change`
- `storage`: 组件独立 KV 存储（`ctx.storage`）
- `network:webhook`: 启用 `webhooks` 事件推送
- `ui:commands`: 向命令面板注册命令与发送提示（`ctx.ui`）

## 3. 运行时上下文（MeloPluginContext）

```js
exports.activate = function (ctx) {
  ctx.ui.registerCommand('push-now', function () {
    const state = ctx.playback.getState();
    if (state.track) {
      ctx.ui.showToast(state.track.title + ' - ' + state.track.artist);
    }
  });

  ctx.on('track:change', function (track) {
    ctx.storage?.set('lastTrackId', track.id);
  });
};

exports.deactivate = function () {};
```

- 宿主按 `permissions` 动态注入 `ctx` 属性，未声明权限的模块不存在。
- 通过 `ctx.on(...)`、`ctx.settings.onChange(...)`、`ctx.ui.registerCommand(...)` 注册的监听器会自动加入 `ctx.subscriptions`，关闭或卸载组件时统一清理。

## 4. 事件与 Webhook 载荷

支持事件：`track:change`、`playback:state`、`lyric:line`、`accent:change`。

Webhook POST JSON 格式：

```json
{
  "sdk": "pulse",
  "componentId": "com.example.obs-bridge",
  "event": "track:change",
  "timestamp": 1798793000000,
  "payload": {}
}
```

## 5. 内置可选组件（14 项）

- `melo.netease-source` — 网易云音乐
- `melo.lx-source` — LX 自定义音源
- `melo.desktop-lyrics` — 状态栏与桌面歌词
- `melo.clap-fingerprint` — 智能风格分析（CLAP）
- `melo.automix-ultra` — 智能过渡 Ultra
- `melo.discord-rpc` — Discord 状态同步
- `melo.scrobbler-sync` — 第三方听歌足迹同步
- `melo.lan-remote` — 局域网遥控器
- `melo.autoeq-spatial` — AutoEQ 耳机补偿与声场
- `melo.spectrum-widget` — 频谱氛围屏
- `melo.ai-radio` — AI 氛围电台
- `melo.local-scraper` — 本地曲库批量刮削
- `melo.cloud-sync` — 多端云同步
- `melo.ambient-lighting` — 智能灯光律动
