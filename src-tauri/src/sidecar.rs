use crate::server::{self, GatewayConfig, GatewayHandle};
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

pub const GATEWAY_PORT: u16 = 41920;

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
    let bytes = crate::dpapi::generate_32_random_bytes()?;
    Ok(hex::encode(bytes))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub running: bool,
    /// Always "native-rust" in Melo 2.0 (or "error" on bind failure)
    pub mode: String,
    pub node_path: String,
    pub script_path: String,
    pub log_path: String,
    pub error: Option<String>,
}

struct SidecarInner {
    gateway: Option<GatewayHandle>,
    status: SidecarStatus,
}

/// Manages Melo 2.0's embedded pure-Rust axum backend (zero Node.js sidecar process).
pub struct SidecarManager {
    inner: Mutex<SidecarInner>,
}

impl SidecarManager {
    fn error_state(log_path: &Path, error: String) -> Self {
        Self {
            inner: Mutex::new(SidecarInner {
                gateway: None,
                status: SidecarStatus {
                    running: false,
                    mode: "error".to_string(),
                    node_path: String::new(),
                    script_path: String::new(),
                    log_path: log_path.to_string_lossy().to_string(),
                    error: Some(error),
                },
            }),
        }
    }

    pub fn spawn(app_data_dir: &Path) -> Self {
        let log_dir = app_data_dir.join("logs");
        let _ = fs::create_dir_all(&log_dir);
        let log_path = log_dir.join("backend.log");

        let token = match generate_random_token() {
            Ok(t) => t,
            Err(err) => return Self::error_state(&log_path, err),
        };
        set_sidecar_token(token.clone());

        if let Err(err) = crate::dpapi::load_or_create_vault_key() {
            return Self::error_state(&log_path, err);
        }

        let gateway = match server::spawn_gateway(GatewayConfig {
            listen_port: GATEWAY_PORT,
            auth_token: token,
        }) {
            Ok(h) => h,
            Err(err) => return Self::error_state(&log_path, err),
        };

        Self {
            inner: Mutex::new(SidecarInner {
                gateway: Some(gateway),
                status: SidecarStatus {
                    running: true,
                    mode: "native-rust".to_string(),
                    node_path: String::new(),
                    script_path: String::new(),
                    log_path: log_path.to_string_lossy().to_string(),
                    error: None,
                },
            }),
        }
    }

    pub fn status(&self) -> SidecarStatus {
        self.inner
            .lock()
            .map(|g| g.status.clone())
            .unwrap_or_else(|_| SidecarStatus {
                running: false,
                mode: "error".to_string(),
                node_path: String::new(),
                script_path: String::new(),
                log_path: String::new(),
                error: Some("无法读取内置服务状态".to_string()),
            })
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(gateway) = guard.gateway.take() {
                gateway.shutdown();
            }
            guard.status.running = false;
        }
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}
