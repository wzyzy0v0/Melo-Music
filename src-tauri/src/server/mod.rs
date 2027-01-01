pub mod ai_stem;
pub mod cache;
pub mod cloud;
pub mod components_ext;
pub mod extras;
pub mod lx;
pub mod lyrics;
pub mod media;
pub mod netease;
pub mod paths;
pub mod playlist_import;
pub mod remote;
pub mod vault;

use ai_stem::AiStemService;
use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use cache::AudioCacheService;
use cloud::CloudLibraryService;
use lx::LxManager;
use lyrics::LyricsService;
use media::MediaService;
use netease::client::NeteaseClient;
use paths::MeloPaths;
use remote::RemoteControlService;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

/// 合法的桌面端/开发期 Origin 白名单
const ALLOWED_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
];

/// 允许通过 `?token=` 鉴权的 GET 媒体/图片流路由（`<audio>` / `<img>` 无法附加自定义请求头）
const QUERY_TOKEN_ROUTES: &[&str] = &[
    "/api/local-audio",
    "/api/audio-proxy",
    "/api/cover-proxy",
    "/api/cloud/stream",
    "/api/cloud/cover",
    "/api/automix/stem-file",
];

#[derive(Debug, Clone)]
pub struct GatewayConfig {
    pub listen_port: u16,
    pub auth_token: String,
}

#[derive(Clone)]
struct GatewayState {
    bound_port: u16,
    auth_token: Arc<str>,
    audio_cache: AudioCacheService,
    media: MediaService,
    netease: NeteaseClient,
    lx: LxManager,
    lyrics: LyricsService,
    cloud: CloudLibraryService,
    remote: RemoteControlService,
    ai_stem: AiStemService,
}

pub struct GatewayHandle {
    #[allow(dead_code)]
    pub bound_port: u16,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
}

impl GatewayHandle {
    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.shutdown_tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
    }
}

impl Drop for GatewayHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_allowed_host(host_header: &str, expected_port: u16) -> bool {
    let h = host_header.trim().to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    let candidates = [
        format!("127.0.0.1:{expected_port}"),
        format!("localhost:{expected_port}"),
        format!("[::1]:{expected_port}"),
    ];
    candidates.iter().any(|c| h == *c)
}

fn is_allowed_origin(origin: &str) -> bool {
    ALLOWED_ORIGINS.contains(&origin)
}

fn extract_query_token(query: Option<&str>) -> Option<&str> {
    let q = query?;
    for part in q.split('&') {
        if let Some(val) = part.strip_prefix("token=") {
            if !val.is_empty() {
                return Some(val);
            }
        }
    }
    None
}

fn apply_cors_headers(headers: &mut HeaderMap, origin: Option<&str>) {
    if let Some(orig) = origin {
        if is_allowed_origin(orig) {
            if let Ok(hv) = HeaderValue::from_str(orig) {
                headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, hv);
            }
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_CREDENTIALS,
                HeaderValue::from_static("true"),
            );
        }
    }
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Length, Content-Range, Accept-Ranges"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, PUT, DELETE, PATCH, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, X-Melo-Token, Range"),
    );
}

fn forbidden_json(msg: &str, origin: Option<&str>) -> Response {
    let mut resp = (
        StatusCode::FORBIDDEN,
        Json(json!({ "ok": false, "error": msg })),
    )
        .into_response();
    apply_cors_headers(resp.headers_mut(), origin);
    resp
}

async fn security_middleware(
    State(state): State<GatewayState>,
    req: Request,
    next: Next,
) -> Response {
    // 1. 严格校验 Host，拦截 DNS Rebinding
    let host_ok = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(|h| is_allowed_host(h, state.bound_port))
        .unwrap_or(false);
    if !host_ok {
        return forbidden_json("Forbidden: invalid Host header", None);
    }

    // 2. 严格校验 Origin（存在但不在白名单内时一律拒绝）
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    if let Some(ref orig) = origin {
        if !is_allowed_origin(orig) {
            return forbidden_json("Forbidden: origin not allowed", None);
        }
    }

    if req.method() == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut(), origin.as_deref());
        return resp;
    }

    // 3. Token 鉴权（fail-closed）
    let path = req.uri().path();
    let is_health = req.method() == Method::GET && path == "/api/health";
    if !is_health {
        let expected = state.auth_token.as_bytes();
        if expected.is_empty() {
            return forbidden_json("Forbidden: gateway token not configured", origin.as_deref());
        }

        let header_ok = req
            .headers()
            .get("x-melo-token")
            .and_then(|v| v.to_str().ok())
            .map(|t| constant_time_eq(t.trim().as_bytes(), expected))
            .unwrap_or(false);

        let query_ok = !header_ok
            && req.method() == Method::GET
            && QUERY_TOKEN_ROUTES.contains(&path)
            && extract_query_token(req.uri().query())
                .map(|t| constant_time_eq(t.as_bytes(), expected))
                .unwrap_or(false);

        if !header_ok && !query_ok {
            return forbidden_json("Forbidden: invalid sidecar token", origin.as_deref());
        }
    }

    let mut resp = next.run(req).await;
    apply_cors_headers(resp.headers_mut(), origin.as_deref());
    resp
}

async fn health_handler() -> impl IntoResponse {
    Json(json!({
        "ok": true,
        "service": "melo-rust-gateway",
        "version": env!("CARGO_PKG_VERSION"),
        "rustGateway": true,
        "mode": "native-rust",
    }))
}

async fn not_found_handler() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "ok": false, "error": "API route not found" })),
    )
}

fn build_router(state: GatewayState) -> Router {
    let cache_router = Router::new()
        .route("/api/cache/stats", get(cache::stats_handler))
        .route("/api/cache/config", axum::routing::post(cache::config_handler))
        .route("/api/cache/clear", axum::routing::post(cache::clear_handler))
        .route("/api/cache/has", get(cache::has_handler))
        .route("/api/cache/check", axum::routing::post(cache::check_handler))
        .route("/api/cache/prefetch", axum::routing::post(cache::prefetch_handler))
        .with_state(state.audio_cache.clone());

    let media_router = Router::new()
        .route("/api/local-dirs", axum::routing::post(media::local_dirs_handler))
        .route("/api/local-audio", get(media::local_audio_handler))
        .route("/api/cover-proxy", get(media::cover_proxy_handler))
        .route("/api/audio-proxy", get(media::audio_proxy_handler))
        .with_state(state.media.clone());

    Router::new()
        .route("/api/health", get(health_handler))
        .merge(cache_router)
        .merge(media_router)
        .fallback(not_found_handler)
        .with_state(state.clone())
        .merge(netease::router(state.netease.clone()))
        .merge(lx::router(state.lx.clone()))
        .merge(lyrics::router(state.lyrics.clone()))
        .merge(playlist_import::router(state.netease.clone()))
        .merge(cloud::router(state.cloud.clone()))
        .merge(remote::router(state.remote.clone()))
        .merge(ai_stem::router(state.ai_stem.clone()))
        .merge(extras::router())
        .layer(middleware::from_fn_with_state(state, security_middleware))
}

/// 同步绑定 `127.0.0.1:<listen_port>` 并启动纯 Rust 内嵌 axum 后端（无 Node sidecar）
pub fn spawn_gateway(config: GatewayConfig) -> Result<GatewayHandle, String> {
    let std_listener = std::net::TcpListener::bind(("127.0.0.1", config.listen_port))
        .map_err(|e| format!("无法绑定本地网关端口 {}: {}", config.listen_port, e))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|e| format!("配置网关监听套接字失败: {}", e))?;
    let bound_port = std_listener
        .local_addr()
        .map_err(|e| format!("获取网关监听端口失败: {}", e))?
        .port();

    let paths = MeloPaths::default_paths();
    paths.init_and_migrate(&MeloPaths::default_legacy_dirs());
    let audio_cache = AudioCacheService::new(paths.clone());
    let media = MediaService::new(audio_cache.clone());
    let vault_key = crate::dpapi::load_or_create_vault_key()
        .ok()
        .and_then(|hex_str| vault::parse_vault_key_hex(&hex_str));
    let netease = NeteaseClient::new(&paths, vault_key);
    let lx = LxManager::new(&paths);
    let lyrics = LyricsService::new(&paths);
    let cloud = CloudLibraryService::new(&paths, vault_key, bound_port, config.auth_token.clone());
    let remote = RemoteControlService::default();
    let ai_stem = AiStemService::new(&paths, bound_port, config.auth_token.clone());

    let state = GatewayState {
        bound_port,
        auth_token: Arc::<str>::from(config.auth_token),
        audio_cache,
        media,
        netease,
        lx,
        lyrics,
        cloud,
        remote,
        ai_stem,
    };

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    tauri::async_runtime::spawn(async move {
        let Ok(listener) = tokio::net::TcpListener::from_std(std_listener) else {
            return;
        };
        let app = build_router(state);
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
    });

    Ok(GatewayHandle {
        bound_port,
        shutdown_tx: Mutex::new(Some(shutdown_tx)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn spawn_test_gateway(token: &str) -> (u16, oneshot::Sender<()>, std::path::PathBuf) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("melo-gw-test-{port}-{nanos}"));
        let paths = MeloPaths::from_root(root.clone());
        paths.init_and_migrate(&[]);
        let audio_cache = AudioCacheService::new(paths.clone());
        let media = MediaService::new(audio_cache.clone());
        let netease = NeteaseClient::new(&paths, None);
        let lx = LxManager::new(&paths);
        let lyrics = LyricsService::new(&paths);
        let cloud = CloudLibraryService::new(&paths, None, port, token.to_string());
        let remote = RemoteControlService::default();
        let ai_stem = AiStemService::new(&paths, port, token.to_string());
        let state = GatewayState {
            bound_port: port,
            auth_token: Arc::<str>::from(token),
            audio_cache,
            media,
            netease,
            lx,
            lyrics,
            cloud,
            remote,
            ai_stem,
        };
        let (tx, rx) = oneshot::channel();
        tokio::spawn(async move {
            let _ = axum::serve(listener, build_router(state))
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
        });
        (port, tx, root)
    }

    #[tokio::test]
    async fn health_endpoint_reports_native_rust_and_rejects_bad_host() {
        let (port, shutdown, root) = spawn_test_gateway("secret-token").await;
        let client = reqwest::Client::new();

        let ok_resp = client
            .get(format!("http://127.0.0.1:{port}/api/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let body: serde_json::Value = ok_resp.json().await.unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["rustGateway"], true);
        assert_eq!(body["mode"], "native-rust");

        let bad_host = client
            .get(format!("http://127.0.0.1:{port}/api/health"))
            .header("Host", "evil.example:41920")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_host.status(), StatusCode::FORBIDDEN);

        let _ = shutdown.send(());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn auth_is_fail_closed_and_restricts_query_token_to_media_routes() {
        let (empty_port, empty_sd, empty_root) = spawn_test_gateway("").await;
        let client = reqwest::Client::new();
        let r = client
            .get(format!("http://127.0.0.1:{empty_port}/api/cache/stats"))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        let _ = empty_sd.send(());
        let _ = std::fs::remove_dir_all(&empty_root);

        let token = "valid-test-token-123456";
        let (port, sd, root) = spawn_test_gateway(token).await;

        let bad_hdr = client
            .get(format!("http://127.0.0.1:{port}/api/cache/stats"))
            .header("X-Melo-Token", "wrong")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_hdr.status(), StatusCode::FORBIDDEN);

        let query_on_api = client
            .get(format!("http://127.0.0.1:{port}/api/cache/stats?token={token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(query_on_api.status(), StatusCode::FORBIDDEN);

        // Native media route allows query token (returns 400 missing key instead of 403)
        let query_on_media = client
            .get(format!(
                "http://127.0.0.1:{port}/api/automix/stem-file?token={token}"
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(query_on_media.status(), StatusCode::BAD_REQUEST);

        // Unknown routes return clean 404 JSON
        let not_found = client
            .get(format!("http://127.0.0.1:{port}/api/does-not-exist"))
            .header("X-Melo-Token", token)
            .send()
            .await
            .unwrap();
        assert_eq!(not_found.status(), StatusCode::NOT_FOUND);

        let _ = sd.send(());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn cors_rejects_untrusted_origin_and_allows_tauri_origin() {
        let (port, shutdown, root) = spawn_test_gateway("secret-token").await;
        let client = reqwest::Client::new();

        let bad_origin = client
            .get(format!("http://127.0.0.1:{port}/api/health"))
            .header("Origin", "https://evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);

        let good_origin = client
            .get(format!("http://127.0.0.1:{port}/api/health"))
            .header("Origin", "http://tauri.localhost")
            .send()
            .await
            .unwrap();
        assert_eq!(good_origin.status(), StatusCode::OK);
        assert_eq!(
            good_origin
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("http://tauri.localhost")
        );

        let _ = shutdown.send(());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn native_local_audio_range_cover_ssrf_and_cache_routes_work() {
        let token = "native-route-token";
        let (port, sd, root) = spawn_test_gateway(token).await;
        let client = reqwest::Client::new();

        let lib_dir = root.join("music");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(&lib_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        let allowed_file = lib_dir.join("demo.mp3");
        let outside_file = outside_dir.join("secret.mp3");
        std::fs::write(&allowed_file, b"ID3-0123456789abcdef").unwrap();
        std::fs::write(&outside_file, b"ID3-secret").unwrap();

        let reg = client
            .post(format!("http://127.0.0.1:{port}/api/local-dirs"))
            .header("X-Melo-Token", token)
            .json(&json!({ "dirs": [lib_dir.to_string_lossy()], "replace": true }))
            .send()
            .await
            .unwrap();
        assert_eq!(reg.status(), StatusCode::OK);

        let ok_range = client
            .get(format!("http://127.0.0.1:{port}/api/local-audio"))
            .query(&[("path", allowed_file.to_string_lossy().as_ref()), ("token", token)])
            .header("Range", "bytes=4-7")
            .send()
            .await
            .unwrap();
        assert_eq!(ok_range.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            ok_range.headers().get("content-range").and_then(|v| v.to_str().ok()),
            Some("bytes 4-7/20")
        );
        assert_eq!(&ok_range.bytes().await.unwrap()[..], b"0123");

        let blocked = client
            .get(format!("http://127.0.0.1:{port}/api/local-audio"))
            .query(&[("path", outside_file.to_string_lossy().as_ref()), ("token", token)])
            .send()
            .await
            .unwrap();
        assert_eq!(blocked.status(), StatusCode::FORBIDDEN);

        let bad_cover = client
            .get(format!("http://127.0.0.1:{port}/api/cover-proxy"))
            .query(&[("url", "http://127.0.0.1:80/a.jpg"), ("token", token)])
            .send()
            .await
            .unwrap();
        assert_eq!(bad_cover.status(), StatusCode::FORBIDDEN);

        let stats = client
            .get(format!("http://127.0.0.1:{port}/api/cache/stats"))
            .header("X-Melo-Token", token)
            .send()
            .await
            .unwrap();
        assert_eq!(stats.status(), StatusCode::OK);
        let stats_json: serde_json::Value = stats.json().await.unwrap();
        assert_eq!(stats_json["ok"], true);
        assert_eq!(stats_json["audioFiles"], 0);

        let bad_prefetch = client
            .post(format!("http://127.0.0.1:{port}/api/cache/prefetch"))
            .header("X-Melo-Token", token)
            .json(&json!({ "cacheKey": "k1", "url": "http://127.0.0.1:9/no.mp3" }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_prefetch.status(), StatusCode::FORBIDDEN);
        let bad_prefetch_json: serde_json::Value = bad_prefetch.json().await.unwrap();
        assert_eq!(bad_prefetch_json["ok"], false);
        assert_eq!(bad_prefetch_json["cached"], false);

        let _ = sd.send(());
        let _ = std::fs::remove_dir_all(&root);
    }
}
