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

pub fn scan_directories(dirs: &[String], cover_cache_dir: &Path) -> Vec<LocalTrack> {
    let _ = std::fs::create_dir_all(cover_cache_dir);
    let mut tracks = Vec::new();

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
            if !path.is_file() || !is_audio_file(path) {
                continue;
            }
            if let Some(track) = parse_audio_file(path, cover_cache_dir) {
                tracks.push(track);
            }
        }
    }

    tracks.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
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

    tagged
        .save_to_path(path, WriteOptions::default())
        .map_err(|e| format!("写入音频标签失败: {}", e))?;

    let _ = std::fs::create_dir_all(cover_cache_dir);
    parse_audio_file(path, cover_cache_dir).ok_or_else(|| "重新解析音频失败".to_string())
}

pub fn decode_cover_base64_or_file(cover_input: &str) -> Result<Vec<u8>, String> {
    let trimmed = cover_input.trim();
    if let Some(idx) = trimmed.find("base64,") {
        let b64 = &trimmed[idx + 7..];
        return base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("封面 Base64 解码失败: {}", e));
    }
    std::fs::read(trimmed).map_err(|e| format!("读取封面文件失败: {}", e))
}
