//! Phase 3 Image OCR helper: decodes data-URL images (PNG/JPEG/WebP) and extracts text
//! using Teza's local PP-OCRv5 engine with Windows WinRT OCR fallback.
use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};

use crate::AppState;

pub(crate) async fn extract_ocr_text_from_data_url(
    state: &AppState,
    data_url: &str,
) -> Option<String> {
    let (_, b64) = data_url.split_once(",")?;
    let bytes = B64_STANDARD.decode(b64.trim()).ok()?;
    if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
        return None;
    }
    let (width, height, rgba) = tokio::task::spawn_blocking(move || decode_image_to_rgba(&bytes))
        .await
        .ok()??;
    if width == 0 || height == 0 || width > 4096 || height > 4096 {
        return None;
    }

    let data_root = state.shared_root.clone();
    let local_ocr = state.local_ocr.clone();
    if let Ok(res) = local_ocr
        .recognize_rgba(&data_root, width, height, rgba.clone(), false)
        .await
    {
        let text = res.text.trim().to_string();
        if !text.is_empty() {
            return Some(text.chars().take(1500).collect());
        }
    }

    let fallback = tokio::task::spawn_blocking(move || {
        crate::ocr::ocr_rgba_image(width, height, &rgba, Some("vi"))
    })
    .await
    .ok()?
    .ok()?;
    let text = fallback.text.trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text.chars().take(1500).collect())
    }
}

fn decode_image_to_rgba(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    #[cfg(target_os = "windows")]
    if let Some(decoded) = decode_image_winrt(bytes) {
        return Some(decoded);
    }
    let img = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    Some((w, h, img.into_raw()))
}

#[cfg(target_os = "windows")]
fn decode_image_winrt(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, ColorManagementMode,
        ExifOrientationMode,
    };
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    let stream = InMemoryRandomAccessStream::new().ok()?;
    let writer = DataWriter::CreateDataWriter(&stream).ok()?;
    writer.WriteBytes(bytes).ok()?;
    writer.StoreAsync().ok()?.join().ok()?;
    writer.FlushAsync().ok()?.join().ok()?;
    let _ = writer.DetachStream();
    stream.Seek(0).ok()?;

    let decoder = BitmapDecoder::CreateAsync(&stream).ok()?.join().ok()?;
    let width = decoder.PixelWidth().ok()?;
    let height = decoder.PixelHeight().ok()?;
    if width == 0 || height == 0 || width > 4096 || height > 4096 {
        return None;
    }
    let provider = decoder
        .GetPixelDataTransformedAsync(
            BitmapPixelFormat::Rgba8,
            BitmapAlphaMode::Straight,
            &windows::Graphics::Imaging::BitmapTransform::new().ok()?,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )
        .ok()?
        .join()
        .ok()?;
    let raw = provider.DetachPixelData().ok()?;
    Some((width, height, raw.to_vec()))
}
