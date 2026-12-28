use aes::Aes128;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyInit, KeyIvInit};
use flate2::read::GzDecoder;
use md5::{Digest, Md5};
use rsa::pkcs8::DecodePublicKey;
use rsa::traits::PublicKeyParts;
use rsa::{BigUint, RsaPublicKey};
use serde_json::Value;
use std::io::Read;

const IV: &[u8; 16] = b"0102030405060708";
const PRESET_KEY: &[u8; 16] = b"0CoJUm6Qyw8W8jud";
const EAPI_KEY: &[u8; 16] = b"e82ckenh8dichen8";
const BASE62: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const RSA_PUBLIC_KEY_PEM: &str = "-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ3
7BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvakl
V8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44o
ncaTWz7OBGLbCiK45wIDAQAB
-----END PUBLIC KEY-----";

fn aes_128_cbc_encrypt_b64(plaintext: &[u8], key: &[u8], iv: &[u8]) -> Result<String, String> {
    let cipher = cbc::Encryptor::<Aes128>::new_from_slices(key, iv)
        .map_err(|e| format!("WEAPI AES-CBC init error: {e}"))?;
    let ct = cipher.encrypt_padded_vec_mut::<Pkcs7>(plaintext);
    Ok(B64.encode(ct))
}

fn aes_128_ecb_encrypt_hex_upper(plaintext: &[u8], key: &[u8]) -> Result<String, String> {
    let cipher = ecb::Encryptor::<Aes128>::new_from_slice(key)
        .map_err(|e| format!("EAPI AES-ECB init error: {e}"))?;
    let ct = cipher.encrypt_padded_vec_mut::<Pkcs7>(plaintext);
    Ok(hex::encode_upper(ct))
}

fn aes_128_ecb_decrypt(ciphertext: &[u8], key: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = ecb::Decryptor::<Aes128>::new_from_slice(key)
        .map_err(|e| format!("EAPI AES-ECB decrypt init error: {e}"))?;
    cipher
        .decrypt_padded_vec_mut::<Pkcs7>(ciphertext)
        .map_err(|e| format!("EAPI AES-ECB decrypt error: {e}"))
}

fn rsa_encrypt_no_padding_hex(reversed_key: &[u8]) -> Result<String, String> {
    let pub_key = RsaPublicKey::from_public_key_pem(RSA_PUBLIC_KEY_PEM)
        .map_err(|e| format!("RSA public key parse error: {e}"))?;
    let k = pub_key.size();
    if reversed_key.len() > k {
        return Err("RSA input exceeds modulus size".to_string());
    }
    // Match node-forge publicKey.encrypt(str, 'NONE') -> BigUint left-padded to modulus size
    let mut padded = vec![0u8; k];
    padded[k - reversed_key.len()..].copy_from_slice(reversed_key);
    let m = BigUint::from_bytes_be(&padded);
    let c = m.modpow(pub_key.e(), pub_key.n());
    let mut out = c.to_bytes_be();
    if out.len() < k {
        let mut full = vec![0u8; k - out.len()];
        full.extend_from_slice(&out);
        out = full;
    }
    Ok(hex::encode(out))
}

pub fn generate_weapi_secret_key() -> Result<String, String> {
    let rnd = crate::dpapi::generate_32_random_bytes()?;
    let s: String = rnd[..16]
        .iter()
        .map(|b| BASE62[(*b as usize) % BASE62.len()] as char)
        .collect();
    Ok(s)
}

pub fn weapi_encrypt_str_with_key(text: &str, secret_key_16: &str) -> Result<(String, String), String> {
    let sk_bytes = secret_key_16.as_bytes();
    if sk_bytes.len() != 16 {
        return Err("WEAPI secret key must be 16 bytes".to_string());
    }
    let first = aes_128_cbc_encrypt_b64(text.as_bytes(), PRESET_KEY, IV)?;
    let params = aes_128_cbc_encrypt_b64(first.as_bytes(), sk_bytes, IV)?;
    let reversed: Vec<u8> = sk_bytes.iter().copied().rev().collect();
    let enc_sec_key = rsa_encrypt_no_padding_hex(&reversed)?;
    Ok((params, enc_sec_key))
}

pub fn weapi_encrypt(payload: &Value) -> Result<(String, String), String> {
    let text = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let sk = generate_weapi_secret_key()?;
    weapi_encrypt_str_with_key(&text, &sk)
}

pub fn eapi_encrypt_str(url: &str, text: &str) -> Result<String, String> {
    let message = format!("nobody{url}use{text}md5forencrypt");
    let mut hasher = Md5::new();
    hasher.update(message.as_bytes());
    let digest = hex::encode(hasher.finalize());
    let data = format!("{url}-36cd479b6b5-{text}-36cd479b6b5-{digest}");
    aes_128_ecb_encrypt_hex_upper(data.as_bytes(), EAPI_KEY)
}

pub fn eapi_encrypt(url: &str, payload: &Value) -> Result<String, String> {
    let text = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    eapi_encrypt_str(url, &text)
}

pub fn eapi_decrypt_response(bytes: &[u8]) -> Result<Value, String> {
    // Some endpoints reply with plaintext JSON even when e_r=false
    if let Ok(v) = serde_json::from_slice::<Value>(bytes) {
        return Ok(v);
    }
    let plain = aes_128_ecb_decrypt(bytes, EAPI_KEY)?;
    let decoded = if plain.len() >= 2 && plain[0] == 0x1f && plain[1] == 0x8b {
        let mut gz = GzDecoder::new(&plain[..]);
        let mut out = Vec::new();
        gz.read_to_end(&mut out)
            .map_err(|e| format!("EAPI gzip decode error: {e}"))?;
        out
    } else {
        plain
    };
    serde_json::from_slice::<Value>(&decoded).map_err(|e| format!("EAPI JSON parse error: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn weapi_matches_official_node_crypto_fixed_vector_byte_for_byte() {
        let (params, enc_sec_key) = weapi_encrypt_str_with_key(
            r#"{"id":186016,"csrf_token":""}"#,
            "abcdefghijklmnop",
        )
        .unwrap();
        assert_eq!(
            params,
            "rrbv+wwusKqlOmXTn5BAQvm+4UTLrYEXtxXzAP8sCSkiJxwt7rL8onkrsoDm0jjs"
        );
        assert_eq!(
            enc_sec_key,
            "d15a1683c992095d0c234c19966605c5c5964911268bbeda8cb8d08d834913e59d53b32358903a121b5fca784c1f5ae44951fd02524df58ecc98e52cc7cf8689b42c2e93ddf05b0592512d87f5960467e2f086c018849d76014d323500e30f13ef4cafbb0cf5a66731a3f1776c75ca35d0062dac70a3e33245afabcf47938487"
        );
    }

    #[test]
    fn eapi_matches_official_node_crypto_fixed_vector_byte_for_byte() {
        let params = eapi_encrypt_str(
            "/api/song/enhance/player/url/v1",
            r#"{"ids":"[186016]","level":"standard","encodeType":"flac"}"#,
        )
        .unwrap();
        assert_eq!(
            params,
            "FA90B329E9614F79E79598F37DC2EDB487F00D1BC4C9B24CD57E6C318B9073569338432CD7D98D1A3626E997A2C531218543BC970F66310273D4660DAF94B671B83D00D24CECA2C01F229A64E4D80CBB43B3579770BB9A18CB701D3B0BC6D06534152C48015A10B37D65EAF37AA55CDBD9FFA6BE877AC94B07FDF5D430EEB2C7F6FA7144D219D98CDD7BF3C1501441485741111DA6CE2BB16595CA817CA7805F"
        );
    }

    #[test]
    fn eapi_decrypts_plaintext_json_and_encrypted_payload() {
        let obj = json!({ "code": 200, "msg": "ok" });
        let raw = serde_json::to_vec(&obj).unwrap();
        assert_eq!(eapi_decrypt_response(&raw).unwrap(), obj);

        let ct_hex = aes_128_ecb_encrypt_hex_upper(&raw, EAPI_KEY).unwrap();
        let ct = hex::decode(ct_hex).unwrap();
        assert_eq!(eapi_decrypt_response(&ct).unwrap(), obj);
    }
}
