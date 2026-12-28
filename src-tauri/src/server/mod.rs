pub mod cache;
pub mod cloud;
pub mod extras;
pub mod lx;
pub mod lyrics;
pub mod media;
pub mod netease;
pub mod paths;
pub mod playlist_import;
pub mod remote;
pub mod vault;

use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use cache::AudioCacheService;
use cloud::CloudLibraryService;
use futures_util::TryStreamExt;
use lx::LxManager;
use lyrics::LyricsService;
use media::MediaService;
use netease::client::NeteaseClient;
use paths::MeloPaths;
use remote::RemoteControlService;
use reqwest::redirect::Policy;
use serde_json::json;
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::oneshot;

/// 合法的桌面端/开发期 Origin 白名单，与 `sidecar/security.mjs` 保持一致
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
    pub legacy_upstream_port: u16,
    pub auth_token: String,
}

#[derive(Clone)]
struct GatewayState {
    bound_port: u16,
    legacy_upstream_port: u16,
    auth_token: Arc<str>,
    client: reqwest::Client,
    audio_cache: AudioCacheService,
    media: MediaService,
    netease: NeteaseClient,
    lx: LxManager,
    lyrics: LyricsService,
    cloud: CloudLibraryService,
    remote: RemoteControlService,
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

fn build_proxy_client() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_millis(800))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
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

fn is_hop_by_hop_header(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

fn is_cors_header(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "access-control-allow-origin"
            | "access-control-allow-credentials"
            | "access-control-expose-headers"
            | "access-control-allow-methods"
            | "access-control-allow-headers"
            | "vary"
    )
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

fn forbidden_json(msg: &str) -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({ "ok": false, "error": msg })),
    )
        .into_response()
}

fn is_tcp_reachable(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok()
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
        return forbidden_json("Forbidden: invalid Host header");
    }

    // 2. 严格校验 Origin（存在但不在白名单内时一律拒绝）
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    if let Some(ref orig) = origin {
        if !is_allowed_origin(orig) {
            return forbidden_json("Forbidden: origin not allowed");
        }
    }

    // 处理 CORS 预检请求
    if req.method() == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut(), origin.as_deref());
        return resp;
    }

    // 3. Token 鉴权（fail-closed：未配置 token 时也拒绝一切非健康检查请求）
    let path = req.uri().path();
    let is_health = req.method() == Method::GET && path == "/api/health";
    if !is_health {
        let expected = state.auth_token.as_bytes();
        if expected.is_empty() {
            return forbidden_json("Forbidden: gateway token not configured");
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
            return forbidden_json("Forbidden: invalid sidecar token");
        }
    }

    let mut resp = next.run(req).await;
    apply_cors_headers(resp.headers_mut(), origin.as_deref());
    resp
}

async fn health_handler(State(state): State<GatewayState>) -> impl IntoResponse {
    let legacy_online = is_tcp_reachable(state.legacy_upstream_port);
    Json(json!({
        "ok": true,
        "service": "melo-rust-gateway",
        "version": env!("CARGO_PKG_VERSION"),
        "rustGateway": true,
        "legacySidecarPort": state.legacy_upstream_port,
        "legacySidecarOnline": legacy_online,
    }))
}

async fn proxy_to_legacy(State(state): State<GatewayState>, req: Request) -> Response {
    let (parts, body) = req.into_parts();
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/");
    let target_url = format!("http://127.0.0.1:{}{}", state.legacy_upstream_port, path_and_query);

    let body_bytes = match axum::body::to_bytes(body, 64 * 1024 * 1024).await {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(json!({ "ok": false, "error": format!("Request body error: {e}") })),
            )
                .into_response();
        }
    };

    let mut fwd_headers = HeaderMap::new();
    for (name, val) in &parts.headers {
        if name == header::HOST || name == header::CONTENT_LENGTH || is_hop_by_hop_header(name) {
            continue;
        }
        fwd_headers.append(name.clone(), val.clone());
    }
    if let Ok(hv) = HeaderValue::from_str(&state.auth_token) {
        fwd_headers.insert(HeaderName::from_static("x-melo-token"), hv);
    }

    let mut last_err: Option<reqwest::Error> = None;
    let mut upstream_resp: Option<reqwest::Response> = None;

    for attempt in 0..15 {
        let mut req_builder = state
            .client
            .request(parts.method.clone(), &target_url)
            .headers(fwd_headers.clone());
        if !body_bytes.is_empty() {
            req_builder = req_builder.body(body_bytes.clone());
        }
        match req_builder.send().await {
            Ok(resp) => {
                upstream_resp = Some(resp);
                break;
            }
            Err(err) => {
                let retryable = err.is_connect();
                last_err = Some(err);
                if retryable && attempt < 14 {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
                break;
            }
        }
    }

    let Some(resp) = upstream_resp else {
        let msg = last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "unknown upstream error".to_string());
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": format!("Legacy sidecar unavailable: {msg}") })),
        )
            .into_response();
    };

    let status = resp.status();
    let mut resp_headers = HeaderMap::new();
    for (name, val) in resp.headers() {
        if is_hop_by_hop_header(name) || is_cors_header(name) {
            continue;
        }
        resp_headers.append(name.clone(), val.clone());
    }

    let stream = resp
        .bytes_stream()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e));
    let mut out = Response::new(Body::from_stream(stream));
    *out.status_mut() = status;
    *out.headers_mut() = resp_headers;
    out
}

fn build_router(state: GatewayState) -> Router {
    let cache_router = Router::new()
        .route("/api/cache/stats", get(cache::stats_handler))
        .route("/api/cache/config", post(cache::config_handler))
        .route("/api/cache/clear", post(cache::clear_handler))
        .route("/api/cache/has", get(cache::has_handler))
        .route("/api/cache/check", post(cache::check_handler))
        .route("/api/cache/prefetch", post(cache::prefetch_handler))
        .with_state(state.audio_cache.clone());

    let media_router = Router::new()
        .route("/api/local-dirs", post(media::local_dirs_handler))
        .route("/api/local-audio", get(media::local_audio_handler))
        .route("/api/cover-proxy", get(media::cover_proxy_handler))
        .route("/api/audio-proxy", get(media::audio_proxy_handler))
        .with_state(state.media.clone());

    Router::new()
        .route("/api/health", get(health_handler))
        .merge(cache_router)
        .merge(media_router)
        .fallback(proxy_to_legacy)
        .with_state(state.clone())
        .merge(netease::router(state.netease.clone()))
        .merge(lx::router(state.lx.clone()))
        .merge(lyrics::router(state.lyrics.clone()))
        .merge(playlist_import::router(state.netease.clone()))
        .merge(cloud::router(state.cloud.clone()))
        .merge(remote::router(state.remote.clone()))
        .merge(extras::router())
        .layer(middleware::from_fn_with_state(state, security_middleware))
}

/// 同步绑定 `127.0.0.1:<listen_port>` 后在独立异步任务中启动 axum 网关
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

    let state = GatewayState {
        bound_port,
        legacy_upstream_port: config.legacy_upstream_port,
        auth_token: Arc::<str>::from(config.auth_token),
        client: build_proxy_client(),
        audio_cache,
        media,
        netease,
        lx,
        lyrics,
        cloud,
        remote,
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
    use axum::routing::post;
    use tokio::net::TcpListener;

    async fn spawn_test_gateway(legacy_port: u16, token: &str) -> (u16, oneshot::Sender<()>, std::path::PathBuf) {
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
        let state = GatewayState {
            bound_port: port,
            legacy_upstream_port: legacy_port,
            auth_token: Arc::<str>::from(token),
            client: build_proxy_client(),
            audio_cache,
            media,
            netease,
            lx,
            lyrics,
            cloud,
            remote,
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

    async fn spawn_mock_legacy(expected_token: String) -> (u16, oneshot::Sender<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = Router::new()
            .route(
                "/api/automix/stem-file",
                get(move |headers: HeaderMap| {
                    let expected = expected_token.clone();
                    async move {
                        let got = headers
                            .get("x-melo-token")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if got != expected {
                            return StatusCode::FORBIDDEN.into_response();
                        }
                        let data = b"0123456789abcdef";
                        if headers.get(header::RANGE).and_then(|v| v.to_str().ok())
                            == Some("bytes=0-3")
                        {
                            return (
                                StatusCode::PARTIAL_CONTENT,
                                [
                                    (header::CONTENT_RANGE, "bytes 0-3/16"),
                                    (header::ACCEPT_RANGES, "bytes"),
                                    (header::CONTENT_TYPE, "audio/mpeg"),
                                ],
                                &data[0..4],
                            )
                                .into_response();
                        }
                        (StatusCode::OK, data.as_slice()).into_response()
                    }
                }),
            )
            .route(
                "/api/echo",
                post(|Json(payload): Json<serde_json::Value>| async move {
                    Json(json!({ "echoed": payload }))
                }),
            );
        let (tx, rx) = oneshot::channel();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await;
        });
        (port, tx)
    }

    #[tokio::test]
    async fn health_endpoint_works_without_token_and_rejects_bad_host() {
        let (port, shutdown, root) = spawn_test_gateway(59999, "secret-token").await;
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
        assert_eq!(body["legacySidecarPort"], 59999);

        // DNS rebinding Host 校验拦截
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
        // 1. 空 token 配置下严格 fail-closed
        let (empty_port, empty_sd, empty_root) = spawn_test_gateway(59998, "").await;
        let client = reqwest::Client::new();
        let r = client
            .get(format!("http://127.0.0.1:{empty_port}/api/echo"))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        let _ = empty_sd.send(());
        let _ = std::fs::remove_dir_all(&empty_root);

        // 2. 非空 token 校验：错误 token 拒绝、非媒体路由 query token 拒绝、媒体路由 query token 放行
        let token = "valid-test-token-123456";
        let (legacy_port, legacy_sd) = spawn_mock_legacy(token.to_string()).await;
        let (port, sd, root) = spawn_test_gateway(legacy_port, token).await;

        let bad_hdr = client
            .get(format!("http://127.0.0.1:{port}/api/automix/stem-file"))
            .header("X-Melo-Token", "wrong")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_hdr.status(), StatusCode::FORBIDDEN);

        let query_on_api = client
            .get(format!("http://127.0.0.1:{port}/api/echo?token={token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(query_on_api.status(), StatusCode::FORBIDDEN);

        let query_on_media = client
            .get(format!(
                "http://127.0.0.1:{port}/api/automix/stem-file?token={token}"
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(query_on_media.status(), StatusCode::OK);

        let _ = sd.send(());
        let _ = legacy_sd.send(());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn cors_rejects_untrusted_origin_and_allows_tauri_origin() {
        let (port, shutdown, root) = spawn_test_gateway(59997, "secret-token").await;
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
    async fn proxies_post_json_and_range_206_streaming_to_legacy_upstream() {
        let token = "proxy-secret-token";
        let (legacy_port, legacy_sd) = spawn_mock_legacy(token.to_string()).await;
        let (port, sd, root) = spawn_test_gateway(legacy_port, token).await;
        let client = reqwest::Client::new();

        // POST JSON 透传
        let echo = client
            .post(format!("http://127.0.0.1:{port}/api/echo"))
            .header("X-Melo-Token", token)
            .json(&json!({ "hello": "melo-2.0" }))
            .send()
            .await
            .unwrap();
        assert_eq!(echo.status(), StatusCode::OK);
        let echo_json: serde_json::Value = echo.json().await.unwrap();
        assert_eq!(echo_json["echoed"]["hello"], "melo-2.0");

        // GET Range 206 流式透传（通过尚未迁移的媒体路由 /api/automix/stem-file）
        let range_resp = client
            .get(format!(
                "http://127.0.0.1:{port}/api/automix/stem-file?token={token}"
            ))
            .header("Range", "bytes=0-3")
            .send()
            .await
            .unwrap();
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_resp
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok()),
            Some("bytes 0-3/16")
        );
        let chunk = range_resp.bytes().await.unwrap();
        assert_eq!(&chunk[..], b"0123");

        let _ = sd.send(());
        let _ = legacy_sd.send(());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn native_local_audio_range_cover_ssrf_and_cache_routes_work() {
        let token = "native-route-token";
        let (port, sd, root) = spawn_test_gateway(59996, token).await;
        let client = reqwest::Client::new();

        // 准备受控曲库文件与越界文件
        let lib_dir = root.join("music");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(&lib_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        let allowed_file = lib_dir.join("demo.mp3");
        let outside_file = outside_dir.join("secret.mp3");
        std::fs::write(&allowed_file, b"ID3-0123456789abcdef").unwrap();
        std::fs::write(&outside_file, b"ID3-secret").unwrap();

        // 注册曲库白名单
        let reg = client
            .post(format!("http://127.0.0.1:{port}/api/local-dirs"))
            .header("X-Melo-Token", token)
            .json(&json!({ "dirs": [lib_dir.to_string_lossy()], "replace": true }))
            .send()
            .await
            .unwrap();
        assert_eq!(reg.status(), StatusCode::OK);

        // 合法文件 Range 206 原生直出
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

        // 越界文件严格拒绝 403
        let blocked = client
            .get(format!("http://127.0.0.1:{port}/api/local-audio"))
            .query(&[("path", outside_file.to_string_lossy().as_ref()), ("token", token)])
            .send()
            .await
            .unwrap();
        assert_eq!(blocked.status(), StatusCode::FORBIDDEN);

        // cover-proxy 拦截非白名单域名 / 私网 IP
        let bad_cover = client
            .get(format!("http://127.0.0.1:{port}/api/cover-proxy"))
            .query(&[("url", "http://127.0.0.1:80/a.jpg"), ("token", token)])
            .send()
            .await
            .unwrap();
        assert_eq!(bad_cover.status(), StatusCode::FORBIDDEN);

        // cache stats 与 prefetch 失败不虚高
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
