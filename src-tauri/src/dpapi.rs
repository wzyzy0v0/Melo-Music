use std::fs;
use std::path::PathBuf;

fn melo_vault_key_path() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    base.join("Melo").join("vault.key.dpapi")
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
fn generate_32_random_bytes() -> [u8; 32] {
    use windows::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    let mut buf = [0u8; 32];
    let _ = unsafe { BCryptGenRandom(None, &mut buf, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    buf
}

/// Load or create a 32-byte vault key protected by Windows DPAPI (CurrentUser scope).
/// Returns hex-encoded 32-byte key kept only in memory and passed to the sidecar via env.
#[cfg(target_os = "windows")]
pub fn load_or_create_vault_key() -> Option<String> {
    let key_path = melo_vault_key_path();
    if let Some(parent) = key_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    if let Ok(encrypted) = fs::read(&key_path) {
        if !encrypted.is_empty() {
            if let Ok(plain) = dpapi_unprotect(&encrypted) {
                if plain.len() == 32 {
                    return Some(hex::encode(plain));
                }
            }
        }
    }

    let raw_key = generate_32_random_bytes();
    if let Ok(protected) = dpapi_protect(&raw_key) {
        let tmp_path = key_path.with_extension("dpapi.tmp");
        if fs::write(&tmp_path, &protected).is_ok() {
            let _ = fs::rename(&tmp_path, &key_path);
            return Some(hex::encode(raw_key));
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
pub fn load_or_create_vault_key() -> Option<String> {
    None
}
