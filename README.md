<div align="center">
  <img src="./src/assets/melo-logo.png" width="96" height="96" alt="Melo" />
  <h1>Melo</h1>
  <p>Windows 桌面音乐播放器，WinUI 3 界面与沉浸式流光播放页。</p>
  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square" alt="Windows" />
    <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT" />
  </p>
</div>

> 本项目以 MIT 协议开源，仅用于学习交流与个人本地曲库管理。软件本身不包含任何受版权保护的音频文件或第三方音源脚本，在线功能需由用户自行登录对应账号或导入脚本使用。详情见 [DISCLAIMER.md](./DISCLAIMER.md)。

## 功能

- **界面与系统融合**
  - 基于 Fluent UI 与 Windows 11 原生 Mica / Mica Alt / Acrylic 材质，支持深浅色切换。
  - 自动读取当前电脑的 Windows 强调色，界面高亮、纯色 Logo、系统托盘与任务栏图标都会跟随系统主题色变化。
  - 支持侧栏固定歌单、全局 `Ctrl+F` 搜索以及自定义右键菜单。
- **播放与系统集成**
  - 播放页集成 AMLL 动态流体背景和弹簧逐字歌词，支持全屏（`F11`）、布局自定义、音质与歌词来源切换。
  - 支持双轨等功率交叉淡入淡出（Crossfade）、均衡随机播放（Balanced Shuffle）以及关闭后记住上次播放进度。
  - 支持关闭窗口最小化到系统托盘后台播放，托盘菜单可直接控制播控或退出。
  - 原生 WinRT SMTC 集成，直接推送原始高清专辑封面并支持硬件媒体键与进度条同步。
- **音乐来源**
  - **本地曲库**：使用 `lofty` 扫描 FLAC、WAV、ALAC、MP3、M4A、OGG 等格式，提取内嵌高清封面与本地歌词，支持自建跨源歌单。
  - **网易云音乐**：支持扫码 / Cookie 登录，包含每日推荐、我的歌单、榜单、私人 FM、红心收藏及逐字歌词。
  - **Apple Music**：通过内嵌 WebView2 直接登录并同步资料库、歌单与搜索。
  - **LX 自定义音源**：兼容 `globalThis.lx` 协议，支持导入本地 `.js`、远程链接或粘贴脚本。

## 安装

前往 [Releases](https://github.com/wzyzy0v0/Melo-Music/releases) 下载 `Melo-Setup-x.x.x-x64.exe` 直接运行安装。

- 安装程序与主界面采用一致的 WinUI 3 Mica 风格，支持自定义安装目录与快捷方式，并会在安装时按当前系统主题色生成应用图标。
- 在线多源功能依赖本地 Node.js 运行环境（Node.js 18+）。

## 本地开发与打包

环境要求：Windows 10 / 11、Node.js 20+、pnpm、Rust 工具链。

```powershell
# 安装依赖
pnpm install
pnpm --dir sidecar install

# 开发模式
pnpm tauri dev

# 构建主程序与 WinUI 3 现代安装程序（输出至 dist-release/）
powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1
```

## 开源致谢

- [Tauri](https://github.com/tauri-apps/tauri)
- [Fluent UI](https://github.com/microsoft/fluentui)
- [Apple Music-like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics)
- [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)
- [lofty-rs](https://github.com/Serial-ATA/lofty-rs)
- [windows-rs](https://github.com/microsoft/windows-rs)

## License

[MIT](./LICENSE)
