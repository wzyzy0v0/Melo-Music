use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct MeloPaths {
    pub data_dir: PathBuf,
    pub audio_cache_dir: PathBuf,
    pub lyrics_cache_dir: PathBuf,
    pub cache_config_path: PathBuf,
    pub stem_cache_dir: PathBuf,
    pub lx_sources_dir: PathBuf,
}

impl MeloPaths {
    pub fn from_root(data_dir: PathBuf) -> Self {
        Self {
            audio_cache_dir: data_dir.join("audio-cache"),
            lyrics_cache_dir: data_dir.join("lyrics-cache"),
            cache_config_path: data_dir.join("cache-config.json"),
            stem_cache_dir: data_dir.join("stems-cache"),
            lx_sources_dir: data_dir.join("lx_sources"),
            data_dir,
        }
    }

    pub fn default_paths() -> Self {
        let local_app_data = std::env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir());
        Self::from_root(local_app_data.join("Melo"))
    }

    pub fn default_legacy_dirs() -> Vec<PathBuf> {
        let local_app_data = std::env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir());
        vec![local_app_data.join("MeloSidecar")]
    }

    /// Ensure canonical directories exist and migrate legacy data idempotently without losing files.
    pub fn init_and_migrate(&self, legacy_dirs: &[PathBuf]) {
        let _ = fs::create_dir_all(&self.data_dir);
        let _ = fs::create_dir_all(&self.audio_cache_dir);
        let _ = fs::create_dir_all(&self.lyrics_cache_dir);
        let _ = fs::create_dir_all(&self.stem_cache_dir);
        let _ = fs::create_dir_all(&self.lx_sources_dir);

        const SECRET_FILES: &[&str] = &["netease_session.json", "cloud-servers.json"];
        for legacy in legacy_dirs {
            if !legacy.exists() || legacy == &self.data_dir {
                continue;
            }
            for file_name in SECRET_FILES {
                migrate_secret_file_and_remove_legacy(
                    &legacy.join(file_name),
                    &self.data_dir.join(file_name),
                );
            }
            copy_dir_recursive_if_missing(&legacy.join("lx_sources"), &self.lx_sources_dir);
        }
    }
}

fn is_non_empty_data_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() == 0 {
        return false;
    }
    let Ok(content) = fs::read_to_string(path) else {
        return false;
    };
    let trimmed = content.trim();
    !trimmed.is_empty() && trimmed != "{}" && trimmed != "[]"
}

fn migrate_secret_file_and_remove_legacy(src: &Path, dst: &Path) {
    if !src.exists() {
        return;
    }
    let dst_valid = is_non_empty_data_file(dst);
    let src_valid = is_non_empty_data_file(src);
    if !dst_valid && src_valid {
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::copy(src, dst);
    }
    // Only delete legacy file once destination has valid content (or legacy itself is empty)
    if is_non_empty_data_file(dst) || !src_valid {
        let _ = fs::remove_file(src);
    }
}

fn copy_dir_recursive_if_missing(src_dir: &Path, dst_dir: &Path) {
    let Ok(entries) = fs::read_dir(src_dir) else {
        return;
    };
    let _ = fs::create_dir_all(dst_dir);
    for ent in entries.flatten() {
        let src_path = ent.path();
        let dst_path = dst_dir.join(ent.file_name());
        if let Ok(ft) = ent.file_type() {
            if ft.is_dir() {
                copy_dir_recursive_if_missing(&src_path, &dst_path);
            } else if ft.is_file() && !dst_path.exists() {
                let _ = fs::copy(&src_path, &dst_path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("melo-paths-test-{label}-{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn migrates_legacy_files_once_without_overwriting_existing_data() {
        let root = temp_dir("migrate");
        let legacy = root.join("MeloSidecar");
        let current = root.join("Melo");
        fs::create_dir_all(legacy.join("lx_sources")).unwrap();
        fs::create_dir_all(current.join("lx_sources")).unwrap();

        fs::write(legacy.join("netease_session.json"), r#"{"cookie":"old"}"#).unwrap();
        fs::write(legacy.join("cloud-servers.json"), r#"[{"id":"legacy"}]"#).unwrap();
        fs::write(current.join("cloud-servers.json"), r#"[{"id":"keep"}]"#).unwrap();
        fs::write(legacy.join("lx_sources").join("a.js"), "// a").unwrap();
        fs::write(legacy.join("lx_sources").join("b.js"), "// b-old").unwrap();
        fs::write(current.join("lx_sources").join("b.js"), "// b-new").unwrap();

        let paths = MeloPaths::from_root(current.clone());
        paths.init_and_migrate(&[legacy.clone()]);

        // Missing secret file migrated and legacy cleaned up
        assert_eq!(
            fs::read_to_string(current.join("netease_session.json")).unwrap(),
            r#"{"cookie":"old"}"#
        );
        assert!(!legacy.join("netease_session.json").exists());

        // Existing valid destination preserved, legacy cleaned up
        assert_eq!(
            fs::read_to_string(current.join("cloud-servers.json")).unwrap(),
            r#"[{"id":"keep"}]"#
        );
        assert!(!legacy.join("cloud-servers.json").exists());

        // Missing LX source copied, existing LX source preserved
        assert_eq!(
            fs::read_to_string(current.join("lx_sources").join("a.js")).unwrap(),
            "// a"
        );
        assert_eq!(
            fs::read_to_string(current.join("lx_sources").join("b.js")).unwrap(),
            "// b-new"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
