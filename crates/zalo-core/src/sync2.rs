//! Pure-Rust implementation of Zalo PC `26.11.12` Phone-to-PC Message Sync V2 (`transfer_sync2`).
//!
//! Covers:
//! - Curve25519 (RFC 7748 X25519) + Signal XEd25519 verification + X3DH + `ChaCha20Rng` +
//!   HKDF-SHA256 + ChaCha20-Poly1305 decryption (`zprotoSync2` wire format, zero proprietary binaries).
//! - Length-prefixed binary batch framing (`[u32_le len][frame]...`) + bounded Zstandard (`ruzstd`)
//!   decompression.
//! - Protobuf (`proto3`) decoding for `proto.Sync2.Conversation` and `proto.Sync2.Message`.
//! - Global NoiseID ↔ PC UserID / GroupID conversion helpers (`/api/gid/encrypt`, `/api/gid/decrypt`,
//!   and group `globalId` map from `getlg/v4` + `getmg-v2`).
//! - WebSocket `cmd 590/591/592` outgoing frame builders.

use anyhow::{anyhow, bail, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, CHACHA20_POLY1305};
use ring::digest::{digest, SHA256};
use ring::hkdf::{KeyType, Salt, HKDF_SHA256};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::time::Duration;

use crate::chat::parser::{clean_group_id, normalize_ts_ms};
use crate::chat::{MessageDto, MessageMention, QuoteRef, ThreadKind};
use crate::session::{
    is_session_expired_code, normalize_allowed_media_url, Session, SessionError,
};
use crate::socket::{
    encode_frame, CMD_SYNC2_ACK_DELETE, CMD_SYNC2_REQUEST, CMD_SYNC2_WAKE_UP,
};

fn ensure_not_expired(resp: &Value) -> Result<()> {
    if let Some(code) = resp.get("error_code").and_then(Value::as_i64) {
        if is_session_expired_code(code) {
            return Err(SessionError::Expired { code }.into());
        }
    }
    Ok(())
}

fn is_expired_err(err: &anyhow::Error) -> bool {
    matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Expired { .. })
    )
}

/// Maximum encrypted batch download size (64 MiB).
pub const MAX_SYNC2_BATCH_DOWNLOAD_BYTES: usize = 64 * 1024 * 1024;
/// Maximum single decrypted/decompressed frame payload (64 MiB).
pub const MAX_SYNC2_FRAME_DECOMPRESSED_BYTES: usize = 64 * 1024 * 1024;
/// Default batch size requested per Sync V2 session (matches Zalo PC `26.11.12`).
pub const DEFAULT_SYNC2_BATCH_SIZE: u32 = 2000;

/// Sync V2 `batchType` values from `transfer_sync2/upload_batch`.
pub const SYNC2_BATCH_TYPE_MESSAGE: i64 = 1;
pub const SYNC2_BATCH_TYPE_METADATA_EMBEDDED: i64 = 2;

/// Sync V2 `reason` values for WS `cmd: 591` (`ackDeleteSyncSession`).
pub const SYNC2_REASON_USER_CANCEL: i64 = 0;
pub const SYNC2_REASON_SYNC_SUCCESS: i64 = 1;
pub const SYNC2_REASON_ERROR: i64 = 2;
pub const SYNC2_REASON_OUTDATED: i64 = 3;

/// Sync V2 `status` values from `transfer_sync2/transfer_status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sync2MobileStatus {
    Active = 1,
    Idle = 2,
    WaitingConfirm = 3,
    Confirmed = 4,
    BypassConfirmed = 5,
    UserReject = 6,
    UserCancel = 7,
    MasterDeviceBusy = 8,
    MasterDeviceLowStorage = 9,
    MasterDeviceLogout = 10,
}

impl Sync2MobileStatus {
    pub fn from_i64(v: i64) -> Option<Self> {
        match v {
            1 => Some(Self::Active),
            2 => Some(Self::Idle),
            3 => Some(Self::WaitingConfirm),
            4 => Some(Self::Confirmed),
            5 => Some(Self::BypassConfirmed),
            6 => Some(Self::UserReject),
            7 => Some(Self::UserCancel),
            8 => Some(Self::MasterDeviceBusy),
            9 => Some(Self::MasterDeviceLowStorage),
            10 => Some(Self::MasterDeviceLogout),
            _ => None,
        }
    }
}

// ============================================================================
// Pure-Rust GF(2^255 - 19) for RFC 7748 X25519 & Signal XEd25519 Verification
// ============================================================================

type Gf = [i64; 16];

const GF0: Gf = [0; 16];
const GF1: Gf = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const GF_121665: Gf = [0xdb41, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

fn gf_unpack(s: &[u8; 32]) -> Gf {
    let mut o = [0i64; 16];
    for i in 0..16 {
        o[i] = (s[2 * i] as i64) + ((s[2 * i + 1] as i64) << 8);
    }
    o[15] &= 0x7fff;
    o
}

fn gf_car(o: &mut Gf) {
    for i in 0..16 {
        o[i] += 1 << 16;
        let c = o[i] >> 16;
        o[(i + 1) * usize::from(i < 15)] += c - 1 + 37 * (c - 1) * i64::from(i == 15);
        o[i] -= c << 16;
    }
}

fn gf_sel(p: &mut Gf, q: &mut Gf, b: i64) {
    let c = !(b - 1);
    for i in 0..16 {
        let t = c & (p[i] ^ q[i]);
        p[i] ^= t;
        q[i] ^= t;
    }
}

fn gf_pack(n: &Gf) -> [u8; 32] {
    let mut t = *n;
    gf_car(&mut t);
    gf_car(&mut t);
    gf_car(&mut t);
    let mut m = [0i64; 16];
    for _ in 0..2 {
        m[0] = t[0] - 0xffed;
        for i in 1..15 {
            m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
            m[i - 1] &= 0xffff;
        }
        m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
        let b = (m[15] >> 16) & 1;
        m[14] &= 0xffff;
        gf_sel(&mut t, &mut m, 1 - b);
    }
    let mut out = [0u8; 32];
    for i in 0..16 {
        out[2 * i] = (t[i] & 0xff) as u8;
        out[2 * i + 1] = ((t[i] >> 8) & 0xff) as u8;
    }
    out
}

fn gf_add(a: &Gf, b: &Gf) -> Gf {
    let mut o = [0i64; 16];
    for i in 0..16 {
        o[i] = a[i] + b[i];
    }
    o
}

fn gf_sub(a: &Gf, b: &Gf) -> Gf {
    let mut o = [0i64; 16];
    for i in 0..16 {
        o[i] = a[i] - b[i];
    }
    o
}

fn gf_mul(a: &Gf, b: &Gf) -> Gf {
    let mut t = [0i64; 31];
    for i in 0..16 {
        for j in 0..16 {
            t[i + j] += a[i] * b[j];
        }
    }
    for i in 0..15 {
        t[i] += 38 * t[i + 16];
    }
    let mut o = [0i64; 16];
    o.copy_from_slice(&t[..16]);
    gf_car(&mut o);
    gf_car(&mut o);
    o
}

fn gf_sq(a: &Gf) -> Gf {
    gf_mul(a, a)
}

fn gf_inv(i: &Gf) -> Gf {
    let mut c = *i;
    for a in (0..=253).rev() {
        c = gf_sq(&c);
        if a != 2 && a != 4 {
            c = gf_mul(&c, i);
        }
    }
    c
}

fn ladder_step(a: &mut Gf, c: &mut Gf, b: &mut Gf, d: &mut Gf, f: &Gf, x: &Gf) {
    let e = gf_add(a, c);
    *a = gf_sub(a, c);
    *b = gf_sq(a);
    let diff = gf_sub(d, f);
    *a = gf_mul(&diff, &GF_121665);
    *a = gf_add(a, d);
    *c = gf_mul(&diff, a);
    *a = gf_mul(d, f);
    let b_cur = *b;
    *d = gf_mul(&b_cur, x);
    *b = gf_sq(&e);
}

/// RFC 7748 constant-time X25519 scalar multiplication.
pub fn x25519(scalar: &[u8; 32], point: &[u8; 32]) -> [u8; 32] {
    let mut z = *scalar;
    z[0] &= 248;
    z[31] = (z[31] & 127) | 64;
    let x = gf_unpack(point);
    let mut a = GF1;
    let mut b = x;
    let mut c = GF0;
    let mut d = GF1;
    for i in (0..=254).rev() {
        let r = ((z[i >> 3] >> (i & 7)) & 1) as i64;
        gf_sel(&mut a, &mut b, r);
        gf_sel(&mut c, &mut d, r);
        let e = gf_add(&a, &c);
        a = gf_sub(&a, &c);
        c = gf_add(&b, &d);
        b = gf_sub(&b, &d);
        d = gf_sq(&e);
        let f = gf_sq(&a);
        a = gf_mul(&c, &a);
        c = gf_mul(&b, &e);
        ladder_step(&mut a, &mut c, &mut b, &mut d, &f, &x);
        gf_sel(&mut a, &mut b, r);
        gf_sel(&mut c, &mut d, r);
    }
    let inv_c = gf_inv(&c);
    let res = gf_mul(&a, &inv_c);
    gf_pack(&res)
}

/// Derive 33-byte Signal-prefixed (`0x05`) Curve25519 public key from a 32-byte private key.
pub fn x25519_public_from_private(priv_key: &[u8; 32]) -> [u8; 33] {
    let mut base = [0u8; 32];
    base[0] = 9;
    let raw = x25519(priv_key, &base);
    let mut out = [0u8; 33];
    out[0] = 0x05;
    out[1..].copy_from_slice(&raw);
    out
}

/// Verify a 64-byte Signal XEd25519 signature against a 33-byte (`0x05`-prefixed) Curve25519 public key.
pub fn xed25519_verify(mont_pub33: &[u8], msg: &[u8], sig64: &[u8]) -> Result<()> {
    if mont_pub33.len() != 33 || mont_pub33[0] != 0x05 {
        bail!("Sync2: khóa công khai Curve25519 không hợp lệ");
    }
    if sig64.len() != 64 {
        bail!("Sync2: chữ ký XEd25519 không đúng độ dài");
    }
    let mut raw_u = [0u8; 32];
    raw_u.copy_from_slice(&mont_pub33[1..33]);
    let u = gf_unpack(&raw_u);
    let u_minus_1 = gf_sub(&u, &GF1);
    let u_plus_1 = gf_add(&u, &GF1);
    let inv = gf_inv(&u_plus_1);
    let y = gf_mul(&u_minus_1, &inv);
    let mut ed_pub = gf_pack(&y);

    let mut sig = [0u8; 64];
    sig.copy_from_slice(sig64);
    let sign_bit = sig[63] & 0x80;
    sig[63] &= 0x7f;
    ed_pub[31] = (ed_pub[31] & 0x7f) | sign_bit;

    UnparsedPublicKey::new(&ED25519, &ed_pub)
        .verify(msg, &sig)
        .map_err(|_| anyhow!("Sync2: xác thực chữ ký XEd25519 thất bại"))
}

// ============================================================================
// Sync2 KeyPair, Session & Pure-Rust Decryptors
// ============================================================================

/// Ephemeral Curve25519 keypair (`0x05`-prefixed 33B public key + 32B clamped private key).
#[derive(Clone)]
pub struct Sync2KeyPair {
    pub public_key: [u8; 33],
    pub private_key: [u8; 32],
}

impl Sync2KeyPair {
    pub fn generate() -> Result<Self> {
        let mut private_key = [0u8; 32];
        getrandom::fill(&mut private_key)
            .map_err(|e| anyhow!("Không thể sinh khóa ngẫu nhiên Sync2: {e}"))?;
        private_key[0] &= 248;
        private_key[31] = (private_key[31] & 63) | 64;
        let public_key = x25519_public_from_private(&private_key);
        Ok(Self {
            public_key,
            private_key,
        })
    }

    pub fn public_key_b64(&self) -> String {
        B64.encode(self.public_key)
    }
}

/// Established symmetric session state produced by decrypting a `MetadataEmbedded` (`batchType = 2`) frame.
#[derive(Debug, Clone)]
pub struct Sync2Session {
    pub session_id: [u8; 32],
    pub session_key: [u8; 32],
    pub session_aad: u64,
    pub sender_identity: [u8; 33],
}

impl Sync2Session {
    pub fn session_id_b64(&self) -> String {
        B64.encode(self.session_id)
    }
}

struct Len32;
impl KeyType for Len32 {
    fn len(&self) -> usize {
        32
    }
}

fn hkdf_sha256_32(salt: &[u8], ikm: &[u8], info: &[u8]) -> Result<[u8; 32]> {
    let prk = Salt::new(HKDF_SHA256, salt).extract(ikm);
    let info_slices = [info];
    let okm = prk
        .expand(&info_slices, Len32)
        .map_err(|_| anyhow!("Sync2: HKDF expand thất bại"))?;
    let mut out = [0u8; 32];
    okm.fill(&mut out)
        .map_err(|_| anyhow!("Sync2: HKDF fill thất bại"))?;
    Ok(out)
}

fn chacha20_poly1305_decrypt(
    key: &[u8; 32],
    nonce12: &[u8],
    ct_and_tag: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>> {
    if nonce12.len() != 12 || ct_and_tag.len() < 16 {
        bail!("Sync2: bản mã hoặc nonce quá ngắn");
    }
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, key)
        .map_err(|_| anyhow!("Sync2: khóa ChaCha20-Poly1305 không hợp lệ"))?;
    let k = LessSafeKey::new(unbound);
    let nonce = Nonce::try_assume_unique_for_key(nonce12)
        .map_err(|_| anyhow!("Sync2: nonce không hợp lệ"))?;
    let mut buf = ct_and_tag.to_vec();
    let plain = k
        .open_in_place(nonce, Aad::from(aad), &mut buf)
        .map_err(|_| anyhow!("Sync2: giải mã ChaCha20-Poly1305 thất bại (aead::Error)"))?;
    Ok(plain.to_vec())
}

#[derive(Default)]
struct MetadataCipherProto {
    session_id: Vec<u8>,
    ssk: Vec<u8>,
    signature: Vec<u8>,
    identity_key: Vec<u8>,
    encrypted_data: Vec<u8>,
    version: u64,
    session_aad: u64,
}

fn read_varint(buf: &[u8], pos: &mut usize) -> Result<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    while *pos < buf.len() {
        let b = buf[*pos];
        *pos += 1;
        val |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Ok(val);
        }
        shift += 7;
        if shift >= 64 {
            bail!("protobuf varint overflow");
        }
    }
    bail!("protobuf truncated varint")
}

fn skip_wire_field(buf: &[u8], pos: &mut usize, wire: u64) -> Result<()> {
    match wire {
        0 => {
            let _ = read_varint(buf, pos)?;
            Ok(())
        }
        1 => {
            if *pos + 8 > buf.len() {
                bail!("protobuf truncated 64-bit field");
            }
            *pos += 8;
            Ok(())
        }
        2 => {
            let len = read_varint(buf, pos)? as usize;
            let end = pos.checked_add(len).ok_or_else(|| anyhow!("protobuf overflow"))?;
            if end > buf.len() {
                bail!("protobuf truncated length-delimited field");
            }
            *pos = end;
            Ok(())
        }
        5 => {
            if *pos + 4 > buf.len() {
                bail!("protobuf truncated 32-bit field");
            }
            *pos += 4;
            Ok(())
        }
        _ => bail!("protobuf unsupported wire type {wire}"),
    }
}

fn read_bytes<'a>(buf: &'a [u8], pos: &mut usize) -> Result<&'a [u8]> {
    let len = read_varint(buf, pos)? as usize;
    let end = pos.checked_add(len).ok_or_else(|| anyhow!("protobuf overflow"))?;
    buf.get(*pos..end)
        .inspect(|_| {
            *pos = end;
        })
        .ok_or_else(|| anyhow!("protobuf truncated bytes field"))
}

fn read_string(buf: &[u8], pos: &mut usize) -> Result<String> {
    let raw = read_bytes(buf, pos)?;
    Ok(String::from_utf8_lossy(raw).into_owned())
}

fn decode_metadata_cipher_proto(buf: &[u8]) -> Result<MetadataCipherProto> {
    let mut out = MetadataCipherProto::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let field = tag >> 3;
        let wire = tag & 7;
        match (field, wire) {
            (1, 2) => out.session_id = read_bytes(buf, &mut pos)?.to_vec(),
            (2, 2) => out.ssk = read_bytes(buf, &mut pos)?.to_vec(),
            (3, 2) => out.signature = read_bytes(buf, &mut pos)?.to_vec(),
            (4, 2) => out.identity_key = read_bytes(buf, &mut pos)?.to_vec(),
            (5, 2) => out.encrypted_data = read_bytes(buf, &mut pos)?.to_vec(),
            (6, 0) => out.version = read_varint(buf, &mut pos)?,
            (7, 0) => out.session_aad = read_varint(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(out)
}

/// Decrypt a `MetadataEmbedded` (`batchType = 2`) ciphertext frame, establishing `Sync2Session`.
pub fn decrypt_sync2_metadata(
    ciphertext: &[u8],
    recv_ik_pub: &[u8; 33],
    recv_ik_priv: &[u8; 32],
    recv_ek_priv: &[u8; 32],
) -> Result<(Sync2Session, Vec<u8>)> {
    let mp = decode_metadata_cipher_proto(ciphertext)?;
    if mp.version != 1 {
        bail!("Sync2: phiên bản metadata không hỗ trợ ({})", mp.version);
    }
    if mp.identity_key.len() != 33 || mp.identity_key[0] != 0x05 {
        bail!("Sync2: khóa danh tính nguồn gửi không hợp lệ");
    }
    if mp.ssk.len() < 32 + 45 + 16 {
        bail!("Sync2: ssk quá ngắn");
    }
    if mp.encrypted_data.len() < 12 + 16 {
        bail!("Sync2: encrypted_data quá ngắn");
    }

    let recv_ek_pub = x25519_public_from_private(recv_ek_priv);
    let mut s_ik_raw = [0u8; 32];
    s_ik_raw.copy_from_slice(&mp.identity_key[1..33]);
    let mut sender_identity = [0u8; 33];
    sender_identity.copy_from_slice(&mp.identity_key);

    // 1. Verify session_id = SHA-256(sIK_raw || rIK_raw || rEK_raw)
    let mut sid_input = [0u8; 96];
    sid_input[0..32].copy_from_slice(&s_ik_raw);
    sid_input[32..64].copy_from_slice(&recv_ik_pub[1..33]);
    sid_input[64..96].copy_from_slice(&recv_ek_pub[1..33]);
    let expected_sid = digest(&SHA256, &sid_input);
    if mp.session_id.as_slice() != expected_sid.as_ref() {
        bail!("Sync2: session_id không khớp");
    }
    let mut session_id = [0u8; 32];
    session_id.copy_from_slice(expected_sid.as_ref());

    // 2. Verify XEd25519 signature over [0x06, 0x03] || session_aad.to_le_bytes() || ssk
    let mut sig_msg = Vec::with_capacity(10 + mp.ssk.len());
    sig_msg.extend_from_slice(&[0x06, 0x03]);
    sig_msg.extend_from_slice(&mp.session_aad.to_le_bytes());
    sig_msg.extend_from_slice(&mp.ssk);
    xed25519_verify(&mp.identity_key, &sig_msg, &mp.signature)?;

    // 3. Deterministic ChaCha20Rng from session_aad -> (aad1, aad2)
    let mut rng = ChaCha20Rng::seed_from_u64(mp.session_aad);
    let aad1 = rng.next_u64();
    let aad2 = rng.next_u64();

    // 4. Unwrap SSK via X3DH: DH(rEK, sIK) || DH(rIK, sIK) || DH(rEK, sEK)
    let salt_meta = &mp.ssk[0..32];
    let ssk_body = &mp.ssk[32..];
    if ssk_body[0] != 0x01 {
        bail!("Sync2: phiên bản ssk không hợp lệ ({})", ssk_body[0]);
    }
    let mut s_ek_raw = [0u8; 32];
    s_ek_raw.copy_from_slice(&ssk_body[1..33]);
    let nonce_ssk = &ssk_body[33..45];
    let ct_ssk = &ssk_body[45..];

    let dh1 = x25519(recv_ek_priv, &s_ik_raw);
    let dh2 = x25519(recv_ik_priv, &s_ik_raw);
    let dh3 = x25519(recv_ek_priv, &s_ek_raw);
    let mut dh_concat = [0u8; 96];
    dh_concat[0..32].copy_from_slice(&dh1);
    dh_concat[32..64].copy_from_slice(&dh2);
    dh_concat[64..96].copy_from_slice(&dh3);
    let master_secret = digest(&SHA256, &dh_concat);

    let mut info_ssk = Vec::with_capacity(1 + 32 * 4 + 8);
    info_ssk.push(0x01);
    info_ssk.extend_from_slice(&s_ik_raw);
    info_ssk.extend_from_slice(&recv_ik_pub[1..33]);
    info_ssk.extend_from_slice(&recv_ek_pub[1..33]);
    info_ssk.extend_from_slice(&s_ek_raw);
    info_ssk.extend_from_slice(&aad1.to_le_bytes());

    let key_ssk = hkdf_sha256_32(&[0u8; 32], master_secret.as_ref(), &info_ssk)?;
    let mut aad_ssk = Vec::with_capacity(16);
    aad_ssk.push(0x01);
    aad_ssk.extend_from_slice(b"ZaloTrustedSync");
    let ssk_plain = chacha20_poly1305_decrypt(&key_ssk, nonce_ssk, ct_ssk, &aad_ssk)?;

    // 5. Derive session_key and decrypt metadata payload
    let session_key = hkdf_sha256_32(salt_meta, &ssk_plain, b"ZaloSyncKey")?;
    let mut aad_meta = Vec::with_capacity(41);
    aad_meta.extend_from_slice(&session_id);
    aad_meta.extend_from_slice(&aad2.to_le_bytes());
    aad_meta.push(0x01);

    let plaintext = chacha20_poly1305_decrypt(
        &session_key,
        &mp.encrypted_data[0..12],
        &mp.encrypted_data[12..],
        &aad_meta,
    )?;

    Ok((
        Sync2Session {
            session_id,
            session_key,
            session_aad: mp.session_aad,
            sender_identity,
        },
        plaintext,
    ))
}

/// Decrypt a subsequent `Message` (`batchType = 1`) ciphertext frame using an established `Sync2Session`.
pub fn decrypt_sync2_message(session: &Sync2Session, ciphertext: &[u8]) -> Result<Vec<u8>> {
    if ciphertext.len() < 44 + 16 {
        bail!("Sync2: message ciphertext quá ngắn");
    }
    let salt = &ciphertext[0..32];
    let nonce = &ciphertext[32..44];
    let body = &ciphertext[44..];
    let msg_key = hkdf_sha256_32(salt, &session.session_key, b"ZaloSyncMsgSecure")?;

    let mut aad = Vec::with_capacity(73);
    aad.extend_from_slice(&session.session_id);
    aad.extend_from_slice(&session.session_aad.to_le_bytes());
    aad.push(0x01);
    aad.extend_from_slice(salt);

    chacha20_poly1305_decrypt(&msg_key, nonce, body, &aad)
}

// ============================================================================
// Binary Frame Splitting + Bounded Zstd Decompression
// ============================================================================

/// Split a downloaded Sync V2 batch archive into `[u32_le frame_len][frame_bytes]...` chunks.
pub fn split_sync2_length_prefixed_frames(raw: &[u8]) -> Result<Vec<&[u8]>> {
    let mut frames = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        if pos + 4 > raw.len() {
            bail!("Sync2: frame header bị cắt cụt ở byte {pos}");
        }
        let len = u32::from_le_bytes([raw[pos], raw[pos + 1], raw[pos + 2], raw[pos + 3]]) as usize;
        pos += 4;
        if len == 0 {
            continue;
        }
        if len > MAX_SYNC2_BATCH_DOWNLOAD_BYTES || pos.saturating_add(len) > raw.len() {
            bail!("Sync2: độ dài frame không hợp lệ ({len} byte tại vị trí {pos})");
        }
        frames.push(&raw[pos..pos + len]);
        pos += len;
    }
    Ok(frames)
}

/// Bounded Zstandard decompression via pure-Rust `ruzstd`.
pub fn decompress_zstd_bounded(compressed: &[u8], max_bytes: usize) -> Result<Vec<u8>> {
    let mut decoder = ruzstd::decoding::StreamingDecoder::new(compressed)
        .map_err(|e| anyhow!("Sync2: không mở được luồng Zstd: {e}"))?;
    let mut out = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    loop {
        let n = decoder
            .read(&mut chunk)
            .map_err(|e| anyhow!("Sync2: lỗi giải nén Zstd: {e}"))?;
        if n == 0 {
            break;
        }
        if out.len().saturating_add(n) > max_bytes {
            bail!("Sync2: gói Zstd vượt quá giới hạn an toàn ({max_bytes} byte)");
        }
        out.extend_from_slice(&chunk[..n]);
    }
    Ok(out)
}

/// Decrypt and decompress all frames inside a downloaded Sync V2 batch buffer.
///
/// Updates `session_slot` when `batch_type == SYNC2_BATCH_TYPE_METADATA_EMBEDDED`.
pub fn decode_sync2_batch_payloads(
    raw_batch: &[u8],
    batch_type: i64,
    recv_ik: &Sync2KeyPair,
    recv_ek: &Sync2KeyPair,
    session_slot: &mut Option<Sync2Session>,
) -> Result<Vec<Vec<u8>>> {
    let frames = split_sync2_length_prefixed_frames(raw_batch)?;
    let mut payloads = Vec::with_capacity(frames.len());
    for (idx, frame) in frames.iter().enumerate() {
        let decrypted = if batch_type == SYNC2_BATCH_TYPE_METADATA_EMBEDDED
            && (idx == 0 || session_slot.is_none())
        {
            let (sess, plain) = decrypt_sync2_metadata(
                frame,
                &recv_ik.public_key,
                &recv_ik.private_key,
                &recv_ek.private_key,
            )?;
            *session_slot = Some(sess);
            plain
        } else {
            let sess = session_slot
                .as_ref()
                .ok_or_else(|| anyhow!("Sync2: nhận batch Message trước khi có Metadata session"))?;
            decrypt_sync2_message(sess, frame)?
        };
        // Zalo Sync V2 compresses every frame with Zstd (magic `28 B5 2F FD`).
        let decompressed = if decrypted.len() >= 4
            && decrypted[0] == 0x28
            && decrypted[1] == 0xb5
            && decrypted[2] == 0x2f
            && decrypted[3] == 0xfd
        {
            decompress_zstd_bounded(&decrypted, MAX_SYNC2_FRAME_DECOMPRESSED_BYTES)?
        } else {
            decrypted
        };
        payloads.push(decompressed);
    }
    Ok(payloads)
}

// ============================================================================
// Protobuf Models & Decoders (`proto.Sync2.Conversation` & `proto.Sync2.Message`)
// ============================================================================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Sync2Conversation {
    pub conv_id: String,
    /// `1` = OneOne, `2` = Group
    pub conv_type: i32,
    pub responded_by_me: bool,
    pub last_ts: u64,
    pub last_global_id: u64,
    pub last_client_id: u64,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2ConversationChunk {
    pub platform: i32,
    pub conversations: Vec<Sync2Conversation>,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Attach {
    pub attach_type: String,
    pub ext_info: String,
    pub action: String,
    pub params: String,
    pub title: String,
    pub href: String,
    pub thumb: String,
    pub description: String,
    pub cat_id: i32,
    pub id: i32,
    pub child_number: i32,
    pub remains: String,
    pub zinstant_data: String,
    pub zinstant_msg: String,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Mention {
    pub uid: String,
    pub pos: i32,
    pub len: i32,
    pub mention_type: i32,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Quote {
    pub attach: String,
    pub owner_id: String,
    pub ts: i64,
    pub from_d: String,
    pub cli_msg_id: u64,
    pub global_msg_id: u64,
    pub msg: String,
    pub cli_msg_type: i32,
    pub ttl: u64,
    pub partial_quote: String,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Properties {
    pub size: i32,
    pub color: i32,
    pub prop_type: i32,
    pub sub_type: i32,
    pub ext: String,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Reference {
    pub ref_type: i32,
    pub data: String,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2MetaData {
    pub attachs: Vec<Sync2Attach>,
    pub mentions: Vec<Sync2Mention>,
    pub reference: Option<Sync2Reference>,
    pub quote: Option<Sync2Quote>,
    pub property: Option<Sync2Properties>,
    pub ttl: u64,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Message {
    pub sender_id: String,
    pub client_id: u64,
    pub msg_status: i32,
    pub msg_type: i32,
    pub timestamp: u64,
    pub global_id: i64,
    pub content: String,
    pub meta: Option<Sync2MetaData>,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2Partition {
    pub id: String,
    pub messages: Vec<Sync2Message>,
}

#[derive(Debug, Clone, Default)]
pub struct Sync2MessageChunk {
    pub platform: i32,
    pub partitions: Vec<Sync2Partition>,
}

fn decode_conversation_item(buf: &[u8]) -> Result<Sync2Conversation> {
    let mut c = Sync2Conversation::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => c.conv_id = read_string(buf, &mut pos)?,
            (2, 0) => c.conv_type = read_varint(buf, &mut pos)? as i32,
            (3, 0) => c.responded_by_me = read_varint(buf, &mut pos)? != 0,
            (4, 0) => c.last_ts = read_varint(buf, &mut pos)?,
            (5, 0) => c.last_global_id = read_varint(buf, &mut pos)?,
            (6, 0) => c.last_client_id = read_varint(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(c)
}

pub fn decode_sync2_conversation_chunk(buf: &[u8]) -> Result<Sync2ConversationChunk> {
    let mut chunk = Sync2ConversationChunk::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 0) => chunk.platform = read_varint(buf, &mut pos)? as i32,
            (2, 2) => {
                let raw = read_bytes(buf, &mut pos)?;
                chunk.conversations.push(decode_conversation_item(raw)?);
            }
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(chunk)
}

fn decode_attach(buf: &[u8]) -> Result<Sync2Attach> {
    let mut a = Sync2Attach::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => a.attach_type = read_string(buf, &mut pos)?,
            (2, 2) => a.ext_info = read_string(buf, &mut pos)?,
            (3, 2) => a.action = read_string(buf, &mut pos)?,
            (4, 2) => a.params = read_string(buf, &mut pos)?,
            (5, 2) => a.title = read_string(buf, &mut pos)?,
            (6, 2) => a.href = read_string(buf, &mut pos)?,
            (7, 2) => a.thumb = read_string(buf, &mut pos)?,
            (8, 2) => a.description = read_string(buf, &mut pos)?,
            (9, 0) => a.cat_id = read_varint(buf, &mut pos)? as i32,
            (10, 0) => a.id = read_varint(buf, &mut pos)? as i32,
            (11, 0) => a.child_number = read_varint(buf, &mut pos)? as i32,
            (12, 2) => a.remains = read_string(buf, &mut pos)?,
            (13, 2) => a.zinstant_data = read_string(buf, &mut pos)?,
            (14, 2) => a.zinstant_msg = read_string(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(a)
}

fn decode_mention(buf: &[u8]) -> Result<Sync2Mention> {
    let mut m = Sync2Mention::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => m.uid = read_string(buf, &mut pos)?,
            (2, 0) => m.pos = read_varint(buf, &mut pos)? as i32,
            (3, 0) => m.len = read_varint(buf, &mut pos)? as i32,
            (4, 0) => m.mention_type = read_varint(buf, &mut pos)? as i32,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(m)
}

fn decode_quote(buf: &[u8]) -> Result<Sync2Quote> {
    let mut q = Sync2Quote::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => q.attach = read_string(buf, &mut pos)?,
            (2, 2) => q.owner_id = read_string(buf, &mut pos)?,
            (3, 0) => q.ts = read_varint(buf, &mut pos)? as i64,
            (4, 2) => q.from_d = read_string(buf, &mut pos)?,
            (5, 0) => q.cli_msg_id = read_varint(buf, &mut pos)?,
            (6, 0) => q.global_msg_id = read_varint(buf, &mut pos)?,
            (7, 2) => q.msg = read_string(buf, &mut pos)?,
            (8, 0) => q.cli_msg_type = read_varint(buf, &mut pos)? as i32,
            (9, 0) => q.ttl = read_varint(buf, &mut pos)?,
            (10, 2) => q.partial_quote = read_string(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(q)
}

fn decode_properties(buf: &[u8]) -> Result<Sync2Properties> {
    let mut p = Sync2Properties::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 0) => p.size = read_varint(buf, &mut pos)? as i32,
            (2, 0) => p.color = read_varint(buf, &mut pos)? as i32,
            (3, 0) => p.prop_type = read_varint(buf, &mut pos)? as i32,
            (4, 0) => p.sub_type = read_varint(buf, &mut pos)? as i32,
            (5, 2) => p.ext = read_string(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(p)
}

fn decode_reference(buf: &[u8]) -> Result<Sync2Reference> {
    let mut r = Sync2Reference::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 0) => r.ref_type = read_varint(buf, &mut pos)? as i32,
            (2, 2) => r.data = read_string(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(r)
}

fn decode_metadata(buf: &[u8]) -> Result<Sync2MetaData> {
    let mut md = Sync2MetaData::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => md.attachs.push(decode_attach(read_bytes(buf, &mut pos)?)?),
            (2, 2) => md.mentions.push(decode_mention(read_bytes(buf, &mut pos)?)?),
            (3, 2) => md.reference = Some(decode_reference(read_bytes(buf, &mut pos)?)?),
            (4, 2) => md.quote = Some(decode_quote(read_bytes(buf, &mut pos)?)?),
            (5, 2) => md.property = Some(decode_properties(read_bytes(buf, &mut pos)?)?),
            (6, 0) => md.ttl = read_varint(buf, &mut pos)?,
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(md)
}

fn decode_message_item(buf: &[u8]) -> Result<Sync2Message> {
    let mut m = Sync2Message::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => m.sender_id = read_string(buf, &mut pos)?,
            (2, 0) => m.client_id = read_varint(buf, &mut pos)?,
            (3, 0) => m.msg_status = read_varint(buf, &mut pos)? as i32,
            (4, 0) => m.msg_type = read_varint(buf, &mut pos)? as i32,
            (5, 0) => m.timestamp = read_varint(buf, &mut pos)?,
            (6, 0) => m.global_id = read_varint(buf, &mut pos)? as i64,
            (7, 2) => m.content = read_string(buf, &mut pos)?,
            (8, 2) => m.meta = Some(decode_metadata(read_bytes(buf, &mut pos)?)?),
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(m)
}

fn decode_partition(buf: &[u8]) -> Result<Sync2Partition> {
    let mut p = Sync2Partition::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 2) => p.id = read_string(buf, &mut pos)?,
            (2, 2) => p.messages.push(decode_message_item(read_bytes(buf, &mut pos)?)?),
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(p)
}

pub fn decode_sync2_message_chunk(buf: &[u8]) -> Result<Sync2MessageChunk> {
    let mut chunk = Sync2MessageChunk::default();
    let mut pos = 0;
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let (field, wire) = (tag >> 3, tag & 7);
        match (field, wire) {
            (1, 0) => chunk.platform = read_varint(buf, &mut pos)? as i32,
            (2, 2) => chunk.partitions.push(decode_partition(read_bytes(buf, &mut pos)?)?),
            _ => skip_wire_field(buf, &mut pos, wire)?,
        }
    }
    Ok(chunk)
}

// ============================================================================
// Sync2Message -> MessageDto Converter
// ============================================================================

pub fn map_sync2_msg_type(code: i32) -> &'static str {
    match code {
        0 => "webchat",
        2 => "chat.doodle",
        3 | 4 | 31 => "chat.photo",
        6 => "chat.voice",
        10 => "chat.sticker",
        12 => "chat.recommended",
        15 => "chat.list.action",
        18 => "chat.location.new",
        19 => "chat.video.msg",
        20 => "chat.info",
        21 => "chat.ecard",
        22 => "share.file",
        23 => "chat.gif",
        24 => "chat.webcontent",
        25 => "chat.video.live.msg",
        26 => "chat.poll",
        33 => "chat.delete",
        36 => "chat.undo",
        53 => "chat.webcontent.v2",
        _ => "webchat",
    }
}

fn clean_media_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    normalize_allowed_media_url(trimmed).ok().map(|u| u.to_string())
}

fn parse_attach_params_json(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        serde_json::from_str::<Value>(trimmed).ok()
    } else {
        None
    }
}

fn pick_json_str(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(raw) = v.get(*k) {
            let s = match raw {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    None
}

/// Convert a decoded `Sync2Message` into a Teza `MessageDto`.
pub fn sync2_message_to_dto(
    msg: &Sync2Message,
    thread_id: &str,
    self_uid: &str,
    self_global_id: Option<&str>,
    global_to_uid: &HashMap<String, String>,
    known_names: &HashMap<String, String>,
) -> Option<MessageDto> {
    // Skip deleted / internal system tombstones
    if msg.msg_type == 33 {
        return None;
    }
    let msg_id = if msg.global_id > 0 {
        msg.global_id.to_string()
    } else if msg.client_id > 0 {
        msg.client_id.to_string()
    } else {
        return None;
    };
    let cli_msg_id = (msg.client_id > 0).then(|| msg.client_id.to_string());
    let ts = normalize_ts_ms(msg.timestamp as i64);
    if ts <= 0 {
        return None;
    }

    let raw_sender = msg.sender_id.trim();
    let is_self_sender = raw_sender.is_empty()
        || raw_sender == "0"
        || (!self_uid.is_empty() && raw_sender == self_uid)
        || self_global_id.is_some_and(|g| !g.is_empty() && raw_sender == g);
    let sender_id = if is_self_sender {
        self_uid.to_string()
    } else {
        global_to_uid
            .get(raw_sender)
            .cloned()
            .unwrap_or_else(|| raw_sender.to_string())
    };
    let is_outgoing = is_self_sender || (!self_uid.is_empty() && sender_id == self_uid);
    let sender_name = if is_outgoing {
        "Bạn".to_string()
    } else {
        known_names.get(&sender_id).cloned().unwrap_or_default()
    };

    let mut msg_type = map_sync2_msg_type(msg.msg_type).to_string();
    let is_recalled = msg.msg_type == 36;
    let mut text = if is_recalled {
        "[Tin nhắn đã thu hồi]".to_string()
    } else {
        msg.content.clone()
    };

    let mut attachment_url: Option<String> = None;
    let mut attachment_name: Option<String> = None;
    let mut thumb_url: Option<String> = None;
    let mut duration_ms: Option<u64> = None;
    let mut group_layout_id: Option<String> = None;
    let mut quote: Option<QuoteRef> = None;
    let mut mentions: Vec<MessageMention> = Vec::new();
    let mut ttl_ms: i64 = 0;

    if let Some(ref md) = msg.meta {
        ttl_ms = md.ttl as i64;
        if !is_recalled {
            if let Some(att) = md.attachs.first() {
                let params_val = parse_attach_params_json(&att.params);
                if msg.msg_type == 0
                    && att.action.eq_ignore_ascii_case("rtf")
                    && text.is_empty()
                    && !att.title.trim().is_empty()
                {
                    text = att.title.trim().to_string();
                }
                if matches!(msg.msg_type, 24 | 53) {
                    msg_type = "chat.link".to_string();
                    if text.is_empty() {
                        if !att.href.trim().is_empty() {
                            text = att.href.trim().to_string();
                        } else if !att.title.trim().is_empty() {
                            text = att.title.trim().to_string();
                        }
                    }
                    thumb_url = clean_media_url(&att.thumb);
                    attachment_url = thumb_url.clone();
                    if attachment_url.is_some() && !att.title.trim().is_empty() {
                        attachment_name = Some(att.title.trim().to_string());
                    }
                } else if msg.msg_type == 10 {
                    // Sticker
                    let sid = att.id.max(0);
                    let cid = att.cat_id.max(0);
                    if sid > 0 {
                        attachment_url = Some(format!(
                            "https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid={sid}&size=130"
                        ));
                        attachment_name = Some(format!("sticker:{sid}:{cid}"));
                    }
                    if text.is_empty() {
                        text = "[Sticker]".to_string();
                    }
                } else if matches!(msg.msg_type, 3 | 4 | 31 | 6 | 19 | 22 | 23 | 25 | 2) {
                    let param_url = params_val.as_ref().and_then(|pv| {
                        pick_json_str(pv, &["hd", "oriUrl", "url", "fileUrl", "href", "normalUrl"])
                    });
                    attachment_url = clean_media_url(&att.href)
                        .or_else(|| param_url.as_deref().and_then(clean_media_url))
                        .or_else(|| clean_media_url(&att.thumb));
                    thumb_url = clean_media_url(&att.thumb).or_else(|| {
                        params_val
                            .as_ref()
                            .and_then(|pv| pick_json_str(pv, &["thumb", "thumbUrl"]))
                            .as_deref()
                            .and_then(clean_media_url)
                    });
                    let fname = (!att.title.trim().is_empty())
                        .then(|| att.title.trim().to_string())
                        .or_else(|| {
                            params_val
                                .as_ref()
                                .and_then(|pv| pick_json_str(pv, &["fileName", "title"]))
                        });
                    attachment_name = fname.clone();
                    if let Some(ref pv) = params_val {
                        if let Some(dur) = pv
                            .get("duration")
                            .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
                            .filter(|&d| d > 0)
                        {
                            duration_ms = Some(if dur < 10_000 { dur * 1000 } else { dur });
                        }
                        if let Some(gl) = pick_json_str(pv, &["groupLayoutId"]) {
                            group_layout_id = Some(gl);
                        }
                    }
                    if text.is_empty() {
                        if !att.description.trim().is_empty() {
                            text = att.description.trim().to_string();
                        } else if let Some(ref name) = fname {
                            if msg.msg_type == 22 {
                                text = name.clone();
                            }
                        }
                    }
                    if text.is_empty() && attachment_url.is_none() {
                        text = match msg.msg_type {
                            3 | 4 | 31 => "[Hình ảnh]".to_string(),
                            6 => "[Tin nhắn thoại]".to_string(),
                            19 | 25 => "[Video]".to_string(),
                            22 => "[Tệp đính kèm]".to_string(),
                            23 => "[GIF]".to_string(),
                            2 => "[Hình vẽ]".to_string(),
                            _ => String::new(),
                        };
                    }
                } else if msg.msg_type == 26 {
                    // Poll (`group.poll`): distinguish creation cards from vote/update/close
                    // activity notices and extract structured `teza-poll:{json}` metadata whenever
                    // `params` / `ext_info` carries a real `pollId`.
                    let action_low = att.action.trim().to_ascii_lowercase();
                    let is_explicit_create = matches!(
                        action_low.as_str(),
                        "create" | "new_poll" | "create_poll" | "poll_create" | "poll.create"
                    );
                    let is_activity_action = !is_explicit_create
                        && (matches!(
                            action_low.as_str(),
                            "vote"
                                | "update"
                                | "close"
                                | "end"
                                | "lock"
                                | "add_option"
                                | "vote_poll"
                                | "update_poll"
                                | "end_poll"
                                | "close_poll"
                                | "lock_poll"
                        ) || action_low.contains("vote")
                            || action_low.contains("close")
                            || action_low.contains("lock")
                            || action_low.contains("end_poll"));
                    let candidate_text = if !text.trim().is_empty() {
                        text.trim().to_string()
                    } else {
                        att.title.trim().to_string()
                    };
                    if is_activity_action
                        || (!is_explicit_create
                            && crate::chat::parser::is_poll_update_activity_text(&candidate_text))
                    {
                        return None;
                    }
                    let parsed_poll = params_val
                        .as_ref()
                        .and_then(|pv| crate::chat::parser::parse_poll_value(pv, 0))
                        .or_else(|| {
                            parse_attach_params_json(&att.ext_info)
                                .as_ref()
                                .and_then(|ev| crate::chat::parser::parse_poll_value(ev, 0))
                        })
                        .or_else(|| {
                            parse_attach_params_json(&att.remains)
                                .as_ref()
                                .and_then(|rv| crate::chat::parser::parse_poll_value(rv, 0))
                        })
                        .filter(|p| p.poll_id > 0);
                    if let Some(poll) = parsed_poll {
                        if let Ok(poll_json) = serde_json::to_string(&poll) {
                            msg_type = "chat.poll".to_string();
                            attachment_url = None;
                            attachment_name = Some(format!("teza-poll:{poll_json}"));
                            if !poll.question.trim().is_empty() && poll.question.trim() != "Bình chọn" {
                                text = format!("Bình chọn: {}", poll.question.trim());
                            } else if text.is_empty() {
                                text = "Bình chọn".to_string();
                            }
                        } else {
                            msg_type = "chat.info".to_string();
                            if text.is_empty() && !candidate_text.is_empty() {
                                text = candidate_text;
                            }
                        }
                    } else {
                        // Never persist an unstructured `chat.poll` without `teza-poll:{poll_id}`;
                        // downgrade to readable info notice so it never triggers invalid `poll_id` fetches.
                        msg_type = "chat.info".to_string();
                        if text.is_empty() && !candidate_text.is_empty() {
                            text = candidate_text;
                        }
                    }
                } else if msg.msg_type == 18 {
                    if text.is_empty() {
                        text = if !att.title.trim().is_empty() {
                            format!("Vị trí: {}", att.title.trim())
                        } else {
                            "[Vị trí]".to_string()
                        };
                    }
                } else if msg.msg_type == 12 {
                    if text.is_empty() {
                        text = if !att.title.trim().is_empty() {
                            format!("Danh thiếp: {}", att.title.trim())
                        } else {
                            "[Danh thiếp]".to_string()
                        };
                    }
                } else if text.is_empty() && !att.title.trim().is_empty() {
                    text = att.title.trim().to_string();
                }
            } else if msg.msg_type == 26 {
                // `msg_type == 26` with no `attachs` entry (plain localized phone DB text).
                if crate::chat::parser::is_poll_update_activity_text(&text) {
                    return None;
                }
                msg_type = "chat.info".to_string();
            }

            if let Some(ref q) = md.quote {
                let q_mid = if q.global_msg_id > 0 {
                    q.global_msg_id.to_string()
                } else if q.cli_msg_id > 0 {
                    q.cli_msg_id.to_string()
                } else {
                    String::new()
                };
                let q_raw_msg = (!q.msg.trim().is_empty())
                    .then(|| serde_json::Value::String(q.msg.clone()));
                let q_raw_attach = (!q.attach.trim().is_empty())
                    .then(|| serde_json::Value::String(q.attach.clone()));
                let q_cli_type = (q.cli_msg_type > 0).then_some(q.cli_msg_type);
                if !q_mid.is_empty() || q_raw_msg.is_some() || q_raw_attach.is_some() {
                    let q_owner_raw = q.owner_id.trim();
                    let q_owner_uid = if q_owner_raw == "0"
                        || self_global_id.is_some_and(|g| !g.is_empty() && q_owner_raw == g)
                    {
                        self_uid.to_string()
                    } else {
                        global_to_uid
                            .get(q_owner_raw)
                            .cloned()
                            .unwrap_or_else(|| q_owner_raw.to_string())
                    };
                    let q_sender_name = if !q.from_d.trim().is_empty() {
                        q.from_d.trim().to_string()
                    } else if q_owner_uid == self_uid {
                        "Bạn".to_string()
                    } else {
                        known_names.get(&q_owner_uid).cloned().unwrap_or_default()
                    };
                    quote = Some(crate::chat::parser::build_quote_ref_from_raw(
                        q_mid,
                        q_sender_name,
                        q_raw_msg.as_ref(),
                        q_raw_attach.as_ref(),
                        q_cli_type,
                        None,
                    ));
                }
            }

            for m in &md.mentions {
                let resolved_uid = if m.uid == "-1" {
                    "-1".to_string()
                } else if self_global_id.is_some_and(|g| !g.is_empty() && m.uid == g) {
                    self_uid.to_string()
                } else {
                    global_to_uid
                        .get(&m.uid)
                        .cloned()
                        .unwrap_or_else(|| m.uid.clone())
                };
                mentions.push(MessageMention {
                    uid: resolved_uid,
                    pos: m.pos.max(0) as usize,
                    len: m.len.max(0) as usize,
                    kind: m.mention_type,
                });
            }
        }
    }

    // Safety net: if `msg_type == 26` had `meta == None` (plain phone DB notice) or failed to
    // yield a real `teza-poll:{poll_id}` payload, never persist an unstructured `chat.poll` row.
    if msg.msg_type == 26
        && !attachment_name
            .as_deref()
            .is_some_and(|s| s.starts_with("teza-poll:"))
    {
        if crate::chat::parser::is_poll_update_activity_text(&text) {
            return None;
        }
        msg_type = "chat.info".to_string();
    }

    if text.is_empty() && attachment_url.is_none() && !is_recalled {
        return None;
    }

    Some(MessageDto {
        msg_id,
        cli_msg_id,
        thread_id: thread_id.to_string(),
        sender_id,
        sender_name,
        text,
        msg_type,
        ts,
        is_outgoing,
        is_recalled,
        is_pinned: false,
        quote,
        reactions: Vec::new(),
        attachment_url,
        attachment_name,
        mentions,
        group_layout_id,
        urgency: 0,
        duration_ms,
        thumb_url,
        reaction_actors: Vec::new(),
        text_styles: None,
        ttl_ms,
        saved_path: None,
    })
}

/// Extract optional `(file_size, md5_checksum)` metadata from a Sync V2 message's first attachment
/// so local media relinking can verify document files accurately.
pub fn extract_sync2_attach_match_hints(msg: &Sync2Message) -> Option<(Option<u64>, Option<String>)> {
    let att = msg.meta.as_ref()?.attachs.first()?;
    let pv = parse_attach_params_json(&att.params)?;
    let size = pv
        .get("fileSize")
        .or_else(|| pv.get("size"))
        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.trim().parse::<u64>().ok()))
        .filter(|&n| n > 0);
    let md5 = pick_json_str(&pv, &["checksum", "md5", "fileChecksum"])
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit()));
    if size.is_none() && md5.is_none() {
        None
    } else {
        Some((size, md5))
    }
}

// ============================================================================
// WebSocket `cmd 590 / 591 / 592` Outgoing Frame Builders
// ============================================================================

#[derive(Debug, Clone, Serialize)]
pub struct Sync2PartitionQuery {
    pub partition: String,
    pub from: i64,
    pub to: i64,
    pub limit: i64,
}

/// Build binary WebSocket frame for `cmd: 590, subCmd: 0` (`SYNC_MESSAGE.REQUEST`).
#[allow(clippy::too_many_arguments)]
pub fn build_sync2_request_frame(
    req_id: &str,
    sync_id: &str,
    sync_type: i32,
    ik_pub_b64: &str,
    ek_pub_b64: &str,
    temp_key: &str,
    device_name: &str,
    req_type: &str,
    priority: i32,
    queries: &[Sync2PartitionQuery],
    batch_size: u32,
    ussidx: u32,
) -> Vec<u8> {
    let payload = json!({
        "reqId": req_id,
        "data": {
            "syncId": sync_id,
            "syncType": sync_type,
            "ek": ek_pub_b64,
            "ik": ik_pub_b64,
            "toDevice": 0,
            "tempKey": temp_key,
            "deviceName": device_name,
            "req": {
                "type": req_type,
                "priority": priority,
                "queries": queries,
                "batchSize": batch_size,
            },
            "ver": 1,
            "ussidx": ussidx,
        }
    });
    encode_frame(CMD_SYNC2_REQUEST, 0, 1, Some(&payload))
}

/// Build binary WebSocket frame for `cmd: 591, subCmd: 0` (`SYNC_MESSAGE.ACK_DELETE_SYNC_SESSION`).
pub fn build_sync2_dispose_frame(req_id: &str, sync_id: &str, reason: i64) -> Vec<u8> {
    let payload = json!({
        "reqId": req_id,
        "data": {
            "syncId": sync_id,
            "toDevice": 0,
            "reason": reason,
        }
    });
    encode_frame(CMD_SYNC2_ACK_DELETE, 0, 1, Some(&payload))
}

/// Build binary WebSocket frame for `cmd: 592, subCmd: 0` (`SYNC_MESSAGE.REQUEST_MOBILE_WAKE_UP`).
pub fn build_sync2_wakeup_frame(req_id: &str, sync_id: &str) -> Vec<u8> {
    // Note: Zalo PC 26.11.12 sends `syncId` & `toDevice` flat at top level for cmd 592.
    let payload = json!({
        "reqId": req_id,
        "syncId": sync_id,
        "toDevice": 0,
    });
    encode_frame(CMD_SYNC2_WAKE_UP, 0, 1, Some(&payload))
}

/// Generate a 32-character alphanumeric `syncId` matching Zalo PC `generateRandomString(32)`.
pub fn generate_sync_id() -> Result<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut rnd = [0u8; 32];
    getrandom::fill(&mut rnd).map_err(|e| anyhow!("getrandom failed: {e}"))?;
    Ok(rnd
        .iter()
        .map(|b| ALPHABET[(*b as usize) % ALPHABET.len()] as char)
        .collect())
}

// ============================================================================
// HTTP Helpers: GlobalID <-> UserID/GroupID & Sync2 Batch Downloader
// ============================================================================

fn unwrap_gid_map(resp: &Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let data = resp
        .pointer("/data/data")
        .or_else(|| resp.get("data"))
        .unwrap_or(resp);
    let parsed_owned = match data {
        Value::String(s) => serde_json::from_str::<Value>(s.trim()).ok(),
        _ => None,
    };
    let node = parsed_owned.as_ref().unwrap_or(data);
    if let Some(map) = node.as_object() {
        for (k, v) in map {
            let val = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if !k.trim().is_empty() && !val.is_empty() && val != "0" {
                out.insert(k.trim().to_string(), val);
            }
        }
    }
    out
}

/// Convert PC-scoped noised UIDs -> global noised IDs via `GET <profile>/api/gid/encrypt` (`12053`).
pub async fn fetch_global_uids_from_noise(
    session: &Session,
    noise_uids: &[String],
) -> Result<HashMap<String, String>> {
    let mut out = HashMap::new();
    if !session.is_authenticated() || noise_uids.is_empty() {
        return Ok(out);
    }
    let hosts = session.domains.candidates("profile");
    for chunk in noise_uids.chunks(100) {
        let body = json!({ "noiseUids": chunk });
        let params = session.encoded_params(&body)?;
        for host in &hosts {
            let url = format!(
                "{}/api/gid/encrypt?{}&params={params}",
                host.trim_end_matches('/'),
                session.common_params()
            );
            match session.get_json(&url).await {
                Ok(raw) => {
                    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                    ensure_not_expired(&dec)?;
                    if dec.get("error_code").and_then(Value::as_i64).unwrap_or(0) == 0 {
                        out.extend(unwrap_gid_map(&dec));
                        break;
                    }
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(_) => {}
            }
        }
    }
    Ok(out)
}

/// Convert global noised IDs -> PC-scoped UIDs via `GET <profile>/api/gid/decrypt` (`12054`).
/// Note: Zalo PC double-JSON-stringifies `globalUids` inside the encrypted params object.
pub async fn fetch_noise_uids_from_global(
    session: &Session,
    global_uids: &[String],
) -> Result<HashMap<String, String>> {
    let mut out = HashMap::new();
    if !session.is_authenticated() || global_uids.is_empty() {
        return Ok(out);
    }
    let hosts = session.domains.candidates("profile");
    let mut param_jobs: Vec<String> = Vec::new();
    for chunk in global_uids.chunks(100) {
        let inner_json = serde_json::to_string(chunk)?;
        let body = json!({ "globalUids": inner_json });
        param_jobs.push(session.encoded_params(&body)?);
    }

    use futures_util::stream::{self, StreamExt as _};
    let results: Vec<Result<HashMap<String, String>>> = stream::iter(param_jobs)
        .map(|params| {
            let hosts_ref = &hosts;
            async move {
                let mut local_map = HashMap::new();
                for host in hosts_ref {
                    let url = format!(
                        "{}/api/gid/decrypt?{}&params={params}",
                        host.trim_end_matches('/'),
                        session.common_params()
                    );
                    match session.get_json(&url).await {
                        Ok(raw) => {
                            let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                            ensure_not_expired(&dec)?;
                            if dec.get("error_code").and_then(Value::as_i64).unwrap_or(0) == 0 {
                                local_map.extend(unwrap_gid_map(&dec));
                                break;
                            }
                        }
                        Err(e) if is_expired_err(&e) => return Err(e),
                        Err(_) => {}
                    }
                }
                Ok(local_map)
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;

    for res in results {
        out.extend(res?);
    }
    Ok(out)
}

/// Fetch `globalId -> (canonical_group_id, group_name, group_avatar)` across all joined groups
/// using `GET /api/group/getlg/v4` + `POST /api/group/getmg-v2`.
pub async fn fetch_group_global_id_map(
    session: &Session,
) -> Result<HashMap<String, (String, String, String)>> {
    let mut out = HashMap::new();
    if !session.is_authenticated() {
        return Ok(out);
    }
    let url = format!(
        "{}/api/group/getlg/v4?{}",
        session.domains.group.trim_end_matches('/'),
        session.common_params()
    );
    let raw = session.get_json(&url).await?;
    let resp = session.maybe_decrypt(raw, session.session_key_bytes());
    ensure_not_expired(&resp)?;
    let data_node = resp
        .pointer("/data/data")
        .or_else(|| resp.get("data"))
        .unwrap_or(&resp);
    let parsed_owned = match data_node {
        Value::String(s) => serde_json::from_str::<Value>(s.trim()).ok(),
        _ => None,
    };
    let node = parsed_owned.as_ref().unwrap_or(data_node);
    let Some(map) = node.get("gridVerMap").and_then(Value::as_object) else {
        return Ok(out);
    };
    let gids: Vec<String> = map.keys().cloned().collect();
    if gids.is_empty() {
        return Ok(out);
    }
    let hosts = session.domains.candidates("group");
    let mut chunk_jobs: Vec<String> = Vec::new();
    for chunk in gids.chunks(20) {
        let mut gv = serde_json::Map::new();
        for gid in chunk {
            let clean = clean_group_id(gid);
            if !clean.is_empty() {
                gv.insert(clean.to_string(), json!(0));
            }
        }
        if gv.is_empty() {
            continue;
        }
        let body = json!({
            "gridVerMap": serde_json::to_string(&gv)?,
            "imei": session.imei,
        });
        chunk_jobs.push(session.encoded_params(&body)?);
    }

    use futures_util::stream::{self, StreamExt as _};
    type GroupGlobalChunkMap = HashMap<String, (String, String, String)>;
    let results: Vec<Result<GroupGlobalChunkMap>> = stream::iter(chunk_jobs)
        .map(|params| {
            let hosts_ref = &hosts;
            async move {
                let mut local_map = HashMap::new();
                for host in hosts_ref {
                    let mg_url = format!(
                        "{}/api/group/getmg-v2?{}",
                        host.trim_end_matches('/'),
                        session.common_params()
                    );
                    match session.post_form(&mg_url, format!("params={params}")).await {
                        Ok(raw_mg) => {
                            let dec = session.maybe_decrypt(raw_mg, session.session_key_bytes());
                            ensure_not_expired(&dec)?;
                            let info_root = dec
                                .pointer("/data/gridInfoMap")
                                .or_else(|| dec.pointer("/data/data/gridInfoMap"))
                                .or_else(|| dec.get("gridInfoMap"));
                            let str_parsed = if info_root.is_none() {
                                dec.get("data")
                                    .and_then(Value::as_str)
                                    .and_then(|s| serde_json::from_str::<Value>(s.trim()).ok())
                            } else {
                                None
                            };
                            let map_opt = info_root.and_then(Value::as_object).or_else(|| {
                                str_parsed
                                    .as_ref()
                                    .and_then(|v| v.get("gridInfoMap"))
                                    .and_then(Value::as_object)
                            });
                            if let Some(info_map) = map_opt {
                                for (gid, info) in info_map {
                                    let clean = clean_group_id(gid).to_string();
                                    if clean.is_empty() {
                                        continue;
                                    }
                                    let name =
                                        pick_json_str(info, &["name", "groupName", "displayName"])
                                            .unwrap_or_else(|| format!("Nhóm {clean}"));
                                    let avatar = pick_json_str(info, &["fullAvt", "avt", "avatar"])
                                        .unwrap_or_default();
                                    if let Some(global_id) =
                                        pick_json_str(info, &["globalId", "global_id"])
                                    {
                                        local_map.insert(
                                            global_id,
                                            (clean.clone(), name.clone(), avatar.clone()),
                                        );
                                    }
                                    // Also allow direct lookup if mobile sends plain or `g`-prefixed groupId
                                    local_map.entry(clean.clone()).or_insert_with(|| {
                                        (clean.clone(), name.clone(), avatar.clone())
                                    });
                                }
                                break;
                            }
                        }
                        Err(e) if is_expired_err(&e) => return Err(e),
                        Err(_) => {}
                    }
                }
                Ok(local_map)
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;

    for res in results {
        out.extend(res?);
    }
    Ok(out)
}

/// Download a Sync V2 encrypted batch binary from `msgUrl` (cookie-free HTTPS fetch, up to 3 retries).
pub async fn download_sync2_batch_bytes(session: &Session, msg_url: &str) -> Result<Vec<u8>> {
    let parsed = normalize_allowed_media_url(msg_url)
        .map_err(|e| anyhow!("Sync2: URL batch không nằm trong danh sách host tin cậy ({e})"))?;
    let mut last_err: Option<anyhow::Error> = None;
    for attempt in 0..3u8 {
        match session
            .download_media_bytes_unauthenticated(
                parsed.as_str(),
                Duration::from_secs(60),
                MAX_SYNC2_BATCH_DOWNLOAD_BYTES,
            )
            .await
        {
            Ok(bytes) => return Ok(bytes),
            Err(e) => {
                last_err = Some(e);
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(1000 * u64::from(attempt + 1))).await;
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow!("Sync2: tải batch thất bại")))
}

/// Helper to build a `ThreadKind` from Sync V2 `conv_type` (`2 => Group`, else `Direct`).
pub fn sync2_conv_type_to_thread_kind(conv_type: i32, thread_id: &str, send2me_id: &str) -> ThreadKind {
    if conv_type == 2 {
        ThreadKind::Group
    } else if !send2me_id.is_empty() && thread_id == send2me_id {
        ThreadKind::Cloud
    } else {
        ThreadKind::Direct
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex_decode(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn rfc7748_x25519_test_vector_matches_spec() {
        // RFC 7748 Section 6.1 test vector
        let alice_priv: [u8; 32] = hex_decode(
            "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
        )
        .try_into()
        .unwrap();
        let alice_pub_expected =
            hex_decode("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
        let bob_pub: [u8; 32] = hex_decode(
            "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f",
        )
        .try_into()
        .unwrap();
        let shared_expected =
            hex_decode("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");

        let mut base = [0u8; 32];
        base[0] = 9;
        assert_eq!(x25519(&alice_priv, &base).as_slice(), alice_pub_expected.as_slice());
        assert_eq!(x25519(&alice_priv, &bob_pub).as_slice(), shared_expected.as_slice());
    }

    #[test]
    fn keypair_generation_and_sync_id_format() {
        let kp = Sync2KeyPair::generate().unwrap();
        assert_eq!(kp.public_key[0], 0x05);
        assert_eq!(kp.public_key, x25519_public_from_private(&kp.private_key));
        let sid = generate_sync_id().unwrap();
        assert_eq!(sid.len(), 32);
        assert!(sid.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn decodes_real_zalo_wasm_sync2_metadata_and_message_vectors() {
        // Real end-to-end ciphertext vector generated directly by Zalo PC 26.11.12
        // libzproto_wasm_bg.wasm (ZaloSyncCryptoSession::encrypt_metadata / encrypt_message)
        let recv_ik_pub: [u8; 33] =
            hex_decode("05bfed0a0bfcbdb271220ffc4c940dfbac6905b395ae982d9c9d057c202d387d20")
                .try_into()
                .unwrap();
        let recv_ik_priv: [u8; 32] =
            hex_decode("3839de8b9651693520f311906678ce2db4172fa2946aa04199b5687b7ff67e47")
                .try_into()
                .unwrap();
        let recv_ek_pub: [u8; 33] =
            hex_decode("05e8b1e67bc7e219112cb243fac5da54662efa0d95a82c2653926d23000e47eb79")
                .try_into()
                .unwrap();
        let recv_ek_priv: [u8; 32] =
            hex_decode("00c32681b5e1c56bc9485c07ba29a4fa1860348b73bc866cfd62cbbc5e314149")
                .try_into()
                .unwrap();
        assert_eq!(x25519_public_from_private(&recv_ik_priv), recv_ik_pub);
        assert_eq!(x25519_public_from_private(&recv_ek_priv), recv_ek_pub);

        let metadata_ct = hex_decode(
            "0a2043cd9a95fb56da8008c46bc803107f06d8ee80afee9008a43d8a14f09ecc7ef8\
             127db51d53474a2318c382161c7f50421cf3853bc08d4c90f5d3aa125de43bc9a686\
             017297bacc5f4cb21d9b0db4c8d12c1c4b89d392bccb10d9c37d60d8cb4484b64b80\
             1e40f3fb97bcb16d26c4cb9d4b2bffe51cd20be5bbf2ee4e568db6d8582ddf7174b0\
             8d609716d17881d0fac21fdb20a04ad4268c555ab5cf3ff2a51a40eabc16fe04347d\
             cf1232357114b6346b6973b57df2da9f0df2d304c19f82e350e66744886b381850de\
             6d37f849b0470ac46a953858250c7733e0aa22a63d4882222105fee635bfdfd147df\
             225534a82732cf4af46343df714f35d6079d1b85e88b50302a5780ba388604c8b6e4\
             0241def783e5003c7f589813f23a8d7f7baff6051546ba5a36eab589a8e8749ea8ff\
             78076aa40fe36b816f064cd09ee383747b99b04a523e4a9ee10be5cfaa5b702d55d4\
             89e32c4f5ab38159b74422300138a6ddefd0eb94d28002",
        );
        let msg1_ct = hex_decode(
            "afea651661340750cce87fbe7defec4bcdcc4734582514efac4177e8c06f9c0136b4\
             c3e4bb2a79c7be18cfaa7920b681c47accaaa6e207ac38eb57e63ec872709a6b5e08\
             b8569a376ee1cbc6789e29228e4084c7c3e459c6209642d5c03ee6dbccbef89e1345\
             ec3d2f7e28ae5fe629",
        );
        let msg2_ct = hex_decode(
            "afa04a0db63fef14b35e3dd920b75a5b92a61a275bf2d9368f4786723d76abd056f3\
             a3df0f2072a9bba69e62eeba346a7b8ca60ec27d2a64001f7d1bbe161775fb14db3d\
             6784aa8ba579e13c6c88d35e311b3ed1459fa08cc5e644325480d8099c77ecd8ca65\
             6307e71382462bc753d8b0ffb135",
        );

        let recv_ik = Sync2KeyPair {
            public_key: recv_ik_pub,
            private_key: recv_ik_priv,
        };
        let recv_ek = Sync2KeyPair {
            public_key: recv_ek_pub,
            private_key: recv_ek_priv,
        };
        let (session, meta_plain) = decrypt_sync2_metadata(
            &metadata_ct,
            &recv_ik.public_key,
            &recv_ik.private_key,
            &recv_ek.private_key,
        )
        .unwrap();
        assert_eq!(
            B64.encode(session.session_id),
            "Q82alftW2oAIxGvIAxB/BtjugK/ukAikPYoU8J7Mfvg="
        );
        assert_eq!(
            String::from_utf8(meta_plain).unwrap(),
            "Teza Sync2 Metadata Vector: Lịch sử hội thoại Zalo!"
        );
        assert_eq!(
            String::from_utf8(decrypt_sync2_message(&session, &msg1_ct).unwrap()).unwrap(),
            "Teza Sync2 Message Vector #1: Tin nhắn năm 2022!"
        );
        assert_eq!(
            String::from_utf8(decrypt_sync2_message(&session, &msg2_ct).unwrap()).unwrap(),
            "Teza Sync2 Message Vector #2: Ảnh & tệp đính kèm!"
        );

        // Synthetic protobuf decode test for Conversation chunks
        let mut conv_item = Vec::new();
        // field 1: conv_id = "g-123"
        conv_item.extend_from_slice(&[0x0a, 5]);
        conv_item.extend_from_slice(b"g-123");
        // field 2: conv_type = 2 (Group)
        conv_item.extend_from_slice(&[0x10, 2]);
        // field 4: last_ts = 1700000000000
        conv_item.push(0x20);
        let mut ts = 1_700_000_000_000u64;
        loop {
            let mut b = (ts & 0x7f) as u8;
            ts >>= 7;
            if ts != 0 {
                b |= 0x80;
            }
            conv_item.push(b);
            if ts == 0 {
                break;
            }
        }
        let mut chunk_bytes = vec![0x08, 0x01, 0x12, conv_item.len() as u8];
        chunk_bytes.extend_from_slice(&conv_item);
        let decoded = decode_sync2_conversation_chunk(&chunk_bytes).unwrap();
        assert_eq!(decoded.platform, 1);
        assert_eq!(decoded.conversations.len(), 1);
        assert_eq!(decoded.conversations[0].conv_id, "g-123");
        assert_eq!(decoded.conversations[0].conv_type, 2);
        assert_eq!(decoded.conversations[0].last_ts, 1_700_000_000_000);
    }

    #[test]
    fn sync2_message_chunk_and_dto_conversion_works() {
        // Build a synthetic Sync2Message with content + quote + attachment
        let msg = Sync2Message {
            sender_id: "global-alice".to_string(),
            client_id: 1_700_000_000_111,
            msg_status: 5,
            msg_type: 22, // File
            timestamp: 1_700_000_000_222,
            global_id: 99887766,
            content: String::new(),
            meta: Some(Sync2MetaData {
                attachs: vec![Sync2Attach {
                    title: "BaoCao_2023.xlsx".to_string(),
                    href: "https://f61-zpg-r.zdn.vn/file/BaoCao_2023.xlsx".to_string(),
                    params: r#"{"fileSize":4096,"checksum":"0123456789abcdef0123456789abcdef"}"#
                        .to_string(),
                    ..Default::default()
                }],
                mentions: vec![Sync2Mention {
                    uid: "global-me".to_string(),
                    pos: 0,
                    len: 4,
                    mention_type: 0,
                }],
                quote: Some(Sync2Quote {
                    owner_id: "global-me".to_string(),
                    from_d: "Tôi".to_string(),
                    global_msg_id: 112233,
                    cli_msg_id: 445566,
                    msg: "Gửi file giúp".to_string(),
                    ts: 1_700_000_000_000,
                    ..Default::default()
                }),
                ttl: 0,
                ..Default::default()
            }),
        };
        let mut g2u = HashMap::new();
        g2u.insert("global-alice".to_string(), "1001".to_string());
        let mut names = HashMap::new();
        names.insert("1001".to_string(), "Alice".to_string());

        let dto = sync2_message_to_dto(&msg, "554433", "9999", Some("global-me"), &g2u, &names)
            .unwrap();
        assert_eq!(dto.msg_id, "99887766");
        assert_eq!(dto.cli_msg_id.as_deref(), Some("1700000000111"));
        assert_eq!(dto.sender_id, "1001");
        assert_eq!(dto.sender_name, "Alice");
        assert_eq!(dto.msg_type, "share.file");
        assert_eq!(dto.attachment_name.as_deref(), Some("BaoCao_2023.xlsx"));
        assert_eq!(dto.text, "BaoCao_2023.xlsx");
        assert_eq!(dto.mentions[0].uid, "9999");
        assert_eq!(dto.quote.as_ref().unwrap().msg_id, "112233");

        let hints = extract_sync2_attach_match_hints(&msg).unwrap();
        assert_eq!(hints.0, Some(4096));
        assert_eq!(hints.1.as_deref(), Some("0123456789abcdef0123456789abcdef"));
    }

    #[test]
    fn sync2_poll_messages_extract_teza_poll_skip_vote_notices_and_downgrade_unstructured_rows() {
        let g2u = HashMap::new();
        let names = HashMap::new();

        // 1. Poll creation with structured `params.pollId` -> `chat.poll` with `teza-poll:{...}`
        let create_msg = Sync2Message {
            sender_id: "1001".to_string(),
            client_id: 1_796_824_717_600,
            msg_type: 26,
            timestamp: 1_796_824_717_600,
            global_id: 8_580_151_920_913,
            content: "Nam tạo cuộc bình chọn mới: Ăn gì trưa nay?".to_string(),
            meta: Some(Sync2MetaData {
                attachs: vec![Sync2Attach {
                    action: "create".to_string(),
                    params: r#"{"pollId":1201542488,"question":"Ăn gì trưa nay?","isAnonymous":false}"#
                        .to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..Default::default()
        };
        let created =
            sync2_message_to_dto(&create_msg, "7824449531222093021", "9999", None, &g2u, &names)
                .unwrap();
        assert_eq!(created.msg_type, "chat.poll");
        assert_eq!(created.text, "Bình chọn: Ăn gì trưa nay?");
        let poll_raw = created
            .attachment_name
            .as_deref()
            .and_then(|s| s.strip_prefix("teza-poll:"))
            .expect("structured teza-poll payload");
        let parsed: crate::chat::PollDto = serde_json::from_str(poll_raw).unwrap();
        assert_eq!(parsed.poll_id, 1_201_542_488);
        assert_eq!(parsed.question, "Ăn gì trưa nay?");

        // 2. Poll vote / update / close activity notices -> skipped (`None`)
        for (act, content) in [
            ("vote", "Lưu Văn Tài tham gia cuộc bình chọn: Đăng ký khóa học"),
            ("update", "Nam đổi lựa chọn trong cuộc bình chọn: Ăn gì trưa nay?"),
            ("close", "Nam khóa bình chọn: Ăn gì trưa nay?"),
            ("", "Vinh Poo tham gia cuộc bình chọn: Đăng ký khóa học"),
        ] {
            let act_msg = Sync2Message {
                sender_id: "1002".to_string(),
                client_id: 1_794_813_714_702,
                msg_type: 26,
                timestamp: 1_794_813_714_702,
                global_id: 8_494_552_441_377,
                content: content.to_string(),
                meta: if act.is_empty() {
                    None
                } else {
                    Some(Sync2MetaData {
                        attachs: vec![Sync2Attach {
                            action: act.to_string(),
                            params: r#"{"pollId":1201542488,"question":"Ăn gì trưa nay?"}"#
                                .to_string(),
                            ..Default::default()
                        }],
                        ..Default::default()
                    })
                },
                ..Default::default()
            };
            assert!(
                sync2_message_to_dto(&act_msg, "7824449531222093021", "9999", None, &g2u, &names)
                    .is_none(),
                "Expected poll activity ({act:?}, {content:?}) to be skipped"
            );
        }

        // 3. Plain phone DB poll creation without `pollId` -> downgraded to `chat.info` (never broken `chat.poll`)
        let plain_create = Sync2Message {
            sender_id: "1003".to_string(),
            client_id: 1_794_804_130_283,
            msg_type: 26,
            timestamp: 1_794_804_130_283,
            global_id: 8_493_995_148_731,
            content: "Chị Quyến Hs tạo cuộc bình chọn mới: Đăng ký tham dự khóa học".to_string(),
            meta: None,
            ..Default::default()
        };
        let downgraded =
            sync2_message_to_dto(&plain_create, "617825324094098649", "9999", None, &g2u, &names)
                .unwrap();
        assert_eq!(downgraded.msg_type, "chat.info");
        assert!(downgraded.attachment_name.is_none());
        assert!(downgraded.text.contains("tạo cuộc bình chọn mới"));
    }

    #[test]
    fn sync2_quote_extracts_attachment_filename_and_photo_thumbnail() {
        let g2u = HashMap::new();
        let names = HashMap::new();

        let file_reply = Sync2Message {
            sender_id: "2001".to_string(),
            client_id: 1_796_100_000_001,
            msg_type: 1,
            timestamp: 1_796_100_000_001,
            global_id: 9_100_000_001,
            content: "Đã nhận file nhé".to_string(),
            meta: Some(Sync2MetaData {
                quote: Some(Sync2Quote {
                    attach: r#"{"title":"HopDong_2026.pdf","href":"https://f10-zpc.zdn.vn/HopDong_2026.pdf"}"#.to_string(),
                    owner_id: "2002".to_string(),
                    from_d: "Hùng".to_string(),
                    global_msg_id: 9_000_000_001,
                    msg: String::new(),
                    cli_msg_type: 46,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let dto = sync2_message_to_dto(&file_reply, "t-sync-q", "9999", None, &g2u, &names).unwrap();
        let q = dto.quote.expect("sync2 file quote");
        assert_eq!(q.msg_id, "9000000001");
        assert_eq!(q.sender_name, "Hùng");
        assert_eq!(q.msg_type.as_deref(), Some("share.file"));
        assert_eq!(q.attachment_name.as_deref(), Some("HopDong_2026.pdf"));
        assert_eq!(q.snippet, "[Tập tin] HopDong_2026.pdf");

        let photo_reply = Sync2Message {
            sender_id: "2001".to_string(),
            client_id: 1_796_100_000_002,
            msg_type: 1,
            timestamp: 1_796_100_000_002,
            global_id: 9_100_000_002,
            content: "Ảnh rõ nét".to_string(),
            meta: Some(Sync2MetaData {
                quote: Some(Sync2Quote {
                    attach: r#"{"thumb":"https://f5-zpg-r.zdn.vn/sync2_thumb.jpg","href":"https://f5-zpg-r.zdn.vn/sync2_full.jpg"}"#.to_string(),
                    owner_id: "2002".to_string(),
                    from_d: "Hùng".to_string(),
                    global_msg_id: 9_000_000_002,
                    msg: String::new(),
                    cli_msg_type: 32,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        let dto2 = sync2_message_to_dto(&photo_reply, "t-sync-q", "9999", None, &g2u, &names).unwrap();
        let q2 = dto2.quote.expect("sync2 photo quote");
        assert_eq!(q2.msg_type.as_deref(), Some("chat.photo"));
        assert_eq!(q2.snippet, "[Hình ảnh]");
        assert_eq!(q2.thumb_url.as_deref(), Some("https://f5-zpg-r.zdn.vn/sync2_thumb.jpg"));
    }
}
