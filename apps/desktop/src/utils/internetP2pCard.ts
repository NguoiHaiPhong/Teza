import { formatLanBytes } from "./lanShareCard.ts";

export interface ParsedInternetP2pCard {
  ticket: string;
  title: string;
  sizeLabel: string | null;
  fileCount: number | null;
  hasPin: boolean;
}

const INTERNET_P2P_TICKET_RE = /teza-p2p:\/\/v1\/[A-Za-z0-9_-]{24,65536}/;

export function buildInternetP2pChatMessage(params: {
  title: string;
  totalFiles: number;
  totalBytes: number;
  ticket: string;
  hasPin: boolean;
}): string {
  const cleanTitle = params.title.trim() || "Tệp chia sẻ P2P Internet";
  const sizeText = formatLanBytes(params.totalBytes);
  const countPart = params.totalFiles > 1 ? ` (${params.totalFiles} tệp)` : "";
  const lines = [
    "🌐 Chia sẻ tệp P2P E2EE qua Internet (Teza)",
    `📦 ${cleanTitle} • ${sizeText}${countPart}`,
    `🔑 ${params.ticket.trim()}`,
  ];
  if (params.hasPin) {
    lines.push("🔒 Có mã PIN bảo vệ");
  }
  return lines.join("\n");
}

export function parseInternetP2pCardMessage(
  raw: string | null | undefined,
): ParsedInternetP2pCard | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  const match = INTERNET_P2P_TICKET_RE.exec(text);
  if (!match) return null;

  const ticket = match[0];
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const hasHeader =
    lines.some(
      (l) =>
        l.includes("P2P E2EE") ||
        l.includes("Teza P2P") ||
        l.startsWith("📦 ") ||
        l.startsWith("🔑 "),
    ) || text === ticket;
  if (!hasHeader) {
    return null;
  }

  let title = "Tệp chia sẻ P2P Internet";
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
    ticket,
    title,
    sizeLabel,
    fileCount,
    hasPin,
  };
}

export function formatP2pTransportLabel(
  transport: string | null | undefined,
  lang: string,
): string {
  const key = (transport ?? "").toLowerCase();
  if (key === "direct") {
    return "Direct P2P";
  }
  if (key === "pipe_relay") {
    return lang === "en" ? "E2EE Relay 4L" : lang === "ko" ? "E2EE 릴레이 4L" : "Relay E2EE 4L";
  }
  if (key === "relay") {
    return "Iroh Relay";
  }
  if (key === "mixed") {
    return lang === "en" ? "Hybrid P2P" : lang === "ko" ? "하이브리드 P2P" : "P2P Kết hợp";
  }
  return lang === "en" ? "Connecting..." : lang === "ko" ? "연결 중..." : "Đang kết nối...";
}
