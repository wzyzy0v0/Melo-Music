use crate::server::netease::client::{normalize_song, upgrade_cover_url, NeteaseClient};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
pub struct EntityQuery {
    pub id: Option<String>,
    pub name: Option<String>,
}

fn id_str(v: Option<&Value>) -> String {
    v.and_then(|x| {
        x.as_i64()
            .map(|n| n.to_string())
            .or_else(|| x.as_str().map(|s| s.to_string()))
    })
    .unwrap_or_default()
}

pub fn normalize_comment(c: &Value) -> Value {
    let u = c.get("user").cloned().unwrap_or_else(|| json!({}));
    let rep = c
        .get("beReplied")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first());
    let comment_id = {
        let cid = id_str(c.get("commentId"));
        if cid.is_empty() {
            format!(
                "{}_{}",
                id_str(u.get("userId")),
                c.get("time").and_then(|v| v.as_u64()).unwrap_or(0)
            )
        } else {
            cid
        }
    };
    let mut out = json!({
        "id": comment_id,
        "content": c.get("content").and_then(|v| v.as_str()).unwrap_or(""),
        "time": c.get("time").and_then(|v| v.as_u64()).unwrap_or(0),
        "timeStr": c.get("timeStr").and_then(|v| v.as_str()).unwrap_or(""),
        "likedCount": c.get("likedCount").and_then(|v| v.as_u64()).unwrap_or(0),
        "user": {
            "nickname": u.get("nickname").and_then(|v| v.as_str()).unwrap_or("网易云用户"),
            "avatarUrl": upgrade_cover_url(u.get("avatarUrl").and_then(|v| v.as_str()).unwrap_or("")),
            "vipType": u.get("vipType").and_then(|v| v.as_i64()).unwrap_or(0),
        }
    });
    if let Some(r) = rep {
        out["beReplied"] = json!({
            "user": r.get("user").and_then(|ru| ru.get("nickname")).and_then(|v| v.as_str()).unwrap_or("网易云用户"),
            "content": r.get("content").and_then(|v| v.as_str()).unwrap_or(""),
        });
    }
    out
}

pub async fn artist_detail_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<EntityQuery>,
) -> Response {
    let mut artist_id = q.id.unwrap_or_default().trim().to_string();
    let name = q.name.unwrap_or_default().trim().to_string();
    if artist_id.is_empty() && !name.is_empty() {
        if let Ok((sr, _)) = ncm
            .weapi_post(
                "/weapi/cloudsearch/get/web",
                json!({ "s": name, "type": 100, "limit": 1, "offset": 0, "total": false }),
            )
            .await
        {
            artist_id = sr
                .get("result")
                .and_then(|r| r.get("artists"))
                .and_then(|a| a.as_array())
                .and_then(|a| a.first())
                .map(|ar| id_str(ar.get("id")))
                .unwrap_or_default();
        }
    }
    if artist_id.is_empty() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "未找到该歌手" })),
        )
            .into_response();
    }

    let artist_path = format!("/weapi/v1/artist/{artist_id}");
    let albums_path = format!("/weapi/artist/albums/{artist_id}");
    let (artist_r, albums_r, desc_r, detail_r, simi_r) = tokio::join!(
        ncm.weapi_post(&artist_path, json!({})),
        ncm.weapi_post(
            &albums_path,
            json!({ "limit": 36, "offset": 0, "total": true }),
        ),
        ncm.weapi_post("/weapi/artist/introduction", json!({ "id": artist_id })),
        ncm.weapi_post("/weapi/artist/head/info/get", json!({ "id": artist_id })),
        ncm.weapi_post("/weapi/discovery/simiArtist", json!({ "artistid": artist_id })),
    );

    let artist_body = match artist_r {
        Ok((b, _)) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
                .into_response();
        }
    };
    let ar = artist_body.get("artist").cloned().unwrap_or_else(|| json!({}));
    let detail_data = detail_r
        .ok()
        .and_then(|(b, _)| b.get("data").cloned())
        .unwrap_or_else(|| json!({}));
    let detail_artist = detail_data
        .get("artist")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let desc_body = desc_r.ok().map(|(b, _)| b).unwrap_or_else(|| json!({}));

    let mut identities: Vec<String> = Vec::new();
    if let Some(d) = detail_data
        .get("identify")
        .and_then(|i| i.get("imageDesc"))
        .and_then(|v| v.as_str())
    {
        if !d.trim().is_empty() {
            identities.push(d.trim().to_string());
        }
    }
    if let Some(arr) = detail_data
        .get("secondaryExpertIdentiy")
        .and_then(|v| v.as_array())
    {
        for it in arr {
            if let Some(s) = it.get("expertIdentiyName").and_then(|v| v.as_str()) {
                let t = s.trim();
                if !t.is_empty() {
                    identities.push(t.to_string());
                }
            }
        }
    }
    identities.truncate(4);

    let alias: Vec<String> = ar
        .get("alias")
        .or_else(|| detail_artist.get("alias"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().filter(|s| !s.is_empty()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let banner_raw = detail_artist
        .get("cover")
        .or_else(|| detail_artist.get("avatar"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let avatar_raw = ar
        .get("img1v1Url")
        .or_else(|| ar.get("picUrl"))
        .or_else(|| detail_artist.get("avatar"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let brief_desc = desc_body
        .get("briefDesc")
        .or_else(|| ar.get("briefDesc"))
        .or_else(|| detail_artist.get("briefDesc"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let introduction: Vec<Value> = desc_body
        .get("introduction")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let title = it.get("ti").and_then(|v| v.as_str()).unwrap_or("").trim();
                    let text = it.get("txt").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if title.is_empty() && text.is_empty() {
                        None
                    } else {
                        Some(json!({ "title": title, "text": text }))
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let songs: Vec<Value> = artist_body
        .get("hotSongs")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(normalize_song).collect())
        .unwrap_or_default();

    let artist_name = ar
        .get("name")
        .or_else(|| detail_artist.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or(&name)
        .to_string();

    let albums: Vec<Value> = albums_r
        .ok()
        .and_then(|(b, _)| {
            b.get("hotAlbums").and_then(|v| v.as_array()).map(|arr| {
                arr.iter()
                    .map(|al| {
                        json!({
                            "id": id_str(al.get("id")),
                            "name": al.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                            "coverUrl": upgrade_cover_url(al.get("picUrl").and_then(|v| v.as_str()).unwrap_or("")),
                            "publishTime": al.get("publishTime").and_then(|v| v.as_u64()).unwrap_or(0),
                            "size": al.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                            "type": al.get("type").and_then(|v| v.as_str()).unwrap_or(""),
                            "subType": al.get("subType").and_then(|v| v.as_str()).unwrap_or(""),
                            "artistName": al.get("artist").and_then(|x| x.get("name")).and_then(|v| v.as_str()).unwrap_or(&artist_name),
                        })
                    })
                    .collect()
            })
        })
        .unwrap_or_default();

    let similar_artists: Vec<Value> = simi_r
        .ok()
        .and_then(|(b, _)| {
            b.get("artists").and_then(|v| v.as_array()).map(|arr| {
                arr.iter()
                    .take(12)
                    .map(|s| {
                        json!({
                            "id": id_str(s.get("id")),
                            "name": s.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                            "avatarUrl": upgrade_cover_url(
                                s.get("img1v1Url").or_else(|| s.get("picUrl")).and_then(|v| v.as_str()).unwrap_or("")
                            ),
                            "albumSize": s.get("albumSize").and_then(|v| v.as_u64()).unwrap_or(0),
                            "musicSize": s.get("musicSize").and_then(|v| v.as_u64()).unwrap_or(0),
                        })
                    })
                    .collect()
            })
        })
        .unwrap_or_default();

    let resolved_artist_id = {
        let id = id_str(ar.get("id"));
        if id.is_empty() { artist_id } else { id }
    };
    Json(json!({
        "artist": {
            "id": resolved_artist_id,
            "name": artist_name,
            "avatarUrl": upgrade_cover_url(avatar_raw),
            "bannerUrl": if banner_raw.is_empty() { String::new() } else { upgrade_cover_url(banner_raw) },
            "alias": alias,
            "identities": identities,
            "briefDesc": brief_desc,
            "introduction": introduction,
            "musicSize": ar.get("musicSize").or_else(|| detail_artist.get("musicSize")).and_then(|v| v.as_u64()).unwrap_or(0),
            "albumSize": ar.get("albumSize").or_else(|| detail_artist.get("albumSize")).and_then(|v| v.as_u64()).unwrap_or(0),
        },
        "songs": songs,
        "albums": albums,
        "similarArtists": similar_artists,
    }))
    .into_response()
}

pub async fn album_detail_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<EntityQuery>,
) -> Response {
    let mut album_id = q.id.unwrap_or_default().trim().to_string();
    let name = q.name.unwrap_or_default().trim().to_string();
    if album_id.is_empty() && !name.is_empty() {
        if let Ok((sr, _)) = ncm
            .weapi_post(
                "/weapi/cloudsearch/get/web",
                json!({ "s": name, "type": 10, "limit": 1, "offset": 0, "total": false }),
            )
            .await
        {
            album_id = sr
                .get("result")
                .and_then(|r| r.get("albums"))
                .and_then(|a| a.as_array())
                .and_then(|a| a.first())
                .map(|al| id_str(al.get("id")))
                .unwrap_or_default();
        }
    }
    if album_id.is_empty() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "未找到该专辑" })),
        )
            .into_response();
    }

    let data = match ncm
        .weapi_post(&format!("/weapi/v1/album/{album_id}"), json!({}))
        .await
    {
        Ok((b, _)) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": e })),
            )
                .into_response();
        }
    };

    let al = data.get("album").cloned().unwrap_or_else(|| json!({}));
    let resolved_al_id = {
        let s = id_str(al.get("id"));
        if s.is_empty() { album_id.clone() } else { s }
    };
    let artist_id_more = id_str(al.get("artist").and_then(|a| a.get("id")));
    let artist_name = al
        .get("artist")
        .and_then(|a| a.get("name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut more_albums: Vec<Value> = Vec::new();
    if !artist_id_more.is_empty() {
        if let Ok((more_body, _)) = ncm
            .weapi_post(
                &format!("/weapi/artist/albums/{artist_id_more}"),
                json!({ "limit": 12, "offset": 0, "total": true }),
            )
            .await
        {
            if let Some(arr) = more_body.get("hotAlbums").and_then(|v| v.as_array()) {
                more_albums = arr
                    .iter()
                    .filter(|it| id_str(it.get("id")) != resolved_al_id)
                    .take(8)
                    .map(|it| {
                        json!({
                            "id": id_str(it.get("id")),
                            "name": it.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                            "coverUrl": upgrade_cover_url(it.get("picUrl").and_then(|v| v.as_str()).unwrap_or("")),
                            "publishTime": it.get("publishTime").and_then(|v| v.as_u64()).unwrap_or(0),
                            "size": it.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                            "type": it.get("type").and_then(|v| v.as_str()).unwrap_or(""),
                            "subType": it.get("subType").and_then(|v| v.as_str()).unwrap_or(""),
                            "artistName": it.get("artist").and_then(|x| x.get("name")).and_then(|v| v.as_str()).unwrap_or(&artist_name),
                        })
                    })
                    .collect();
            }
        }
    }

    let songs: Vec<Value> = data
        .get("songs")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(normalize_song).collect())
        .unwrap_or_default();

    Json(json!({
        "album": {
            "id": resolved_al_id,
            "name": al.get("name").and_then(|v| v.as_str()).unwrap_or(&name),
            "coverUrl": upgrade_cover_url(al.get("picUrl").and_then(|v| v.as_str()).unwrap_or("")),
            "artistName": artist_name,
            "artistId": if artist_id_more.is_empty() { Value::Null } else { Value::String(artist_id_more) },
            "artistAvatar": upgrade_cover_url(
                al.get("artist").and_then(|a| a.get("img1v1Url").or_else(|| a.get("picUrl"))).and_then(|v| v.as_str()).unwrap_or("")
            ),
            "publishTime": al.get("publishTime").and_then(|v| v.as_u64()).unwrap_or(0),
            "company": al.get("company").and_then(|v| v.as_str()).unwrap_or(""),
            "subType": al.get("subType").and_then(|v| v.as_str()).unwrap_or(""),
            "description": al.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "commentCount": al.get("info").and_then(|i| i.get("commentCount")).and_then(|v| v.as_u64()).unwrap_or(0),
        },
        "songs": songs,
        "moreAlbums": more_albums,
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
pub struct SongCommentsQuery {
    pub id: Option<String>,
    pub keyword: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

pub async fn song_comments_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<SongCommentsQuery>,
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
            "total": 0,
            "more": false,
            "hotComments": [],
            "comments": [],
        }))
        .into_response();
    }
    let limit = q.limit.unwrap_or(20).clamp(5, 50);
    let offset = q.offset.unwrap_or(0);
    let rid = format!("R_SO_4_{song_id}");

    match ncm
        .weapi_post(
            &format!("/weapi/v1/resource/comments/{rid}"),
            json!({
                "rid": rid,
                "limit": limit,
                "offset": offset,
                "beforeTime": 0,
            }),
        )
        .await
    {
        Ok((data, _)) => Json(json!({
            "songId": song_id,
            "total": data.get("total").and_then(|v| v.as_u64()).unwrap_or(0),
            "more": data.get("more").and_then(|v| v.as_bool()).unwrap_or(false),
            "hotComments": data.get("hotComments").and_then(|v| v.as_array()).map(|a| a.iter().map(normalize_comment).collect::<Vec<_>>()).unwrap_or_default(),
            "comments": data.get("comments").and_then(|v| v.as_array()).map(|a| a.iter().map(normalize_comment).collect::<Vec<_>>()).unwrap_or_default(),
        }))
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": e,
                "songId": "",
                "total": 0,
                "more": false,
                "hotComments": [],
                "comments": [],
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ResourceCommentsQuery {
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub id: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

pub async fn resource_comments_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<ResourceCommentsQuery>,
) -> Response {
    let kind = q.kind.unwrap_or_default().trim().to_string();
    let id = q.id.unwrap_or_default().trim().to_string();
    let rid = match kind.as_str() {
        "album" if !id.is_empty() => format!("R_AL_3_{id}"),
        "playlist" if !id.is_empty() => format!("A_PL_0_{id}"),
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": "参数错误",
                    "total": 0,
                    "more": false,
                    "hotComments": [],
                    "comments": [],
                })),
            )
                .into_response();
        }
    };
    let limit = q.limit.unwrap_or(20).clamp(5, 50);
    let offset = q.offset.unwrap_or(0);

    match ncm
        .weapi_post(
            &format!("/weapi/v1/resource/comments/{rid}"),
            json!({
                "rid": rid,
                "limit": limit,
                "offset": offset,
                "beforeTime": 0,
            }),
        )
        .await
    {
        Ok((data, _)) => Json(json!({
            "total": data.get("total").and_then(|v| v.as_u64()).unwrap_or(0),
            "more": data.get("more").and_then(|v| v.as_bool()).unwrap_or(false),
            "hotComments": data.get("hotComments").and_then(|v| v.as_array()).map(|a| a.iter().map(normalize_comment).collect::<Vec<_>>()).unwrap_or_default(),
            "comments": data.get("comments").and_then(|v| v.as_array()).map(|a| a.iter().map(normalize_comment).collect::<Vec<_>>()).unwrap_or_default(),
        }))
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": e,
                "total": 0,
                "more": false,
                "hotComments": [],
                "comments": [],
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct UserRecordQuery {
    #[serde(rename = "type")]
    pub record_type: Option<String>,
    pub uid: Option<String>,
}

pub async fn user_record_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<UserRecordQuery>,
) -> Response {
    let rtype = if q.record_type.as_deref() == Some("0") {
        0
    } else {
        1
    };
    let mut uid = q.uid.unwrap_or_default().trim().to_string();
    if uid.is_empty() {
        if ncm.current_cookie().is_empty() {
            return Json(json!({ "loggedIn": false, "type": rtype, "items": [] })).into_response();
        }
        if let Ok((status, _)) = ncm.weapi_post("/weapi/w/nuser/account/get", json!({})).await {
            uid = status
                .get("profile")
                .or_else(|| status.get("data").and_then(|d| d.get("profile")))
                .map(|p| id_str(p.get("userId")))
                .unwrap_or_default();
        }
        if uid.is_empty() {
            return Json(json!({ "loggedIn": false, "type": rtype, "items": [] })).into_response();
        }
    }

    match ncm
        .weapi_post(
            "/weapi/v1/play/record",
            json!({ "uid": uid, "type": rtype }),
        )
        .await
    {
        Ok((data, _)) => {
            let field = if rtype == 1 { "weekData" } else { "allData" };
            let items: Vec<Value> = data
                .get(field)
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|it| {
                            let song = it.get("song")?;
                            if song.get("id").is_none() {
                                return None;
                            }
                            Some(json!({
                                "playCount": it.get("playCount").and_then(|v| v.as_u64()).unwrap_or(0),
                                "score": it.get("score").and_then(|v| v.as_u64()).unwrap_or(0),
                                "track": normalize_song(song),
                            }))
                        })
                        .take(50)
                        .collect()
                })
                .unwrap_or_default();
            Json(json!({
                "loggedIn": true,
                "uid": uid,
                "type": rtype,
                "items": items,
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "loggedIn": !ncm.current_cookie().is_empty(),
                "error": e,
                "items": [],
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct CloudQuery {
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

pub async fn cloud_handler(
    State(ncm): State<NeteaseClient>,
    Query(q): Query<CloudQuery>,
) -> Response {
    let limit = q.limit.unwrap_or(200).clamp(10, 200);
    let offset = q.offset.unwrap_or(0);
    match ncm
        .weapi_post(
            "/weapi/v1/cloud/get",
            json!({ "limit": limit, "offset": offset }),
        )
        .await
    {
        Ok((data, _)) => {
            let code = data.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
            if code != 200 {
                let expired = code == 301;
                let msg = if expired {
                    "网易云登录已失效，请重新登录后再试".to_string()
                } else {
                    data.get("message")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| format!("音乐云盘加载失败（错误码 {code}）"))
                };
                return (
                    if expired {
                        StatusCode::UNAUTHORIZED
                    } else {
                        StatusCode::BAD_GATEWAY
                    },
                    Json(json!({ "error": msg, "songs": [], "count": 0 })),
                )
                    .into_response();
            }

            let songs: Vec<Value> = data
                .get("data")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|item| {
                            let s = item.get("simpleSong").cloned().unwrap_or_else(|| json!({}));
                            let raw_id = {
                                let sid = id_str(item.get("songId"));
                                if sid.is_empty() { id_str(s.get("id")) } else { sid }
                            };
                            let ar_list: Vec<Value> = s
                                .get("ar")
                                .and_then(|v| v.as_array())
                                .filter(|a| !a.is_empty())
                                .cloned()
                                .unwrap_or_else(|| {
                                    vec![json!({ "id": "", "name": item.get("artist").and_then(|v| v.as_str()).unwrap_or("未知艺术家") })]
                                });
                            let artist_names: Vec<String> = ar_list
                                .iter()
                                .filter_map(|a| a.get("name").and_then(|v| v.as_str()).filter(|x| !x.is_empty()).map(|x| x.to_string()))
                                .collect();
                            let artists: Vec<Value> = ar_list
                                .iter()
                                .map(|a| {
                                    let aid = id_str(a.get("id"));
                                    json!({
                                        "id": if aid.is_empty() { Value::Null } else { Value::String(aid) },
                                        "name": a.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                                    })
                                })
                                .collect();
                            let file_name = item.get("fileName").and_then(|v| v.as_str()).unwrap_or("");
                            let lower_fn = file_name.to_ascii_lowercase();
                            let format_ext = file_name.rsplit('.').next().map(|e| e.to_ascii_uppercase());
                            let al_id = id_str(s.get("al").and_then(|al| al.get("id")));
                            json!({
                                "id": format!("netease_{raw_id}"),
                                "rawId": raw_id,
                                "source": "netease",
                                "title": item.get("songName").or_else(|| s.get("name")).and_then(|v| v.as_str()).unwrap_or("未命名云盘歌曲"),
                                "artist": if artist_names.is_empty() { item.get("artist").and_then(|v| v.as_str()).unwrap_or("未知艺术家").to_string() } else { artist_names.join(" / ") },
                                "artists": artists,
                                "album": item.get("album").or_else(|| s.get("al").and_then(|al| al.get("name"))).and_then(|v| v.as_str()).unwrap_or("音乐云盘"),
                                "albumId": if al_id.is_empty() { Value::Null } else { Value::String(al_id) },
                                "coverUrl": upgrade_cover_url(s.get("al").and_then(|al| al.get("picUrl")).and_then(|v| v.as_str()).unwrap_or("")),
                                "durationMs": s.get("dt").and_then(|v| v.as_u64()).unwrap_or(0),
                                "bitrateKbps": item.get("bitrate").and_then(|v| v.as_f64()).map(|b| b.round() as u64),
                                "lossless": lower_fn.ends_with(".flac") || lower_fn.ends_with(".wav"),
                                "format": format_ext,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            Json(json!({
                "songs": songs,
                "count": data.get("count").and_then(|v| v.as_u64()).unwrap_or(songs.len() as u64),
                "size": id_str(data.get("size")),
                "maxSize": id_str(data.get("maxSize")),
            }))
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "songs": [], "count": 0 })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistAddReq {
    pub pid: Option<Value>,
    pub track_id: Option<Value>,
    pub op: Option<String>,
}

pub async fn playlist_add_handler(
    State(ncm): State<NeteaseClient>,
    Json(body): Json<PlaylistAddReq>,
) -> Response {
    let pid = id_str(body.pid.as_ref());
    let track_id = id_str(body.track_id.as_ref());
    if pid.is_empty() || track_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "missing pid or trackId" })),
        )
            .into_response();
    }
    let op = body
        .op
        .unwrap_or_else(|| "add".to_string())
        .trim()
        .to_string();

    match ncm
        .weapi_post(
            "/weapi/playlist/manipulate/tracks",
            json!({
                "op": op,
                "pid": pid,
                "trackIds": format!("[{track_id}]"),
                "imme": "true",
            }),
        )
        .await
    {
        Ok((res_body, _)) => {
            let code = res_body.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
            let msg = res_body
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            Json(json!({ "ok": code == 200, "message": msg })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrobbleBody {
    pub id: Value,
    pub source_id: Option<String>,
    pub time: Option<u64>,
    pub end: Option<String>,
}

pub(crate) fn build_scrobble_logs_json(
    song_id: i64,
    source_id: &str,
    time_sec: u64,
    end_reason: &str,
) -> String {
    let source = if source_id.is_empty() { "" } else { "list" };
    json!([
        {
            "action": "play",
            "json": {
                "download": 0,
                "end": end_reason,
                "id": song_id,
                "sourceId": source_id,
                "time": time_sec,
                "type": "song",
                "wifi": 0,
                "source": source,
                "mainsite": 1,
                "content": "",
            }
        }
    ])
    .to_string()
}

pub async fn scrobble_handler(
    State(ncm): State<NeteaseClient>,
    Json(body): Json<ScrobbleBody>,
) -> Response {
    let raw_id_str = id_str(Some(&body.id));
    let Ok(song_id) = raw_id_str.parse::<i64>() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "invalid song id" })),
        )
            .into_response();
    };
    if song_id <= 0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "invalid song id" })),
        )
            .into_response();
    }

    let cookie = ncm.current_cookie();
    if cookie.is_empty() || !cookie.contains("MUSIC_U=") {
        return Json(json!({ "ok": true, "skipped": true, "reason": "not_logged_in" }))
            .into_response();
    }

    let source_id = body.source_id.as_deref().unwrap_or("").trim();
    let time_sec = body.time.unwrap_or(0).clamp(1, 36000);
    let end_reason = match body.end.as_deref() {
        Some("ui") => "ui",
        _ => "playend",
    };
    let logs = build_scrobble_logs_json(song_id, source_id, time_sec, end_reason);

    match ncm
        .weapi_post("/weapi/feedback/weblog", json!({ "logs": logs }))
        .await
    {
        Ok((res_body, _)) => {
            let code = res_body.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
            Json(json!({ "ok": code == 200, "code": code })).into_response()
        }
        Err(e) => {
            eprintln!("[netease-scrobble] failed for id={song_id}: {e}");
            Json(json!({ "ok": false, "error": e })).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_comment_with_reply_and_upgrades_avatar() {
        let raw = json!({
            "commentId": 998877,
            "content": "神曲",
            "time": 1700000000000u64,
            "timeStr": "2023-11-15",
            "likedCount": 1234,
            "user": {
                "userId": 12,
                "nickname": "听友A",
                "avatarUrl": "http://p1.music.126.net/u.jpg?param=80y80",
                "vipType": 11
            },
            "beReplied": [{
                "user": { "nickname": "原评" },
                "content": "同意"
            }]
        });
        let norm = normalize_comment(&raw);
        assert_eq!(norm["id"], "998877");
        assert_eq!(norm["user"]["avatarUrl"], "https://p1.music.126.net/u.jpg?param=1080y1080");
        assert_eq!(norm["beReplied"]["user"], "原评");
    }

    #[test]
    fn builds_netease_scrobble_weblog_payload() {
        let raw_no_src = build_scrobble_logs_json(186016, "", 180, "playend");
        let parsed: Value = serde_json::from_str(&raw_no_src).expect("valid json");
        let arr = parsed.as_array().expect("array");
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["action"], "play");
        assert_eq!(arr[0]["json"]["id"], 186016);
        assert_eq!(arr[0]["json"]["time"], 180);
        assert_eq!(arr[0]["json"]["end"], "playend");
        assert_eq!(arr[0]["json"]["sourceId"], "");
        assert_eq!(arr[0]["json"]["source"], "");
        assert_eq!(arr[0]["json"]["type"], "song");

        let raw_with_src = build_scrobble_logs_json(12345, "987654", 45, "ui");
        let parsed2: Value = serde_json::from_str(&raw_with_src).expect("valid json");
        assert_eq!(parsed2[0]["json"]["sourceId"], "987654");
        assert_eq!(parsed2[0]["json"]["source"], "list");
        assert_eq!(parsed2[0]["json"]["end"], "ui");
    }
}
