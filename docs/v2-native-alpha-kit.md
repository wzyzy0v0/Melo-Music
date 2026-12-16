# Melo-Music v2.0-alpha 迁移工程包（Revision 3）

> **定位声明**：本包是面向独立分支（建议 `v2-native`）的 **v2.0-alpha（Milestone 1 + 2 基础）**，不是可替代 v1.2.3 主线的成品。因当前生成环境为 Linux 沙盒，不含 Rust/Windows SDK，**尚未在 Windows 真机完成实测编译**；已附带 `.github/workflows/v2-windows-ci.yml` 以便推上独立分支后直接由 Windows Runner 验证编译与单测。

## 相对上一版（r1）已修复的审查问题

1. **修正确定性编译错误**：`melo-core/src/lib.rs` 中 `s.stop()` → `s.shutdown()`；`probe_wasapi_exclusive` 参数严格对齐为 `(device_id, Some(sample_rate), Some(bit_depth))`。
2. **WASAPI 共享模式重采样与多声道混音**：新增 `src/audio/resampler.rs` 真正接入 `rubato::FftFixedInOut<f32>`；`wasapi_out.rs` 读取 `MixFormat.nChannels`，在 5.1/7.1 设备上将立体声映射至前左/前右并清零环绕声道。
3. **WASAPI 独占模式格式协商与如实状态上报**：独占模式优先通过 `IsFormatSupported` 协商整型 PCM（32-bit / 16-bit）再回退 float32 / 共享模式；仅当独占成功、采样率一致、DSP 直通、环境音关闭且音量满幅时 `bitPerfect` 才为 `true`。
4. **渐进式 HTTP 流式缓存**：`decoder.rs` 改为后台线程写入临时缓存文件 + 条件变量等待（`ProgressiveHttpSource`），收到约 64 KB 即开始探测播放，不再整首拉入内存；同时修复多包规格变化时的 `SampleBuffer` 重建与 5.1/7.1 ITU-R 下混。
5. **真实 512 点 FFT 频谱**：新增 `src/audio/fft.rs`（Hann 窗 + 基 2 Cooley-Tukey FFT 映射至 30Hz–16kHz 32 个对数频段），取代原时域 RMS 切片。
6. **消除前端死控件与演示数据**：
   - `EqualizerFlyout` 补齐 10 段独立垂直滑杆并与 7 套预设双向同步。
   - `MainWindow` 补齐播放队列、上一首/下一首、列表/单曲/随机模式、可拖拽 Seek 进度条与顶栏本地实时搜索。
   - `ImmersivePlayerView` 移除硬编码演示歌词，接入真实封面图、四象限自动取色、`u_coverSize` 动态尺寸着色器采样以及真实 LRC/YRC 逐字歌词解析与逐字高亮。
7. **工程化与 v1.x 可直接合入补丁**：新增 `Melo.v2.sln`、`.github/workflows/v2-windows-ci.yml`、MSBuild 缺失产物显式报错检查、Rust 核心单元测试，以及可直接 `git apply` 到 v1.2.3 的两份 unified `.patch` 文件（`sidecar-patches/`）。

## 仍属于后续里程碑（未包含在本包中）
- **Milestone 3**：FlowMix 双 Deck 交叉淡化与变速对拍执行器、在线发现/歌单/账号登录视图（复用 Sidecar 78 路由）、原 `desktop_lyrics/` / `smtc.rs` / `taskbar_thumb.rs` / `global_hotkeys.rs` 剥离 Tauri 回调并接入、DropKit 安装器打包集成。

## Windows 构建步骤
```powershell
cd melo-core && cargo test && cargo build --release
cd ..\Melo.App\Shaders && .\compile_shaders.ps1
cd ..\.. && dotnet build Melo.v2.sln -c Release -p:Platform=x64
```
