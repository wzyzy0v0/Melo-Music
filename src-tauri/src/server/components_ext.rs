use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

// ============================================================================
// 3.3 Cloud Sync (WebDAV & GitHub Gist)
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncConfig {
    pub provider: String, // "webdav" | "gist"
    pub webdav_url: String,
    pub webdav_user: String,
    pub webdav_pass: String,
    pub gist_token: String,
    pub gist_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncPushResult {
    pub ok: bool,
    pub gist_id: Option<String>,
}

fn build_sync_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Melo/2.1 (https://github.com/wzyzy0v0/Melo-Music)")
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))
}

fn normalize_webdav_file_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("WebDAV 地址需以 http:// 或 https:// 开头".to_string());
    }
    if trimmed.ends_with(".json") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{}/melo-sync-v1.json", trimmed.trim_end_matches('/')))
    }
}

pub async fn cloud_sync_push(
    cfg: CloudSyncConfig,
    payload_json: String,
) -> Result<CloudSyncPushResult, String> {
    let client = build_sync_client()?;
    if cfg.provider.eq_ignore_ascii_case("gist") {
        let token = cfg.gist_token.trim();
        if token.is_empty() {
            return Err("请先填写 GitHub Personal Access Token（需 gist 权限）".to_string());
        }
        let body = json!({
            "description": "Melo Music Multi-Device Sync",
            "public": false,
            "files": {
                "melo-sync-v1.json": { "content": payload_json }
            }
        });
        let gist_id = cfg.gist_id.trim();
        let resp = if gist_id.is_empty() {
            client
                .post("https://api.github.com/gists")
                .header("Authorization", format!("Bearer {token}"))
                .header("Accept", "application/vnd.github+json")
                .json(&body)
                .send()
                .await
        } else {
            client
                .patch(format!("https://api.github.com/gists/{gist_id}"))
                .header("Authorization", format!("Bearer {token}"))
                .header("Accept", "application/vnd.github+json")
                .json(&body)
                .send()
                .await
        }
        .map_err(|e| format!("GitHub Gist 上传失败: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("GitHub Gist 返回 HTTP {}", resp.status()));
        }
        let v: serde_json::Value = resp.json().await.unwrap_or_else(|_| json!({}));
        let id = v.get("id").and_then(|x| x.as_str()).map(|s| s.to_string());
        return Ok(CloudSyncPushResult { ok: true, gist_id: id });
    }

    // WebDAV PUT
    let url = normalize_webdav_file_url(&cfg.webdav_url)?;
    let mut req = client
        .put(&url)
        .header("Content-Type", "application/json; charset=utf-8")
        .body(payload_json);
    if !cfg.webdav_user.trim().is_empty() {
        req = req.basic_auth(cfg.webdav_user.trim(), Some(cfg.webdav_pass.as_str()));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("WebDAV 上传失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("WebDAV 上传失败: HTTP {}", resp.status()));
    }
    Ok(CloudSyncPushResult {
        ok: true,
        gist_id: None,
    })
}

pub async fn cloud_sync_pull(cfg: CloudSyncConfig) -> Result<String, String> {
    let client = build_sync_client()?;
    if cfg.provider.eq_ignore_ascii_case("gist") {
        let token = cfg.gist_token.trim();
        let gist_id = cfg.gist_id.trim();
        if token.is_empty() || gist_id.is_empty() {
            return Err("请填写 GitHub Token 和 Gist ID".to_string());
        }
        let resp = client
            .get(format!("https://api.github.com/gists/{gist_id}"))
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("GitHub Gist 拉取失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("GitHub Gist 返回 HTTP {}", resp.status()));
        }
        let v: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("解析 Gist 响应失败: {e}"))?;
        let content = v
            .get("files")
            .and_then(|f| f.get("melo-sync-v1.json"))
            .and_then(|f| f.get("content"))
            .and_then(|c| c.as_str())
            .ok_or_else(|| "Gist 中未找到 melo-sync-v1.json".to_string())?;
        return Ok(content.to_string());
    }

    let url = normalize_webdav_file_url(&cfg.webdav_url)?;
    let mut req = client.get(&url);
    if !cfg.webdav_user.trim().is_empty() {
        req = req.basic_auth(cfg.webdav_user.trim(), Some(cfg.webdav_pass.as_str()));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("WebDAV 拉取失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("WebDAV 拉取失败: HTTP {}", resp.status()));
    }
    resp.text()
        .await
        .map_err(|e| format!("读取 WebDAV 数据失败: {e}"))
}

// ============================================================================
// 3.2 Ambient Lighting (Yeelight LAN / OpenRGB SDK / Home Assistant Mi Home)
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbientLightingConfig {
    pub enabled: bool,
    pub yeelight_host: String,
    pub open_rgb_host: String,
    pub open_rgb_port: u16,
    pub ha_url: String,
    pub ha_token: String,
    pub ha_entity_id: String,
    pub brightness: u8,
}

async fn push_yeelight_lan(host: &str, r: u8, g: u8, b: u8, brightness: u8) -> Result<(), String> {
    let addr = if host.contains(':') {
        host.trim().to_string()
    } else {
        format!("{}:55443", host.trim())
    };
    let mut stream = tokio::time::timeout(Duration::from_millis(800), TcpStream::connect(&addr))
        .await
        .map_err(|_| "Yeelight 连接超时".to_string())?
        .map_err(|e| format!("Yeelight 连接失败: {e}"))?;

    let rgb_int: u32 = ((r as u32) << 16) | ((g as u32) << 8) | (b as u32);
    let bright = brightness.clamp(1, 100);
    let cmd_rgb = format!(
        "{{\"id\":1,\"method\":\"set_rgb\",\"params\":[{},\"smooth\",350]}}\r\n",
        rgb_int
    );
    let cmd_br = format!(
        "{{\"id\":2,\"method\":\"set_bright\",\"params\":[{},\"smooth\",350]}}\r\n",
        bright
    );
    stream
        .write_all(cmd_rgb.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stream
        .write_all(cmd_br.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

async fn send_openrgb_packet(
    stream: &mut TcpStream,
    dev_idx: u32,
    pkt_id: u32,
    payload: &[u8],
) -> Result<(), String> {
    let mut header = [0u8; 16];
    header[0..4].copy_from_slice(b"ORGB");
    header[4..8].copy_from_slice(&dev_idx.to_le_bytes());
    header[8..12].copy_from_slice(&pkt_id.to_le_bytes());
    header[12..16].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    stream.write_all(&header).await.map_err(|e| e.to_string())?;
    if !payload.is_empty() {
        stream.write_all(payload).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn push_openrgb_sdk(host: &str, port: u16, r: u8, g: u8, b: u8) -> Result<(), String> {
    let addr = format!("{}:{}", host.trim(), if port == 0 { 6742 } else { port });
    let mut stream = tokio::time::timeout(Duration::from_millis(800), TcpStream::connect(&addr))
        .await
        .map_err(|_| "OpenRGB 连接超时".to_string())?
        .map_err(|e| format!("OpenRGB 连接失败: {e}"))?;

    // NET_PACKET_ID_SET_CLIENT_NAME = 50
    send_openrgb_packet(&mut stream, 0, 50, b"Melo\0").await?;
    // NET_PACKET_ID_REQUEST_CONTROLLER_COUNT = 0
    send_openrgb_packet(&mut stream, 0, 0, &[]).await?;
    let mut resp_hdr = [0u8; 16];
    tokio::time::timeout(Duration::from_millis(600), stream.read_exact(&mut resp_hdr))
        .await
        .map_err(|_| "OpenRGB 响应超时".to_string())?
        .map_err(|e| e.to_string())?;
    let data_len = u32::from_le_bytes(resp_hdr[12..16].try_into().unwrap()) as usize;
    if data_len < 4 || data_len > 65536 {
        return Ok(());
    }
    let mut count_buf = vec![0u8; data_len];
    stream
        .read_exact(&mut count_buf)
        .await
        .map_err(|e| e.to_string())?;
    let dev_count = u32::from_le_bytes(count_buf[0..4].try_into().unwrap()).min(16);

    // Send uniform color update (NET_PACKET_ID_RGBCONTROLLER_UPDATELEDS = 1050) for up to 16 devices
    // Use 128-LED solid payload (OpenRGB clamps to device LED count safely in Direct mode)
    let led_count: u16 = 64;
    let payload_size: u32 = 4 + 2 + (led_count as u32) * 4;
    let mut payload = Vec::with_capacity(payload_size as usize);
    payload.extend_from_slice(&payload_size.to_le_bytes());
    payload.extend_from_slice(&led_count.to_le_bytes());
    for _ in 0..led_count {
        payload.extend_from_slice(&[r, g, b, 0]);
    }
    for idx in 0..dev_count {
        let _ = send_openrgb_packet(&mut stream, idx, 1050, &payload).await;
    }
    Ok(())
}

async fn push_home_assistant(
    base_url: &str,
    token: &str,
    entity_id: &str,
    r: u8,
    g: u8,
    b: u8,
    brightness: u8,
) -> Result<(), String> {
    let url = format!(
        "{}/api/services/light/turn_on",
        base_url.trim().trim_end_matches('/')
    );
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let br_255 = ((brightness.clamp(1, 100) as f32 / 100.0) * 255.0).round() as u8;
    let resp = client
        .post(&url)
        .header("Authorization", format!("Bearer {}", token.trim()))
        .json(&json!({
            "entity_id": entity_id.trim(),
            "rgb_color": [r, g, b],
            "brightness": br_255,
            "transition": 0.4,
        }))
        .send()
        .await
        .map_err(|e| format!("Home Assistant 推送失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Home Assistant 返回 HTTP {}", resp.status()));
    }
    Ok(())
}

pub async fn lighting_push_color(
    cfg: AmbientLightingConfig,
    r: u8,
    g: u8,
    b: u8,
) -> Result<Vec<String>, String> {
    if !cfg.enabled {
        return Ok(Vec::new());
    }
    let mut synced = Vec::new();
    if !cfg.yeelight_host.trim().is_empty()
        && push_yeelight_lan(&cfg.yeelight_host, r, g, b, cfg.brightness)
            .await
            .is_ok()
    {
        synced.push("Yeelight".to_string());
    }
    if !cfg.open_rgb_host.trim().is_empty()
        && push_openrgb_sdk(&cfg.open_rgb_host, cfg.open_rgb_port, r, g, b)
            .await
            .is_ok()
    {
        synced.push("OpenRGB".to_string());
    }
    if !cfg.ha_url.trim().is_empty()
        && !cfg.ha_token.trim().is_empty()
        && !cfg.ha_entity_id.trim().is_empty()
        && push_home_assistant(
            &cfg.ha_url,
            &cfg.ha_token,
            &cfg.ha_entity_id,
            r,
            g,
            b,
            cfg.brightness,
        )
        .await
        .is_ok()
    {
        synced.push("HomeAssistant".to_string());
    }
    Ok(synced)
}
