use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;

fn melo_data_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    base.join("Melo")
}

fn melo_vault_key_path() -> PathBuf {
    melo_data_dir().join("vault.key.dpapi")
}

fn terms_state_path() -> PathBuf {
    melo_data_dir().join("terms_accepted.json")
}

/// Immediately persist accepted terms version to disk with fsync so hard-kills never lose it.
pub fn save_terms_accepted_version(version: &str) -> Result<(), String> {
    let dir = melo_data_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = terms_state_path();
    let tmp = path.with_extension("json.tmp");
    let payload = serde_json::json!({
        "version": version,
        "acceptedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    });
    let mut f = File::create(&tmp).map_err(|e| e.to_string())?;
    f.write_all(payload.to_string().as_bytes())
        .map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    drop(f);
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_terms_accepted_version() -> Option<String> {
    let raw = fs::read_to_string(terms_state_path()).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    val.get("version")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

#[cfg(target_os = "windows")]
fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptProtectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|e| format!("CryptProtectData failed: {}", e))?;

        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let result = slice.to_vec();
        let _ = LocalFree(HLOCAL(output.pbData as *mut std::ffi::c_void));
        Ok(result)
    }
}

#[cfg(target_os = "windows")]
fn dpapi_unprotect(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|e| format!("CryptUnprotectData failed: {}", e))?;

        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let result = slice.to_vec();
        let _ = LocalFree(HLOCAL(output.pbData as *mut std::ffi::c_void));
        Ok(result)
    }
}

#[cfg(target_os = "windows")]
pub fn generate_32_random_bytes() -> Result<[u8; 32], String> {
    use windows::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    let mut buf = [0u8; 32];
    let status = unsafe { BCryptGenRandom(None, &mut buf, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    if status.is_err() {
        return Err(format!("系统加密随机数生成失败: {:?}", status));
    }
    Ok(buf)
}

#[cfg(not(target_os = "windows"))]
pub fn generate_32_random_bytes() -> Result<[u8; 32], String> {
    Err("当前系统不支持 Windows BCryptGenRandom".to_string())
}

/// Load or create a 32-byte vault key protected by Windows DPAPI (CurrentUser scope).
/// NEVER silently overwrites an existing unreadable/corrupt vault key: backs it up and returns Err.
#[cfg(target_os = "windows")]
pub fn load_or_create_vault_key() -> Result<String, String> {
    let key_path = melo_vault_key_path();
    if let Some(parent) = key_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建数据目录: {}", e))?;
    }

    if key_path.exists() {
        let encrypted = fs::read(&key_path)
            .map_err(|e| format!("读取凭证保险库密钥失败（已中止以防覆盖旧凭据）: {}", e))?;
        if encrypted.is_empty() {
            return Err("凭证保险库密钥文件为空，已阻止生成新钥匙以防覆盖现有登录态".to_string());
        }
        match dpapi_unprotect(&encrypted) {
            Ok(plain) if plain.len() == 32 => return Ok(hex::encode(plain)),
            Ok(plain) => {
                let bak = key_path.with_extension("dpapi.corrupt.bak");
                let _ = fs::copy(&key_path, &bak);
                return Err(format!(
                    "凭证保险库密钥长度异常 ({} bytes)，已备份至 {:?} 且未覆盖",
                    plain.len(),
                    bak
                ));
            }
            Err(err) => {
                let bak = key_path.with_extension("dpapi.corrupt.bak");
                let _ = fs::copy(&key_path, &bak);
                return Err(format!(
                    "无法解密现有凭证保险库密钥（可能更换了 Windows 账户或文件损坏）：{}。原密钥已保留并备份，绝不自动覆盖。",
                    err
                ));
            }
        }
    }

    let raw_key = generate_32_random_bytes()?;
    let protected = dpapi_protect(&raw_key)?;
    let tmp_path = key_path.with_extension("dpapi.tmp");
    let mut f = File::create(&tmp_path).map_err(|e| format!("写入保险库密钥失败: {}", e))?;
    f.write_all(&protected)
        .map_err(|e| format!("写入保险库密钥失败: {}", e))?;
    f.sync_all()
        .map_err(|e| format!("刷盘保险库密钥失败: {}", e))?;
    drop(f);
    fs::rename(&tmp_path, &key_path).map_err(|e| format!("提交保险库密钥失败: {}", e))?;
    Ok(hex::encode(raw_key))
}

#[cfg(not(target_os = "windows"))]
pub fn load_or_create_vault_key() -> Result<String, String> {
    Err("DPAPI 保险库仅支持 Windows".to_string())
}
