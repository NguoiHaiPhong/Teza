use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use image::{imageops, ImageBuffer, Rgb, RgbImage};
use ort::environment::Environment;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex as AsyncMutex;
use zalo_core::data_dir::ensure_private_dir;
use zalo_core::relay::RelayConfig;

use crate::ocr::{OcrBoxDto, OcrResultDto};

pub const LOCAL_OCR_MODEL_PACK_VERSION: &str = "ppocrv5_vi_v1";
pub const LOCAL_OCR_IDLE_UNLOAD_SECS: u64 = 1800;
const MAX_LOCAL_OCR_DOWNLOAD_BYTES: u64 = 40 * 1024 * 1024;
const DET_LIMIT_SIDE_LEN: u32 = 960;
const DET_THRESH: f32 = 0.30;
const DET_BOX_THRESH: f32 = 0.55;
const DET_UNCLIP_RATIO: f64 = 1.6;
const DET_MIN_AREA: usize = 10;
const DET_MAX_CANDIDATES: usize = 1000;
const REC_TARGET_HEIGHT: u32 = 48;
const REC_MIN_WIDTH: u32 = 320;
const REC_MAX_WIDTH: u32 = 3200;
const REC_WIDTH_ALIGN: u32 = 32;
const REC_BATCH_SIZE: usize = 8;
const MIN_OCR_CONFIDENCE: f32 = 0.25;

static ORT_ENV: StdMutex<Option<Environment>> = StdMutex::new(None);

#[derive(Debug, Clone, Copy)]
pub struct LocalOcrModelAsset {
    pub file_name: &'static str,
    pub url: &'static str,
    pub size_bytes: u64,
    pub sha256: &'static str,
}

#[derive(Debug, Clone, Copy)]
pub struct LocalOcrRuntimeExtract {
    pub zip_entry: &'static str,
    pub file_name: &'static str,
    pub size_bytes: u64,
    pub sha256: &'static str,
}

pub const LOCAL_OCR_MODEL_ASSETS: &[LocalOcrModelAsset] = &[
    LocalOcrModelAsset {
        file_name: "ppocrv5_det.onnx",
        url: "https://huggingface.co/dekthedev/PP-OCRv5-mobile-rec-vi-synth-RK3588/resolve/main/ppocrv5_det.onnx",
        size_bytes: 4_826_518,
        sha256: "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d",
    },
    LocalOcrModelAsset {
        file_name: "ppocrv5_vi_rec.onnx",
        url: "https://huggingface.co/dekthedev/PP-OCRv5-mobile-rec-vi-synth-RK3588/resolve/main/ppocrv5_vi_rec.onnx",
        size_bytes: 8_068_048,
        sha256: "7b024adc9b764447ed81704bf845c84ceb493bdf69b2f0053af2d29c184b84a3",
    },
    LocalOcrModelAsset {
        file_name: "vi_dict.txt",
        url: "https://huggingface.co/dekthedev/PP-OCRv5-mobile-rec-vi-synth-RK3588/resolve/main/vi_dict.txt",
        size_bytes: 2_976,
        sha256: "0081e7f08724242c40ca7be750260c158c2431a120db5f7e1bdff8a5afaba76d",
    },
];

pub const LOCAL_OCR_RUNTIME_WHEEL: LocalOcrModelAsset = LocalOcrModelAsset {
    file_name: "onnxruntime-1.22.0-win-x64.whl",
    url: "https://files.pythonhosted.org/packages/36/b4/3f1c71ce1d3d21078a6a74c5483bfa2b07e41a8d2b8fb1e9993e6a26d8d3/onnxruntime-1.22.0-cp312-cp312-win_amd64.whl",
    size_bytes: 12_692_233,
    sha256: "c0d534a43d1264d1273c2d4f00a5a588fa98d21117a3345b7104fa0bbcaadb9a",
};

pub const LOCAL_OCR_RUNTIME_EXTRACTS: &[LocalOcrRuntimeExtract] = &[
    LocalOcrRuntimeExtract {
        zip_entry: "onnxruntime/capi/onnxruntime.dll",
        file_name: "onnxruntime.dll",
        size_bytes: 14_855_240,
        sha256: "013017fa3ce78faf9d7144b35fe5369668eacd39420f228dcdb1aae6195f47d0",
    },
    LocalOcrRuntimeExtract {
        zip_entry: "onnxruntime/capi/onnxruntime_providers_shared.dll",
        file_name: "onnxruntime_providers_shared.dll",
        size_bytes: 22_072,
        sha256: "a59d755a2022981337dbd584bd02c030f08b8f9ce9b924440865f30d7a57e3de",
    },
];

pub fn total_local_ocr_model_bytes() -> u64 {
    LOCAL_OCR_MODEL_ASSETS
        .iter()
        .map(|a| a.size_bytes)
        .sum::<u64>()
        .saturating_add(LOCAL_OCR_RUNTIME_WHEEL.size_bytes)
}

pub fn local_ocr_model_dir(data_root: &Path) -> PathBuf {
    data_root
        .join("ocr_models")
        .join(LOCAL_OCR_MODEL_PACK_VERSION)
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalOcrStatusDto {
    pub installed: bool,
    pub downloading: bool,
    pub total_bytes: u64,
    pub installed_bytes: u64,
    pub model_dir: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalOcrDownloadProgressDto {
    pub stage: String,
    pub file_name: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

pub fn are_ppocr_models_present(data_root: &Path) -> bool {
    let dir = local_ocr_model_dir(data_root);
    LOCAL_OCR_MODEL_ASSETS.iter().all(|asset| {
        let p = dir.join(asset.file_name);
        std::fs::metadata(&p)
            .map(|m| m.is_file() && m.len() == asset.size_bytes)
            .unwrap_or(false)
    })
}

pub fn are_ort_runtime_files_present(data_root: &Path) -> bool {
    let dir = local_ocr_model_dir(data_root);
    LOCAL_OCR_RUNTIME_EXTRACTS.iter().all(|entry| {
        let p = dir.join(entry.file_name);
        std::fs::metadata(&p)
            .map(|m| m.is_file() && m.len() == entry.size_bytes)
            .unwrap_or(false)
    })
}

pub fn are_local_ocr_models_installed(data_root: &Path) -> bool {
    are_ppocr_models_present(data_root) && are_ort_runtime_files_present(data_root)
}

pub fn installed_local_ocr_bytes(data_root: &Path) -> u64 {
    let dir = local_ocr_model_dir(data_root);
    let model_bytes: u64 = LOCAL_OCR_MODEL_ASSETS
        .iter()
        .map(|asset| {
            std::fs::metadata(dir.join(asset.file_name))
                .ok()
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .unwrap_or(0)
        })
        .sum();
    let runtime_bytes = if are_ort_runtime_files_present(data_root) {
        LOCAL_OCR_RUNTIME_WHEEL.size_bytes
    } else {
        0
    };
    model_bytes.saturating_add(runtime_bytes)
}

fn sha256_bytes_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Không đọc được tệp OCR: {e}"))?;
    Ok(sha256_bytes_hex(&bytes))
}

pub fn load_vi_dictionary_tokens(dict_contents: &str) -> Result<Vec<String>, String> {
    let mut raw_lines: Vec<&str> = dict_contents.split('\n').collect();
    if matches!(raw_lines.last(), Some(&"")) {
        raw_lines.pop();
    }
    if raw_lines.is_empty() {
        return Err("Từ điển ký tự OCR Tiếng Việt trống".into());
    }
    let mut tokens = Vec::with_capacity(raw_lines.len() + 2);
    tokens.push(String::new());
    for (idx, line) in raw_lines.into_iter().enumerate() {
        let trimmed = line.strip_suffix('\r').unwrap_or(line);
        let token = if idx == 0 {
            trimmed.strip_prefix('\u{FEFF}').unwrap_or(trimmed)
        } else {
            trimmed
        };
        tokens.push(token.to_string());
    }
    tokens.push(" ".to_string());
    Ok(tokens)
}

const REQUIRED_ORT_VC_CRT_DLLS: &[&str] = &[
    "msvcp140.dll",
    "msvcp140_1.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
];

#[cfg(target_os = "windows")]
fn find_missing_vc_crt_dlls_in_dirs(search_dirs: &[PathBuf]) -> Vec<&'static str> {
    REQUIRED_ORT_VC_CRT_DLLS
        .iter()
        .copied()
        .filter(|dll| !search_dirs.iter().any(|dir| dir.join(dll).is_file()))
        .collect()
}

fn format_ort_load_error_with_code(
    err_code: u32,
    missing_crt_dlls: &[&str],
) -> String {
    match err_code {
        126 | 127 => {
            if !missing_crt_dlls.is_empty() {
                format!(
                    "Thiếu thư viện Microsoft Visual C++ 2015–2022 Redistributable x64 ({}) để chạy OCR cục bộ (mã lỗi Windows {err_code}). Hãy cài đặt tại https://aka.ms/vs/17/release/vc_redist.x64.exe rồi mở lại Teza.",
                    missing_crt_dlls.join(", ")
                )
            } else {
                format!(
                    "Máy đang thiếu hoặc dùng bản cũ của Microsoft Visual C++ 2015–2022 Redistributable (x64) để nạp ONNX Runtime OCR (mã lỗi Windows {err_code}). Hãy cập nhật tại https://aka.ms/vs/17/release/vc_redist.x64.exe rồi mở lại Teza."
                )
            }
        }
        5 | 225 | 577 | 4551 => {
            format!(
                "Tệp ONNX Runtime OCR bị Windows Smart App Control hoặc phần mềm diệt virus chặn nạp (mã lỗi Windows {err_code}). Hãy kiểm tra mục Cách ly / Loại trừ của trình bảo mật."
            )
        }
        193 => {
            "ONNX Runtime OCR (x64) không tương thích kiến trúc CPU của máy hiện tại (mã lỗi Windows 193 — VD: máy ARM64/32-bit).".to_string()
        }
        _ => {
            format!(
                "Không nạp được ONNX Runtime DLL (mã lỗi Windows {err_code}). Hãy thử cài lại Microsoft Visual C++ 2015–2022 Redistributable (x64) hoặc xóa & tải lại bộ OCR trong Cài đặt."
            )
        }
    }
}

#[cfg(target_os = "windows")]
fn preload_ort_dll_windows(dll_path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;

    // LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR (0x0100)
    // | LOAD_LIBRARY_SEARCH_APPLICATION_DIR (0x0200)
    // | LOAD_LIBRARY_SEARCH_USER_DIRS (0x0400)
    // | LOAD_LIBRARY_SEARCH_SYSTEM32 (0x0800)
    // Ensures sibling onnxruntime_providers_shared.dll and App-Local MSVC CRT DLLs
    // placed next to Teza.exe are resolved ahead of outdated System32 copies.
    const LOAD_FLAGS: u32 = 0x0100 | 0x0200 | 0x0400 | 0x0800;

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryExW(
            lp_lib_file_name: *const u16,
            h_file: *mut core::ffi::c_void,
            dw_flags: u32,
        ) -> *mut core::ffi::c_void;
        fn GetLastError() -> u32;
    }

    let wide: Vec<u16> = dll_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let handle = unsafe { LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), LOAD_FLAGS) };
    if !handle.is_null() {
        return Ok(());
    }
    let code = unsafe { GetLastError() };
    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(parent) = dll_path.parent() {
        search_dirs.push(parent.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            search_dirs.push(exe_dir.to_path_buf());
        }
    }
    if let Some(sys_root) = std::env::var_os("SystemRoot") {
        search_dirs.push(PathBuf::from(sys_root).join("System32"));
    }
    let missing = find_missing_vc_crt_dlls_in_dirs(&search_dirs);
    Err(format_ort_load_error_with_code(code, &missing))
}

fn ensure_ort_environment(model_dir: &Path) -> Result<Environment, String> {
    let mut guard = ORT_ENV
        .lock()
        .map_err(|_| "Lỗi khóa môi trường ONNX Runtime".to_string())?;
    if let Some(env) = guard.as_ref() {
        return Ok(env.clone());
    }

    let dll_path = model_dir.join("onnxruntime.dll");
    let prov_path = model_dir.join("onnxruntime_providers_shared.dll");
    if !dll_path.is_file() || !prov_path.is_file() {
        return Err("Thiếu thư viện ONNX Runtime cho OCR cục bộ.".into());
    }

    #[cfg(target_os = "windows")]
    preload_ort_dll_windows(&dll_path)?;

    let env = ort::init_from(&dll_path)
        .map_err(|e| format!("Không nạp được ONNX Runtime DLL: {e}"))?
        .with_name("teza-local-ocr")
        .with_telemetry(false)
        .build()
        .map_err(|e| format!("Không khởi tạo được môi trường ONNX Runtime: {e}"))?;
    *guard = Some(env.clone());
    Ok(env)
}

pub struct LocalOcrEngine {
    det_session: Session,
    rec_session: Session,
    dictionary: Vec<String>,
}

pub fn build_local_ocr_engine_from_dir(model_dir: &Path) -> Result<LocalOcrEngine, String> {
    let det_path = model_dir.join("ppocrv5_det.onnx");
    let rec_path = model_dir.join("ppocrv5_vi_rec.onnx");
    let dict_path = model_dir.join("vi_dict.txt");

    let dict_text = std::fs::read_to_string(&dict_path)
        .map_err(|e| format!("Không đọc được từ điển OCR Tiếng Việt: {e}"))?;
    let dictionary = load_vi_dictionary_tokens(&dict_text)?;

    let env = ensure_ort_environment(model_dir)?;
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 8))
        .unwrap_or(4);

    let det_session = Session::builder(&env)
        .map_err(|e| format!("Không khởi tạo được phiên detection OCR: {e}"))?
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(|e| format!("Lỗi cấu hình tối ưu hóa detection OCR: {e}"))?
        .with_intra_threads(threads)
        .map_err(|e| format!("Lỗi cấu hình luồng detection OCR: {e}"))?
        .with_inter_threads(1)
        .map_err(|e| format!("Lỗi cấu hình luồng inter detection OCR: {e}"))?
        .with_memory_pattern(false)
        .map_err(|e| format!("Lỗi cấu hình bộ nhớ detection OCR: {e}"))?
        .commit_from_file(&det_path)
        .map_err(|e| format!("Không nạp được model detection OCR: {e}"))?;

    let rec_session = Session::builder(&env)
        .map_err(|e| format!("Không khởi tạo được phiên recognition OCR: {e}"))?
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(|e| format!("Lỗi cấu hình tối ưu hóa recognition OCR: {e}"))?
        .with_intra_threads(threads)
        .map_err(|e| format!("Lỗi cấu hình luồng recognition OCR: {e}"))?
        .with_inter_threads(1)
        .map_err(|e| format!("Lỗi cấu hình luồng inter recognition OCR: {e}"))?
        .with_memory_pattern(false)
        .map_err(|e| format!("Lỗi cấu hình bộ nhớ recognition OCR: {e}"))?
        .commit_from_file(&rec_path)
        .map_err(|e| format!("Không nạp được model recognition OCR: {e}"))?;

    Ok(LocalOcrEngine {
        det_session,
        rec_session,
        dictionary,
    })
}

fn sample_border_rgb(width: u32, height: u32, rgba: &[u8]) -> Rgb<u8> {
    if width == 0 || height == 0 || rgba.len() < 4 {
        return Rgb([255, 255, 255]);
    }
    let coords = [
        (0, 0),
        (width - 1, 0),
        (0, height - 1),
        (width - 1, height - 1),
        (width / 2, 0),
        (width / 2, height - 1),
    ];
    let mut r_sum: u32 = 0;
    let mut g_sum: u32 = 0;
    let mut b_sum: u32 = 0;
    let mut count: u32 = 0;
    for (x, y) in coords {
        let off = ((y as usize) * (width as usize) + (x as usize)) * 4;
        if off + 2 < rgba.len() {
            r_sum += rgba[off] as u32;
            g_sum += rgba[off + 1] as u32;
            b_sum += rgba[off + 2] as u32;
            count += 1;
        }
    }
    if count == 0 {
        return Rgb([255, 255, 255]);
    }
    Rgb([
        (r_sum / count) as u8,
        (g_sum / count) as u8,
        (b_sum / count) as u8,
    ])
}

fn rgba_to_padded_rgb(
    width: u32,
    height: u32,
    rgba: &[u8],
    pad_px: u32,
    upscale_2x: bool,
) -> Result<RgbImage, String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "Kích thước ảnh OCR vượt giới hạn bộ nhớ".to_string())?;
    if width == 0 || height == 0 || rgba.len() != expected {
        return Err("Dữ liệu pixel RGBA cho OCR không khớp kích thước ảnh".into());
    }

    let bg = sample_border_rgb(width, height, rgba);
    let mut rgb = RgbImage::new(width, height);
    let rgb_raw = rgb.as_mut();
    for i in 0..(width as usize * height as usize) {
        let src = i * 4;
        let dst = i * 3;
        let a = rgba[src + 3] as u32;
        if a == 255 {
            rgb_raw[dst] = rgba[src];
            rgb_raw[dst + 1] = rgba[src + 1];
            rgb_raw[dst + 2] = rgba[src + 2];
        } else {
            let inv = 255 - a;
            rgb_raw[dst] = ((rgba[src] as u32 * a + bg[0] as u32 * inv) / 255) as u8;
            rgb_raw[dst + 1] = ((rgba[src + 1] as u32 * a + bg[1] as u32 * inv) / 255) as u8;
            rgb_raw[dst + 2] = ((rgba[src + 2] as u32 * a + bg[2] as u32 * inv) / 255) as u8;
        }
    }

    let scaled = if upscale_2x && width.saturating_mul(2) <= 3200 && height.saturating_mul(2) <= 3200
    {
        imageops::resize(&rgb, width * 2, height * 2, imageops::FilterType::CatmullRom)
    } else {
        rgb
    };

    if pad_px == 0 {
        return Ok(scaled);
    }

    let out_w = scaled.width().saturating_add(pad_px.saturating_mul(2));
    let out_h = scaled.height().saturating_add(pad_px.saturating_mul(2));
    let mut padded: RgbImage = ImageBuffer::from_pixel(out_w, out_h, bg);
    imageops::overlay(&mut padded, &scaled, pad_px as i64, pad_px as i64);
    Ok(padded)
}

fn compute_det_resized_dims(orig_w: u32, orig_h: u32, limit_side_len: u32) -> (u32, u32) {
    let w = orig_w as f64;
    let h = orig_h as f64;
    let limit = limit_side_len as f64;
    let ratio = if limit_side_len > 0 && w.max(h) > limit {
        limit / w.max(h)
    } else {
        1.0
    };
    let resize_w = (w * ratio).trunc();
    let resize_h = (h * ratio).trunc();
    let to_32 = |v: f64| ((v / 32.0).round_ties_even() * 32.0).max(32.0) as u32;
    (to_32(resize_w), to_32(resize_h))
}

#[derive(Debug, Clone, Copy)]
struct DetBox {
    x1: u32,
    y1: u32,
    x2: u32,
    y2: u32,
}

fn extract_det_boxes(
    prob_map: &[f32],
    map_w: usize,
    map_h: usize,
    orig_w: u32,
    orig_h: u32,
) -> Vec<DetBox> {
    if map_w == 0 || map_h == 0 || prob_map.len() < map_w * map_h {
        return Vec::new();
    }

    let total = map_w * map_h;
    let mut visited = vec![0u8; total];
    let mut stack: Vec<usize> = Vec::with_capacity(256);
    let mut components: Vec<(usize, usize, usize, usize, usize, f64)> = Vec::new();

    for idx in 0..total {
        if visited[idx] != 0 || prob_map[idx] < DET_THRESH {
            continue;
        }
        visited[idx] = 1;
        stack.clear();
        stack.push(idx);

        let mut count: usize = 0;
        let mut prob_sum: f64 = 0.0;
        let mut min_x = usize::MAX;
        let mut max_x = 0usize;
        let mut min_y = usize::MAX;
        let mut max_y = 0usize;

        while let Some(cur) = stack.pop() {
            let cy = cur / map_w;
            let cx = cur - cy * map_w;
            count += 1;
            prob_sum += prob_map[cur].clamp(0.0, 1.0) as f64;
            if cx < min_x {
                min_x = cx;
            }
            if cx > max_x {
                max_x = cx;
            }
            if cy < min_y {
                min_y = cy;
            }
            if cy > max_y {
                max_y = cy;
            }

            let y_lo = cy.saturating_sub(1);
            let y_hi = (cy + 1).min(map_h - 1);
            let x_lo = cx.saturating_sub(1);
            let x_hi = (cx + 1).min(map_w - 1);
            for ny in y_lo..=y_hi {
                let row_off = ny * map_w;
                for nx in x_lo..=x_hi {
                    let nidx = row_off + nx;
                    if visited[nidx] == 0 && prob_map[nidx] >= DET_THRESH {
                        visited[nidx] = 1;
                        stack.push(nidx);
                    }
                }
            }
        }

        let bw = max_x - min_x + 1;
        let bh = max_y - min_y + 1;
        if count < DET_MIN_AREA || bw < 3 || bh < 3 {
            continue;
        }
        let mean_score = (prob_sum / count as f64) as f32;
        if mean_score < DET_BOX_THRESH {
            continue;
        }
        components.push((count, min_x, min_y, max_x, max_y, prob_sum));
    }

    if components.len() > DET_MAX_CANDIDATES {
        components.sort_by_key(|a| std::cmp::Reverse(a.0));
        components.truncate(DET_MAX_CANDIDATES);
    }

    let inv_sx = orig_w as f64 / map_w as f64;
    let inv_sy = orig_h as f64 / map_h as f64;
    let mut boxes = Vec::with_capacity(components.len());

    for (_, min_x, min_y, max_x, max_y, _) in components {
        let bw = (max_x - min_x + 1) as f64;
        let bh = (max_y - min_y + 1) as f64;
        let perimeter = 2.0 * (bw + bh);
        let unclip_dist = if perimeter > 0.0 {
            (bw * bh) * DET_UNCLIP_RATIO / perimeter
        } else {
            0.0
        };

        let ux1 = (min_x as f64 - unclip_dist).clamp(0.0, map_w as f64);
        let uy1 = (min_y as f64 - unclip_dist).clamp(0.0, map_h as f64);
        let ux2 = ((max_x + 1) as f64 + unclip_dist).clamp(0.0, map_w as f64);
        let uy2 = ((max_y + 1) as f64 + unclip_dist).clamp(0.0, map_h as f64);

        let ox1 = (ux1 * inv_sx).floor().clamp(0.0, (orig_w - 1) as f64) as u32;
        let oy1 = (uy1 * inv_sy).floor().clamp(0.0, (orig_h - 1) as f64) as u32;
        let ox2 = (ux2 * inv_sx).ceil().clamp((ox1 + 1) as f64, orig_w as f64) as u32;
        let oy2 = (uy2 * inv_sy).ceil().clamp((oy1 + 1) as f64, orig_h as f64) as u32;
        if ox2 > ox1 + 1 && oy2 > oy1 + 1 {
            boxes.push(DetBox {
                x1: ox1,
                y1: oy1,
                x2: ox2,
                y2: oy2,
            });
        }
    }

    boxes
}

fn round_up_to_multiple(value: u32, multiple: u32) -> u32 {
    if multiple == 0 {
        return value;
    }
    let rem = value % multiple;
    if rem == 0 {
        value
    } else {
        value + multiple - rem
    }
}

fn decode_ctc_sequence(
    row_data: &[f32],
    valid_steps: usize,
    class_count: usize,
    dictionary: &[String],
) -> (String, f32) {
    let mut text = String::new();
    let mut prev_sym: Option<usize> = None;
    let mut prob_sum = 0.0f64;
    let mut emitted = 0usize;

    for t in 0..valid_steps {
        let base = t * class_count;
        let step = &row_data[base..base + class_count];

        let mut best_idx = 0usize;
        let mut best_val = f32::NEG_INFINITY;
        let mut row_sum = 0.0f32;
        let mut min_val = f32::INFINITY;
        let mut max_val = f32::NEG_INFINITY;

        for (idx, &v) in step.iter().enumerate() {
            if v > best_val {
                best_val = v;
                best_idx = idx;
            }
            row_sum += v;
            if v < min_val {
                min_val = v;
            }
            if v > max_val {
                max_val = v;
            }
        }

        if best_idx == 0 {
            prev_sym = None;
            continue;
        }
        if Some(best_idx) == prev_sym {
            continue;
        }
        prev_sym = Some(best_idx);

        let is_prob = min_val.is_finite()
            && max_val.is_finite()
            && min_val >= -1e-4
            && max_val <= 1.0 + 1e-4
            && (row_sum - 1.0).abs() <= 1e-3;
        let prob = if is_prob {
            best_val.clamp(0.0, 1.0)
        } else {
            let max_logit = best_val as f64;
            let mut sum_exp = 0.0f64;
            for &v in step {
                sum_exp += ((v as f64) - max_logit).exp();
            }
            if sum_exp.is_finite() && sum_exp > 0.0 {
                (1.0 / sum_exp).clamp(0.0, 1.0) as f32
            } else {
                0.0
            }
        };

        if let Some(tok) = dictionary.get(best_idx) {
            text.push_str(tok);
            prob_sum += prob as f64;
            emitted += 1;
        }
    }

    let conf = if emitted == 0 {
        0.0
    } else {
        (prob_sum / emitted as f64) as f32
    };
    (text, conf)
}

#[derive(Debug, Clone)]
pub struct PositionedOcrBox {
    pub text: String,
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
}

impl PositionedOcrBox {
    fn center_y(&self) -> f64 {
        (self.min_y + self.max_y) * 0.5
    }

    fn height(&self) -> f64 {
        (self.max_y - self.min_y).max(1.0)
    }
}

pub fn group_positioned_boxes_into_lines(boxes: Vec<PositionedOcrBox>) -> Vec<String> {
    let rows = cluster_positioned_boxes_into_rows(boxes);
    let mut lines = Vec::with_capacity(rows.len());
    for row in rows {
        let mut line = String::new();
        let mut prev_max_x: Option<f64> = None;
        let mut prev_h: f64 = 16.0;
        for item in row {
            if !line.is_empty() {
                let gap = prev_max_x.map(|px| item.min_x - px).unwrap_or(0.0);
                let ref_h = prev_h.min(item.height()).max(8.0);
                if gap > ref_h * 2.2 {
                    line.push('\t');
                } else {
                    line.push(' ');
                }
            }
            line.push_str(&item.text);
            prev_max_x = Some(item.max_x);
            prev_h = item.height();
        }
        let cleaned = line.trim_end().to_string();
        if !cleaned.is_empty() {
            lines.push(cleaned);
        }
    }
    lines
}

fn cluster_positioned_boxes_into_rows(
    mut boxes: Vec<PositionedOcrBox>,
) -> Vec<Vec<PositionedOcrBox>> {
    if boxes.is_empty() {
        return Vec::new();
    }
    boxes.sort_by(|a, b| {
        a.center_y()
            .total_cmp(&b.center_y())
            .then_with(|| a.min_x.total_cmp(&b.min_x))
    });

    let mut rows: Vec<Vec<PositionedOcrBox>> = Vec::new();
    for item in boxes {
        let item_cy = item.center_y();
        let item_h = item.height();
        let mut best_row: Option<usize> = None;
        let mut best_dist = f64::INFINITY;
        for (idx, row) in rows.iter().enumerate() {
            let avg_cy = row.iter().map(PositionedOcrBox::center_y).sum::<f64>() / row.len() as f64;
            let avg_h = row.iter().map(PositionedOcrBox::height).sum::<f64>() / row.len() as f64;
            let tol = avg_h.min(item_h) * 0.55;
            let dist = (item_cy - avg_cy).abs();
            if dist <= tol && dist < best_dist {
                best_dist = dist;
                best_row = Some(idx);
            }
        }
        if let Some(idx) = best_row {
            rows[idx].push(item);
        } else {
            rows.push(vec![item]);
        }
    }

    rows.sort_by(|a, b| {
        let ay = a.iter().map(PositionedOcrBox::center_y).sum::<f64>() / a.len() as f64;
        let by = b.iter().map(PositionedOcrBox::center_y).sum::<f64>() / b.len() as f64;
        ay.total_cmp(&by)
    });

    for row in &mut rows {
        row.sort_by(|a, b| a.min_x.total_cmp(&b.min_x));
    }
    rows
}

pub fn to_normalized_ocr_boxes(
    boxes: Vec<PositionedOcrBox>,
    orig_w: u32,
    orig_h: u32,
    pad_px: u32,
    upscale_2x: bool,
) -> Vec<OcrBoxDto> {
    if orig_w == 0 || orig_h == 0 || boxes.is_empty() {
        return Vec::new();
    }
    let eff_scale = if upscale_2x
        && orig_w.saturating_mul(2) <= 3200
        && orig_h.saturating_mul(2) <= 3200
    {
        2.0
    } else {
        1.0
    };
    let pad = pad_px as f64;
    let w_f = orig_w as f64;
    let h_f = orig_h as f64;
    let rows = cluster_positioned_boxes_into_rows(boxes);
    let mut out = Vec::new();
    for row in rows {
        for b in row {
            let trimmed = b.text.trim();
            if trimmed.is_empty() {
                continue;
            }
            let ox1 = ((b.min_x - pad) / eff_scale).clamp(0.0, w_f);
            let oy1 = ((b.min_y - pad) / eff_scale).clamp(0.0, h_f);
            let ox2 = ((b.max_x - pad) / eff_scale).clamp(ox1, w_f);
            let oy2 = ((b.max_y - pad) / eff_scale).clamp(oy1, h_f);
            let x = (ox1 / w_f).clamp(0.0, 1.0);
            let y = (oy1 / h_f).clamp(0.0, 1.0);
            let width = ((ox2 - ox1) / w_f).clamp(0.0, 1.0 - x);
            let height = ((oy2 - oy1) / h_f).clamp(0.0, 1.0 - y);
            if width > 0.001 && height > 0.001 {
                out.push(OcrBoxDto {
                    text: trimmed.to_string(),
                    x,
                    y,
                    width,
                    height,
                });
            }
        }
    }
    out
}

impl LocalOcrEngine {
    fn detect_boxes(&mut self, img: &RgbImage) -> Result<Vec<DetBox>, String> {
        let (orig_w, orig_h) = img.dimensions();
        let (det_w, det_h) = compute_det_resized_dims(orig_w, orig_h, DET_LIMIT_SIDE_LEN);
        let resized = if det_w == orig_w && det_h == orig_h {
            img.clone()
        } else {
            imageops::resize(img, det_w, det_h, imageops::FilterType::Triangle)
        };

        let plane = (det_w as usize) * (det_h as usize);
        let mut tensor_data = vec![0.0f32; 3 * plane];
        let scale0 = 1.0f32 / (255.0 * 0.229);
        let offset0 = 0.485f32 / 0.229;
        let scale1 = 1.0f32 / (255.0 * 0.224);
        let offset1 = 0.456f32 / 0.224;
        let scale2 = 1.0f32 / (255.0 * 0.225);
        let offset2 = 0.406f32 / 0.225;

        let raw = resized.as_raw();
        let (ch0, rest) = tensor_data.split_at_mut(plane);
        let (ch1, ch2) = rest.split_at_mut(plane);
        for i in 0..plane {
            let p = i * 3;
            ch0[i] = (raw[p + 2] as f32) * scale0 - offset0;
            ch1[i] = (raw[p + 1] as f32) * scale1 - offset1;
            ch2[i] = (raw[p] as f32) * scale2 - offset2;
        }

        let input = Tensor::from_array(([1usize, 3, det_h as usize, det_w as usize], tensor_data))
            .map_err(|e| format!("Lỗi tạo tensor detection OCR: {e}"))?;
        let outputs = self
            .det_session
            .run(ort::inputs![input])
            .map_err(|e| format!("Lỗi chạy detection OCR: {e}"))?;
        let (shape, prob_slice) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Lỗi đọc kết quả detection OCR: {e}"))?;
        if shape.len() != 4 || shape[2] <= 0 || shape[3] <= 0 {
            return Err("Định dạng đầu ra detection OCR không hợp lệ".into());
        }
        let out_h = shape[2] as usize;
        let out_w = shape[3] as usize;
        Ok(extract_det_boxes(prob_slice, out_w, out_h, orig_w, orig_h))
    }

    fn recognize_boxes(
        &mut self,
        img: &RgbImage,
        boxes: &[DetBox],
    ) -> Result<Vec<PositionedOcrBox>, String> {
        if boxes.is_empty() {
            return Ok(Vec::new());
        }

        let mut indexed: Vec<(usize, f64, DetBox)> = boxes
            .iter()
            .enumerate()
            .map(|(i, &b)| {
                let w = (b.x2 - b.x1).max(1) as f64;
                let h = (b.y2 - b.y1).max(1) as f64;
                (i, w / h, b)
            })
            .collect();
        indexed.sort_by(|a, b| a.1.total_cmp(&b.1));

        let mut results = Vec::with_capacity(boxes.len());
        let min_ratio = REC_MIN_WIDTH as f64 / REC_TARGET_HEIGHT as f64;
        let rec_scale = 2.0f32 / 255.0;

        for chunk in indexed.chunks(REC_BATCH_SIZE) {
            let batch_len = chunk.len();
            let mut desired_widths = Vec::with_capacity(batch_len);
            for &(_, aspect, _) in chunk {
                let scaled = aspect * REC_TARGET_HEIGHT as f64;
                let w = if aspect > min_ratio {
                    scaled.trunc()
                } else {
                    scaled.ceil()
                };
                desired_widths.push((w.max(1.0) as u32).clamp(1, REC_MAX_WIDTH));
            }
            let max_desired = desired_widths.iter().copied().max().unwrap_or(REC_MIN_WIDTH);
            let batch_w = round_up_to_multiple(max_desired.max(REC_MIN_WIDTH), REC_WIDTH_ALIGN)
                .min(REC_MAX_WIDTH);
            let batch_w_usize = batch_w as usize;
            let rec_h_usize = REC_TARGET_HEIGHT as usize;
            let sample_stride = 3 * rec_h_usize * batch_w_usize;
            let plane_stride = rec_h_usize * batch_w_usize;

            let mut tensor_data = vec![0.0f32; batch_len * sample_stride];
            let mut valid_widths = Vec::with_capacity(batch_len);

            for (bi, &(_, _, b)) in chunk.iter().enumerate() {
                let crop_w = b.x2 - b.x1;
                let crop_h = b.y2 - b.y1;
                let target_w = desired_widths[bi].clamp(1, batch_w);
                valid_widths.push(target_w);

                let cropped = imageops::crop_imm(img, b.x1, b.y1, crop_w, crop_h).to_image();
                let resized = imageops::resize(
                    &cropped,
                    target_w,
                    REC_TARGET_HEIGHT,
                    imageops::FilterType::Triangle,
                );
                let raw = resized.as_raw();
                let tw = target_w as usize;
                let base_sample = bi * sample_stride;

                for y in 0..rec_h_usize {
                    let src_row = y * tw * 3;
                    let dst_row = y * batch_w_usize;
                    let c0_base = base_sample + dst_row;
                    let c1_base = base_sample + plane_stride + dst_row;
                    let c2_base = base_sample + 2 * plane_stride + dst_row;
                    for x in 0..tw {
                        let p = src_row + x * 3;
                        tensor_data[c0_base + x] = (raw[p + 2] as f32) * rec_scale - 1.0;
                        tensor_data[c1_base + x] = (raw[p + 1] as f32) * rec_scale - 1.0;
                        tensor_data[c2_base + x] = (raw[p] as f32) * rec_scale - 1.0;
                    }
                }
            }

            let input = Tensor::from_array((
                [batch_len, 3, rec_h_usize, batch_w_usize],
                tensor_data,
            ))
            .map_err(|e| format!("Lỗi tạo tensor recognition OCR: {e}"))?;
            let outputs = self
                .rec_session
                .run(ort::inputs![input])
                .map_err(|e| format!("Lỗi chạy recognition OCR: {e}"))?;
            let (shape, logits) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| format!("Lỗi đọc kết quả recognition OCR: {e}"))?;
            if shape.len() != 3 || shape[0] as usize != batch_len || shape[1] <= 0 || shape[2] <= 0
            {
                return Err("Định dạng đầu ra recognition OCR không hợp lệ".into());
            }

            let time_steps = shape[1] as usize;
            let class_count = shape[2] as usize;
            let sample_elems = time_steps * class_count;
            let scale = time_steps as f32 / (batch_w as f32).max(1.0);

            for (bi, &(_, _, b)) in chunk.iter().enumerate() {
                let valid_t = ((scale * valid_widths[bi] as f32).round() as isize)
                    .clamp(1, time_steps as isize) as usize;
                let row_slice = &logits[bi * sample_elems..(bi + 1) * sample_elems];
                let (decoded, conf) =
                    decode_ctc_sequence(row_slice, valid_t, class_count, &self.dictionary);
                let trimmed = decoded.trim();
                if !trimmed.is_empty() && conf >= MIN_OCR_CONFIDENCE {
                    results.push(PositionedOcrBox {
                        text: trimmed.to_string(),
                        min_x: b.x1 as f64,
                        max_x: b.x2 as f64,
                        min_y: b.y1 as f64,
                        max_y: b.y2 as f64,
                    });
                }
            }
        }

        Ok(results)
    }

    pub fn run_on_rgba(
        &mut self,
        width: u32,
        height: u32,
        rgba: &[u8],
    ) -> Result<(String, Vec<String>, Vec<OcrBoxDto>, u64), String> {
        let start = Instant::now();
        let small_crop = width < 480 || height < 96;
        let mut used_pad_px = if small_crop { 20 } else { 12 };
        let mut used_upscale = width < 320 || height < 56;

        let mut img = rgba_to_padded_rgb(width, height, rgba, used_pad_px, used_upscale)?;
        let mut boxes = self.detect_boxes(&img)?;

        if boxes.is_empty() && !used_upscale && width < 1400 && height < 900 {
            let retry_img = rgba_to_padded_rgb(width, height, rgba, 32, true)?;
            if let Ok(retry_boxes) = self.detect_boxes(&retry_img) {
                if !retry_boxes.is_empty() {
                    img = retry_img;
                    boxes = retry_boxes;
                    used_pad_px = 32;
                    used_upscale = true;
                }
            }
        }

        let positioned = self.recognize_boxes(&img, &boxes)?;
        let norm_boxes =
            to_normalized_ocr_boxes(positioned.clone(), width, height, used_pad_px, used_upscale);
        let lines = group_positioned_boxes_into_lines(positioned);
        let text = lines.join("\n");
        let elapsed_ms = start.elapsed().as_millis() as u64;
        Ok((text, lines, norm_boxes, elapsed_ms))
    }
}

fn extract_ort_runtime_from_wheel(wheel_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = std::fs::File::open(wheel_path)
        .map_err(|e| format!("Không mở được gói ONNX Runtime đã tải: {e}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| format!("Gói ONNX Runtime bị lỗi định dạng nén: {e}"))?;

    for entry in LOCAL_OCR_RUNTIME_EXTRACTS {
        let mut zf = archive
            .by_name(entry.zip_entry)
            .map_err(|e| format!("Thiếu tệp {} trong gói ONNX Runtime: {e}", entry.file_name))?;
        let mut buf = Vec::with_capacity(entry.size_bytes as usize);
        zf.read_to_end(&mut buf)
            .map_err(|e| format!("Lỗi giải nén {}: {e}", entry.file_name))?;
        if buf.len() as u64 != entry.size_bytes {
            return Err(format!(
                "Kích thước tệp {} không khớp sau khi giải nén",
                entry.file_name
            ));
        }
        let hex = sha256_bytes_hex(&buf);
        if !hex.eq_ignore_ascii_case(entry.sha256) {
            return Err(format!(
                "Kiểm tra SHA-256 thất bại cho {} sau khi giải nén",
                entry.file_name
            ));
        }

        let dest = dest_dir.join(entry.file_name);
        let part = dest_dir.join(format!("{}.part", entry.file_name));
        std::fs::write(&part, &buf)
            .map_err(|e| format!("Không ghi được tệp {}: {e}", entry.file_name))?;
        if dest.exists() {
            let _ = std::fs::remove_file(&dest);
        }
        std::fs::rename(&part, &dest)
            .map_err(|e| format!("Không lưu được tệp {}: {e}", entry.file_name))?;
    }
    Ok(())
}

pub struct LocalOcrManager {
    engine: StdMutex<Option<Arc<StdMutex<LocalOcrEngine>>>>,
    idle_gen: AtomicU64,
    downloading: AtomicBool,
    download_lock: AsyncMutex<()>,
}

impl LocalOcrManager {
    pub fn new() -> Self {
        Self {
            engine: StdMutex::new(None),
            idle_gen: AtomicU64::new(0),
            downloading: AtomicBool::new(false),
            download_lock: AsyncMutex::new(()),
        }
    }

    pub fn status(&self, data_root: &Path) -> LocalOcrStatusDto {
        let dir = local_ocr_model_dir(data_root);
        LocalOcrStatusDto {
            installed: are_local_ocr_models_installed(data_root),
            downloading: self.downloading.load(Ordering::SeqCst),
            total_bytes: total_local_ocr_model_bytes(),
            installed_bytes: installed_local_ocr_bytes(data_root),
            model_dir: dir.to_string_lossy().into_owned(),
            version: LOCAL_OCR_MODEL_PACK_VERSION.to_string(),
        }
    }

    pub fn unload_engine(&self) {
        self.idle_gen.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.engine.lock() {
            *guard = None;
        }
    }

    pub fn delete_models(&self, data_root: &Path) -> Result<LocalOcrStatusDto, String> {
        let _dl_guard = self
            .download_lock
            .try_lock()
            .map_err(|_| "Đang tải mô hình OCR tiếng Việt, vui lòng đợi hoàn tất rồi thử xóa lại.".to_string())?;
        self.unload_engine();
        let dir = local_ocr_model_dir(data_root);
        if dir.exists() {
            for asset in LOCAL_OCR_MODEL_ASSETS {
                let p = dir.join(asset.file_name);
                if p.exists() {
                    std::fs::remove_file(&p)
                        .map_err(|e| format!("Không xóa được tệp {}: {e}", asset.file_name))?;
                }
            }
            for rt in LOCAL_OCR_RUNTIME_EXTRACTS {
                let p = dir.join(rt.file_name);
                if p.exists() {
                    let _ = std::fs::remove_file(&p);
                }
            }
            let _ = std::fs::remove_dir(&dir);
        }
        Ok(self.status(data_root))
    }

    pub async fn ensure_downloaded<F>(
        &self,
        data_root: &Path,
        relay_cfg: &RelayConfig,
        mut on_progress: F,
    ) -> Result<LocalOcrStatusDto, String>
    where
        F: FnMut(LocalOcrDownloadProgressDto),
    {
        let _guard = self.download_lock.lock().await;
        if are_local_ocr_models_installed(data_root) {
            let total = total_local_ocr_model_bytes();
            on_progress(LocalOcrDownloadProgressDto {
                stage: "ready".into(),
                file_name: String::new(),
                downloaded_bytes: total,
                total_bytes: total,
                percent: 100,
            });
            return Ok(self.status(data_root));
        }

        self.downloading.store(true, Ordering::SeqCst);
        let res = self
            .download_all_assets(data_root, relay_cfg, &mut on_progress)
            .await;
        self.downloading.store(false, Ordering::SeqCst);
        res?;
        Ok(self.status(data_root))
    }

    async fn stream_verified_file<F>(
        client: &reqwest::Client,
        asset: &LocalOcrModelAsset,
        part_path: &Path,
        completed_before: u64,
        total_bytes: u64,
        on_progress: &mut F,
    ) -> Result<u64, String>
    where
        F: FnMut(LocalOcrDownloadProgressDto),
    {
        let _ = tokio::fs::remove_file(part_path).await;

        on_progress(LocalOcrDownloadProgressDto {
            stage: "downloading".into(),
            file_name: asset.file_name.into(),
            downloaded_bytes: completed_before,
            total_bytes,
            percent: ((completed_before * 100) / total_bytes.max(1)).min(99) as u8,
        });

        let resp = client
            .get(asset.url)
            .send()
            .await
            .map_err(|e| format!("Không tải được {} ({e})", asset.file_name))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Máy chủ trả về mã {} khi tải {}",
                resp.status().as_u16(),
                asset.file_name
            ));
        }

        let mut file = tokio::fs::File::create(part_path)
            .await
            .map_err(|e| format!("Không tạo được tệp tạm {}: {e}", asset.file_name))?;
        let mut hasher = Sha256::new();
        let mut written: u64 = 0;
        let mut last_emit = Instant::now();
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res
                .map_err(|e| format!("Lỗi đường truyền khi tải {}: {e}", asset.file_name))?;
            written = written.saturating_add(chunk.len() as u64);
            if written > MAX_LOCAL_OCR_DOWNLOAD_BYTES {
                let _ = tokio::fs::remove_file(part_path).await;
                return Err(format!(
                    "Tệp {} vượt quá kích thước an toàn cho phép",
                    asset.file_name
                ));
            }
            hasher.update(&chunk);
            if let Err(e) = file.write_all(&chunk).await {
                let _ = tokio::fs::remove_file(part_path).await;
                return Err(format!("Không ghi được tệp {}: {e}", asset.file_name));
            }
            if last_emit.elapsed() >= Duration::from_millis(80) {
                last_emit = Instant::now();
                let cur_total = completed_before.saturating_add(written).min(total_bytes);
                let pct = ((cur_total * 100) / total_bytes.max(1)).min(99) as u8;
                on_progress(LocalOcrDownloadProgressDto {
                    stage: "downloading".into(),
                    file_name: asset.file_name.into(),
                    downloaded_bytes: cur_total,
                    total_bytes,
                    percent: pct,
                });
            }
        }

        file.flush()
            .await
            .map_err(|e| format!("Lỗi hoàn tất ghi {}: {e}", asset.file_name))?;
        drop(file);

        let digest = hasher.finalize();
        let mut computed_hex = String::with_capacity(64);
        for b in digest {
            computed_hex.push_str(&format!("{b:02x}"));
        }
        if !computed_hex.eq_ignore_ascii_case(asset.sha256) {
            let _ = tokio::fs::remove_file(part_path).await;
            return Err(format!(
                "Kiểm tra toàn vẹn SHA-256 thất bại cho {}. Vui lòng thử tải lại.",
                asset.file_name
            ));
        }

        Ok(written)
    }

    async fn download_all_assets<F>(
        &self,
        data_root: &Path,
        relay_cfg: &RelayConfig,
        on_progress: &mut F,
    ) -> Result<(), String>
    where
        F: FnMut(LocalOcrDownloadProgressDto),
    {
        let dir = local_ocr_model_dir(data_root);
        ensure_private_dir(&dir)
            .map_err(|e| format!("Không tạo được thư mục lưu model OCR: {e}"))?;

        let builder = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(180))
            .user_agent("TezaDesktop-LocalOCR/2.0");
        let builder = relay_cfg
            .apply_to_client_builder(builder)
            .map_err(|e| format!("Lỗi cấu hình kết nối mạng cho tải model OCR: {e}"))?;
        let client = builder
            .build()
            .map_err(|e| format!("Không khởi tạo được kết nối tải model OCR: {e}"))?;

        let total_bytes = total_local_ocr_model_bytes();
        let mut completed_before: u64 = 0;

        for asset in LOCAL_OCR_MODEL_ASSETS {
            let dest = dir.join(asset.file_name);
            let verified_existing = std::fs::metadata(&dest)
                .ok()
                .filter(|m| m.is_file() && m.len() == asset.size_bytes)
                .and_then(|_| sha256_file_hex(&dest).ok())
                .is_some_and(|h| h.eq_ignore_ascii_case(asset.sha256));
            if verified_existing {
                completed_before = completed_before.saturating_add(asset.size_bytes);
                let pct = ((completed_before * 100) / total_bytes.max(1)).min(99) as u8;
                on_progress(LocalOcrDownloadProgressDto {
                    stage: "downloading".into(),
                    file_name: asset.file_name.into(),
                    downloaded_bytes: completed_before,
                    total_bytes,
                    percent: pct,
                });
                continue;
            }

            let part_path = dir.join(format!("{}.part", asset.file_name));
            let written = Self::stream_verified_file(
                &client,
                asset,
                &part_path,
                completed_before,
                total_bytes,
                on_progress,
            )
            .await?;

            if dest.exists() {
                let _ = tokio::fs::remove_file(&dest).await;
            }
            tokio::fs::rename(&part_path, &dest)
                .await
                .map_err(|e| format!("Không lưu được tệp model {}: {e}", asset.file_name))?;
            completed_before = completed_before.saturating_add(written);
        }

        let runtime_verified = LOCAL_OCR_RUNTIME_EXTRACTS.iter().all(|entry| {
            let p = dir.join(entry.file_name);
            std::fs::metadata(&p)
                .ok()
                .filter(|m| m.is_file() && m.len() == entry.size_bytes)
                .and_then(|_| sha256_file_hex(&p).ok())
                .is_some_and(|h| h.eq_ignore_ascii_case(entry.sha256))
        });

        if !runtime_verified {
            let whl_part = dir.join(format!("{}.part", LOCAL_OCR_RUNTIME_WHEEL.file_name));
            let _ = Self::stream_verified_file(
                &client,
                &LOCAL_OCR_RUNTIME_WHEEL,
                &whl_part,
                completed_before,
                total_bytes,
                on_progress,
            )
            .await?;

            let whl_for_extract = whl_part.clone();
            let dir_for_extract = dir.clone();
            let extract_res = tokio::task::spawn_blocking(move || {
                extract_ort_runtime_from_wheel(&whl_for_extract, &dir_for_extract)
            })
            .await
            .map_err(|e| format!("Lỗi tác vụ giải nén ONNX Runtime: {e}"))?;
            let _ = tokio::fs::remove_file(&whl_part).await;
            extract_res?;
        }

        on_progress(LocalOcrDownloadProgressDto {
            stage: "ready".into(),
            file_name: String::new(),
            downloaded_bytes: total_bytes,
            total_bytes,
            percent: 100,
        });
        Ok(())
    }

    pub async fn recognize_rgba(
        self: &Arc<Self>,
        data_root: &Path,
        width: u32,
        height: u32,
        rgba: Vec<u8>,
        ai_available: bool,
    ) -> Result<OcrResultDto, String> {
        if !are_local_ocr_models_installed(data_root) {
            return Err("Bộ OCR Tiếng Việt cục bộ chưa được cài đầy đủ.".into());
        }

        let existing = self.engine.lock().ok().and_then(|g| g.clone());
        let dir = local_ocr_model_dir(data_root);
        let mgr_for_load = Arc::clone(self);

        let (text, lines, boxes, elapsed_ms) = tokio::task::spawn_blocking(move || {
            let engine_arc = match existing {
                Some(eng) => eng,
                None => {
                    let built = Arc::new(StdMutex::new(build_local_ocr_engine_from_dir(&dir)?));
                    if let Ok(mut guard) = mgr_for_load.engine.lock() {
                        *guard = Some(Arc::clone(&built));
                    }
                    built
                }
            };
            let mut engine = engine_arc
                .lock()
                .map_err(|_| "Lỗi khóa phiên OCR Tiếng Việt cục bộ".to_string())?;
            engine.run_on_rgba(width, height, &rgba)
        })
        .await
        .map_err(|e| format!("Lỗi tác vụ OCR Tiếng Việt cục bộ: {e}"))??;

        let gen = self.idle_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let mgr_idle = Arc::clone(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(LOCAL_OCR_IDLE_UNLOAD_SECS)).await;
            if mgr_idle.idle_gen.load(Ordering::SeqCst) == gen {
                if let Ok(mut guard) = mgr_idle.engine.lock() {
                    *guard = None;
                }
            }
        });

        let label = format!("PP-OCRv5 Tiếng Việt • ORT ({elapsed_ms} ms)");
        Ok(OcrResultDto {
            text,
            lines,
            boxes,
            language_tag: "vi".to_string(),
            available_languages: Vec::new(),
            engine: "local_vi_onnx".to_string(),
            engine_label: label,
            ai_available,
            local_vi_installed: true,
            warning: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vi_dictionary_loader_preserves_positional_duplicates_blank_and_space() {
        let sample_dict = "\u{FEFF}0\r\n1\na\n:\n\"\n\\\na\nế\nệ\nữ\nợ\n";
        let tokens = load_vi_dictionary_tokens(sample_dict).expect("valid dict");
        assert_eq!(tokens.len(), 13);
        assert_eq!(tokens[0], "");
        assert_eq!(tokens[1], "0");
        assert_eq!(tokens[3], "a");
        assert_eq!(tokens[7], "a");
        assert_eq!(tokens[8], "ế");
        assert_eq!(tokens[11], "ợ");
        assert_eq!(tokens[12], " ");
    }

    #[test]
    fn ctc_decoder_collapses_repeats_splits_on_blank_and_handles_logits_and_probs() {
        let dict = vec![
            "".to_string(),
            "T".to_string(),
            "ế".to_string(),
            "t".to_string(),
        ];
        let probs = vec![
            0.05, 0.90, 0.03, 0.02,
            0.05, 0.85, 0.05, 0.05,
            0.90, 0.04, 0.03, 0.03,
            0.02, 0.03, 0.92, 0.03,
            0.02, 0.02, 0.04, 0.92,
        ];
        let (text, conf) = decode_ctc_sequence(&probs, 5, 4, &dict);
        assert_eq!(text, "Tết");
        assert!(conf > 0.89 && conf <= 1.0);

        let logits = vec![
            -2.0, 5.0, -1.0, -1.0,
            6.0, -1.0, -1.0, -1.0,
            -1.0, 4.5, -1.0, -1.0,
        ];
        let (text2, conf2) = decode_ctc_sequence(&logits, 3, 4, &dict);
        assert_eq!(text2, "TT");
        assert!(conf2 > 0.95);
    }

    #[test]
    fn group_positioned_boxes_clusters_rows_and_preserves_table_tabs() {
        let boxes = vec![
            PositionedOcrBox {
                text: "1.500.000đ".into(),
                min_x: 240.0,
                max_x: 340.0,
                min_y: 12.0,
                max_y: 32.0,
            },
            PositionedOcrBox {
                text: "Báo cáo".into(),
                min_x: 10.0,
                max_x: 80.0,
                min_y: 10.0,
                max_y: 30.0,
            },
            PositionedOcrBox {
                text: "tiến độ".into(),
                min_x: 90.0,
                max_x: 150.0,
                min_y: 11.0,
                max_y: 31.0,
            },
            PositionedOcrBox {
                text: "Dòng thứ hai".into(),
                min_x: 12.0,
                max_x: 140.0,
                min_y: 52.0,
                max_y: 72.0,
            },
        ];
        let lines = group_positioned_boxes_into_lines(boxes);
        assert_eq!(
            lines,
            vec![
                "Báo cáo tiến độ\t1.500.000đ".to_string(),
                "Dòng thứ hai".to_string()
            ]
        );
    }

    #[test]
    fn to_normalized_ocr_boxes_unpads_unscales_and_orders_reading_flow() {
        let boxes = vec![
            PositionedOcrBox {
                text: "Dòng 2".into(),
                min_x: 20.0 + 20.0,
                max_x: 20.0 + 120.0,
                min_y: 20.0 + 60.0,
                max_y: 20.0 + 80.0,
            },
            PositionedOcrBox {
                text: "Phải".into(),
                min_x: 20.0 + 200.0,
                max_x: 20.0 + 300.0,
                min_y: 20.0 + 10.0,
                max_y: 20.0 + 30.0,
            },
            PositionedOcrBox {
                text: "Trái".into(),
                min_x: 20.0 + 20.0,
                max_x: 20.0 + 100.0,
                min_y: 20.0 + 10.0,
                max_y: 20.0 + 30.0,
            },
        ];
        let norm = to_normalized_ocr_boxes(boxes, 200, 100, 20, true);
        assert_eq!(norm.len(), 3);
        assert_eq!(norm[0].text, "Trái");
        assert!((norm[0].x - 0.05).abs() < 1e-6);
        assert!((norm[0].y - 0.05).abs() < 1e-6);
        assert!((norm[0].width - 0.20).abs() < 1e-6);
        assert!((norm[0].height - 0.10).abs() < 1e-6);
        assert_eq!(norm[1].text, "Phải");
        assert_eq!(norm[2].text, "Dòng 2");
    }

    #[test]
    fn ort_load_error_formatter_classifies_vc_redist_antivirus_and_arch() {
        let missing_vc = format_ort_load_error_with_code(126, &["msvcp140.dll", "vcruntime140_1.dll"]);
        assert!(missing_vc.contains("msvcp140.dll"));
        assert!(missing_vc.contains("vc_redist.x64.exe"));
        assert!(missing_vc.contains("126"));

        let old_vc = format_ort_load_error_with_code(127, &[]);
        assert!(old_vc.contains("Visual C++ 2015–2022"));
        assert!(old_vc.contains("127"));

        let blocked = format_ort_load_error_with_code(4551, &[]);
        assert!(blocked.contains("Smart App Control"));
        assert!(blocked.contains("4551"));

        let bad_arch = format_ort_load_error_with_code(193, &[]);
        assert!(bad_arch.contains("193"));
        assert!(bad_arch.contains("ARM64"));
    }

    #[test]
    #[ignore]
    fn live_vietnamese_ppocrv5_e2e_accuracy_and_speed() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let data_root = PathBuf::from(r"H:\litechat\build\local\tmp\live_ocr_bench");
        let mgr = Arc::new(LocalOcrManager::new());
        let relay = RelayConfig::default();

        let dl_start = Instant::now();
        let status = rt
            .block_on(mgr.ensure_downloaded(&data_root, &relay, |_| {}))
            .expect("model + runtime download & sha256 verification should succeed");
        assert!(status.installed);
        println!(
            "DOWNLOAD/VERIFY: {} bytes in {} ms",
            status.installed_bytes,
            dl_start.elapsed().as_millis()
        );

        for name in ["sample_vi_light.png", "sample_vi_dark.png", "sample_vi_large.png"] {
            let p = data_root.join(name);
            if !p.exists() {
                continue;
            }
            let img = image::open(&p).expect("open rendered test png").to_rgba8();
            let (w, h) = img.dimensions();
            let t0 = Instant::now();
            let res = rt
                .block_on(mgr.recognize_rgba(&data_root, w, h, img.into_raw(), false))
                .expect("local_ocr recognize should succeed");
            println!(
                "=== {} ({}x{}) wall={} ms ===",
                name,
                w,
                h,
                t0.elapsed().as_millis()
            );
            println!("ENGINE: {}", res.engine_label);
            println!("TEXT:\n{}", res.text);
            assert!(
                !res.text.trim().is_empty(),
                "expected non-empty OCR for {name}"
            );
        }
        mgr.unload_engine();
    }
}
