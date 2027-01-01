<div align="center">
  <img src="./src/assets/melo-logo.png" width="96" height="96" alt="Melo" />
  <h1>Melo</h1>
  <p>基于 Tauri v2 + React + Rust 构建的 Windows 11 现代风格多源音乐播放器（Fluent Design + 原生 Mica 材质）—— 本地无损 + 私有云 NAS + 多平台在线曲库 + 原生 Direct2D 任务栏逐字歌词 + FlowMix 智能过渡。</p>
  <p>
    <a href="https://github.com/wzyzy0v0/Melo-Music/releases/latest"><img src="https://img.shields.io/github/v/release/wzyzy0v0/Melo-Music?style=flat-square" alt="Release" /></a>
    <a href="https://wiki.wzy0v0.fun"><img src="https://img.shields.io/badge/Wiki-wiki.wzy0v0.fun-0066CC?style=flat-square" alt="Wiki" /></a>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square" alt="Windows" />
    <img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square" alt="AGPL-3.0" />
  </p>
</div>

> 本项目以 GNU AGPL-3.0 协议开源，仅用于学习交流和个人曲库管理，禁止闭源商用。软件本身不带任何音频文件或音源脚本，在线功能需要自行登录对应账号或导入脚本，详见 [DISCLAIMER.md](./DISCLAIMER.md)。

> **No Claude**：不欢迎 Anthropic / Claude 抓取、训练或处理本项目，保留文本与数据挖掘权利，详见 [NOTICE](./NOTICE)。

## 界面预览

<p align="center">
  <img src="./docs/screenshots/04-player.png" alt="Melo 沉浸式流光播放页" width="94%" />
</p>

| 浅色主页（Fluent Design） | 深色模式与智能随机维度盘 |
| :---: | :---: |
| <img src="./docs/screenshots/01-home.png" alt="浅色主页" width="100%" /> | <img src="./docs/screenshots/05-dark.png" alt="深色模式与智能随机维度盘" width="100%" /> |

| 专辑氛围洗色与批量下载 | 模块化组件库 |
| :---: | :---: |
| <img src="./docs/screenshots/07-album.png" alt="专辑详情页" width="100%" /> | <img src="./docs/screenshots/06-components.png" alt="模块化组件库" width="100%" /> |

## 下载安装

去 [Releases](https://github.com/wzyzy0v0/Melo-Music/releases/latest) 选择以下任一安装包：

- **标准安装版**（`Melo-Setup-x.x.x-x64.exe`）：基于 **Inno Setup 6** 构建，适配 Windows 11 原生浅/深色向导；默认仅当前用户安装（无需管理员 UAC），也可在安装向导中一键切换为所有用户安装；覆盖升级自动沿用上次的安装目录。
- **便携免安装版**（`Melo-Portable-x.x.x-win-x64.zip`）：解压到任意可写目录后双击 `Melo.exe` 即可使用（个人曲库与配置仍保存在 `%LOCALAPPDATA%\Melo`）。
- 两种版本均为纯 Rust 单进程构建（不依赖 Node.js 或外部运行时），装完/解压就能直接听。
- 个人开源项目没买代码签名证书，如果 Windows SmartScreen 弹出拦截提示，点「更多信息 → 仍要运行」即可，也可以对照 Release 页面提供的 `SHA256SUMS.txt` 核验文件。
- 旧版 Windows 10 如果缺少 WebView2，安装器启动时会自动提示并打开微软官方下载页。

## 做了什么

### 界面与系统习惯
- 基于 **Tauri v2（WebView2）+ Fluent UI + Windows 11 原生 Mica / Acrylic 材质**（桌面与任务栏歌词由 **Rust + Direct2D** 原生绘制），支持深浅色切换与 `DWMWA_USE_IMMERSIVE_DARK_MODE` 深度同步。
- **三种强调色模式**：支持**专辑取色**（Oklab K-Means++ 感知均匀取色）、**跟随系统**（Windows 主题色）与**自定义色板/取色器**，双层动态 Logo 和任务栏图标同步联动。
- **主音源与补充音源体系**：可指定单一主音源驱动主页与推荐，其余音源归入可折叠的「补充音源」用于无版权曲目自动补位；侧边栏内置「我喜欢的音乐」一键心动模式、「精选」「最近播放」「我的音乐网盘」与「我的歌单」管理入口，并支持**主音源歌单与跨源歌单混排自由拖拽排序**。
- **三套独立详情页**：歌手页、专辑页、歌单页采用无边框整页封面氛围洗色（浅/深色自适应），各自独立排版——歌手页支持大圆头像、前 5 首热门歌曲与 5 列平铺专辑/相似艺人网格；专辑页支持实体唱片感头图、多盘曲目自动分组、版权注脚与同歌手更多专辑平铺；歌单页支持创建者信息、标签、即时搜索、多维排序以及专辑/歌单评论区。
- **融合听歌报告**：合并本地行为统计与网易云听歌排行，采用 Bento 便当盒布局，提供听歌人格画像、里程碑进度条、24 小时圆形听歌时钟、平滑趋势折线图与 16 周日历热力图、每周节律、口味 DNA 三环仪表盘以及竖版报告海报 PNG 导出。
- 支持最小化到系统托盘后台播放、记住上次播放进度、`Ctrl+K` 全局模糊搜索与快捷面板、迷你悬浮小窗模式，以及缩到托盘也能盲操的全局自定义快捷键。
- 接入了 Windows 系统媒体控制（SMTC）与任务栏悬停 4 键播控，并支持直接切换本机扬声器、耳机、蓝牙与 DAC 音频输出设备与热插拔自动恢复。

### 播放页与歌词
- **播放页**：全屏 Oklab 动态流光背景与静态模式切换 + 60fps 逐字歌词（感知均匀混合 + 静态无闪烁防色带抖动），支持圆角/黑胶封面、`F11` 全屏、歌词景深模糊、精准音质规格展示、按歌曲独立记忆的歌词时间轴微调（±0.1s/±0.5s）、睡眠定时淡出暂停，以及歌词卡片导出。
- **精校逐字歌词与离线缓存**：接入多镜像竞速的精校逐字歌词源（TTML），并提供本地磁盘持久化歌词缓存与歌单/专辑一键离线缓存。
- **评论与百科**：播放页点击评论气泡默认优先打开评论区，支持右侧 Acrylic 抽屉浏览网易云热评、最新评论与歌曲百科；歌手与专辑详情页支持查看完整简介与分段经历。
- **桌面与任务栏歌词**：由 Rust + Direct2D 原生窗口绘制，不额外开浏览器进程，占内存很小。支持嵌进任务栏、桌面悬浮、屏幕四边停靠和桌面壁纸几种模式；鼠标移到任务栏歌词上会浮出上一首/暂停/下一首小按钮，点封面或歌词可以直接拉起主窗口。
- **智能切歌与音频体验**：采用纯 Rust 原生音频引擎（Symphonia / MediaFoundation / FFmpeg 兜底 + Rubato 重采样 + WASAPI 共享/独占直通），内置 **MeloFlux / FlowRank** 双 ONNX 静态推理模型驱动 FlowMix 智能过渡与队列顺滑排序，支持自动响度均衡与统一缓存上限管理。
- **批量下载、歌单与换机备份**：支持多选与整张歌单/专辑一键批量下载（3 并发队列、跳过已存在、实时取消与失败重试，可选按歌单/专辑建子文件夹及同步导出 `.lrc` 歌词），支持跨平台歌单导入、智能动态歌单、`.m3u8` 导出、网易云听歌记录上报与 JSON 换机备份。

### 音乐来源与组件库
- **本地音乐（核心内置）**：支持 FLAC、WAV、ALAC、MP3、M4A、OGG 等格式，提供文件夹树浏览、黑名单目录与最短时长过滤、本地曲库去重扫描（安全移入回收站）、智能补全专辑与封面，以及支持直接写回音频文件的标签编辑器。未启用在线组件时自动作为纯净本地播放器运行。
- **私有云 / NAS（核心内置）**：原生支持挂载多台 Navidrome / OpenSubsonic 服务器以及 Alist / NAS 的 WebDAV 音乐目录，流式播放无损曲库。
- **组件库按需开启（默认可自由启停，关闭即隐藏全部入口）**：
  - **网易云音乐**：扫码或 Cookie 登录，支持每日推荐、个人歌单、**私人漫游无限续播**、心动模式、音乐云盘、榜单、评论区、歌曲百科和逐字歌词。
  - **LX 自定义音源**：兼容自定义音源脚本协议，支持导入本地 `.js`、填在线链接或直接粘贴，支持**单条导出与一键批量导出全部脚本**，音质不可用时会自动往下降一档重试。
  - **更多可选组件**：状态栏与桌面歌词、智能风格分析（CLAP）、智能过渡 Ultra、AutoEQ 耳机补偿、融合氛围屏、氛围电台、多端云同步、局域网手机遥控、Discord 状态同步、第三方听歌足迹与智能灯光律动，以及基于 **Melo Pulse** 开放接口的第三方外部组件（文档见 [wiki.wzy0v0.fun](https://wiki.wzy0v0.fun)）。
- **歌词候选源**：接入 AMLL TTML、LRCLIB、酷狗与 QQ 音乐歌词源（QQ 音乐仅用于歌词候选搜索与取词，不提供账号、曲库或播放）。

## 从源码构建

需要 Windows 10/11、Rust 工具链、Node.js 20+ 与 pnpm（仅用于构建前端页面，运行时无需 Node.js）以及 [Inno Setup 6](https://jrsoftware.org/isinfo.php)（`winget install -e --id JRSoftware.InnoSetup`）：

```powershell
# 安装依赖
pnpm install --frozen-lockfile

# 运行单元测试
pnpm test -- --run

# 本地开发运行
pnpm tauri dev

# 打包 Inno Setup 安装包与 Portable 便携版压缩包（输出到 dist-release/）
powershell -ExecutionPolicy Bypass -File scripts/build-installer.ps1
```

## 致谢

Melo 用到了下面这些开源项目，也参考了不少前辈的设计思路，非常感谢各位作者：

- [Tauri](https://github.com/tauri-apps/tauri) / [window-vibrancy](https://github.com/tauri-apps/window-vibrancy) — 桌面端壳子与 Mica / Acrylic 材质
- [Fluent UI](https://github.com/microsoft/fluentui) / [React](https://github.com/facebook/react) / [Vite](https://github.com/vitejs/vite) / [Zustand](https://github.com/pmndrs/zustand) — 前端界面与状态管理
- [Apple Music-like Lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics) — 播放页流体背景、逐字歌词动画与歌词解析
- [AMLL TTML Database](https://github.com/amll-dev/amll-ttml-db) — 精校逐字歌词库
- [BetterLyrics](https://github.com/jayfunc/BetterLyrics) — 任务栏与桌面歌词交互思路参考
- [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) — 网易云音乐接口
- [LX Music](https://github.com/lyswhut/lx-music-desktop) — 自定义音源脚本协议参考
- [LRCLIB](https://github.com/tranxuanthang/lrclib) — 开放歌词库
- [Folia](https://github.com/chthollyphile/folia-major) — 过渡交互参考
- [YumaPlayer](https://github.com/MuwMx/YumaPlayer) / [Mixxx](https://github.com/mixxxdj/mixxx) — 自动混音、BPM 节拍同步与低频错峰思路参考
- [Demucs](https://github.com/facebookresearch/demucs) / [beat_this](https://github.com/CPJKU/beat_this) / [uv](https://github.com/astral-sh/uv) — Ultra 档位 4 轨音轨分离、重拍检测与免装 Python 便携运行时
- [LAION-AI CLAP](https://github.com/LAION-AI/CLAP) / [ONNX Runtime (`ort`)](https://github.com/pykeio/ort) — 512 维音频指纹提取与动态按需推理运行时
- [AutoEq](https://github.com/jaakkopasanen/AutoEq) — 耳机频响校准曲线与 GraphicEQ / ParametricEQ 标准参考
- [OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB) / [Home Assistant](https://github.com/home-assistant/core) / Yeelight — 外设与局域网智能灯光律动联动协议
- [audioMotion-analyzer](https://github.com/hvianna/audioMotion-analyzer) — 融合氛围屏 LED 峰值保持频谱视觉思路参考
- [Inter](https://github.com/rsms/inter) / [Noto Sans SC](https://github.com/notofonts/noto-cjk) — 内置中英混排可变字体（OFL 1.1）
- [windows-rs](https://github.com/microsoft/windows-rs) / [lofty-rs](https://github.com/Serial-ATA/lofty-rs) / [Tokio](https://github.com/tokio-rs/tokio) / [Axum](https://github.com/tokio-rs/axum) / [Symphonia](https://github.com/pdeljanov/Symphonia) / [tract](https://github.com/sonos/tract) / [rquickjs](https://github.com/DelSkayn/rquickjs) / [Reqwest](https://github.com/seanmonstar/reqwest) / [Serde](https://github.com/serde-rs/serde) / [walkdir](https://github.com/BurntSushi/walkdir)

## 免责声明与隐私说明

Melo 是个人开发的非官方开源音乐播放器，与网易云音乐、QQ 音乐等平台无隶属、合作或授权关系。本项目不设开发者服务器，不收集、不上传个人信息；平台登录凭证、歌单、播放记录、听歌统计、缓存与 LX 音源脚本仅存本机。本项目不提供音乐文件与解锁服务，LX 脚本由使用者自行导入并负责其合法性；请仅播放有权收听的内容。**本项目按「现状」提供，不保证无故障或适用于特定用途**，不排除法律规定不得排除的责任。未满 14 周岁请在监护人指导下使用。

详细免责声明与隐私说明见 [DISCLAIMER.md](./DISCLAIMER.md)。

## License

[GNU AGPL-3.0](./LICENSE) · [No Claude 告示](./NOTICE)
