use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

pub const MAX_TEXT_FILE_BYTES: usize = 20 * 1024 * 1024; // 20 MB
pub const MAX_COVER_BYTES: usize = 15 * 1024 * 1024; // 15 MB
pub const MAX_AUDIO_DOWNLOAD_BYTES: u64 = 500 * 1024 * 1024; // 500 MB
pub const MAX_INSTALLER_DOWNLOAD_BYTES: u64 = 300 * 1024 * 1024; // 300 MB
pub const MAX_REDIRECT_HOPS: usize = 5;

const ALLOWED_TEXT_EXTS: &[&str] = &["json", "js", "m3u8", "m3u", "lrc", "txt"];
const ALLOWED_AUDIO_EXTS: &[&str] = &[
    "mp3", "flac", "wav", "m4a", "aac", "ogg", "opus", "alac", "wma", "aiff", "aif", "ape", "wv",
];
const ALLOWED_IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];

pub struct AccessRegistry {
    pub download_dir: RwLock<PathBuf>,
    pub cover_cache_dir: PathBuf,
    pub library_dirs: RwLock<HashSet<PathBuf>>,
    pub library_files: RwLock<HashSet<PathBuf>>,
    pub approved_read_files: RwLock<HashSet<PathBuf>>,
    pub approved_write_files: RwLock<HashSet<PathBuf>>,
    pub approved_write_dirs: RwLock<HashSet<PathBuf>>,
    pub approved_cover_files: RwLock<HashSet<PathBuf>>,
}

impl AccessRegistry {
    pub fn new(download_dir: PathBuf, cover_cache_dir: PathBuf) -> Self {
        Self {
            download_dir: RwLock::new(download_dir),
            cover_cache_dir,
            library_dirs: RwLock::new(HashSet::new()),
            library_files: RwLock::new(HashSet::new()),
            approved_read_files: RwLock::new(HashSet::new()),
            approved_write_files: RwLock::new(HashSet::new()),
            approved_write_dirs: RwLock::new(HashSet::new()),
            approved_cover_files: RwLock::new(HashSet::new()),
        }
    }

    pub fn canonical_download_dir(&self) -> PathBuf {
        let dir = self.download_dir.read().unwrap().clone();
        let _ = std::fs::create_dir_all(&dir);
        std::fs::canonicalize(&dir).unwrap_or(dir)
    }

    pub fn set_download_dir(&self, dir: PathBuf) -> Result<PathBuf, String> {
        if dir.as_os_str().is_empty() {
            return Err("下载目录路径不能为空".to_string());
        }
        if dir.parent().is_none() {
            return Err("不能将磁盘根目录设为下载目录".to_string());
        }
        std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建下载目录: {}", e))?;
        let canon = std::fs::canonicalize(&dir).unwrap_or(dir);
        if !canon.is_dir() {
            return Err("所选路径不是有效文件夹".to_string());
        }
        *self.download_dir.write().unwrap() = canon.clone();
        Ok(canon)
    }

    pub fn replace_library_dirs(&self, dirs: &[String]) -> (Vec<PathBuf>, Vec<PathBuf>) {
        let mut next = HashSet::new();
        for d in dirs {
            let p = PathBuf::from(d);
            if p.is_dir() {
                if let Ok(canon) = std::fs::canonicalize(&p) {
                    next.insert(canon);
                }
            }
        }
        let mut guard = self.library_dirs.write().unwrap();
        let removed: Vec<PathBuf> = guard.difference(&next).cloned().collect();
        let added: Vec<PathBuf> = next.difference(&guard).cloned().collect();
        *guard = next;
        (added, removed)
    }

    pub fn replace_library_files<I: IntoIterator<Item = PathBuf>>(&self, files: I) {
        let mut next = HashSet::new();
        for f in files {
            if let Ok(canon) = std::fs::canonicalize(&f) {
                next.insert(canon);
            }
        }
        if let Ok(mut guard) = self.library_files.write() {
            *guard = next;
        }
    }

    pub fn approve_read_file(&self, path: &Path) -> Result<PathBuf, String> {
        let canon = canonicalize_existing(path)?;
        if !canon.is_file() {
            return Err("只能授权读取普通文件".to_string());
        }
        if let Ok(mut g) = self.approved_read_files.write() {
            g.insert(canon.clone());
        }
        Ok(canon)
    }

    pub fn approve_write_file(&self, path: &Path) -> Result<PathBuf, String> {
        let resolved = canonicalize_for_write(path)?;
        if let Ok(mut g) = self.approved_write_files.write() {
            g.insert(resolved.clone());
        }
        Ok(resolved)
    }

    pub fn approve_write_dir(&self, dir: &Path) -> Result<PathBuf, String> {
        let canon = canonicalize_existing(dir)?;
        if !canon.is_dir() {
            return Err("请选择有效目录".to_string());
        }
        if let Ok(mut g) = self.approved_write_dirs.write() {
            g.insert(canon.clone());
        }
        Ok(canon)
    }

    pub fn approve_cover_file(&self, path: &Path) -> Result<PathBuf, String> {
        let canon = canonicalize_existing(path)?;
        if !canon.is_file() {
            return Err("请选择有效的本地图片文件".to_string());
        }
        if let Ok(mut g) = self.approved_cover_files.write() {
            g.insert(canon.clone());
        }
        Ok(canon)
    }

    pub fn validate_text_read(&self, raw_path: &str) -> Result<PathBuf, String> {
        reject_parent_traversal(raw_path)?;
        let canon = canonicalize_existing(Path::new(raw_path))?;
        if !canon.is_file() {
            return Err("目标不是普通文件".to_string());
        }
        check_extension_in(&canon, ALLOWED_TEXT_EXTS, "不允许读取该文件类型")?;
        let meta = std::fs::metadata(&canon).map_err(|e| format!("无法读取文件信息: {}", e))?;
        if meta.len() > MAX_TEXT_FILE_BYTES as u64 {
            return Err("文件体积超出允许读取上限 (20 MB)".to_string());
        }
        let allowed = self
            .approved_read_files
            .read()
            .map(|g| g.contains(&canon))
            .unwrap_or(false);
        if !allowed {
            return Err("拒绝读取未授权路径的文件，请通过系统文件对话框选择".to_string());
        }
        Ok(canon)
    }

    pub fn validate_text_write(&self, raw_path: &str, content_len: usize) -> Result<PathBuf, String> {
        reject_parent_traversal(raw_path)?;
        if content_len > MAX_TEXT_FILE_BYTES {
            return Err("写入内容超出大小上限 (20 MB)".to_string());
        }
        let target = canonicalize_for_write(Path::new(raw_path))?;
        check_extension_in(&target, ALLOWED_TEXT_EXTS, "不允许写入该文件类型")?;

        let direct_allowed = self
            .approved_write_files
            .read()
            .map(|g| g.contains(&target))
            .unwrap_or(false);
        if direct_allowed {
            return Ok(target);
        }

        // Also allow single-level filename directly inside an approved export directory
        if let Some(parent) = target.parent() {
            let dir_allowed = self
                .approved_write_dirs
                .read()
                .map(|g| g.contains(parent))
                .unwrap_or(false);
            if dir_allowed {
                return Ok(target);
            }
        }

        Err("拒绝写入未授权路径，请通过系统保存或目录选择对话框授权".to_string())
    }

    pub fn validate_batch_export_target(&self, dir: &str, filename: &str) -> Result<PathBuf, String> {
        reject_parent_traversal(dir)?;
        let trimmed = filename.trim();
        if trimmed.is_empty()
            || trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed.contains(':')
            || trimmed.contains("..")
        {
            return Err("导出文件名不合法，不能包含路径分隔符或盘符".to_string());
        }
        let canon_dir = canonicalize_existing(Path::new(dir))?;
        let dir_allowed = self
            .approved_write_dirs
            .read()
            .map(|g| g.contains(&canon_dir))
            .unwrap_or(false);
        if !dir_allowed {
            return Err("目标导出目录未经过用户授权".to_string());
        }
        let target = canon_dir.join(trimmed);
        check_extension_in(&target, ALLOWED_TEXT_EXTS, "不允许导出该文件扩展名")?;
        if target.exists() {
            let canon_target = std::fs::canonicalize(&target)
                .map_err(|e| format!("无法校验导出目标: {}", e))?;
            if !canon_target.starts_with(&canon_dir) {
                return Err("导出目标发生符号链接逃逸，已拒绝".to_string());
            }
        }
        Ok(target)
    }

    pub fn validate_trash_target(&self, raw_path: &str) -> Result<PathBuf, String> {
        reject_parent_traversal(raw_path)?;
        let p = Path::new(raw_path);
        let sym_meta = std::fs::symlink_metadata(p).map_err(|_| "文件不存在".to_string())?;
        if sym_meta.is_dir() {
            return Err("安全限制：拒绝将整个目录移入回收站".to_string());
        }
        let canon = canonicalize_existing(p)?;
        if !canon.is_file() {
            return Err("安全限制：仅允许删除普通文件".to_string());
        }

        let dl_dir = self.canonical_download_dir();
        if canon.starts_with(&dl_dir) {
            return Ok(canon);
        }
        let in_lib = self
            .library_dirs
            .read()
            .map(|dirs| dirs.iter().any(|d| canon.starts_with(d)))
            .unwrap_or(false);
        if in_lib {
            return Ok(canon);
        }
        Err("安全限制：只能删除已扫描曲库或下载目录内的文件".to_string())
    }

    pub fn validate_library_audio(&self, raw_path: &str) -> Result<PathBuf, String> {
        reject_parent_traversal(raw_path)?;
        let canon = canonicalize_existing(Path::new(raw_path))?;
        if !canon.is_file() {
            return Err("目标音频不是普通文件".to_string());
        }
        check_extension_in(&canon, ALLOWED_AUDIO_EXTS, "目标文件不是受支持的音频格式")?;

        let in_files = self
            .library_files
            .read()
            .map(|g| g.contains(&canon))
            .unwrap_or(false);
        if in_files {
            return Ok(canon);
        }
        let in_dirs = self
            .library_dirs
            .read()
            .map(|dirs| dirs.iter().any(|d| canon.starts_with(d)))
            .unwrap_or(false);
        if in_dirs {
            return Ok(canon);
        }
        let dl_dir = self.canonical_download_dir();
        if canon.starts_with(&dl_dir) {
            return Ok(canon);
        }
        Err("安全限制：仅允许修改已扫描曲库或下载目录内的音频标签".to_string())
    }

    pub fn validate_local_cover(&self, raw_path: &str) -> Result<PathBuf, String> {
        reject_parent_traversal(raw_path)?;
        let canon = canonicalize_existing(Path::new(raw_path))?;
        if !canon.is_file() {
            return Err("本地封面不是普通文件".to_string());
        }
        check_extension_in(&canon, ALLOWED_IMAGE_EXTS, "本地封面仅支持 JPG/PNG/WebP/GIF/BMP 图片")?;
        let meta = std::fs::metadata(&canon).map_err(|e| format!("读取封面信息失败: {}", e))?;
        if meta.len() == 0 || meta.len() > MAX_COVER_BYTES as u64 {
            return Err("本地封面文件大小无效或超出 15 MB 上限".to_string());
        }
        let approved = self
            .approved_cover_files
            .read()
            .map(|g| g.contains(&canon))
            .unwrap_or(false);
        let in_cover_cache = std::fs::canonicalize(&self.cover_cache_dir)
            .map(|c| canon.starts_with(c))
            .unwrap_or(false);
        if !approved && !in_cover_cache {
            return Err("拒绝读取未授权的本地封面路径，请通过图片选择框选取".to_string());
        }
        Ok(canon)
    }
}

pub fn reject_parent_traversal(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    for comp in Path::new(trimmed).components() {
        if matches!(comp, Component::ParentDir) {
            return Err("路径包含非法上级目录引用 (..)，已拒绝".to_string());
        }
    }
    Ok(())
}

pub fn canonicalize_existing(path: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path).map_err(|_| format!("无法定位路径: {}", path.display()))
}

pub fn canonicalize_for_write(path: &Path) -> Result<PathBuf, String> {
    if path.exists() {
        return std::fs::canonicalize(path).map_err(|e| format!("路径规范化失败: {}", e));
    }
    let parent = path
        .parent()
        .ok_or_else(|| "写入路径缺少父目录".to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "写入路径缺少文件名".to_string())?;
    let canon_parent =
        std::fs::canonicalize(parent).map_err(|e| format!("目标父目录不存在或不可访问: {}", e))?;
    Ok(canon_parent.join(file_name))
}

pub fn check_extension_in(path: &Path, allowed: &[&str], err_msg: &str) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext.is_empty() || !allowed.iter().any(|a| *a == ext) {
        return Err(format!("{} (.{})", err_msg, ext));
    }
    Ok(ext)
}

pub fn is_allowed_audio_ext(ext: &str) -> bool {
    let low = ext.trim_start_matches('.').to_ascii_lowercase();
    ALLOWED_AUDIO_EXTS.iter().any(|a| *a == low)
}

pub fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < 12 {
        return None;
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    None
}

pub fn looks_like_html_or_executable(bytes: &[u8]) -> bool {
    if bytes.len() >= 2 && bytes.starts_with(b"MZ") {
        return true; // Windows PE executable (.exe / .dll)
    }
    if bytes.len() >= 4 && bytes.starts_with(&[0x7F, b'E', b'L', b'F']) {
        return true; // ELF executable
    }
    let head = std::str::from_utf8(&bytes[..bytes.len().min(256)])
        .unwrap_or("")
        .trim_start()
        .to_ascii_lowercase();
    head.starts_with("<!doctype html")
        || head.starts_with("<html")
        || head.starts_with("<script")
        || head.starts_with("@echo off")
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ipv4(mapped);
            }
            is_blocked_ipv6(v6)
        }
    }
}

fn is_blocked_ipv4(v4: Ipv4Addr) -> bool {
    let [a, b, _, _] = v4.octets();
    v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_unspecified()
        || v4.is_multicast()
        || a == 0
        || (a == 100 && (64..=127).contains(&b)) // CGNAT 100.64.0.0/10
        || (a == 192 && b == 0)
        || (a == 198 && (b == 18 || b == 19)) // Benchmark
}

fn is_tun_fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            a == 198 && (b == 18 || b == 19)
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                let [a, b, _, _] = mapped.octets();
                return a == 198 && (b == 18 || b == 19);
            }
            false
        }
    }
}

fn is_blocked_ipv6(v6: Ipv6Addr) -> bool {
    let seg0 = v6.segments()[0];
    v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || (seg0 & 0xfe00) == 0xfc00 // Unique local fc00::/7
        || (seg0 & 0xffc0) == 0xfe80 // Link-local fe80::/10
}

pub async fn validate_remote_url_ssrf(raw_url: &str, https_only: bool) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw_url.trim()).map_err(|_| "无效的远程地址".to_string())?;
    let scheme = parsed.scheme();
    if https_only {
        if scheme != "https" {
            return Err("安全限制：仅允许 HTTPS 地址".to_string());
        }
    } else if scheme != "http" && scheme != "https" {
        return Err("安全限制：仅允许 HTTP/HTTPS 地址".to_string());
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "远程地址缺少主机名".to_string())?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".lan")
        || host.ends_with(".home.arpa")
    {
        return Err("安全限制：拒绝访问本机或内网域名".to_string());
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(format!("安全限制：拒绝访问内网或回环地址 ({})", ip));
        }
        return Ok(parsed);
    }

    if !host.contains('.') {
        return Err("安全限制：拒绝访问单段内网主机名".to_string());
    }

    let port = parsed.port_or_known_default().unwrap_or(if scheme == "https" { 443 } else { 80 });
    let addrs = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|e| format!("域名解析失败: {}", e))?;

    let mut resolved_any = false;
    for addr in addrs {
        resolved_any = true;
        // 仅允许合法公网域名经 Clash/Mihomo/sing-box TUN Fake-IP 虚拟网卡映射出的 198.18.0.0/15；
        // 字面量 IP 与真实内网/回环/链路本地地址继续严格拦截。
        if is_blocked_ip(addr.ip()) && !is_tun_fake_ip(addr.ip()) {
            return Err(format!(
                "安全限制：目标域名解析到内网或回环地址 ({})，已拦截",
                addr.ip()
            ));
        }
    }
    if !resolved_any {
        return Err("域名未解析到有效公网地址".to_string());
    }
    Ok(parsed)
}

/// Perform a safe HTTP(S) GET following up to MAX_REDIRECT_HOPS manually,
/// validating every hop against SSRF / private IPs.
pub async fn safe_get_following_redirects(
    raw_url: &str,
    https_only: bool,
    timeout: Duration,
) -> Result<reqwest::Response, String> {
    safe_get_following_redirects_with_headers(raw_url, https_only, timeout, None).await
}

/// Same as `safe_get_following_redirects`, with optional extra request headers (e.g. `Range`).
pub async fn safe_get_following_redirects_with_headers(
    raw_url: &str,
    https_only: bool,
    timeout: Duration,
    extra_headers: Option<&reqwest::header::HeaderMap>,
) -> Result<reqwest::Response, String> {
    let bypass_proxy = url::Url::parse(raw_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()))
        .map(|h| {
            [
                "music.126.net",
                "126.net",
                "163.com",
                "qq.com",
                "gtimg.cn",
                "qpic.cn",
                "kugou.com",
                "kuwo.cn",
                "migu.cn",
                "bilivideo.com",
                "hdslb.com",
            ]
            .iter()
            .any(|d| h == *d || h.ends_with(&format!(".{d}")))
        })
        .unwrap_or(false);
    let mut builder = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);
    if bypass_proxy {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|e| e.to_string())?;

    let mut current = validate_remote_url_ssrf(raw_url, https_only).await?;
    for _ in 0..=MAX_REDIRECT_HOPS {
        let mut req = client.get(current.clone());
        if let Some(hdrs) = extra_headers {
            req = req.headers(hdrs.clone());
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("网络请求失败: {}", e))?;

        if resp.status().is_redirection() {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "重定向响应缺少 Location 头".to_string())?;
            let next_url = current
                .join(loc)
                .map_err(|_| "重定向目标地址无效".to_string())?;
            current = validate_remote_url_ssrf(next_url.as_str(), https_only).await?;
            continue;
        }
        return Ok(resp);
    }
    Err("重定向次数超过安全上限".to_string())
}

pub async fn safe_fetch_cover_image(raw_url: &str) -> Result<Vec<u8>, String> {
    let resp = safe_get_following_redirects(raw_url, false, Duration::from_secs(15)).await?;
    if !resp.status().is_success() {
        return Err(format!("下载封面失败: HTTP {}", resp.status()));
    }
    if let Some(ct) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        let low = ct.to_ascii_lowercase();
        if !low.starts_with("image/") && !low.starts_with("application/octet-stream") {
            return Err(format!("远程封面响应类型非法: {}", ct));
        }
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_COVER_BYTES as u64 {
            return Err("远程封面大小超过 15 MB 上限".to_string());
        }
    }

    let mut out = Vec::new();
    let mut resp = resp;
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if out.len() + chunk.len() > MAX_COVER_BYTES {
            return Err("远程封面大小超过 15 MB 上限".to_string());
        }
        out.extend_from_slice(&chunk);
    }
    if sniff_image_mime(&out).is_none() {
        return Err("远程封面内容不是有效的图片格式".to_string());
    }
    Ok(out)
}

/// Generate a non-colliding file path in `dir` without overwriting existing files.
pub fn unique_non_overwriting_path(dir: &Path, safe_filename: &str) -> PathBuf {
    let candidate = dir.join(safe_filename);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(safe_filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("track");
    let ext = Path::new(safe_filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("mp3");
    for idx in 1..=9999 {
        let next = dir.join(format!("{} ({}).{}", stem, idx, ext));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!(
        "{}_{}.{}",
        stem,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        ext
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_loopback_ips() {
        assert!(is_blocked_ip(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))));
        assert!(is_blocked_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5))));
        assert!(is_blocked_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1))));
        assert!(is_blocked_ip(IpAddr::V4(Ipv4Addr::new(172, 16, 0, 1))));
        assert!(is_blocked_ip(IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254))));
        assert!(is_blocked_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(is_blocked_ip(IpAddr::V6(
            "::ffff:127.0.0.1".parse().unwrap()
        )));
        assert!(!is_blocked_ip(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))));
    }

    #[test]
    fn allows_tun_fake_ip_only_for_resolved_domains() {
        let fake_a = IpAddr::V4(Ipv4Addr::new(198, 18, 0, 255));
        let fake_b = IpAddr::V4(Ipv4Addr::new(198, 19, 1, 1));
        assert!(is_tun_fake_ip(fake_a));
        assert!(is_tun_fake_ip(fake_b));
        assert!(is_blocked_ip(fake_a));
        assert!(is_blocked_ip(fake_b));

        assert!(!is_tun_fake_ip(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))));
        assert!(!is_tun_fake_ip(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1))));
        assert!(!is_tun_fake_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1))));
        assert!(!is_tun_fake_ip(IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254))));
        assert!(!is_tun_fake_ip(IpAddr::V4(Ipv4Addr::new(198, 20, 0, 1))));
    }

    #[test]
    fn sniffs_image_magic_and_rejects_executables() {
        assert_eq!(
            sniff_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0]),
            Some("image/jpeg")
        );
        assert_eq!(
            sniff_image_mime(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]),
            Some("image/png")
        );
        assert_eq!(sniff_image_mime(b"MZ\x90\x00not an image at all"), None);
        assert!(looks_like_html_or_executable(b"MZ\x90\x00binary"));
        assert!(looks_like_html_or_executable(b"<!DOCTYPE html><html>"));
        assert!(!looks_like_html_or_executable(b"fLaC\x00\x00\x00\x22"));
    }

    #[test]
    fn enforces_read_write_trash_and_audio_boundaries() {
        let base = std::env::temp_dir().join(format!(
            "melo-sec-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let lib_dir = base.join("lib");
        let dl_dir = base.join("dl");
        let outside_dir = base.join("outside");
        let export_dir = base.join("export");
        std::fs::create_dir_all(&lib_dir).unwrap();
        std::fs::create_dir_all(&dl_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        std::fs::create_dir_all(&export_dir).unwrap();

        let outside_txt = outside_dir.join("secret.txt");
        std::fs::write(&outside_txt, "secret").unwrap();
        let lib_song = lib_dir.join("song.flac");
        std::fs::write(&lib_song, "fLaC1234567890").unwrap();
        let outside_song = outside_dir.join("other.mp3");
        std::fs::write(&outside_song, "ID31234567890").unwrap();

        let reg = AccessRegistry::new(dl_dir.clone(), base.join("covers"));
        reg.replace_library_dirs(&[lib_dir.to_string_lossy().to_string()]);

        // Unapproved read/write rejected
        assert!(reg.validate_text_read(&outside_txt.to_string_lossy()).is_err());
        assert!(reg.validate_text_write(&outside_txt.to_string_lossy(), 10).is_err());

        // Parent traversal rejected
        assert!(reject_parent_traversal("C:\\foo\\..\\bar.txt").is_err());

        // Directory deletion rejected even inside library
        assert!(reg.validate_trash_target(&lib_dir.to_string_lossy()).is_err());
        // Outside file deletion rejected
        assert!(reg.validate_trash_target(&outside_txt.to_string_lossy()).is_err());
        // Library file deletion allowed
        assert!(reg.validate_trash_target(&lib_song.to_string_lossy()).is_ok());

        // Library audio allowed; outside audio rejected
        assert!(reg.validate_library_audio(&lib_song.to_string_lossy()).is_ok());
        assert!(reg.validate_library_audio(&outside_song.to_string_lossy()).is_err());

        // Batch export rejects path separators and unapproved extensions
        reg.approve_write_dir(&export_dir).unwrap();
        assert!(reg
            .validate_batch_export_target(&export_dir.to_string_lossy(), "ok.js")
            .is_ok());
        assert!(reg
            .validate_batch_export_target(&export_dir.to_string_lossy(), "..\\evil.js")
            .is_err());
        assert!(reg
            .validate_batch_export_target(&export_dir.to_string_lossy(), "evil.exe")
            .is_err());

        // Non-overwriting download path
        let first = dl_dir.join("demo.flac");
        std::fs::write(&first, "x").unwrap();
        let next = unique_non_overwriting_path(&dl_dir, "demo.flac");
        assert_ne!(next, first);
        assert!(next.file_name().unwrap().to_string_lossy().contains("(1)"));

        let _ = std::fs::remove_dir_all(&base);
    }
}
