<div align="center">
  <img src="./src/assets/melo-logo.png" width="96" height="96" alt="Melo" />
  <h1>Melo</h1>
  <p>Windows 桌面音乐播放器 —— WinUI 3 界面，沉浸式流光播放页，支持本地与多平台在线曲库。</p>
  <p>
    <a href="https://github.com/wzyzy0v0/Melo-Music/releases/latest"><img src="https://img.shields.io/github/v/release/wzyzy0v0/Melo-Music?style=flat-square" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square" alt="Windows" />
    <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT" />
  </p>
</div>

> 本项目以 MIT 协议开源，仅用于学习交流和个人曲库管理。软件本身不带任何音频文件或音源脚本，在线功能需要自行登录对应账号或导入脚本，详见 [DISCLAIMER.md](./DISCLAIMER.md)。

## 下载安装

去 [Releases](https://github.com/wzyzy0v0/Melo-Music/releases/latest) 下载 `Melo-Setup-x.x.x-x64.exe` 直接运行即可。

- 安装包自带运行所需的 Node.js 环境，装完就能直接听，不需要自己再配环境。
- 默认装在 `%LOCALAPPDATA%\Programs\Melo`（不用管理员权限），安装时也可以手动改到 D 盘或其他目录；覆盖升级会自动沿用上次的路径。
- 个人开源项目没买代码签名证书，如果 Windows SmartScreen 弹出拦截提示，点「更多信息 → 仍要运行」即可，也可以对照 Release 页面提供的 SHA256 核验文件。
- 旧版 Windows 10 如果缺少 WebView2，安装器启动时会自动提示并帮你下载安装。

## 做了什么

### 界面与系统习惯
- 基于 Fluent UI + Windows 11 原生 Mica / Acrylic 材质，支持深浅色切换。
- 会读取你电脑当前的 Windows 主题色，界面高亮、纯色 Logo 和任务栏图标都会跟着变。
- 侧栏可以把常用歌单固定出来，用不到的在线平台入口可以直接在设置里藏掉。
- 支持最小化到系统托盘后台播放、记住上次播放进度、全局 `Ctrl+F` 搜索和歌曲右键菜单。
- 接入了 Windows 系统媒体控制（SMTC），锁屏和音量面板里能直接看到高清封面并切歌。

### 播放页与歌词
- **播放页**：沉浸式流光风格，带动态流体背景和弹簧逐字歌词，支持 `F11` 全屏、布局微调、临时切换音质和歌词源，也支持把喜欢的歌词导出成图片卡片。
- **桌面与任务栏歌词**：用原生窗口绘制，不额外开浏览器进程，占内存很小。支持嵌进任务栏、桌面悬浮、屏幕四边停靠和桌面壁纸几种模式；鼠标移到任务栏歌词上会浮出上一首/暂停/下一首小按钮，点封面或歌词可以直接拉起主窗口。
- **其他播放功能**：支持切歌淡入淡出（Crossfade）、更均匀的随机播放、本地听歌统计，以及 Discord 状态同步和 Last.fm 记录。

### 支持的音乐来源
- **本地音乐**：扫描文件夹里的 FLAC、WAV、ALAC、MP3、M4A、OGG 等格式，读取内嵌封面和本地歌词，支持自建混合歌单。
- **网易云音乐**：扫码或 Cookie 登录，支持每日推荐、个人歌单、榜单、红心收藏和逐字歌词。
- **QQ 音乐**：网页登录，同步个人歌单、收藏歌单、榜单、搜索和歌词。
- **Apple Music**：内置网页登录，同步资料库、歌单和搜索。
- **LX 自定义音源**：兼容洛雪音源脚本协议，支持导入本地 `.js`、填在线链接或直接粘贴，音质不可用时会自动往下降一档重试。

## 从源码构建

需要 Windows 10/11、Node.js 20+、pnpm 和 Rust 工具链：

```powershell
# 安装依赖
pnpm install
pnpm --dir sidecar install

# 本地开发运行
pnpm tauri dev

# 打包成单文件安装包（输出到 dist-release/）
powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1
```

## 致谢

Melo 用到了下面这些开源项目，也参考了不少前辈的设计思路，非常感谢各位作者：

- [Tauri](https://github.com/tauri-apps/tauri) / [window-vibrancy](https://github.com/tauri-apps/window-vibrancy) — 桌面端壳子与 Mica / Acrylic 材质
- [Fluent UI](https://github.com/microsoft/fluentui) / [React](https://github.com/facebook/react) / [Vite](https://github.com/vitejs/vite) / [Zustand](https://github.com/pmndrs/zustand) — 前端界面与状态管理
- [Apple Music-like Lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics) — 播放页流体背景、逐字歌词动画与歌词解析
- [BetterLyrics](https://github.com/jayfunc/BetterLyrics) — 任务栏与桌面歌词交互思路参考
- [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) — 网易云音乐接口
- [LX Music](https://github.com/lyswhut/lx-music-desktop) — 自定义音源脚本协议参考
- [LRCLIB](https://github.com/tranxuanthang/lrclib) — 开放歌词库
- [Folia](https://github.com/chthollyphile/folia-major) — Apple Music 网页凭证获取方式参考
- [windows-rs](https://github.com/microsoft/windows-rs) / [lofty-rs](https://github.com/Serial-ATA/lofty-rs) / [Tokio](https://github.com/tokio-rs/tokio) / [Reqwest](https://github.com/seanmonstar/reqwest) / [Serde](https://github.com/serde-rs/serde) / [walkdir](https://github.com/BurntSushi/walkdir) / [zip-rs](https://github.com/zip-rs/zip2) / [Express](https://github.com/expressjs/express)

## License

[MIT](./LICENSE)
