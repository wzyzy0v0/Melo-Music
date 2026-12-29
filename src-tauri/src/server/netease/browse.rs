use crate::server::netease::client::{normalize_song, upgrade_cover_url, NeteaseClient};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Debug, Deserialize)]
pub struct SongUrlQuery {
    pub id: Option<String>,
    pub level: Option<String>,
    pub fresh: Option<String>,
}

pub async fn song_url_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<SongUrlQuery>,
) -> Response {
    let id = q.id.unwrap_or_default().trim().to_string();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing id" })),
        )
            .into_response();
    }
    let level = q
        .level
        .unwrap_or_else(|| "exhigh".to_string())
        .trim()
        .to_string();
    let fresh = q.fresh.as_deref() == Some("1");
    let cache_key = format!("{id}:{level}:{}", ncm.cookie_tag());

    if !fresh {
        if let Some(cached) = ncm.get_song_url_cache(&cache_key) {
            return Json(cached).into_response();
        }
    }

    match ncm
        .eapi_post(
            "/api/song/enhance/player/url/v1",
            json!({
                "ids": format!("[{id}]"),
                "level": level,
                "encodeType": "flac",
            }),
        )
        .await
    {
        Ok(data) => {
            let item = data
                .get("data")
                .and_then(|d| d.as_array())
                .and_then(|a| a.first());
            let raw_url = item
                .and_then(|it| it.get("url"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if raw_url.is_empty() {
                return Json(json!({
                    "url": Value::Null,
                    "isTrial": false,
                    "level": Value::Null,
                    "bitrate": 0,
                }))
                .into_response();
            }
            let item = item.unwrap();
            let https_url = if let Some(rest) = raw_url.strip_prefix("http://") {
                format!("https://{rest}")
            } else {
                raw_url.to_string()
            };
            let normalized_url = crate::audio_engine::source::normalize_netease_cdn_url(&https_url);
            let br = item.get("br").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let trial_info = item.get("freeTrialInfo").cloned().unwrap_or(Value::Null);
            let is_trial = !trial_info.is_null();
            let payload = json!({
                "url": normalized_url,
                "level": item.get("level").cloned().unwrap_or(Value::Null),
                "bitrate": (br / 1000.0).round() as u64,
                "type": item.get("type").and_then(|v| v.as_str()).unwrap_or("mp3"),
                "isTrial": is_trial,
                "freeTrialInfo": trial_info,
            });
            if !is_trial {
                ncm.set_song_url_cache(cache_key, payload.clone());
            }
            Json(payload).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "url": Value::Null })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct IdQuery {
    pub id: Option<String>,
}

pub fn format_quality_list(detail_data: &Value) -> Vec<Value> {
    let candidates: &[(&str, &str, &str, &str, &str)] = &[
        ("l", "standard", "标准", "标准", "std"),
        ("h", "exhigh", "极高", "HQ", "hq"),
        ("sq", "lossless", "无损 FLAC", "SQ", "sq"),
        ("hr", "hires", "Hi-Res", "Hi-Res", "hires"),
        ("je", "jyeffect", "高清臻音", "臻音", "master"),
        ("sk", "sky", "沉浸环绕声 (杜比/空间)", "空间", "master"),
        ("jm", "jymaster", "超清母带", "母带", "master"),
    ];

    let mut out = Vec::new();
    for &(key, id, label, tag, tier) in candidates {
        let Some(info) = detail_data.get(key) else {
            continue;
        };
        if info.is_null() {
            continue;
        }
        let br_raw = info.get("br").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let size_raw = info.get("size").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if br_raw <= 0.0 && size_raw <= 0.0 {
            continue;
        }
        let sr_raw = info.get("sr").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let mut parts: Vec<String> = Vec::new();
        if sr_raw > 0.0 {
            let khz = format!("{:.1}", sr_raw / 1000.0);
            let clean = khz.strip_suffix(".0").unwrap_or(&khz);
            parts.push(format!("{clean}kHz"));
        }
        if br_raw > 0.0 {
            parts.push(format!("{}kbps", (br_raw / 1000.0).round() as u64));
        }
        if size_raw > 0.0 {
            parts.push(format!("{:.1} MB", size_raw / (1024.0 * 1024.0)));
        }
        out.push(json!({
            "id": id,
            "label": label,
            "tag": tag,
            "tier": tier,
            "desc": parts.join(" · "),
        }));
    }
    out
}

pub async fn song_qualities_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<IdQuery>,
) -> Response {
    let id = q.id.unwrap_or_default().trim().to_string();
    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing id", "qualities": [] })),
        )
            .into_response();
    }
    match ncm
        .weapi_post("/weapi/song/music/detail/get", json!({ "songId": id }))
        .await
    {
        Ok((body, _)) => {
            let d = body.get("data").cloned().unwrap_or_else(|| json!({}));
            Json(json!({ "qualities": format_quality_list(&d) })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "qualities": [] })),
        )
            .into_response(),
    }
}

pub async fn recommend_songs_handler(State(ncm): State<NeteaseClient>) -> Response {
    match ncm
        .weapi_post("/weapi/v3/discovery/recommend/songs", json!({}))
        .await
    {
        Ok((body, _)) => {
            let songs: Vec<Value> = body
                .get("data")
                .and_then(|d| d.get("dailySongs"))
                .and_then(|s| s.as_array())
                .map(|arr| arr.iter().map(normalize_song).collect())
                .unwrap_or_default();
            Json(json!({ "songs": songs })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "songs": [] })),
        )
            .into_response(),
    }
}

fn map_playlist_card(p: &Value) -> Value {
    let id = p
        .get("id")
        .and_then(|v| {
            v.as_i64()
                .map(|n| n.to_string())
                .or_else(|| v.as_str().map(|s| s.to_string()))
        })
        .unwrap_or_default();
    let cover = p
        .get("picUrl")
        .or_else(|| p.get("coverImgUrl"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let play_count = p
        .get("playcount")
        .or_else(|| p.get("playCount"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    json!({
        "id": id,
        "name": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
        "coverUrl": upgrade_cover_url(cover),
        "playCount": play_count,
        "trackCount": p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0),
        "description": p.get("copywriter").and_then(|v| v.as_str()).unwrap_or(""),
    })
}

#[derive(Debug, Deserialize)]
pub struct LimitQuery {
    pub limit: Option<u32>,
}

pub async fn recommend_playlists_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<LimitQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(18).clamp(1, 50);
    let (res_r, pers_r) = tokio::join!(
        ncm.weapi_post("/weapi/v1/discovery/recommend/resource", json!({})),
        ncm.weapi_post(
            "/weapi/personalized/playlist",
            json!({ "limit": limit, "total": true, "n": 1000 }),
        ),
    );
    let mut seen = HashSet::new();
    let mut playlists: Vec<Value> = Vec::new();
    if let Ok((body, _)) = res_r {
        if let Some(arr) = body.get("recommend").and_then(|v| v.as_array()) {
            for p in arr {
                let mapped = map_playlist_card(p);
                let id = mapped["id"].as_str().unwrap_or("").to_string();
                if !id.is_empty() && seen.insert(id) {
                    playlists.push(mapped);
                }
            }
        }
    }
    if let Ok((body, _)) = pers_r {
        if let Some(arr) = body.get("result").and_then(|v| v.as_array()) {
            for p in arr {
                let mapped = map_playlist_card(p);
                let id = mapped["id"].as_str().unwrap_or("").to_string();
                if !id.is_empty() && seen.insert(id) {
                    playlists.push(mapped);
                }
            }
        }
    }
    Json(json!({ "playlists": playlists })).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeedQuery {
    pub seed_id: Option<String>,
    pub fresh: Option<String>,
}

pub async fn home_feed_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<HomeFeedQuery>,
) -> Response {
    let seed_id_param = q.seed_id.unwrap_or_default().trim().to_string();
    let fresh = q.fresh.as_deref() == Some("1");
    let cache_key = format!(
        "{}:{}",
        ncm.cookie_tag(),
        if seed_id_param.is_empty() {
            "default"
        } else {
            &seed_id_param
        }
    );

    if !fresh {
        if let Some(cached) = ncm.get_home_feed_cache(&cache_key) {
            return Json(cached).into_response();
        }
    }

    let early_simi_fut = async {
        if seed_id_param.is_empty() {
            None
        } else {
            ncm.weapi_post(
                "/weapi/v1/discovery/simiSong",
                json!({ "songid": seed_id_param }),
            )
            .await
            .ok()
            .map(|(b, _)| b)
        }
    };

    let (daily_r, fm_r, res_r, pers_r, style_pref_r, early_simi) = tokio::join!(
        ncm.weapi_post("/weapi/v3/discovery/recommend/songs", json!({})),
        ncm.weapi_post("/weapi/v1/radio/get", json!({})),
        ncm.weapi_post("/weapi/v1/discovery/recommend/resource", json!({})),
        ncm.weapi_post(
            "/weapi/personalized/playlist",
            json!({ "limit": 18, "total": true, "n": 1000 }),
        ),
        ncm.weapi_post("/weapi/tag/my/preference/get", json!({})),
        early_simi_fut,
    );

    let daily_songs: Vec<Value> = daily_r
        .ok()
        .and_then(|(b, _)| {
            b.get("data")
                .and_then(|d| d.get("dailySongs"))
                .and_then(|s| s.as_array())
                .map(|arr| arr.iter().map(normalize_song).collect())
        })
        .unwrap_or_default();

    let fm_songs: Vec<Value> = fm_r
        .ok()
        .and_then(|(b, _)| {
            b.get("data")
                .and_then(|s| s.as_array())
                .map(|arr| arr.iter().map(normalize_song).collect())
        })
        .unwrap_or_default();

    let mut seen = HashSet::new();
    let mut playlists: Vec<Value> = Vec::new();
    let mut personalized_recs: Vec<Value> = Vec::new();
    if let Ok((b, _)) = res_r {
        if let Some(arr) = b.get("recommend").and_then(|v| v.as_array()) {
            for p in arr {
                let mapped = map_playlist_card(p);
                personalized_recs.push(mapped.clone());
                let id = mapped["id"].as_str().unwrap_or("").to_string();
                if !id.is_empty() && seen.insert(id) {
                    playlists.push(mapped);
                }
            }
        }
    }
    if let Ok((b, _)) = pers_r {
        if let Some(arr) = b.get("result").and_then(|v| v.as_array()) {
            for p in arr {
                let mapped = map_playlist_card(p);
                let id = mapped["id"].as_str().unwrap_or("").to_string();
                if !id.is_empty() && seen.insert(id) {
                    playlists.push(mapped);
                }
            }
        }
    }

    let radar_playlist = playlists
        .iter()
        .find(|p| {
            let name = p["name"].as_str().unwrap_or("");
            name.contains("私人雷达") || name.contains("雷达")
        })
        .cloned()
        .or_else(|| personalized_recs.first().cloned())
        .or_else(|| playlists.first().cloned())
        .unwrap_or(Value::Null);

    let simi_seed_id = if !seed_id_param.is_empty() {
        seed_id_param.clone()
    } else {
        daily_songs
            .first()
            .or_else(|| fm_songs.first())
            .and_then(|s| s.get("rawId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string()
    };

    let top_style: Option<(String, String)> = style_pref_r.ok().and_then(|(b, _)| {
        b.get("data")
            .and_then(|d| d.get("tagPreferenceVos"))
            .and_then(|a| a.as_array())
            .and_then(|arr| {
                arr.iter().find_map(|t| {
                    let tid = t.get("tagId").and_then(|v| {
                        v.as_i64()
                            .map(|n| n.to_string())
                            .or_else(|| v.as_str().map(|s| s.to_string()))
                    })?;
                    let tname = t.get("tagName").and_then(|v| v.as_str())?;
                    if !tid.is_empty() && !tname.is_empty() {
                        Some((tid, tname.to_string()))
                    } else {
                        None
                    }
                })
            })
    });

    let simi_fut = async {
        if !seed_id_param.is_empty() {
            early_simi
        } else if !simi_seed_id.is_empty() {
            ncm.weapi_post(
                "/weapi/v1/discovery/simiSong",
                json!({ "songid": simi_seed_id }),
            )
            .await
            .ok()
            .map(|(b, _)| b)
        } else {
            None
        }
    };

    let style_fut = async {
        if let Some((ref tid, _)) = top_style {
            ncm.weapi_post(
                "/weapi/style-tag/home/song",
                json!({ "tagId": tid, "size": 20, "cursor": 0, "sort": 0 }),
            )
            .await
            .ok()
            .map(|(b, _)| b)
        } else {
            None
        }
    };

    let (simi_body, style_body) = tokio::join!(simi_fut, style_fut);
    let simi_songs: Vec<Value> = simi_body
        .and_then(|b| {
            b.get("songs")
                .and_then(|s| s.as_array())
                .map(|arr| arr.iter().map(normalize_song).collect())
        })
        .unwrap_or_default();

    let style_card = match (top_style, style_body) {
        (Some((tid, tname)), Some(sb)) => {
            let songs: Vec<Value> = sb
                .get("data")
                .and_then(|d| d.get("songs"))
                .and_then(|s| s.as_array())
                .map(|arr| arr.iter().map(normalize_song).collect())
                .unwrap_or_default();
            if songs.is_empty() {
                Value::Null
            } else {
                json!({
                    "tagId": tid,
                    "tagName": tname,
                    "title": format!("{tname}日推"),
                    "songs": songs,
                })
            }
        }
        _ => Value::Null,
    };

    let payload = json!({
        "dailySongs": daily_songs,
        "fmSongs": fm_songs,
        "simiSongs": simi_songs,
        "styleCard": style_card,
        "radarPlaylist": radar_playlist,
        "playlists": playlists,
    });
    if !daily_songs.is_empty() || !playlists.is_empty() {
        ncm.set_home_feed_cache(cache_key, payload.clone());
    }
    Json(payload).into_response()
}

pub async fn toplists_handler(State(ncm): State<NeteaseClient>) -> Response {
    match ncm.weapi_post("/weapi/toplist", json!({})).await {
        Ok((body, _)) => {
            let lists: Vec<Value> = body
                .get("list")
                .and_then(|l| l.as_array())
                .map(|arr| {
                    arr.iter()
                        .take(16)
                        .map(|p| {
                            let id = p
                                .get("id")
                                .and_then(|v| {
                                    v.as_i64()
                                        .map(|n| n.to_string())
                                        .or_else(|| v.as_str().map(|s| s.to_string()))
                                })
                                .unwrap_or_default();
                            let desc = p
                                .get("updateFrequency")
                                .or_else(|| p.get("description"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            json!({
                                "id": id,
                                "name": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                                "coverUrl": upgrade_cover_url(p.get("coverImgUrl").and_then(|v| v.as_str()).unwrap_or("")),
                                "description": desc,
                                "trackCount": p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0),
                                "playCount": p.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Json(json!({ "playlists": lists })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "playlists": [] })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct PersonalFmQuery {
    pub batches: Option<u32>,
}

pub async fn personal_fm_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<PersonalFmQuery>,
) -> Response {
    let batches = q.batches.unwrap_or(1).clamp(1, 5);
    let mut seen = HashSet::new();
    let mut songs: Vec<Value> = Vec::new();
    let mut ok_count = 0u32;
    let mut last_err: Option<String> = None;

    for _ in 0..batches {
        match ncm.weapi_post("/weapi/v1/radio/get", json!({})).await {
            Ok((body, _)) => {
                ok_count += 1;
                if let Some(arr) = body.get("data").and_then(|v| v.as_array()) {
                    for raw in arr {
                        let norm = normalize_song(raw);
                        let id = norm["id"].as_str().unwrap_or("").to_string();
                        if !id.is_empty() && seen.insert(id) {
                            songs.push(norm);
                        }
                    }
                }
            }
            Err(e) => last_err = Some(e),
        }
    }

    let target_min = if batches >= 2 { 12 } else { 0 };
    if !songs.is_empty() && songs.len() < target_min {
        let seed_ids: Vec<String> = songs
            .iter()
            .take(2)
            .filter_map(|s| s.get("rawId").and_then(|v| v.as_str()).map(|x| x.to_string()))
            .filter(|x| !x.is_empty())
            .collect();

        let (daily_r, s0_r, s1_r) = tokio::join!(
            ncm.weapi_post("/weapi/v3/discovery/recommend/songs", json!({})),
            async {
                if let Some(sid) = seed_ids.first() {
                    ncm.weapi_post("/weapi/v1/discovery/simiSong", json!({ "songid": sid }))
                        .await
                        .ok()
                } else {
                    None
                }
            },
            async {
                if let Some(sid) = seed_ids.get(1) {
                    ncm.weapi_post("/weapi/v1/discovery/simiSong", json!({ "songid": sid }))
                        .await
                        .ok()
                } else {
                    None
                }
            },
        );

        let mut pool: Vec<Value> = Vec::new();
        for res in [s0_r, s1_r].into_iter().flatten() {
            if let Some(arr) = res.0.get("songs").and_then(|v| v.as_array()) {
                for raw in arr {
                    let norm = normalize_song(raw);
                    let id = norm["id"].as_str().unwrap_or("").to_string();
                    if !id.is_empty() && seen.insert(id) {
                        pool.push(norm);
                    }
                }
            }
        }
        if let Ok((b, _)) = daily_r {
            if let Some(arr) = b
                .get("data")
                .and_then(|d| d.get("dailySongs"))
                .and_then(|v| v.as_array())
            {
                for raw in arr {
                    let norm = normalize_song(raw);
                    let id = norm["id"].as_str().unwrap_or("").to_string();
                    if !id.is_empty() && seen.insert(id) {
                        pool.push(norm);
                    }
                }
            }
        }
        let need = 15usize.saturating_sub(songs.len());
        songs.extend(pool.into_iter().take(need));
    }

    if ok_count == 0 {
        if let Some(e) = last_err {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e, "songs": [] })),
            )
                .into_response();
        }
    }
    Json(json!({ "songs": songs })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct HeartbeatQuery {
    pub id: Option<String>,
    pub pid: Option<String>,
    pub keyword: Option<String>,
}

pub async fn heartbeat_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<HeartbeatQuery>,
) -> Response {
    let mut id = q.id.unwrap_or_default().trim().to_string();
    let pid = q.pid.unwrap_or_default().trim().to_string();
    let keyword = q.keyword.unwrap_or_default().trim().to_string();
    let mut tracks: Vec<Value> = Vec::new();

    if id.is_empty() && !pid.is_empty() {
        if let Ok((pl_body, _)) = ncm
            .weapi_post(
                "/weapi/v6/playlist/detail",
                json!({ "id": pid, "n": 12, "s": 8 }),
            )
            .await
        {
            if let Some(first_id) = pl_body
                .get("playlist")
                .and_then(|p| p.get("trackIds"))
                .and_then(|a| a.as_array())
                .and_then(|a| a.first())
                .and_then(|it| it.get("id"))
                .and_then(|v| {
                    v.as_i64()
                        .map(|n| n.to_string())
                        .or_else(|| v.as_str().map(|s| s.to_string()))
                })
            {
                id = first_id;
            }
        }
    }

    if !id.is_empty() && !pid.is_empty() {
        if let Ok((data, _)) = ncm
            .weapi_post(
                "/weapi/playmode/intelligence/list",
                json!({
                    "songId": id,
                    "type": "fromPlayOne",
                    "playlistId": pid,
                    "startMusicId": id,
                    "count": 1,
                }),
            )
            .await
        {
            if let Some(arr) = data.get("data").and_then(|v| v.as_array()) {
                tracks = arr
                    .iter()
                    .filter_map(|item| item.get("songInfo").or(Some(item)))
                    .filter(|s| s.get("id").is_some())
                    .map(normalize_song)
                    .collect();
            }
        }
    }

    if tracks.is_empty() && !id.is_empty() {
        if let Ok((simi, _)) = ncm
            .weapi_post("/weapi/v1/discovery/simiSong", json!({ "songid": id }))
            .await
        {
            if let Some(arr) = simi.get("songs").and_then(|v| v.as_array()) {
                tracks = arr.iter().map(normalize_song).collect();
            }
        }
    }

    if tracks.is_empty() {
        if let Ok((daily, _)) = ncm
            .weapi_post("/weapi/v3/discovery/recommend/songs", json!({}))
            .await
        {
            if let Some(arr) = daily
                .get("data")
                .and_then(|d| d.get("dailySongs"))
                .and_then(|v| v.as_array())
            {
                tracks = arr.iter().map(normalize_song).collect();
            }
        }
    }

    if tracks.is_empty() && !keyword.is_empty() {
        if let Ok((sr, _)) = ncm
            .weapi_post(
                "/weapi/cloudsearch/get/web",
                json!({ "s": keyword, "type": 1, "limit": 25, "offset": 0, "total": false }),
            )
            .await
        {
            if let Some(arr) = sr
                .get("result")
                .and_then(|r| r.get("songs"))
                .and_then(|v| v.as_array())
            {
                tracks = arr.iter().map(normalize_song).collect();
            }
        }
    }

    Json(json!({ "tracks": tracks })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_available_qualities_and_skips_missing_tiers() {
        let raw = json!({
            "l": { "br": 128000, "sr": 44100, "size": 3145728 },
            "sq": { "br": 980000, "sr": 44100, "size": 26214400 },
            "hr": { "br": 1700000, "sr": 96000, "size": 52428800 }
        });
        let list = format_quality_list(&raw);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0]["id"], "standard");
        assert_eq!(list[0]["desc"], "44.1kHz · 128kbps · 3.0 MB");
        assert_eq!(list[1]["id"], "lossless");
        assert_eq!(list[2]["id"], "hires");
        assert_eq!(list[2]["desc"], "96kHz · 1700kbps · 50.0 MB");
    }
}
