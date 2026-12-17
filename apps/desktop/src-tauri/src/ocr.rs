use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct OcrLanguageDto {
    pub tag: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct OcrBoxDto {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct OcrResultDto {
    pub text: String,
    pub lines: Vec<String>,
    pub boxes: Vec<OcrBoxDto>,
    pub language_tag: String,
    pub available_languages: Vec<OcrLanguageDto>,
    pub engine: String,
    pub engine_label: String,
    pub ai_available: bool,
    pub local_vi_installed: bool,
    pub warning: Option<String>,
}

pub fn has_vietnamese_windows_ocr(available: &[OcrLanguageDto]) -> bool {
    available.iter().any(|l| {
        let t = l.tag.to_ascii_lowercase();
        t == "vi" || t.starts_with("vi-")
    })
}

pub fn select_preferred_ocr_language_index(
    available: &[OcrLanguageDto],
    preferred_tag: Option<&str>,
) -> Option<usize> {
    if available.is_empty() {
        return None;
    }
    if let Some(pref) = preferred_tag.map(str::trim).filter(|s| !s.is_empty()) {
        let pref_lower = pref.to_ascii_lowercase();
        let pref_base = pref_lower.split('-').next().unwrap_or(&pref_lower);
        if let Some(idx) = available
            .iter()
            .position(|l| l.tag.to_ascii_lowercase() == pref_lower)
        {
            return Some(idx);
        }
        if let Some(idx) = available.iter().position(|l| {
            let t = l.tag.to_ascii_lowercase();
            t.split('-').next().unwrap_or(&t) == pref_base
        }) {
            return Some(idx);
        }
    }

    for target_base in ["vi", "en"] {
        if let Some(idx) = available.iter().position(|l| {
            let t = l.tag.to_ascii_lowercase();
            t == target_base || t.starts_with(&format!("{target_base}-"))
        }) {
            return Some(idx);
        }
    }
    Some(0)
}

pub fn ocr_rgba_image(
    width: u32,
    height: u32,
    rgba: &[u8],
    preferred_lang: Option<&str>,
) -> Result<OcrResultDto, String> {
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err("Kích thước ảnh OCR không hợp lệ".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Kích thước ảnh OCR vượt giới hạn bộ nhớ".to_string())?;
    if rgba.len() != expected {
        return Err("Dữ liệu pixel RGBA cho OCR không khớp kích thước ảnh".into());
    }

    #[cfg(target_os = "windows")]
    {
        winrt_impl::ocr_rgba_image_winrt(width, height, rgba, preferred_lang)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = preferred_lang;
        Err("Quét chữ OCR offline hiện chỉ hỗ trợ Windows 10/11".into())
    }
}

#[cfg(target_os = "windows")]
mod winrt_impl {
    use super::{select_preferred_ocr_language_index, OcrBoxDto, OcrLanguageDto, OcrResultDto};
    use crate::screenshot::upscale_rgba_2x;
    use std::borrow::Cow;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    pub(super) fn ocr_rgba_image_winrt(
        width: u32,
        height: u32,
        rgba: &[u8],
        preferred_lang: Option<&str>,
    ) -> Result<OcrResultDto, String> {
        let (eff_w, eff_h, eff_rgba): (u32, u32, Cow<'_, [u8]>) =
            if width < 1200 && height < 600 && width.saturating_mul(2) <= 4096 {
                let (uw, uh, up) = upscale_rgba_2x(width, height, rgba);
                (uw, uh, Cow::Owned(up))
            } else {
                (width, height, Cow::Borrowed(rgba))
            };

        let avail_view = OcrEngine::AvailableRecognizerLanguages()
            .map_err(|e| format!("Không kiểm tra được gói ngôn ngữ OCR của Windows: {e}"))?;
        let avail_count = avail_view.Size().unwrap_or(0);
        let mut raw_langs = Vec::with_capacity(avail_count as usize);
        let mut available_languages = Vec::with_capacity(avail_count as usize);
        for i in 0..avail_count {
            if let Ok(lang) = avail_view.GetAt(i) {
                let tag = lang.LanguageTag().map(|s| s.to_string()).unwrap_or_default();
                let display_name = lang
                    .DisplayName()
                    .map(|s| s.to_string())
                    .unwrap_or_else(|_| tag.clone());
                if !tag.is_empty() {
                    available_languages.push(OcrLanguageDto { tag, display_name });
                    raw_langs.push(lang);
                }
            }
        }

        if raw_langs.is_empty() {
            return Err(
                "Windows chưa cài gói ngôn ngữ OCR. Hãy mở Settings → Time & Language → Language để thêm gói ngôn ngữ (Tiếng Việt / English)."
                    .into(),
            );
        }

        let clean_pref = preferred_lang.map(str::trim).filter(|s| !s.is_empty());
        let (engine, active_tag) = if let Some(pref) = clean_pref {
            let idx = select_preferred_ocr_language_index(&available_languages, Some(pref))
                .unwrap_or(0);
            let eng = OcrEngine::TryCreateFromLanguage(&raw_langs[idx])
                .map_err(|e| format!("Không khởi tạo được bộ OCR cho ngôn ngữ {}: {e}", available_languages[idx].tag))?;
            (eng, available_languages[idx].tag.clone())
        } else if let Ok(eng) = OcrEngine::TryCreateFromUserProfileLanguages() {
            let tag = eng
                .RecognizerLanguage()
                .ok()
                .and_then(|l| l.LanguageTag().ok())
                .map(|s| s.to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    available_languages
                        .first()
                        .map(|l| l.tag.clone())
                        .unwrap_or_default()
                });
            (eng, tag)
        } else {
            let idx = select_preferred_ocr_language_index(&available_languages, None).unwrap_or(0);
            let eng = OcrEngine::TryCreateFromLanguage(&raw_langs[idx])
                .map_err(|e| format!("Không khởi tạo được bộ OCR Windows: {e}"))?;
            (eng, available_languages[idx].tag.clone())
        };

        let writer = DataWriter::new().map_err(|e| format!("Lỗi tạo bộ đệm OCR: {e}"))?;
        writer
            .WriteBytes(&eff_rgba)
            .map_err(|e| format!("Lỗi ghi dữ liệu ảnh OCR: {e}"))?;
        let ibuf = writer
            .DetachBuffer()
            .map_err(|e| format!("Lỗi tách bộ đệm ảnh OCR: {e}"))?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &ibuf,
            BitmapPixelFormat::Rgba8,
            eff_w as i32,
            eff_h as i32,
        )
        .map_err(|e| format!("Lỗi tạo SoftwareBitmap cho OCR: {e}"))?;

        let result = engine
            .RecognizeAsync(&bitmap)
            .map_err(|e| format!("Lỗi khởi chạy nhận diện OCR: {e}"))?
            .join()
            .map_err(|e| format!("Lỗi nhận diện chữ OCR: {e}"))?;

        let mut lines = Vec::new();
        let mut boxes = Vec::new();
        let img_w_f = (eff_w as f64).max(1.0);
        let img_h_f = (eff_h as f64).max(1.0);
        if let Ok(line_view) = result.Lines() {
            let n = line_view.Size().unwrap_or(0);
            for i in 0..n {
                if let Ok(line) = line_view.GetAt(i) {
                    if let Ok(line_text) = line.Text() {
                        let s = line_text.to_string();
                        let trimmed = s.trim();
                        if !trimmed.is_empty() {
                            lines.push(s.clone());
                            if let Ok(words) = line.Words() {
                                let wc = words.Size().unwrap_or(0);
                                let mut min_x = f64::INFINITY;
                                let mut min_y = f64::INFINITY;
                                let mut max_x = f64::NEG_INFINITY;
                                let mut max_y = f64::NEG_INFINITY;
                                for wi in 0..wc {
                                    if let Ok(word) = words.GetAt(wi) {
                                        if let Ok(rect) = word.BoundingRect() {
                                            let rx = rect.X as f64;
                                            let ry = rect.Y as f64;
                                            let rw = rect.Width as f64;
                                            let rh = rect.Height as f64;
                                            if rx.is_finite()
                                                && ry.is_finite()
                                                && rw > 0.0
                                                && rh > 0.0
                                            {
                                                min_x = min_x.min(rx);
                                                min_y = min_y.min(ry);
                                                max_x = max_x.max(rx + rw);
                                                max_y = max_y.max(ry + rh);
                                            }
                                        }
                                    }
                                }
                                if min_x.is_finite()
                                    && min_y.is_finite()
                                    && max_x > min_x
                                    && max_y > min_y
                                {
                                    let x = (min_x / img_w_f).clamp(0.0, 1.0);
                                    let y = (min_y / img_h_f).clamp(0.0, 1.0);
                                    let w = ((max_x - min_x) / img_w_f).clamp(0.0, 1.0 - x);
                                    let h = ((max_y - min_y) / img_h_f).clamp(0.0, 1.0 - y);
                                    if w > 0.001 && h > 0.001 {
                                        boxes.push(OcrBoxDto {
                                            text: trimmed.to_string(),
                                            x,
                                            y,
                                            width: w,
                                            height: h,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        let text = if !lines.is_empty() {
            lines.join("\n")
        } else {
            result
                .Text()
                .map(|s| s.to_string())
                .unwrap_or_default()
                .trim()
                .to_string()
        };

        let has_vi = super::has_vietnamese_windows_ocr(&available_languages);
        let warning = if !has_vi {
            Some(
                "Windows OCR không có gói Tiếng Việt nên dễ sai dấu. Hãy dùng AI Vision OCR để nhận diện tiếng Việt chuẩn xác như Zalo PC."
                    .to_string(),
            )
        } else {
            None
        };
        let engine_label = format!("Windows OCR ({active_tag})");

        Ok(OcrResultDto {
            text,
            lines,
            boxes,
            language_tag: active_tag,
            available_languages,
            engine: "windows_ocr".to_string(),
            engine_label,
            ai_available: false,
            local_vi_installed: false,
            warning,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn select_preferred_ocr_language_matches_exact_subtag_and_fallback_order() {
        let langs = vec![
            OcrLanguageDto {
                tag: "ko-KR".into(),
                display_name: "Korean".into(),
            },
            OcrLanguageDto {
                tag: "en-US".into(),
                display_name: "English (US)".into(),
            },
            OcrLanguageDto {
                tag: "vi-VN".into(),
                display_name: "Vietnamese".into(),
            },
        ];

        assert_eq!(select_preferred_ocr_language_index(&langs, Some("en-US")), Some(1));
        assert_eq!(select_preferred_ocr_language_index(&langs, Some("ko")), Some(0));
        assert_eq!(select_preferred_ocr_language_index(&langs, Some("VI")), Some(2));
        assert_eq!(select_preferred_ocr_language_index(&langs, None), Some(2));
        assert_eq!(select_preferred_ocr_language_index(&langs, Some("fr-FR")), Some(2));
        assert_eq!(select_preferred_ocr_language_index(&[], Some("vi")), None);
    }
}
