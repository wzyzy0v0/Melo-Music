<div align="center">
  <img src="./src/assets/melo-logo.png" width="108" height="108" alt="Melo Logo" />
  <h1>Melo</h1>
  <p><b>WinUI 3 主页 · 类 Apple Music 沉浸播放 · 多源无损桌面音乐播放器</b></p>
  <p>
    <img src="https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/WinUI_3-Fluent_2-0078D4?style=flat-square&logo=windows11" alt="WinUI 3" />
    <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT License" />
  </p>
</div>

> **免责声明**：本项目基于 MIT 协议开源，仅用于个人学习与本地音频管理研究，严禁用于任何商业用途。本软件**不内置、不提供、不存储、不破解**任何版权音频或第三方音源脚本；所有在线内容均由用户自行登录合法授权账号或自行导入兼容脚本获取，完整条款请参阅 [DISCLAIMER.md](./DISCLAIMER.md)。

---

## 核心特性

- **WinUI 3 现代主页**：自定义无边框标题栏、Windows 11 原生 Mica / Mica Alt / Acrylic 材质、可折叠 `NavigationView`、网易云每日推荐 Bento 卡片、全局 `Ctrl+F` 快捷搜索与全站 WinUI 3 自定义右键菜单。
- **类 Apple Music 沉浸播放页**：集成 `@applemusic-like-lyrics/react`（AMLL WebGL2 流体动态封面背景 + 弹簧物理逐字歌词），支持真全屏（`F11` 自适应缩放）、液态毛玻璃自定义面板、点击歌手/专辑跳转详情页，以及点击音质胶囊无缝切换音源 / 真实可用音质 / 多版本歌词。
- **发烧级播放体验**：
  - **音质分档徽章**：支持 `标准` / `HQ` / `SQ` / `Hi-Res` / `臻音` / `母带` 精准分档与真实可用音质探测。
  - **双轨等功率智能过渡（Equal-Power Crossfade）**：余弦/正弦等功率平滑交叉淡入淡出，支持自定义衔接时长（1–10s）。
  - **智能均衡随机播放**：Martin Fiedler Balanced Shuffle 算法，按歌手均匀分散防连播 + 不放回洗牌 + 最近播放冷却 + 上一首精准回溯。
- **多音源一站聚合**：
  - **本地无损库**：Rust `lofty` 扫描 FLAC / WAV / ALAC / MP3 / M4A / OGG 等格式，自动提取原始内嵌高清封面与同目录歌词，支持本地收藏与跨源歌单。
  - **网易云音乐**：集成 `@neteasecloudmusicapienhanced/api`，支持扫码/Cookie 登录、每日推荐、我的歌单、热门榜单、私人 FM、红心收藏与逐字 `YRC` 歌词。
  - **Apple Music**：内置持久化 Edge WebView2（原生 Widevine DRM）免开发者账号登录，自动获取 Web API 凭证与用户凭证，支持同步资料库、歌单、最近播放与全网搜索。
  - **LX 自定义音源**：完整实现 `lx-music-desktop` 的 `globalThis.lx` 沙箱协议，支持本地 `.js` / 远程直链 / 粘贴脚本导入与灰歌自动换源。
- **Windows 原生高清 SMTC**：Rust WinRT `InMemoryRandomAccessStream` 直接推送原始高清专辑图，彻底避免系统媒体浮窗缩略图发糊，支持硬件媒体键与系统进度条拖拽。

---

## 开发与打包

环境要求：Node.js 20+、`pnpm`、Rust 工具链（Windows 10/11）。

```powershell
# 1. 安装依赖
pnpm install
pnpm --dir sidecar install

# 2. 开发模式运行
pnpm tauri dev

# 3. 打包 Windows NSIS (.exe) 安装包
pnpm tauri build --bundles nsis

# 4. 打包 Windows NSIS (.exe) + WiX (.msi) 双安装包
pnpm tauri build
```

---

## 开源致谢

- [Tauri](https://github.com/tauri-apps/tauri)
- [Fluent UI](https://github.com/microsoft/fluentui)
- [Apple Music-like Lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics)
- [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)
- [lofty-rs](https://github.com/Serial-ATA/lofty-rs)
- [windows-rs](https://github.com/microsoft/windows-rs)

## License

[MIT](./LICENSE) · 使用前请完整阅读 [DISCLAIMER.md](./DISCLAIMER.md)
