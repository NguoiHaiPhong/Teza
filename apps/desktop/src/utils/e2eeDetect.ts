const BASE64_STD_RE = /^[A-Za-z0-9+/=]+$/;

function decodeBase64Bytes(input: string): Uint8Array | null {
  try {
    if (typeof atob === "function") {
      const bin = atob(input);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
  } catch {
    return null;
  }
  const maybeBuffer = (globalThis as { Buffer?: { from: (s: string, enc: string) => Uint8Array } })
    .Buffer;
  if (maybeBuffer) {
    try {
      return maybeBuffer.from(input, "base64");
    } catch {
      return null;
    }
  }
  return null;
}

export function isZaloE2eeCiphertext(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (s.length < 48 || s.length > 8192) return false;
  if (s.startsWith("http://") || s.startsWith("https://") || s.startsWith("teza-p2p://")) {
    return false;
  }
  if (!BASE64_STD_RE.test(s)) return false;
  const bytes = decodeBase64Bytes(s);
  if (!bytes || bytes.length < 36) return false;
  if (bytes[0] !== 0x03 || bytes[1] !== 0x33) return false;
  const scanEnd = Math.min(bytes.length, 64);
  for (let i = 2; i + 2 < scanEnd; i += 1) {
    if (bytes[i] === 0x12 && bytes[i + 1] === 0x21 && bytes[i + 2] === 0x05) {
      return true;
    }
  }
  return false;
}

export function sanitizeE2eePreviewText(
  preview: string | null | undefined,
  placeholder: string,
): string {
  if (typeof preview !== "string") return "";
  const trimmed = preview.trim();
  if (!trimmed) return "";
  if (isZaloE2eeCiphertext(trimmed)) {
    return placeholder;
  }
  const colonIdx = trimmed.indexOf(": ");
  if (colonIdx > 0 && colonIdx <= 40) {
    const prefix = trimmed.slice(0, colonIdx + 2);
    const body = trimmed.slice(colonIdx + 2);
    if (isZaloE2eeCiphertext(body)) {
      return `${prefix}${placeholder}`;
    }
  }
  return trimmed;
}
