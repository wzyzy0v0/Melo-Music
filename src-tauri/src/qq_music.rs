use std::collections::HashMap;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const QQ_WINDOW_LABEL: &str = "qq-music-login";

fn extract_qq_cookies(window: &tauri::WebviewWindow) -> Option<(String, String, String)> {
    let urls = [
        "https://y.qq.com/",
        "https://u.y.qq.com/",
        "https://c.y.qq.com/",
    ];
    let mut map: HashMap<String, String> = HashMap::new();

    for raw_url in urls {
        if let Ok(parsed) = tauri::Url::parse(raw_url) {
            if let Ok(cookies) = window.cookies_for_url(parsed) {
                for c in cookies {
                    let name = c.name().to_string();
                    let val = c.value().to_string();
                    if !val.is_empty() {
                        map.insert(name, val);
                    }
                }
            }
        }
    }

    let keyst = map
        .get("qm_keyst")
        .or_else(|| map.get("qqmusic_key"))
        .cloned()
        .unwrap_or_default();

    let uin = map
        .get("uin")
        .or_else(|| map.get("o_cookie"))
        .or_else(|| map.get("wxuin"))
        .or_else(|| map.get("p_uin"))
        .cloned()
        .unwrap_or_default();

    if keyst.len() > 8 && !uin.is_empty() {
        let cookie_str = map
            .iter()
            .map(|(k, v)| format!("{}={}", k, v))
            .collect::<Vec<_>>()
            .join("; ");
        return Some((cookie_str, uin, keyst));
    }
    None
}

async fn push_qq_cookie_to_sidecar(cookie: String) -> bool {
    let client = reqwest::Client::new();
    let token = crate::sidecar::current_sidecar_token();
    let mut req = client
        .post("http://127.0.0.1:41920/api/qq/login/cookie")
        .json(&serde_json::json!({ "cookie": cookie }))
        .timeout(std::time::Duration::from_secs(6));
    if !token.is_empty() {
        req = req.header("X-Melo-Token", token);
    }
    match req.send().await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

pub fn open_qq_login_window(app: &AppHandle) -> Result<String, String> {
    if let Some(win) = app.get_webview_window(QQ_WINDOW_LABEL) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok("focused".to_string());
    }

    let data_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("Melo"))
        .join("qq_music_webview");
    let _ = std::fs::create_dir_all(&data_dir);

    let url = WebviewUrl::External(
        tauri::Url::parse("https://y.qq.com/").map_err(|e| e.to_string())?,
    );

    let win = WebviewWindowBuilder::new(app, QQ_WINDOW_LABEL, url)
        .title("QQ 音乐登录 - Melo（登录成功后将自动同步并关闭）")
        .inner_size(1060.0, 720.0)
        .center()
        .visible(true)
        .data_directory(data_dir)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")
        .build()
        .map_err(|e| e.to_string())?;

    // Poll cookies every 1.5s; once logged in, push to sidecar, emit event, and destroy window to free memory!
    let app_poll = app.clone();
    let initial_key = extract_qq_cookies(&win).map(|(_, _, k)| k);
    tauri::async_runtime::spawn(async move {
        let mut synced_initial = false;
        for _ in 0..240 {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            let Some(w) = app_poll.get_webview_window(QQ_WINDOW_LABEL) else {
                break;
            };
            if let Some((cookie_str, _uin, keyst)) = extract_qq_cookies(&w) {
                let is_fresh = initial_key.as_deref() != Some(keyst.as_str());
                if is_fresh || !synced_initial {
                    synced_initial = true;
                    if push_qq_cookie_to_sidecar(cookie_str).await {
                        let _ = app_poll.emit("qq-login-updated", serde_json::json!({ "ok": true }));
                        if is_fresh {
                            let _ = w.destroy();
                            break;
                        }
                    }
                }
            }
        }
    });

    Ok("created".to_string())
}

pub fn close_qq_login_window(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(QQ_WINDOW_LABEL) {
        let _ = win.destroy();
    }
    Ok(())
}
