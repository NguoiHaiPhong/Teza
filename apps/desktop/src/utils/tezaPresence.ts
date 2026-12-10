import type { LanTezaPeerDto, MessageDto } from "../types.ts";
import { isBuzzMessage } from "./buzz.ts";
import { TEZA_APP_APPROVE_PREFIX, TEZA_APP_EVENT_PREFIX } from "./tezaAppMessage.ts";

/**
 * Prime modulus and residue matching `crates/zalo-core/src/chat/messaging.rs`.
 * Max upward offset is 996ms (< 1s), keeping `clientId` a standard 13-digit ms
 * timestamp while allowing passive detection across the Internet with near-zero
 * false positives (2 matches within 6 recent messages => ~0.0015% FP rate).
 */
export const TEZA_CLIENT_ID_MOD = 997;
export const TEZA_CLIENT_ID_TAG = 577;

export const TEZA_SHARE_PRESENCE_KEY = "teza.sharePresence";
const TEZA_KNOWN_PEERS_KEY_PREFIX = "teza.knownPeers.";
const MAX_PERSISTED_PEERS = 500;
const CLI_WINDOW_SIZE = 6;
const CLI_MIN_MATCHES = 2;

export type PassiveTezaSource = "lan" | "buzz" | "xml" | "miniapp" | "client_id";
export type TezaDetectionSource = PassiveTezaSource;

export interface PassiveTezaPeerRecord {
  uid: string;
  lastSeenTs: number;
  source: PassiveTezaSource;
  appVersion?: string;
}

export interface TezaPeerDisplayStatus {
  uid: string;
  mode: "lan_online" | "passive_seen";
  lastSeenTs: number;
  source: TezaDetectionSource;
  appVersion?: string;
}

export interface CliObservation {
  msgId: string;
  ts: number;
  matched: boolean;
}

export type CliWatermarkTracker = Map<string, CliObservation[]>;

const TEZA_EXCEL_XML_NAME_RE = /^Bang_Excel_\d{8}_\d{6}\.xml$/i;

export function loadTezaPresenceShareEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    const raw = localStorage.getItem(TEZA_SHARE_PRESENCE_KEY);
    if (raw === null) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function saveTezaPresenceShareEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(TEZA_SHARE_PRESENCE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota errors
  }
}

export function applyTezaClientIdWatermark(base: number, enabled = true): number {
  const safeBase = Math.max(1_000_000_000_000, Math.floor(base));
  if (enabled) {
    const rem = safeBase % TEZA_CLIENT_ID_MOD;
    const delta = (TEZA_CLIENT_ID_MOD + TEZA_CLIENT_ID_TAG - rem) % TEZA_CLIENT_ID_MOD;
    return safeBase + delta;
  }
  return safeBase % TEZA_CLIENT_ID_MOD === TEZA_CLIENT_ID_TAG ? safeBase + 1 : safeBase;
}

export function hasTezaClientIdWatermark(cliMsgId?: string | null): boolean {
  if (!cliMsgId) return false;
  const trimmed = cliMsgId.trim();
  if (!/^\d{13}$/.test(trimmed)) return false;
  const val = Number(trimmed);
  if (!Number.isSafeInteger(val) || val < 1_577_836_800_000 || val >= 10_000_000_000_000) {
    return false;
  }
  return val % TEZA_CLIENT_ID_MOD === TEZA_CLIENT_ID_TAG;
}

export function detectExplicitTezaSource(
  msg: Pick<MessageDto, "is_recalled" | "text" | "attachment_name">,
): Exclude<PassiveTezaSource, "client_id"> | null {
  if (isBuzzMessage(msg)) return "buzz";
  const text = (msg.text || "").trim();
  if (text.startsWith(TEZA_APP_EVENT_PREFIX) || text.startsWith(TEZA_APP_APPROVE_PREFIX)) {
    return "miniapp";
  }
  const attName = (msg.attachment_name || "").trim();
  if (attName && TEZA_EXCEL_XML_NAME_RE.test(attName)) {
    return "xml";
  }
  return null;
}

function isValidPeerUid(uid: string, ownUid: string): boolean {
  const clean = uid.trim();
  return Boolean(clean && clean !== "0" && clean !== ownUid.trim());
}

/**
 * Inspect a batch of messages to passively identify Teza users via:
 * 1. Explicit 1-message Teza-native signatures (BUZZ, Excel XML card, Mini App)
 * 2. Silent `cli_msg_id` residue watermark (confirmed once >= 2 distinct messages
 *    match within the sender's recent 6-message sliding window)
 */
export function observeMessagesForTezaPeers(
  messages: readonly Pick<
    MessageDto,
    "msg_id" | "cli_msg_id" | "sender_id" | "text" | "attachment_name" | "ts" | "is_outgoing" | "is_recalled"
  >[],
  ownUid: string,
  existingPeers: Readonly<Record<string, PassiveTezaPeerRecord>>,
  tracker: CliWatermarkTracker,
): { peers: Record<string, PassiveTezaPeerRecord>; changed: boolean } {
  let nextPeers: Record<string, PassiveTezaPeerRecord> | null = null;

  const upsertPeer = (uid: string, ts: number, source: PassiveTezaSource) => {
    const current = (nextPeers ?? existingPeers)[uid];
    const safeTs = Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now();
    if (
      current &&
      current.lastSeenTs >= safeTs &&
      (current.source !== "client_id" || source === "client_id")
    ) {
      return;
    }
    if (!nextPeers) {
      nextPeers = { ...existingPeers };
    }
    const mergedTs = current ? Math.max(current.lastSeenTs, safeTs) : safeTs;
    const mergedSource =
      !current || safeTs >= current.lastSeenTs || current.source === "client_id"
        ? source
        : current.source;
    nextPeers[uid] = {
      uid,
      lastSeenTs: mergedTs,
      source: mergedSource,
      appVersion: current?.appVersion,
    };
  };

  for (const msg of messages) {
    if (msg.is_outgoing) continue;
    const uid = (msg.sender_id || "").trim();
    if (!isValidPeerUid(uid, ownUid)) continue;

    const explicitSource = detectExplicitTezaSource(msg);
    if (explicitSource) {
      upsertPeer(uid, msg.ts, explicitSource);
      continue;
    }

    const cliId = (msg.cli_msg_id || "").trim();
    if (!cliId) continue;
    const matched = hasTezaClientIdWatermark(cliId);
    const alreadyConfirmed = Boolean((nextPeers ?? existingPeers)[uid]);
    if (alreadyConfirmed) {
      if (matched) {
        upsertPeer(uid, msg.ts, (nextPeers ?? existingPeers)[uid].source);
      }
      continue;
    }

    const obsKey = msg.msg_id || cliId;
    const prevList = tracker.get(uid) ?? [];
    if (prevList.some((o) => o.msgId === obsKey)) {
      continue;
    }
    const updated = [...prevList, { msgId: obsKey, ts: msg.ts || 0, matched }]
      .sort((a, b) => a.ts - b.ts)
      .slice(-CLI_WINDOW_SIZE);
    tracker.set(uid, updated);

    let matchCount = 0;
    let latestMatchTs = 0;
    for (const o of updated) {
      if (o.matched) {
        matchCount += 1;
        if (o.ts > latestMatchTs) latestMatchTs = o.ts;
      }
    }
    if (matchCount >= CLI_MIN_MATCHES) {
      upsertPeer(uid, latestMatchTs || msg.ts, "client_id");
    }
  }

  return nextPeers ? { peers: nextPeers, changed: true } : { peers: existingPeers as Record<string, PassiveTezaPeerRecord>, changed: false };
}

export function mergeLanPeersIntoPassive(
  lanPeers: readonly LanTezaPeerDto[],
  ownUid: string,
  existingPeers: Readonly<Record<string, PassiveTezaPeerRecord>>,
): { peers: Record<string, PassiveTezaPeerRecord>; changed: boolean } {
  let nextPeers: Record<string, PassiveTezaPeerRecord> | null = null;
  for (const peer of lanPeers) {
    const uid = (peer.uid || "").trim();
    if (!isValidPeerUid(uid, ownUid)) continue;
    const current = (nextPeers ?? existingPeers)[uid];
    const safeTs = peer.last_seen_ts > 0 ? Math.floor(peer.last_seen_ts) : Date.now();
    if (
      current &&
      current.lastSeenTs >= safeTs &&
      current.appVersion === (peer.app_version || current.appVersion)
    ) {
      continue;
    }
    if (!nextPeers) {
      nextPeers = { ...existingPeers };
    }
    nextPeers[uid] = {
      uid,
      lastSeenTs: current ? Math.max(current.lastSeenTs, safeTs) : safeTs,
      source: current && current.source !== "client_id" ? current.source : "lan",
      appVersion: peer.app_version || current?.appVersion,
    };
  }
  return nextPeers
    ? { peers: nextPeers, changed: true }
    : { peers: existingPeers as Record<string, PassiveTezaPeerRecord>, changed: false };
}

export function resolveTezaPeerStatus(
  uid: string | null | undefined,
  lanPeersByUid: Readonly<Record<string, LanTezaPeerDto>>,
  passivePeersByUid: Readonly<Record<string, PassiveTezaPeerRecord>>,
): TezaPeerDisplayStatus | null {
  const clean = (uid || "").trim();
  if (!clean) return null;
  const lan = lanPeersByUid[clean];
  if (lan) {
    return {
      uid: clean,
      mode: "lan_online",
      lastSeenTs: lan.last_seen_ts,
      source: "lan",
      appVersion: lan.app_version || undefined,
    };
  }
  const passive = passivePeersByUid[clean];
  if (passive) {
    return {
      uid: clean,
      mode: "passive_seen",
      lastSeenTs: passive.lastSeenTs,
      source: passive.source,
      appVersion: passive.appVersion,
    };
  }
  return null;
}

export function loadKnownTezaPeers(ownUid: string): Record<string, PassiveTezaPeerRecord> {
  const cleanOwn = ownUid.trim();
  if (!cleanOwn) return {};
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(`${TEZA_KNOWN_PEERS_KEY_PREFIX}${cleanOwn}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, PassiveTezaPeerRecord> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const rec = v as Partial<PassiveTezaPeerRecord>;
      const uid = (rec.uid || k).trim();
      if (!isValidPeerUid(uid, cleanOwn)) continue;
      const source = rec.source;
      if (
        source !== "lan" &&
        source !== "buzz" &&
        source !== "xml" &&
        source !== "miniapp" &&
        source !== "client_id"
      ) {
        continue;
      }
      const lastSeenTs = typeof rec.lastSeenTs === "number" && Number.isFinite(rec.lastSeenTs) ? rec.lastSeenTs : 0;
      out[uid] = {
        uid,
        lastSeenTs,
        source,
        appVersion: typeof rec.appVersion === "string" ? rec.appVersion : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveKnownTezaPeers(
  ownUid: string,
  peers: Readonly<Record<string, PassiveTezaPeerRecord>>,
): void {
  const cleanOwn = ownUid.trim();
  if (!cleanOwn) return;
  try {
    if (typeof localStorage === "undefined") return;
    const entries = Object.values(peers)
      .sort((a, b) => b.lastSeenTs - a.lastSeenTs)
      .slice(0, MAX_PERSISTED_PEERS);
    const trimmed: Record<string, PassiveTezaPeerRecord> = {};
    for (const entry of entries) {
      trimmed[entry.uid] = entry;
    }
    localStorage.setItem(`${TEZA_KNOWN_PEERS_KEY_PREFIX}${cleanOwn}`, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function formatRelativeTezaTime(tsMs: number, lang: string, nowMs = Date.now()): string {
  if (!tsMs || tsMs <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) {
    return lang === "en" ? "just now" : lang === "ko" ? "방금 전" : "vừa xong";
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return lang === "en"
      ? `${diffMin}m ago`
      : lang === "ko"
        ? `${diffMin}분 전`
        : `${diffMin} phút trước`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return lang === "en"
      ? `${diffHr}h ago`
      : lang === "ko"
        ? `${diffHr}시간 전`
        : `${diffHr} giờ trước`;
  }
  const diffDay = Math.floor(diffHr / 24);
  return lang === "en"
    ? `${diffDay}d ago`
    : lang === "ko"
      ? `${diffDay}일 전`
      : `${diffDay} ngày trước`;
}
