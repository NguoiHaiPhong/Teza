import type { ContactFriendDto, ThreadDto } from "../types.ts";
import {
  extractKoreanChoseong,
  matchesSearchQuery,
  normalizeForSearch,
  scoreSearchMatch,
} from "./searchNormalize.ts";

const KOREAN_CHOSEONG_ORDER = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";

function normalizeCaseKey(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

/**
 * Formats a contact/thread display name along with its original Zalo name when
 * an alias (or custom title) differs case-insensitively from the original name.
 */
export function formatDisplayNameWithOriginal(
  title: string,
  alias?: string,
  originalName?: string,
): { primary: string; secondary: string | null } {
  const cleanTitle = (title ?? "").trim();
  const cleanAlias = (alias ?? "").trim();
  const cleanOriginal = (originalName ?? "").trim();

  if (cleanAlias) {
    const primary = cleanAlias;
    const candidate = cleanOriginal || cleanTitle;
    if (candidate && normalizeCaseKey(candidate) !== normalizeCaseKey(primary)) {
      return { primary, secondary: candidate };
    }
    return { primary, secondary: null };
  }

  const primary = cleanTitle || cleanOriginal;
  if (
    cleanTitle &&
    cleanOriginal &&
    normalizeCaseKey(cleanTitle) !== normalizeCaseKey(cleanOriginal)
  ) {
    return { primary, secondary: cleanOriginal };
  }
  return { primary, secondary: null };
}

/**
 * Combines a thread's title, alias, original_name, and id into a single
 * deduplicated search haystack for multi-token `%%` matching.
 */
export function buildThreadSearchHaystack(
  thread: Pick<ThreadDto, "id" | "title" | "alias" | "original_name">,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const raw of [thread.title, thread.alias, thread.original_name, thread.id]) {
    const trimmed = (raw ?? "").trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    parts.push(trimmed);
  }
  return parts.join("\n");
}

/**
 * Computes a Vietnamese/Korean diacritic-safe alphabetical section bucket:
 * - Latin/Vietnamese letters (including `Đ`/`đ`, accented vowels) -> `A`..`Z`
 * - Korean Hangul syllables/initial consonants -> Choseong `ㄱ`..`ㅎ`
 * - Numbers, symbols, empty strings -> `#`
 */
export function getContactBucketLetter(name: string): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return "#";
  const nfc = trimmed.normalize("NFC");
  const firstChar = Array.from(nfc)[0] ?? "";
  if (!firstChar) return "#";

  const normFirst = normalizeForSearch(firstChar);
  if (/^[a-z]$/.test(normFirst)) {
    return normFirst.toUpperCase();
  }

  const code = firstChar.codePointAt(0) ?? 0;
  if (
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0x1100 && code <= 0x1112) ||
    (code >= 0x3131 && code <= 0x314e)
  ) {
    const cho = extractKoreanChoseong(firstChar);
    if (cho.length === 1 && KOREAN_CHOSEONG_ORDER.includes(cho)) {
      return cho;
    }
  }

  return "#";
}

function getBucketSortKey(letter: string): [number, number] {
  if (letter === "#") return [2, 0];
  const code = letter.charCodeAt(0);
  if (code >= 65 && code <= 90) {
    return [0, code - 65];
  }
  const koIdx = KOREAN_CHOSEONG_ORDER.indexOf(letter);
  if (koIdx >= 0) {
    return [1, koIdx];
  }
  return [2, 1];
}

function getFriendPrimaryLabel(friend: ContactFriendDto): string {
  const formatted = formatDisplayNameWithOriginal(
    friend.display_name || friend.zalo_name || friend.uid,
    friend.alias,
    friend.display_name || friend.zalo_name,
  );
  return formatted.primary || friend.uid;
}

/**
 * Filters, ranks (via `scoreSearchMatch`), and groups friends alphabetically
 * into section buckets (`A`..`Z`, Korean `ㄱ`..`ㅎ`, `#`).
 */
export function groupFriendsAlphabetically(
  friends: readonly ContactFriendDto[],
  sortOrder: "asc" | "desc",
  query: string,
  onlyCloseFriends?: boolean,
): Array<{ letter: string; items: ContactFriendDto[] }> {
  const q = (query ?? "").trim();
  const buckets = new Map<
    string,
    Array<{ friend: ContactFriendDto; primary: string; normName: string; score: number }>
  >();

  for (const friend of friends) {
    if (onlyCloseFriends && !friend.is_close_friend) {
      continue;
    }
    let score = 0;
    if (q) {
      const fieldScore = Math.max(
        scoreSearchMatch(friend.alias ?? "", q),
        scoreSearchMatch(friend.display_name ?? "", q),
        scoreSearchMatch(friend.zalo_name ?? "", q),
        scoreSearchMatch(friend.phone ?? "", q),
        scoreSearchMatch(friend.uid ?? "", q),
      );
      if (fieldScore > 0) {
        score = fieldScore;
      } else {
        const combined = [
          friend.alias,
          friend.display_name,
          friend.zalo_name,
          friend.phone,
          friend.uid,
        ]
          .filter(Boolean)
          .join("\n");
        if (!matchesSearchQuery(combined, q)) {
          continue;
        }
        score = 10;
      }
    }

    const primary = getFriendPrimaryLabel(friend);
    const letter = getContactBucketLetter(primary);
    const normName = normalizeForSearch(primary);
    const list = buckets.get(letter);
    const entry = { friend, primary, normName, score };
    if (list) {
      list.push(entry);
    } else {
      buckets.set(letter, [entry]);
    }
  }

  const dir = sortOrder === "desc" ? -1 : 1;
  const sortedLetters = Array.from(buckets.keys()).sort((a, b) => {
    const [groupA, idxA] = getBucketSortKey(a);
    const [groupB, idxB] = getBucketSortKey(b);
    if (groupA !== groupB) {
      return groupA - groupB;
    }
    return dir * (idxA - idxB);
  });

  return sortedLetters.map((letter) => {
    const entries = buckets.get(letter) ?? [];
    entries.sort((a, b) => {
      if (q && a.score !== b.score) {
        return b.score - a.score;
      }
      const normCmp = a.normName.localeCompare(b.normName);
      if (normCmp !== 0) return dir * normCmp;
      const rawCmp = a.primary.localeCompare(b.primary);
      if (rawCmp !== 0) return dir * rawCmp;
      return a.friend.uid.localeCompare(b.friend.uid);
    });
    return {
      letter,
      items: entries.map((e) => e.friend),
    };
  });
}

/**
 * Formats online / last-seen presence text in Vietnamese, English, or Korean.
 * Handles both Unix seconds and milliseconds timestamps.
 */
export function formatOnlinePresence(
  isOnline: boolean,
  lastOnlineTs: number,
  lang: "vi" | "en" | "ko",
  nowMs?: number,
): string {
  if (isOnline) {
    if (lang === "en") return "Online";
    if (lang === "ko") return "온라인";
    return "Đang hoạt động";
  }

  if (!Number.isFinite(lastOnlineTs) || lastOnlineTs <= 0) {
    return "";
  }

  const lastMs = lastOnlineTs < 1_000_000_000_000 ? lastOnlineTs * 1000 : lastOnlineTs;
  const now = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = Math.max(0, now - lastMs);
  const diffMins = Math.floor(diffMs / 60_000);

  if (diffMins < 1) {
    if (lang === "en") return "Active just now";
    if (lang === "ko") return "방금 전 접속";
    return "Vừa truy cập";
  }
  if (diffMins < 60) {
    if (lang === "en") return `Active ${diffMins}m ago`;
    if (lang === "ko") return `${diffMins}분 전 접속`;
    return `Truy cập ${diffMins} phút trước`;
  }

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    if (lang === "en") return `Active ${diffHours}h ago`;
    if (lang === "ko") return `${diffHours}시간 전 접속`;
    return `Truy cập ${diffHours} giờ trước`;
  }

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) {
    if (lang === "en") return `Active ${diffDays}d ago`;
    if (lang === "ko") return `${diffDays}일 전 접속`;
    return `Truy cập ${diffDays} ngày trước`;
  }

  const d = new Date(lastMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(d.getDate());
  const mm = pad(d.getMonth() + 1);
  if (lang === "en") return `Last seen ${mm}/${dd}`;
  if (lang === "ko") return `${mm}/${dd} 접속`;
  return `Truy cập ${dd}/${mm}`;
}

/**
 * Filters group threads (excluding hidden groups) via `%%` search across
 * title/alias/original_name/id and sorts by recent activity or alphabetical order.
 */
export function filterAndSortGroups(
  threads: readonly ThreadDto[],
  query: string,
  sortBy: "recent" | "name_asc" | "name_desc",
): ThreadDto[] {
  const q = (query ?? "").trim();
  const groups = threads.filter((t) => {
    if (t.kind !== "group" || t.is_hidden) return false;
    if (!q) return true;
    return matchesSearchQuery(buildThreadSearchHaystack(t), q);
  });

  return [...groups].sort((a, b) => {
    const nameA = normalizeForSearch(
      formatDisplayNameWithOriginal(a.title, a.alias, a.original_name).primary || a.id,
    );
    const nameB = normalizeForSearch(
      formatDisplayNameWithOriginal(b.title, b.alias, b.original_name).primary || b.id,
    );
    if (sortBy === "name_asc") {
      return nameA.localeCompare(nameB) || b.last_ts - a.last_ts || a.id.localeCompare(b.id);
    }
    if (sortBy === "name_desc") {
      return nameB.localeCompare(nameA) || b.last_ts - a.last_ts || a.id.localeCompare(b.id);
    }
    return b.last_ts - a.last_ts || nameA.localeCompare(nameB) || a.id.localeCompare(b.id);
  });
}
