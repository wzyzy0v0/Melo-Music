use base64::Engine as _;
use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "wav", "m4a", "aac", "ogg", "opus", "wma", "aiff", "alac", "wv", "ape",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalTrack {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    pub format: String,
    pub bitrate_kbps: Option<u32>,
    pub sample_rate_hz: Option<u32>,
    pub bit_depth: Option<u8>,
    pub lossless: bool,
    pub cover_path: Option<String>,
    pub has_lyrics: bool,
    pub cue_start_ms: Option<u64>,
    pub cue_end_ms: Option<u64>,
    pub cue_sheet_path: Option<String>,
}

fn is_audio_file(path: &Path) -> bool {
    if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
        // Skip macOS AppleDouble metadata files (._*) and hidden dotfiles
        if name.starts_with("._") || name.starts_with('.') {
            return false;
        }
    }
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() < 1024 {
            return false;
        }
    }
    path.extension()
        .and_then(|s| s.to_str())
        .map(|ext| AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn hash_str(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())[..16].to_string()
}

fn hash_bytes(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())[..20].to_string()
}

fn ext_from_mime(mime: Option<&MimeType>) -> &'static str {
    match mime {
        Some(MimeType::Png) => "png",
        Some(MimeType::Jpeg) => "jpg",
        Some(MimeType::Bmp) => "bmp",
        Some(MimeType::Gif) => "gif",
        Some(MimeType::Tiff) => "tiff",
        _ => "jpg",
    }
}

fn find_folder_cover(audio_path: &Path) -> Option<String> {
    let parent = audio_path.parent()?;
    for candidate in [
        "cover.jpg",
        "cover.png",
        "Cover.jpg",
        "Cover.png",
        "folder.jpg",
        "folder.png",
        "front.jpg",
        "front.png",
    ] {
        let p = parent.join(candidate);
        if p.exists() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    None
}

fn find_sibling_lyric(audio_path: &Path) -> Option<PathBuf> {
    for ext in ["ttml", "yrc", "eslrc", "lrc"] {
        let candidate = audio_path.with_extension(ext);
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

fn parse_cue_timestamp_ms(ts: &str) -> Option<u64> {
    let parts: Vec<&str> = ts.trim().split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let min: u64 = parts[0].parse().ok()?;
    let sec: u64 = parts[1].parse().ok()?;
    let frames: u64 = parts[2].parse().ok()?; // 75 frames per second in Red Book CD CUE
    Some((min * 60 + sec) * 1000 + (frames * 1000) / 75)
}

fn extract_quoted_or_rest(line: &str) -> String {
    let trimmed = line.trim();
    if let Some(first) = trimmed.find('"') {
        if let Some(last) = trimmed.rfind('"') {
            if last > first {
                return trimmed[first + 1..last].trim().to_string();
            }
        }
    }
    trimmed.to_string()
}

struct CueEntry {
    title: String,
    performer: String,
    index01_ms: u64,
}

fn parse_cue_sheet(cue_path: &Path, cover_cache_dir: &Path) -> Option<(PathBuf, Vec<LocalTrack>)> {
    let raw_bytes = std::fs::read(cue_path).ok()?;
    let content = String::from_utf8_lossy(&raw_bytes)
        .trim_start_matches('\u{feff}')
        .to_string();
    let parent = cue_path.parent()?;

    let mut album_title = cue_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("CUE 整轨专辑")
        .to_string();
    let mut album_artist = String::new();
    let mut audio_file_name = String::new();
    let mut entries: Vec<CueEntry> = Vec::new();
    let mut in_track = false;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let upper = line.to_ascii_uppercase();
        if upper.starts_with("FILE ") {
            if audio_file_name.is_empty() {
                audio_file_name = extract_quoted_or_rest(&line[5..]);
            }
        } else if upper.starts_with("TRACK ") && upper.contains("AUDIO") {
            in_track = true;
            entries.push(CueEntry {
                title: String::new(),
                performer: String::new(),
                index01_ms: 0,
            });
        } else if upper.starts_with("TITLE ") {
            let val = extract_quoted_or_rest(&line[6..]);
            if in_track {
                if let Some(cur) = entries.last_mut() {
                    cur.title = val;
                }
            } else if !val.is_empty() {
                album_title = val;
            }
        } else if upper.starts_with("PERFORMER ") {
            let val = extract_quoted_or_rest(&line[10..]);
            if in_track {
                if let Some(cur) = entries.last_mut() {
                    cur.performer = val;
                }
            } else if !val.is_empty() {
                album_artist = val;
            }
        } else if in_track && upper.starts_with("INDEX 01 ") {
            if let Some(ms) = parse_cue_timestamp_ms(&line[9..]) {
                if let Some(cur) = entries.last_mut() {
                    cur.index01_ms = ms;
                }
            }
        }
    }

    if entries.is_empty() {
        return None;
    }

    // Locate target audio image file (fallback to matching stem with flac/wav/ape/wv)
    let mut audio_path = parent.join(&audio_file_name);
    if !audio_path.is_file() {
        let cue_stem = cue_path.file_stem()?.to_string_lossy().to_string();
        for ext in ["flac", "wav", "ape", "wv", "alac", "mp3"] {
            let cand = parent.join(format!("{}.{}", cue_stem, ext));
            if cand.is_file() {
                audio_path = cand;
                break;
            }
        }
    }
    if !audio_path.is_file() {
        return None;
    }

    let base = parse_audio_file(&audio_path, cover_cache_dir)?;
    let cue_path_str = cue_path.to_string_lossy().to_string();
    let total_ms = base.duration_ms;

    let mut out = Vec::with_capacity(entries.len());
    for (idx, ent) in entries.iter().enumerate() {
        let start_ms = ent.index01_ms;
        let end_ms = if idx + 1 < entries.len() {
            entries[idx + 1].index01_ms.max(start_ms)
        } else {
            total_ms.max(start_ms)
        };
        let dur_ms = end_ms.saturating_sub(start_ms);
        let title = if ent.title.is_empty() {
            format!("Track {:02}", idx + 1)
        } else {
            ent.title.clone()
        };
        let artist = if !ent.performer.is_empty() {
            ent.performer.clone()
        } else if !album_artist.is_empty() {
            album_artist.clone()
        } else {
            base.artist.clone()
        };

        out.push(LocalTrack {
            id: format!("cue_{}_{:02}", hash_str(&cue_path_str), idx + 1),
            path: base.path.clone(),
            title,
            artist,
            album: album_title.clone(),
            duration_ms: dur_ms,
            format: format!("CUE · {}", base.format),
            bitrate_kbps: base.bitrate_kbps,
            sample_rate_hz: base.sample_rate_hz,
            bit_depth: base.bit_depth,
            lossless: base.lossless,
            cover_path: base.cover_path.clone(),
            has_lyrics: base.has_lyrics,
            cue_start_ms: Some(start_ms),
            cue_end_ms: Some(end_ms),
            cue_sheet_path: Some(cue_path_str.clone()),
        });
    }

    Some((audio_path, out))
}

pub fn scan_directories(dirs: &[String], cover_cache_dir: &Path) -> Vec<LocalTrack> {
    let _ = std::fs::create_dir_all(cover_cache_dir);
    let mut tracks = Vec::new();
    let mut cue_owned_files = std::collections::HashSet::<PathBuf>::new();
    let mut audio_candidates = Vec::<PathBuf>::new();

    for dir in dirs {
        let root = Path::new(dir);
        if !root.exists() {
            continue;
        }
        for entry in WalkDir::new(root)
            .follow_links(true)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if path
                .extension()
                .and_then(|s| s.to_str())
                .map(|e| e.eq_ignore_ascii_case("cue"))
                .unwrap_or(false)
            {
                if let Some((img_path, cue_tracks)) = parse_cue_sheet(path, cover_cache_dir) {
                    cue_owned_files.insert(img_path);
                    tracks.extend(cue_tracks);
                }
                continue;
            }
            if is_audio_file(path) {
                audio_candidates.push(path.to_path_buf());
            }
        }
    }

    for path in audio_candidates {
        if cue_owned_files.contains(&path) {
            continue;
        }
        if let Some(track) = parse_audio_file(&path, cover_cache_dir) {
            tracks.push(track);
        }
    }

    tracks.sort_by_key(|a| a.title.to_lowercase());
    tracks
}

fn parse_audio_file(path: &Path, cover_cache_dir: &Path) -> Option<LocalTrack> {
    let path_str = path.to_string_lossy().to_string();
    let file_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown Track")
        .to_string();
    let format = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("AUDIO")
        .to_ascii_uppercase();

    let lossless = matches!(
        format.as_str(),
        "FLAC" | "WAV" | "ALAC" | "AIFF" | "WV" | "APE"
    );

    let mut title = file_stem;
    let mut artist = "未知艺术家".to_string();
    let mut album = "本地音乐".to_string();
    let mut duration_ms = 0u64;
    let mut bitrate_kbps = None;
    let mut sample_rate_hz = None;
    let mut bit_depth = None;
    let mut cover_path = None;
    let mut has_embedded_lyrics = false;

    if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
        let props = tagged.properties();
        duration_ms = props.duration().as_millis() as u64;
        bitrate_kbps = props.audio_bitrate();
        sample_rate_hz = props.sample_rate();
        bit_depth = props.bit_depth();

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(t) = tag.title() {
                if !t.trim().is_empty() {
                    title = t.to_string();
                }
            }
            if let Some(a) = tag.artist() {
                if !a.trim().is_empty() {
                    artist = a.to_string();
                }
            }
            if let Some(al) = tag.album() {
                if !al.trim().is_empty() {
                    album = al.to_string();
                }
            }
            if tag.get_string(&ItemKey::Lyrics).is_some() {
                has_embedded_lyrics = true;
            }
            // Extract original full-resolution embedded album cover directly to cache
            if let Some(pic) = tag.pictures().first() {
                let data = pic.data();
                if data.len() > 256 {
                    let ext = ext_from_mime(pic.mime_type());
                    let filename = format!("{}.{}", hash_bytes(data), ext);
                    let cached = cover_cache_dir.join(filename);
                    if !cached.exists() {
                        let _ = std::fs::write(&cached, data);
                    }
                    cover_path = Some(cached.to_string_lossy().to_string());
                }
            }
        }
    }

    if cover_path.is_none() {
        cover_path = find_folder_cover(path);
    }

    let has_lyrics = has_embedded_lyrics || find_sibling_lyric(path).is_some();

    Some(LocalTrack {
        id: format!("local_{}", hash_str(&path_str)),
        path: path_str,
        title,
        artist,
        album,
        duration_ms,
        format,
        bitrate_kbps,
        sample_rate_hz,
        bit_depth,
        lossless,
        cover_path,
        has_lyrics,
        cue_start_ms: None,
        cue_end_ms: None,
        cue_sheet_path: None,
    })
}

pub fn read_local_lyrics(audio_path: &str) -> Option<String> {
    let path = Path::new(audio_path);
    if let Some(lrc_path) = find_sibling_lyric(path) {
        if let Ok(content) = std::fs::read_to_string(&lrc_path) {
            if !content.trim().is_empty() {
                return Some(content);
            }
        }
    }
    if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(lyr) = tag.get_string(&ItemKey::Lyrics) {
                if !lyr.trim().is_empty() {
                    return Some(lyr.to_string());
                }
            }
        }
    }
    None
}

pub fn write_local_tags(
    audio_path: &str,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    cover_bytes: Option<Vec<u8>>,
    cover_cache_dir: &Path,
) -> Result<LocalTrack, String> {
    let path = Path::new(audio_path);
    if !path.exists() {
        return Err("本地音频文件不存在".to_string());
    }

    let mut tagged = Probe::open(path)
        .map_err(|e| format!("打开音频失败: {}", e))?
        .read()
        .map_err(|e| format!("读取音频标签失败: {}", e))?;

    let tag_type = tagged.primary_tag_type();
    if tagged.primary_tag().is_none() {
        tagged.insert_tag(Tag::new(tag_type));
    }
    let tag = tagged
        .primary_tag_mut()
        .ok_or_else(|| "当前音频格式暂不支持写入标签".to_string())?;

    if let Some(t) = title {
        let v = t.trim();
        if !v.is_empty() {
            tag.set_title(v.to_string());
        }
    }
    if let Some(a) = artist {
        let v = a.trim();
        if !v.is_empty() {
            tag.set_artist(v.to_string());
        }
    }
    if let Some(al) = album {
        let v = al.trim();
        if !v.is_empty() {
            tag.set_album(v.to_string());
        }
    }

    if let Some(bytes) = cover_bytes {
        if bytes.len() > 256 {
            let mut cursor = std::io::Cursor::new(bytes);
            let mut pic = Picture::from_reader(&mut cursor)
                .map_err(|e| format!("识别封面图片格式失败: {}", e))?;
            pic.set_pic_type(PictureType::CoverFront);
            tag.remove_picture_type(PictureType::CoverFront);
            tag.push_picture(pic);
        }
    }

    // Atomic temp-copy write so any failure never corrupts the original audio file
    let parent = path
        .parent()
        .ok_or_else(|| "无法定位音频父目录".to_string())?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("track");
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(".{}.melo-tag-{}.{}", file_name, nonce, ext));

    std::fs::copy(path, &tmp_path).map_err(|e| format!("创建标签临时副本失败: {}", e))?;

    let write_res = tagged
        .save_to_path(&tmp_path, WriteOptions::default())
        .map_err(|e| format!("写入音频标签失败: {}", e));
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = std::fs::rename(&tmp_path, path) {
        // On Windows, rename over an existing file can fail; fallback to copy + remove tmp
        if let Err(copy_err) = std::fs::copy(&tmp_path, path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("替换音频文件失败: {} ({})", copy_err, err));
        }
        let _ = std::fs::remove_file(&tmp_path);
    }

    let _ = std::fs::create_dir_all(cover_cache_dir);
    parse_audio_file(path, cover_cache_dir).ok_or_else(|| "重新解析音频失败".to_string())
}

pub fn embed_downloaded_tags(
    audio_path: &Path,
    title: Option<&str>,
    artist: Option<&str>,
    album: Option<&str>,
    track_number: Option<u32>,
    lyrics: Option<&str>,
    cover_bytes: Option<Vec<u8>>,
) -> Result<(), String> {
    if !audio_path.exists() {
        return Err("音频文件不存在".to_string());
    }

    let mut tagged = Probe::open(audio_path)
        .map_err(|e| format!("打开音频失败: {}", e))?
        .read()
        .map_err(|e| format!("读取音频标签失败: {}", e))?;

    let tag_type = tagged.primary_tag_type();
    if tagged.primary_tag().is_none() {
        tagged.insert_tag(Tag::new(tag_type));
    }
    let tag = tagged
        .primary_tag_mut()
        .ok_or_else(|| "当前音频格式暂不支持写入标签".to_string())?;

    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        tag.set_title(t.to_string());
    }
    if let Some(a) = artist.map(str::trim).filter(|s| !s.is_empty()) {
        tag.set_artist(a.to_string());
    }
    if let Some(al) = album.map(str::trim).filter(|s| !s.is_empty()) {
        tag.set_album(al.to_string());
    }
    if let Some(num) = track_number.filter(|n| *n > 0) {
        tag.set_track(num);
    }
    if let Some(lyr) = lyrics.map(str::trim).filter(|s| !s.is_empty()) {
        tag.insert_text(ItemKey::Lyrics, lyr.to_string());
    }
    if let Some(bytes) = cover_bytes {
        if bytes.len() > 256 {
            let mut cursor = std::io::Cursor::new(bytes);
            if let Ok(mut pic) = Picture::from_reader(&mut cursor) {
                pic.set_pic_type(PictureType::CoverFront);
                tag.remove_picture_type(PictureType::CoverFront);
                tag.push_picture(pic);
            }
        }
    }

    let parent = audio_path
        .parent()
        .ok_or_else(|| "无法定位音频父目录".to_string())?;
    let file_name = audio_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("track");
    let ext = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(".{}.melo-tag-{}.{}", file_name, nonce, ext));

    std::fs::copy(audio_path, &tmp_path).map_err(|e| format!("创建标签临时副本失败: {}", e))?;
    if let Err(err) = tagged.save_to_path(&tmp_path, WriteOptions::default()) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("写入音频标签失败: {}", err));
    }

    if let Err(err) = std::fs::rename(&tmp_path, audio_path) {
        if let Err(copy_err) = std::fs::copy(&tmp_path, audio_path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("替换音频文件失败: {} ({})", copy_err, err));
        }
        let _ = std::fs::remove_file(&tmp_path);
    }
    Ok(())
}

pub fn decode_cover_base64(cover_input: &str) -> Result<Vec<u8>, String> {
    let trimmed = cover_input.trim();
    if let Some(idx) = trimmed.find("base64,") {
        let b64 = &trimmed[idx + 7..];
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("封面 Base64 解码失败: {}", e))?;
        return Ok(bytes);
    }
    Err("无效的 Base64 封面数据".to_string())
}
