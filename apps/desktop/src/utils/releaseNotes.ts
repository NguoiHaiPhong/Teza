import {
  normalizeUpdateVersion,
  type UpdateVersionStorage,
} from "./updateBanner.ts";
import { matchesSearchQuery } from "./searchNormalize.ts";

export const PENDING_WHATS_NEW_STORAGE_KEY = "teza.whatsNew.pending.v1";
export const LAST_SEEN_VERSION_STORAGE_KEY = "teza.whatsNew.lastSeenVersion.v1";

export interface ChangelogVersionEntry {
  version: string;
  date: string | null;
  body: string;
}

export type WhatsNewLaunchCheck =
  | { kind: "pending"; record: PendingWhatsNewRecord }
  | { kind: "manual_upgrade"; version: string; previousVersion: string }
  | { kind: "none" };

export type ReleaseNoteInline =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "italic"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; url: string };

export type ReleaseNoteBadgeKind = "new" | "improved" | "fixed" | "notice" | "security";

export type ReleaseNoteBlock =
  | { kind: "heading"; level: 2 | 3 | 4; inlines: ReleaseNoteInline[] }
  | { kind: "bullet"; badge?: ReleaseNoteBadgeKind | null; inlines: ReleaseNoteInline[] }
  | { kind: "paragraph"; inlines: ReleaseNoteInline[] };

export interface PendingWhatsNewRecord {
  version: string;
  body: string;
  date?: string | null;
}

const OFFLINE_SECTION_MARKER_RE =
  /\n-{3,}\s*\n+#{2,4}\s*(?:Cài đặt trên máy không có Internet|Offline\b|.*OFFLINE_INSTALL)/i;

function getDefaultStorage(): UpdateVersionStorage | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
  }
  return null;
}

export function stripOfflineInstallSection(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  const markerMatch = OFFLINE_SECTION_MARKER_RE.exec(normalized);
  if (markerMatch && markerMatch.index >= 0) {
    return normalized.slice(0, markerMatch.index).trim();
  }
  return normalized;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function parseReleaseNoteInlines(text: string): ReleaseNoteInline[] {
  if (!text) return [];
  const out: ReleaseNoteInline[] = [];
  const tokenRe = /\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\n]+)\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push({ kind: "text", text: text.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      const label = match[1];
      const href = match[2].trim();
      if (isSafeHttpUrl(href)) {
        out.push({ kind: "link", text: label, url: href });
      } else {
        out.push({ kind: "text", text: label });
      }
    } else if (match[3] !== undefined) {
      out.push({ kind: "code", text: match[3] });
    } else if (match[4] !== undefined) {
      out.push({ kind: "bold", text: match[4] });
    } else if (match[5] !== undefined) {
      out.push({ kind: "italic", text: match[5] });
    }
    lastIndex = tokenRe.lastIndex;
  }
  if (lastIndex < text.length) {
    out.push({ kind: "text", text: text.slice(lastIndex) });
  }
  return out;
}

function extractBulletBadge(
  rawText: string,
): { badge: ReleaseNoteBadgeKind | null; text: string } {
  const match =
    /^\[(Mới|Moi|New|신규|Cải tiến|Cai tien|Improved|개선|Sửa lỗi|Sua loi|Fixed|수정|Lưu ý|Luu y|Notice|Note|안내|Bảo mật|Bao mat|Security|보안)\]\s+(.+)$/i.exec(
      rawText.trim(),
    );
  if (!match) return { badge: null, text: rawText.trim() };
  const token = match[1].toLowerCase();
  if (token === "mới" || token === "moi" || token === "new" || token === "신규") {
    return { badge: "new", text: match[2].trim() };
  }
  if (
    token === "cải tiến" ||
    token === "cai tien" ||
    token === "improved" ||
    token === "개선"
  ) {
    return { badge: "improved", text: match[2].trim() };
  }
  if (
    token === "lưu ý" ||
    token === "luu y" ||
    token === "notice" ||
    token === "note" ||
    token === "안내"
  ) {
    return { badge: "notice", text: match[2].trim() };
  }
  if (
    token === "bảo mật" ||
    token === "bao mat" ||
    token === "security" ||
    token === "보안"
  ) {
    return { badge: "security", text: match[2].trim() };
  }
  return { badge: "fixed", text: match[2].trim() };
}

export function parseReleaseNotes(raw: string | null | undefined): ReleaseNoteBlock[] {
  const cleaned = stripOfflineInstallSection(raw);
  if (!cleaned) return [];
  const lines = cleaned.split("\n");
  const blocks: ReleaseNoteBlock[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^-{3,}$/.test(line)) {
      continue;
    }
    const headingMatch = /^(#{2,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length as 2 | 3 | 4;
      blocks.push({
        kind: "heading",
        level,
        inlines: parseReleaseNoteInlines(headingMatch[2].trim()),
      });
      continue;
    }
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      const { badge, text } = extractBulletBadge(bulletMatch[1]);
      blocks.push({
        kind: "bullet",
        badge,
        inlines: parseReleaseNoteInlines(text),
      });
      continue;
    }
    blocks.push({
      kind: "paragraph",
      inlines: parseReleaseNoteInlines(line),
    });
  }
  return blocks;
}

export function formatReleaseDate(
  raw: string | null | undefined,
  lang: string = "vi",
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalizedIso = trimmed.replace(/\s+\+00:00:00$/, "Z");
  const parsed = new Date(normalizedIso);
  if (Number.isNaN(parsed.getTime())) {
    const ymdMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    return ymdMatch ? ymdMatch[1] : null;
  }
  const locale = lang === "en" ? "en-US" : lang === "ko" ? "ko-KR" : "vi-VN";
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(parsed);
  } catch {
    return parsed.toISOString().slice(0, 10);
  }
}

export function savePendingWhatsNew(
  update: { version: string; body?: string | null; date?: string | null } | null | undefined,
  storage: UpdateVersionStorage | null = getDefaultStorage(),
): boolean {
  if (!storage || !update) return false;
  const version = normalizeUpdateVersion(update.version);
  const body = stripOfflineInstallSection(update.body);
  if (!version || !body) return false;
  try {
    const payload: PendingWhatsNewRecord = {
      version,
      body,
      date: update.date ?? null,
    };
    storage.setItem(PENDING_WHATS_NEW_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function consumeWhatsNewForVersion(
  currentVersion: string | null | undefined,
  storage: UpdateVersionStorage | null = getDefaultStorage(),
): PendingWhatsNewRecord | null {
  if (!storage) return null;
  const currentNorm = normalizeUpdateVersion(currentVersion);
  if (!currentNorm) return null;
  try {
    const rawPending = storage.getItem(PENDING_WHATS_NEW_STORAGE_KEY);
    if (rawPending) {
      const parsed = JSON.parse(rawPending) as Partial<PendingWhatsNewRecord>;
      const pendingVersion = normalizeUpdateVersion(parsed?.version);
      const pendingBody = stripOfflineInstallSection(
        typeof parsed?.body === "string" ? parsed.body : "",
      );
      if (pendingVersion && pendingVersion === currentNorm && pendingBody) {
        return {
          version: pendingVersion,
          body: pendingBody,
          date: typeof parsed?.date === "string" ? parsed.date : null,
        };
      }
      if (pendingVersion && pendingVersion !== currentNorm) {
        const lastSeen = normalizeUpdateVersion(storage.getItem(LAST_SEEN_VERSION_STORAGE_KEY));
        if (lastSeen && lastSeen === currentNorm) {
          return null;
        }
      }
    }
    const lastSeen = normalizeUpdateVersion(storage.getItem(LAST_SEEN_VERSION_STORAGE_KEY));
    if (!lastSeen || lastSeen !== currentNorm) {
      storage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, currentNorm);
    }
  } catch {
  }
  return null;
}

export function clearPendingWhatsNew(
  storage: UpdateVersionStorage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(PENDING_WHATS_NEW_STORAGE_KEY);
  } catch {
  }
}

export function markWhatsNewSeen(
  version: string | null | undefined,
  storage: UpdateVersionStorage | null = getDefaultStorage(),
): void {
  if (!storage) return;
  const normalized = normalizeUpdateVersion(version);
  try {
    if (normalized) {
      storage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, normalized);
    }
    storage.removeItem(PENDING_WHATS_NEW_STORAGE_KEY);
  } catch {
  }
}

export function compareVersionStrings(a: string, b: string): number {
  const normA = normalizeUpdateVersion(a);
  const normB = normalizeUpdateVersion(b);
  if (normA === normB) return 0;
  const [coreA, preA = ""] = normA.split("-", 2);
  const [coreB, preB = ""] = normB.split("-", 2);
  const partsA = coreA.split(".").map((n) => Number.parseInt(n, 10));
  const partsB = coreB.split(".").map((n) => Number.parseInt(n, 10));
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i += 1) {
    const va = Number.isFinite(partsA[i]) ? partsA[i] : 0;
    const vb = Number.isFinite(partsB[i]) ? partsB[i] : 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  return preA.localeCompare(preB);
}

const CHANGELOG_VERSION_HEADING_RE =
  /^##\s+(?:\[([^\]]+)\]|v?(\d+\.\d+(?:\.\d+)?(?:-[^\s]+)?))(?:\s*[-–—]\s*(.+))?$/;

export function parseChangelogVersions(
  raw: string | null | undefined,
): ChangelogVersionEntry[] {
  if (typeof raw !== "string") return [];
  const normalized = raw.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const entries: ChangelogVersionEntry[] = [];
  let currentVersion: string | null = null;
  let currentDate: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (!currentVersion) return;
    const body = stripOfflineInstallSection(buffer.join("\n"));
    if (body) {
      entries.push({
        version: currentVersion,
        date: currentDate,
        body,
      });
    }
    currentVersion = null;
    currentDate = null;
    buffer = [];
  };

  for (const line of lines) {
    const headingMatch = CHANGELOG_VERSION_HEADING_RE.exec(line.trim());
    if (headingMatch) {
      flush();
      const rawVer = (headingMatch[1] ?? headingMatch[2] ?? "").trim();
      const normVer = normalizeUpdateVersion(rawVer);
      if (normVer && /^\d+\.\d+/.test(normVer)) {
        currentVersion = normVer;
        const rawDate = headingMatch[3]?.trim() ?? "";
        currentDate = rawDate || null;
      }
      continue;
    }
    if (currentVersion) {
      buffer.push(line);
    }
  }
  flush();
  return entries;
}

export function findChangelogVersion(
  entries: ChangelogVersionEntry[],
  version: string | null | undefined,
): ChangelogVersionEntry | null {
  const target = normalizeUpdateVersion(version);
  if (!target) return null;
  return entries.find((entry) => normalizeUpdateVersion(entry.version) === target) ?? null;
}

export function filterChangelogVersions(
  entries: ChangelogVersionEntry[],
  query: string,
): ChangelogVersionEntry[] {
  const trimmed = query.trim();
  if (!trimmed) return entries;
  return entries.filter((entry) => {
    const haystack = `${entry.version} v${entry.version} ${entry.date ?? ""} ${entry.body}`;
    return matchesSearchQuery(haystack, trimmed);
  });
}

export function checkWhatsNewOnLaunch(
  currentVersion: string | null | undefined,
  storage: UpdateVersionStorage | null = getDefaultStorage(),
): WhatsNewLaunchCheck {
  if (!storage) return { kind: "none" };
  const currentNorm = normalizeUpdateVersion(currentVersion);
  if (!currentNorm) return { kind: "none" };
  try {
    const rawPending = storage.getItem(PENDING_WHATS_NEW_STORAGE_KEY);
    if (rawPending) {
      const parsed = JSON.parse(rawPending) as Partial<PendingWhatsNewRecord>;
      const pendingVersion = normalizeUpdateVersion(parsed?.version);
      const pendingBody = stripOfflineInstallSection(
        typeof parsed?.body === "string" ? parsed.body : "",
      );
      if (pendingVersion && pendingVersion === currentNorm && pendingBody) {
        return {
          kind: "pending",
          record: {
            version: pendingVersion,
            body: pendingBody,
            date: typeof parsed?.date === "string" ? parsed.date : null,
          },
        };
      }
    }
    const lastSeen = normalizeUpdateVersion(storage.getItem(LAST_SEEN_VERSION_STORAGE_KEY));
    if (!lastSeen) {
      storage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, currentNorm);
      return { kind: "none" };
    }
    if (lastSeen === currentNorm) {
      return { kind: "none" };
    }
    if (compareVersionStrings(currentNorm, lastSeen) > 0) {
      return {
        kind: "manual_upgrade",
        version: currentNorm,
        previousVersion: lastSeen,
      };
    }
    storage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, currentNorm);
    storage.removeItem(PENDING_WHATS_NEW_STORAGE_KEY);
  } catch {
  }
  return { kind: "none" };
}

export function resolveManualUpgradeWhatsNew(
  currentVersion: string | null | undefined,
  changelogRaw: string | null | undefined,
  storage: UpdateVersionStorage | null = getDefaultStorage(),
): PendingWhatsNewRecord | null {
  const currentNorm = normalizeUpdateVersion(currentVersion);
  if (!currentNorm) return null;
  const entries = parseChangelogVersions(changelogRaw);
  const found = findChangelogVersion(entries, currentNorm);
  if (found && found.body) {
    return {
      version: found.version,
      body: found.body,
      date: found.date,
    };
  }
  markWhatsNewSeen(currentNorm, storage);
  return null;
}
