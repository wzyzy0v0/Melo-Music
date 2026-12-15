#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const PAYLOAD_ZIP: &[u8] = include_bytes!("../payload.zip");
const PAYLOAD_SHA256: &str = include_str!("../payload.sha256");
const LOGO_ALPHA_64: &[u8] = include_bytes!("../icons/logo-alpha-64.bin");
const LOGO_ALPHA_128: &[u8] = include_bytes!("../icons/logo-alpha-128.bin");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemColors {
    accent: String,
    accent_light: String,
    accent_dark: String,
    is_dark: bool,
    r: u8,
    g: u8,
    b: u8,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupContext {
    version: String,
    mode: String, // "install" | "uninstall"
    default_dir: String,
    colors: SystemColors,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstallOptions {
    install_dir: String,
    desktop_shortcut: bool,
    start_menu_shortcut: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UninstallOptions {
    install_dir: String,
    remove_user_data: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    percent: u8,
    step: String,
}

fn to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{:02X}{:02X}{:02X}", r, g, b)
}

#[cfg(target_os = "windows")]
fn read_system_colors() -> SystemColors {
    use windows::UI::ViewManagement::{UIColorType, UISettings};
    if let Ok(settings) = UISettings::new() {
        if let Ok(accent) = settings.GetColorValue(UIColorType::Accent) {
            let light = settings
                .GetColorValue(UIColorType::AccentLight2)
                .unwrap_or(accent);
            let dark = settings
                .GetColorValue(UIColorType::AccentDark1)
                .unwrap_or(accent);
            let bg = settings.GetColorValue(UIColorType::Background).ok();
            let is_dark = bg.map(|c| c.R < 128).unwrap_or(false);
            return SystemColors {
                accent: to_hex(accent.R, accent.G, accent.B),
                accent_light: to_hex(light.R, light.G, light.B),
                accent_dark: to_hex(dark.R, dark.G, dark.B),
                is_dark,
                r: accent.R,
                g: accent.G,
                b: accent.B,
            };
        }
    }
    SystemColors {
        accent: "#0078D4".into(),
        accent_light: "#60CDFF".into(),
        accent_dark: "#0067C0".into(),
        is_dark: false,
        r: 0,
        g: 120,
        b: 212,
    }
}

#[cfg(not(target_os = "windows"))]
fn read_system_colors() -> SystemColors {
    SystemColors {
        accent: "#0078D4".into(),
        accent_light: "#60CDFF".into(),
        accent_dark: "#0067C0".into(),
        is_dark: false,
        r: 0,
        g: 120,
        b: 212,
    }
}

fn build_tinted_icon_64(r: u8, g: u8, b: u8) -> tauri::image::Image<'static> {
    let mut rgba = Vec::with_capacity(64 * 64 * 4);
    for &a in LOGO_ALPHA_64 {
        rgba.push(r);
        rgba.push(g);
        rgba.push(b);
        rgba.push(a);
    }
    tauri::image::Image::new_owned(rgba, 64, 64)
}

/// Write a multi-resolution 32-bit BGRA ICO tinted with the target PC's Windows Accent Color.
fn write_dynamic_ico(path: &Path, r: u8, g: u8, b: u8) -> Result<(), String> {
    let entries: &[(&[u8], u32)] = &[(LOGO_ALPHA_128, 128), (LOGO_ALPHA_64, 64)];
    let mut blobs: Vec<(u32, Vec<u8>)> = Vec::with_capacity(entries.len());

    for &(alpha, size) in entries {
        let mut dib = Vec::with_capacity(40 + (size * size * 4) as usize + ((size / 8) * size) as usize);
        // BITMAPINFOHEADER (40 bytes)
        dib.extend_from_slice(&40u32.to_le_bytes()); // biSize
        dib.extend_from_slice(&(size as i32).to_le_bytes()); // biWidth
        dib.extend_from_slice(&((size * 2) as i32).to_le_bytes()); // biHeight (XOR + AND)
        dib.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
        dib.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
        dib.extend_from_slice(&0u32.to_le_bytes()); // biCompression (BI_RGB)
        dib.extend_from_slice(&(size * size * 4).to_le_bytes()); // biSizeImage
        dib.extend_from_slice(&0i32.to_le_bytes()); // biXPelsPerMeter
        dib.extend_from_slice(&0i32.to_le_bytes()); // biYPelsPerMeter
        dib.extend_from_slice(&0u32.to_le_bytes()); // biClrUsed
        dib.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant

        // Bottom-up BGRA pixels
        for y in (0..size).rev() {
            for x in 0..size {
                let a = alpha[(y * size + x) as usize];
                if a == 0 {
                    dib.extend_from_slice(&[0, 0, 0, 0]);
                } else {
                    dib.extend_from_slice(&[b, g, r, a]);
                }
            }
        }

        // AND mask (1 bit per pixel, padded to 4-byte rows)
        let row_bytes = ((size + 31) / 32) * 4;
        dib.resize(dib.len() + (row_bytes * size) as usize, 0u8);
        blobs.push((size, dib));
    }

    let mut ico = Vec::new();
    ico.extend_from_slice(&0u16.to_le_bytes()); // reserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // type = ICO
    ico.extend_from_slice(&(blobs.len() as u16).to_le_bytes()); // count

    let mut offset: u32 = 6 + 16 * (blobs.len() as u32);
    for (size, blob) in &blobs {
        let dim = if *size >= 256 { 0u8 } else { *size as u8 };
        ico.push(dim);
        ico.push(dim);
        ico.push(0); // color count
        ico.push(0); // reserved
        ico.extend_from_slice(&1u16.to_le_bytes()); // planes
        ico.extend_from_slice(&32u16.to_le_bytes()); // bpp
        ico.extend_from_slice(&(blob.len() as u32).to_le_bytes());
        ico.extend_from_slice(&offset.to_le_bytes());
        offset += blob.len() as u32;
    }
    for (_, blob) in &blobs {
        ico.extend_from_slice(blob);
    }

    fs::write(path, ico).map_err(|e| format!("写入图标失败: {e}"))
}

fn run_hidden_powershell(script: &str) -> Result<(), String> {
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(stderr.trim().to_string());
    }
    Ok(())
}

fn ps_escape(s: &str) -> String {
    s.replace('\'', "''")
}

fn stop_running_melo() {
    let _ = run_hidden_powershell(
        "Get-Process -Name 'Melo','aura-music' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; \
         $c = Get-NetTCPConnection -LocalPort 41920 -ErrorAction SilentlyContinue; \
         if ($c) { $c | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } }; \
         Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -like '*\\Melo\\runtime\\node.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    );
}

#[cfg(target_os = "windows")]
fn read_reg_sz(root: windows::Win32::System::Registry::HKEY, subkey: &str, value_name: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, KEY_READ, REG_SZ, REG_VALUE_TYPE,
    };

    let mut subkey_w: Vec<u16> = subkey.encode_utf16().collect();
    subkey_w.push(0);
    let mut val_w: Vec<u16> = value_name.encode_utf16().collect();
    val_w.push(0);

    let mut hkey = HKEY::default();
    let status = unsafe {
        RegOpenKeyExW(root, PCWSTR(subkey_w.as_ptr()), 0, KEY_READ, &mut hkey)
    };
    if status.is_err() {
        return None;
    }

    let mut reg_type = REG_VALUE_TYPE(0);
    let mut size: u32 = 0;
    let q1 = unsafe {
        RegQueryValueExW(hkey, PCWSTR(val_w.as_ptr()), None, Some(&mut reg_type), None, Some(&mut size))
    };
    if q1.is_err() || size == 0 || reg_type != REG_SZ {
        unsafe { let _ = RegCloseKey(hkey); }
        return None;
    }

    let mut buf = vec![0u8; size as usize];
    let q2 = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(val_w.as_ptr()),
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr()),
            Some(&mut size),
        )
    };
    unsafe { let _ = RegCloseKey(hkey); }
    if q2.is_err() {
        return None;
    }

    let wide: Vec<u16> = buf
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .take_while(|&ch| ch != 0)
        .collect();
    let s = String::from_utf16_lossy(&wide).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

#[cfg(target_os = "windows")]
fn is_webview2_installed() -> bool {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    const SUBKEYS: &[(windows::Win32::System::Registry::HKEY, &str)] = &[
        (
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        ),
        (
            HKEY_CURRENT_USER,
            r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        ),
    ];

    for (root, subkey) in SUBKEYS {
        if let Some(pv) = read_reg_sz(*root, subkey, "pv") {
            if pv != "0.0.0.0" {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn show_native_msgbox(title: &str, text: &str, flags: windows::Win32::UI::WindowsAndMessaging::MESSAGEBOX_STYLE) -> windows::Win32::UI::WindowsAndMessaging::MESSAGEBOX_RESULT {
    use windows::core::PCWSTR;
    use windows::Win32::UI::WindowsAndMessaging::MessageBoxW;

    let mut t_w: Vec<u16> = title.encode_utf16().collect();
    t_w.push(0);
    let mut b_w: Vec<u16> = text.encode_utf16().collect();
    b_w.push(0);
    unsafe { MessageBoxW(None, PCWSTR(b_w.as_ptr()), PCWSTR(t_w.as_ptr()), flags) }
}

#[cfg(target_os = "windows")]
fn ensure_webview2_runtime() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_OK, MB_YESNO};

    if is_webview2_installed() {
        return true;
    }

    let answer = show_native_msgbox(
        "Melo 安装程序",
        "当前系统缺少 Microsoft Edge WebView2 运行时，安装界面与 Melo 主程序需要该组件。\n\n是否立即自动下载并安装官方 WebView2 运行时？",
        MB_YESNO | MB_ICONINFORMATION,
    );
    if answer != IDYES {
        return false;
    }

    let install_script = r#"
        $ErrorActionPreference = 'Stop'
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $dst = Join-Path $env:TEMP 'MicrosoftEdgeWebview2Setup.exe'
        Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $dst -UseBasicParsing
        $p = Start-Process -FilePath $dst -ArgumentList '/silent','/install' -Wait -PassThru
        Remove-Item $dst -Force -ErrorAction SilentlyContinue
        if ($p.ExitCode -ne 0) { exit $p.ExitCode }
    "#;

    if let Err(err) = run_hidden_powershell(install_script) {
        show_native_msgbox(
            "Melo 安装程序",
            &format!(
                "自动安装 WebView2 运行时失败：{err}\n\n请手动访问微软官网下载安装 Evergreen WebView2 Runtime 后重新运行本安装程序。"
            ),
            MB_OK | MB_ICONERROR,
        );
        return false;
    }

    if !is_webview2_installed() {
        show_native_msgbox(
            "Melo 安装程序",
            "未检测到已安装的 WebView2 运行时，请手动安装 Microsoft Edge WebView2 Runtime 后重试。",
            MB_OK | MB_ICONERROR,
        );
        return false;
    }
    true
}

fn default_install_dir() -> String {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
            if let Some(existing) = read_reg_sz(
                root,
                r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Melo",
                "InstallLocation",
            ) {
                if !existing.is_empty() {
                    return existing;
                }
            }
        }
    }
    if let Ok(pf) = std::env::var("ProgramFiles") {
        return PathBuf::from(pf)
            .join("Melo")
            .to_string_lossy()
            .to_string();
    }
    r"C:\Program Files\Melo".to_string()
}

fn is_uninstall_mode() -> bool {
    std::env::args().any(|a| a.eq_ignore_ascii_case("--uninstall") || a.eq_ignore_ascii_case("/uninstall"))
}

fn detect_installed_dir() -> String {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("Melo.exe").exists() {
                return dir.to_string_lossy().to_string();
            }
        }
    }
    default_install_dir()
}

#[tauri::command]
fn get_setup_context() -> SetupContext {
    let uninstall = is_uninstall_mode();
    SetupContext {
        version: APP_VERSION.to_string(),
        mode: if uninstall { "uninstall" } else { "install" }.to_string(),
        default_dir: if uninstall {
            detect_installed_dir()
        } else {
            default_install_dir()
        },
        colors: read_system_colors(),
    }
}

#[tauri::command]
async fn browse_install_dir(app: AppHandle) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("选择 Melo 安装文件夹")
        .pick_folder(move |folder| {
            let _ = tx.send(folder.map(|p| p.to_string()));
        });
    rx.recv().ok().flatten().map(|base| {
        let p = PathBuf::from(&base);
        if p.file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("Melo"))
            .unwrap_or(false)
        {
            base
        } else {
            p.join("Melo").to_string_lossy().to_string()
        }
    })
}

fn emit_progress(app: &AppHandle, percent: u8, step: &str) {
    let _ = app.emit(
        "setup-progress",
        ProgressEvent {
            percent,
            step: step.to_string(),
        },
    );
}

fn perform_install<F>(options: InstallOptions, mut on_progress: F) -> Result<String, String>
where
    F: FnMut(u8, &str),
{
    let target_dir = PathBuf::from(options.install_dir.trim());
    if target_dir.as_os_str().is_empty() {
        return Err("安装路径不能为空".into());
    }

    on_progress(5, "正在校验安装包完整性…");
    {
        use sha2::{Digest, Sha256};
        let actual = hex::encode(Sha256::digest(PAYLOAD_ZIP));
        let expected = PAYLOAD_SHA256.trim().to_ascii_lowercase();
        if expected.len() == 64 && actual != expected {
            return Err("安装包数据校验失败 (SHA256 不匹配)，请重新下载官方安装包".into());
        }
    }

    on_progress(8, "正在准备安装环境…");
    stop_running_melo();
    std::thread::sleep(std::time::Duration::from_millis(250));

    fs::create_dir_all(&target_dir).map_err(|e| format!("无法创建安装目录: {e}"))?;
    let _ = fs::remove_dir_all(target_dir.join("sidecar"));

    on_progress(12, "正在解压核心程序与内置运行时…");
    let reader = Cursor::new(PAYLOAD_ZIP);
    let mut archive = zip::ZipArchive::new(reader).map_err(|e| format!("安装包数据损坏: {e}"))?;
    let total = archive.len().max(1);
    let mut total_bytes: u64 = 0;

    for i in 0..total {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel_path) = file.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let out_path = target_dir.join(rel_path);
        if file.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out_file = fs::File::create(&out_path)
                .map_err(|e| format!("写入文件失败 ({}): {e}", out_path.display()))?;
            let mut buf = [0u8; 32768];
            loop {
                let n = file.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                out_file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                total_bytes += n as u64;
            }
        }

        if i % 8 == 0 || i + 1 == total {
            let pct = 12 + ((i + 1) * 68 / total) as u8;
            on_progress(pct.min(80), "正在释放程序文件…");
        }
    }

    on_progress(84, "正在按当前系统配色生成应用图标…");
    let colors = read_system_colors();
    let ico_path = target_dir.join("Melo.ico");
    write_dynamic_ico(&ico_path, colors.r, colors.g, colors.b)?;

    on_progress(89, "正在配置卸载程序…");
    let uninstall_exe = target_dir.join("Uninstall.exe");
    if let Ok(self_exe) = std::env::current_exe() {
        if self_exe != uninstall_exe {
            let _ = fs::copy(&self_exe, &uninstall_exe);
        }
    }

    let melo_exe = target_dir.join("Melo.exe");
    let exe_str = ps_escape(&melo_exe.to_string_lossy());
    let dir_str = ps_escape(&target_dir.to_string_lossy());
    let ico_str = ps_escape(&ico_path.to_string_lossy());
    let uninst_str = ps_escape(&uninstall_exe.to_string_lossy());

    on_progress(93, "正在创建快捷方式与系统注册信息…");
    let mut ps_lines = vec![
        "$ErrorActionPreference = 'Continue'".to_string(),
        "$ws = New-Object -ComObject WScript.Shell".to_string(),
    ];
    if options.desktop_shortcut {
        ps_lines.push(format!(
            "try {{ $d = [Environment]::GetFolderPath('Desktop'); \
             $s = $ws.CreateShortcut((Join-Path $d 'Melo.lnk')); \
             $s.TargetPath = '{exe_str}'; \
             $s.WorkingDirectory = '{dir_str}'; \
             $s.IconLocation = '{ico_str},0'; \
             $s.Description = 'Melo'; \
             $s.Save() }} catch {{}}"
        ));
    }
    if options.start_menu_shortcut {
        ps_lines.push(format!(
            "try {{ $sm = [Environment]::GetFolderPath('CommonPrograms'); \
             if (-not $sm) {{ $sm = [Environment]::GetFolderPath('Programs') }}; \
             $s2 = $ws.CreateShortcut((Join-Path $sm 'Melo.lnk')); \
             $s2.TargetPath = '{exe_str}'; \
             $s2.WorkingDirectory = '{dir_str}'; \
             $s2.IconLocation = '{ico_str},0'; \
             $s2.Description = 'Melo'; \
             $s2.Save() }} catch {{}}"
        ));
    }
    let est_kb = (total_bytes / 1024).max(4096);
    ps_lines.push(format!(
        "try {{ \
         $reg = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Melo'; \
         New-Item -Path $reg -Force | Out-Null; \
         Set-ItemProperty -Path $reg -Name 'DisplayName' -Value 'Melo'; \
         Set-ItemProperty -Path $reg -Name 'DisplayVersion' -Value '{APP_VERSION}'; \
         Set-ItemProperty -Path $reg -Name 'Publisher' -Value 'Melo'; \
         Set-ItemProperty -Path $reg -Name 'InstallLocation' -Value '{dir_str}'; \
         Set-ItemProperty -Path $reg -Name 'DisplayIcon' -Value '{ico_str}'; \
         Set-ItemProperty -Path $reg -Name 'UninstallString' -Value '\"{uninst_str}\" --uninstall'; \
         Set-ItemProperty -Path $reg -Name 'NoModify' -Type DWord -Value 1; \
         Set-ItemProperty -Path $reg -Name 'NoRepair' -Type DWord -Value 1; \
         Set-ItemProperty -Path $reg -Name 'EstimatedSize' -Type DWord -Value {est_kb}; \
         Remove-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Melo' -Recurse -Force -ErrorAction SilentlyContinue \
         }} catch {{ \
         $reg = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Melo'; \
         New-Item -Path $reg -Force | Out-Null; \
         Set-ItemProperty -Path $reg -Name 'DisplayName' -Value 'Melo'; \
         Set-ItemProperty -Path $reg -Name 'DisplayVersion' -Value '{APP_VERSION}'; \
         Set-ItemProperty -Path $reg -Name 'Publisher' -Value 'Melo'; \
         Set-ItemProperty -Path $reg -Name 'InstallLocation' -Value '{dir_str}'; \
         Set-ItemProperty -Path $reg -Name 'DisplayIcon' -Value '{ico_str}'; \
         Set-ItemProperty -Path $reg -Name 'UninstallString' -Value '\"{uninst_str}\" --uninstall'; \
         Set-ItemProperty -Path $reg -Name 'NoModify' -Type DWord -Value 1; \
         Set-ItemProperty -Path $reg -Name 'NoRepair' -Type DWord -Value 1; \
         Set-ItemProperty -Path $reg -Name 'EstimatedSize' -Type DWord -Value {est_kb} \
         }}"
    ));
    ps_lines.push("exit 0".to_string());

    let _ = run_hidden_powershell(&ps_lines.join("; "));

    on_progress(100, "安装完成");
    Ok(melo_exe.to_string_lossy().to_string())
}

#[tauri::command]
async fn run_install(app: AppHandle, options: InstallOptions) -> Result<String, String> {
    let handle = app.clone();
    std::thread::spawn(move || perform_install(options, |pct, step| emit_progress(&handle, pct, step)))
        .join()
        .map_err(|_| "安装线程异常退出".to_string())?
}

#[tauri::command]
fn launch_melo(app: AppHandle, exe_path: String) -> Result<(), String> {
    let p = PathBuf::from(&exe_path);
    let mut cmd = Command::new(&p);
    if let Some(dir) = p.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn().map_err(|e| format!("启动 Melo 失败: {e}"))?;
    app.exit(0);
    Ok(())
}

fn perform_uninstall<F>(options: UninstallOptions, mut on_progress: F) -> Result<(), String>
where
    F: FnMut(u8, &str),
{
    let dir = PathBuf::from(options.install_dir.trim());
    on_progress(15, "正在关闭运行中的 Melo…");
    stop_running_melo();
    std::thread::sleep(std::time::Duration::from_millis(250));

    on_progress(45, "正在移除快捷方式与卸载注册项…");
    let cleanup_script = "Remove-Item -Path (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Melo.lnk') -Force -ErrorAction SilentlyContinue; \
         Remove-Item -Path (Join-Path ([Environment]::GetFolderPath('Programs')) 'Melo.lnk') -Force -ErrorAction SilentlyContinue; \
         Remove-Item -Path (Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'Melo.lnk') -Force -ErrorAction SilentlyContinue; \
         Remove-Item -Path 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Melo' -Recurse -Force -ErrorAction SilentlyContinue; \
         Remove-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Melo' -Recurse -Force -ErrorAction SilentlyContinue";
    let _ = run_hidden_powershell(cleanup_script);

    on_progress(75, "正在清理程序文件…");
    if dir.exists() {
        let _ = fs::remove_file(dir.join("Melo.exe"));
        let _ = fs::remove_file(dir.join("Melo.ico"));
        let _ = fs::remove_dir_all(dir.join("runtime"));
        let _ = fs::remove_dir_all(dir.join("sidecar"));
    }

    if options.remove_user_data {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let local_p = PathBuf::from(&local);
            // Align with all canonical & legacy credential/vault directories
            for sub in ["Melo", "com.melo.music", "MeloSidecar", "AuraMusic"] {
                let _ = fs::remove_dir_all(local_p.join(sub));
            }
        }
    }

    // Wait for the current Uninstall.exe process to exit completely, then remove Uninstall.exe & install dir
    let pid = std::process::id();
    let dir_esc = ps_escape(&dir.to_string_lossy());
    let self_del_script = format!(
        "try {{ Wait-Process -Id {pid} -ErrorAction SilentlyContinue }} catch {{}}; \
         for ($i = 0; $i -lt 12; $i++) {{ \
           Start-Sleep -Milliseconds 350; \
           Remove-Item -LiteralPath '{dir_esc}' -Recurse -Force -ErrorAction SilentlyContinue; \
           if (-not (Test-Path -LiteralPath '{dir_esc}')) {{ break }} \
         }}"
    );
    let mut self_del = Command::new("powershell");
    self_del.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-Command",
        &self_del_script,
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        self_del.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = self_del.spawn();

    on_progress(100, "卸载完成");
    Ok(())
}

#[tauri::command]
async fn run_uninstall(app: AppHandle, options: UninstallOptions) -> Result<(), String> {
    let handle = app.clone();
    std::thread::spawn(move || perform_uninstall(options, |pct, step| emit_progress(&handle, pct, step)))
        .join()
        .map_err(|_| "卸载线程异常".to_string())?
}

fn try_run_silent_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    let silent = args
        .iter()
        .any(|a| a.eq_ignore_ascii_case("--silent") || a.eq_ignore_ascii_case("/S"));
    if !silent {
        return None;
    }

    let uninstall = is_uninstall_mode();
    let mut custom_dir: Option<String> = None;
    for i in 0..args.len() {
        if args[i].eq_ignore_ascii_case("--dir") && i + 1 < args.len() {
            custom_dir = Some(args[i + 1].clone());
        }
    }

    if uninstall {
        let remove_user_data = args
            .iter()
            .any(|a| a.eq_ignore_ascii_case("--remove-data"));
        let dir = custom_dir.unwrap_or_else(detect_installed_dir);
        return match perform_uninstall(
            UninstallOptions {
                install_dir: dir,
                remove_user_data,
            },
            |_, _| {},
        ) {
            Ok(_) => Some(0),
            Err(_) => Some(1),
        };
    }

    let accepted = args
        .iter()
        .any(|a| a.eq_ignore_ascii_case("--accept-terms"));
    if !accepted {
        return Some(2);
    }

    let dir = custom_dir.unwrap_or_else(default_install_dir);
    let no_desktop = args.iter().any(|a| a.eq_ignore_ascii_case("--no-desktop"));
    let no_start = args.iter().any(|a| a.eq_ignore_ascii_case("--no-startmenu"));

    match perform_install(
        InstallOptions {
            install_dir: dir,
            desktop_shortcut: !no_desktop,
            start_menu_shortcut: !no_start,
        },
        |_, _| {},
    ) {
        Ok(_) => Some(0),
        Err(_) => Some(1),
    }
}

fn main() {
    if let Some(code) = try_run_silent_cli() {
        std::process::exit(code);
    }
    #[cfg(target_os = "windows")]
    if !ensure_webview2_runtime() {
        return;
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let colors = read_system_colors();
            let icon = build_tinted_icon_64(colors.r, colors.g, colors.b);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_icon(icon);
                #[cfg(target_os = "windows")]
                {
                    use window_vibrancy::{apply_acrylic, apply_mica};
                    if apply_mica(&window, Some(colors.is_dark)).is_err() {
                        let tint = if colors.is_dark {
                            (24, 24, 28, 190)
                        } else {
                            (245, 245, 248, 200)
                        };
                        let _ = apply_acrylic(&window, Some(tint));
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_setup_context,
            browse_install_dir,
            run_install,
            launch_melo,
            run_uninstall,
        ])
        .run(tauri::generate_context!())
        .expect("error running Melo Setup");
}
