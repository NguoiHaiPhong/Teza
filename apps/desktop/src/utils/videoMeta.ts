/**
 * Client-side video file detection and HTML5 `<video>` + `<canvas>` metadata /
 * JPEG thumbnail extraction for native Zalo video uploads (`msgType = 5`).
 */

const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|m4v|avi)$/i;

export function isVideoFileName(fileName: string): boolean {
  return VIDEO_EXT_RE.test(fileName.trim());
}

export interface ExtractedVideoMeta {
  durationMs: number;
  width: number;
  height: number;
  thumbBase64: string | null;
}

/**
 * Probe duration, dimensions, and capture a JPEG poster thumbnail from a `File` or
 * `Blob` URL using an offscreen HTML5 `<video>` element. Resolves safely with
 * fallback zeroes if the codec is not natively decodable by the WebView.
 */
export async function extractVideoMetaFromFile(
  file: File | Blob,
  timeoutMs = 5_000,
): Promise<ExtractedVideoMeta> {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return { durationMs: 0, width: 0, height: 0, thumbBase64: null };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    return await extractVideoMetaFromUrl(objectUrl, timeoutMs);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function extractVideoMetaFromUrl(
  videoUrl: string,
  timeoutMs = 5_000,
): Promise<ExtractedVideoMeta> {
  if (typeof document === "undefined") {
    return { durationMs: 0, width: 0, height: 0, thumbBase64: null };
  }
  return new Promise<ExtractedVideoMeta>((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.crossOrigin = "anonymous";

    let settled = false;
    const finish = (meta: ExtractedVideoMeta) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      resolve(meta);
    };

    const timer = window.setTimeout(() => {
      const durationMs =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.round(video.duration * 1000)
          : 0;
      finish({
        durationMs,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        thumbBase64: null,
      });
    }, timeoutMs);

    const captureFrame = () => {
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      const durationMs =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.round(video.duration * 1000)
          : 0;
      let thumbBase64: string | null = null;
      if (width > 0 && height > 0) {
        try {
          const maxDim = 480;
          const scale = Math.min(1, maxDim / Math.max(width, height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            thumbBase64 = canvas.toDataURL("image/jpeg", 0.82);
          }
        } catch {
          thumbBase64 = null;
        }
      }
      finish({ durationMs, width, height, thumbBase64 });
    };

    video.onloadedmetadata = () => {
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0.6
          ? Math.min(0.5, video.duration * 0.2)
          : 0;
      try {
        video.currentTime = targetTime;
      } catch {
        captureFrame();
      }
    };
    video.onseeked = captureFrame;
    video.onloadeddata = () => {
      if (video.currentTime === 0) {
        captureFrame();
      }
    };
    video.onerror = () => finish({ durationMs: 0, width: 0, height: 0, thumbBase64: null });
    video.src = videoUrl;
  });
}

export function formatMediaDuration(durationMs?: number | null): string {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return "";
  const totalSec = Math.max(1, Math.round(durationMs / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
