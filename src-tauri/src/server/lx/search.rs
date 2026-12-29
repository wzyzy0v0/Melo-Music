use axum::{
    extract::Query,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Deserialize)]
pub struct LxSearchQuery {
    pub keywords: Option<String>,
    pub platform: Option<String>,
    pub limit: Option<u32>,
}

fn build_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
        .no_proxy()
        .timeout(Duration::from_secs(12))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

async fn search_kuwo(client: &reqwest::Client, keywords: &str, limit: u32) -> Result<Vec<Value>, String> {
    let encoded: String = url::form_urlencoded::byte_serialize(keywords.as_bytes()).collect();
    let url = format!(
        "http://search.kuwo.cn/r.s?client=kt&all={encoded}&pn=0&rn={limit}&vipver=1&ft=music&encoding=utf8&rformat=json&mobi=1"
    );
    let text = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("酷我搜索失败: {e}"))?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let fixed = text.replace('\'', "\"");
    let data: Value = serde_json::from_str(&fixed).map_err(|e| format!("酷我响应解析失败: {e}"))?;
    let list = data
        .get("abslist")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    Ok(list
        .into_iter()
        .map(|item| {
            let rid = item
                .get("DC_TARGETID")
                .or_else(|| item.get("MUSICRID"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim_start_matches("MUSIC_")
                .to_string();
            let pic_raw = item
                .get("web_albumpic_short")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cover = if pic_raw.is_empty() {
                String::new()
            } else if pic_raw.starts_with("http") {
                pic_raw.to_string()
            } else {
                format!(
                    "https://img4.kuwo.cn/star/albumcover/{}",
                    pic_raw.replace("120/", "500/")
                )
            };
            let title = item
                .get("SONGNAME")
                .or_else(|| item.get("NAME"))
                .and_then(|v| v.as_str())
                .unwrap_or("未知歌曲")
                .replace("&nbsp;", " ");
            let artist = item
                .get("ARTIST")
                .and_then(|v| v.as_str())
                .unwrap_or("未知歌手")
                .replace('&', " / ");
            let album = item
                .get("ALBUM")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .replace("&nbsp;", " ");
            let dur_sec = item
                .get("DURATION")
                .and_then(|v| v.as_str().and_then(|s| s.parse::<u64>().ok()).or_else(|| v.as_u64()))
                .unwrap_or(0);
            json!({
                "id": format!("lx_kw_{rid}"),
                "rawId": rid,
                "source": "lx",
                "lxPlatform": "kw",
                "title": title,
                "artist": artist,
                "album": album,
                "durationMs": dur_sec * 1000,
                "coverUrl": cover,
                "format": "酷我 · LX",
            })
        })
        .collect())
}

async fn search_kugou(client: &reqwest::Client, keywords: &str, limit: u32) -> Result<Vec<Value>, String> {
    let encoded: String = url::form_urlencoded::byte_serialize(keywords.as_bytes()).collect();
    let url = format!(
        "http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword={encoded}&page=1&pagesize={limit}"
    );
    let data: Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("酷狗搜索失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("酷狗响应解析失败: {e}"))?;
    let list = data
        .get("data")
        .and_then(|d| d.get("info"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    Ok(list
        .into_iter()
        .map(|item| {
            let hash = item
                .get("hash")
                .or_else(|| item.get("sqhash"))
                .or_else(|| item.get("320hash"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let has_sq = item
                .get("sqhash")
                .and_then(|v| v.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            let dur_sec = item
                .get("duration")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            json!({
                "id": format!("lx_kg_{hash}"),
                "rawId": hash,
                "source": "lx",
                "lxPlatform": "kg",
                "title": item.get("songname").and_then(|v| v.as_str()).unwrap_or("未知歌曲"),
                "artist": item.get("singername").and_then(|v| v.as_str()).unwrap_or("未知歌手"),
                "album": item.get("album_name").and_then(|v| v.as_str()).unwrap_or(""),
                "durationMs": dur_sec * 1000,
                "coverUrl": "",
                "format": if has_sq { "酷狗 · SQ" } else { "酷狗 · LX" },
                "lossless": has_sq,
            })
        })
        .collect())
}

pub(crate) async fn search_tx(client: &reqwest::Client, keywords: &str, limit: u32) -> Result<Vec<Value>, String> {
    let payload = json!({
        "comm": {
            "ct": 19,
            "cv": 1859,
            "format": "json",
            "inCharset": "utf-8",
            "outCharset": "utf-8",
            "uin": 0,
        },
        "req": {
            "module": "music.search.SearchCgiService",
            "method": "DoSearchForQQMusicDesktop",
            "param": {
                "grp": 1,
                "num_per_page": limit,
                "page_num": 1,
                "query": keywords,
                "search_type": 0,
            }
        }
    });
    let data: Value = client
        .post("https://u.y.qq.com/cgi-bin/musicu.fcg")
        .header("Referer", "https://y.qq.com/")
        .header("Origin", "https://y.qq.com")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("TX 目录搜索失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("TX 响应解析失败: {e}"))?;
    let list = data
        .get("req")
        .and_then(|r| r.get("data"))
        .and_then(|d| d.get("body"))
        .and_then(|b| b.get("song"))
        .and_then(|s| s.get("list"))
        .and_then(|l| l.as_array())
        .cloned()
        .unwrap_or_default();

    Ok(list
        .into_iter()
        .map(|item| {
            let mid = item
                .get("mid")
                .or_else(|| item.get("songmid"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| item.get("id").and_then(|v| v.as_i64().map(|n| n.to_string())))
                .unwrap_or_default();
            let singers = item
                .get("singer")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let artists: Vec<Value> = singers
                .iter()
                .map(|s| {
                    let sid = s
                        .get("mid")
                        .and_then(|v| v.as_str())
                        .map(|x| x.to_string())
                        .or_else(|| s.get("id").and_then(|v| v.as_i64().map(|n| n.to_string())))
                        .unwrap_or_default();
                    json!({
                        "id": sid,
                        "name": s.get("name").or_else(|| s.get("title")).and_then(|v| v.as_str()).unwrap_or(""),
                    })
                })
                .collect();
            let artist_names: Vec<String> = artists
                .iter()
                .filter_map(|a| a.get("name").and_then(|v| v.as_str()).filter(|x| !x.is_empty()).map(|x| x.to_string()))
                .collect();
            let album_mid = item
                .get("album")
                .and_then(|a| a.get("mid"))
                .or_else(|| item.get("albummid"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let album_name = item
                .get("album")
                .and_then(|a| a.get("name").or_else(|| a.get("title")))
                .or_else(|| item.get("albumname"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let cover = if album_mid.is_empty() || album_mid == "000000000000000" {
                String::new()
            } else {
                format!("https://y.gtimg.cn/music/photo_new/T002R800x800M000{album_mid}.jpg")
            };
            let file = item.get("file").cloned().unwrap_or_else(|| json!({}));
            let has_hires = file.get("size_hires").and_then(|v| v.as_u64()).unwrap_or(0) > 0;
            let has_flac = file.get("size_flac").and_then(|v| v.as_u64()).unwrap_or(0) > 0
                || item.get("sizeflac").and_then(|v| v.as_u64()).unwrap_or(0) > 0;
            let lossless = has_flac || has_hires;
            let dur_sec = item.get("interval").and_then(|v| v.as_u64()).unwrap_or(0);
            json!({
                "id": format!("lx_tx_{mid}"),
                "rawId": mid,
                "source": "lx",
                "lxPlatform": "tx",
                "title": item.get("title").or_else(|| item.get("name")).and_then(|v| v.as_str()).unwrap_or("未知歌曲"),
                "artist": if artist_names.is_empty() { "未知歌手".to_string() } else { artist_names.join(" / ") },
                "artists": artists,
                "album": album_name,
                "albumId": album_mid,
                "durationMs": dur_sec * 1000,
                "coverUrl": cover,
                "format": if lossless { "QQ · SQ" } else { "QQ · LX" },
                "lossless": lossless,
                "fee": item.get("pay").and_then(|p| p.get("pay_play").or_else(|| p.get("payplay"))).and_then(|v| v.as_i64()).unwrap_or(0),
            })
        })
        .collect())
}

pub async fn search_handler(Query(q): Query<LxSearchQuery>) -> Response {
    let keywords = q.keywords.unwrap_or_default().trim().to_string();
    if keywords.is_empty() {
        return Json(json!({ "songs": [] })).into_response();
    }
    let platform = q.platform.unwrap_or_else(|| "tx".to_string());
    let limit = q.limit.unwrap_or(30).clamp(1, 60);
    let client = build_client();

    let res = match platform.as_str() {
        "kw" => search_kuwo(&client, &keywords, limit).await,
        "kg" => search_kugou(&client, &keywords, limit).await,
        _ => search_tx(&client, &keywords, limit).await,
    };

    match res {
        Ok(songs) => Json(json!({ "songs": songs })).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e, "songs": [] })),
        )
            .into_response(),
    }
}
