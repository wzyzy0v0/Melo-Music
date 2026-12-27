<div align="center">
  <img src="./src/assets/melo-logo.png" width="96" height="96" alt="Melo" />
  <h1>Melo</h1>
  <p>基于 Tauri v2 + React + Rust 构建的 Windows 11 现代风格多源音乐播放器（Fluent Design + 原生 Mica 材质）—— 本地无损 + 私有云 NAS + 多平台在线曲库 + 原生 Direct2D 任务栏逐字歌词 + FlowMix 智能过渡。</p>
  <p>
    <a href="https://github.com/wzyzy0v0/Melo-Music/releases/latest"><img src="https://img.shields.io/github/v/release/wzyzy0v0/Melo-Music?style=flat-square" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square" alt="Windows" />
    <img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square" alt="AGPL-3.0" />
  </p>
</div>

> 本项目以 GNU AGPL-3.0 协议开源，仅用于学习交流和个人曲库管理，禁止闭源商用。软件本身不带任何音频文件或音源脚本，在线功能需要自行登录对应账号或导入脚本，详见 [DISCLAIMER.md](./DISCLAIMER.md)。

## 界面预览

<p align="center">
  <img src="./docs/screenshots/04-player.png" alt="Melo 沉浸式流光播放页" width="92%" />
</p>

| 浅色主页（Fluent Design） | 深色 Mica 主页 |
| :---: | :---: |
| <img src="./docs/screenshots/01-home.png" alt="浅色主页" width="100%" /> | <img src="./docs/screenshots/05-dark.png" alt="深色 Mica 主页" width="100%" /> |

<p align="center">
  <img src="./docs/screenshots/03-settings.png" alt="设置与强调色定制" width="82%" />
</p>

## 下载安装

去 [Releases](https://github.com/wzyzy0v0/Melo-Music/releases/latest) 选择以下任一安装包：

- **标准安装版**（`Melo-Setup-x.x.x-x64.exe`）：基于 **Inno Setup 6** 构建，适配 Windows 11 原生浅/深色向导；默认仅当前用户安装（无需管理员 UAC），也可在安装向导中一键切换为所有用户安装；覆盖升级自动沿用上次的安装目录。
- **便携免安装版**（`Melo-Portable-x.x.x-win-x64.zip`）：解压到任意可写目录后双击 `Melo.exe` 即可使用（个人曲库与配置仍保存在 `%LOCALAPPDATA%\Melo`）。
- 两种版本均内置运行所需的 Node.js 环境，装完/解压就能直接听，不需要自己再配环境。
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
- **智能切歌与音频体验**：支持等功率 Crossfade 与 **FlowMix（Lite / Pro / Ultra）** 三档智能过渡、自动响度均衡（避免不同曲目忽大忽小）、在线听歌自动本地缓存与统一缓存上限管理。
- **歌单、下载与换机备份**：支持跨平台歌单导入、按规则自动更新的智能动态歌单、歌单 `.m3u8` 导出、下载管理实时百分比与删除文件，应用内静默更新提醒，以及一键导出/导入全部歌单与配置的 JSON 换机备份。

### 支持的音乐来源
- **本地音乐**：支持 FLAC、WAV、ALAC、MP3、M4A、OGG 等格式，提供文件夹树浏览、黑名单目录与最短时长过滤、本地曲库去重扫描（安全移入回收站）、智能补全专辑与封面，以及支持直接写回音频文件的标签编辑器。
- **私有云 / NAS**：原生支持挂载多台 Navidrome / OpenSubsonic 服务器以及 Alist / NAS 的 WebDAV 音乐目录，流式播放无损曲库。
- **网易云音乐**：扫码或 Cookie 登录，支持每日推荐、个人歌单、**私人漫游无限续播**、心动模式、音乐云盘、榜单、评论区、歌曲百科和逐字歌词。
- **QQ 音乐**：网页登录，同步个人歌单、收藏歌单、榜单、搜索和歌词。
- **Apple Music**：内置网页登录，同步资料库、歌单和搜索。
- **LX 自定义音源**：兼容洛雪音源脚本协议，支持导入本地 `.js`、填在线链接或直接粘贴，支持**单条导出与一键批量导出全部脚本**，音质不可用时会自动往下降一档重试。

## 从源码构建

需要 Windows 10/11、Node.js 20+、pnpm、Rust 工具链和 [Inno Setup 6](https://jrsoftware.org/isinfo.php)（`winget install -e --id JRSoftware.InnoSetup`）：

```powershell
# 安装依赖
pnpm install --frozen-lockfile
pnpm --dir sidecar install --ignore-workspace --frozen-lockfile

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
- [Folia](https://github.com/chthollyphile/folia-major) — Apple Music 网页凭证获取方式与过渡交互参考
- [YumaPlayer](https://github.com/MuwMx/YumaPlayer) / [Mixxx](https://github.com/mixxxdj/mixxx) — 自动混音、BPM 节拍同步与低频错峰思路参考
- [Demucs](https://github.com/facebookresearch/demucs) / [beat_this](https://github.com/CPJKU/beat_this) / [uv](https://github.com/astral-sh/uv) — Ultra 档位 4 轨音轨分离、重拍检测与免装 Python 便携运行时
- [windows-rs](https://github.com/microsoft/windows-rs) / [lofty-rs](https://github.com/Serial-ATA/lofty-rs) / [Tokio](https://github.com/tokio-rs/tokio) / [Reqwest](https://github.com/seanmonstar/reqwest) / [Serde](https://github.com/serde-rs/serde) / [walkdir](https://github.com/BurntSushi/walkdir) / [zip-rs](https://github.com/zip-rs/zip2) / [Express](https://github.com/expressjs/express)

## 免责声明与隐私说明

> 版本日期：2026 年 12 月 27 日。本节结合《个人信息保护法》《著作权法》《民法典》格式条款规则与本项目实际功能编写，重要免责条款已加粗提示。

### 一、非官方声明与商标

Melo 是个人开发的非官方开源音乐播放器，与网易云音乐、QQ 音乐、Apple Music、Navidrome 等平台、服务及唱片公司无隶属、合作、授权或背书关系。文中出现的平台名称、商标、图标归其权利方所有，仅用于说明兼容的音乐来源与登录方式，不代表权利方认可本项目。

### 二、隐私说明（最小必要、本地优先）

本项目不设开发者服务器，不收集、不上传你的个人信息，不含统计、广告、推送与行为追踪 SDK。依据《个人信息保护法》最小必要原则，具体处理如下：

| 信息类别 | 来源与用途 | 存储位置与期限 | 是否上传开发者 |
|---|---|---|---|
| 平台登录凭证（Cookie/令牌） | 你登录网易云/QQ/Apple Music 后用于以本人账号访问歌单、云盘与播放 | 本机应用数据，退出登录或删除数据即清除 | 否 |
| 歌单、收藏、播放记录 | 同步与本地播放、继续播放 | 本机数据库，删除应用数据即清除 | 否 |
| 听歌统计与报告 | 本地汇总听歌时长、偏好与年度报告 | 本机生成，不上传 | 否 |
| 缓存与下载文件 | 离线播放与减少重复请求 | 本机缓存目录，可在设置中清理 | 否 |
| Navidrome/WebDAV 地址与账号 | 你自行填写，用于连接你的私有音乐库 | 本机配置，删除配置即清除 | 否 |
| LX 自定义音源脚本 | 你自行导入，用于解析播放地址 | 本机脚本目录，删除脚本即清除 | 否 |
| 应用配置与日志 | 偏好设置、故障排查 | 本机，日志不含账号密码 | 否 |

不处理敏感个人信息，不做自动化决策与用户画像，不向第三方出售或共享你的个人信息。

### 三、第三方服务清单

| 第三方 | 用途 | 适用规则 |
|---|---|---|
| 网易云音乐 / QQ 音乐 / Apple Music | 登录、歌单、播放、评论 | 各平台用户协议与隐私政策 |
| LRCLIB、AMLL 等歌词库 | 逐字/逐行歌词 | 各服务条款 |
| Navidrome / WebDAV 服务器 | 你的私有音乐库 | 你与服务器提供方的约定 |
| LX 音源脚本指向的服务 | 播放地址解析 | 脚本作者与目标服务规则 |

第三方接口变更、限流或下线可能导致功能不可用，开发者不保证第三方服务持续可用。

### 四、著作权与音源使用规则

本项目不提供、不存储、不分发任何音乐文件，不提供解锁、破解或绕过付费/版权保护的服务。LX 自定义音源脚本由你自行导入，其来源、安全性与合法性由你负责，导入前请自行审查脚本代码。请仅播放你有权收听的内容；下载、缓存、导出功能请在平台规则与《著作权法》允许范围内使用，**不得用于侵权复制、传播或商业牟利**。因你导入脚本或使用下载功能产生的侵权与账号风险，由你自行承担。

### 五、账号与使用风险

请使用本人账号并妥善保管凭证；多设备登录、异地登录可能触发平台风控，**账号被限制、封禁的风险请自行评估**。请勿将本机凭证文件、Cookie 分享给他人。重要歌单请在官方平台另行备份，本项目不保证本地数据不丢失。

### 六、无担保与责任限制

本项目按「现状」和「现有」基础提供，**不保证无故障、不保证适用于特定用途、不保证与所有平台版本持续兼容**（许可证无担保与责任限制以英文原文为准）。因使用本项目产生的一般损失，开发者不承担责任。本说明不排除法律规定不得排除的责任，如故意或重大过失造成的人身、财产损害。

### 未成年人保护

未满 14 周岁的未成年人请在监护人指导下使用；14 周岁以上未成年人请在监护人知情并同意后使用。如监护人认为本项目处理了未成年人的个人信息，可通过 GitHub Issues 联系，核实后及时删除相关本地数据处理说明并协助清理。

### 权利联系与投诉

如权利方认为本项目侵犯其合法权益（包括商标、著作权、隐私等），请通过本仓库 GitHub Issues 联系，并提供权利证明与具体位置，开发者将及时核实并处理。个人信息权利（查阅、更正、删除、撤回同意）同样可通过 Issues 提出；因数据主要存于你本机，多数权利可通过删除应用数据、退出登录、清除缓存直接行使，开发者将在合理期限内回复。

### 说明的变更与效力

本说明随功能与法律变化更新，更新后随仓库 README 发布并注明版本日期，重大变更会在仓库显著位置提示。继续使用即视为知悉更新后的说明；不同意更新内容的，请停止使用并删除本地数据。本说明与开源许可证不一致时，许可证的无担保与责任限制以英文原文为准，其余以本说明对实际数据处理的描述为准。本说明不构成法律意见。

## License

[GNU AGPL-3.0](./LICENSE)
