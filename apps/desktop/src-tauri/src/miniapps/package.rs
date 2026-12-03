//! Safe `.teza-app` (ZIP) & local directory packer/unpacker, deterministic FIPS 180-4 SHA-256,
//! RFC 1951 bounded Deflate reader, zip-bomb defense, and symlink / path-traversal guards.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use zalo_core::crypto::constant_time_eq;

use crate::miniapps::manifest::{
    check_allowed_asset_extension, validate_relative_asset_path, ManifestValidationOptions,
    MiniAppManifest,
};

/// Maximum number of regular files allowed inside a `.teza-app` package or local Mini App directory.
pub const MAX_PACKAGE_FILES: usize = 200;
/// Maximum cumulative uncompressed payload across all files (10 MiB).
pub const MAX_PACKAGE_UNCOMPRESSED_BYTES: u64 = 10 * 1024 * 1024;
/// Maximum `.teza-app` compressed archive size accepted from disk/network (12 MiB).
pub const MAX_PACKAGE_ARCHIVE_BYTES: u64 = 12 * 1024 * 1024;
/// Maximum size of any single file inside a package (5 MiB).
pub const MAX_SINGLE_FILE_BYTES: u64 = 5 * 1024 * 1024;
/// Maximum raw ZIP Central Directory entries (including directory entries).
const MAX_ZIP_RAW_ENTRIES: usize = 400;

/// In-memory verified Mini App package contents.
#[derive(Debug, Clone)]
pub struct PackedMiniApp {
    pub manifest: MiniAppManifest,
    /// Lowercase 64-hex SHA-256 digest of the canonical `.teza-app` archive bytes.
    pub sha256: String,
    pub total_uncompressed_bytes: u64,
    pub file_count: usize,
    /// Normalized relative POSIX path -> raw file bytes.
    pub files: BTreeMap<String, Vec<u8>>,
}

/// Metadata returned when packing a draft/directory into a `.teza-app` file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackedMiniAppInfo {
    pub manifest: MiniAppManifest,
    pub sha256: String,
    pub archive_bytes: u64,
    pub total_uncompressed_bytes: u64,
    pub file_count: usize,
    pub output_path: PathBuf,
}

/// Metadata returned when unpacking a `.teza-app` archive to an isolated install directory.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnpackedMiniAppSummary {
    pub manifest: MiniAppManifest,
    pub sha256: String,
    pub total_uncompressed_bytes: u64,
    pub file_count: usize,
    pub dest_dir: PathBuf,
}

// ============================================================================
// Pure Rust FIPS 180-4 SHA-256
// ============================================================================

const SHA256_H0: [u32; 8] = [
    0x6a09_e667,
    0xbb67_ae85,
    0x3c6e_f372,
    0xa54f_f53a,
    0x510e_527f,
    0x9b05_688c,
    0x1f83_d9ab,
    0x5be0_cd19,
];

const SHA256_K: [u32; 64] = [
    0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4,
    0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe,
    0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f,
    0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da, 0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
    0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc,
    0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
    0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070, 0x19a4_c116,
    0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
    0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7,
    0xc671_78f2,
];

/// Streaming FIPS 180-4 SHA-256 hasher.
#[derive(Debug, Clone)]
pub struct Sha256Hasher {
    state: [u32; 8],
    buffer: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

impl Default for Sha256Hasher {
    fn default() -> Self {
        Self::new()
    }
}

impl Sha256Hasher {
    pub fn new() -> Self {
        Self {
            state: SHA256_H0,
            buffer: [0u8; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64) << 3);

        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buffer[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buffer;
                self.compress(&block);
                self.buf_len = 0;
            }
        }

        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }

        if !data.is_empty() {
            self.buffer[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 32] {
        let mut block = [0u8; 64];
        block[..self.buf_len].copy_from_slice(&self.buffer[..self.buf_len]);
        block[self.buf_len] = 0x80;

        if self.buf_len >= 56 {
            self.compress(&block);
            block = [0u8; 64];
        }
        block[56..64].copy_from_slice(&self.total_bits.to_be_bytes());
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256Hasher::new();
    h.update(data);
    h.finalize()
}

pub fn sha256_hex(data: &[u8]) -> String {
    let digest = sha256_bytes(data);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)
        .with_context(|| format!("Không mở được tệp để tính SHA-256: {}", path.display()))?;
    let mut hasher = Sha256Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    Ok(out)
}

/// Validates that `expected` is a 64-char hex digest and matches `actual` in constant time.
pub fn verify_sha256_hex(actual: &str, expected: &str) -> bool {
    let a = actual.trim().to_ascii_lowercase();
    let e = expected.trim().to_ascii_lowercase();
    if a.len() != 64 || e.len() != 64 {
        return false;
    }
    if !a.bytes().all(|b| b.is_ascii_hexdigit()) || !e.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    constant_time_eq(a.as_bytes(), e.as_bytes())
}

// ============================================================================
// Pure Rust IEEE CRC-32 + RFC 1951 Bounded Inflate
// ============================================================================

pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    bit_buf: u64,
    bit_count: u32,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            pos: 0,
            bit_buf: 0,
            bit_count: 0,
        }
    }

    fn ensure_bits(&mut self, needed: u32) -> Result<()> {
        while self.bit_count < needed {
            if self.pos >= self.data.len() {
                bail!("Luồng nén Deflate bị cắt cụt bất ngờ");
            }
            self.bit_buf |= u64::from(self.data[self.pos]) << self.bit_count;
            self.pos += 1;
            self.bit_count += 8;
        }
        Ok(())
    }

    fn read_bits(&mut self, count: u32) -> Result<u32> {
        if count == 0 {
            return Ok(0);
        }
        self.ensure_bits(count)?;
        let val = (self.bit_buf & ((1u64 << count) - 1)) as u32;
        self.bit_buf >>= count;
        self.bit_count -= count;
        Ok(val)
    }

    fn align_to_byte(&mut self) {
        let discard = self.bit_count % 8;
        if discard > 0 {
            self.bit_buf >>= discard;
            self.bit_count -= discard;
        }
    }

    fn read_aligned_u16_le(&mut self) -> Result<u16> {
        self.align_to_byte();
        let lo = self.read_bits(8)? as u16;
        let hi = self.read_bits(8)? as u16;
        Ok(lo | (hi << 8))
    }

    fn read_aligned_bytes(&mut self, len: usize) -> Result<Vec<u8>> {
        self.align_to_byte();
        let mut out = Vec::with_capacity(len);
        while out.len() < len && self.bit_count >= 8 {
            out.push((self.bit_buf & 0xff) as u8);
            self.bit_buf >>= 8;
            self.bit_count -= 8;
        }
        let remaining = len - out.len();
        if remaining > 0 {
            let end = self
                .pos
                .checked_add(remaining)
                .filter(|&e| e <= self.data.len())
                .ok_or_else(|| anyhow!("Khối Deflate không nén bị cắt cụt"))?;
            out.extend_from_slice(&self.data[self.pos..end]);
            self.pos = end;
        }
        Ok(out)
    }
}

struct CanonicalHuffman {
    max_bits: u32,
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl CanonicalHuffman {
    fn from_lengths(lengths: &[u8]) -> Result<Self> {
        let mut counts = [0u16; 16];
        let mut max_bits = 0u32;
        for &len in lengths {
            if len > 15 {
                bail!("Độ dài mã Huffman vượt quá 15 bit");
            }
            if len > 0 {
                counts[len as usize] = counts[len as usize]
                    .checked_add(1)
                    .ok_or_else(|| anyhow!("Tràn bảng Huffman"))?;
                if u32::from(len) > max_bits {
                    max_bits = u32::from(len);
                }
            }
        }
        if max_bits == 0 {
            return Ok(Self {
                max_bits: 0,
                counts,
                symbols: Vec::new(),
            });
        }

        // Check for oversubscribed Huffman tree.
        let mut left: i32 = 1;
        for &count in counts.iter().take(max_bits as usize + 1).skip(1) {
            left = (left << 1) - i32::from(count);
            if left < 0 {
                bail!("Bảng mã Huffman bị quá tải (corrupt deflate stream)");
            }
        }

        let mut offsets = [0usize; 16];
        let mut total = 0usize;
        for bits in 1..=15 {
            offsets[bits] = total;
            total += counts[bits] as usize;
        }

        let mut symbols = vec![0u16; total];
        for (sym, &len) in lengths.iter().enumerate() {
            if len > 0 {
                let idx = offsets[len as usize];
                symbols[idx] = sym as u16;
                offsets[len as usize] += 1;
            }
        }

        Ok(Self {
            max_bits,
            counts,
            symbols,
        })
    }

    fn decode(&self, reader: &mut BitReader<'_>) -> Result<u16> {
        if self.max_bits == 0 {
            bail!("Không thể giải mã từ bảng Huffman rỗng");
        }
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: usize = 0;
        for len in 1..=self.max_bits as usize {
            code |= reader.read_bits(1)? as i32;
            let count = i32::from(self.counts[len]);
            if code - count < first {
                return Ok(self.symbols[index + (code - first) as usize]);
            }
            index += count as usize;
            first = (first + count) << 1;
            code <<= 1;
        }
        bail!("Mã Huffman không hợp lệ trong luồng Deflate")
    }
}

/// Decompresses a raw RFC 1951 Deflate stream while enforcing an immediate ceiling `max_out`.
pub fn inflate_raw_bounded(src: &[u8], max_out: usize) -> Result<Vec<u8>> {
    const LENGTH_BASE: [usize; 29] = [
        3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
        131, 163, 195, 227, 258,
    ];
    const LENGTH_EXTRA: [u32; 29] = [
        0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
    ];
    const DIST_BASE: [usize; 30] = [
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
        2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ];
    const DIST_EXTRA: [u32; 30] = [
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12,
        13, 13,
    ];
    const CODE_LEN_ORDER: [usize; 19] = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ];

    let mut reader = BitReader::new(src);
    let mut out = Vec::new();

    loop {
        let bfinal = reader.read_bits(1)?;
        let btype = reader.read_bits(2)?;

        match btype {
            0 => {
                // Stored uncompressed block
                let len = reader.read_aligned_u16_le()?;
                let nlen = reader.read_aligned_u16_le()?;
                if len != !nlen {
                    bail!("Khối Deflate không nén có checksum LEN/NLEN không khớp");
                }
                let block_len = usize::from(len);
                if out.len().saturating_add(block_len) > max_out {
                    bail!("Gói vượt quá giới hạn dung lượng giải nén tối đa (bảo vệ zip-bomb)");
                }
                let bytes = reader.read_aligned_bytes(block_len)?;
                out.extend_from_slice(&bytes);
            }
            1 | 2 => {
                let (litlen_tree, dist_tree) = if btype == 1 {
                    let mut lit_lens = [0u8; 288];
                    for v in &mut lit_lens[0..=143] {
                        *v = 8;
                    }
                    for v in &mut lit_lens[144..=255] {
                        *v = 9;
                    }
                    for v in &mut lit_lens[256..=279] {
                        *v = 7;
                    }
                    for v in &mut lit_lens[280..=287] {
                        *v = 8;
                    }
                    let dist_lens = [5u8; 32];
                    (
                        CanonicalHuffman::from_lengths(&lit_lens)?,
                        CanonicalHuffman::from_lengths(&dist_lens)?,
                    )
                } else {
                    let hlit = reader.read_bits(5)? as usize + 257;
                    let hdist = reader.read_bits(5)? as usize + 1;
                    let hclen = reader.read_bits(4)? as usize + 4;
                    if hlit > 286 || hdist > 30 {
                        bail!("Header Huffman động trong Deflate vượt quá phạm vi chuẩn");
                    }
                    let mut code_lens = [0u8; 19];
                    for &slot in CODE_LEN_ORDER.iter().take(hclen) {
                        code_lens[slot] = reader.read_bits(3)? as u8;
                    }
                    let code_tree = CanonicalHuffman::from_lengths(&code_lens)?;

                    let total_codes = hlit + hdist;
                    let mut lengths = Vec::with_capacity(total_codes);
                    while lengths.len() < total_codes {
                        let sym = code_tree.decode(&mut reader)?;
                        match sym {
                            0..=15 => lengths.push(sym as u8),
                            16 => {
                                let prev = *lengths
                                    .last()
                                    .ok_or_else(|| anyhow!("Mã lặp 16 ở đầu bảng Deflate"))?;
                                let repeat = reader.read_bits(2)? as usize + 3;
                                if lengths.len() + repeat > total_codes {
                                    bail!("Mã lặp 16 vượt quá tổng độ dài bảng Huffman");
                                }
                                lengths.resize(lengths.len() + repeat, prev);
                            }
                            17 => {
                                let repeat = reader.read_bits(3)? as usize + 3;
                                if lengths.len() + repeat > total_codes {
                                    bail!("Mã lặp 17 vượt quá tổng độ dài bảng Huffman");
                                }
                                lengths.resize(lengths.len() + repeat, 0);
                            }
                            18 => {
                                let repeat = reader.read_bits(7)? as usize + 11;
                                if lengths.len() + repeat > total_codes {
                                    bail!("Mã lặp 18 vượt quá tổng độ dài bảng Huffman");
                                }
                                lengths.resize(lengths.len() + repeat, 0);
                            }
                            _ => bail!("Ký hiệu độ dài mã Huffman không hợp lệ: {sym}"),
                        }
                    }
                    (
                        CanonicalHuffman::from_lengths(&lengths[..hlit])?,
                        CanonicalHuffman::from_lengths(&lengths[hlit..])?,
                    )
                };

                loop {
                    let sym = litlen_tree.decode(&mut reader)?;
                    if sym < 256 {
                        if out.len() >= max_out {
                            bail!(
                                "Gói vượt quá giới hạn dung lượng giải nén tối đa (bảo vệ zip-bomb)"
                            );
                        }
                        out.push(sym as u8);
                    } else if sym == 256 {
                        break;
                    } else {
                        let len_idx = usize::from(sym - 257);
                        if len_idx >= LENGTH_BASE.len() {
                            bail!("Mã độ dài LZ77 không hợp lệ: {sym}");
                        }
                        let length = LENGTH_BASE[len_idx]
                            + reader.read_bits(LENGTH_EXTRA[len_idx])? as usize;
                        let dist_sym = dist_tree.decode(&mut reader)? as usize;
                        if dist_sym >= DIST_BASE.len() {
                            bail!("Mã khoảng cách LZ77 không hợp lệ: {dist_sym}");
                        }
                        let distance =
                            DIST_BASE[dist_sym] + reader.read_bits(DIST_EXTRA[dist_sym])? as usize;
                        if distance == 0 || distance > out.len() {
                            bail!("Khoảng cách tham chiếu ngược LZ77 vượt quá dữ liệu đã giải nén");
                        }
                        if out.len().saturating_add(length) > max_out {
                            bail!(
                                "Gói vượt quá giới hạn dung lượng giải nén tối đa (bảo vệ zip-bomb)"
                            );
                        }
                        for _ in 0..length {
                            let b = out[out.len() - distance];
                            out.push(b);
                        }
                    }
                }
            }
            _ => bail!("Kiểu khối Deflate không hợp lệ (BTYPE=3)"),
        }

        if bfinal != 0 {
            break;
        }
    }

    Ok(out)
}

// ============================================================================
// ZIP Archive Reader & Writer (`.teza-app`)
// ============================================================================

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let s = buf.get(off..off + 2)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let s = buf.get(off..off + 4)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn is_zip_symlink_entry(version_made_by: u16, external_attr: u32) -> bool {
    let host_os = version_made_by >> 8;
    // Unix (3) or macOS/Darwin (19): top 16 bits hold POSIX st_mode.
    if host_os == 3 || host_os == 19 {
        let mode = (external_attr >> 16) & 0o170_000;
        if mode == 0o120_000 {
            return true;
        }
    }
    false
}

/// Validates and parses a `.teza-app` / `.zip` archive in memory with full security guards.
pub fn parse_teza_app_zip_bytes(zip_bytes: &[u8]) -> Result<PackedMiniApp> {
    parse_teza_app_zip_bytes_with_options(zip_bytes, ManifestValidationOptions::default())
}

pub fn parse_teza_app_zip_bytes_with_options(
    zip_bytes: &[u8],
    options: ManifestValidationOptions,
) -> Result<PackedMiniApp> {
    const EOCD_SIG: [u8; 4] = [0x50, 0x4B, 0x05, 0x06];
    const CD_SIG: [u8; 4] = [0x50, 0x4B, 0x01, 0x02];
    const LFH_SIG: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];

    if zip_bytes.len() < 22 {
        bail!("Gói .teza-app quá ngắn hoặc không phải tệp ZIP hợp lệ");
    }
    if (zip_bytes.len() as u64) > MAX_PACKAGE_ARCHIVE_BYTES {
        bail!(
            "Gói .teza-app vượt quá dung lượng nén tối đa {} MiB",
            MAX_PACKAGE_ARCHIVE_BYTES / (1024 * 1024)
        );
    }

    let search_start = zip_bytes.len().saturating_sub(22 + 65_535);
    let mut eocd_pos = None;
    for pos in (search_start..=zip_bytes.len() - 22).rev() {
        if zip_bytes[pos..pos + 4] == EOCD_SIG {
            let comment_len = read_u16_le(zip_bytes, pos + 20).unwrap_or(0) as usize;
            if pos + 22 + comment_len == zip_bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
    }
    let eocd = eocd_pos.context("Không tìm thấy phần kết thúc ZIP (EOCD) hợp lệ")?;
    let disk_num = read_u16_le(zip_bytes, eocd + 4).unwrap_or(0);
    let cd_disk = read_u16_le(zip_bytes, eocd + 6).unwrap_or(0);
    if disk_num != 0 || cd_disk != 0 {
        bail!("Không hỗ trợ tệp ZIP chia nhiều tập đĩa (multi-disk)");
    }

    let total_entries = read_u16_le(zip_bytes, eocd + 10).context("Thiếu số mục trong ZIP")? as usize;
    if total_entries == 0 {
        bail!("Gói .teza-app rỗng");
    }
    if total_entries > MAX_ZIP_RAW_ENTRIES {
        bail!(
            "Gói .teza-app chứa quá nhiều mục ({total_entries} > {MAX_ZIP_RAW_ENTRIES})"
        );
    }

    let cd_size = read_u32_le(zip_bytes, eocd + 12).context("Thiếu kích thước Central Directory")? as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16).context("Thiếu vị trí Central Directory")? as usize;
    let cd_end = cd_offset
        .checked_add(cd_size)
        .filter(|&end| end <= eocd)
        .context("Central Directory vượt quá giới hạn tệp ZIP")?;

    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut lower_paths: HashSet<String> = HashSet::new();
    let mut total_uncompressed: u64 = 0;
    let mut cursor = cd_offset;

    for _ in 0..total_entries {
        if cursor + 46 > cd_end || zip_bytes[cursor..cursor + 4] != CD_SIG {
            bail!("Cấu trúc Central Directory của gói .teza-app không hợp lệ");
        }
        let version_made_by = read_u16_le(zip_bytes, cursor + 4).unwrap_or(0);
        let flags = read_u16_le(zip_bytes, cursor + 8).unwrap_or(0);
        let method = read_u16_le(zip_bytes, cursor + 10).unwrap_or(u16::MAX);
        let expected_crc = read_u32_le(zip_bytes, cursor + 16).unwrap_or(0);
        let compressed_size = read_u32_le(zip_bytes, cursor + 20).unwrap_or(0) as usize;
        let declared_uncompressed = read_u32_le(zip_bytes, cursor + 24).unwrap_or(0) as u64;
        let name_len = read_u16_le(zip_bytes, cursor + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(zip_bytes, cursor + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(zip_bytes, cursor + 32).unwrap_or(0) as usize;
        let external_attr = read_u32_le(zip_bytes, cursor + 38).unwrap_or(0);
        let lfh_offset = read_u32_le(zip_bytes, cursor + 42).unwrap_or(0) as usize;

        let name_start = cursor + 46;
        let name_end = name_start
            .checked_add(name_len)
            .filter(|&end| end <= cd_end)
            .context("Tên mục trong ZIP bị cắt cụt")?;
        let raw_name = std::str::from_utf8(&zip_bytes[name_start..name_end])
            .context("Tên tệp trong gói .teza-app không phải UTF-8 hợp lệ")?;

        cursor = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .filter(|&end| end <= cd_end)
            .context("Mục Central Directory vượt quá ranh giới")?;

        if flags & 0x0001 != 0 {
            bail!("Không hỗ trợ gói .teza-app có mã hóa mật khẩu: '{raw_name}'");
        }
        if is_zip_symlink_entry(version_made_by, external_attr) {
            bail!("Từ chối symlink bên trong gói .teza-app: '{raw_name}'");
        }

        // Directory entry (trailing '/'): validate its path safety, then skip creating empty files.
        if raw_name.ends_with('/') {
            let trimmed_dir = raw_name.trim_end_matches('/');
            if !trimmed_dir.is_empty() {
                validate_relative_asset_path(trimmed_dir)
                    .with_context(|| format!("Thư mục không an toàn trong gói: '{raw_name}'"))?;
            }
            continue;
        }

        let norm_path = validate_relative_asset_path(raw_name)
            .with_context(|| format!("Đường dẫn tệp không an toàn trong gói: '{raw_name}'"))?;
        check_allowed_asset_extension(&norm_path)?;

        if files.len() >= MAX_PACKAGE_FILES {
            bail!("Gói .teza-app vượt quá giới hạn tối đa {MAX_PACKAGE_FILES} tệp");
        }

        let lower_key = norm_path.to_ascii_lowercase();
        if !lower_paths.insert(lower_key) {
            bail!("Gói .teza-app chứa đường dẫn trùng lặp (không phân biệt hoa thường): '{norm_path}'");
        }

        if declared_uncompressed > MAX_SINGLE_FILE_BYTES {
            bail!(
                "Tệp '{norm_path}' vượt quá giới hạn tối đa {} MiB mỗi tệp",
                MAX_SINGLE_FILE_BYTES / (1024 * 1024)
            );
        }

        let remaining_budget =
            MAX_PACKAGE_UNCOMPRESSED_BYTES.saturating_sub(total_uncompressed);
        if declared_uncompressed > remaining_budget {
            bail!(
                "Tổng dung lượng giải nén gói .teza-app vượt quá {} MiB (bảo vệ zip-bomb)",
                MAX_PACKAGE_UNCOMPRESSED_BYTES / (1024 * 1024)
            );
        }

        if lfh_offset + 30 > zip_bytes.len() || zip_bytes[lfh_offset..lfh_offset + 4] != LFH_SIG {
            bail!("Local File Header của '{norm_path}' không hợp lệ");
        }
        let lfh_name_len = read_u16_le(zip_bytes, lfh_offset + 26).unwrap_or(0) as usize;
        let lfh_extra_len = read_u16_le(zip_bytes, lfh_offset + 28).unwrap_or(0) as usize;
        let data_start = lfh_offset
            .checked_add(30)
            .and_then(|v| v.checked_add(lfh_name_len))
            .and_then(|v| v.checked_add(lfh_extra_len))
            .context("Vị trí dữ liệu trong Local File Header tràn bộ nhớ")?;
        let data_end = data_start
            .checked_add(compressed_size)
            .filter(|&end| end <= zip_bytes.len())
            .context("Dữ liệu nén của tệp trong gói .teza-app bị cắt cụt")?;
        let compressed_slice = &zip_bytes[data_start..data_end];

        let max_for_this_file =
            usize::try_from(remaining_budget.min(MAX_SINGLE_FILE_BYTES)).unwrap_or(0);
        let content = match method {
            0 => {
                if compressed_slice.len() > max_for_this_file {
                    bail!(
                        "Tệp '{norm_path}' vượt quá giới hạn dung lượng giải nén (bảo vệ zip-bomb)"
                    );
                }
                compressed_slice.to_vec()
            }
            8 => inflate_raw_bounded(compressed_slice, max_for_this_file)
                .with_context(|| format!("Lỗi giải nén tệp '{norm_path}'"))?,
            other => bail!("Phương thức nén ZIP ({other}) không được hỗ trợ cho '{norm_path}'"),
        };

        let actual_crc = crc32_ieee(&content);
        if actual_crc != expected_crc {
            bail!(
                "Sai mã kiểm tra CRC-32 cho tệp '{norm_path}' (mong đợi {expected_crc:#010x}, thực tế {actual_crc:#010x})"
            );
        }
        if (content.len() as u64) != declared_uncompressed {
            bail!(
                "Kích thước thực tế của '{norm_path}' ({}) không khớp header ZIP ({})",
                content.len(),
                declared_uncompressed
            );
        }

        total_uncompressed = total_uncompressed
            .checked_add(content.len() as u64)
            .ok_or_else(|| anyhow!("Tràn bộ đếm dung lượng giải nén"))?;
        if total_uncompressed > MAX_PACKAGE_UNCOMPRESSED_BYTES {
            bail!(
                "Tổng dung lượng giải nén vượt quá {} MiB",
                MAX_PACKAGE_UNCOMPRESSED_BYTES / (1024 * 1024)
            );
        }

        files.insert(norm_path, content);
    }

    let manifest = validate_package_file_map(&files, options)?;
    let sha256 = sha256_hex(zip_bytes);
    let file_count = files.len();

    Ok(PackedMiniApp {
        manifest,
        sha256,
        total_uncompressed_bytes: total_uncompressed,
        file_count,
        files,
    })
}

/// Validates a canonical file map (`manifest.json`, `entry`, `icon`, limits) and returns the manifest.
pub fn validate_package_file_map(
    files: &BTreeMap<String, Vec<u8>>,
    options: ManifestValidationOptions,
) -> Result<MiniAppManifest> {
    if files.is_empty() {
        bail!("Gói Mini App không chứa tệp nào");
    }
    if files.len() > MAX_PACKAGE_FILES {
        bail!("Gói Mini App vượt quá tối đa {MAX_PACKAGE_FILES} tệp");
    }

    let mut total_bytes: u64 = 0;
    let mut lower_seen = HashSet::new();
    for (path, bytes) in files {
        let norm = validate_relative_asset_path(path)?;
        if norm != *path {
            bail!("Đường dẫn tệp chưa được chuẩn hóa: '{path}'");
        }
        check_allowed_asset_extension(&norm)?;
        if !lower_seen.insert(path.to_ascii_lowercase()) {
            bail!("Trùng đường dẫn tệp (không phân biệt hoa thường): '{path}'");
        }
        if (bytes.len() as u64) > MAX_SINGLE_FILE_BYTES {
            bail!("Tệp '{path}' vượt quá giới hạn đơn tệp");
        }
        total_bytes = total_bytes
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| anyhow!("Tràn bộ đếm dung lượng gói"))?;
    }
    if total_bytes > MAX_PACKAGE_UNCOMPRESSED_BYTES {
        bail!(
            "Tổng dung lượng gói vượt quá {} MiB",
            MAX_PACKAGE_UNCOMPRESSED_BYTES / (1024 * 1024)
        );
    }

    let manifest_bytes = files
        .get("manifest.json")
        .ok_or_else(|| anyhow!("Thiếu tệp manifest.json ở thư mục gốc của Mini App"))?;
    let manifest_str = std::str::from_utf8(manifest_bytes)
        .context("manifest.json không phải văn bản UTF-8 hợp lệ")?;
    let manifest = MiniAppManifest::parse_and_validate_with_options(manifest_str, options)?;

    let entry = manifest.normalized_entry()?;
    if !files.contains_key(&entry) {
        bail!("Thiếu tệp điểm vào (entry) đã khai báo trong manifest.json: '{entry}'");
    }
    if let Some(icon) = manifest.normalized_icon()? {
        if !files.contains_key(&icon) {
            bail!("Thiếu tệp biểu tượng (icon) đã khai báo trong manifest.json: '{icon}'");
        }
    }

    Ok(manifest)
}

/// Deterministically builds a standard `.teza-app` (ZIP, method 0 STORED, UTF-8 names) byte vector.
///
/// Using deterministic sorted entry order and a fixed DOS timestamp guarantees identical inputs
/// always yield the exact same `SHA-256` digest across machines and runs.
pub fn build_teza_app_zip_bytes(files: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    build_teza_app_zip_bytes_with_options(files, ManifestValidationOptions::default())
}

/// Deterministically writes a standard ZIP archive (method 0 STORED, UTF-8 names, fixed DOS timestamp)
/// from an ordered sequence of `(relative_posix_path, raw_bytes)` entries.
pub fn build_stored_zip_bytes<'a, I>(entries: I) -> Result<Vec<u8>>
where
    I: IntoIterator<Item = (&'a str, &'a [u8])>,
{
    let mut out = Vec::new();
    let mut central_dir = Vec::new();
    let mut entry_count_usize: usize = 0;

    // Fixed DOS date/time: 1980-01-01 00:00:00 for 100% deterministic SHA-256.
    const DOS_TIME: u16 = 0;
    const DOS_DATE: u16 = 0x0021;
    const UTF8_FLAG: u16 = 0x0800;

    for (path, content) in entries {
        let name_bytes = path.as_bytes();
        let name_len = u16::try_from(name_bytes.len())
            .map_err(|_| anyhow!("Tên tệp quá dài cho ZIP header: '{path}'"))?;
        let data_len = u32::try_from(content.len())
            .map_err(|_| anyhow!("Kích thước tệp vượt quá ZIP32: '{path}'"))?;
        let crc = crc32_ieee(content);
        let lfh_offset = u32::try_from(out.len())
            .map_err(|_| anyhow!("Vị trí Local File Header vượt quá ZIP32"))?;

        // Local File Header (30 bytes + filename)
        out.extend_from_slice(&[0x50, 0x4B, 0x03, 0x04]);
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed: 2.0
        out.extend_from_slice(&UTF8_FLAG.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // method: 0 (STORED)
        out.extend_from_slice(&DOS_TIME.to_le_bytes());
        out.extend_from_slice(&DOS_DATE.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(content);

        // Central Directory Header (46 bytes + filename)
        central_dir.extend_from_slice(&[0x50, 0x4B, 0x01, 0x02]);
        central_dir.extend_from_slice(&((3u16 << 8) | 20u16).to_le_bytes()); // Unix + 2.0
        central_dir.extend_from_slice(&20u16.to_le_bytes());
        central_dir.extend_from_slice(&UTF8_FLAG.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // method: 0
        central_dir.extend_from_slice(&DOS_TIME.to_le_bytes());
        central_dir.extend_from_slice(&DOS_DATE.to_le_bytes());
        central_dir.extend_from_slice(&crc.to_le_bytes());
        central_dir.extend_from_slice(&data_len.to_le_bytes());
        central_dir.extend_from_slice(&data_len.to_le_bytes());
        central_dir.extend_from_slice(&name_len.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        // Regular file 0o100644 in upper 16 bits
        central_dir.extend_from_slice(&((0o100_644u32) << 16).to_le_bytes());
        central_dir.extend_from_slice(&lfh_offset.to_le_bytes());
        central_dir.extend_from_slice(name_bytes);
        entry_count_usize += 1;
    }

    let cd_offset = u32::try_from(out.len())
        .map_err(|_| anyhow!("Vị trí Central Directory vượt quá ZIP32"))?;
    let cd_size = u32::try_from(central_dir.len())
        .map_err(|_| anyhow!("Kích thước Central Directory vượt quá ZIP32"))?;
    let entry_count = u16::try_from(entry_count_usize)
        .map_err(|_| anyhow!("Số lượng tệp vượt quá ZIP32"))?;

    out.extend_from_slice(&central_dir);

    // End of Central Directory Record (22 bytes)
    out.extend_from_slice(&[0x50, 0x4B, 0x05, 0x06]);
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // start disk
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&entry_count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len

    Ok(out)
}

pub fn build_teza_app_zip_bytes_with_options(
    files: &BTreeMap<String, Vec<u8>>,
    options: ManifestValidationOptions,
) -> Result<Vec<u8>> {
    validate_package_file_map(files, options)?;
    build_stored_zip_bytes(files.iter().map(|(k, v)| (k.as_str(), v.as_slice())))
}

/// Recursively reads a local Mini App directory (rejecting all symlinks & enforcing caps),
/// validates `manifest.json`, and returns both the parsed package and canonical `.teza-app` bytes.
pub fn load_miniapp_from_dir(dir: &Path) -> Result<(PackedMiniApp, Vec<u8>)> {
    load_miniapp_from_dir_with_options(dir, ManifestValidationOptions::default())
}

pub fn load_miniapp_from_dir_with_options(
    dir: &Path,
    options: ManifestValidationOptions,
) -> Result<(PackedMiniApp, Vec<u8>)> {
    let root_meta = fs::symlink_metadata(dir)
        .with_context(|| format!("Không truy cập được thư mục Mini App: {}", dir.display()))?;
    if root_meta.file_type().is_symlink() {
        bail!("Từ chối thư mục Mini App là symlink: {}", dir.display());
    }
    if !root_meta.is_dir() {
        bail!("Đường dẫn không phải thư mục: {}", dir.display());
    }

    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut lower_paths: HashSet<String> = HashSet::new();
    let mut total_bytes: u64 = 0;

    collect_dir_files_recursive(
        dir,
        dir,
        &mut files,
        &mut lower_paths,
        &mut total_bytes,
    )?;

    let manifest = validate_package_file_map(&files, options)?;
    let archive_bytes = build_teza_app_zip_bytes_with_options(&files, options)?;
    let sha256 = sha256_hex(&archive_bytes);
    let file_count = files.len();

    Ok((
        PackedMiniApp {
            manifest,
            sha256,
            total_uncompressed_bytes: total_bytes,
            file_count,
            files,
        },
        archive_bytes,
    ))
}

fn collect_dir_files_recursive(
    root: &Path,
    current: &Path,
    files: &mut BTreeMap<String, Vec<u8>>,
    lower_paths: &mut HashSet<String>,
    total_bytes: &mut u64,
) -> Result<()> {
    let mut entries: Vec<fs::DirEntry> = fs::read_dir(current)
        .with_context(|| format!("Không đọc được thư mục: {}", current.display()))?
        .collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .with_context(|| format!("Không đọc được metadata: {}", path.display()))?;
        if meta.file_type().is_symlink() {
            bail!("Từ chối symlink trong thư mục Mini App: {}", path.display());
        }

        let rel = path
            .strip_prefix(root)
            .map_err(|_| anyhow!("Đường dẫn vượt ra ngoài thư mục gốc Mini App"))?;
        let rel_posix = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");

        if meta.is_dir() {
            validate_relative_asset_path(&rel_posix)?;
            collect_dir_files_recursive(root, &path, files, lower_paths, total_bytes)?;
            continue;
        }
        if !meta.is_file() {
            bail!("Từ chối tệp đặc biệt trong Mini App: {}", path.display());
        }

        let norm = validate_relative_asset_path(&rel_posix)?;
        if files.len() >= MAX_PACKAGE_FILES {
            bail!("Thư mục Mini App vượt quá tối đa {MAX_PACKAGE_FILES} tệp");
        }
        if !lower_paths.insert(norm.to_ascii_lowercase()) {
            bail!("Trùng tên tệp không phân biệt hoa thường: '{norm}'");
        }

        let file_len = meta.len();
        if file_len > MAX_SINGLE_FILE_BYTES {
            bail!(
                "Tệp '{norm}' vượt quá giới hạn {} MiB",
                MAX_SINGLE_FILE_BYTES / (1024 * 1024)
            );
        }
        let next_total = total_bytes
            .checked_add(file_len)
            .ok_or_else(|| anyhow!("Tràn bộ đếm dung lượng"))?;
        if next_total > MAX_PACKAGE_UNCOMPRESSED_BYTES {
            bail!(
                "Tổng dung lượng Mini App vượt quá {} MiB",
                MAX_PACKAGE_UNCOMPRESSED_BYTES / (1024 * 1024)
            );
        }

        let bytes = fs::read(&path)
            .with_context(|| format!("Không đọc được tệp '{}'", path.display()))?;
        if (bytes.len() as u64) > MAX_SINGLE_FILE_BYTES
            || total_bytes.saturating_add(bytes.len() as u64) > MAX_PACKAGE_UNCOMPRESSED_BYTES
        {
            bail!("Dung lượng tệp '{norm}' thay đổi vượt quá giới hạn an toàn");
        }
        *total_bytes += bytes.len() as u64;
        files.insert(norm, bytes);
    }

    Ok(())
}

/// Packs a local Mini App draft directory into a deterministic `.teza-app` ZIP file atomically.
pub fn pack_draft_to_teza_app(draft_dir: &Path, out_path: &Path) -> Result<PackedMiniAppInfo> {
    let (packed, archive_bytes) = load_miniapp_from_dir(draft_dir)?;

    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).with_context(|| {
                format!("Không tạo được thư mục chứa gói đầu ra: {}", parent.display())
            })?;
        }
    }

    let tmp_path = out_path.with_extension("teza-app.tmp");
    {
        let mut f = File::create(&tmp_path)
            .with_context(|| format!("Không tạo được tệp tạm: {}", tmp_path.display()))?;
        f.write_all(&archive_bytes)?;
        f.sync_all()?;
    }
    if out_path.exists() {
        let _ = fs::remove_file(out_path);
    }
    fs::rename(&tmp_path, out_path).with_context(|| {
        format!(
            "Không thể di chuyển gói tạm sang đích {}",
            out_path.display()
        )
    })?;

    Ok(PackedMiniAppInfo {
        manifest: packed.manifest,
        sha256: packed.sha256,
        archive_bytes: archive_bytes.len() as u64,
        total_uncompressed_bytes: packed.total_uncompressed_bytes,
        file_count: packed.file_count,
        output_path: out_path.to_path_buf(),
    })
}

/// Loads either a `.teza-app`/`.zip` archive OR a local directory into a verified `PackedMiniApp`
/// plus canonical `.teza-app` archive bytes.
pub fn load_local_miniapp_package(source_path: &Path) -> Result<(PackedMiniApp, Vec<u8>)> {
    let meta = fs::symlink_metadata(source_path)
        .with_context(|| format!("Không tìm thấy nguồn Mini App: {}", source_path.display()))?;
    if meta.file_type().is_symlink() {
        bail!("Từ chối nạp Mini App qua symlink: {}", source_path.display());
    }
    if meta.is_dir() {
        return load_miniapp_from_dir(source_path);
    }
    if !meta.is_file() {
        bail!("Nguồn Mini App phải là tệp .teza-app/.zip hoặc thư mục");
    }
    if meta.len() > MAX_PACKAGE_ARCHIVE_BYTES {
        bail!(
            "Tệp gói Mini App vượt quá {} MiB",
            MAX_PACKAGE_ARCHIVE_BYTES / (1024 * 1024)
        );
    }
    let bytes = fs::read(source_path)
        .with_context(|| format!("Không đọc được gói Mini App: {}", source_path.display()))?;
    let packed = parse_teza_app_zip_bytes(&bytes)?;
    Ok((packed, bytes))
}

/// Safely unpacks a `.teza-app` archive into `dest_dir`, verifying `expected_sha256` if provided.
pub fn unpack_teza_app_to_dir(
    archive_path: &Path,
    dest_dir: &Path,
    expected_sha256: Option<&str>,
) -> Result<UnpackedMiniAppSummary> {
    let meta = fs::symlink_metadata(archive_path)
        .with_context(|| format!("Không tìm thấy tệp gói: {}", archive_path.display()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        bail!("Đường dẫn gói .teza-app không hợp lệ: {}", archive_path.display());
    }
    if meta.len() > MAX_PACKAGE_ARCHIVE_BYTES {
        bail!(
            "Gói .teza-app vượt quá giới hạn {} MiB",
            MAX_PACKAGE_ARCHIVE_BYTES / (1024 * 1024)
        );
    }

    let archive_bytes = fs::read(archive_path)?;
    unpack_teza_app_bytes_to_dir(&archive_bytes, dest_dir, expected_sha256)
}

/// Safely unpacks in-memory `.teza-app` archive bytes into `dest_dir`.
pub fn unpack_teza_app_bytes_to_dir(
    archive_bytes: &[u8],
    dest_dir: &Path,
    expected_sha256: Option<&str>,
) -> Result<UnpackedMiniAppSummary> {
    let actual_sha = sha256_hex(archive_bytes);
    if let Some(expected) = expected_sha256 {
        if !verify_sha256_hex(&actual_sha, expected) {
            bail!(
                "Mã SHA-256 gói Mini App không khớp (nghi ngờ bị chỉnh sửa sau khi duyệt): mong đợi {}, thực tế {}",
                expected.trim(),
                actual_sha
            );
        }
    }

    let packed = parse_teza_app_zip_bytes(archive_bytes)?;

    if dest_dir.exists() {
        let dest_meta = fs::symlink_metadata(dest_dir)?;
        if dest_meta.file_type().is_symlink() {
            bail!("Thư mục đích giải nén là symlink không an toàn");
        }
        fs::remove_dir_all(dest_dir)?;
    }
    fs::create_dir_all(dest_dir)?;

    for (rel_path, content) in &packed.files {
        let norm = validate_relative_asset_path(rel_path)?;
        let mut target = dest_dir.to_path_buf();
        for seg in norm.split('/') {
            target.push(seg);
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut f = File::create(&target)?;
        f.write_all(content)?;
    }

    Ok(UnpackedMiniAppSummary {
        manifest: packed.manifest,
        sha256: packed.sha256,
        total_uncompressed_bytes: packed.total_uncompressed_bytes,
        file_count: packed.file_count,
        dest_dir: dest_dir.to_path_buf(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let mut dir = std::env::temp_dir();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        dir.push(format!("teza-miniapp-pkg-{label}-{}-{nanos}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn minimal_files() -> BTreeMap<String, Vec<u8>> {
        let mut map = BTreeMap::new();
        map.insert(
            "manifest.json".into(),
            br#"{
                "schemaVersion": 1,
                "id": "vn.teza.sample",
                "name": "Sample App",
                "version": "1.0.0",
                "scope": "personal",
                "placements": ["side-panel"],
                "entry": "index.html",
                "icon": "icon.svg",
                "permissions": ["theme:read"]
            }"#
            .to_vec(),
        );
        map.insert("index.html".into(), b"<!doctype html><html><body>Hi</body></html>".to_vec());
        map.insert("icon.svg".into(), b"<svg xmlns='http://www.w3.org/2000/svg'/>".to_vec());
        map
    }

    type RawZipEntry<'a> = (&'a str, u16, u32, u16, &'a [u8], u32, u32);

    /// Craft a raw ZIP entry with arbitrary entry name, method, external attributes, and payload.
    fn craft_raw_zip(entries: &[RawZipEntry<'_>]) -> Vec<u8> {
        // tuple: (name, method, external_attr, version_made_by, payload, crc, declared_uncompressed)
        let mut out = Vec::new();
        let mut cd = Vec::new();
        for &(name, method, ext_attr, vmb, payload, crc, uncomp_len) in entries {
            let name_b = name.as_bytes();
            let lfh_off = out.len() as u32;
            out.extend_from_slice(&[0x50, 0x4B, 0x03, 0x04]);
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0x0800u16.to_le_bytes());
            out.extend_from_slice(&method.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0x0021u16.to_le_bytes());
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&uncomp_len.to_le_bytes());
            out.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name_b);
            out.extend_from_slice(payload);

            cd.extend_from_slice(&[0x50, 0x4B, 0x01, 0x02]);
            cd.extend_from_slice(&vmb.to_le_bytes());
            cd.extend_from_slice(&20u16.to_le_bytes());
            cd.extend_from_slice(&0x0800u16.to_le_bytes());
            cd.extend_from_slice(&method.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0x0021u16.to_le_bytes());
            cd.extend_from_slice(&crc.to_le_bytes());
            cd.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            cd.extend_from_slice(&uncomp_len.to_le_bytes());
            cd.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&ext_attr.to_le_bytes());
            cd.extend_from_slice(&lfh_off.to_le_bytes());
            cd.extend_from_slice(name_b);
        }
        let cd_off = out.len() as u32;
        let cd_len = cd.len() as u32;
        let count = entries.len() as u16;
        out.extend_from_slice(&cd);
        out.extend_from_slice(&[0x50, 0x4B, 0x05, 0x06]);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&cd_len.to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn sha256_matches_official_nist_vectors_and_crc32_matches_ieee() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        let million_a = vec![b'a'; 1_000_000];
        assert_eq!(
            sha256_hex(&million_a),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
        assert!(verify_sha256_hex(
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        ));
        assert!(!verify_sha256_hex(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ac",
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        ));
        assert_eq!(crc32_ieee(b"123456789"), 0xcbf4_3926);
    }

    #[test]
    fn inflate_handles_fixed_huffman_and_blocks_zip_bomb() {
        // Raw RFC 1951 fixed-Huffman deflate stream for "hello hello hello hello hello"
        // Using a stored deflate block (BTYPE=00) + fixed-Huffman block (BTYPE=01) with LZ77 repeat:
        // First test fixed Huffman literal "Hello" -> encoded bits verified via standard stream:
        // Known RFC 1951 raw deflate of b"Hello, Teza Mini Apps! Hello, Teza Mini Apps!"
        // Let's also verify a stored RFC 1951 block + an RLE bomb that repeats 'A' 1024 times!
        // Stored block: BFINAL=1, BTYPE=00 -> header byte 0x01, LEN=5, NLEN=!5, "hello"
        let stored_deflate = [0x01, 0x05, 0x00, 0xfa, 0xff, b'h', b'e', b'l', b'l', b'o'];
        assert_eq!(inflate_raw_bounded(&stored_deflate, 16).unwrap(), b"hello");
        assert!(inflate_raw_bounded(&stored_deflate, 4).is_err());

        // Fixed-Huffman deflate encoding literal 'A' followed by length=258, dist=1 repeated 20 times:
        // In fixed Huffman:
        // - BFINAL=1 (1 bit: 1), BTYPE=01 (2 bits: 1, 0)
        // - literal 'A' (65): 8-bit code = 0x30 + 65 = 0x71 = 0b0111_0001 -> reversed LSB-first
        // - sym 285 (len=258, 0 extra bits): 8-bit code = 0b1100_0101 (192 + 5 = 197) -> reversed LSB-first
        // - dist 0 (dist=1, 0 extra bits): 5-bit code 0b00000
        // - EOB 256: 7-bit code 0b0000000
        struct BitWriter {
            bytes: Vec<u8>,
            cur: u8,
            bits: u8,
        }
        impl BitWriter {
            fn new() -> Self {
                Self { bytes: Vec::new(), cur: 0, bits: 0 }
            }
            fn push_lsb(&mut self, val: u32, count: u8) {
                for i in 0..count {
                    if (val >> i) & 1 != 0 {
                        self.cur |= 1 << self.bits;
                    }
                    self.bits += 1;
                    if self.bits == 8 {
                        self.bytes.push(self.cur);
                        self.cur = 0;
                        self.bits = 0;
                    }
                }
            }
            fn push_msb(&mut self, val: u32, count: u8) {
                for i in (0..count).rev() {
                    if (val >> i) & 1 != 0 {
                        self.cur |= 1 << self.bits;
                    }
                    self.bits += 1;
                    if self.bits == 8 {
                        self.bytes.push(self.cur);
                        self.cur = 0;
                        self.bits = 0;
                    }
                }
            }
            fn finish(mut self) -> Vec<u8> {
                if self.bits > 0 {
                    self.bytes.push(self.cur);
                }
                self.bytes
            }
        }

        let mut bw = BitWriter::new();
        bw.push_lsb(1, 1); // BFINAL=1
        bw.push_lsb(1, 2); // BTYPE=01 (fixed Huffman)
        bw.push_msb(0x30 + u32::from(b'A'), 8); // literal 'A'
        for _ in 0..10 {
            bw.push_msb(0b1100_0101, 8); // sym 285 => len 258
            bw.push_msb(0, 5); // dist 0 => dist 1
        }
        bw.push_msb(0, 7); // sym 256 => EOB
        let compressed = bw.finish();
        assert!(compressed.len() < 30);

        let expanded = inflate_raw_bounded(&compressed, 3000).unwrap();
        assert_eq!(expanded.len(), 1 + 10 * 258);
        assert!(expanded.iter().all(|&b| b == b'A'));

        // Streaming zip-bomb defense aborts immediately when ceiling is smaller than decompressed output!
        assert!(inflate_raw_bounded(&compressed, 500).is_err());

        // Cross-verify our crafted compressed stream also decodes identically in zalo_core's flate2 ZIP reader!
        let crc = crc32_ieee(&expanded);
        let zip = craft_raw_zip(&[(
            "bomb.txt",
            8,
            0o100_644 << 16,
            (3 << 8) | 20,
            &compressed,
            crc,
            expanded.len() as u32,
        )]);
        let flate2_out = zalo_core::ai::extract_file_from_zip_bytes(&zip, "bomb.txt").unwrap();
        assert_eq!(flate2_out, expanded);
    }

    #[test]
    fn inflate_decodes_real_zlib_dynamic_huffman_stream_and_zip_entry() {
        use base64::engine::general_purpose::STANDARD as B64;
        use base64::Engine as _;

        // Real RFC 1951 BTYPE=10 (dynamic Huffman) stream generated by zlib level 9.
        let compressed = B64
            .decode("7cy9CsIwEADgVzlvPoL132xCBxe34CIOR3uVQ3IUEgup+O7ia0imb/uCzAwXNYXTOEJbjKN2cH4NQ2SDICkv4KqSjaMk8dCyPeBZIP/s2EGoQQ1qUIP/Cd6oPXqczGWZ2fXFkHBC3xBqlpjQ3xpa0Zo2tKUd7elAR2qW988X")
            .unwrap();
        assert_eq!((compressed[0] >> 1) & 0x3, 2, "must be dynamic Huffman BTYPE=2");

        let expected = format!(
            "{}{}",
            "Teza Mini App Dynamic Huffman Test! Vietnamese: Dang ky tang ca. ".repeat(20),
            r#"{"id":"vn.teza.dyn","v":1,"items":[1,2,3,4,5,6,7,8,9,10]}"#
        );

        let decoded = inflate_raw_bounded(&compressed, 4096).unwrap();
        assert_eq!(decoded, expected.as_bytes());

        // Zip-bomb cap also halts dynamic Huffman streams mid-decompression!
        assert!(inflate_raw_bounded(&compressed, 100).is_err());

        // Full `.teza-app` ZIP containing a method-8 dynamic Huffman entry parses & verifies CRC-32!
        let m = minimal_files();
        let manifest_b = &m["manifest.json"];
        let html_b = &m["index.html"];
        let icon_b = &m["icon.svg"];
        let zip = craft_raw_zip(&[
            ("manifest.json", 0, 0o100_644 << 16, (3 << 8) | 20, manifest_b, crc32_ieee(manifest_b), manifest_b.len() as u32),
            ("index.html", 0, 0o100_644 << 16, (3 << 8) | 20, html_b, crc32_ieee(html_b), html_b.len() as u32),
            ("icon.svg", 0, 0o100_644 << 16, (3 << 8) | 20, icon_b, crc32_ieee(icon_b), icon_b.len() as u32),
            ("assets/data.txt", 8, 0o100_644 << 16, (3 << 8) | 20, &compressed, crc32_ieee(expected.as_bytes()), expected.len() as u32),
        ]);
        let parsed = parse_teza_app_zip_bytes(&zip).unwrap();
        assert_eq!(parsed.files["assets/data.txt"], expected.as_bytes());
    }

    #[test]
    fn pack_unpack_roundtrip_and_tamper_detection() {
        let dir = unique_temp_dir("roundtrip");
        let draft_dir = dir.join("draft");
        fs::create_dir_all(&draft_dir).unwrap();
        for (name, bytes) in minimal_files() {
            fs::write(draft_dir.join(name), bytes).unwrap();
        }

        let out_pkg = dir.join("sample.teza-app");
        let info1 = pack_draft_to_teza_app(&draft_dir, &out_pkg).unwrap();
        assert_eq!(info1.manifest.id, "vn.teza.sample");
        assert_eq!(info1.file_count, 3);
        assert_eq!(info1.sha256.len(), 64);

        // Deterministic packing yields identical SHA-256.
        let out_pkg2 = dir.join("sample2.teza-app");
        let info2 = pack_draft_to_teza_app(&draft_dir, &out_pkg2).unwrap();
        assert_eq!(info1.sha256, info2.sha256);

        // Cross-check compatibility with zalo_core's ZIP reader.
        let raw_zip = fs::read(&out_pkg).unwrap();
        let extracted_manifest =
            zalo_core::ai::extract_file_from_zip_bytes(&raw_zip, "manifest.json").unwrap();
        assert!(String::from_utf8(extracted_manifest)
            .unwrap()
            .contains("vn.teza.sample"));

        // Unpack with valid SHA-256 succeeds.
        let dest = dir.join("installed");
        let unpacked = unpack_teza_app_to_dir(&out_pkg, &dest, Some(&info1.sha256)).unwrap();
        assert_eq!(unpacked.sha256, info1.sha256);
        assert!(dest.join("index.html").is_file());

        // Flipping 1 byte causes SHA-256 tamper rejection!
        let mut tampered = raw_zip;
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        let tampered_dest = dir.join("tampered");
        assert!(unpack_teza_app_bytes_to_dir(&tampered, &tampered_dest, Some(&info1.sha256)).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_zip_slip_symlinks_and_file_count_or_size_bombs() {
        let m = minimal_files();
        let manifest_b = &m["manifest.json"];
        let html_b = &m["index.html"];
        let icon_b = &m["icon.svg"];

        // 1. Zip-slip (`../evil.txt`), absolute path (`/etc/passwd`), Windows drive (`C:/evil.txt`)
        for bad_name in ["../evil.txt", "/etc/passwd", "C:/evil.txt", "a\\b.txt"] {
            let zip = craft_raw_zip(&[
                ("manifest.json", 0, 0o100_644 << 16, (3 << 8) | 20, manifest_b, crc32_ieee(manifest_b), manifest_b.len() as u32),
                (bad_name, 0, 0o100_644 << 16, (3 << 8) | 20, b"x", crc32_ieee(b"x"), 1),
            ]);
            assert!(
                parse_teza_app_zip_bytes(&zip).is_err(),
                "expected zip-slip rejection for {bad_name}"
            );
        }

        // 2. POSIX symlink entry (0o120777)
        let symlink_zip = craft_raw_zip(&[
            ("manifest.json", 0, 0o100_644 << 16, (3 << 8) | 20, manifest_b, crc32_ieee(manifest_b), manifest_b.len() as u32),
            ("index.html", 0, 0o100_644 << 16, (3 << 8) | 20, html_b, crc32_ieee(html_b), html_b.len() as u32),
            ("icon.svg", 0, 0o100_644 << 16, (3 << 8) | 20, icon_b, crc32_ieee(icon_b), icon_b.len() as u32),
            ("link.txt", 0, 0o120_777 << 16, (3 << 8) | 20, b"/etc/passwd", crc32_ieee(b"/etc/passwd"), 11),
        ]);
        assert!(parse_teza_app_zip_bytes(&symlink_zip).is_err());

        // 3. > 200 files cap
        let mut too_many = minimal_files();
        for i in 0..200 {
            too_many.insert(format!("assets/f{i}.txt"), b"ok".to_vec());
        }
        assert!(build_teza_app_zip_bytes(&too_many).is_err());

        // 4. Lying uncompressed size header (> 10 MiB total)
        let bomb_zip = craft_raw_zip(&[
            ("manifest.json", 0, 0o100_644 << 16, (3 << 8) | 20, manifest_b, crc32_ieee(manifest_b), manifest_b.len() as u32),
            ("index.html", 0, 0o100_644 << 16, (3 << 8) | 20, html_b, crc32_ieee(html_b), 11 * 1024 * 1024),
        ]);
        assert!(parse_teza_app_zip_bytes(&bomb_zip).is_err());

        // 5. Forbidden executable extensions rejected in both ZIP and file maps (P1-4)
        for bad_ext in ["payload.exe", "assets/helper.dll", "run.bat", "setup.ps1", "drop.vbs"] {
            let exe_zip = craft_raw_zip(&[
                ("manifest.json", 0, 0o100_644 << 16, (3 << 8) | 20, manifest_b, crc32_ieee(manifest_b), manifest_b.len() as u32),
                ("index.html", 0, 0o100_644 << 16, (3 << 8) | 20, html_b, crc32_ieee(html_b), html_b.len() as u32),
                ("icon.svg", 0, 0o100_644 << 16, (3 << 8) | 20, icon_b, crc32_ieee(icon_b), icon_b.len() as u32),
                (bad_ext, 0, 0o100_644 << 16, (3 << 8) | 20, b"MZ", crc32_ieee(b"MZ"), 2),
            ]);
            assert!(
                parse_teza_app_zip_bytes(&exe_zip).is_err(),
                "expected executable extension reject for {bad_ext}"
            );
            let mut map = minimal_files();
            map.insert(bad_ext.into(), b"MZ".to_vec());
            assert!(build_teza_app_zip_bytes(&map).is_err());
        }
    }
}
