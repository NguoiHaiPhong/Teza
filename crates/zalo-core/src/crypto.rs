//! Cryptographic primitives compatible with Zalo Web/PC protocol contracts.

use aes::{Aes128, Aes256};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use md5::{Digest, Md5};

/// Zalo `params` AES-CBC contract uses a fixed 16-byte zero IV.
const ZERO_IV: [u8; 16] = [0u8; 16];

/// Encode UTF-8 text with AES-128/256-CBC (zero IV, PKCS#7) and return Base64.
pub fn encode_aes(key: &[u8], text: &str) -> anyhow::Result<String> {
    let mut buf = vec![0u8; text.len() + 16];
    buf[..text.len()].copy_from_slice(text.as_bytes());
    let ct = match key.len() {
        16 => {
            let enc = cbc::Encryptor::<Aes128>::new_from_slices(key, &ZERO_IV)?;
            enc.encrypt_padded_mut::<Pkcs7>(&mut buf, text.len())
                .map_err(|_| anyhow::anyhow!("AES-128 padding failed"))?
        }
        32 => {
            let enc = cbc::Encryptor::<Aes256>::new_from_slices(key, &ZERO_IV)?;
            enc.encrypt_padded_mut::<Pkcs7>(&mut buf, text.len())
                .map_err(|_| anyhow::anyhow!("AES-256 padding failed"))?
        }
        len => anyhow::bail!("Invalid AES key length: {len} (expected 16 or 32)"),
    };
    Ok(B64.encode(ct))
}

fn percent_decode_base64_str(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Normalize a possibly percent-encoded or whitespace-padded Base64 AES payload
/// (matching Zalo PC 26.11.12 `decodeAES` which runs `decodeURIComponent(e)` before Base64 parse).
pub fn decode_aes_base64_bytes(b64: &str) -> anyhow::Result<Vec<u8>> {
    let trimmed = b64.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Empty AES Base64 payload");
    }
    let decoded_pct = if trimmed.contains('%') {
        std::borrow::Cow::Owned(percent_decode_base64_str(trimmed))
    } else {
        std::borrow::Cow::Borrowed(trimmed)
    };
    let clean: std::borrow::Cow<'_, str> = if decoded_pct.bytes().any(|b| b.is_ascii_whitespace()) {
        std::borrow::Cow::Owned(
            decoded_pct
                .chars()
                .filter(|c| !c.is_ascii_whitespace())
                .collect(),
        )
    } else {
        decoded_pct
    };
    if let Ok(raw) = B64.decode(clean.as_ref()) {
        return Ok(raw);
    }
    // Fallback for URL-safe Base64 (`-`/`_`) or missing `=` padding.
    let mut normalized = clean.replace('-', "+").replace('_', "/");
    let rem = normalized.len() % 4;
    if rem != 0 {
        normalized.extend(std::iter::repeat_n('=', 4 - rem));
    }
    Ok(B64.decode(&normalized)?)
}

/// Decode Base64 AES-128/256-CBC (zero IV, PKCS#7) ciphertext into UTF-8.
pub fn decode_aes(key: &[u8], b64: &str) -> anyhow::Result<String> {
    let mut buf = decode_aes_base64_bytes(b64)?;
    let pt = match key.len() {
        16 => {
            let dec = cbc::Decryptor::<Aes128>::new_from_slices(key, &ZERO_IV)?;
            dec.decrypt_padded_mut::<Pkcs7>(&mut buf)
                .map_err(|_| anyhow::anyhow!("AES-128 unpad failed"))?
        }
        32 => {
            let dec = cbc::Decryptor::<Aes256>::new_from_slices(key, &ZERO_IV)?;
            dec.decrypt_padded_mut::<Pkcs7>(&mut buf)
                .map_err(|_| anyhow::anyhow!("AES-256 unpad failed"))?
        }
        len => anyhow::bail!("Invalid AES key length: {len} (expected 16 or 32)"),
    };
    Ok(String::from_utf8(pt.to_vec())?)
}

/// Parse `zpw_enk` as raw 16/32 ASCII bytes or Base64-encoded 16/32-byte key.
pub fn parse_secret_key(zpw_enk: &str) -> Vec<u8> {
    let trimmed = zpw_enk.trim();
    if trimmed.len() == 16 || trimmed.len() == 32 {
        return trimmed.as_bytes().to_vec();
    }
    if let Ok(raw) = B64.decode(trimmed) {
        if raw.len() == 16 || raw.len() == 32 {
            return raw;
        }
    }
    trimmed.as_bytes().to_vec()
}

/// Compute lowercase MD5 hex digest (used strictly for protocol `signkey` compatibility).
pub fn md5_hex(s: &str) -> String {
    let mut h = Md5::new();
    h.update(s.as_bytes());
    let out = h.finalize();
    out.iter().fold(String::with_capacity(32), |mut acc, b| {
        use std::fmt::Write;
        let _ = write!(acc, "{b:02x}");
        acc
    })
}

/// `getSignKey(tag, params)` = `md5("zsecure" + tag + sorted_values_concat)`.
pub fn sign_key(tag: &str, params: &serde_json::Map<String, serde_json::Value>) -> String {
    let mut keys: Vec<&String> = params.keys().collect();
    keys.sort();
    let mut s = String::from("zsecure");
    s.push_str(tag);
    for k in keys {
        match &params[k] {
            serde_json::Value::String(v) => s.push_str(v),
            v => s.push_str(&v.to_string()),
        }
    }
    md5_hex(&s)
}

/// Constant-time equality check for secret tokens and MACs.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_roundtrip_32_byte_key() {
        let key = b"0123456789abcdef0123456789abcdef";
        let ct = encode_aes(key, r#"{"hello":"litechat"}"#).unwrap();
        assert_eq!(decode_aes(key, &ct).unwrap(), r#"{"hello":"litechat"}"#);
    }

    #[test]
    fn aes_decode_handles_percent_encoded_and_whitespace_base64() {
        let key = b"0123456789abcdef0123456789abcdef";
        let payload = r#"{"error_code":0,"data":{"msgs":[{"msgId":"9001","content":"Xin chào!"}]}}"#;
        let ct = encode_aes(key, payload).unwrap();
        let pct_encoded = ct
            .replace('+', "%2B")
            .replace('/', "%2F")
            .replace('=', "%3D");
        assert_eq!(decode_aes(key, &pct_encoded).unwrap(), payload);

        let wrapped = format!("  {}\r\n{}  ", &pct_encoded[..12], &pct_encoded[12..]);
        assert_eq!(decode_aes(key, &wrapped).unwrap(), payload);
    }

    #[test]
    fn signkey_sorts_keys() {
        let mut m = serde_json::Map::new();
        m.insert("b".into(), serde_json::json!("2"));
        m.insert("a".into(), serde_json::json!("1"));
        assert_eq!(sign_key("10053", &m), md5_hex("zsecure1005312"));
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"secret123", b"secret123"));
        assert!(!constant_time_eq(b"secret123", b"secret124"));
        assert!(!constant_time_eq(b"short", b"longer"));
    }
}
