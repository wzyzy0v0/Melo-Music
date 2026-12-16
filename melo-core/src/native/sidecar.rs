use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const SIDECAR_PORT: u16 = 41920;
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;

static SIDECAR_TOKEN_STORE: OnceLock<Mutex<String>> = OnceLock::new();

pub fn current_sidecar_token() -> String {
    SIDECAR_TOKEN_STORE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn set_sidecar_token(token: String) {
    if let Ok(mut guard) = SIDECAR_TOKEN_STORE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
    {
        *guard = token;
    }
}

fn generate_random_token() -> Result<String, String> {
    let bytes = crate::native::dpapi::generate_32_random_bytes()?;
    Ok(hex::encode(bytes))
}

fn verify_external_sidecar(expected_token: &str) -> bool {
    if expected_token.is_empty() {
        return false;
    }
    use std::io::{Read, Write};
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], SIDECAR_PORT));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(200)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    let req = format!(
        "GET /api/cache/stats HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Melo-Token: {}\r\nConnection: close\r\n\r\n",
        SIDECAR_PORT, expected_token
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    resp.starts_with("HTTP/1.1 200") && resp.contains("\"audioCacheDir\"")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub running: bool,
    /// "bundled" | "system" | "external" | "error"
    pub mode: String,
    pub node_path: String,
    pub script_path: String,
    pub log_path: String,
    pub error: Option<String>,
}

struct SidecarInner {
    child: Option<Child>,
    status: SidecarStatus,
    #[cfg(target_os = "windows")]
    job_handle: isize,
}

pub struct SidecarManager {
    inner: Mutex<SidecarInner>,
}

impl SidecarManager {
    pub fn spawn(app_data_dir: &Path) -> Self {
        let log_dir = app_data_dir.join("logs");
        let _ = fs::create_dir_all(&log_dir);
        let log_path = log_dir.join("sidecar.log");

        // Keep sidecar.log bounded so it never grows indefinitely
        if let Ok(meta) = fs::metadata(&log_path) {
            if meta.len() > MAX_LOG_BYTES {
                let _ = fs::write(&log_path, "");
            }
        }

        // If 127.0.0.1:41920 is already occupied, ONLY adopt it if caller explicitly supplied
        // MELO_SIDECAR_TOKEN AND the listener proves ownership of that token. Never blindly adopt!
        if TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], SIDECAR_PORT)),
            Duration::from_millis(120),
        )
        .is_ok()
        {
            let ext_token = std::env::var("MELO_SIDECAR_TOKEN").unwrap_or_default();
            if verify_external_sidecar(&ext_token) {
                set_sidecar_token(ext_token);
                return Self {
                    inner: Mutex::new(SidecarInner {
                        child: None,
                        status: SidecarStatus {
                            running: true,
                            mode: "external".to_string(),
                            node_path: String::new(),
                            script_path: String::new(),
                            log_path: log_path.to_string_lossy().to_string(),
                            error: None,
                        },
                        #[cfg(target_os = "windows")]
                        job_handle: 0,
                    }),
                };
            }
            return Self {
                inner: Mutex::new(SidecarInner {
                    child: None,
                    status: SidecarStatus {
                        running: false,
                        mode: "error".to_string(),
                        node_path: String::new(),
                        script_path: String::new(),
                        log_path: log_path.to_string_lossy().to_string(),
                        error: Some(format!(
                            "本地端口 {} 已被未知程序占用，已拒绝连接以保护账号凭证安全，请关闭占用进程后重试",
                            SIDECAR_PORT
                        )),
                    },
                    #[cfg(target_os = "windows")]
                    job_handle: 0,
                }),
            };
        }

        let force_system = std::env::var("MELO_SIDECAR_NODE")
            .map(|v| v.eq_ignore_ascii_case("system"))
            .unwrap_or(false);

        let (node_bin, mode) = match resolve_node_binary(force_system) {
            Ok(pair) => pair,
            Err(err) => {
                return Self {
                    inner: Mutex::new(SidecarInner {
                        child: None,
                        status: SidecarStatus {
                            running: false,
                            mode: "error".to_string(),
                            node_path: String::new(),
                            script_path: String::new(),
                            log_path: log_path.to_string_lossy().to_string(),
                            error: Some(err),
                        },
                        #[cfg(target_os = "windows")]
                        job_handle: 0,
                    }),
                };
            }
        };

        let script = match resolve_sidecar_script(force_system) {
            Some(p) => p,
            None => {
                return Self {
                    inner: Mutex::new(SidecarInner {
                        child: None,
                        status: SidecarStatus {
                            running: false,
                            mode: "error".to_string(),
                            node_path: node_bin.to_string_lossy().to_string(),
                            script_path: String::new(),
                            log_path: log_path.to_string_lossy().to_string(),
                            error: Some("未找到在线服务入口文件 (sidecar/index.cjs)，请重新安装 Melo".to_string()),
                        },
                        #[cfg(target_os = "windows")]
                        job_handle: 0,
                    }),
                };
            }
        };

        let token = match generate_random_token() {
            Ok(t) => t,
            Err(err) => {
                return Self {
                    inner: Mutex::new(SidecarInner {
                        child: None,
                        status: SidecarStatus {
                            running: false,
                            mode: "error".to_string(),
                            node_path: node_bin.to_string_lossy().to_string(),
                            script_path: script.to_string_lossy().to_string(),
                            log_path: log_path.to_string_lossy().to_string(),
                            error: Some(err),
                        },
                        #[cfg(target_os = "windows")]
                        job_handle: 0,
                    }),
                };
            }
        };
        set_sidecar_token(token.clone());

        let vault_key = match crate::native::dpapi::load_or_create_vault_key() {
            Ok(k) => k,
            Err(err) => {
                return Self {
                    inner: Mutex::new(SidecarInner {
                        child: None,
                        status: SidecarStatus {
                            running: false,
                            mode: "error".to_string(),
                            node_path: node_bin.to_string_lossy().to_string(),
                            script_path: script.to_string_lossy().to_string(),
                            log_path: log_path.to_string_lossy().to_string(),
                            error: Some(err),
                        },
                        #[cfg(target_os = "windows")]
                        job_handle: 0,
                    }),
                };
            }
        };

        let mut cmd = Command::new(&node_bin);
        cmd.arg("--max-old-space-size=96")
            .arg(&script)
            .env("MELO_SIDECAR_PORT", SIDECAR_PORT.to_string())
            .env("AURA_SIDECAR_PORT", SIDECAR_PORT.to_string())
            .env("MELO_SIDECAR_TOKEN", &token)
            .env("MELO_APP_VERSION", env!("CARGO_PKG_VERSION"))
            .env("MELO_VAULT_KEY", &vault_key)
            .stdin(Stdio::null());

        if let Ok(out_file) = OpenOptions::new().create(true).append(true).open(&log_path) {
            if let Ok(err_file) = out_file.try_clone() {
                cmd.stdout(Stdio::from(out_file));
                cmd.stderr(Stdio::from(err_file));
            }
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        match cmd.spawn() {
            Ok(child) => {
                #[cfg(target_os = "windows")]
                let job_handle = attach_kill_on_close_job(&child);

                Self {
                    inner: Mutex::new(SidecarInner {
                        child: Some(child),
                        status: SidecarStatus {
                            running: true,
                            mode,
                            node_path: node_bin.to_string_lossy().to_string(),
                            script_path: script.to_string_lossy().to_string(),
                            log_path: log_path.to_string_lossy().to_string(),
                            error: None,
                        },
                        #[cfg(target_os = "windows")]
                        job_handle,
                    }),
                }
            }
            Err(err) => Self {
                inner: Mutex::new(SidecarInner {
                    child: None,
                    status: SidecarStatus {
                        running: false,
                        mode: "error".to_string(),
                        node_path: node_bin.to_string_lossy().to_string(),
                        script_path: script.to_string_lossy().to_string(),
                        log_path: log_path.to_string_lossy().to_string(),
                        error: Some(format!("内置在线服务启动失败: {}", err)),
                    },
                    #[cfg(target_os = "windows")]
                    job_handle: 0,
                }),
            },
        }
    }

    pub fn status(&self) -> SidecarStatus {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => {
                return SidecarStatus {
                    running: false,
                    mode: "error".to_string(),
                    node_path: String::new(),
                    script_path: String::new(),
                    log_path: String::new(),
                    error: Some("无法读取在线服务状态".to_string()),
                };
            }
        };

        if let Some(child) = guard.child.as_mut() {
            if let Ok(Some(exit)) = child.try_wait() {
                guard.status.running = false;
                if guard.status.error.is_none() {
                    guard.status.error = Some(format!(
                        "在线服务意外退出 (退出码 {:?})，可能存在端口 {} 冲突",
                        exit.code(),
                        SIDECAR_PORT
                    ));
                }
            }
        }
        guard.status.clone()
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut child) = guard.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            guard.status.running = false;
            #[cfg(target_os = "windows")]
            {
                if guard.job_handle != 0 {
                    unsafe {
                        use windows::Win32::Foundation::{CloseHandle, HANDLE};
                        let _ = CloseHandle(HANDLE(guard.job_handle as *mut std::ffi::c_void));
                    }
                    guard.job_handle = 0;
                }
            }
        }
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn resolve_node_binary(force_system: bool) -> Result<(PathBuf, String), String> {
    if force_system {
        return Ok((PathBuf::from("node"), "system".to_string()));
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("runtime").join("node.exe"));
            candidates.push(dir.join("node-x86_64-pc-windows-msvc.exe"));
            candidates.push(dir.join("resources").join("runtime").join("node.exe"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(
            cwd.join("melo-core")
                .join("binaries")
                .join("node-x86_64-pc-windows-msvc.exe"),
        );
        candidates.push(
            cwd.join("binaries")
                .join("node-x86_64-pc-windows-msvc.exe"),
        );
        if let Some(parent) = cwd.parent() {
            candidates.push(
                parent
                    .join("melo-core")
                    .join("binaries")
                    .join("node-x86_64-pc-windows-msvc.exe"),
            );
        }
    }

    if let Some(found) = candidates.into_iter().find(|p| p.exists()) {
        return Ok((found, "bundled".to_string()));
    }

    if cfg!(debug_assertions) {
        return Ok((PathBuf::from("node"), "system".to_string()));
    }

    Err("未找到内置 Node 运行时 (runtime/node.exe)，请重新安装 Melo".to_string())
}

fn resolve_sidecar_script(prefer_dev_source: bool) -> Option<PathBuf> {
    let mut bundled: Vec<PathBuf> = Vec::new();
    let mut dev_src: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            bundled.push(dir.join("sidecar").join("index.cjs"));
            bundled.push(dir.join("resources").join("sidecar").join("index.cjs"));
            dev_src.push(dir.join("sidecar").join("server.mjs"));
            dev_src.push(dir.join("resources").join("sidecar").join("server.mjs"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        bundled.push(cwd.join("sidecar-dist").join("index.cjs"));
        dev_src.push(cwd.join("sidecar").join("server.mjs"));
        if let Some(parent) = cwd.parent() {
            bundled.push(parent.join("sidecar-dist").join("index.cjs"));
            dev_src.push(parent.join("sidecar").join("server.mjs"));
        }
    }

    let order = if prefer_dev_source || cfg!(debug_assertions) {
        dev_src.into_iter().chain(bundled)
    } else {
        bundled.into_iter().chain(dev_src)
    };
    order.into_iter().find(|p| p.exists())
}

#[cfg(target_os = "windows")]
fn attach_kill_on_close_job(child: &Child) -> isize {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let Ok(job) = CreateJobObjectW(None, PCWSTR::null()) else {
            return 0;
        };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok_set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .is_ok();
        let proc_handle = HANDLE(child.as_raw_handle());
        if !ok_set || AssignProcessToJobObject(job, proc_handle).is_err() {
            let _ = CloseHandle(job);
            return 0;
        }
        job.0 as isize
    }
}
