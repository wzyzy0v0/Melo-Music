use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

pub const ENVELOPE_MAGIC: &str = "aes-256-gcm-dpapi-v1";
const TAG_LEN: usize = 16;

#[allow(dead_code)]
pub fn parse_vault_key_hex(hex_key: &str) -> Option<[u8; 32]> {
    let trimmed = hex_key.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bytes = hex::decode(trimmed).ok()?;
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Some(key)
}

pub fn encrypt_json_payload_with_iv(
    value: &Value,
    key: &[u8; 32],
    iv: &[u8; 12],
) -> Result<String, String> {
    let cipher =
        Aes256Gcm::new_from_slice(key).map_err(|e| format!("初始化 AES-256-GCM 失败: {e}"))?;
    let plaintext = serde_json::to_vec(value).map_err(|e| format!("序列化凭证失败: {e}"))?;
    let nonce = Nonce::from_slice(iv);
    let mut combined = cipher
        .encrypt(nonce, plaintext.as_ref())
        .map_err(|e| format!("加密凭证失败: {e}"))?;

    if combined.len() < TAG_LEN {
        return Err("加密输出长度异常".to_string());
    }
    let tag_offset = combined.len() - TAG_LEN;
    let tag = combined.split_off(tag_offset);
    let data = combined;

    let envelope = json!({
        "__melo_enc": ENVELOPE_MAGIC,
        "iv": B64.encode(iv),
        "tag": B64.encode(tag),
        "data": B64.encode(data),
    });
    serde_json::to_string_pretty(&envelope).map_err(|e| format!("序列化信封失败: {e}"))
}

#[allow(dead_code)]
pub fn encrypt_json_payload(value: &Value, key: &[u8; 32]) -> Result<String, String> {
    let rnd = crate::dpapi::generate_32_random_bytes()?;
    let mut iv = [0u8; 12];
    iv.copy_from_slice(&rnd[..12]);
    encrypt_json_payload_with_iv(value, key, &iv)
}

/// Decrypt an `aes-256-gcm-dpapi-v1` envelope or pass through legacy plaintext JSON.
/// Returns `(value, was_plaintext)`.
#[allow(dead_code)]
pub fn decrypt_json_payload(
    raw_text: &str,
    key: Option<&[u8; 32]>,
) -> Result<(Value, bool), String> {
    let parsed: Value = serde_json::from_str(raw_text).map_err(|e| format!("JSON 解析失败: {e}"))?;
    let is_envelope = parsed
        .as_object()
        .and_then(|o| o.get("__melo_enc"))
        .and_then(|v| v.as_str())
        == Some(ENVELOPE_MAGIC);

    if !is_envelope {
        return Ok((parsed, true));
    }

    let key = key.ok_or_else(|| "缺少保险库密钥，无法解密凭证文件".to_string())?;
    let iv_b64 = parsed.get("iv").and_then(|v| v.as_str()).unwrap_or("");
    let tag_b64 = parsed.get("tag").and_then(|v| v.as_str()).unwrap_or("");
    let data_b64 = parsed.get("data").and_then(|v| v.as_str()).unwrap_or("");

    let iv = B64.decode(iv_b64.trim()).map_err(|e| format!("iv 解码失败: {e}"))?;
    let tag = B64.decode(tag_b64.trim()).map_err(|e| format!("tag 解码失败: {e}"))?;
    let mut data = B64
        .decode(data_b64.trim())
        .map_err(|e| format!("data 解码失败: {e}"))?;

    if iv.len() != 12 || tag.len() != TAG_LEN {
        return Err("凭证信封 iv/tag 长度异常".to_string());
    }

    data.extend_from_slice(&tag);
    let cipher =
        Aes256Gcm::new_from_slice(key).map_err(|e| format!("初始化 AES-256-GCM 失败: {e}"))?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&iv), data.as_ref())
        .map_err(|_| "凭证解密或认证标签校验失败".to_string())?;
    let value: Value =
        serde_json::from_slice(&plaintext).map_err(|e| format!("解密后 JSON 解析失败: {e}"))?;
    Ok((value, false))
}

/// Write credentials atomically with fsync. Refuses to write without a vault key.
#[allow(dead_code)]
pub fn write_secret_json(
    file_path: &Path,
    value: &Value,
    key: Option<&[u8; 32]>,
) -> Result<(), String> {
    let key = key.ok_or_else(|| "Vault key unavailable: refusing to store credentials in plaintext".to_string())?;
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建凭证目录失败: {e}"))?;
    }
    let payload = encrypt_json_payload(value, key)?;
    let tmp_path = file_path.with_extension("json.tmp");
    let mut f = File::create(&tmp_path).map_err(|e| format!("创建临时凭证文件失败: {e}"))?;
    f.write_all(payload.as_bytes())
        .map_err(|e| format!("写入临时凭证文件失败: {e}"))?;
    f.sync_all().map_err(|e| format!("刷盘凭证文件失败: {e}"))?;
    drop(f);
    fs::rename(&tmp_path, file_path).map_err(|e| format!("提交凭证文件失败: {e}"))?;
    Ok(())
}

/// Read credentials from disk:
/// - If encrypted and decryption fails, preserves the file untouched and returns `fallback`.
/// - If legacy plaintext is found while a vault key is active, upgrades it to encrypted envelope in place.
#[allow(dead_code)]
pub fn read_secret_json(file_path: &Path, key: Option<&[u8; 32]>, fallback: Value) -> Value {
    let Ok(raw) = fs::read_to_string(file_path) else {
        return fallback;
    };
    if raw.trim().is_empty() {
        return fallback;
    }
    match decrypt_json_payload(&raw, key) {
        Ok((value, was_plaintext)) => {
            if was_plaintext && key.is_some() {
                let _ = write_secret_json(file_path, &value, key);
            }
            value
        }
        Err(_) => fallback,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_with_fixed_vector_compatible_with_node_envelope() {
        // Real fixed vector generated by Node crypto.createCipheriv('aes-256-gcm', key, iv)
        // for JSON `{"cookie":"MUSIC_U=melo_vec_20"}`
        let key = parse_vault_key_hex(
            "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
        )
        .unwrap();
        let iv = [0x10u8, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b];
        let payload = json!({ "cookie": "MUSIC_U=melo_vec_20" });

        // Decrypt real Node-produced envelope
        let node_envelope = r#"{"__melo_enc":"aes-256-gcm-dpapi-v1","iv":"EBESExQVFhcYGRob","tag":"jalHQOKZ6qJbl5/eFkWjcg==","data":"Btz7eSaiU9boTypQWiogEIgFc2N+rjjukZyBOGxkdqY="}"#;
        let (from_node, was_plain_node) = decrypt_json_payload(node_envelope, Some(&key)).unwrap();
        assert!(!was_plain_node);
        assert_eq!(from_node, payload);

        // Encrypt in Rust and verify exact iv/data/tag match with Node
        let encrypted = encrypt_json_payload_with_iv(&payload, &key, &iv).unwrap();
        assert!(!encrypted.contains("melo_vec_20"));
        let env_val: Value = serde_json::from_str(&encrypted).unwrap();
        assert_eq!(env_val["__melo_enc"], ENVELOPE_MAGIC);
        assert_eq!(env_val["iv"], "EBESExQVFhcYGRob");
        assert_eq!(env_val["tag"], "jalHQOKZ6qJbl5/eFkWjcg==");
        assert_eq!(env_val["data"], "Btz7eSaiU9boTypQWiogEIgFc2N+rjjukZyBOGxkdqY=");

        // Wrong key must fail decryption
        let wrong_key = [0xffu8; 32];
        assert!(decrypt_json_payload(&encrypted, Some(&wrong_key)).is_err());
    }

    #[test]
    fn refuses_write_without_key_preserves_ciphertext_and_upgrades_plaintext() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("melo-vault-test-{nanos}.json"));
        let key = [0x42u8; 32];
        let wrong_key = [0x43u8; 32];

        // Refuses writing plaintext without key
        assert!(write_secret_json(&path, &json!({ "a": 1 }), None).is_err());
        assert!(!path.exists());

        // Upgrades legacy plaintext on read when key is present
        fs::write(&path, r#"{"cookie":"LEGACY=1"}"#).unwrap();
        let loaded = read_secret_json(&path, Some(&key), json!({}));
        assert_eq!(loaded["cookie"], "LEGACY=1");
        let after_disk = fs::read_to_string(&path).unwrap();
        assert!(after_disk.contains(ENVELOPE_MAGIC));
        assert!(!after_disk.contains("LEGACY=1"));

        // Wrong key preserves ciphertext on disk
        let fallback = read_secret_json(&path, Some(&wrong_key), json!({ "fallback": true }));
        assert_eq!(fallback["fallback"], true);
        assert_eq!(fs::read_to_string(&path).unwrap(), after_disk);

        // Missing key refuses to overwrite ciphertext
        assert!(write_secret_json(&path, &json!({ "overwrite": true }), None).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), after_disk);

        let _ = fs::remove_file(&path);
    }
}
