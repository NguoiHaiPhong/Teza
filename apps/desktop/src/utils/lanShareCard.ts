export interface ParsedLanShareCard {
  url: string;
  hostIp: string;
  port: number;
  token: string;
  title: string;
  sizeLabel: string | null;
  fileCount: number | null;
  hasPin: boolean;
}

const LAN_SHARE_URL_RE =
  /http:\/\/((?:\d{1,3}\.){3}\d{1,3}):(\d{4,5})\/s\/([0-9a-f]{16,64})(?=[/?#\s)\]"'<>]|$)/i;

function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127) return true;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function formatLanBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function buildLanShareChatMessage(params: {
  title: string;
  totalFiles: number;
  totalBytes: number;
  url: string;
  hasPin: boolean;
}): string {
  const cleanTitle = params.title.trim() || "Tệp chia sẻ LAN";
  const sizeText = formatLanBytes(params.totalBytes);
  const countPart = params.totalFiles > 1 ? ` (${params.totalFiles} tệp)` : "";
  const lines = [
    "📡 Chia sẻ tệp qua mạng LAN (Teza)",
    `📦 ${cleanTitle} • ${sizeText}${countPart}`,
    `🔗 ${params.url.trim()}`,
  ];
  if (params.hasPin) {
    lines.push("🔒 Có mã PIN bảo vệ");
  }
  return lines.join("\n");
}

export function parseLanShareCardMessage(raw: string | null | undefined): ParsedLanShareCard | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  const match = LAN_SHARE_URL_RE.exec(text);
  if (!match) return null;

  const hostIp = match[1];
  const port = Number(match[2]);
  const token = match[3].toLowerCase();
  if (!isPrivateLanIpv4(hostIp) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    return null;
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const hasTezaHeader =
    lines.some((l) => l.includes("Chia sẻ tệp qua mạng LAN") || l.includes("Teza LAN")) ||
    lines.some((l) => l.startsWith("📦 "));
  if (!hasTezaHeader) {
    return null;
  }

  let title = "Tệp chia sẻ qua mạng LAN";
  let sizeLabel: string | null = null;
  let fileCount: number | null = null;
  const itemLine = lines.find((l) => l.startsWith("📦 "));
  if (itemLine) {
    const body = itemLine.slice(2).trim();
    const bulletIdx = body.lastIndexOf(" • ");
    if (bulletIdx > 0) {
      title = body.slice(0, bulletIdx).trim() || title;
      const meta = body.slice(bulletIdx + 3).trim();
      const countMatch = /\((\d+)\s*(?:tệp|files?|개)\)/i.exec(meta);
      if (countMatch) {
        fileCount = Number(countMatch[1]) || null;
        sizeLabel = meta.replace(countMatch[0], "").trim() || null;
      } else {
        sizeLabel = meta || null;
        fileCount = 1;
      }
    } else if (body) {
      title = body;
    }
  }

  const hasPin = lines.some((l) => l.startsWith("🔒") || /\bPIN\b/i.test(l));
  return {
    url: `http://${hostIp}:${port}/s/${token}`,
    hostIp,
    port,
    token,
    title,
    sizeLabel,
    fileCount,
    hasPin,
  };
}
