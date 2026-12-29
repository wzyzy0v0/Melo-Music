pub mod browse;
pub mod client;
pub mod crypto;
pub mod detail;
pub mod wiki;

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use client::{normalize_song, upgrade_cover_url, NeteaseClient};
use qrcode::{render::svg, QrCode};
use serde::Deserialize;
use serde_json::{json, Value};

pub fn router(client: NeteaseClient) -> Router {
    Router::new()
        .route("/api/netease/account", get(account_handler))
        .route("/api/netease/login/qr/create", post(qr_create_handler))
        .route("/api/netease/login/qr/check", get(qr_check_handler))
        .route("/api/netease/login/cookie", post(login_cookie_handler))
        .route("/api/netease/logout", post(logout_handler))
        .route("/api/netease/search", get(search_handler))
        .route("/api/netease/user/playlists", get(user_playlists_handler))
        .route("/api/netease/playlist/tracks", get(playlist_tracks_handler))
        .route("/api/netease/lyric", get(lyric_handler))
        .route("/api/netease/likelist", get(likelist_handler))
        .route("/api/netease/like", post(like_handler))
        .route("/api/netease/song/url", get(browse::song_url_handler))
        .route("/api/netease/song/qualities", get(browse::song_qualities_handler))
        .route("/api/netease/recommend/songs", get(browse::recommend_songs_handler))
        .route("/api/netease/recommend/playlists", get(browse::recommend_playlists_handler))
        .route("/api/netease/home/feed", get(browse::home_feed_handler))
        .route("/api/netease/toplists", get(browse::toplists_handler))
        .route("/api/netease/personal_fm", get(browse::personal_fm_handler))
        .route("/api/netease/heartbeat", get(browse::heartbeat_handler))
        .route("/api/netease/artist/detail", get(detail::artist_detail_handler))
        .route("/api/netease/album/detail", get(detail::album_detail_handler))
        .route("/api/netease/song/comments", get(detail::song_comments_handler))
        .route("/api/netease/resource/comments", get(detail::resource_comments_handler))
        .route("/api/netease/user/record", get(detail::user_record_handler))
        .route("/api/netease/cloud", get(detail::cloud_handler))
        .route("/api/netease/playlist/add", post(detail::playlist_add_handler))
        .route("/api/netease/scrobble", post(detail::scrobble_handler))
        .route("/api/netease/song/wiki", get(wiki::song_wiki_handler))
        .with_state(client)
}

fn build_profile_json(status: &Value) -> Option<Value> {
    let profile = status
        .get("profile")
        .or_else(|| status.get("data").and_then(|d| d.get("profile")))?;
    if profile.is_null() {
        return None;
    }
    let account = status
        .get("account")
        .or_else(|| status.get("data").and_then(|d| d.get("account")));
    let vip_type = profile
        .get("vipType")
        .and_then(|v| v.as_i64())
        .filter(|n| *n > 0)
        .or_else(|| account.and_then(|a| a.get("vipType")).and_then(|v| v.as_i64()))
        .unwrap_or(0);
    let avatar = profile
        .get("avatarUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    Some(json!({
        "userId": profile.get("userId").cloned().unwrap_or(Value::Null),
        "nickname": profile.get("nickname").and_then(|v| v.as_str()).unwrap_or(""),
        "avatarUrl": upgrade_cover_url(avatar),
        "signature": profile.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
        "vipType": vip_type,
    }))
}

async fn account_handler(State(ncm): State<NeteaseClient>) -> Response {
    if ncm.current_cookie().is_empty() {
        return Json(json!({ "loggedIn": false, "profile": null })).into_response();
    }
    match ncm.weapi_post("/weapi/w/nuser/account/get", json!({})).await {
        Ok((body, _)) => match build_profile_json(&body) {
            Some(profile) => Json(json!({ "loggedIn": true, "profile": profile })).into_response(),
            None => Json(json!({ "loggedIn": false, "profile": null })).into_response(),
        },
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "loggedIn": false })),
        )
            .into_response(),
    }
}

async fn qr_create_handler(State(ncm): State<NeteaseClient>) -> Response {
    let key_res = match ncm
        .weapi_post("/weapi/login/qrcode/unikey", json!({ "type": 1 }))
        .await
    {
        Ok((body, _)) => body,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
                .into_response();
        }
    };
    let key = key_res
        .get("unikey")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if key.is_empty() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "无法获取网易云二维码 key" })),
        )
            .into_response();
    }
    let qrurl = format!("https://music.163.com/login?codekey={key}");
    let qrimg = QrCode::new(qrurl.as_bytes())
        .map(|code| {
            let svg_str = code
                .render::<svg::Color<'_>>()
                .min_dimensions(220, 220)
                .dark_color(svg::Color("#111111"))
                .light_color(svg::Color("#ffffff"))
                .build();
            format!("data:image/svg+xml;base64,{}", B64.encode(svg_str.as_bytes()))
        })
        .unwrap_or_default();

    Json(json!({
        "key": key,
        "qrurl": qrurl,
        "qrimg": qrimg,
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
struct QrCheckQuery {
    key: Option<String>,
}

async fn qr_check_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<QrCheckQuery>,
) -> Response {
    let key = q.key.unwrap_or_default().trim().to_string();
    if key.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing key" })),
        )
            .into_response();
    }
    match ncm
        .weapi_post("/weapi/login/qrcode/client/login", json!({ "type": 1, "key": key }))
        .await
    {
        Ok((body, set_cookies)) => {
            let code = body.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
            if code == 803 && !set_cookies.is_empty() {
                let merged = NeteaseClient::merge_set_cookies(&ncm.current_cookie(), &set_cookies);
                ncm.save_cookie(merged);
            }
            Json(json!({
                "code": code,
                "message": body.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                "nickname": body.get("nickname").and_then(|v| v.as_str()).unwrap_or(""),
                "avatarUrl": body.get("avatarUrl").and_then(|v| v.as_str()).unwrap_or(""),
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct CookieLoginReq {
    cookie: Option<String>,
}

async fn login_cookie_handler(
    State(ncm): State<NeteaseClient>,
    Json(body): Json<CookieLoginReq>,
) -> Response {
    let cookie = body.cookie.unwrap_or_default().trim().to_string();
    if cookie.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Cookie 不能为空" })),
        )
            .into_response();
    }
    ncm.save_cookie(cookie);
    match ncm.weapi_post("/weapi/w/nuser/account/get", json!({})).await {
        Ok((res_body, _)) => {
            let profile = build_profile_json(&res_body);
            Json(json!({
                "ok": profile.is_some(),
                "profile": profile,
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e })),
        )
            .into_response(),
    }
}

async fn logout_handler(State(ncm): State<NeteaseClient>) -> Response {
    if !ncm.current_cookie().is_empty() {
        let _ = ncm.weapi_post("/weapi/logout", json!({})).await;
    }
    ncm.save_cookie(String::new());
    Json(json!({ "ok": true })).into_response()
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    keywords: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
}

async fn search_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<SearchQuery>,
) -> Response {
    let keywords = q.keywords.unwrap_or_default().trim().to_string();
    if keywords.is_empty() {
        return Json(json!({ "songs": [], "total": 0 })).into_response();
    }
    let limit = q.limit.unwrap_or(30).clamp(1, 100);
    let offset = q.offset.unwrap_or(0);

    match ncm
        .weapi_post(
            "/weapi/cloudsearch/get/web",
            json!({
                "s": keywords,
                "type": 1,
                "limit": limit,
                "offset": offset,
                "total": true,
            }),
        )
        .await
    {
        Ok((body, _)) => {
            let raw_songs = body
                .get("result")
                .and_then(|r| r.get("songs"))
                .and_then(|s| s.as_array())
                .cloned()
                .unwrap_or_default();
            let songs: Vec<Value> = raw_songs.iter().map(normalize_song).collect();
            let total = body
                .get("result")
                .and_then(|r| r.get("songCount"))
                .and_then(|c| c.as_u64())
                .unwrap_or(songs.len() as u64);
            Json(json!({ "songs": songs, "total": total })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "songs": [] })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct UidQuery {
    uid: Option<String>,
}

async fn user_playlists_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<UidQuery>,
) -> Response {
    let uid = q.uid.unwrap_or_default().trim().to_string();
    if uid.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing uid" })),
        )
            .into_response();
    }
    match ncm
        .weapi_post(
            "/weapi/user/playlist",
            json!({
                "uid": uid,
                "limit": 60,
                "offset": 0,
                "includeVideo": true,
            }),
        )
        .await
    {
        Ok((body, _)) => {
            let playlists: Vec<Value> = body
                .get("playlist")
                .and_then(|p| p.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|p| {
                            let id = p
                                .get("id")
                                .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))
                                .unwrap_or_default();
                            json!({
                                "id": id,
                                "name": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                                "coverUrl": upgrade_cover_url(p.get("coverImgUrl").and_then(|v| v.as_str()).unwrap_or("")),
                                "playCount": p.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
                                "trackCount": p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0),
                                "description": p.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                                "creator": p.get("creator").and_then(|c| c.get("nickname")).and_then(|n| n.as_str()).unwrap_or(""),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Json(json!({ "playlists": playlists })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "playlists": [] })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct PlaylistTracksQuery {
    id: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

async fn playlist_tracks_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<PlaylistTracksQuery>,
) -> Response {
    let id = q.id.unwrap_or_default().trim().to_string();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing id" })),
        )
            .into_response();
    }
    let limit = q.limit.unwrap_or(200).clamp(1, 1000);
    let offset = q.offset.unwrap_or(0);
    let cache_key = format!("{id}:{offset}:{limit}:{}", ncm.cookie_tag());
    if let Some(cached) = ncm.get_playlist_cache(&cache_key) {
        return Json(cached).into_response();
    }

    let (detail_body, _) = match ncm
        .weapi_post(
            "/weapi/v6/playlist/detail",
            json!({ "id": id, "n": 100000, "s": 8 }),
        )
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e, "songs": [] })),
            )
                .into_response();
        }
    };

    let pl = detail_body.get("playlist");
    let track_ids: Vec<String> = pl
        .and_then(|p| p.get("trackIds"))
        .and_then(|t| t.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.get("id").and_then(|v| {
                        v.as_i64()
                            .map(|n| n.to_string())
                            .or_else(|| v.as_str().map(|s| s.to_string()))
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let sliced_ids: Vec<String> = track_ids
        .into_iter()
        .skip(offset)
        .take(limit)
        .collect();

    // Reuse tracks already returned by /weapi/v6/playlist/detail to skip redundant /weapi/v3/song/detail RTT
    let mut track_map = collect_embedded_playlist_tracks(&detail_body);
    let missing_ids: Vec<String> = sliced_ids
        .iter()
        .filter(|tid| !track_map.contains_key(*tid))
        .cloned()
        .collect();

    if !missing_ids.is_empty() {
        let futs = missing_ids.chunks(500).map(|chunk| {
            let ncm_ref = ncm.clone();
            let c_arr: Vec<String> = chunk
                .iter()
                .map(|tid| format!(r#"{{"id":{tid}}}"#))
                .collect();
            let c_str = format!("[{}]", c_arr.join(","));
            let ids_str = format!("[{}]", chunk.join(","));
            async move {
                ncm_ref
                    .weapi_post("/weapi/v3/song/detail", json!({ "c": c_str, "ids": ids_str }))
                    .await
            }
        });
        let results = futures_util::future::join_all(futs).await;
        for res in results {
            match res {
                Ok((song_body, _)) => {
                    if let Some(arr) = song_body.get("songs").and_then(|s| s.as_array()) {
                        let privileges = song_body
                            .get("privileges")
                            .and_then(|p| p.as_array());
                        for (idx, raw_song) in arr.iter().enumerate() {
                            let mut merged = raw_song.clone();
                            if merged.get("privilege").is_none() {
                                if let Some(priv_val) = privileges.and_then(|p| p.get(idx)) {
                                    merged["privilege"] = priv_val.clone();
                                }
                            }
                            let norm = normalize_song(&merged);
                            let sid = extract_song_id(&merged);
                            if !sid.is_empty() {
                                track_map.insert(sid, norm);
                            }
                        }
                    }
                }
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": e, "songs": [] })),
                    )
                        .into_response();
                }
            }
        }
    }

    let songs: Vec<Value> = if sliced_ids.is_empty() {
        pl.and_then(|p| p.get("tracks"))
            .and_then(|t| t.as_array())
            .map(|arr| {
                arr.iter()
                    .skip(offset)
                    .take(limit)
                    .filter_map(|raw| {
                        let sid = extract_song_id(raw);
                        track_map.get(&sid).cloned()
                    })
                    .collect()
            })
            .unwrap_or_default()
    } else {
        sliced_ids
            .iter()
            .filter_map(|tid| track_map.get(tid).cloned())
            .collect()
    };

    let playlist_json = pl.map(|p| {
        let pid = p
            .get("id")
            .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))
            .unwrap_or_default();
        let tags: Vec<Value> = p
            .get("tags")
            .and_then(|t| t.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|v| v.as_str().map(|s| !s.is_empty()).unwrap_or(false))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let update_time = p
            .get("trackUpdateTime")
            .and_then(|v| v.as_u64())
            .filter(|n| *n > 0)
            .or_else(|| p.get("updateTime").and_then(|v| v.as_u64()))
            .unwrap_or(0);
        json!({
            "id": pid,
            "name": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "coverUrl": upgrade_cover_url(p.get("coverImgUrl").and_then(|v| v.as_str()).unwrap_or("")),
            "description": p.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "trackCount": p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(songs.len() as u64),
            "creator": p.get("creator").and_then(|c| c.get("nickname")).and_then(|n| n.as_str()).unwrap_or(""),
            "creatorAvatar": upgrade_cover_url(p.get("creator").and_then(|c| c.get("avatarUrl")).and_then(|a| a.as_str()).unwrap_or("")),
            "tags": tags,
            "playCount": p.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
            "subscribedCount": p.get("subscribedCount").and_then(|v| v.as_u64()).unwrap_or(0),
            "updateTime": update_time,
            "commentCount": p.get("commentCount").and_then(|v| v.as_u64()).unwrap_or(0),
        })
    });

    let payload = json!({
        "playlist": playlist_json,
        "songs": songs,
    });
    ncm.set_playlist_cache(cache_key, payload.clone());
    Json(payload).into_response()
}

fn extract_song_id(raw: &Value) -> String {
    raw.get("id")
        .and_then(|v| {
            v.as_i64()
                .map(|n| n.to_string())
                .or_else(|| v.as_str().map(|s| s.to_string()))
        })
        .unwrap_or_default()
}

fn collect_embedded_playlist_tracks(
    detail_body: &Value,
) -> std::collections::HashMap<String, Value> {
    let mut map = std::collections::HashMap::new();
    let mut priv_by_id = std::collections::HashMap::new();
    if let Some(privs) = detail_body.get("privileges").and_then(|p| p.as_array()) {
        for pv in privs {
            let pid = extract_song_id(pv);
            if !pid.is_empty() {
                priv_by_id.insert(pid, pv.clone());
            }
        }
    }
    if let Some(arr) = detail_body
        .get("playlist")
        .and_then(|p| p.get("tracks"))
        .and_then(|t| t.as_array())
    {
        for raw_song in arr {
            let sid = extract_song_id(raw_song);
            if sid.is_empty() {
                continue;
            }
            let mut merged = raw_song.clone();
            if merged.get("privilege").is_none() {
                if let Some(pv) = priv_by_id.get(&sid) {
                    merged["privilege"] = pv.clone();
                }
            }
            map.insert(sid, normalize_song(&merged));
        }
    }
    map
}

#[derive(Debug, Deserialize)]
struct IdQuery {
    id: Option<String>,
}

async fn lyric_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<IdQuery>,
) -> Response {
    let id = q.id.unwrap_or_default().trim().to_string();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing id" })),
        )
            .into_response();
    }
    match ncm
        .eapi_post(
            "/api/song/lyric/v1",
            json!({
                "id": id,
                "cp": false,
                "tv": 0,
                "lv": 0,
                "rv": 0,
                "kv": 0,
                "yv": 0,
                "ytv": 0,
                "yrv": 0,
            }),
        )
        .await
    {
        Ok(data) => Json(json!({
            "lrc": data.get("lrc").and_then(|o| o.get("lyric")).and_then(|v| v.as_str()).unwrap_or(""),
            "yrc": data.get("yrc").and_then(|o| o.get("lyric")).and_then(|v| v.as_str()).unwrap_or(""),
            "tlyric": data.get("tlyric").and_then(|o| o.get("lyric")).and_then(|v| v.as_str()).unwrap_or(""),
            "ytlrc": data.get("ytlrc").and_then(|o| o.get("lyric")).and_then(|v| v.as_str()).unwrap_or(""),
            "romalrc": data.get("romalrc").and_then(|o| o.get("lyric")).and_then(|v| v.as_str()).unwrap_or(""),
            "yromalrc": data.get("yromalrc").and_then(|o| o.get("lyric")).and_then(|v| v.as_str()).unwrap_or(""),
        }))
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "lrc": "", "yrc": "" })),
        )
            .into_response(),
    }
}

async fn likelist_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<UidQuery>,
) -> Response {
    let uid = q.uid.unwrap_or_default().trim().to_string();
    if uid.is_empty() {
        return Json(json!({ "ids": [] })).into_response();
    }
    match ncm
        .weapi_post("/weapi/song/like/get", json!({ "uid": uid }))
        .await
    {
        Ok((body, _)) => {
            let ids: Vec<String> = body
                .get("ids")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| {
                            x.as_i64()
                                .map(|n| n.to_string())
                                .or_else(|| x.as_str().map(|s| s.to_string()))
                        })
                        .collect()
                })
                .unwrap_or_default();
            Json(json!({ "ids": ids })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "ids": [] })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
struct LikeReq {
    id: Option<Value>,
    like: Option<bool>,
}

async fn like_handler(
    State(ncm): State<NeteaseClient>,
    Json(body): Json<LikeReq>,
) -> Response {
    let id = body
        .id
        .and_then(|v| {
            v.as_i64()
                .map(|n| n.to_string())
                .or_else(|| v.as_str().map(|s| s.trim().to_string()))
        })
        .unwrap_or_default();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing id" })),
        )
            .into_response();
    }
    let like = body.like.unwrap_or(true);
    match ncm
        .weapi_post(
            "/weapi/radio/like",
            json!({
                "alg": "itembased",
                "trackId": id,
                "like": like,
                "time": "3",
            }),
        )
        .await
    {
        Ok((res_body, _)) => {
            let code = res_body.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
            Json(json!({ "ok": code == 200, "code": code })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuses_embedded_playlist_tracks_with_matching_privileges() {
        let body = json!({
            "playlist": {
                "trackIds": [{ "id": 200 }, { "id": 100 }],
                "tracks": [
                    { "id": 100, "name": "Song A", "ar": [{ "id": 1, "name": "Artist 1" }], "al": { "id": 10, "name": "Album 1" }, "dt": 180000 },
                    { "id": 200, "name": "Song B", "ar": [{ "id": 2, "name": "Artist 2" }], "al": { "id": 20, "name": "Album 2" }, "dt": 210000 }
                ]
            },
            "privileges": [
                { "id": 200, "maxbr": 999000, "playMaxBrLevel": "lossless" },
                { "id": 100, "maxbr": 320000, "playMaxBrLevel": "exhigh" }
            ]
        });

        let map = collect_embedded_playlist_tracks(&body);
        assert_eq!(map.len(), 2);
        assert_eq!(map["100"]["title"], "Song A");
        assert_eq!(map["200"]["title"], "Song B");
        let ordered: Vec<&str> = ["200", "100"]
            .iter()
            .filter_map(|id| map.get(*id).and_then(|v| v["title"].as_str()))
            .collect();
        assert_eq!(ordered, vec!["Song B", "Song A"]);
    }
}
