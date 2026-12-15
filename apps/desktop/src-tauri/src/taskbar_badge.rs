use std::collections::HashMap;
use tauri::{image::Image, AppHandle, State};

use crate::runtime::AppState;

pub const MAIN_TRAY_ID: &str = "main-tray";

#[derive(Debug, Default)]
pub struct TaskbarBadgeState {
    window_badges: HashMap<String, u32>,
    tray_unread: Option<u32>,
}

/// 5x7 crisp bold bitmap glyphs for digits `0..=9` and `+`.
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        '0' => [
            0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110,
        ],
        '1' => [
            0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110,
        ],
        '2' => [
            0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111,
        ],
        '3' => [
            0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110,
        ],
        '4' => [
            0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010,
        ],
        '5' => [
            0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110,
        ],
        '6' => [
            0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110,
        ],
        '7' => [
            0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000,
        ],
        '8' => [
            0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110,
        ],
        '9' => [
            0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100,
        ],
        '+' => [
            0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000,
        ],
        _ => [0; 7],
    }
}

/// 4x6 compact crisp glyphs for `99+` so 3 characters fit cleanly inside a 32x32 taskbar overlay.
fn glyph_4x6(ch: char) -> [u8; 6] {
    match ch {
        '9' => [0b0110, 0b1001, 0b1001, 0b0111, 0b0001, 0b0110],
        '+' => [0b0000, 0b0100, 0b1110, 0b0100, 0b0000, 0b0000],
        _ => [0; 6],
    }
}

fn blend_pixel(buf: &mut [u8], width: u32, x: u32, y: u32, rgba: [u8; 4]) {
    let [sr, sg, sb, sa] = rgba;
    if sa == 0 {
        return;
    }
    let idx = ((y * width + x) * 4) as usize;
    if idx + 3 >= buf.len() {
        return;
    }
    if sa == 255 {
        buf[idx] = sr;
        buf[idx + 1] = sg;
        buf[idx + 2] = sb;
        buf[idx + 3] = 255;
        return;
    }
    let alpha_s = f32::from(sa) / 255.0;
    let alpha_d = f32::from(buf[idx + 3]) / 255.0;
    let out_a = alpha_s + alpha_d * (1.0 - alpha_s);
    if out_a <= 0.0001 {
        return;
    }
    let blend = |s: u8, d: u8| -> u8 {
        let v = (f32::from(s) * alpha_s + f32::from(d) * alpha_d * (1.0 - alpha_s)) / out_a;
        v.round().clamp(0.0, 255.0) as u8
    };
    buf[idx] = blend(sr, buf[idx]);
    buf[idx + 1] = blend(sg, buf[idx + 1]);
    buf[idx + 2] = blend(sb, buf[idx + 2]);
    buf[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

/// Render a crisp 32x32 RGBA Windows taskbar overlay badge (`1`..`99`, `99+`).
/// Returns `None` when `count == 0`.
pub fn render_taskbar_badge_rgba(count: u32) -> Option<(u32, u32, Vec<u8>)> {
    if count == 0 {
        return None;
    }
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];

    // Draw a crisp anti-aliased red circle (1..99) or rounded pill (99+) with a white rim.
    let is_plus = count > 99;
    let cx = 15.5_f32;
    let cy = 15.5_f32;
    let half_w = 14.5_f32;
    let half_h = if is_plus { 12.0_f32 } else { 14.5_f32 };
    let radius = half_h;
    let flat_half_x = (half_w - radius).max(0.0);

    for y in 0..SIZE {
        for x in 0..SIZE {
            let px = x as f32;
            let py = y as f32;
            let dx = ((px - cx).abs() - flat_half_x).max(0.0);
            let dy = (py - cy).abs();
            let dist = (dx * dx + dy * dy).sqrt() - radius;
            if dist <= 1.0 {
                let outer_alpha = (1.0 - dist.max(0.0)).clamp(0.0, 1.0);
                // White outer border ring (~1.6px) for high contrast over any taskbar theme.
                let is_inner = dist <= -1.6;
                if is_inner {
                    blend_pixel(&mut rgba, SIZE, x, y, [239, 68, 68, (outer_alpha * 255.0) as u8]);
                } else {
                    let inner_blend = ((-dist) / 1.6).clamp(0.0, 1.0);
                    // Pure white border fading cleanly into red interior.
                    let r = (255.0 * (1.0 - inner_blend * 0.15) + 239.0 * (inner_blend * 0.15)) as u8;
                    let g = (255.0 * (1.0 - inner_blend * 0.15) + 68.0 * (inner_blend * 0.15)) as u8;
                    let b = (255.0 * (1.0 - inner_blend * 0.15) + 68.0 * (inner_blend * 0.15)) as u8;
                    blend_pixel(&mut rgba, SIZE, x, y, [r, g, b, (outer_alpha * 255.0) as u8]);
                }
            }
        }
    }

    if is_plus {
        // Draw crisp `99+` using 4x6 glyphs at 2x scale (with 1px gap: 8+1+8+1+6 = 24px wide, 12px tall).
        let chars = ['9', '9', '+'];
        let scale = 2u32;
        let glyph_w = 4u32 * scale;
        let glyph_h = 6u32 * scale;
        let gap = 1u32;
        let total_w = glyph_w * 2 + (3 * scale) + gap * 2;
        let start_x = (SIZE.saturating_sub(total_w)) / 2;
        let start_y = (SIZE.saturating_sub(glyph_h)) / 2;
        let mut cursor_x = start_x;
        for ch in chars {
            let rows = glyph_4x6(ch);
            let cols = if ch == '+' { 3u32 } else { 4u32 };
            for (ry, bits) in rows.iter().enumerate() {
                for rx in 0..cols {
                    let mask = 1u8 << (3 - rx);
                    if (bits & mask) != 0 {
                        for sy in 0..scale {
                            for sx in 0..scale {
                                let x = cursor_x + rx * scale + sx;
                                let y = start_y + (ry as u32) * scale + sy;
                                if x < SIZE && y < SIZE {
                                    blend_pixel(&mut rgba, SIZE, x, y, [255, 255, 255, 255]);
                                }
                            }
                        }
                    }
                }
            }
            cursor_x += cols * scale + gap;
        }
    } else {
        let text = count.to_string();
        let chars: Vec<char> = text.chars().collect();
        let scale = 2u32;
        let glyph_w = 5u32 * scale;
        let glyph_h = 7u32 * scale;
        let gap = 2u32;
        let total_w = (chars.len() as u32) * glyph_w + (chars.len().saturating_sub(1) as u32) * gap;
        let start_x = (SIZE.saturating_sub(total_w)) / 2;
        let start_y = (SIZE.saturating_sub(glyph_h)) / 2;
        for (i, ch) in chars.iter().enumerate() {
            let rows = glyph_5x7(*ch);
            let base_x = start_x + (i as u32) * (glyph_w + gap);
            for (ry, bits) in rows.iter().enumerate() {
                for rx in 0..5u32 {
                    let mask = 1u8 << (4 - rx);
                    if (bits & mask) != 0 {
                        for sy in 0..scale {
                            for sx in 0..scale {
                                let x = base_x + rx * scale + sx;
                                let y = start_y + (ry as u32) * scale + sy;
                                if x < SIZE && y < SIZE {
                                    blend_pixel(&mut rgba, SIZE, x, y, [255, 255, 255, 255]);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Some((SIZE, SIZE, rgba))
}

/// Composite a crisp top-right unread red dot onto a copy of the base System Tray icon RGBA.
pub fn render_tray_icon_with_dot(base_rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let mut out = base_rgba.to_vec();
    if width == 0 || height == 0 || out.len() != (width as usize * height as usize * 4) {
        return out;
    }
    let min_dim = width.min(height) as f32;
    let outer_r = (min_dim * 0.25).clamp(4.0, 12.0);
    let inner_r = (outer_r - (min_dim * 0.05).clamp(1.0, 2.0)).max(2.5);
    let cx = (width as f32) - outer_r - 1.0;
    let cy = outer_r + 1.0;

    for y in 0..height {
        for x in 0..width {
            let dx = (x as f32) - cx;
            let dy = (y as f32) - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= outer_r + 0.8 {
                let cov = (outer_r + 0.8 - dist).clamp(0.0, 1.0);
                if dist <= inner_r {
                    blend_pixel(&mut out, width, x, y, [239, 68, 68, (cov * 255.0) as u8]);
                } else {
                    blend_pixel(&mut out, width, x, y, [255, 255, 255, (cov * 255.0) as u8]);
                }
            }
        }
    }
    out
}

pub fn format_tray_tooltip(unread: u32) -> String {
    if unread == 0 {
        "Teza".to_string()
    } else if unread > 99 {
        "Teza — 99+ chưa đọc".to_string()
    } else {
        format!("Teza — {unread} chưa đọc")
    }
}

fn bucket_badge_count(count: u32) -> u32 {
    if count > 99 {
        100
    } else {
        count
    }
}

#[tauri::command]
pub(crate) async fn app_set_unread_badge(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    window_unread: u32,
    total_unread: Option<u32>,
    is_locked: Option<bool>,
) -> Result<(), String> {
    let locked = is_locked.unwrap_or(false)
        || state
            .passcode_locked
            .load(std::sync::atomic::Ordering::SeqCst);
    let effective_win_bucket = if locked {
        0
    } else {
        bucket_badge_count(window_unread)
    };
    let effective_tray_count = total_unread.map(|n| if locked { 0 } else { n });

    let label = window.label().to_string();
    let (need_win_update, need_tray_tooltip, need_tray_icon_toggle) = {
        let mut guard = state.taskbar_badge.lock().await;
        let prev_win = guard.window_badges.get(&label).copied();
        let win_changed = prev_win != Some(effective_win_bucket);
        if win_changed {
            guard.window_badges.insert(label.clone(), effective_win_bucket);
        }

        let mut tray_tooltip_changed = false;
        let mut tray_dot_changed = false;
        if label == "main" {
            if let Some(next_total) = effective_tray_count {
                let prev_total = guard.tray_unread;
                if prev_total != Some(next_total) {
                    tray_tooltip_changed = true;
                    tray_dot_changed = prev_total.map(|p| p > 0) != Some(next_total > 0);
                    guard.tray_unread = Some(next_total);
                }
            }
        }
        (win_changed, tray_tooltip_changed, tray_dot_changed)
    };

    #[cfg(target_os = "windows")]
    if need_win_update {
        let icon_opt = render_taskbar_badge_rgba(effective_win_bucket)
            .map(|(w, h, rgba)| Image::new_owned(rgba, w, h));
        let _ = window.set_overlay_icon(icon_opt);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = need_win_update;

    if label == "main" && (need_tray_tooltip || need_tray_icon_toggle) {
        if let Some(next_total) = effective_tray_count {
            if let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) {
                if need_tray_tooltip {
                    let _ = tray.set_tooltip(Some(format_tray_tooltip(next_total)));
                }
                if need_tray_icon_toggle {
                    if let Some(base_icon) = app.default_window_icon().cloned() {
                        if next_total > 0 {
                            let w = base_icon.width();
                            let h = base_icon.height();
                            let dotted = render_tray_icon_with_dot(base_icon.rgba(), w, h);
                            let _ = tray.set_icon(Some(Image::new_owned(dotted, w, h)));
                        } else {
                            let _ = tray.set_icon(Some(base_icon));
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_taskbar_badge_for_zero_single_double_and_overflow_counts() {
        assert!(render_taskbar_badge_rgba(0).is_none());

        for count in [1u32, 9, 42, 99, 100, 999] {
            let (w, h, rgba) = render_taskbar_badge_rgba(count).expect("badge image");
            assert_eq!((w, h), (32, 32));
            assert_eq!(rgba.len(), 32 * 32 * 4);
            // Must contain both red fill pixels and bright white text/border pixels.
            let has_red = rgba
                .as_chunks::<4>()
                .0
                .iter()
                .any(|px| px[0] >= 220 && px[1] <= 90 && px[2] <= 90 && px[3] >= 200);
            let has_white = rgba
                .as_chunks::<4>()
                .0
                .iter()
                .any(|px| px[0] >= 245 && px[1] >= 245 && px[2] >= 245 && px[3] >= 240);
            assert!(has_red, "expected red fill for count={count}");
            assert!(has_white, "expected white text/border for count={count}");
        }
    }

    #[test]
    fn tray_dot_overlay_adds_red_indicator_in_top_right_and_formats_tooltip() {
        let base = vec![0u8; 32 * 32 * 4];
        let dotted = render_tray_icon_with_dot(&base, 32, 32);
        assert_eq!(dotted.len(), base.len());
        // Top-right quadrant must have red pixels; bottom-left remains untouched transparent.
        let top_right_has_red = (0..16).any(|y| {
            (16..32).any(|x| {
                let idx = (y * 32 + x) * 4;
                dotted[idx] >= 220 && dotted[idx + 1] <= 90 && dotted[idx + 3] >= 200
            })
        });
        assert!(top_right_has_red);
        assert_eq!(dotted[(31 * 32) * 4 + 3], 0);

        assert_eq!(format_tray_tooltip(0), "Teza");
        assert_eq!(format_tray_tooltip(5), "Teza — 5 chưa đọc");
        assert_eq!(format_tray_tooltip(150), "Teza — 99+ chưa đọc");
    }
}
