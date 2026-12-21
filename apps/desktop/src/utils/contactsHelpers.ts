import type {
  ContactFriendDto,
  FriendOnlineStatusDto,
  LanTezaPeerDto,
  ThreadDto,
} from "../types.ts";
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

export const PEER_ACTIVE_THRESHOLD_MS = 180_000;
export const SERVER_ONLINE_STALE_MS = 300_000;

export function normalizePresenceTsMs(rawTs: number | null | undefined): number {
  if (typeof rawTs !== "number" || !Number.isFinite(rawTs) || rawTs <= 0) {
    return 0;
  }
  return rawTs < 1_000_000_000_000 ? Math.floor(rawTs * 1000) : Math.floor(rawTs);
}

function cleanPresenceUid(rawUid: string | null | undefined): string {
  const trimmed = (rawUid ?? "").trim();
  if (!trimmed || trimmed === "0") return "";
  if (
    trimmed.startsWith("g") ||
    trimmed.startsWith("G") ||
    trimmed.startsWith("group_") ||
    trimmed.startsWith("cloud_")
  ) {
    return "";
  }
  const suffixIdx = trimmed.indexOf("_");
  const bare = suffixIdx > 0 ? trimmed.slice(0, suffixIdx) : trimmed;
  return bare && bare !== "0" ? bare : "";
}

export function mergeServerOnlineStatuses(
  prev: Readonly<Record<string, FriendOnlineStatusDto>>,
  list: readonly FriendOnlineStatusDto[],
  nowMs?: number,
): Record<string, FriendOnlineStatusDto> {
  const now = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
  const next: Record<string, FriendOnlineStatusDto> = {};
  const seenUids = new Set<string>();

  for (const item of list) {
    const uid = cleanPresenceUid(item?.uid);
    if (!uid) continue;
    seenUids.add(uid);
    const prevEntry = prev[uid];
    const serverLastTs = normalizePresenceTsMs(item.last_online_ts);
    const prevLastTs = normalizePresenceTsMs(prevEntry?.last_online_ts);
    const bestLastTs = Math.max(serverLastTs, prevLastTs);
    const recentlyActive = bestLastTs > 0 && now - bestLastTs <= PEER_ACTIVE_THRESHOLD_MS;
    const isOnline = Boolean(item.is_online) || recentlyActive;
    next[uid] = {
      uid,
      is_online: isOnline,
      last_online_ts: bestLastTs,
      status: isOnline ? "online" : item.status && item.status !== "online" ? item.status : "offline",
    };
  }

  for (const [rawUid, prevEntry] of Object.entries(prev)) {
    const uid = cleanPresenceUid(rawUid);
    if (!uid || seenUids.has(uid)) continue;
    const prevLastTs = normalizePresenceTsMs(prevEntry?.last_online_ts);
    const recentlyActive = prevLastTs > 0 && now - prevLastTs <= PEER_ACTIVE_THRESHOLD_MS;
    if (recentlyActive) {
      next[uid] = {
        uid,
        is_online: true,
        last_online_ts: prevLastTs,
        status: "online",
      };
    } else if (prevLastTs > 0) {
      next[uid] = {
        uid,
        is_online: false,
        last_online_ts: prevLastTs,
        status: "offline",
      };
    }
  }

  return next;
}

export function recordLivePeerActivity(
  prev: Readonly<Record<string, FriendOnlineStatusDto>>,
  rawUid: string | null | undefined,
  activityTsMs: number,
  nowMs?: number,
): Record<string, FriendOnlineStatusDto> {
  const uid = cleanPresenceUid(rawUid);
  if (!uid) return prev as Record<string, FriendOnlineStatusDto>;
  const now = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
  const normalized = normalizePresenceTsMs(activityTsMs);
  if (normalized <= 0) return prev as Record<string, FriendOnlineStatusDto>;
  const clampedTs = Math.min(normalized, now + 5_000);
  const existing = prev[uid];
  const existingLastTs = normalizePresenceTsMs(existing?.last_online_ts);
  const nextLastTs = Math.max(existingLastTs, clampedTs);
  const isFresh = now - clampedTs <= PEER_ACTIVE_THRESHOLD_MS;
  const nextOnline = isFresh || Boolean(existing?.is_online && now - nextLastTs <= SERVER_ONLINE_STALE_MS);

  if (
    existing &&
    existing.is_online === nextOnline &&
    existingLastTs === nextLastTs &&
    existing.status === (nextOnline ? "online" : "offline")
  ) {
    return prev as Record<string, FriendOnlineStatusDto>;
  }

  return {
    ...prev,
    [uid]: {
      uid,
      is_online: nextOnline,
      last_online_ts: nextLastTs,
      status: nextOnline ? "online" : "offline",
    },
  };
}

export function resolveEffectiveOnlineStatus(
  entry: FriendOnlineStatusDto | undefined,
  isLanOnline: boolean,
  nowMs?: number,
): FriendOnlineStatusDto | undefined {
  const now = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
  if (isLanOnline) {
    const baseLast = normalizePresenceTsMs(entry?.last_online_ts);
    return {
      uid: entry?.uid ?? "",
      is_online: true,
      last_online_ts: Math.max(baseLast, now),
      status: "online",
    };
  }
  if (!entry) return undefined;
  const lastMs = normalizePresenceTsMs(entry.last_online_ts);
  if (lastMs > 0 && now - lastMs <= PEER_ACTIVE_THRESHOLD_MS) {
    if (entry.is_online && entry.last_online_ts === lastMs) return entry;
    return {
      uid: entry.uid,
      is_online: true,
      last_online_ts: lastMs,
      status: "online",
    };
  }
  if (entry.is_online && lastMs > 0 && now - lastMs > SERVER_ONLINE_STALE_MS) {
    return {
      uid: entry.uid,
      is_online: false,
      last_online_ts: lastMs,
      status: "offline",
    };
  }
  return entry;
}

export function buildEffectiveOnlineByUid(
  onlineByUid: Readonly<Record<string, FriendOnlineStatusDto>>,
  lanPeersByUid: Readonly<Record<string, LanTezaPeerDto>>,
  nowMs?: number,
): Record<string, FriendOnlineStatusDto> {
  const now = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
  const out: Record<string, FriendOnlineStatusDto> = {};
  for (const [uid, entry] of Object.entries(onlineByUid)) {
    const resolved = resolveEffectiveOnlineStatus(entry, Boolean(lanPeersByUid[uid]), now);
    if (resolved) {
      out[uid] = resolved.uid ? resolved : { ...resolved, uid };
    }
  }
  for (const [rawUid, peer] of Object.entries(lanPeersByUid)) {
    const uid = cleanPresenceUid(peer?.uid || rawUid);
    if (!uid || out[uid]?.is_online) continue;
    const baseLast = normalizePresenceTsMs(out[uid]?.last_online_ts);
    const peerLast = normalizePresenceTsMs(peer?.last_seen_ts);
    out[uid] = {
      uid,
      is_online: true,
      last_online_ts: Math.max(baseLast, peerLast, now),
      status: "online",
    };
  }
  return out;
}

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
