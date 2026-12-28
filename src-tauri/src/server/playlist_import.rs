use crate::security;
use crate::server::netease::client::{normalize_song, upgrade_cover_url, NeteaseClient};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const UA_DESKTOP: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub fn router(netease: NeteaseClient) -> Router {
    Router::new()
        .route("/api/playlist/import", post(import_handler))
        .with_state(netease)
}

pub fn extract_first_url(text: &str) -> String {
    let re = Regex::new(r#"(?i)https?://[^\s<>"'，。！？；）】]+"#).unwrap();
    let Some(m) = re.find(text) else {
        return String::new();
    };
    m.as_str()
        .trim_end_matches(&['.', ',', ';', '!', '?', ')'][..])
        .to_string()
}

pub fn import_plain_text(raw_text: &str, custom_name: &str) -> Result<Value, String> {
    let prefix_re = Regex::new(r"^\d+[\.、\)\s]+").unwrap();
    let sep_re = Regex::new(r"^(.+?)\s+[-—–]\s+(.+)$").unwrap();
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let mut tracks: Vec<Value> = Vec::new();
    for (i, line) in raw_text.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.to_ascii_lowercase().starts_with("http://")
            || trimmed.to_ascii_lowercase().starts_with("https://")
        {
            continue;
        }
        let cleaned = prefix_re.replace(trimmed, "").trim().to_string();
        if cleaned.is_empty() {
            continue;
        }
        let (title, artist) = if let Some(caps) = sep_re.captures(&cleaned) {
            (
                caps.get(1).map(|m| m.as_str().trim()).unwrap_or(&cleaned).to_string(),
                caps.get(2).map(|m| m.as_str().trim()).unwrap_or("未知歌手").to_string(),
            )
        } else {
            (cleaned, "未知歌手".to_string())
        };
        tracks.push(json!({
            "id": format!("lx_txt_{ts}_{i}"),
            "rawId": format!("txt_{i}"),
            "source": "lx",
            "lxPlatform": "wy",
            "title": title,
            "artist": artist,
            "album": "",
            "durationMs": 0,
            "coverUrl": "",
        }));
    }

    if tracks.is_empty() {
        return Err("未识别到可导入的链接或「歌名 - 歌手」文本".to_string());
    }
    let name = if !custom_name.is_empty() {
        custom_name.to_string()
    } else {
        format!("导入歌单 ({} 首)", tracks.len())
    };
    Ok(json!({
        "platform": "text",
        "platformLabel": "文本导入",
        "sourcePlaylistId": format!("text_{ts}"),
        "name": name,
        "coverUrl": "",
        "description": "",
        "tracks": tracks,
    }))
}

async fn resolve_final_url(raw_url: &str) -> (String, String) {
    match security::safe_get_following_redirects(raw_url, false, Duration::from_secs(10)).await {
        Ok(resp) => {
            let final_url = resp.url().to_string();
            let html = resp.text().await.unwrap_or_default();
            (final_url, html)
        }
        Err(_) => (raw_url.to_string(), String::new()),
    }
}

async fn import_netease(ncm: &NeteaseClient, id: &str) -> Result<Value, String> {
    let (detail_body, _) = ncm
        .weapi_post(
            "/weapi/v6/playlist/detail",
            json!({ "id": id, "n": 100000, "s": 8 }),
        )
        .await?;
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
                .take(300)
                .collect()
        })
        .unwrap_or_default();

    if track_ids.is_empty() {
        return Err("未获取到网易云歌单曲目，请确认歌单为公开状态".to_string());
    }

    let c_arr: Vec<String> = track_ids.iter().map(|tid| format!(r#"{{"id":{tid}}}"#)).collect();
    let (song_body, _) = ncm
        .weapi_post(
            "/weapi/v3/song/detail",
            json!({
                "c": format!("[{}]", c_arr.join(",")),
                "ids": format!("[{}]", track_ids.join(",")),
            }),
        )
        .await?;
    let tracks: Vec<Value> = song_body
        .get("songs")
        .and_then(|s| s.as_array())
        .map(|arr| arr.iter().map(normalize_song).collect())
        .unwrap_or_default();
    if tracks.is_empty() {
        return Err("未获取到网易云歌单曲目，请确认歌单为公开状态".to_string());
    }

    let name = pl
        .and_then(|p| p.get("name"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("网易云歌单 {id}"));
    let cover_url = pl
        .and_then(|p| p.get("coverImgUrl"))
        .and_then(|v| v.as_str())
        .map(upgrade_cover_url)
        .unwrap_or_else(|| {
            tracks[0]
                .get("coverUrl")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        });
    let desc = pl
        .and_then(|p| p.get("description"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    Ok(json!({
        "platform": "netease",
        "platformLabel": "网易云音乐",
        "sourcePlaylistId": id,
        "name": name,
        "coverUrl": cover_url,
        "description": desc,
        "tracks": tracks,
    }))
}

fn capture_first<'a>(re: &str, text: &'a str) -> Option<String> {
    Regex::new(re)
        .ok()?
        .captures(text)?
        .get(1)
        .map(|m| m.as_str().to_string())
}

async fn import_kugou(url: &str, html: &str) -> Result<Value, String> {
    let mut special_id = capture_first(r"(?i)special/single/(\d+)", url)
        .or_else(|| capture_first(r"(?i)[?&]specialid=(\d+)", url))
        .or_else(|| capture_first(r#"(?i)specialid["']?\s*[:=]\s*["']?(\d+)"#, html))
        .or_else(|| capture_first(r#"(?i)global_specialid["']?\s*[:=]\s*["']?(\d+)"#, html));

    let gcid = capture_first(r"(?i)gcid[_=]([a-zA-Z0-9]+)", url)
        .or_else(|| capture_first(r#"(?i)global_collection_id["']?\s*[:=]\s*["']([a-zA-Z0-9_]+)["']"#, html));

    let mut name = String::new();
    let mut cover_url = String::new();
    let mut tracks: Vec<Value> = Vec::new();

    if let Some(ref g) = gcid {
        let info_url = format!("http://mobilecdnbj.kugou.com/api/v5/special/info?global_collection_id={g}");
        if let Ok(resp) = security::safe_get_following_redirects(&info_url, false, Duration::from_secs(12)).await {
            if let Ok(info_json) = resp.json::<Value>().await {
                if let Some(sn) = info_json.get("data").and_then(|d| d.get("specialname")).and_then(|v| v.as_str()) {
                    name = sn.to_string();
                }
                if let Some(img) = info_json.get("data").and_then(|d| d.get("imgurl")).and_then(|v| v.as_str()) {
                    cover_url = img.replace("{size}", "400");
                }
                if special_id.is_none() {
                    special_id = info_json
                        .get("data")
                        .and_then(|d| d.get("specialid"))
                        .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())));
                }
            }
        }

        let list_url = format!("http://mobilecdnbj.kugou.com/api/v5/special/song?global_collection_id={g}&page=1&pagesize=200");
        if let Ok(resp) = security::safe_get_following_redirects(&list_url, false, Duration::from_secs(12)).await {
            if let Ok(list_json) = resp.json::<Value>().await {
                if let Some(items) = list_json.get("data").and_then(|d| d.get("info")).and_then(|v| v.as_array()) {
                    for (idx, item) in items.iter().enumerate() {
                        let raw_name = item
                            .get("filename")
                            .or_else(|| item.get("songname"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let (artist, title) = if let Some((a, t)) = raw_name.split_once('-') {
                            (a.trim().to_string(), t.trim().to_string())
                        } else {
                            (
                                item.get("singername").and_then(|v| v.as_str()).unwrap_or("未知歌手").to_string(),
                                if raw_name.trim().is_empty() { "未知歌曲" } else { raw_name.trim() }.to_string(),
                            )
                        };
                        let hash = item
                            .get("hash")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("{g}_{idx}"));
                        tracks.push(json!({
                            "id": format!("lx_kg_{hash}"),
                            "rawId": hash,
                            "source": "lx",
                            "lxPlatform": "kg",
                            "title": title,
                            "artist": artist,
                            "album": item.get("remark").or_else(|| item.get("album_name")).and_then(|v| v.as_str()).unwrap_or(""),
                            "durationMs": item.get("duration").and_then(|v| v.as_u64()).unwrap_or(0) * 1000,
                            "coverUrl": cover_url,
                        }));
                    }
                }
            }
        }
    }

    if tracks.is_empty() {
        if let Some(ref sid) = special_id {
            let list_url = format!("http://m.kugou.com/plist/list/{sid}?json=true");
            if let Ok(resp) = security::safe_get_following_redirects(&list_url, false, Duration::from_secs(12)).await {
                if let Ok(val) = resp.json::<Value>().await {
                    if let Some(sn) = val.get("info").and_then(|i| i.get("list")).and_then(|l| l.get("specialname")).and_then(|v| v.as_str()) {
                        name = sn.to_string();
                    }
                    if let Some(img) = val.get("info").and_then(|i| i.get("list")).and_then(|l| l.get("imgurl")).and_then(|v| v.as_str()) {
                        cover_url = img.replace("{size}", "400");
                    }
                    if let Some(items) = val.get("list").and_then(|l| l.get("list")).and_then(|l| l.get("info")).and_then(|v| v.as_array()) {
                        for (idx, item) in items.iter().enumerate() {
                            let raw_name = item.get("filename").and_then(|v| v.as_str()).unwrap_or("");
                            let (artist, title) = if let Some((a, t)) = raw_name.split_once('-') {
                                (a.trim().to_string(), t.trim().to_string())
                            } else {
                                ("未知歌手".to_string(), if raw_name.trim().is_empty() { "未知歌曲" } else { raw_name.trim() }.to_string())
                            };
                            let hash = item.get("hash").and_then(|v| v.as_str()).map(|s| s.to_string()).unwrap_or_else(|| format!("{sid}_{idx}"));
                            tracks.push(json!({
                                "id": format!("lx_kg_{hash}"),
                                "rawId": hash,
                                "source": "lx",
                                "lxPlatform": "kg",
                                "title": title,
                                "artist": artist,
                                "album": item.get("remark").and_then(|v| v.as_str()).unwrap_or(""),
                                "durationMs": item.get("duration").and_then(|v| v.as_u64()).unwrap_or(0) * 1000,
                                "coverUrl": cover_url,
                            }));
                        }
                    }
                }
            }
        }
    }

    if tracks.is_empty() {
        return Err("未能解析该酷狗歌单，可能是私密歌单或短链已失效".to_string());
    }

    Ok(json!({
        "platform": "kugou",
        "platformLabel": "酷狗音乐",
        "sourcePlaylistId": special_id.or(gcid).unwrap_or_default(),
        "name": if name.is_empty() { "酷狗导入歌单" } else { &name },
        "coverUrl": cover_url,
        "description": "",
        "tracks": tracks,
    }))
}

async fn import_kuwo(url: &str) -> Result<Value, String> {
    let pid = capture_first(r"(?i)playlist_detail/(\d+)", url)
        .or_else(|| capture_first(r"(?i)[?&](?:pid|id)=(\d+)", url))
        .ok_or_else(|| "未在链接中识别到酷我歌单 ID".to_string())?;

    let api_url = format!(
        "http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid={pid}&pn=0&rn=200&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.5.0_W1"
    );
    let mut hdrs = reqwest::header::HeaderMap::new();
    hdrs.insert(
        reqwest::header::USER_AGENT,
        reqwest::header::HeaderValue::from_static(UA_DESKTOP),
    );
    let resp = security::safe_get_following_redirects_with_headers(
        &api_url,
        false,
        Duration::from_secs(12),
        Some(&hdrs),
    )
    .await?;
    let val: Value = resp.json().await.map_err(|_| "未能获取酷我歌单内容，请确认链接有效".to_string())?;
    let list = val
        .get("musiclist")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if list.is_empty() {
        return Err("未能获取酷我歌单内容，请确认链接有效".to_string());
    }

    let default_pic = val.get("pic").and_then(|v| v.as_str()).unwrap_or("");
    let tracks: Vec<Value> = list
        .into_iter()
        .enumerate()
        .map(|(idx, item)| {
            let rid = item
                .get("id")
                .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))
                .unwrap_or_else(|| format!("{pid}_{idx}"));
            let dur_sec = item
                .get("duration")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| v.as_u64()))
                .unwrap_or(0);
            json!({
                "id": format!("lx_kw_{rid}"),
                "rawId": rid,
                "source": "lx",
                "lxPlatform": "kw",
                "title": item.get("name").and_then(|v| v.as_str()).unwrap_or("未知歌曲").replace("&nbsp;", " "),
                "artist": item.get("artist").and_then(|v| v.as_str()).unwrap_or("未知歌手").replace("&nbsp;", " ").replace('&', " / "),
                "album": item.get("album").and_then(|v| v.as_str()).unwrap_or("").replace("&nbsp;", " "),
                "durationMs": dur_sec * 1000,
                "coverUrl": item.get("pic").and_then(|v| v.as_str()).unwrap_or(default_pic),
            })
        })
        .collect();

    Ok(json!({
        "platform": "kuwo",
        "platformLabel": "酷我音乐",
        "sourcePlaylistId": pid,
        "name": val.get("title").and_then(|v| v.as_str()).unwrap_or(&format!("酷我歌单 {pid}")),
        "coverUrl": if default_pic.is_empty() {
            tracks[0].get("coverUrl").and_then(|v| v.as_str()).unwrap_or("")
        } else {
            default_pic
        },
        "description": val.get("info").and_then(|v| v.as_str()).unwrap_or(""),
        "tracks": tracks,
    }))
}

#[derive(Debug, Deserialize)]
struct ImportReq {
    input: Option<String>,
    name: Option<String>,
}

async fn import_handler(
    State(ncm): State<NeteaseClient>,
    Json(body): Json<ImportReq>,
) -> Response {
    let raw_input = body.input.unwrap_or_default().trim().to_string();
    let custom_name = body.name.unwrap_or_default().trim().to_string();
    if raw_input.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "请输入歌单链接或分享文案" })),
        )
            .into_response();
    }

    let raw_url = extract_first_url(&raw_input);
    if raw_url.is_empty() {
        return match import_plain_text(&raw_input, &custom_name) {
            Ok(v) => Json(v).into_response(),
            Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
        };
    }

    let low = raw_url.to_ascii_lowercase();
    let (final_url, html) = if low.contains("163cn.tv")
        || low.contains("t1.kugou.com")
        || low.contains("kugou.com")
        || low.contains("dwz.")
    {
        resolve_final_url(&raw_url).await
    } else {
        (raw_url.clone(), String::new())
    };

    let final_low = final_url.to_ascii_lowercase();
    let res = if final_low.contains("music.163.com") || final_low.contains("163cn.tv") {
        let id = capture_first(r"(?i)[?&]id=(\d+)", &final_url)
            .or_else(|| capture_first(r"(?i)playlist/(\d+)", &final_url));
        match id {
            Some(pid) => import_netease(&ncm, &pid).await,
            None => Err("未在网易云链接中找到歌单 ID".to_string()),
        }
    } else if final_low.contains("kugou.com") {
        import_kugou(&final_url, &html).await
    } else if final_low.contains("kuwo.cn") {
        import_kuwo(&final_url).await
    } else {
        Err("暂不支持该链接格式，目前支持网易云、酷狗、酷我及「歌名 - 歌手」文本".to_string())
    };

    match res {
        Ok(mut result) => {
            if !custom_name.is_empty() {
                result["name"] = Value::String(custom_name);
            }
            result["sourceUrl"] = Value::String(raw_url);
            Json(result).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_urls_and_parses_plain_text_tracks() {
        let share = "分享歌单 https://music.163.com/playlist?id=123456，快听！";
        assert_eq!(extract_first_url(share), "https://music.163.com/playlist?id=123456");

        let plain = "1. 晴天 - 周杰伦\n2、七里香 — 周杰伦\n仅歌名";
        let res = import_plain_text(plain, "我的导入").unwrap();
        assert_eq!(res["name"], "我的导入");
        let tracks = res["tracks"].as_array().unwrap();
        assert_eq!(tracks.len(), 3);
        assert_eq!(tracks[0]["title"], "晴天");
        assert_eq!(tracks[0]["artist"], "周杰伦");
        assert_eq!(tracks[1]["title"], "七里香");
        assert_eq!(tracks[2]["artist"], "未知歌手");
    }
}
