use crate::server::netease::crypto;
use crate::server::paths::MeloPaths;
use crate::server::vault;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

const USER_AGENT_WEB: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HOME_FEED_CACHE_TTL: Duration = Duration::from_secs(3 * 60);
const HOME_FEED_CACHE_MAX: usize = 8;
const SONG_URL_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const SONG_URL_CACHE_MAX: usize = 200;
const PLAYLIST_CACHE_TTL: Duration = Duration::from_secs(90);
const PLAYLIST_CACHE_MAX: usize = 32;

#[derive(Clone)]
pub struct NeteaseClient {
    session_path: PathBuf,
    vault_key: Option<[u8; 32]>,
    cookie: Arc<RwLock<String>>,
    http: reqwest::Client,
    home_feed_cache: Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    song_url_cache: Arc<Mutex<HashMap<String, (Instant, Value)>>>,
    playlist_cache: Arc<Mutex<HashMap<String, (Instant, Value)>>>,
}

impl NeteaseClient {
    pub fn new(paths: &MeloPaths, vault_key: Option<[u8; 32]>) -> Self {
        let session_path = paths.data_dir.join("netease_session.json");
        let saved = vault::read_secret_json(&session_path, vault_key.as_ref(), json!({}));
        let initial_cookie = saved
            .get("cookie")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT_WEB)
            .no_proxy()
            .pool_idle_timeout(Duration::from_secs(90))
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            session_path,
            vault_key,
            cookie: Arc::new(RwLock::new(initial_cookie)),
            http,
            home_feed_cache: Arc::new(Mutex::new(HashMap::new())),
            song_url_cache: Arc::new(Mutex::new(HashMap::new())),
            playlist_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn current_cookie(&self) -> String {
        self.cookie
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn cookie_tag(&self) -> String {
        let c = self.current_cookie();
        if c.is_empty() {
            "anon".to_string()
        } else if c.len() > 16 {
            c[c.len() - 16..].to_string()
        } else {
            c
        }
    }

    pub fn clear_caches(&self) {
        if let Ok(mut g) = self.home_feed_cache.lock() {
            g.clear();
        }
        if let Ok(mut g) = self.song_url_cache.lock() {
            g.clear();
        }
        if let Ok(mut g) = self.playlist_cache.lock() {
            g.clear();
        }
    }

    pub fn get_home_feed_cache(&self, key: &str) -> Option<Value> {
        let mut g = self.home_feed_cache.lock().ok()?;
        let (exp, val) = g.get(key)?;
        if *exp > Instant::now() {
            Some(val.clone())
        } else {
            g.remove(key);
            None
        }
    }

    pub fn set_home_feed_cache(&self, key: String, val: Value) {
        if let Ok(mut g) = self.home_feed_cache.lock() {
            if g.len() >= HOME_FEED_CACHE_MAX && !g.contains_key(&key) {
                if let Some(oldest) = g.iter().min_by_key(|(_, (exp, _))| *exp).map(|(k, _)| k.clone()) {
                    g.remove(&oldest);
                }
            }
            g.insert(key, (Instant::now() + HOME_FEED_CACHE_TTL, val));
        }
    }

    pub fn get_song_url_cache(&self, key: &str) -> Option<Value> {
        let mut g = self.song_url_cache.lock().ok()?;
        let (exp, val) = g.get(key)?;
        if *exp > Instant::now() {
            Some(val.clone())
        } else {
            g.remove(key);
            None
        }
    }

    pub fn set_song_url_cache(&self, key: String, val: Value) {
        if let Ok(mut g) = self.song_url_cache.lock() {
            if g.len() >= SONG_URL_CACHE_MAX && !g.contains_key(&key) {
                if let Some(oldest) = g.iter().min_by_key(|(_, (exp, _))| *exp).map(|(k, _)| k.clone()) {
                    g.remove(&oldest);
                }
            }
            g.insert(key, (Instant::now() + SONG_URL_CACHE_TTL, val));
        }
    }

    pub fn get_playlist_cache(&self, key: &str) -> Option<Value> {
        let mut g = self.playlist_cache.lock().ok()?;
        let (exp, val) = g.get(key)?;
        if *exp > Instant::now() {
            Some(val.clone())
        } else {
            g.remove(key);
            None
        }
    }

    pub fn set_playlist_cache(&self, key: String, val: Value) {
        if let Ok(mut g) = self.playlist_cache.lock() {
            let now = Instant::now();
            if g.len() >= PLAYLIST_CACHE_MAX && !g.contains_key(&key) {
                g.retain(|_, (exp, _)| *exp > now);
                if g.len() >= PLAYLIST_CACHE_MAX {
                    if let Some(oldest) = g.iter().min_by_key(|(_, (exp, _))| *exp).map(|(k, _)| k.clone()) {
                        g.remove(&oldest);
                    }
                }
            }
            g.insert(key, (now + PLAYLIST_CACHE_TTL, val));
        }
    }

    pub async fn resolve_song_id_by_keyword(&self, id: &str, keyword: &str) -> String {
        let clean_id = id.trim();
        if !clean_id.is_empty() && clean_id.bytes().all(|b| b.is_ascii_digit()) {
            return clean_id.to_string();
        }
        let kw = keyword.trim();
        if kw.is_empty() {
            return String::new();
        }
        if let Ok((body, _)) = self
            .weapi_post(
                "/weapi/cloudsearch/get/web",
                json!({ "s": kw, "type": 1, "limit": 1, "offset": 0, "total": false }),
            )
            .await
        {
            if let Some(first_id) = body
                .get("result")
                .and_then(|r| r.get("songs"))
                .and_then(|s| s.as_array())
                .and_then(|a| a.first())
                .and_then(|song| song.get("id"))
                .and_then(|v| v.as_i64().map(|n| n.to_string()).or_else(|| v.as_str().map(|s| s.to_string())))
            {
                return first_id;
            }
        }
        String::new()
    }

    pub fn save_cookie(&self, new_cookie: String) {
        let trimmed = new_cookie.trim().to_string();
        if let Ok(mut g) = self.cookie.write() {
            *g = trimmed.clone();
        }
        self.clear_caches();
        if self.vault_key.is_some() {
            let _ = vault::write_secret_json(
                &self.session_path,
                &json!({ "cookie": trimmed }),
                self.vault_key.as_ref(),
            );
        }
    }

    pub fn extract_cookie_value(cookie_str: &str, name: &str) -> String {
        for part in cookie_str.split(';') {
            let trimmed = part.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim() == name {
                    return v.trim().to_string();
                }
            }
        }
        String::new()
    }

    pub fn merge_set_cookies(existing: &str, set_cookies: &[String]) -> String {
        let mut map: HashMap<String, String> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        for part in existing.split(';') {
            if let Some((k, v)) = part.trim().split_once('=') {
                let key = k.trim().to_string();
                if !key.is_empty() {
                    if !map.contains_key(&key) {
                        order.push(key.clone());
                    }
                    map.insert(key, v.trim().to_string());
                }
            }
        }
        for header_val in set_cookies {
            if let Some(first) = header_val.split(';').next() {
                if let Some((k, v)) = first.trim().split_once('=') {
                    let key = k.trim().to_string();
                    if !key.is_empty() {
                        if !map.contains_key(&key) {
                            order.push(key.clone());
                        }
                        map.insert(key, v.trim().to_string());
                    }
                }
            }
        }
        order
            .into_iter()
            .filter_map(|k| map.get(&k).map(|v| format!("{k}={v}")))
            .collect::<Vec<_>>()
            .join("; ")
    }

    pub async fn weapi_post(
        &self,
        path: &str,
        mut payload: Value,
    ) -> Result<(Value, Vec<String>), String> {
        let cookie = self.current_cookie();
        let csrf = Self::extract_cookie_value(&cookie, "__csrf");
        if let Some(obj) = payload.as_object_mut() {
            obj.entry("csrf_token".to_string())
                .or_insert_with(|| Value::String(csrf.clone()));
        }
        let (params, enc_sec_key) = crypto::weapi_encrypt(&payload)?;
        let url = if csrf.is_empty() {
            format!("https://music.163.com{path}")
        } else {
            format!("https://music.163.com{path}?csrf_token={csrf}")
        };

        let mut req = self
            .http
            .post(&url)
            .header("Referer", "https://music.163.com/")
            .header("Origin", "https://music.163.com")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .form(&[("params", params), ("encSecKey", enc_sec_key)]);
        if !cookie.is_empty() {
            req = req.header("Cookie", cookie);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("网易云 WEAPI 请求失败: {e}"))?;
        let set_cookies: Vec<String> = resp
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(|s| s.to_string()))
            .collect();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取网易云响应失败: {e}"))?;
        let body: Value =
            serde_json::from_str(&text).map_err(|e| format!("解析网易云 JSON 失败: {e}"))?;
        Ok((body, set_cookies))
    }

    pub async fn eapi_post(&self, eapi_path: &str, payload: Value) -> Result<Value, String> {
        let cookie = self.current_cookie();
        let params = crypto::eapi_encrypt(eapi_path, &payload)?;
        let url = format!("https://interface.music.163.com/eapi{}", eapi_path.strip_prefix("/api").unwrap_or(eapi_path));

        let mut req = self
            .http
            .post(&url)
            .header("Referer", "https://music.163.com/")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .form(&[("params", params)]);
        if !cookie.is_empty() {
            req = req.header("Cookie", cookie);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("网易云 EAPI 请求失败: {e}"))?;
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("读取网易云 EAPI 响应失败: {e}"))?;
        crypto::eapi_decrypt_response(&bytes)
    }
}

pub fn upgrade_cover_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let https = if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        trimmed.to_string()
    };
    let clean = https.split("?param=").next().unwrap_or(&https);
    format!("{clean}?param=1080y1080")
}

pub fn normalize_song(raw: &Value) -> Value {
    let id = raw
        .get("id")
        .map(|v| {
            v.as_i64()
                .map(|n| n.to_string())
                .or_else(|| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default()
        })
        .unwrap_or_default();

    let ar = raw
        .get("ar")
        .or_else(|| raw.get("artists"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let al = raw
        .get("al")
        .or_else(|| raw.get("album"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let artist_names: Vec<String> = ar
        .iter()
        .filter_map(|a| a.get("name").and_then(|n| n.as_str()).filter(|s| !s.is_empty()))
        .map(|s| s.to_string())
        .collect();
    let artist = if artist_names.is_empty() {
        "未知艺术家".to_string()
    } else {
        artist_names.join(" / ")
    };

    let artists: Vec<Value> = ar
        .iter()
        .filter_map(|a| {
            let name = a.get("name")?.as_str()?;
            if name.is_empty() {
                return None;
            }
            let aid = a.get("id").and_then(|v| {
                v.as_i64()
                    .map(|n| n.to_string())
                    .or_else(|| v.as_str().map(|s| s.to_string()))
            });
            Some(json!({
                "id": aid,
                "name": name,
            }))
        })
        .collect();

    let album_name = al.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let album_id = al.get("id").and_then(|v| {
        v.as_i64()
            .map(|n| n.to_string())
            .or_else(|| v.as_str().map(|s| s.to_string()))
    });
    let cover_raw = al
        .get("picUrl")
        .or_else(|| raw.get("picUrl"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let disc = raw
        .get("cd")
        .or_else(|| raw.get("disc"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let track_no = raw
        .get("no")
        .and_then(|v| v.as_i64())
        .filter(|n| *n > 0);

    let duration_ms = raw
        .get("dt")
        .or_else(|| raw.get("duration"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    let mut out = json!({
        "id": format!("ncm_{id}"),
        "rawId": id,
        "source": "netease",
        "title": raw.get("name").and_then(|v| v.as_str()).unwrap_or("未知歌曲"),
        "artist": artist,
        "artists": artists,
        "album": album_name,
        "albumId": album_id,
        "durationMs": duration_ms,
        "coverUrl": upgrade_cover_url(cover_raw),
        "fee": raw.get("fee").and_then(|v| v.as_i64()).unwrap_or(0),
        "mv": raw.get("mv").and_then(|v| v.as_i64()).unwrap_or(0),
        "privilege": raw.get("privilege").cloned().unwrap_or(Value::Null),
    });
    if let Some(d) = disc {
        out["disc"] = Value::String(d.to_string());
    }
    if let Some(no) = track_no {
        out["trackNo"] = json!(no);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_song_and_merges_cookies_accurately() {
        let raw = json!({
            "id": 186016,
            "name": "晴天",
            "ar": [{ "id": 6452, "name": "周杰伦" }],
            "al": { "id": 18905, "name": "叶惠美", "picUrl": "http://p1.music.126.net/abc.jpg?param=200y200" },
            "dt": 269000,
            "fee": 8,
            "no": 3
        });
        let song = normalize_song(&raw);
        assert_eq!(song["id"], "ncm_186016");
        assert_eq!(song["rawId"], "186016");
        assert_eq!(song["artist"], "周杰伦");
        assert_eq!(song["album"], "叶惠美");
        assert_eq!(song["trackNo"], 3);
        assert_eq!(song["coverUrl"], "https://p1.music.126.net/abc.jpg?param=1080y1080");

        let merged = NeteaseClient::merge_set_cookies(
            "a=1; __csrf=old",
            &[
                "MUSIC_U=xyz; Path=/; HttpOnly".to_string(),
                "__csrf=new; Path=/".to_string(),
            ],
        );
        assert_eq!(NeteaseClient::extract_cookie_value(&merged, "MUSIC_U"), "xyz");
        assert_eq!(NeteaseClient::extract_cookie_value(&merged, "__csrf"), "new");
        assert_eq!(NeteaseClient::extract_cookie_value(&merged, "a"), "1");
    }
}
