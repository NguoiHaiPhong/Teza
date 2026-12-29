export const STT_TARGET_SAMPLE_RATE = 16_000;

/**
 * Resample mono Float32 PCM from `inRate` to `outRate` via linear interpolation.
 */
export function resampleFloat32Linear(
  input: Float32Array,
  inRate: number,
  outRate = STT_TARGET_SAMPLE_RATE,
): Float32Array {
  if (input.length === 0 || inRate <= 0 || outRate <= 0 || inRate === outRate) {
    return input;
  }
  const ratio = inRate / outRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  const lastIdx = input.length - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.min(lastIdx, Math.floor(pos));
    const next = Math.min(lastIdx, idx + 1);
    const frac = pos - idx;
    out[i] = input[idx] + (input[next] - input[idx]) * frac;
  }
  return out;
}

/**
 * Convert Float32 PCM [-1, 1] into little-endian Int16 PCM bytes and encode to base64.
 */
export function float32ToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i];
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const i16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, i16)), true);
  }
  return uint8ToBase64(bytes);
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sum += s * s;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 3.2);
}

/**
 * Fetch and decode any browser-playable audio URL (M4A, AAC, MP3, OGG, WebM, WAV, data: URL)
 * into 16 kHz mono Int16 PCM base64 ready for `stt_transcribe_pcm`.
 */
export async function decodeAudioUrlToPcm16Base64(url: string): Promise<{
  pcmI16B64: string;
  sampleRate: number;
  durationSecs: number;
}> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Không tải được tệp âm thanh (HTTP ${resp.status}).`);
  }
  const arrayBuf = await resp.arrayBuffer();
  if (arrayBuf.byteLength === 0) {
    throw new Error("Tệp âm thanh trống.");
  }

  const g = globalThis as typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };
  const AudioCtx = g.AudioContext ?? g.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("Trình duyệt không hỗ trợ giải mã âm thanh (AudioContext).");
  }

  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    const channels = decoded.numberOfChannels;
    const len = decoded.length;
    const mono = new Float32Array(len);
    for (let c = 0; c < channels; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) {
        mono[i] += data[i] / channels;
      }
    }
    const pcm16k = resampleFloat32Linear(mono, decoded.sampleRate, STT_TARGET_SAMPLE_RATE);
    return {
      pcmI16B64: float32ToPcm16Base64(pcm16k),
      sampleRate: STT_TARGET_SAMPLE_RATE,
      durationSecs: decoded.duration,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

export function formatSttDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatSttBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
