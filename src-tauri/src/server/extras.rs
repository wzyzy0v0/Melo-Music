use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub fn router() -> Router {
    Router::new()
        .route("/api/listenbrainz/submit", post(listenbrainz_submit_handler))
        .route("/api/ai/test", post(ai_test_handler))
        .route("/api/ai/build-playlist", post(ai_build_playlist_handler))
        .route("/api/fingerprint/identify", post(fingerprint_identify_handler))
}

fn build_http(timeout_secs: u64) -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("Melo/2.0 (https://github.com/wzyzy0v0/Melo-Music)")
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListenBrainzReq {
    token: Option<String>,
    listen_type: Option<String>,
    artist: Option<String>,
    track: Option<String>,
    album: Option<String>,
    duration_ms: Option<f64>,
}

async fn listenbrainz_submit_handler(Json(body): Json<ListenBrainzReq>) -> Response {
    let token = body.token.unwrap_or_default().trim().to_string();
    let artist = body.artist.unwrap_or_default().trim().to_string();
    let track = body.track.unwrap_or_default().trim().to_string();
    if token.is_empty() || artist.is_empty() || track.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "Missing required fields" })),
        )
            .into_response();
    }

    let is_single = body.listen_type.as_deref() == Some("single");
    let mut track_meta = json!({
        "artist_name": artist,
        "track_name": track,
    });
    if let Some(al) = body.album.filter(|s| !s.trim().is_empty()) {
        track_meta["release_name"] = Value::String(al.trim().to_string());
    }
    if let Some(dm) = body.duration_ms.filter(|d| *d > 0.0) {
        track_meta["additional_info"] = json!({ "duration_ms": dm.round() as u64 });
    }

    let mut entry = json!({ "track_metadata": track_meta });
    if is_single {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        entry["listened_at"] = json!(ts);
    }

    let payload = json!({
        "listen_type": if is_single { "single" } else { "playing_now" },
        "payload": [entry],
    });

    let client = build_http(15);
    match client
        .post("https://api.listenbrainz.org/1/submit-listens")
        .header("Authorization", format!("Token {token}"))
        .json(&payload)
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => Json(json!({ "ok": true })).into_response(),
        Ok(resp) => {
            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let txt = resp.text().await.unwrap_or_default();
            (
                status,
                Json(json!({ "ok": false, "error": if txt.is_empty() { format!("HTTP {status}") } else { txt } })),
            )
                .into_response()
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": format!("足迹提交失败: {e}") })),
        )
            .into_response(),
    }
}

async fn call_ai_model(
    provider: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    max_tokens: u32,
) -> Result<String, (StatusCode, String)> {
    let clean_base = if base_url.trim().is_empty() {
        "https://api.openai.com/v1"
    } else {
        base_url.trim().trim_end_matches('/')
    };
    let is_anthropic =
        provider.eq_ignore_ascii_case("anthropic") || clean_base.to_ascii_lowercase().contains("api.anthropic.com");
    let client = build_http(45);

    if is_anthropic {
        let endpoint = if clean_base.ends_with("/messages") {
            clean_base.to_string()
        } else {
            format!("{clean_base}/messages")
        };
        let model_name = if model.trim().is_empty() {
            "claude-3-5-haiku-latest"
        } else {
            model.trim()
        };
        let resp = client
            .post(&endpoint)
            .header("x-api-key", api_key.trim())
            .header("anthropic-version", "2023-06-01")
            .json(&json!({
                "model": model_name,
                "max_tokens": max_tokens,
                "temperature": 0.4,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": user_prompt }],
            }))
            .send()
            .await
            .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;
        let status = resp.status();
        let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
        if !status.is_success() {
            let msg = data
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Anthropic 接口请求失败: HTTP {status}"));
            return Err((
                StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
                msg,
            ));
        }
        let text = data
            .get("content")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.iter().find(|b| b.get("type").and_then(|t| t.as_str()) == Some("text")))
            .and_then(|b| b.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        return Ok(text);
    }

    let endpoint = if clean_base.ends_with("/chat/completions") {
        clean_base.to_string()
    } else {
        format!("{clean_base}/chat/completions")
    };
    let model_name = if model.trim().is_empty() {
        "gpt-4o-mini"
    } else {
        model.trim()
    };
    let resp = client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", api_key.trim()))
        .json(&json!({
            "model": model_name,
            "temperature": 0.4,
            "max_tokens": max_tokens,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt },
            ],
        }))
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;
    let status = resp.status();
    let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let msg = data
            .get("error")
            .and_then(|e| e.get("message"))
            .or_else(|| data.get("message"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("接口请求失败: HTTP {status}"));
        return Err((
            StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            msg,
        ));
    }
    let text = data
        .get("choices")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Ok(text)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiTestReq {
    provider: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
}

async fn ai_test_handler(Json(body): Json<AiTestReq>) -> Response {
    let key = body.api_key.unwrap_or_default().trim().to_string();
    if key.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "请先填写 API Key" })),
        )
            .into_response();
    }
    match call_ai_model(
        body.provider.as_deref().unwrap_or(""),
        body.base_url.as_deref().unwrap_or(""),
        &key,
        body.model.as_deref().unwrap_or(""),
        "只回复 OK 两个字母。",
        "ping",
        16,
    )
    .await
    {
        Ok(reply) => {
            let trimmed: String = reply.trim().chars().take(40).collect();
            Json(json!({ "ok": true, "reply": if trimmed.is_empty() { "OK".to_string() } else { trimmed } }))
                .into_response()
        }
        Err((status, msg)) => (status, Json(json!({ "ok": false, "error": msg }))).into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiPlaylistReq {
    provider: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    prompt: Option<String>,
    catalog: Option<Vec<Value>>,
    limit: Option<u32>,
}

async fn ai_build_playlist_handler(Json(body): Json<AiPlaylistReq>) -> Response {
    let key = body.api_key.unwrap_or_default().trim().to_string();
    let prompt = body.prompt.unwrap_or_default().trim().to_string();
    let catalog = body.catalog.unwrap_or_default();
    if key.is_empty() || prompt.is_empty() || catalog.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "请填写 API Key、选歌描述并确保曲库非空" })),
        )
            .into_response();
    }

    let limit = body.limit.unwrap_or(20).clamp(5, 40);
    let sample_lines: Vec<String> = catalog
        .iter()
        .take(260)
        .enumerate()
        .map(|(i, t)| {
            format!(
                "{i}|{} - {} ({})",
                t.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                t.get("artist").and_then(|v| v.as_str()).unwrap_or(""),
                t.get("album").and_then(|v| v.as_str()).unwrap_or("")
            )
        })
        .collect();
    let user_prompt = format!(
        "需求：{prompt}\n数量上限：{limit}\n曲库列表：\n{}",
        sample_lines.join("\n")
    );

    let content = match call_ai_model(
        body.provider.as_deref().unwrap_or(""),
        body.base_url.as_deref().unwrap_or(""),
        &key,
        body.model.as_deref().unwrap_or("gpt-4o-mini"),
        r#"你是音乐策展助手。只能从用户提供的曲库编号列表里挑选最符合要求的歌曲。只返回纯 JSON 对象：{"name":"歌单名称","indices":[0,3,5]}，不要输出任何额外解释。"#,
        &user_prompt,
        1024,
    )
    .await
    {
        Ok(c) => c,
        Err((status, msg)) => {
            return (status, Json(json!({ "ok": false, "error": msg }))).into_response();
        }
    };

    let (Some(start), Some(end)) = (content.find('{'), content.rfind('}')) else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": "模型返回格式无法解析" })),
        )
            .into_response();
    };
    let parsed: Value = match serde_json::from_str(&content[start..=end]) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "ok": false, "error": "模型返回格式无法解析" })),
            )
                .into_response();
        }
    };

    let mut seen = HashSet::new();
    let mut track_ids: Vec<Value> = Vec::new();
    if let Some(arr) = parsed.get("indices").and_then(|v| v.as_array()) {
        for idx_val in arr {
            if let Some(idx) = idx_val.as_u64().map(|n| n as usize) {
                if let Some(id) = catalog.get(idx).and_then(|t| t.get("id")) {
                    let s = id.to_string();
                    if seen.insert(s) {
                        track_ids.push(id.clone());
                    }
                }
            }
        }
    }
    let short_prompt: String = prompt.chars().take(12).collect();
    let name = parsed
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("AI 歌单 · {short_prompt}"));
    Json(json!({ "ok": true, "name": name, "trackIds": track_ids })).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FingerprintReq {
    local_path: Option<String>,
    acoust_id_key: Option<String>,
}

async fn run_fpcalc(local_path: &str) -> Option<(u64, String)> {
    let mut cmd = tokio::process::Command::new("fpcalc");
    cmd.arg("-json").arg(local_path).env_remove("MELO_VAULT_KEY").env_remove("MELO_SIDECAR_TOKEN");
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    let output = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let val: Value = serde_json::from_slice(&output.stdout).ok()?;
    let dur = val.get("duration")?.as_f64()?.round() as u64;
    let fp = val.get("fingerprint")?.as_str()?.to_string();
    if fp.is_empty() || dur == 0 {
        None
    } else {
        Some((dur, fp))
    }
}

async fn fingerprint_identify_handler(Json(body): Json<FingerprintReq>) -> Response {
    let local_path = body.local_path.unwrap_or_default().trim().to_string();
    if local_path.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "缺少本地文件路径" })),
        )
            .into_response();
    }
    let Some((duration, fingerprint)) = run_fpcalc(&local_path).await else {
        return Json(json!({
            "ok": false,
            "fpcalcMissing": true,
            "error": "未检测到本机 fpcalc 工具，已自动回退到多源元信息匹配",
        }))
        .into_response();
    };
    let client_key = body
        .acoust_id_key
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "8XaBELgH".to_string());

    let client = build_http(15);
    match client
        .get("https://api.acoustid.org/v2/lookup")
        .query(&[
            ("client", client_key),
            ("meta", "recordings+releasegroups+compress".to_string()),
            ("duration", duration.to_string()),
            ("fingerprint", fingerprint),
        ])
        .send()
        .await
    {
        Ok(resp) => {
            let data: Value = resp.json().await.unwrap_or_else(|_| json!({}));
            let top = data
                .get("results")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|r| r.get("recordings"))
                .and_then(|v| v.as_array())
                .and_then(|a| a.first());
            let Some(rec) = top else {
                return Json(json!({ "ok": false, "error": "声纹库暂未命中该音频" })).into_response();
            };
            let artist: String = rec
                .get("artists")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| a.get("name").and_then(|n| n.as_str()).filter(|s| !s.is_empty()))
                        .collect::<Vec<_>>()
                        .join(" / ")
                })
                .unwrap_or_default();
            let album = rec
                .get("releasegroups")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|rg| rg.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            Json(json!({
                "ok": true,
                "title": rec.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "artist": artist,
                "album": album,
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": format!("指纹识别请求失败: {e}") })),
        )
            .into_response(),
    }
}
