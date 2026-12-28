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
pub struct WikiQuery {
    pub id: Option<String>,
    pub keyword: Option<String>,
}

fn id_str(v: Option<&Value>) -> String {
    v.and_then(|x| {
        x.as_i64()
            .map(|n| n.to_string())
            .or_else(|| x.as_str().map(|s| s.to_string()))
    })
    .unwrap_or_default()
}

pub async fn song_wiki_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<WikiQuery>,
) -> Response {
    let song_id = ncm
        .resolve_song_id_by_keyword(
            q.id.as_deref().unwrap_or(""),
            q.keyword.as_deref().unwrap_or(""),
        )
        .await;
    if song_id.is_empty() {
        return Json(json!({
            "songId": "",
            "title": "",
            "artist": "",
            "album": "",
            "albumId": "",
            "publishTime": 0,
            "company": "",
            "albumDesc": "",
            "redCount": 0,
            "redCountDesc": "",
            "bpm": 0,
            "language": "",
            "genres": [],
            "moodTags": [],
            "maxQualityLabel": "",
            "availableTiers": [],
            "creators": [],
            "awards": [],
            "similarSongs": [],
            "relatedPlaylists": [],
            "tags": [],
            "blocks": [],
        }))
        .into_response();
    }

    let c_str = format!(r#"[{{"id":{song_id}}}]"#);
    let ids_str = format!("[{song_id}]");
    let (wiki_r, detail_r, red_r, md_r, simi_song_r, simi_pl_r) = tokio::join!(
        ncm.weapi_post(
            "/weapi/song/play/about/block/page",
            json!({ "songId": song_id }),
        ),
        ncm.weapi_post(
            "/weapi/v3/song/detail",
            json!({ "c": c_str, "ids": ids_str }),
        ),
        ncm.weapi_post("/weapi/song/red/count", json!({ "songId": song_id })),
        ncm.weapi_post("/weapi/song/music/detail/get", json!({ "songId": song_id })),
        ncm.weapi_post("/weapi/v1/discovery/simiSong", json!({ "songid": song_id })),
        ncm.weapi_post("/weapi/discovery/simiPlaylist", json!({ "songid": song_id })),
    );

    let song = detail_r
        .ok()
        .and_then(|(b, _)| b.get("songs").and_then(|a| a.as_array()).and_then(|a| a.first()).cloned())
        .unwrap_or_else(|| json!({}));

    let album_id = id_str(song.get("al").and_then(|al| al.get("id")));
    let mut album_desc = String::new();
    let mut company = String::new();
    let mut publish_time = song.get("publishTime").and_then(|v| v.as_u64()).unwrap_or(0);
    if !album_id.is_empty() {
        let alb_path = format!("/weapi/v1/album/{album_id}");
        if let Ok((alb_body, _)) = ncm.weapi_post(&alb_path, json!({})).await {
            let alb = alb_body.get("album").cloned().unwrap_or_else(|| json!({}));
            album_desc = alb
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            company = alb
                .get("company")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if publish_time == 0 {
                publish_time = alb.get("publishTime").and_then(|v| v.as_u64()).unwrap_or(0);
            }
        }
    }

    let mut tags: Vec<Value> = Vec::new();
    let mut blocks: Vec<Value> = Vec::new();
    let mut bpm: u64 = 0;
    let mut language = String::new();
    let mut genres: Vec<String> = Vec::new();
    let mut mood_tags: Vec<String> = Vec::new();

    if let Ok((wiki_body, _)) = wiki_r {
        if let Some(raw_blocks) = wiki_body
            .get("data")
            .and_then(|d| d.get("blocks"))
            .and_then(|b| b.as_array())
        {
            for blk in raw_blocks {
                let code = blk.get("code").and_then(|v| v.as_str()).unwrap_or("");
                if code == "SONG_PLAY_ABOUT_SIMILAR_SONG"
                    || code == "SONG_PLAY_ABOUT_RELATED_PLAYLIST"
                {
                    continue;
                }
                let block_title = blk
                    .get("uiElement")
                    .and_then(|u| u.get("mainTitle"))
                    .and_then(|m| m.get("title"))
                    .or_else(|| blk.get("title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let mut items: Vec<String> = Vec::new();
                if let Some(creatives) = blk.get("creatives").and_then(|c| c.as_array()) {
                    for cr in creatives {
                        let cr_type = cr.get("creativeType").and_then(|v| v.as_str()).unwrap_or("");
                        let label = cr
                            .get("uiElement")
                            .and_then(|u| u.get("mainTitle"))
                            .and_then(|m| m.get("title"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim();
                        let mut texts: Vec<String> = Vec::new();
                        if let Some(tls) = cr
                            .get("uiElement")
                            .and_then(|u| u.get("textLinks"))
                            .and_then(|v| v.as_array())
                        {
                            for tl in tls {
                                if let Some(t) = tl.get("text").and_then(|v| v.as_str()) {
                                    if !t.trim().is_empty() {
                                        texts.push(t.trim().to_string());
                                    }
                                }
                            }
                        }
                        if let Some(descs) = cr
                            .get("uiElement")
                            .and_then(|u| u.get("descriptions"))
                            .and_then(|v| v.as_array())
                        {
                            for d in descs {
                                if let Some(t) = d.get("description").and_then(|v| v.as_str()) {
                                    if !t.trim().is_empty() {
                                        texts.push(t.trim().to_string());
                                    }
                                }
                            }
                        }
                        if let Some(res_arr) = cr.get("resources").and_then(|v| v.as_array()) {
                            for rs in res_arr {
                                if let Some(t) = rs
                                    .get("uiElement")
                                    .and_then(|u| u.get("mainTitle"))
                                    .and_then(|m| m.get("title"))
                                    .and_then(|v| v.as_str())
                                {
                                    if !t.trim().is_empty() {
                                        texts.push(t.trim().to_string());
                                    }
                                }
                            }
                        }

                        if cr_type == "songTag" || label == "曲风" {
                            for t in texts {
                                if !genres.contains(&t) {
                                    genres.push(t);
                                }
                            }
                            continue;
                        }
                        if cr_type == "songBizTag" || label == "推荐标签" || label == "情绪" {
                            for t in texts {
                                if !mood_tags.contains(&t) {
                                    mood_tags.push(t);
                                }
                            }
                            continue;
                        }
                        if cr_type == "language" || label == "语种" {
                            if language.is_empty() {
                                if let Some(t) = texts.first() {
                                    language = t.clone();
                                }
                            }
                            continue;
                        }
                        if cr_type == "bpm" || label == "BPM" {
                            if bpm == 0 {
                                if let Some(t) = texts.first() {
                                    if let Ok(parsed) = t.trim().parse::<u64>() {
                                        bpm = parsed;
                                    }
                                }
                            }
                            continue;
                        }
                        if cr_type == "sheet" || label == "乐谱" {
                            continue;
                        }
                        let val_str = texts.join(" · ");
                        if !label.is_empty() && !val_str.is_empty() {
                            if val_str.chars().count() <= 28 && !val_str.contains('\n') {
                                tags.push(json!({ "label": label, "value": val_str }));
                            }
                            items.push(format!("{label}：{val_str}"));
                        } else if !val_str.is_empty() {
                            items.push(val_str);
                        } else if !label.is_empty() {
                            items.push(label.to_string());
                        }
                    }
                }
                if !items.is_empty() && !block_title.is_empty() {
                    blocks.push(json!({ "title": block_title, "items": items }));
                }
            }
        }
    }

    let mut creators: Vec<Value> = Vec::new();
    let mut seen_creator = HashSet::new();
    if let Some(ar_arr) = song.get("ar").and_then(|v| v.as_array()) {
        for ar in ar_arr {
            let name = ar.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if !name.is_empty() && seen_creator.insert(format!("演唱|{name}")) && creators.len() < 12 {
                let aid = id_str(ar.get("id"));
                creators.push(json!({
                    "role": "演唱",
                    "id": if aid.is_empty() || aid == "0" { Value::Null } else { Value::String(aid) },
                    "name": name,
                }));
            }
        }
    }

    let red_body = red_r.ok().map(|(b, _)| b).unwrap_or_else(|| json!({}));
    let red_count = red_body
        .get("data")
        .and_then(|d| d.get("count"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let red_count_desc = red_body
        .get("data")
        .and_then(|d| d.get("countDesc"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let md = md_r
        .ok()
        .and_then(|(b, _)| b.get("data").cloned())
        .unwrap_or_else(|| json!({}));
    let mut available_tiers: Vec<&str> = Vec::new();
    let mut max_quality_label = String::new();
    let tier_defs: &[(&str, &str)] = &[
        ("jm", "超清母带"),
        ("je", "沉浸环绕"),
        ("hr", "Hi-Res"),
        ("sq", "SQ 无损"),
        ("h", "HQ 320k"),
        ("m", "标准 192k"),
        ("l", "标准 128k"),
    ];
    for &(k, label) in tier_defs {
        if let Some(info) = md.get(k).filter(|v| !v.is_null()) {
            available_tiers.push(label);
            if max_quality_label.is_empty() {
                let sr = info.get("sr").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let br = info.get("br").and_then(|v| v.as_f64()).unwrap_or(0.0);
                max_quality_label = if matches!(k, "jm" | "je" | "hr") && sr > 0.0 {
                    format!("{label} {}kHz", (sr / 1000.0).round() as u64)
                } else if k == "sq" && br > 0.0 {
                    format!("{label} {}k", (br / 1000.0).round() as u64)
                } else {
                    label.to_string()
                };
            }
        }
    }

    let similar_songs: Vec<Value> = simi_song_r
        .ok()
        .and_then(|(b, _)| {
            b.get("songs")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().take(6).map(normalize_song).collect())
        })
        .unwrap_or_default();

    let related_playlists: Vec<Value> = simi_pl_r
        .ok()
        .and_then(|(b, _)| {
            b.get("playlists").and_then(|v| v.as_array()).map(|arr| {
                arr.iter()
                    .take(4)
                    .map(|p| {
                        json!({
                            "id": id_str(p.get("id")),
                            "name": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                            "coverUrl": upgrade_cover_url(p.get("coverImgUrl").and_then(|v| v.as_str()).unwrap_or("")),
                            "playCount": p.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
                            "trackCount": p.get("trackCount").and_then(|v| v.as_u64()).unwrap_or(0),
                            "creator": p.get("creator").and_then(|c| c.get("nickname")).and_then(|n| n.as_str()).unwrap_or(""),
                        })
                    })
                    .collect()
            })
        })
        .unwrap_or_default();

    let artist = song
        .get("ar")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|a| a.get("name").and_then(|n| n.as_str()).filter(|s| !s.is_empty()))
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .unwrap_or_default();

    let status = StatusCode::OK;
    (
        status,
        Json(json!({
            "songId": song_id,
            "title": song.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "artist": artist,
            "album": song.get("al").and_then(|al| al.get("name")).and_then(|v| v.as_str()).unwrap_or(""),
            "albumId": album_id,
            "publishTime": publish_time,
            "company": company,
            "albumDesc": album_desc,
            "redCount": red_count,
            "redCountDesc": red_count_desc,
            "bpm": bpm,
            "language": language,
            "genres": genres,
            "moodTags": mood_tags,
            "maxQualityLabel": max_quality_label,
            "availableTiers": available_tiers,
            "creators": creators,
            "awards": [],
            "similarSongs": similar_songs,
            "relatedPlaylists": related_playlists,
            "tags": tags,
            "blocks": blocks,
        })),
    )
        .into_response()
}
