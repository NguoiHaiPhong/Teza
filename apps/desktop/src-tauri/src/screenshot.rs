//! Native Windows screen capture (multi-monitor + virtual desktop) and instant
//! interactive region-snipping overlay encoded to PNG data URL or native clipboard.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};

static REGION_CAPTURE_ACTIVE: AtomicBool = AtomicBool::new(false);

struct RegionCaptureGuard;
impl Drop for RegionCaptureGuard {
    fn drop(&mut self) {
        REGION_CAPTURE_ACTIVE.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindowSnapRectDto {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub title: String,
}

#[derive(Debug, Clone)]
pub struct DesktopSnapshotRaw {
    pub vx: i32,
    pub vy: i32,
    pub vw: u32,
    pub vh: u32,
    pub monitors: Vec<MonitorInfoDto>,
    pub window_rects: Vec<WindowSnapRectDto>,
    pub image_path: std::path::PathBuf,
    pub initial_cursor_x: i32,
    pub initial_cursor_y: i32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MonitorInfoDto {
    pub index: usize,
    pub label: String,
    pub left: i32,
    pub top: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScreenCaptureDto {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub monitors: Vec<MonitorInfoDto>,
    pub active_monitor_index: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RegionOverlayLabels {
    pub hint: String,
    pub attach: String,
    pub edit: String,
    pub copy: String,
    pub cancel: String,
    pub monitor_prefix: String,
}

impl Default for RegionOverlayLabels {
    fn default() -> Self {
        Self {
            hint: "Kéo để chọn vùng chụp  •  Nhấp đúp / Ctrl+A chụp cả màn hình  •  Esc hủy".into(),
            attach: "Đính kèm".into(),
            edit: "Chỉnh sửa".into(),
            copy: "Sao chép".into(),
            cancel: "Hủy".into(),
            monitor_prefix: "Màn hình".into(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct RegionCaptureDto {
    pub cancelled: bool,
    /// `"attach"` | `"edit"` | `"copy"` | `"cancel"`
    pub action: String,
    pub data_url: Option<String>,
    pub width: u32,
    pub height: u32,
    pub monitors: Vec<MonitorInfoDto>,
    pub active_monitor_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PixelRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl PixelRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_points(x1: i32, y1: i32, x2: i32, y2: i32) -> Self {
        let (left, right) = if x1 <= x2 { (x1, x2) } else { (x2, x1) };
        let (top, bottom) = if y1 <= y2 { (y1, y2) } else { (y2, y1) };
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(self) -> i32 {
        self.right.saturating_sub(self.left)
    }

    pub const fn height(self) -> i32 {
        self.bottom.saturating_sub(self.top)
    }

    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub fn normalized(self) -> Self {
        Self::from_points(self.left, self.top, self.right, self.bottom)
    }

    pub fn clamped_to(self, bounds: Self) -> Self {
        let n = self.normalized();
        let left = n.left.clamp(bounds.left, bounds.right);
        let right = n.right.clamp(bounds.left, bounds.right);
        let top = n.top.clamp(bounds.top, bounds.bottom);
        let bottom = n.bottom.clamp(bounds.top, bounds.bottom);
        Self {
            left,
            top,
            right,
            bottom,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResizeHandle {
    NorthWest,
    North,
    NorthEast,
    East,
    SouthEast,
    South,
    SouthWest,
    West,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectionHit {
    None,
    Move,
    Handle(ResizeHandle),
}

/// Convert a 32-bit BGRA pixel buffer (Windows DIB) into opaque RGBA (`alpha = 255`).
pub fn bgra_to_rgba_opaque(bgra: &[u8]) -> Result<Vec<u8>, String> {
    if !bgra.len().is_multiple_of(4) {
        return Err("Bộ đệm pixel BGRA không hợp lệ".into());
    }
    let mut rgba = Vec::with_capacity(bgra.len());
    let (chunks, _) = bgra.as_chunks::<4>();
    for px in chunks {
        rgba.push(px[2]);
        rgba.push(px[1]);
        rgba.push(px[0]);
        rgba.push(255);
    }
    Ok(rgba)
}

/// Crop a sub-rectangle from a top-down 32-bit BGRA buffer directly into opaque RGBA.
pub fn crop_bgra_to_rgba(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    crop: PixelRect,
) -> Result<(u32, u32, Vec<u8>), String> {
    if src_w == 0 || src_h == 0 {
        return Err("Ảnh nguồn không hợp lệ".into());
    }
    let expected = (src_w as usize)
        .checked_mul(src_h as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Kích thước ảnh nguồn vượt giới hạn bộ nhớ".to_string())?;
    if bgra.len() < expected {
        return Err("Bộ đệm pixel nguồn nhỏ hơn kích thước ảnh".into());
    }

    let bounds = PixelRect::new(0, 0, src_w as i32, src_h as i32);
    let rect = crop.clamped_to(bounds);
    let cw = rect.width();
    let ch = rect.height();
    if cw <= 0 || ch <= 0 {
        return Err("Vùng chọn ảnh quá nhỏ".into());
    }
    let crop_w = cw as u32;
    let crop_h = ch as u32;
    let out_len = (crop_w as usize)
        .checked_mul(crop_h as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Kích thước vùng cắt vượt giới hạn bộ nhớ".to_string())?;
    let mut rgba = Vec::with_capacity(out_len);
    let stride = (src_w as usize) * 4;
    let row_start_byte = (rect.left as usize) * 4;
    let row_byte_len = (crop_w as usize) * 4;

    for row in (rect.top as usize)..(rect.bottom as usize) {
        let start = row * stride + row_start_byte;
        let slice = &bgra[start..start + row_byte_len];
        let (chunks, _) = slice.as_chunks::<4>();
        for px in chunks {
            rgba.push(px[2]);
            rgba.push(px[1]);
            rgba.push(px[0]);
            rgba.push(255);
        }
    }
    Ok((crop_w, crop_h, rgba))
}

/// Produce a ~50%-darkened BGRA buffer for the frozen overlay veil in one fast pass.
pub fn dim_bgra_pixels(src_bgra: &[u8], dst_bgra: &mut [u8]) {
    let len = src_bgra.len().min(dst_bgra.len()) & !3usize;
    let (src_chunks, _) = src_bgra[..len].as_chunks::<4>();
    let (dst_chunks, _) = dst_bgra[..len].as_chunks_mut::<4>();
    for (s, d) in src_chunks.iter().zip(dst_chunks.iter_mut()) {
        // ~46% brightness gives strong contrast for the crisp bright selection cutout.
        d[0] = ((s[0] as u16 * 118) >> 8) as u8;
        d[1] = ((s[1] as u16 * 118) >> 8) as u8;
        d[2] = ((s[2] as u16 * 118) >> 8) as u8;
        d[3] = 255;
    }
}

/// Find the monitor containing virtual-screen coordinate `(screen_x, screen_y)`,
/// falling back to the nearest monitor by clamped distance, then primary/index 0.
pub fn find_monitor_at_point(
    monitors: &[MonitorInfoDto],
    screen_x: i32,
    screen_y: i32,
) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }
    if let Some(idx) = monitors.iter().position(|m| {
        let right = m.left.saturating_add(m.width as i32);
        let bottom = m.top.saturating_add(m.height as i32);
        screen_x >= m.left && screen_x < right && screen_y >= m.top && screen_y < bottom
    }) {
        return Some(idx);
    }
    monitors
        .iter()
        .enumerate()
        .min_by_key(|(_, m)| {
            let right = m.left.saturating_add((m.width as i32).saturating_sub(1));
            let bottom = m.top.saturating_add((m.height as i32).saturating_sub(1));
            let dx = (screen_x - screen_x.clamp(m.left, right)) as i64;
            let dy = (screen_y - screen_y.clamp(m.top, bottom)) as i64;
            dx * dx + dy * dy
        })
        .map(|(i, _)| i)
        .or_else(|| monitors.iter().position(|m| m.is_primary))
        .or(Some(0))
}

/// Compute the floating action toolbar rectangle, guaranteed to stay inside `monitor_bounds`.
pub fn compute_toolbar_rect(
    sel: PixelRect,
    monitor_bounds: PixelRect,
    toolbar_w: i32,
    toolbar_h: i32,
    gap: i32,
) -> PixelRect {
    let margin = 8;
    let min_x = monitor_bounds.left + margin;
    let max_x = (monitor_bounds.right - toolbar_w - margin).max(min_x);
    let left = (sel.right - toolbar_w).clamp(min_x, max_x);

    let below_top = sel.bottom + gap;
    let above_top = sel.top - gap - toolbar_h;
    let top = if below_top + toolbar_h <= monitor_bounds.bottom - margin {
        below_top
    } else if above_top >= monitor_bounds.top + margin {
        above_top
    } else {
        let min_y = monitor_bounds.top + margin;
        let max_y = (monitor_bounds.bottom - toolbar_h - margin).max(min_y);
        (sel.bottom - toolbar_h - gap).clamp(min_y, max_y)
    };

    PixelRect::new(left, top, left + toolbar_w, top + toolbar_h)
}

/// Compute the live `W × H` pixel badge position, guaranteed to stay inside `monitor_bounds`.
pub fn compute_size_badge_pos(
    sel: PixelRect,
    monitor_bounds: PixelRect,
    badge_w: i32,
    badge_h: i32,
) -> (i32, i32) {
    let margin = 8;
    let min_x = monitor_bounds.left + margin;
    let max_x = (monitor_bounds.right - badge_w - margin).max(min_x);
    let x = sel.left.clamp(min_x, max_x);

    let above_y = sel.top - badge_h - 6;
    let y = if above_y >= monitor_bounds.top + margin {
        above_y
    } else {
        let min_y = monitor_bounds.top + margin;
        let max_y = (monitor_bounds.bottom - badge_h - margin).max(min_y);
        (sel.top + 8).clamp(min_y, max_y)
    };
    (x, y)
}

/// Hit-test the 8 resize handles and interior move region of a finalized selection box.
pub fn hit_test_selection_handle(sel: PixelRect, x: i32, y: i32, radius: i32) -> SelectionHit {
    let r = radius.max(4);
    let mx = (sel.left + sel.right) / 2;
    let my = (sel.top + sel.bottom) / 2;
    let handles = [
        (sel.left, sel.top, ResizeHandle::NorthWest),
        (sel.right, sel.top, ResizeHandle::NorthEast),
        (sel.right, sel.bottom, ResizeHandle::SouthEast),
        (sel.left, sel.bottom, ResizeHandle::SouthWest),
        (mx, sel.top, ResizeHandle::North),
        (sel.right, my, ResizeHandle::East),
        (mx, sel.bottom, ResizeHandle::South),
        (sel.left, my, ResizeHandle::West),
    ];
    for (hx, hy, handle) in handles {
        if (x - hx).abs() <= r && (y - hy).abs() <= r {
            return SelectionHit::Handle(handle);
        }
    }
    if sel.contains(x, y) {
        SelectionHit::Move
    } else {
        SelectionHit::None
    }
}

/// Apply a handle drag delta to a starting selection rectangle, keeping it within `bounds`.
pub fn apply_resize_handle(
    start: PixelRect,
    handle: ResizeHandle,
    dx: i32,
    dy: i32,
    bounds: PixelRect,
) -> PixelRect {
    let mut left = start.left;
    let mut top = start.top;
    let mut right = start.right;
    let mut bottom = start.bottom;
    match handle {
        ResizeHandle::NorthWest => {
            left += dx;
            top += dy;
        }
        ResizeHandle::North => {
            top += dy;
        }
        ResizeHandle::NorthEast => {
            right += dx;
            top += dy;
        }
        ResizeHandle::East => {
            right += dx;
        }
        ResizeHandle::SouthEast => {
            right += dx;
            bottom += dy;
        }
        ResizeHandle::South => {
            bottom += dy;
        }
        ResizeHandle::SouthWest => {
            left += dx;
            bottom += dy;
        }
        ResizeHandle::West => {
            left += dx;
        }
    }
    let mut out = PixelRect::from_points(left, top, right, bottom).clamped_to(bounds);
    if out.width() < 4 {
        out.right = (out.left + 4).min(bounds.right);
        out.left = (out.right - 4).max(bounds.left);
    }
    if out.height() < 4 {
        out.bottom = (out.top + 4).min(bounds.bottom);
        out.top = (out.bottom - 4).max(bounds.top);
    }
    out
}

/// Move a selection rectangle by `(dx, dy)` while keeping its exact size inside `bounds`.
pub fn apply_move_rect(start: PixelRect, dx: i32, dy: i32, bounds: PixelRect) -> PixelRect {
    let w = start.width().min(bounds.width()).max(1);
    let h = start.height().min(bounds.height()).max(1);
    let max_left = (bounds.right - w).max(bounds.left);
    let max_top = (bounds.bottom - h).max(bounds.top);
    let left = (start.left + dx).clamp(bounds.left, max_left);
    let top = (start.top + dy).clamp(bounds.top, max_top);
    PixelRect::new(left, top, left + w, top + h)
}

/// Encode an RGBA buffer as lossless PNG bytes.
pub fn encode_rgba_png_bytes(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err("Kích thước ảnh chụp màn hình vượt giới hạn cho phép".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Kích thước ảnh vượt giới hạn bộ nhớ".to_string())?;
    if rgba.len() != expected {
        return Err("Dữ liệu pixel RGBA không khớp kích thước ảnh".into());
    }

    let mut png_bytes = Vec::with_capacity((expected / 8).max(1024));
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("Lỗi tạo header PNG: {e}"))?;
        writer
            .write_image_data(rgba)
            .map_err(|e| format!("Lỗi nén ảnh PNG: {e}"))?;
    }
    Ok(png_bytes)
}

/// Encode an RGBA buffer as a lossless `data:image/png;base64,...` URI.
pub fn encode_rgba_png_data_url(width: u32, height: u32, rgba: &[u8]) -> Result<String, String> {
    let png_bytes = encode_rgba_png_bytes(width, height, rgba)?;
    Ok(format!("data:image/png;base64,{}", B64.encode(&png_bytes)))
}

/// Bilinear 2x upscale for small RGBA screenshots before Windows WinRT OCR so small UI fonts
/// recognize accurately.
pub fn upscale_rgba_2x(width: u32, height: u32, rgba: &[u8]) -> (u32, u32, Vec<u8>) {
    if width == 0 || height == 0 {
        return (width, height, rgba.to_vec());
    }
    let dst_w = width.saturating_mul(2);
    let dst_h = height.saturating_mul(2);
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if rgba.len() < expected || dst_w > 8192 || dst_h > 8192 {
        return (width, height, rgba.to_vec());
    }
    let mut out = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
    let src_w_max = (width - 1) as usize;
    let src_h_max = (height - 1) as usize;
    let src_stride = width as usize;

    for dy in 0..dst_h as usize {
        let sy_f = (dy as f64 + 0.5) * 0.5 - 0.5;
        let y0 = sy_f.floor().max(0.0) as usize;
        let y1 = (y0 + 1).min(src_h_max);
        let fy = (sy_f - y0 as f64).clamp(0.0, 1.0);
        let row0 = y0 * src_stride;
        let row1 = y1 * src_stride;
        for dx in 0..dst_w as usize {
            let sx_f = (dx as f64 + 0.5) * 0.5 - 0.5;
            let x0 = sx_f.floor().max(0.0) as usize;
            let x1 = (x0 + 1).min(src_w_max);
            let fx = (sx_f - x0 as f64).clamp(0.0, 1.0);

            let i00 = (row0 + x0) * 4;
            let i10 = (row0 + x1) * 4;
            let i01 = (row1 + x0) * 4;
            let i11 = (row1 + x1) * 4;
            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let dst_i = (dy * dst_w as usize + dx) * 4;
            for c in 0..3 {
                let v = f64::from(rgba[i00 + c]) * w00
                    + f64::from(rgba[i10 + c]) * w10
                    + f64::from(rgba[i01 + c]) * w01
                    + f64::from(rgba[i11 + c]) * w11;
                out[dst_i + c] = v.round().clamp(0.0, 255.0) as u8;
            }
            out[dst_i + 3] = 255;
        }
    }
    (dst_w, dst_h, out)
}

/// Write a top-down 32-bit BGRA desktop buffer into a standard lossless 24-bit bottom-up BMP file.
/// Uncompressed BMP skips zlib compression (~2-4ms for 1080p) and preserves exact pixel colors
/// for the overlay magnifier loupe.
pub fn write_topdown_bgra_as_bmp(
    width: u32,
    height: u32,
    bgra: &[u8],
    out_path: &std::path::Path,
) -> Result<(), String> {
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err("Kích thước ảnh chụp màn hình vượt giới hạn cho phép".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Kích thước ảnh vượt giới hạn bộ nhớ".to_string())?;
    if bgra.len() < expected {
        return Err("Bộ đệm pixel BGRA không đủ dữ liệu".into());
    }

    let row_bytes = (width as usize) * 3;
    let row_stride = (row_bytes + 3) & !3usize;
    let pixel_data_size = row_stride
        .checked_mul(height as usize)
        .ok_or_else(|| "Kích thước BMP vượt giới hạn".to_string())?;
    let file_size = 54usize
        .checked_add(pixel_data_size)
        .ok_or_else(|| "Kích thước tệp BMP vượt giới hạn".to_string())?;
    let file_size_u32 =
        u32::try_from(file_size).map_err(|_| "Kích thước tệp BMP vượt giới hạn 4 GiB".to_string())?;
    let pixel_size_u32 = u32::try_from(pixel_data_size)
        .map_err(|_| "Kích thước dữ liệu BMP vượt giới hạn".to_string())?;

    let mut buf = Vec::with_capacity(file_size);
    // BITMAPFILEHEADER (14 bytes)
    buf.extend_from_slice(b"BM");
    buf.extend_from_slice(&file_size_u32.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(&54u32.to_le_bytes());
    // BITMAPINFOHEADER (40 bytes)
    buf.extend_from_slice(&40u32.to_le_bytes());
    buf.extend_from_slice(&(width as i32).to_le_bytes());
    buf.extend_from_slice(&(height as i32).to_le_bytes()); // positive = standard bottom-up
    buf.extend_from_slice(&1u16.to_le_bytes()); // planes
    buf.extend_from_slice(&24u16.to_le_bytes()); // 24-bit BGR
    buf.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
    buf.extend_from_slice(&pixel_size_u32.to_le_bytes());
    buf.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI X
    buf.extend_from_slice(&2835i32.to_le_bytes()); // 72 DPI Y
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());

    let src_stride = (width as usize) * 4;
    let pad = row_stride - row_bytes;
    for y in (0..height as usize).rev() {
        let row = &bgra[y * src_stride..(y + 1) * src_stride];
        let (pixels, _) = row.as_chunks::<4>();
        for px in pixels {
            buf.push(px[0]);
            buf.push(px[1]);
            buf.push(px[2]);
        }
        buf.resize(buf.len() + pad, 0);
    }

    std::fs::write(out_path, &buf).map_err(|e| format!("Không ghi được ảnh nền chụp màn hình: {e}"))
}

const MAX_CAPTURE_SEND_DIMENSION: u32 = 2560;
const CAPTURE_JPEG_PIXEL_THRESHOLD: u64 = 400_000;
const CAPTURE_JPEG_QUALITY: u8 = 92;

static CAPTURE_TEMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Downscale an RGBA buffer proportionally using bilinear interpolation when either dimension
/// exceeds `max_dim`, keeping desktop captures sharp and within Zalo's 2560px HD photo limit.
pub fn downscale_rgba_if_needed(
    width: u32,
    height: u32,
    rgba: &[u8],
    max_dim: u32,
) -> (u32, u32, std::borrow::Cow<'_, [u8]>) {
    if width <= max_dim && height <= max_dim {
        return (width, height, std::borrow::Cow::Borrowed(rgba));
    }
    let scale = (max_dim as f64 / width.max(height) as f64).min(1.0);
    let dst_w = ((width as f64 * scale).round() as u32).clamp(1, max_dim);
    let dst_h = ((height as f64 * scale).round() as u32).clamp(1, max_dim);
    let mut out = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
    let x_ratio = width as f64 / dst_w as f64;
    let y_ratio = height as f64 / dst_h as f64;
    let src_w_max = (width - 1) as usize;
    let src_h_max = (height - 1) as usize;
    let src_stride = width as usize;

    for dy in 0..dst_h as usize {
        let sy_f = (dy as f64 + 0.5) * y_ratio - 0.5;
        let y0 = sy_f.floor().max(0.0) as usize;
        let y1 = (y0 + 1).min(src_h_max);
        let fy = (sy_f - y0 as f64).clamp(0.0, 1.0);
        let row0 = y0 * src_stride;
        let row1 = y1 * src_stride;
        for dx in 0..dst_w as usize {
            let sx_f = (dx as f64 + 0.5) * x_ratio - 0.5;
            let x0 = sx_f.floor().max(0.0) as usize;
            let x1 = (x0 + 1).min(src_w_max);
            let fx = (sx_f - x0 as f64).clamp(0.0, 1.0);

            let i00 = (row0 + x0) * 4;
            let i10 = (row0 + x1) * 4;
            let i01 = (row1 + x0) * 4;
            let i11 = (row1 + x1) * 4;
            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let dst_i = (dy * dst_w as usize + dx) * 4;
            for c in 0..3 {
                let v = f64::from(rgba[i00 + c]) * w00
                    + f64::from(rgba[i10 + c]) * w10
                    + f64::from(rgba[i01 + c]) * w01
                    + f64::from(rgba[i11 + c]) * w11;
                out[dst_i + c] = v.round().clamp(0.0, 255.0) as u8;
            }
            out[dst_i + 3] = 255;
        }
    }
    (dst_w, dst_h, std::borrow::Cow::Owned(out))
}

/// Encode an opaque desktop screenshot RGBA buffer into an optimized upload-ready payload:
/// JPEG (Q92, max 2560px) for full/medium screenshots so Zalo chunked upload takes 1-2 chunks,
/// or lossless PNG for small crops (`<= 400k` px).
pub fn encode_rgba_optimized_bytes(
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Result<(Vec<u8>, &'static str, u32, u32), String> {
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err("Kích thước ảnh chụp màn hình vượt giới hạn cho phép".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Kích thước ảnh vượt giới hạn bộ nhớ".to_string())?;
    if rgba.len() != expected {
        return Err("Dữ liệu pixel RGBA không khớp kích thước ảnh".into());
    }

    let (eff_w, eff_h, eff_rgba) =
        downscale_rgba_if_needed(width, height, rgba, MAX_CAPTURE_SEND_DIMENSION);
    let pixels = u64::from(eff_w) * u64::from(eff_h);

    if pixels > CAPTURE_JPEG_PIXEL_THRESHOLD {
        let mut jpeg_bytes = Vec::with_capacity(((pixels as usize) / 4).max(16 * 1024));
        let encoder = jpeg_encoder::Encoder::new(&mut jpeg_bytes, CAPTURE_JPEG_QUALITY);
        encoder
            .encode(
                &eff_rgba,
                eff_w as u16,
                eff_h as u16,
                jpeg_encoder::ColorType::Rgba,
            )
            .map_err(|e| format!("Lỗi nén ảnh JPEG: {e}"))?;
        if !jpeg_bytes.is_empty() {
            return Ok((jpeg_bytes, "jpg", eff_w, eff_h));
        }
    }

    let mut png_bytes = Vec::with_capacity(((pixels as usize) / 2).max(4096));
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, eff_w, eff_h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("Lỗi tạo header PNG: {e}"))?;
        writer
            .write_image_data(&eff_rgba)
            .map_err(|e| format!("Lỗi nén ảnh PNG: {e}"))?;
    }
    Ok((png_bytes, "png", eff_w, eff_h))
}

fn prune_stale_capture_files(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let cutoff = std::time::SystemTime::now()
        .checked_sub(std::time::Duration::from_secs(3600));
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with("pin_") {
                continue;
            }
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if let (Some(c), Ok(modified)) = (cutoff, meta.modified()) {
            if modified < c {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
}

/// Write an optimized screenshot directly to `out_dir`, bypassing WebView Base64 IPC round-trips.
pub fn write_rgba_optimized_capture_file(
    width: u32,
    height: u32,
    rgba: &[u8],
    out_dir: &std::path::Path,
) -> Result<(std::path::PathBuf, String, u64, u32, u32), String> {
    let (bytes, ext, eff_w, eff_h) = encode_rgba_optimized_bytes(width, height, rgba)?;
    zalo_core::data_dir::ensure_private_dir(out_dir)
        .map_err(|e| format!("Không tạo được thư mục ảnh chụp tạm: {e}"))?;
    prune_stale_capture_files(out_dir);
    let seq = CAPTURE_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let ts_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file_name = format!("screenshot_{ts_ms}.{ext}");
    let disk_name = format!("screenshot_{ts_ms}_{seq}.{ext}");
    let out_path = out_dir.join(disk_name);
    std::fs::write(&out_path, &bytes)
        .map_err(|e| format!("Không ghi được ảnh chụp màn hình: {e}"))?;
    Ok((out_path, file_name, bytes.len() as u64, eff_w, eff_h))
}

pub fn capture_screen(
    owner_hwnd: Option<usize>,
    monitor_index: Option<usize>,
    capture_all: bool,
) -> Result<ScreenCaptureDto, String> {
    #[cfg(target_os = "windows")]
    {
        win32::capture_screen(owner_hwnd, monitor_index, capture_all)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (owner_hwnd, monitor_index, capture_all);
        Err("Chụp ảnh màn hình trực tiếp hiện chỉ hỗ trợ Windows".into())
    }
}

/// Capture the entire virtual desktop into a fast uncompressed BMP file alongside monitor
/// metadata and front-to-back visible window bounds for smart window snapping.
pub fn capture_virtual_desktop_snapshot(
    capture_dir: &std::path::Path,
    exclude_hwnds: &[usize],
) -> Result<DesktopSnapshotRaw, String> {
    #[cfg(target_os = "windows")]
    {
        win32::capture_virtual_desktop_snapshot(capture_dir, exclude_hwnds)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (capture_dir, exclude_hwnds);
        Err("Chụp ảnh màn hình trực tiếp hiện chỉ hỗ trợ Windows".into())
    }
}

/// Position a window at exact physical virtual-screen coordinates as `HWND_TOPMOST` and give it
/// immediate keyboard focus (for pixel-accurate multi-monitor capture overlay).
pub fn position_overlay_window_physical(hwnd: Option<usize>, x: i32, y: i32, w: i32, h: i32) {
    #[cfg(target_os = "windows")]
    {
        if let Some(raw) = hwnd {
            if raw != 0 {
                unsafe {
                    win32::position_topmost_physical(raw as *mut std::ffi::c_void, x, y, w, h, true);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, x, y, w, h);
    }
}

/// Position a floating pinned screenshot window at exact physical coordinates as `HWND_TOPMOST`.
pub fn position_pin_window_physical(hwnd: Option<usize>, x: i32, y: i32, w: i32, h: i32) {
    #[cfg(target_os = "windows")]
    {
        if let Some(raw) = hwnd {
            if raw != 0 {
                unsafe {
                    win32::position_topmost_physical(raw as *mut std::ffi::c_void, x, y, w, h, false);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, x, y, w, h);
    }
}

/// Resize an existing window cleanly in physical pixels without changing its top-left origin.
pub fn resize_window_physical(hwnd: Option<usize>, w: i32, h: i32) {
    #[cfg(target_os = "windows")]
    {
        if let Some(raw) = hwnd {
            if raw != 0 {
                unsafe {
                    win32::resize_physical_keep_pos(raw as *mut std::ffi::c_void, w, h);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (hwnd, w, h);
    }
}

/// Handle for the OS-level Windows global screenshot hotkey listener thread
pub const DEFAULT_CAPTURE_HIDE_HOTKEY: &str = "Ctrl+Shift+S";
pub const DEFAULT_CAPTURE_INCLUDE_HOTKEY: &str = "Ctrl+Alt+D";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParsedHotkeySpec {
    pub modifiers: u32,
    pub vk: u32,
}

/// Parse a user-facing hotkey string (e.g. `"Ctrl+Shift+S"`, `"Ctrl+Alt+D"`, `"Ctrl+F1"`) into
/// Win32 `RegisterHotKey` modifier flags + virtual key code + canonical display label.
/// Returns `Ok(None)` when empty (disabled).
pub fn parse_capture_hotkey_spec(raw: &str) -> Result<Option<(ParsedHotkeySpec, String)>, String> {
    const MOD_ALT_FLAG: u32 = 0x0001;
    const MOD_CONTROL_FLAG: u32 = 0x0002;
    const MOD_SHIFT_FLAG: u32 = 0x0004;

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    let mut has_ctrl = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut main_key: Option<(u32, String)> = None;

    for part in trimmed.split('+') {
        let tok = part.trim();
        if tok.is_empty() {
            return Err("Định dạng phím tắt không hợp lệ".into());
        }
        let upper = tok.to_ascii_uppercase();
        match upper.as_str() {
            "CTRL" | "CONTROL" => has_ctrl = true,
            "ALT" | "OPTION" => has_alt = true,
            "SHIFT" => has_shift = true,
            "WIN" | "META" | "SUPER" | "CMD" | "COMMAND" => {
                return Err("Không hỗ trợ phím Win/Meta cho phím tắt chụp toàn Windows".into());
            }
            _ => {
                if main_key.is_some() {
                    return Err("Mỗi phím tắt chỉ được chứa một phím chính".into());
                }
                let parsed = if upper.len() == 1 {
                    let b = upper.as_bytes()[0];
                    if b.is_ascii_uppercase() || b.is_ascii_digit() {
                        Some((u32::from(b), upper))
                    } else {
                        None
                    }
                } else if let Some(num_str) = upper.strip_prefix('F') {
                    num_str
                        .parse::<u32>()
                        .ok()
                        .filter(|&n| (1..=12).contains(&n))
                        .map(|n| (0x6F + n, format!("F{n}")))
                } else if matches!(upper.as_str(), "PRINTSCREEN" | "PRTSC" | "PRTSCN" | "SNAPSHOT") {
                    Some((0x2C, "PrintScreen".to_string()))
                } else {
                    None
                };
                match parsed {
                    Some(k) => main_key = Some(k),
                    None => {
                        return Err(format!(
                            "Phím '{tok}' không được hỗ trợ (chỉ hỗ trợ A-Z, 0-9, F1-F12, PrintScreen)"
                        ));
                    }
                }
            }
        }
    }

    let Some((vk, key_label)) = main_key else {
        return Err("Thiếu phím chính (A-Z, 0-9, F1-F12 hoặc PrintScreen)".into());
    };
    if !has_ctrl && !has_alt {
        return Err("Phím tắt toàn hệ thống phải kết hợp với Ctrl hoặc Alt".into());
    }

    let mut mods = 0u32;
    let mut parts: Vec<&str> = Vec::with_capacity(4);
    if has_ctrl {
        mods |= MOD_CONTROL_FLAG;
        parts.push("Ctrl");
    }
    if has_alt {
        mods |= MOD_ALT_FLAG;
        parts.push("Alt");
    }
    if has_shift {
        mods |= MOD_SHIFT_FLAG;
        parts.push("Shift");
    }
    parts.push(&key_label);
    Ok(Some((
        ParsedHotkeySpec { modifiers: mods, vk },
        parts.join("+"),
    )))
}

/// Handle for the OS-level Windows global screenshot hotkey listener thread.
pub struct GlobalCaptureHotkeys {
    #[cfg(target_os = "windows")]
    thread_id: std::sync::atomic::AtomicU32,
    #[cfg(target_os = "windows")]
    join_handle: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl GlobalCaptureHotkeys {
    pub fn start_with_specs<F>(
        hide_spec: Option<ParsedHotkeySpec>,
        include_spec: Option<ParsedHotkeySpec>,
        on_trigger: F,
    ) -> (Self, bool, bool)
    where
        F: Fn(bool) + Send + Sync + 'static,
    {
        #[cfg(target_os = "windows")]
        {
            let (tid, hide_ok, include_ok, handle) =
                win32::spawn_global_hotkey_thread(hide_spec, include_spec, on_trigger);
            (
                Self {
                    thread_id: std::sync::atomic::AtomicU32::new(tid),
                    join_handle: std::sync::Mutex::new(handle),
                },
                hide_ok,
                include_ok,
            )
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (hide_spec, include_spec, on_trigger);
            (Self {}, false, false)
        }
    }

    pub fn stop(&self) {
        #[cfg(target_os = "windows")]
        {
            let tid = self.thread_id.swap(0, Ordering::SeqCst);
            if tid != 0 {
                win32::stop_global_hotkey_thread(tid);
            }
            if let Ok(mut guard) = self.join_handle.lock() {
                if let Some(handle) = guard.take() {
                    let _ = handle.join();
                }
            }
        }
    }
}

impl Drop for GlobalCaptureHotkeys {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Best-effort Win32 foreground + keyboard focus activation for a window HWND.
/// Uses `AttachThreadInput` when another thread currently owns the foreground so Windows'
/// foreground lock does not silently drop keyboard focus after hiding/showing windows.
pub fn force_focus_window(hwnd: Option<usize>) {
    #[cfg(target_os = "windows")]
    {
        if let Some(raw) = hwnd {
            if raw != 0 {
                unsafe {
                    win32::force_foreground_focus(raw as *mut std::ffi::c_void);
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = hwnd;
    }
}

/// Freeze the entire virtual desktop across all monitors and launch the native
/// interactive region-selection overlay.
pub fn capture_screen_region(
    labels: RegionOverlayLabels,
    capture_dir: Option<std::path::PathBuf>,
) -> Result<RegionCaptureDto, String> {
    if REGION_CAPTURE_ACTIVE
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(RegionCaptureDto {
            cancelled: true,
            action: "cancel".into(),
            ..Default::default()
        });
    }
    let _guard = RegionCaptureGuard;

    #[cfg(target_os = "windows")]
    {
        win32::capture_screen_region(labels, capture_dir)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (labels, capture_dir);
        Err("Chụp vùng màn hình trực tiếp hiện chỉ hỗ trợ Windows".into())
    }
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::{
        apply_move_rect, apply_resize_handle, bgra_to_rgba_opaque, compute_size_badge_pos,
        compute_toolbar_rect, crop_bgra_to_rgba, dim_bgra_pixels, encode_rgba_png_data_url,
        find_monitor_at_point, hit_test_selection_handle, prune_stale_capture_files,
        write_rgba_optimized_capture_file, write_topdown_bgra_as_bmp, DesktopSnapshotRaw,
        MonitorInfoDto, PixelRect, RegionCaptureDto, RegionOverlayLabels, ResizeHandle,
        ScreenCaptureDto, SelectionHit, WindowSnapRectDto, CAPTURE_TEMP_SEQ,
    };
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr::{null, null_mut};
    use std::sync::Once;

    const MONITORINFOF_PRIMARY: u32 = 1;
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;
    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const DIB_RGB_COLORS: u32 = 0;
    const BI_RGB: u32 = 0;

    const CS_DBLCLKS: u32 = 0x0008;
    const WS_POPUP: u32 = 0x8000_0000;
    const WS_EX_TOPMOST: u32 = 0x0000_0008;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const HWND_TOPMOST: isize = -1;
    const GWL_EXSTYLE: i32 = -20;
    const GWLP_USERDATA: i32 = -21;
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    const DWMWA_CLOAKED: u32 = 14;
    const MOD_NOREPEAT: u32 = 0x4000;
    const HOTKEY_GLOBAL_HIDE_ID: i32 = 0x545B;
    const HOTKEY_GLOBAL_INCLUDE_ID: i32 = 0x545C;

    const WM_PAINT: u32 = 0x000F;
    const WM_QUIT: u32 = 0x0012;
    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_CANCELMODE: u32 = 0x001F;
    const WM_SETCURSOR: u32 = 0x0020;
    const WM_GETMINMAXINFO: u32 = 0x0024;
    const WM_KEYDOWN: u32 = 0x0100;
    const WM_SYSKEYDOWN: u32 = 0x0104;
    const WM_MOUSEMOVE: u32 = 0x0200;
    const WM_LBUTTONDOWN: u32 = 0x0201;
    const WM_LBUTTONUP: u32 = 0x0202;
    const WM_LBUTTONDBLCLK: u32 = 0x0203;
    const WM_RBUTTONUP: u32 = 0x0205;
    const WM_DPICHANGED: u32 = 0x02E0;
    const WM_HOTKEY: u32 = 0x0312;
    const PM_REMOVE: u32 = 0x0001;
    const HOTKEY_ESC_ID: i32 = 0x545A;

    const VK_RETURN: usize = 0x0D;
    const VK_CONTROL: i32 = 0x11;
    const VK_ESCAPE: usize = 0x1B;
    const VK_SPACE: usize = 0x20;
    const VK_A: usize = 0x41;
    const VK_C: usize = 0x43;
    const VK_E: usize = 0x45;

    const IDC_ARROW: usize = 32512;
    const IDC_CROSS: usize = 32515;
    const IDC_SIZENWSE: usize = 32642;
    const IDC_SIZENESW: usize = 32643;
    const IDC_SIZEWE: usize = 32644;
    const IDC_SIZENS: usize = 32645;
    const IDC_SIZEALL: usize = 32646;
    const IDC_HAND: usize = 32649;

    const PS_SOLID: i32 = 0;
    const PS_DOT: i32 = 2;
    const TRANSPARENT: i32 = 1;
    const NULL_BRUSH: i32 = 5;
    const NULL_PEN: i32 = 8;
    const CLEARTYPE_QUALITY: u32 = 5;
    const FW_SEMIBOLD: i32 = 600;
    const DT_CENTER: u32 = 0x0001;
    const DT_VCENTER: u32 = 0x0004;
    const DT_SINGLELINE: u32 = 0x0020;
    const DT_NOPREFIX: u32 = 0x0800;

    const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
    const MDT_EFFECTIVE_DPI: u32 = 0;

    const fn rgb(r: u8, g: u8, b: u8) -> u32 {
        (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    impl From<PixelRect> for Rect {
        fn from(r: PixelRect) -> Self {
            Self {
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
            }
        }
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct MinMaxInfo {
        pt_reserved: Point,
        pt_max_size: Point,
        pt_max_position: Point,
        pt_min_track_size: Point,
        pt_max_track_size: Point,
    }

    #[repr(C)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: Point,
        l_private: u32,
    }

    impl Default for Msg {
        fn default() -> Self {
            Self {
                hwnd: null_mut(),
                message: 0,
                w_param: 0,
                l_param: 0,
                time: 0,
                pt: Point::default(),
                l_private: 0,
            }
        }
    }

    #[repr(C)]
    struct PaintStruct {
        hdc: *mut c_void,
        f_erase: i32,
        rc_paint: Rect,
        f_restore: i32,
        f_inc_update: i32,
        rgb_reserved: [u8; 32],
    }

    impl Default for PaintStruct {
        fn default() -> Self {
            Self {
                hdc: null_mut(),
                f_erase: 0,
                rc_paint: Rect::default(),
                f_restore: 0,
                f_inc_update: 0,
                rgb_reserved: [0; 32],
            }
        }
    }

    type WndProc = extern "system" fn(
        hwnd: *mut c_void,
        msg: u32,
        w_param: usize,
        l_param: isize,
    ) -> isize;

    #[repr(C)]
    struct WndClassExW {
        cb_size: u32,
        style: u32,
        lpfn_wnd_proc: Option<WndProc>,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: *mut c_void,
        h_icon: *mut c_void,
        h_cursor: *mut c_void,
        hbr_background: *mut c_void,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
        h_icon_sm: *mut c_void,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[repr(C)]
    struct BitmapInfo {
        bmi_header: BitmapInfoHeader,
        bmi_colors: [u32; 1],
    }

    type MonitorEnumProc =
        extern "system" fn(hmon: *mut c_void, hdc: *mut c_void, lprc: *mut Rect, dw_data: isize) -> i32;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
        fn GetCurrentThreadId() -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut c_void;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
        fn AttachThreadInput(id_attach: u32, id_attach_to: u32, f_attach: i32) -> i32;
        fn BringWindowToTop(hwnd: *mut c_void) -> i32;
        fn SetActiveWindow(hwnd: *mut c_void) -> *mut c_void;
        fn RegisterHotKey(hwnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(hwnd: *mut c_void, id: i32) -> i32;
        fn PostThreadMessageW(
            id_thread: u32,
            msg: u32,
            w_param: usize,
            l_param: isize,
        ) -> i32;
        fn EnumWindows(
            lp_enum_func: Option<extern "system" fn(*mut c_void, isize) -> i32>,
            l_param: isize,
        ) -> i32;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut Rect) -> i32;
        fn GetWindowTextW(hwnd: *mut c_void, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetClassNameW(hwnd: *mut c_void, lp_class_name: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowLongW(hwnd: *mut c_void, n_index: i32) -> i32;
        fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
        fn EnumDisplayMonitors(
            hdc: *mut c_void,
            lprc_clip: *const Rect,
            lpfn_enum: Option<MonitorEnumProc>,
            dw_data: isize,
        ) -> i32;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
        fn MonitorFromWindow(hwnd: *mut c_void, dw_flags: u32) -> *mut c_void;
        fn MonitorFromPoint(pt: Point, dw_flags: u32) -> *mut c_void;
        fn GetSystemMetrics(n_index: i32) -> i32;
        fn RegisterClassExW(lpwcx: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            dw_ex_style: u32,
            lp_class_name: *const u16,
            lp_window_name: *const u16,
            dw_style: u32,
            x: i32,
            y: i32,
            n_width: i32,
            n_height: i32,
            hwnd_parent: *mut c_void,
            h_menu: *mut c_void,
            h_instance: *mut c_void,
            lp_param: *mut c_void,
        ) -> *mut c_void;
        fn DestroyWindow(hwnd: *mut c_void) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
        fn SetFocus(hwnd: *mut c_void) -> *mut c_void;
        fn UpdateWindow(hwnd: *mut c_void) -> i32;
        fn InvalidateRect(hwnd: *mut c_void, lp_rect: *const Rect, b_erase: i32) -> i32;
        fn GetMessageW(
            lp_msg: *mut Msg,
            hwnd: *mut c_void,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
        ) -> i32;
        fn PeekMessageW(
            lp_msg: *mut Msg,
            hwnd: *mut c_void,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
            w_remove_msg: u32,
        ) -> i32;
        fn TranslateMessage(lp_msg: *const Msg) -> i32;
        fn DispatchMessageW(lp_msg: *const Msg) -> isize;
        fn DefWindowProcW(
            hwnd: *mut c_void,
            msg: u32,
            w_param: usize,
            l_param: isize,
        ) -> isize;
        fn BeginPaint(hwnd: *mut c_void, lp_paint: *mut PaintStruct) -> *mut c_void;
        fn EndPaint(hwnd: *mut c_void, lp_paint: *const PaintStruct) -> i32;
        fn FillRect(hdc: *mut c_void, lprc: *const Rect, hbr: *mut c_void) -> i32;
        fn DrawTextW(
            hdc: *mut c_void,
            lpch_text: *const u16,
            cch_text: i32,
            lprc: *mut Rect,
            format: u32,
        ) -> i32;
        fn GetCursorPos(lp_point: *mut Point) -> i32;
        fn SetCapture(hwnd: *mut c_void) -> *mut c_void;
        fn ReleaseCapture() -> i32;
        fn LoadCursorW(h_instance: *mut c_void, lp_cursor_name: *const u16) -> *mut c_void;
        fn SetCursor(h_cursor: *mut c_void) -> *mut c_void;
        fn GetKeyState(n_virt_key: i32) -> i16;
        #[cfg(target_pointer_width = "64")]
        fn SetWindowLongPtrW(hwnd: *mut c_void, n_index: i32, dw_new_long: isize) -> isize;
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: *mut c_void, n_index: i32) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn SetWindowLongW(hwnd: *mut c_void, n_index: i32, dw_new_long: isize) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn GetWindowLongW(hwnd: *mut c_void, n_index: i32) -> isize;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        fn DeleteDC(hdc: *mut c_void) -> i32;
        fn CreateCompatibleBitmap(hdc: *mut c_void, cx: i32, cy: i32) -> *mut c_void;
        fn CreateDIBSection(
            hdc: *mut c_void,
            pbmi: *const BitmapInfo,
            usage: u32,
            ppv_bits: *mut *mut c_void,
            h_section: *mut c_void,
            offset: u32,
        ) -> *mut c_void;
        fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
        fn DeleteObject(ho: *mut c_void) -> i32;
        fn BitBlt(
            hdc: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            hdc_src: *mut c_void,
            x1: i32,
            y1: i32,
            rop: u32,
        ) -> i32;
        fn GetDIBits(
            hdc: *mut c_void,
            hbm: *mut c_void,
            start: u32,
            c_lines: u32,
            lpv_bits: *mut c_void,
            lpbmi: *mut BitmapInfo,
            usage: u32,
        ) -> i32;
        fn GdiFlush() -> i32;
        fn CreatePen(i_style: i32, c_width: i32, color: u32) -> *mut c_void;
        fn CreateSolidBrush(color: u32) -> *mut c_void;
        fn RoundRect(
            hdc: *mut c_void,
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
            width: i32,
            height: i32,
        ) -> i32;
        fn MoveToEx(hdc: *mut c_void, x: i32, y: i32, lppt: *mut Point) -> i32;
        fn LineTo(hdc: *mut c_void, x: i32, y: i32) -> i32;
        fn SetBkMode(hdc: *mut c_void, mode: i32) -> i32;
        fn SetTextColor(hdc: *mut c_void, color: u32) -> u32;
        fn CreateFontW(
            c_height: i32,
            c_width: i32,
            c_escapement: i32,
            c_orientation: i32,
            c_weight: i32,
            b_italic: u32,
            b_underline: u32,
            b_strike_out: u32,
            i_char_set: u32,
            i_out_precision: u32,
            i_clip_precision: u32,
            i_quality: u32,
            i_pitch_and_family: u32,
            psz_face_name: *const u16,
        ) -> *mut c_void;
        fn GetStockObject(i: i32) -> *mut c_void;
    }

    pub(super) unsafe fn force_foreground_focus(hwnd: *mut c_void) {
        if hwnd.is_null() {
            return;
        }
        let cur_tid = GetCurrentThreadId();
        let fg_hwnd = GetForegroundWindow();
        let fg_tid = if !fg_hwnd.is_null() && fg_hwnd != hwnd {
            GetWindowThreadProcessId(fg_hwnd, null_mut())
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, null_mut());

        let attached_fg = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        let attached_target = target_tid != 0
            && target_tid != cur_tid
            && target_tid != fg_tid
            && AttachThreadInput(cur_tid, target_tid, 1) != 0;

        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        SetActiveWindow(hwnd);
        SetFocus(hwnd);

        if attached_target {
            AttachThreadInput(cur_tid, target_tid, 0);
        }
        if attached_fg {
            AttachThreadInput(cur_tid, fg_tid, 0);
        }
    }

    pub(super) unsafe fn position_topmost_physical(
        hwnd: *mut c_void,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        focus: bool,
    ) {
        if hwnd.is_null() || w <= 0 || h <= 0 {
            return;
        }
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let flags = if focus {
            SWP_SHOWWINDOW
        } else {
            SWP_SHOWWINDOW | SWP_NOACTIVATE
        };
        SetWindowPos(hwnd, HWND_TOPMOST as *mut c_void, x, y, w, h, flags);
        if focus {
            force_foreground_focus(hwnd);
        }
    }

    pub(super) unsafe fn resize_physical_keep_pos(hwnd: *mut c_void, w: i32, h: i32) {
        if hwnd.is_null() || w <= 0 || h <= 0 {
            return;
        }
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        SetWindowPos(
            hwnd,
            null_mut(),
            0,
            0,
            w,
            h,
            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }

    type DwmGetWindowAttributeFn =
        extern "system" fn(*mut c_void, u32, *mut c_void, u32) -> i32;

    fn load_dwm_get_window_attribute() -> Option<DwmGetWindowAttributeFn> {
        unsafe {
            let name = to_wide_nul("dwmapi.dll");
            let mut hmod = GetModuleHandleW(name.as_ptr());
            if hmod.is_null() {
                hmod = LoadLibraryW(name.as_ptr());
            }
            if hmod.is_null() {
                return None;
            }
            let proc = GetProcAddress(hmod, c"DwmGetWindowAttribute".as_ptr().cast::<u8>());
            if proc.is_null() {
                None
            } else {
                Some(std::mem::transmute::<*mut c_void, DwmGetWindowAttributeFn>(
                    proc,
                ))
            }
        }
    }

    struct EnumSnapContext<'a> {
        vx: i32,
        vy: i32,
        vw: i32,
        vh: i32,
        exclude_hwnds: &'a [usize],
        dwm_get_attr: Option<DwmGetWindowAttributeFn>,
        out: Vec<WindowSnapRectDto>,
    }

    extern "system" fn enum_snap_window_proc(hwnd: *mut c_void, l_param: isize) -> i32 {
        unsafe {
            let ctx = &mut *(l_param as *mut EnumSnapContext<'_>);
            if ctx.out.len() >= 96 {
                return 0;
            }
            let raw = hwnd as usize;
            if raw == 0 || ctx.exclude_hwnds.contains(&raw) {
                return 1;
            }
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return 1;
            }
            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if (ex_style & WS_EX_TOOLWINDOW) != 0 && (ex_style & WS_EX_TRANSPARENT) != 0 {
                return 1;
            }

            // Skip cloaked UWP/virtual-desktop background windows.
            if let Some(dwm_fn) = ctx.dwm_get_attr {
                let mut cloaked: u32 = 0;
                if dwm_fn(
                    hwnd,
                    DWMWA_CLOAKED,
                    (&mut cloaked as *mut u32).cast::<c_void>(),
                    size_of::<u32>() as u32,
                ) == 0
                    && cloaked != 0
                {
                    return 1;
                }
            }

            // Skip desktop shell container windows (Progman / WorkerW) so empty desktop shows full monitor.
            let mut cls_buf = [0u16; 64];
            let cls_len = GetClassNameW(hwnd, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
            if cls_len > 0 {
                let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
                if matches!(
                    cls.as_str(),
                    "Progman" | "WorkerW" | "Windows.UI.Core.CoreWindow" | "EdgeUiInputTopWndClass"
                ) {
                    return 1;
                }
            }

            let mut rect = Rect::default();
            let got_dwm_rect = ctx.dwm_get_attr.is_some_and(|dwm_fn| {
                dwm_fn(
                    hwnd,
                    DWMWA_EXTENDED_FRAME_BOUNDS,
                    (&mut rect as *mut Rect).cast::<c_void>(),
                    size_of::<Rect>() as u32,
                ) == 0
            });
            if !got_dwm_rect && GetWindowRect(hwnd, &mut rect) == 0 {
                return 1;
            }

            let left = (rect.left - ctx.vx).clamp(0, ctx.vw);
            let top = (rect.top - ctx.vy).clamp(0, ctx.vh);
            let right = (rect.right - ctx.vx).clamp(0, ctx.vw);
            let bottom = (rect.bottom - ctx.vy).clamp(0, ctx.vh);
            let w = right - left;
            let h = bottom - top;
            if w < 28 || h < 28 {
                return 1;
            }

            let mut title_buf = [0u16; 128];
            let title_len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            let title = if title_len > 0 {
                String::from_utf16_lossy(&title_buf[..title_len as usize])
                    .trim()
                    .to_string()
            } else {
                String::new()
            };

            // Avoid duplicate identical bounds from helper/wrapper windows.
            if ctx
                .out
                .iter()
                .any(|r| r.x == left && r.y == top && r.w == w && r.h == h)
            {
                return 1;
            }

            ctx.out.push(WindowSnapRectDto {
                x: left,
                y: top,
                w,
                h,
                title,
            });
            1
        }
    }

    fn enumerate_visible_window_rects(
        vx: i32,
        vy: i32,
        vw: i32,
        vh: i32,
        exclude_hwnds: &[usize],
    ) -> Vec<WindowSnapRectDto> {
        let mut ctx = EnumSnapContext {
            vx,
            vy,
            vw,
            vh,
            exclude_hwnds,
            dwm_get_attr: load_dwm_get_window_attribute(),
            out: Vec::with_capacity(32),
        };
        unsafe {
            EnumWindows(
                Some(enum_snap_window_proc),
                (&mut ctx as *mut EnumSnapContext<'_>) as isize,
            );
        }
        ctx.out
    }

    pub(super) fn capture_virtual_desktop_snapshot(
        capture_dir: &std::path::Path,
        exclude_hwnds: &[usize],
    ) -> Result<DesktopSnapshotRaw, String> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();

        let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
        let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
        let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
        let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
        if vw <= 0 || vh <= 0 {
            return Err("Không lấy được kích thước màn hình hệ thống".into());
        }

        let mut monitors = enumerate_monitors();
        if monitors.is_empty() {
            monitors.push(MonitorInfoDto {
                index: 0,
                label: "Màn hình 1".into(),
                left: vx,
                top: vy,
                width: vw as u32,
                height: vh as u32,
                is_primary: true,
            });
        }

        let window_rects = enumerate_visible_window_rects(vx, vy, vw, vh, exclude_hwnds);

        let mut cursor_pt = Point::default();
        unsafe {
            GetCursorPos(&mut cursor_pt);
        }
        let initial_cursor_x = cursor_pt.x.saturating_sub(vx).clamp(0, vw);
        let initial_cursor_y = cursor_pt.y.saturating_sub(vy).clamp(0, vh);

        let screen_dc = ScreenDcGuard(unsafe { GetDC(null_mut()) });
        if screen_dc.0.is_null() {
            return Err("Không thể truy cập màn hình hệ thống".into());
        }
        let mem_dc = MemDcGuard(unsafe { CreateCompatibleDC(screen_dc.0) });
        if mem_dc.0.is_null() {
            return Err("Không tạo được bộ đệm đồ họa chụp màn hình".into());
        }
        let bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: vw,
                bi_height: -vh, // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };
        let mut bits_ptr: *mut c_void = null_mut();
        let dib_raw = unsafe {
            CreateDIBSection(
                screen_dc.0,
                &bmi,
                DIB_RGB_COLORS,
                &mut bits_ptr,
                null_mut(),
                0,
            )
        };
        if dib_raw.is_null() || bits_ptr.is_null() {
            return Err("Không tạo được DIB ảnh gốc chụp màn hình".into());
        }
        let dib = GdiObjGuard(dib_raw);
        let _sel = SelectGuard {
            dc: mem_dc.0,
            prev: unsafe { SelectObject(mem_dc.0, dib.0) },
        };

        let ok = unsafe {
            BitBlt(
                mem_dc.0,
                0,
                0,
                vw,
                vh,
                screen_dc.0,
                vx,
                vy,
                SRCCOPY | CAPTUREBLT,
            )
        };
        if ok == 0 {
            return Err("Không thể sao chép hình ảnh màn hình (BitBlt thất bại)".into());
        }
        unsafe {
            GdiFlush();
        }

        let byte_len = (vw as usize)
            .checked_mul(vh as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| "Kích thước màn hình vượt giới hạn bộ nhớ".to_string())?;
        let bgra_slice = unsafe { std::slice::from_raw_parts(bits_ptr as *const u8, byte_len) };

        zalo_core::data_dir::ensure_private_dir(capture_dir)
            .map_err(|e| format!("Không tạo được thư mục ảnh chụp tạm: {e}"))?;
        prune_stale_capture_files(capture_dir);
        let seq = CAPTURE_TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let ts_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let out_path = capture_dir.join(format!("desktop_snap_{ts_ms}_{seq}.bmp"));
        write_topdown_bgra_as_bmp(vw as u32, vh as u32, bgra_slice, &out_path)?;

        Ok(DesktopSnapshotRaw {
            vx,
            vy,
            vw: vw as u32,
            vh: vh as u32,
            monitors,
            window_rects,
            image_path: out_path,
            initial_cursor_x,
            initial_cursor_y,
        })
    }

    pub(super) fn spawn_global_hotkey_thread<F>(
        hide_spec: Option<super::ParsedHotkeySpec>,
        include_spec: Option<super::ParsedHotkeySpec>,
        on_trigger: F,
    ) -> (u32, bool, bool, Option<std::thread::JoinHandle<()>>)
    where
        F: Fn(bool) + Send + Sync + 'static,
    {
        if hide_spec.is_none() && include_spec.is_none() {
            return (0, false, false, None);
        }
        let (tx, rx) = std::sync::mpsc::channel::<(u32, bool, bool)>();
        let join = std::thread::Builder::new()
            .name("teza-capture-hotkeys".into())
            .spawn(move || unsafe {
                let tid = GetCurrentThreadId();
                // Force creation of this thread's Win32 message queue before registering hotkeys.
                let mut init_msg = Msg::default();
                PeekMessageW(&mut init_msg, null_mut(), 0, 0, 0);

                let hide_ok = hide_spec.is_some_and(|spec| {
                    RegisterHotKey(
                        null_mut(),
                        HOTKEY_GLOBAL_HIDE_ID,
                        spec.modifiers | MOD_NOREPEAT,
                        spec.vk,
                    ) != 0
                });
                let include_ok = include_spec.is_some_and(|spec| {
                    RegisterHotKey(
                        null_mut(),
                        HOTKEY_GLOBAL_INCLUDE_ID,
                        spec.modifiers | MOD_NOREPEAT,
                        spec.vk,
                    ) != 0
                });
                let _ = tx.send((tid, hide_ok, include_ok));

                if !hide_ok && !include_ok {
                    return;
                }

                let mut msg = Msg::default();
                while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    if msg.message == WM_HOTKEY {
                        if msg.w_param == HOTKEY_GLOBAL_HIDE_ID as usize {
                            on_trigger(true);
                        } else if msg.w_param == HOTKEY_GLOBAL_INCLUDE_ID as usize {
                            on_trigger(false);
                        }
                    }
                }

                if hide_ok {
                    UnregisterHotKey(null_mut(), HOTKEY_GLOBAL_HIDE_ID);
                }
                if include_ok {
                    UnregisterHotKey(null_mut(), HOTKEY_GLOBAL_INCLUDE_ID);
                }
            })
            .ok();
        let (tid, hide_ok, include_ok) = rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_or((0, false, false));
        let active_tid = if hide_ok || include_ok { tid } else { 0 };
        (active_tid, hide_ok, include_ok, join)
    }

    pub(super) fn stop_global_hotkey_thread(tid: u32) {
        if tid != 0 {
            unsafe {
                PostThreadMessageW(tid, WM_QUIT, 0, 0);
            }
        }
    }

    unsafe fn set_window_userdata(hwnd: *mut c_void, val: isize) {
        #[cfg(target_pointer_width = "64")]
        {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, val);
        }
        #[cfg(target_pointer_width = "32")]
        {
            SetWindowLongW(hwnd, GWLP_USERDATA, val);
        }
    }

    unsafe fn get_window_userdata(hwnd: *mut c_void) -> isize {
        #[cfg(target_pointer_width = "64")]
        {
            GetWindowLongPtrW(hwnd, GWLP_USERDATA)
        }
        #[cfg(target_pointer_width = "32")]
        {
            GetWindowLongW(hwnd, GWLP_USERDATA)
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct DpiAwarenessGuard {
        prev: *mut c_void,
        setter: Option<extern "system" fn(*mut c_void) -> *mut c_void>,
    }

    impl DpiAwarenessGuard {
        fn enter_per_monitor_v2() -> Self {
            unsafe {
                let user32_name = to_wide_nul("user32.dll");
                let user32 = GetModuleHandleW(user32_name.as_ptr());
                if user32.is_null() {
                    return Self {
                        prev: null_mut(),
                        setter: None,
                    };
                }
                let proc = GetProcAddress(
                    user32,
                    c"SetThreadDpiAwarenessContext".as_ptr().cast::<u8>(),
                );
                if proc.is_null() {
                    return Self {
                        prev: null_mut(),
                        setter: None,
                    };
                }
                let setter: extern "system" fn(*mut c_void) -> *mut c_void =
                    std::mem::transmute(proc);
                let prev = setter(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 as *mut c_void);
                Self {
                    prev,
                    setter: Some(setter),
                }
            }
        }
    }

    impl Drop for DpiAwarenessGuard {
        fn drop(&mut self) {
            if let Some(setter) = self.setter {
                if !self.prev.is_null() {
                    setter(self.prev);
                }
            }
        }
    }

    fn get_monitor_dpi_scale(screen_x: i32, screen_y: i32) -> f32 {
        use std::sync::OnceLock;
        static GET_DPI_PROC: OnceLock<usize> = OnceLock::new();
        let proc_addr = *GET_DPI_PROC.get_or_init(|| unsafe {
            let shcore_name = to_wide_nul("shcore.dll");
            let shcore = LoadLibraryW(shcore_name.as_ptr());
            if shcore.is_null() {
                return 0;
            }
            GetProcAddress(shcore, c"GetDpiForMonitor".as_ptr().cast::<u8>()) as usize
        });
        if proc_addr == 0 {
            return 1.0;
        }
        unsafe {
            let hmon = MonitorFromPoint(
                Point {
                    x: screen_x,
                    y: screen_y,
                },
                MONITOR_DEFAULTTONEAREST,
            );
            if hmon.is_null() {
                return 1.0;
            }
            let get_dpi: extern "system" fn(*mut c_void, u32, *mut u32, *mut u32) -> i32 =
                std::mem::transmute(proc_addr as *const c_void);
            let mut dpi_x: u32 = 96;
            let mut dpi_y: u32 = 96;
            if get_dpi(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) == 0 && dpi_x >= 96 {
                return (dpi_x as f32 / 96.0).clamp(1.0, 2.5);
            }
            1.0
        }
    }

    struct ScreenDcGuard(*mut c_void);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    ReleaseDC(null_mut(), self.0);
                }
            }
        }
    }

    struct MemDcGuard(*mut c_void);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteDC(self.0);
                }
            }
        }
    }

    struct GdiObjGuard(*mut c_void);
    impl Drop for GdiObjGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteObject(self.0);
                }
            }
        }
    }

    struct SelectGuard {
        dc: *mut c_void,
        prev: *mut c_void,
    }
    impl Drop for SelectGuard {
        fn drop(&mut self) {
            if !self.dc.is_null() && !self.prev.is_null() {
                unsafe {
                    SelectObject(self.dc, self.prev);
                }
            }
        }
    }

    extern "system" fn enum_monitors_proc(
        hmon: *mut c_void,
        _hdc: *mut c_void,
        _lprc: *mut Rect,
        dw_data: isize,
    ) -> i32 {
        if hmon.is_null() || dw_data == 0 {
            return 1;
        }
        let mut info = MonitorInfo {
            cb_size: size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
        };
        if unsafe { GetMonitorInfoW(hmon, &mut info) } != 0 {
            let w = (info.rc_monitor.right - info.rc_monitor.left).max(0) as u32;
            let h = (info.rc_monitor.bottom - info.rc_monitor.top).max(0) as u32;
            if w > 0 && h > 0 {
                let list = unsafe { &mut *(dw_data as *mut Vec<MonitorInfoDto>) };
                list.push(MonitorInfoDto {
                    index: 0,
                    label: String::new(),
                    left: info.rc_monitor.left,
                    top: info.rc_monitor.top,
                    width: w,
                    height: h,
                    is_primary: (info.dw_flags & MONITORINFOF_PRIMARY) != 0,
                });
            }
        }
        1
    }

    fn enumerate_monitors() -> Vec<MonitorInfoDto> {
        let mut monitors: Vec<MonitorInfoDto> = Vec::new();
        let data_ptr = (&mut monitors as *mut Vec<MonitorInfoDto>) as isize;
        unsafe {
            EnumDisplayMonitors(null_mut(), null(), Some(enum_monitors_proc), data_ptr);
        }
        monitors.sort_by_key(|m| (!m.is_primary, m.left, m.top));
        for (idx, m) in monitors.iter_mut().enumerate() {
            m.index = idx;
            m.label = format!("Màn hình {}", idx + 1);
        }
        monitors
    }

    fn find_owner_monitor_index(
        owner_hwnd: Option<usize>,
        monitors: &[MonitorInfoDto],
    ) -> Option<usize> {
        let hwnd = owner_hwnd? as *mut c_void;
        if hwnd.is_null() {
            return None;
        }
        let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        if hmon.is_null() {
            return None;
        }
        let mut info = MonitorInfo {
            cb_size: size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
        };
        if unsafe { GetMonitorInfoW(hmon, &mut info) } == 0 {
            return None;
        }
        let w = (info.rc_monitor.right - info.rc_monitor.left).max(0) as u32;
        let h = (info.rc_monitor.bottom - info.rc_monitor.top).max(0) as u32;
        monitors
            .iter()
            .position(|m| {
                m.left == info.rc_monitor.left
                    && m.top == info.rc_monitor.top
                    && m.width == w
                    && m.height == h
            })
            .or_else(|| monitors.iter().position(|m| m.is_primary))
    }

    pub fn capture_screen(
        owner_hwnd: Option<usize>,
        monitor_index: Option<usize>,
        capture_all: bool,
    ) -> Result<ScreenCaptureDto, String> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let monitors = enumerate_monitors();

        let (x, y, width, height, active_monitor_index) = if capture_all || monitors.is_empty() {
            let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
            let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
            let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
            let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
            if vw <= 0 || vh <= 0 {
                return Err("Không xác định được kích thước màn hình để chụp".into());
            }
            (vx, vy, vw as u32, vh as u32, None)
        } else {
            let idx = monitor_index
                .filter(|&i| i < monitors.len())
                .or_else(|| find_owner_monitor_index(owner_hwnd, &monitors))
                .unwrap_or(0);
            let m = &monitors[idx];
            (m.left, m.top, m.width, m.height, Some(idx))
        };

        if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
            return Err("Kích thước vùng chụp vượt quá giới hạn 16384px".into());
        }

        let screen_dc_raw = unsafe { GetDC(null_mut()) };
        if screen_dc_raw.is_null() {
            return Err("Không lấy được Device Context màn hình Windows".into());
        }
        let screen_dc = ScreenDcGuard(screen_dc_raw);

        let mem_dc_raw = unsafe { CreateCompatibleDC(screen_dc.0) };
        if mem_dc_raw.is_null() {
            return Err("Không tạo được bộ nhớ DC để chụp màn hình".into());
        }
        let mem_dc = MemDcGuard(mem_dc_raw);

        let bmp_raw = unsafe { CreateCompatibleBitmap(screen_dc.0, width as i32, height as i32) };
        if bmp_raw.is_null() {
            return Err("Không tạo được bitmap chụp màn hình".into());
        }
        let bmp = GdiObjGuard(bmp_raw);

        let prev_obj = unsafe { SelectObject(mem_dc.0, bmp.0) };
        if prev_obj.is_null() {
            return Err("Không chọn được bitmap vào DC".into());
        }
        let _sel = SelectGuard {
            dc: mem_dc.0,
            prev: prev_obj,
        };

        let blt_ok = unsafe {
            BitBlt(
                mem_dc.0,
                0,
                0,
                width as i32,
                height as i32,
                screen_dc.0,
                x,
                y,
                SRCCOPY | CAPTUREBLT,
            )
        };
        if blt_ok == 0 {
            return Err("Chụp màn hình thất bại (BitBlt bị từ chối hoặc màn hình đang khóa)".into());
        }

        let byte_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| "Kích thước ảnh vượt giới hạn bộ nhớ".to_string())?;
        let mut bgra = vec![0u8; byte_len];

        let mut bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: width as i32,
                bi_height: -(height as i32), // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };

        let copied = unsafe {
            GetDIBits(
                mem_dc.0,
                bmp.0,
                0,
                height,
                bgra.as_mut_ptr() as *mut c_void,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if copied == 0 {
            return Err("Không trích xuất được dữ liệu ảnh màn hình (GetDIBits)".into());
        }

        drop(_sel);
        let rgba = bgra_to_rgba_opaque(&bgra)?;
        let data_url = encode_rgba_png_data_url(width, height, &rgba)?;

        Ok(ScreenCaptureDto {
            data_url,
            width,
            height,
            monitors,
            active_monitor_index,
        })
    }

    // =========================================================================
    // Interactive multi-monitor native Win32 region selector
    // =========================================================================

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum OverlayAction {
        Attach,
        Edit,
        Copy,
        Cancel,
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum DragMode {
        None,
        Drawing { start_x: i32, start_y: i32 },
        Moving { start_x: i32, start_y: i32, orig: PixelRect },
        Resizing {
            handle: ResizeHandle,
            start_x: i32,
            start_y: i32,
            orig: PixelRect,
        },
    }

    #[derive(Clone, Copy)]
    struct ToolbarButton {
        action: OverlayAction,
        rect: PixelRect,
    }

    struct OverlayState {
        vx: i32,
        vy: i32,
        vw: i32,
        vh: i32,
        orig_dc: *mut c_void,
        dim_dc: *mut c_void,
        back_dc: *mut c_void,
        monitors: Vec<MonitorInfoDto>,
        monitor_scales: Vec<f32>,
        labels: RegionOverlayLabels,
        cursor_x: i32,
        cursor_y: i32,
        selection: Option<PixelRect>,
        drag: DragMode,
        toolbar_buttons: [ToolbarButton; 4],
        toolbar_rect: Option<PixelRect>,
        hover_action: Option<OverlayAction>,
        result: Option<(OverlayAction, Option<PixelRect>)>,
    }

    impl OverlayState {
        fn bounds(&self) -> PixelRect {
            PixelRect::new(0, 0, self.vw, self.vh)
        }

        fn monitor_client_rect_and_scale(&self, client_x: i32, client_y: i32) -> (PixelRect, f32, Option<usize>) {
            let sx = self.vx.saturating_add(client_x);
            let sy = self.vy.saturating_add(client_y);
            if let Some(idx) = find_monitor_at_point(&self.monitors, sx, sy) {
                let m = &self.monitors[idx];
                let left = m.left.saturating_sub(self.vx);
                let top = m.top.saturating_sub(self.vy);
                let rect = PixelRect::new(
                    left,
                    top,
                    left.saturating_add(m.width as i32),
                    top.saturating_add(m.height as i32),
                )
                .clamped_to(self.bounds());
                let scale = self.monitor_scales.get(idx).copied().unwrap_or(1.0);
                return (rect, scale, Some(idx));
            }
            (self.bounds(), 1.0, None)
        }

        fn recompute_toolbar(&mut self) {
            let Some(sel) = self.selection else {
                self.toolbar_rect = None;
                return;
            };
            if self.drag != DragMode::None {
                self.toolbar_rect = None;
                return;
            }
            let anchor_x = sel.right.saturating_sub(1).max(sel.left);
            let anchor_y = sel.bottom.saturating_sub(1).max(sel.top);
            let (mon_rect, scale, _) = self.monitor_client_rect_and_scale(anchor_x, anchor_y);
            let s = |v: i32| ((v as f32) * scale).round() as i32;
            let pad = s(6);
            let btn_gap = s(6);
            let btn_h = s(30);
            let w_attach = s(88);
            let w_edit = s(86);
            let w_copy = s(82);
            let w_cancel = s(56);
            let total_w = pad * 2 + w_attach + w_edit + w_copy + w_cancel + btn_gap * 3;
            let total_h = pad * 2 + btn_h;
            let tb = compute_toolbar_rect(sel, mon_rect, total_w, total_h, s(10));
            let mut x = tb.left + pad;
            let y = tb.top + pad;
            let b0 = PixelRect::new(x, y, x + w_attach, y + btn_h);
            x += w_attach + btn_gap;
            let b1 = PixelRect::new(x, y, x + w_edit, y + btn_h);
            x += w_edit + btn_gap;
            let b2 = PixelRect::new(x, y, x + w_copy, y + btn_h);
            x += w_copy + btn_gap;
            let b3 = PixelRect::new(x, y, x + w_cancel, y + btn_h);
            self.toolbar_buttons = [
                ToolbarButton {
                    action: OverlayAction::Attach,
                    rect: b0,
                },
                ToolbarButton {
                    action: OverlayAction::Edit,
                    rect: b1,
                },
                ToolbarButton {
                    action: OverlayAction::Copy,
                    rect: b2,
                },
                ToolbarButton {
                    action: OverlayAction::Cancel,
                    rect: b3,
                },
            ];
            self.toolbar_rect = Some(tb);
        }

        fn hit_toolbar(&self, x: i32, y: i32) -> Option<OverlayAction> {
            let tb = self.toolbar_rect?;
            if !tb.contains(x, y) {
                return None;
            }
            self.toolbar_buttons
                .iter()
                .find(|b| b.rect.contains(x, y))
                .map(|b| b.action)
        }

        fn finish(&mut self, hwnd: *mut c_void, action: OverlayAction) {
            self.result = Some((action, self.selection));
            unsafe {
                ReleaseCapture();
                InvalidateRect(hwnd, null(), 0);
            }
        }
    }

    fn extract_client_coords(l_param: isize, vw: i32, vh: i32) -> (i32, i32) {
        let x = ((l_param & 0xFFFF) as i16 as i32).clamp(0, vw);
        let y = (((l_param >> 16) & 0xFFFF) as i16 as i32).clamp(0, vh);
        (x, y)
    }

    unsafe fn draw_filled_round_rect(
        hdc: *mut c_void,
        rect: PixelRect,
        radius: i32,
        fill_color: u32,
        border_color: Option<u32>,
    ) {
        let brush = GdiObjGuard(CreateSolidBrush(fill_color));
        let pen = match border_color {
            Some(c) => GdiObjGuard(CreatePen(PS_SOLID, 1, c)),
            None => GdiObjGuard(null_mut()),
        };
        let prev_brush = SelectObject(hdc, brush.0);
        let prev_pen = if !pen.0.is_null() {
            SelectObject(hdc, pen.0)
        } else {
            SelectObject(hdc, GetStockObject(NULL_PEN))
        };
        RoundRect(
            hdc,
            rect.left,
            rect.top,
            rect.right,
            rect.bottom,
            radius,
            radius,
        );
        SelectObject(hdc, prev_brush);
        SelectObject(hdc, prev_pen);
    }

    unsafe fn draw_centered_text(
        hdc: *mut c_void,
        rect: PixelRect,
        text: &str,
        color: u32,
        font_px: i32,
    ) {
        let face = to_wide_nul("Segoe UI");
        let font = GdiObjGuard(CreateFontW(
            -font_px.max(11),
            0,
            0,
            0,
            FW_SEMIBOLD,
            0,
            0,
            0,
            1, // DEFAULT_CHARSET
            0,
            0,
            CLEARTYPE_QUALITY,
            0,
            face.as_ptr(),
        ));
        let prev_font = if !font.0.is_null() {
            SelectObject(hdc, font.0)
        } else {
            null_mut()
        };
        SetBkMode(hdc, TRANSPARENT);
        SetTextColor(hdc, color);
        let wide: Vec<u16> = text.encode_utf16().collect();
        let mut r: Rect = rect.into();
        DrawTextW(
            hdc,
            wide.as_ptr(),
            wide.len() as i32,
            &mut r,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
        );
        if !prev_font.is_null() {
            SelectObject(hdc, prev_font);
        }
    }

    unsafe fn paint_overlay(state: &OverlayState, paint_dc: *mut c_void) {
        let dc = state.back_dc;
        // 1. Copy pre-dimmed virtual desktop to backbuffer.
        BitBlt(dc, 0, 0, state.vw, state.vh, state.dim_dc, 0, 0, SRCCOPY);

        if let Some(sel) = state.selection {
            let sw = sel.width();
            let sh = sel.height();
            if sw > 0 && sh > 0 {
                // 2. Blit crisp full-brightness original pixels inside the selection.
                BitBlt(
                    dc,
                    sel.left,
                    sel.top,
                    sw,
                    sh,
                    state.orig_dc,
                    sel.left,
                    sel.top,
                    SRCCOPY,
                );

                // 3. Draw crisp 2px blue selection border.
                let (_, scale, _) = state.monitor_client_rect_and_scale(sel.left, sel.top);
                let border_w = ((2.0 * scale).round() as i32).max(2);
                let pen = GdiObjGuard(CreatePen(PS_SOLID, border_w, rgb(0, 104, 255)));
                let prev_pen = SelectObject(dc, pen.0);
                let prev_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
                let half = border_w / 2;
                RoundRect(
                    dc,
                    sel.left.saturating_sub(half),
                    sel.top.saturating_sub(half),
                    sel.right.saturating_add(half),
                    sel.bottom.saturating_add(half),
                    0,
                    0,
                );
                SelectObject(dc, prev_brush);
                SelectObject(dc, prev_pen);

                // 4. Draw 8 white-filled blue-bordered resize handles when finalized.
                if state.drag == DragMode::None {
                    let hr = ((4.0 * scale).round() as i32).max(4);
                    let mx = (sel.left + sel.right) / 2;
                    let my = (sel.top + sel.bottom) / 2;
                    let pts = [
                        (sel.left, sel.top),
                        (mx, sel.top),
                        (sel.right, sel.top),
                        (sel.right, my),
                        (sel.right, sel.bottom),
                        (mx, sel.bottom),
                        (sel.left, sel.bottom),
                        (sel.left, my),
                    ];
                    let handle_fill = GdiObjGuard(CreateSolidBrush(rgb(255, 255, 255)));
                    let handle_border = GdiObjGuard(CreateSolidBrush(rgb(0, 104, 255)));
                    for (hx, hy) in pts {
                        let outer = Rect {
                            left: hx - hr,
                            top: hy - hr,
                            right: hx + hr + 1,
                            bottom: hy + hr + 1,
                        };
                        let inner = Rect {
                            left: hx - hr + 1,
                            top: hy - hr + 1,
                            right: hx + hr,
                            bottom: hy + hr,
                        };
                        FillRect(dc, &outer, handle_border.0);
                        FillRect(dc, &inner, handle_fill.0);
                    }
                }

                // 5. Draw live pixel dimension badge clamped inside the monitor.
                let (mon_rect, badge_scale, _) =
                    state.monitor_client_rect_and_scale(sel.left, sel.top);
                let s = |v: i32| ((v as f32) * badge_scale).round() as i32;
                let badge_text = format!("{sw} × {sh}");
                let badge_w = s(96).max(s(14) * badge_text.chars().count() as i32 / 2 + s(24));
                let badge_h = s(24);
                let (bx, by) = compute_size_badge_pos(sel, mon_rect, badge_w, badge_h);
                let badge_rect = PixelRect::new(bx, by, bx + badge_w, by + badge_h);
                draw_filled_round_rect(
                    dc,
                    badge_rect,
                    s(8),
                    rgb(22, 27, 38),
                    Some(rgb(51, 65, 85)),
                );
                draw_centered_text(dc, badge_rect, &badge_text, rgb(241, 245, 249), s(13));
            }

            // 6. Draw floating action toolbar when selection is finalized.
            if let Some(tb) = state.toolbar_rect {
                let (_, tb_scale, _) = state.monitor_client_rect_and_scale(tb.left, tb.top);
                let s = |v: i32| ((v as f32) * tb_scale).round() as i32;
                draw_filled_round_rect(dc, tb, s(12), rgb(22, 27, 38), Some(rgb(51, 65, 85)));
                for btn in &state.toolbar_buttons {
                    let hovered = state.hover_action == Some(btn.action);
                    let (bg, border, fg, label) = match btn.action {
                        OverlayAction::Attach => (
                            if hovered {
                                rgb(29, 122, 255)
                            } else {
                                rgb(0, 104, 255)
                            },
                            None,
                            rgb(255, 255, 255),
                            state.labels.attach.as_str(),
                        ),
                        OverlayAction::Edit => (
                            if hovered {
                                rgb(51, 65, 85)
                            } else {
                                rgb(35, 43, 58)
                            },
                            Some(rgb(71, 85, 105)),
                            rgb(241, 245, 249),
                            state.labels.edit.as_str(),
                        ),
                        OverlayAction::Copy => (
                            if hovered {
                                rgb(51, 65, 85)
                            } else {
                                rgb(35, 43, 58)
                            },
                            Some(rgb(71, 85, 105)),
                            rgb(241, 245, 249),
                            state.labels.copy.as_str(),
                        ),
                        OverlayAction::Cancel => (
                            if hovered {
                                rgb(153, 27, 27)
                            } else {
                                rgb(35, 43, 58)
                            },
                            Some(if hovered {
                                rgb(220, 38, 38)
                            } else {
                                rgb(71, 85, 105)
                            }),
                            rgb(248, 250, 252),
                            state.labels.cancel.as_str(),
                        ),
                    };
                    draw_filled_round_rect(dc, btn.rect, s(8), bg, border);
                    draw_centered_text(dc, btn.rect, label, fg, s(13));
                }
            }
        } else {
            // Idle phase: draw crisp crosshair guides & monitor-local instruction pill.
            let (mon_rect, scale, mon_idx) =
                state.monitor_client_rect_and_scale(state.cursor_x, state.cursor_y);
            let s = |v: i32| ((v as f32) * scale).round() as i32;

            // Crosshair guide lines constrained to the active monitor.
            let guide_pen = GdiObjGuard(CreatePen(PS_DOT, 1, rgb(96, 165, 250)));
            let prev_pen = SelectObject(dc, guide_pen.0);
            SetBkMode(dc, TRANSPARENT);
            MoveToEx(dc, state.cursor_x, mon_rect.top, null_mut());
            LineTo(dc, state.cursor_x, mon_rect.bottom);
            MoveToEx(dc, mon_rect.left, state.cursor_y, null_mut());
            LineTo(dc, mon_rect.right, state.cursor_y);
            SelectObject(dc, prev_pen);

            // Hint pill centered near top of the active monitor under the cursor.
            let hint_text = if state.monitors.len() > 1 {
                if let Some(idx) = mon_idx {
                    let m = &state.monitors[idx];
                    format!(
                        "{} {} ({}×{})  •  {}",
                        state.labels.monitor_prefix,
                        idx + 1,
                        m.width,
                        m.height,
                        state.labels.hint
                    )
                } else {
                    state.labels.hint.clone()
                }
            } else {
                state.labels.hint.clone()
            };
            let approx_w = (hint_text.chars().count() as i32 * s(8) + s(48))
                .clamp(s(320), (mon_rect.width() - s(32)).max(s(220)));
            let pill_h = s(36);
            let pill_left = mon_rect.left + (mon_rect.width() - approx_w) / 2;
            let pill_top = mon_rect.top + s(20);
            let pill_rect = PixelRect::new(
                pill_left,
                pill_top,
                pill_left + approx_w,
                pill_top + pill_h,
            );
            draw_filled_round_rect(
                dc,
                pill_rect,
                s(18),
                rgb(15, 23, 42),
                Some(rgb(59, 130, 246)),
            );
            draw_centered_text(dc, pill_rect, &hint_text, rgb(241, 245, 249), s(14));
        }

        // Blit composed backbuffer to window DC in one zero-flicker transfer.
        BitBlt(paint_dc, 0, 0, state.vw, state.vh, dc, 0, 0, SRCCOPY);
    }

    unsafe fn update_cursor(state: &OverlayState) {
        let cursor_id = if state.drag != DragMode::None {
            match state.drag {
                DragMode::Drawing { .. } => IDC_CROSS,
                DragMode::Moving { .. } => IDC_SIZEALL,
                DragMode::Resizing { handle, .. } => match handle {
                    ResizeHandle::NorthWest | ResizeHandle::SouthEast => IDC_SIZENWSE,
                    ResizeHandle::NorthEast | ResizeHandle::SouthWest => IDC_SIZENESW,
                    ResizeHandle::North | ResizeHandle::South => IDC_SIZENS,
                    ResizeHandle::East | ResizeHandle::West => IDC_SIZEWE,
                },
                DragMode::None => IDC_CROSS,
            }
        } else if state.hit_toolbar(state.cursor_x, state.cursor_y).is_some() {
            IDC_HAND
        } else if let Some(sel) = state.selection {
            let (_, scale, _) = state.monitor_client_rect_and_scale(state.cursor_x, state.cursor_y);
            let hit_r = ((8.0 * scale).round() as i32).max(8);
            match hit_test_selection_handle(sel, state.cursor_x, state.cursor_y, hit_r) {
                SelectionHit::Handle(h) => match h {
                    ResizeHandle::NorthWest | ResizeHandle::SouthEast => IDC_SIZENWSE,
                    ResizeHandle::NorthEast | ResizeHandle::SouthWest => IDC_SIZENESW,
                    ResizeHandle::North | ResizeHandle::South => IDC_SIZENS,
                    ResizeHandle::East | ResizeHandle::West => IDC_SIZEWE,
                },
                SelectionHit::Move => IDC_SIZEALL,
                SelectionHit::None => IDC_CROSS,
            }
        } else {
            IDC_CROSS
        };
        let cur = LoadCursorW(null_mut(), cursor_id as *const u16);
        if !cur.is_null() {
            SetCursor(cur);
        }
    }

    extern "system" fn overlay_wnd_proc(
        hwnd: *mut c_void,
        msg: u32,
        w_param: usize,
        l_param: isize,
    ) -> isize {
        unsafe {
            let ptr = get_window_userdata(hwnd) as *mut OverlayState;
            if msg == WM_ERASEBKGND {
                return 1;
            }
            if msg == WM_DPICHANGED {
                return 0;
            }
            if ptr.is_null() {
                return DefWindowProcW(hwnd, msg, w_param, l_param);
            }
            let state = &mut *ptr;

            match msg {
                WM_GETMINMAXINFO => {
                    let mmi = &mut *(l_param as *mut MinMaxInfo);
                    mmi.pt_max_size = Point {
                        x: state.vw,
                        y: state.vh,
                    };
                    mmi.pt_max_track_size = Point {
                        x: state.vw.max(16_384),
                        y: state.vh.max(16_384),
                    };
                    0
                }
                WM_SETCURSOR => {
                    update_cursor(state);
                    1
                }
                WM_PAINT => {
                    let mut ps = PaintStruct::default();
                    let hdc = BeginPaint(hwnd, &mut ps);
                    if !hdc.is_null() {
                        paint_overlay(state, hdc);
                    }
                    EndPaint(hwnd, &ps);
                    0
                }
                WM_HOTKEY => {
                    if w_param == HOTKEY_ESC_ID as usize {
                        state.finish(hwnd, OverlayAction::Cancel);
                        return 0;
                    }
                    0
                }
                WM_KEYDOWN | WM_SYSKEYDOWN => {
                    let ctrl_down = (GetKeyState(VK_CONTROL) as u16 & 0x8000) != 0;
                    if w_param == VK_ESCAPE {
                        state.finish(hwnd, OverlayAction::Cancel);
                        return 0;
                    }
                    if msg == WM_SYSKEYDOWN {
                        return DefWindowProcW(hwnd, msg, w_param, l_param);
                    }
                    if w_param == VK_RETURN || w_param == VK_SPACE {
                        if state.selection.is_some() && state.drag == DragMode::None {
                            state.finish(hwnd, OverlayAction::Attach);
                        }
                        return 0;
                    }
                    if ctrl_down && w_param == VK_C {
                        if state.selection.is_some() && state.drag == DragMode::None {
                            state.finish(hwnd, OverlayAction::Copy);
                        }
                        return 0;
                    }
                    if ctrl_down && w_param == VK_E {
                        if state.selection.is_some() && state.drag == DragMode::None {
                            state.finish(hwnd, OverlayAction::Edit);
                        }
                        return 0;
                    }
                    if ctrl_down && w_param == VK_A {
                        let (mon_rect, _, _) =
                            state.monitor_client_rect_and_scale(state.cursor_x, state.cursor_y);
                        state.drag = DragMode::None;
                        state.selection = Some(mon_rect);
                        state.finish(hwnd, OverlayAction::Edit);
                        return 0;
                    }
                    0
                }
                WM_LBUTTONDOWN => {
                    let (x, y) = extract_client_coords(l_param, state.vw, state.vh);
                    state.cursor_x = x;
                    state.cursor_y = y;

                    if let Some(action) = state.hit_toolbar(x, y) {
                        state.finish(hwnd, action);
                        return 0;
                    }

                    if let Some(sel) = state.selection {
                        let (_, scale, _) = state.monitor_client_rect_and_scale(x, y);
                        let hit_r = ((8.0 * scale).round() as i32).max(8);
                        match hit_test_selection_handle(sel, x, y, hit_r) {
                            SelectionHit::Handle(handle) => {
                                state.drag = DragMode::Resizing {
                                    handle,
                                    start_x: x,
                                    start_y: y,
                                    orig: sel,
                                };
                                state.toolbar_rect = None;
                                SetCapture(hwnd);
                                update_cursor(state);
                                InvalidateRect(hwnd, null(), 0);
                                return 0;
                            }
                            SelectionHit::Move => {
                                state.drag = DragMode::Moving {
                                    start_x: x,
                                    start_y: y,
                                    orig: sel,
                                };
                                state.toolbar_rect = None;
                                SetCapture(hwnd);
                                update_cursor(state);
                                InvalidateRect(hwnd, null(), 0);
                                return 0;
                            }
                            SelectionHit::None => {}
                        }
                    }

                    // Start a fresh drag selection.
                    state.drag = DragMode::Drawing {
                        start_x: x,
                        start_y: y,
                    };
                    state.selection = Some(PixelRect::new(x, y, x, y));
                    state.toolbar_rect = None;
                    state.hover_action = None;
                    SetCapture(hwnd);
                    update_cursor(state);
                    InvalidateRect(hwnd, null(), 0);
                    0
                }
                WM_MOUSEMOVE => {
                    let (x, y) = extract_client_coords(l_param, state.vw, state.vh);
                    state.cursor_x = x;
                    state.cursor_y = y;
                    let bounds = state.bounds();
                    match state.drag {
                        DragMode::Drawing { start_x, start_y } => {
                            state.selection =
                                Some(PixelRect::from_points(start_x, start_y, x, y).clamped_to(bounds));
                            InvalidateRect(hwnd, null(), 0);
                        }
                        DragMode::Moving {
                            start_x,
                            start_y,
                            orig,
                        } => {
                            state.selection =
                                Some(apply_move_rect(orig, x - start_x, y - start_y, bounds));
                            InvalidateRect(hwnd, null(), 0);
                        }
                        DragMode::Resizing {
                            handle,
                            start_x,
                            start_y,
                            orig,
                        } => {
                            state.selection = Some(apply_resize_handle(
                                orig,
                                handle,
                                x - start_x,
                                y - start_y,
                                bounds,
                            ));
                            InvalidateRect(hwnd, null(), 0);
                        }
                        DragMode::None => {
                            let next_hover = state.hit_toolbar(x, y);
                            if next_hover != state.hover_action || state.selection.is_none() {
                                state.hover_action = next_hover;
                                InvalidateRect(hwnd, null(), 0);
                            }
                        }
                    }
                    update_cursor(state);
                    0
                }
                WM_LBUTTONUP => {
                    let (x, y) = extract_client_coords(l_param, state.vw, state.vh);
                    state.cursor_x = x;
                    state.cursor_y = y;
                    if state.drag != DragMode::None {
                        ReleaseCapture();
                        let was_drawing = matches!(state.drag, DragMode::Drawing { .. });
                        state.drag = DragMode::None;
                        if was_drawing {
                            if let Some(sel) = state.selection {
                                if sel.width() >= 6 && sel.height() >= 6 {
                                    state.finish(hwnd, OverlayAction::Edit);
                                    return 0;
                                }
                                state.selection = None;
                            }
                        }
                        state.recompute_toolbar();
                        state.hover_action = state.hit_toolbar(x, y);
                        update_cursor(state);
                        InvalidateRect(hwnd, null(), 0);
                    }
                    0
                }
                WM_LBUTTONDBLCLK => {
                    let (x, y) = extract_client_coords(l_param, state.vw, state.vh);
                    state.cursor_x = x;
                    state.cursor_y = y;
                    if let Some(sel) = state.selection {
                        if sel.contains(x, y) && state.hit_toolbar(x, y).is_none() {
                            state.finish(hwnd, OverlayAction::Edit);
                            return 0;
                        }
                    } else {
                        // Double-click in Idle captures the entire active monitor directly into the editor.
                        let (mon_rect, _, _) = state.monitor_client_rect_and_scale(x, y);
                        state.drag = DragMode::None;
                        state.selection = Some(mon_rect);
                        state.finish(hwnd, OverlayAction::Edit);
                        return 0;
                    }
                    0
                }
                WM_RBUTTONUP => {
                    if state.selection.is_some() || state.drag != DragMode::None {
                        ReleaseCapture();
                        state.drag = DragMode::None;
                        state.selection = None;
                        state.toolbar_rect = None;
                        state.hover_action = None;
                        update_cursor(state);
                        InvalidateRect(hwnd, null(), 0);
                    } else {
                        state.finish(hwnd, OverlayAction::Cancel);
                    }
                    0
                }
                WM_CANCELMODE => {
                    if state.drag != DragMode::None {
                        ReleaseCapture();
                        state.drag = DragMode::None;
                        state.recompute_toolbar();
                        InvalidateRect(hwnd, null(), 0);
                    }
                    0
                }
                _ => DefWindowProcW(hwnd, msg, w_param, l_param),
            }
        }
    }

    fn ensure_overlay_window_class(h_instance: *mut c_void) -> Result<Vec<u16>, String> {
        static REGISTER_ONCE: Once = Once::new();
        let class_name = to_wide_nul("TezaRegionCaptureOverlayClass");
        REGISTER_ONCE.call_once(|| {
            let wc = WndClassExW {
                cb_size: size_of::<WndClassExW>() as u32,
                style: CS_DBLCLKS,
                lpfn_wnd_proc: Some(overlay_wnd_proc),
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance,
                h_icon: null_mut(),
                h_cursor: unsafe { LoadCursorW(null_mut(), IDC_ARROW as *const u16) },
                hbr_background: null_mut(),
                lpsz_menu_name: null(),
                lpsz_class_name: class_name.as_ptr(),
                h_icon_sm: null_mut(),
            };
            unsafe {
                RegisterClassExW(&wc);
            }
        });
        Ok(class_name)
    }

    pub(super) unsafe fn drain_thread_wm_quit() -> usize {
        let mut drained = 0usize;
        let mut msg = Msg::default();
        while PeekMessageW(&mut msg, null_mut(), WM_QUIT, WM_QUIT, PM_REMOVE) != 0 {
            drained = drained.saturating_add(1);
        }
        drained
    }

    pub fn capture_screen_region(
        labels: RegionOverlayLabels,
        capture_dir: Option<std::path::PathBuf>,
    ) -> Result<RegionCaptureDto, String> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let monitors = enumerate_monitors();
        let monitor_scales: Vec<f32> = monitors
            .iter()
            .map(|m| {
                let cx = m.left.saturating_add((m.width as i32) / 2);
                let cy = m.top.saturating_add((m.height as i32) / 2);
                get_monitor_dpi_scale(cx, cy)
            })
            .collect();

        let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
        let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
        let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
        let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
        if vw <= 0 || vh <= 0 || vw > 16_384 || vh > 16_384 {
            return Err("Không xác định được kích thước màn hình để chụp vùng".into());
        }

        let screen_dc_raw = unsafe { GetDC(null_mut()) };
        if screen_dc_raw.is_null() {
            return Err("Không lấy được Device Context màn hình Windows".into());
        }
        let screen_dc = ScreenDcGuard(screen_dc_raw);

        let orig_dc_raw = unsafe { CreateCompatibleDC(screen_dc.0) };
        let dim_dc_raw = unsafe { CreateCompatibleDC(screen_dc.0) };
        let back_dc_raw = unsafe { CreateCompatibleDC(screen_dc.0) };
        if orig_dc_raw.is_null() || dim_dc_raw.is_null() || back_dc_raw.is_null() {
            if !orig_dc_raw.is_null() {
                unsafe { DeleteDC(orig_dc_raw) };
            }
            if !dim_dc_raw.is_null() {
                unsafe { DeleteDC(dim_dc_raw) };
            }
            if !back_dc_raw.is_null() {
                unsafe { DeleteDC(back_dc_raw) };
            }
            return Err("Không tạo được bộ nhớ DC cho lớp phủ chụp màn hình".into());
        }
        let orig_dc = MemDcGuard(orig_dc_raw);
        let dim_dc = MemDcGuard(dim_dc_raw);
        let back_dc = MemDcGuard(back_dc_raw);

        let bmi = BitmapInfo {
            bmi_header: BitmapInfoHeader {
                bi_size: size_of::<BitmapInfoHeader>() as u32,
                bi_width: vw,
                bi_height: -vh, // top-down DIB
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_RGB,
                bi_size_image: 0,
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            bmi_colors: [0],
        };

        let mut orig_bits_ptr: *mut c_void = null_mut();
        let orig_bmp_raw = unsafe {
            CreateDIBSection(
                screen_dc.0,
                &bmi,
                DIB_RGB_COLORS,
                &mut orig_bits_ptr,
                null_mut(),
                0,
            )
        };
        if orig_bmp_raw.is_null() || orig_bits_ptr.is_null() {
            return Err("Không tạo được DIB ảnh gốc chụp màn hình".into());
        }
        let orig_bmp = GdiObjGuard(orig_bmp_raw);

        let mut dim_bits_ptr: *mut c_void = null_mut();
        let dim_bmp_raw = unsafe {
            CreateDIBSection(
                screen_dc.0,
                &bmi,
                DIB_RGB_COLORS,
                &mut dim_bits_ptr,
                null_mut(),
                0,
            )
        };
        if dim_bmp_raw.is_null() || dim_bits_ptr.is_null() {
            return Err("Không tạo được DIB lớp phủ mờ".into());
        }
        let dim_bmp = GdiObjGuard(dim_bmp_raw);

        let back_bmp_raw = unsafe { CreateCompatibleBitmap(screen_dc.0, vw, vh) };
        if back_bmp_raw.is_null() {
            return Err("Không tạo được backbuffer cho lớp phủ chụp màn hình".into());
        }
        let back_bmp = GdiObjGuard(back_bmp_raw);

        let _sel_orig = SelectGuard {
            dc: orig_dc.0,
            prev: unsafe { SelectObject(orig_dc.0, orig_bmp.0) },
        };
        let _sel_dim = SelectGuard {
            dc: dim_dc.0,
            prev: unsafe { SelectObject(dim_dc.0, dim_bmp.0) },
        };
        let _sel_back = SelectGuard {
            dc: back_dc.0,
            prev: unsafe { SelectObject(back_dc.0, back_bmp.0) },
        };

        let blt_ok = unsafe {
            BitBlt(
                orig_dc.0,
                0,
                0,
                vw,
                vh,
                screen_dc.0,
                vx,
                vy,
                SRCCOPY | CAPTUREBLT,
            )
        };
        if blt_ok == 0 {
            return Err("Chụp màn hình thất bại (BitBlt bị từ chối hoặc màn hình đang khóa)".into());
        }
        unsafe {
            GdiFlush();
        }

        let byte_len = (vw as usize)
            .checked_mul(vh as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| "Kích thước màn hình vượt giới hạn bộ nhớ".to_string())?;
        let orig_slice = unsafe { std::slice::from_raw_parts(orig_bits_ptr as *const u8, byte_len) };
        let dim_slice = unsafe { std::slice::from_raw_parts_mut(dim_bits_ptr as *mut u8, byte_len) };
        dim_bgra_pixels(orig_slice, dim_slice);

        // Initial cursor position in overlay client coords.
        let mut cursor_pt = Point::default();
        unsafe {
            GetCursorPos(&mut cursor_pt);
        }
        let init_cx = cursor_pt.x.saturating_sub(vx).clamp(0, vw);
        let init_cy = cursor_pt.y.saturating_sub(vy).clamp(0, vh);

        let h_instance = unsafe { GetModuleHandleW(null()) };
        let class_name = ensure_overlay_window_class(h_instance)?;
        let win_title = to_wide_nul("Teza Screen Region Capture");

        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
                class_name.as_ptr(),
                win_title.as_ptr(),
                WS_POPUP,
                vx,
                vy,
                vw,
                vh,
                null_mut(),
                null_mut(),
                h_instance,
                null_mut(),
            )
        };
        if hwnd.is_null() {
            return Err("Không thể tạo cửa sổ chọn vùng chụp màn hình".into());
        }

        let mut state = Box::new(OverlayState {
            vx,
            vy,
            vw,
            vh,
            orig_dc: orig_dc.0,
            dim_dc: dim_dc.0,
            back_dc: back_dc.0,
            monitors: monitors.clone(),
            monitor_scales,
            labels,
            cursor_x: init_cx,
            cursor_y: init_cy,
            selection: None,
            drag: DragMode::None,
            toolbar_buttons: [
                ToolbarButton {
                    action: OverlayAction::Attach,
                    rect: PixelRect::default(),
                },
                ToolbarButton {
                    action: OverlayAction::Edit,
                    rect: PixelRect::default(),
                },
                ToolbarButton {
                    action: OverlayAction::Copy,
                    rect: PixelRect::default(),
                },
                ToolbarButton {
                    action: OverlayAction::Cancel,
                    rect: PixelRect::default(),
                },
            ],
            toolbar_rect: None,
            hover_action: None,
            result: None,
        });

        unsafe {
            set_window_userdata(hwnd, (&mut *state as *mut OverlayState) as isize);
            // Explicitly span the entire virtual screen across all monitors (including negative X/Y).
            SetWindowPos(
                hwnd,
                HWND_TOPMOST as *mut c_void,
                vx,
                vy,
                vw,
                vh,
                SWP_SHOWWINDOW,
            );
            // After hiding Teza's main window, Windows transfers foreground ownership to whatever
            // window was underneath; attach thread input briefly so the overlay immediately gets
            // real keyboard focus (Esc / Ctrl+A / Enter work without clicking first).
            force_foreground_focus(hwnd);
            // Register a temporary overlay-scoped Esc hotkey as an ironclad fallback in case an
            // elevated (Admin) window was behind Teza and UIPI blocked AttachThreadInput.
            let esc_hotkey_registered = RegisterHotKey(hwnd, HOTKEY_ESC_ID, 0, VK_ESCAPE as u32) != 0;
            UpdateWindow(hwnd);

            // Drain any stale WM_QUIT queued on this reused Tokio blocking worker thread
            // before entering GetMessageW so the overlay never exits prematurely.
            drain_thread_wm_quit();

            let mut msg = Msg::default();
            while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
                if state.result.is_some() {
                    break;
                }
            }

            if esc_hotkey_registered {
                UnregisterHotKey(hwnd, HOTKEY_ESC_ID);
            }
            ReleaseCapture();
            set_window_userdata(hwnd, 0);
            DestroyWindow(hwnd);
            // Leave the worker thread's Win32 message queue clean before returning it to the pool.
            drain_thread_wm_quit();
        }

        let (action, selection_opt) = state.result.unwrap_or((OverlayAction::Cancel, None));
        if action == OverlayAction::Cancel {
            return Ok(RegionCaptureDto {
                cancelled: true,
                action: "cancel".into(),
                monitors,
                ..Default::default()
            });
        }
        let Some(sel) = selection_opt else {
            return Ok(RegionCaptureDto {
                cancelled: true,
                action: "cancel".into(),
                monitors,
                ..Default::default()
            });
        };

        let center_sx = vx.saturating_add((sel.left + sel.right) / 2);
        let center_sy = vy.saturating_add((sel.top + sel.bottom) / 2);
        let active_monitor_index = find_monitor_at_point(&monitors, center_sx, center_sy);

        let (crop_w, crop_h, rgba) = crop_bgra_to_rgba(orig_slice, vw as u32, vh as u32, sel)?;

        if action == OverlayAction::Copy {
            crate::clipboard::copy_rgba_image_native(crop_w, crop_h, &rgba)?;
            return Ok(RegionCaptureDto {
                cancelled: false,
                action: "copy".into(),
                width: crop_w,
                height: crop_h,
                monitors,
                active_monitor_index,
                ..Default::default()
            });
        }

        if action != OverlayAction::Edit {
            if let Some(ref dir) = capture_dir {
                if let Ok((saved_path, file_name, size_bytes, eff_w, eff_h)) =
                    write_rgba_optimized_capture_file(crop_w, crop_h, &rgba, dir)
                {
                    let display_path = crate::file_dialog::normalize_os_display_path(&saved_path)
                        .to_string_lossy()
                        .into_owned();
                    return Ok(RegionCaptureDto {
                        cancelled: false,
                        action: "attach".into(),
                        data_url: None,
                        width: eff_w,
                        height: eff_h,
                        monitors,
                        active_monitor_index,
                        file_path: Some(display_path),
                        file_name: Some(file_name),
                        size_bytes: Some(size_bytes),
                    });
                }
            }
        }

        let data_url = encode_rgba_png_data_url(crop_w, crop_h, &rgba)?;
        let action_str = match action {
            OverlayAction::Edit => "edit",
            _ => "attach",
        };
        Ok(RegionCaptureDto {
            cancelled: false,
            action: action_str.into(),
            data_url: Some(data_url),
            width: crop_w,
            height: crop_h,
            monitors,
            active_monitor_index,
            file_path: None,
            file_name: None,
            size_bytes: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgra_to_rgba_opaque_swaps_channels_and_forces_alpha() {
        let bgra = [10u8, 20, 30, 0, 40, 50, 60, 128];
        let rgba = bgra_to_rgba_opaque(&bgra).unwrap();
        assert_eq!(rgba, vec![30, 20, 10, 255, 60, 50, 40, 255]);
        assert!(bgra_to_rgba_opaque(&[1, 2, 3]).is_err());
    }

    #[test]
    fn encode_rgba_png_data_url_produces_valid_png_and_validates_inputs() {
        assert!(encode_rgba_png_data_url(0, 2, &[]).is_err());
        assert!(encode_rgba_png_data_url(2, 0, &[]).is_err());
        assert!(encode_rgba_png_data_url(16_385, 1, &[]).is_err());
        assert!(encode_rgba_png_data_url(2, 2, &[0u8; 8]).is_err());

        let rgba = [
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        let url = encode_rgba_png_data_url(2, 2, &rgba).unwrap();
        let b64 = url.strip_prefix("data:image/png;base64,").unwrap();
        let decoded = B64.decode(b64).unwrap();
        assert!(decoded.starts_with(b"\x89PNG\r\n\x1a\n"));
    }

    #[test]
    fn optimized_screenshot_encoder_uses_png_for_small_crops_and_jpeg_for_large_captures() {
        // Small crop (100x100 = 10k px <= 400k threshold) -> crisp lossless PNG
        let small_rgba = vec![200u8; 100 * 100 * 4];
        let (small_bytes, small_ext, sw, sh) =
            encode_rgba_optimized_bytes(100, 100, &small_rgba).unwrap();
        assert_eq!((small_ext, sw, sh), ("png", 100, 100));
        assert!(small_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        // Large screenshot (1000x600 = 600k px > 400k threshold) -> high-quality JPEG Q92
        let mut large_rgba = vec![0u8; 1000 * 600 * 4];
        for (idx, px) in large_rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            px[0] = (idx % 251) as u8;
            px[1] = ((idx / 7) % 251) as u8;
            px[2] = ((idx / 19) % 251) as u8;
            px[3] = 255;
        }
        let (large_bytes, large_ext, lw, lh) =
            encode_rgba_optimized_bytes(1000, 600, &large_rgba).unwrap();
        assert_eq!((large_ext, lw, lh), ("jpg", 1000, 600));
        assert!(large_bytes.starts_with(&[0xff, 0xd8, 0xff]));

        // Downscaling preserves aspect ratio within max_dim
        let oversized = vec![128u8; 3200 * 1600 * 4];
        let (dw, dh, scaled) = downscale_rgba_if_needed(3200, 1600, &oversized, 2560);
        assert_eq!((dw, dh), (2560, 1280));
        assert_eq!(scaled.len(), 2560 * 1280 * 4);
    }

    #[test]
    fn crop_bgra_to_rgba_extracts_exact_subrect_and_dim_darkens() {
        // 3x2 BGRA image where pixel (x, y) has B=x*10, G=y*50, R=200
        let mut bgra = Vec::new();
        for y in 0..2u8 {
            for x in 0..3u8 {
                bgra.extend_from_slice(&[x * 10, y * 50, 200, 0]);
            }
        }
        let (cw, ch, rgba) =
            crop_bgra_to_rgba(&bgra, 3, 2, PixelRect::new(1, 0, 3, 2)).unwrap();
        assert_eq!((cw, ch), (2, 2));
        assert_eq!(
            rgba,
            vec![
                200, 0, 10, 255, 200, 0, 20, 255, // row 0: x=1, x=2
                200, 50, 10, 255, 200, 50, 20, 255, // row 1: x=1, x=2
            ]
        );

        let mut dimmed = vec![0u8; bgra.len()];
        dim_bgra_pixels(&bgra, &mut dimmed);
        assert!(dimmed[2] < bgra[2] && dimmed[2] > 0);
        assert_eq!(dimmed[3], 255);
    }

    #[test]
    fn multi_monitor_lookup_handles_negative_coordinates_and_clamps_toolbar() {
        let monitors = vec![
            MonitorInfoDto {
                index: 0,
                label: "Màn hình 1".into(),
                left: 0,
                top: 0,
                width: 2560,
                height: 1440,
                is_primary: true,
            },
            MonitorInfoDto {
                index: 1,
                label: "Màn hình 2".into(),
                left: -1920,
                top: 200,
                width: 1920,
                height: 1080,
                is_primary: false,
            },
        ];

        assert_eq!(find_monitor_at_point(&monitors, 500, 500), Some(0));
        assert_eq!(find_monitor_at_point(&monitors, -1000, 600), Some(1));
        // Dead-zone above monitor 2 at (-1000, 50) snaps to nearest monitor (index 1).
        assert_eq!(find_monitor_at_point(&monitors, -1000, 50), Some(1));

        // Toolbar anchored near bottom edge of monitor 2 flips above selection.
        let mon2_bounds = PixelRect::new(0, 200, 1920, 1280);
        let sel_near_bottom = PixelRect::new(100, 1100, 600, 1270);
        let tb = compute_toolbar_rect(sel_near_bottom, mon2_bounds, 340, 42, 10);
        assert!(tb.top >= mon2_bounds.top + 8);
        assert!(tb.bottom <= sel_near_bottom.top);
        assert!(tb.left >= mon2_bounds.left + 8 && tb.right <= mon2_bounds.right - 8);
    }

    #[test]
    fn selection_handle_hit_test_resize_and_move_preserve_bounds() {
        let bounds = PixelRect::new(0, 0, 1920, 1080);
        let sel = PixelRect::new(100, 200, 500, 600);
        assert_eq!(
            hit_test_selection_handle(sel, 102, 198, 8),
            SelectionHit::Handle(ResizeHandle::NorthWest)
        );
        assert_eq!(
            hit_test_selection_handle(sel, 300, 600, 8),
            SelectionHit::Handle(ResizeHandle::South)
        );
        assert_eq!(hit_test_selection_handle(sel, 250, 350, 8), SelectionHit::Move);
        assert_eq!(hit_test_selection_handle(sel, 20, 20, 8), SelectionHit::None);

        let moved = apply_move_rect(sel, 2000, 2000, bounds);
        assert_eq!((moved.width(), moved.height()), (400, 400));
        assert_eq!((moved.right, moved.bottom), (1920, 1080));

        let resized = apply_resize_handle(sel, ResizeHandle::SouthEast, -50, 100, bounds);
        assert_eq!(resized, PixelRect::new(100, 200, 450, 700));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn drain_thread_wm_quit_clears_stale_quit_message() {
        #[link(name = "user32")]
        extern "system" {
            fn PostQuitMessage(n_exit_code: i32);
        }

        // Run on a dedicated worker thread so we never touch the test runner thread's queue.
        let (first_drain, second_drain) = std::thread::spawn(|| unsafe {
            PostQuitMessage(0);
            let first = win32::drain_thread_wm_quit();
            let second = win32::drain_thread_wm_quit();
            (first, second)
        })
        .join()
        .expect("worker thread join");

        assert!(first_drain >= 1, "expected stale WM_QUIT to be drained");
        assert_eq!(second_drain, 0, "queue must be empty after draining WM_QUIT");
    }

    #[test]
    fn write_topdown_bgra_as_bmp_emits_valid_padded_24bit_bmp_and_upscale_2x() {
        // 3x2 BGRA image (row_bytes = 9 -> padded to 12 bytes per row)
        let bgra: Vec<u8> = vec![
            // top row y=0: (B,G,R,A)
            10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255,
            // bottom row y=1:
            1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255,
        ];
        let tmp = std::env::temp_dir().join(format!("teza-bmp-test-{}.bmp", std::process::id()));
        write_topdown_bgra_as_bmp(3, 2, &bgra, &tmp).unwrap();
        let bytes = std::fs::read(&tmp).unwrap();
        let _ = std::fs::remove_file(&tmp);

        assert_eq!(&bytes[0..2], b"BM");
        assert_eq!(bytes.len(), 54 + 12 * 2);
        // Bottom-up BMP writes y=1 first at offset 54, followed by 3 zero pad bytes
        assert_eq!(&bytes[54..66], &[1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 0, 0]);
        // Top row y=0 comes second at offset 66
        assert_eq!(&bytes[66..78], &[10, 20, 30, 40, 50, 60, 70, 80, 90, 0, 0, 0]);

        let rgba = bgra_to_rgba_opaque(&bgra).unwrap();
        let (uw, uh, up) = upscale_rgba_2x(3, 2, &rgba);
        assert_eq!((uw, uh, up.len()), (6, 4, 6 * 4 * 4));
    }

    #[test]
    fn parse_capture_hotkey_spec_validates_normalizes_and_rejects_invalid() {
        let (h1, lbl1) = parse_capture_hotkey_spec("shift + ctrl + s")
            .unwrap()
            .unwrap();
        assert_eq!(lbl1, "Ctrl+Shift+S");
        assert_eq!(h1.modifiers, 0x0002 | 0x0004);
        assert_eq!(h1.vk, u32::from(b'S'));

        let (h2, lbl2) = parse_capture_hotkey_spec(DEFAULT_CAPTURE_INCLUDE_HOTKEY)
            .unwrap()
            .unwrap();
        assert_eq!(lbl2, "Ctrl+Alt+D");
        assert_eq!(h2.modifiers, 0x0002 | 0x0001);
        assert_eq!(h2.vk, u32::from(b'D'));

        let (h3, lbl3) = parse_capture_hotkey_spec("Ctrl+F9").unwrap().unwrap();
        assert_eq!(lbl3, "Ctrl+F9");
        assert_eq!(h3.vk, 0x78);

        let (h4, lbl4) = parse_capture_hotkey_spec("Alt+PrtSc").unwrap().unwrap();
        assert_eq!(lbl4, "Alt+PrintScreen");
        assert_eq!(h4.vk, 0x2C);

        assert_eq!(parse_capture_hotkey_spec("   ").unwrap(), None);
        assert!(parse_capture_hotkey_spec("Shift+S").is_err());
        assert!(parse_capture_hotkey_spec("S").is_err());
        assert!(parse_capture_hotkey_spec("Win+Shift+S").is_err());
        assert!(parse_capture_hotkey_spec("Ctrl+Shift+S+D").is_err());
    }
}
