/**
 * Pure audio-recording helpers for Teza Voice Messages (Gói 4):
 * - Duration / size constants and MIME preference negotiation
 * - Live AnalyserNode waveform level sampling & sliding window
 * - Microphone error classification
 * - Chunk-safe Uint8Array / Blob -> Base64 encoding (multi-MB safe)
 */

export const MAX_VOICE_DURATION_MS = 5 * 60 * 1000;
export const MIN_VOICE_DURATION_MS = 400;
export const MAX_VOICE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_WAVEFORM_BARS = 36;

export const VOICE_MIME_CANDIDATES = [
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
] as const;

export type MicErrorKind =
  | "denied"
  | "not_found"
  | "busy"
  | "unsupported"
  | "error";

// 6144 = 3 * 2048: exact multiple of 3 bytes so intermediate btoa() chunks
// emit zero '=' padding, and safely below JS engine argument-stack limits.
const BASE64_CHUNK_BYTES = 6144;

/**
 * Pick the first preferred voice recording MIME type supported by the runtime.
 * Falls back to `MediaRecorder.isTypeSupported` when no predicate is supplied,
 * returning `""` if unsupported or unavailable.
 */
export function pickSupportedVoiceMime(
  isTypeSupported?: (mime: string) => boolean,
): string {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== "undefined" &&
    typeof MediaRecorder.isTypeSupported === "function"
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : null);

  if (!checker) {
    return "";
  }

  for (const candidate of VOICE_MIME_CANDIDATES) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore WebView engines that throw on unrecognized codec parameters.
    }
  }
  return "";
}

/**
 * Format elapsed voice duration in milliseconds as `"MM:SS"` (e.g. `"00:00"` up to `"05:00"`).
 */
export function formatVoiceDuration(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * Compute a normalized `0..1` bar height from `AnalyserNode.getByteTimeDomainData`.
 * Silence (centered at 128) maps to `0`; full-scale audio approaches `1`.
 */
export function sampleWaveformLevel(timeDomainData: Uint8Array): number {
  if (timeDomainData.length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < timeDomainData.length; i += 1) {
    const centered = (timeDomainData[i] - 128) / 128;
    sumSquares += centered * centered;
  }
  const rms = Math.sqrt(sumSquares / timeDomainData.length);
  if (!Number.isFinite(rms) || rms <= 0) {
    return 0;
  }
  return Math.min(1, Math.sqrt(rms));
}

/**
 * Immutably append a clamped `0..1` waveform level to a sliding window of bars.
 */
export function appendWaveformBar(
  bars: readonly number[],
  level: number,
  maxBars = DEFAULT_WAVEFORM_BARS,
): number[] {
  const limit = Number.isFinite(maxBars) ? Math.floor(maxBars) : DEFAULT_WAVEFORM_BARS;
  if (limit <= 0) {
    return [];
  }
  const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const next = [...bars, clamped];
  if (next.length > limit) {
    return next.slice(next.length - limit);
  }
  return next;
}

function readErrorField(err: unknown, key: "name" | "message"): string {
  if (err instanceof Error) {
    return key === "name" ? err.name : err.message;
  }
  if (err && typeof err === "object" && key in err) {
    const value = (err as Record<string, unknown>)[key];
    if (typeof value === "string") {
      return value;
    }
  }
  if (key === "message" && typeof err === "string") {
    return err;
  }
  return "";
}

/**
 * Classify `getUserMedia` / `MediaRecorder` errors into actionable UI categories.
 */
export function classifyMicError(err: unknown): MicErrorKind {
  const name = readErrorField(err, "name").trim();
  const message = readErrorField(err, "message").trim().toLowerCase();

  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "not_found";
    case "NotReadableError":
    case "TrackStartError":
      return "busy";
    case "NotSupportedError":
      return "unsupported";
    default:
      break;
  }

  if (
    message.includes("permission denied") ||
    message.includes("not allowed") ||
    message.includes("permission dismissed") ||
    message.includes("denied")
  ) {
    return "denied";
  }

  if (
    message.includes("requested device not found") ||
    message.includes("no audio") ||
    message.includes("microphone not found") ||
    message.includes("not found")
  ) {
    return "not_found";
  }

  if (
    message.includes("could not start audio source") ||
    message.includes("device in use") ||
    message.includes("in use") ||
    message.includes("busy") ||
    message.includes("hardware")
  ) {
    return "busy";
  }

  if (
    message.includes("not supported") ||
    message.includes("unsupported") ||
    message.includes("mediarecorder") ||
    message.includes("getusermedia") ||
    message.includes("mediadevices")
  ) {
    return "unsupported";
  }

  return "error";
}

/**
 * Encode arbitrary binary bytes to RFC 4648 base64 in stack-safe 3-byte-aligned chunks.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) {
    return "";
  }
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_BYTES) {
    const slice = bytes.subarray(
      offset,
      Math.min(offset + BASE64_CHUNK_BYTES, bytes.byteLength),
    );
    parts.push(btoa(String.fromCharCode(...slice)));
  }
  return parts.join("");
}

/**
 * Convert an audio `Blob` to a raw base64 string (without `data:...;base64,` prefix).
 */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === "function") {
    const buffer = await blob.arrayBuffer();
    return uint8ArrayToBase64(new Uint8Array(buffer));
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => {
      reject(reader.error ?? new Error("Failed to read audio blob"));
    };
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = raw.indexOf(",");
      resolve(commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw);
    };
    reader.readAsDataURL(blob);
  });
}
