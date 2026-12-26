import { useEffect, useState } from "react";
import { bridge, isTauri } from "../bridge.ts";

let relayMediaEnabled = false;
const listeners = new Set<(v: boolean) => void>();
export const MAX_MEDIA_CACHE_ITEMS = 800;
export const MAX_MEDIA_CACHE_BYTES = 160 * 1024 * 1024;
export const MAX_SINGLE_CACHED_MEDIA_BYTES = 24 * 1024 * 1024;
export const TRAY_TRIM_MEDIA_CACHE_BYTES = 64 * 1024 * 1024;
const resolvedCache = new Map<string, string>();
let resolvedCacheBytes = 0;
const inFlight = new Map<string, Promise<string>>();
let mediaProtocolToken: string | null = null;
let mediaProtocolTokenPromise: Promise<string | null> | null = null;

function estimateDataUrlBytes(dataUrl: string): number {
  return dataUrl.length * 2;
}

function evictResolvedCacheToBudget(maxItems: number, maxBytes: number): void {
  while (
    resolvedCache.size > 0 &&
    (resolvedCache.size > maxItems || resolvedCacheBytes > maxBytes)
  ) {
    const oldestKey = resolvedCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestVal = resolvedCache.get(oldestKey);
    resolvedCache.delete(oldestKey);
    if (oldestVal) {
      resolvedCacheBytes = Math.max(0, resolvedCacheBytes - estimateDataUrlBytes(oldestVal));
    }
  }
  if (resolvedCache.size === 0) {
    resolvedCacheBytes = 0;
  }
}

export function putCachedMediaDataUrl(url: string, dataUrl: string): boolean {
  const clean = normalizeMediaRequestUrl(url);
  if (!clean || !dataUrl) return false;
  const itemBytes = estimateDataUrlBytes(dataUrl);
  if (itemBytes > MAX_SINGLE_CACHED_MEDIA_BYTES) {
    return false;
  }
  const existing = resolvedCache.get(clean);
  if (existing !== undefined) {
    resolvedCache.delete(clean);
    resolvedCacheBytes = Math.max(0, resolvedCacheBytes - estimateDataUrlBytes(existing));
  }
  evictResolvedCacheToBudget(
    Math.max(0, MAX_MEDIA_CACHE_ITEMS - 1),
    Math.max(0, MAX_MEDIA_CACHE_BYTES - itemBytes),
  );
  resolvedCache.set(clean, dataUrl);
  resolvedCacheBytes += itemBytes;
  return true;
}

export function trimResolvedMediaCache(maxBytes: number = TRAY_TRIM_MEDIA_CACHE_BYTES): void {
  const safeMax = Math.max(0, Math.floor(maxBytes));
  evictResolvedCacheToBudget(MAX_MEDIA_CACHE_ITEMS, safeMax);
}

export function clearResolvedMediaCache(): void {
  resolvedCache.clear();
  resolvedCacheBytes = 0;
}

export function getResolvedMediaCacheStats(): { count: number; bytes: number } {
  return { count: resolvedCache.size, bytes: resolvedCacheBytes };
}

export type TezaMediaKind = "image" | "thumb" | "video" | "audio" | "file";
export type TezaMediaPriority = "normal" | "urgent";

export interface BuildTezaMediaUrlOptions {
  threadId?: string;
  msgId?: string;
  platform?: string;
  retryKey?: number;
  priority?: TezaMediaPriority;
}

export interface ResolvedMediaOptions {
  kind?: TezaMediaKind;
  threadId?: string;
  msgId?: string;
  retryKey?: number;
  priority?: TezaMediaPriority;
}

export interface FolderTooLargeInfo {
  folderPath: string;
  folderName: string;
  actualBytes: number;
  limitBytes: number;
}

export function parseFolderTooLargeError(err: unknown): FolderTooLargeInfo | null {
  const msg =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "");
  const marker = "FOLDER_TOO_LARGE|";
  const idx = msg.indexOf(marker);
  if (idx < 0) return null;
  const parts = msg.slice(idx + marker.length).split("|");
  if (parts.length < 4) return null;
  const folderPath = parts[0]?.trim() ?? "";
  const folderName = parts[1]?.trim() ?? "";
  const actualBytes = Number(parts[2]);
  const limitBytes = Number(parts[3]);
  if (!folderPath || !Number.isFinite(actualBytes) || !Number.isFinite(limitBytes)) {
    return null;
  }
  return {
    folderPath,
    folderName: folderName || folderPath.split(/[\\/]/).pop() || "folder",
    actualBytes,
    limitBytes,
  };
}

export function isDataUrl(raw?: string | null): boolean {
  return /^data:/i.test((raw ?? "").trim());
}

export function isDataMediaUrl(raw?: string | null): boolean {
  return /^data:(?:image|audio|video)\//i.test((raw ?? "").trim());
}

export function isDataImageUrl(raw?: string | null): boolean {
  return /^data:image\//i.test((raw ?? "").trim());
}

export function isBlobUrl(raw?: string | null): boolean {
  return /^blob:/i.test((raw ?? "").trim());
}

export function normalizeMediaRequestUrl(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  if (isDataUrl(trimmed) || isBlobUrl(trimmed)) {
    return trimmed;
  }
  const unescaped = trimmed.replace(/\\\//g, "/");
  if (unescaped.startsWith("//")) {
    return `https://${unescaped.slice(2)}`;
  }
  if (/^https:\/\//i.test(unescaped)) {
    return `https://${unescaped.slice(8)}`;
  }
  if (/^http:\/\//i.test(unescaped)) {
    return `http://${unescaped.slice(7)}`;
  }
  return unescaped;
}

export function isRemoteMediaUrl(raw?: string | null): boolean {
  const normalized = normalizeMediaRequestUrl(raw);
  return /^https?:\/\//i.test(normalized);
}

export function isTezaMediaUrl(raw?: string | null): boolean {
  const trimmed = (raw ?? "").trim();
  return /^(?:https?:\/\/teza-media\.localhost\/|teza-media:\/\/)/i.test(trimmed);
}

function isWindowsPlatform(platformOverride?: string): boolean {
  const raw = (platformOverride ?? "").trim().toLowerCase();
  if (raw) {
    if (raw === "darwin" || raw.includes("mac") || raw.includes("linux")) {
      return false;
    }
    return raw.startsWith("win") || raw.includes("windows");
  }
  if (typeof navigator !== "undefined") {
    const uaDataPlatform = (
      navigator as Navigator & { userAgentData?: { platform?: string } }
    ).userAgentData?.platform;
    if (typeof uaDataPlatform === "string" && uaDataPlatform.trim().length > 0) {
      const p = uaDataPlatform.trim().toLowerCase();
      if (p === "darwin" || p.includes("mac") || p.includes("linux")) return false;
      return p.startsWith("win") || p.includes("windows");
    }
    if (typeof navigator.platform === "string" && navigator.platform.trim().length > 0) {
      const p = navigator.platform.trim().toLowerCase();
      if (p === "darwin" || p.includes("mac") || p.includes("linux")) return false;
      return p.startsWith("win") || p.includes("windows");
    }
    if (typeof navigator.userAgent === "string" && navigator.userAgent.length > 0) {
      return /windows/i.test(navigator.userAgent);
    }
  }
  const nodePlatform = (globalThis as { process?: { platform?: string } }).process?.platform;
  if (typeof nodePlatform === "string") {
    return nodePlatform === "win32";
  }
  return false;
}

export function getCachedMediaProtocolToken(): string | null {
  return mediaProtocolToken;
}

export async function getMediaProtocolToken(): Promise<string | null> {
  if (!isTauri()) return null;
  if (mediaProtocolToken) return mediaProtocolToken;
  if (mediaProtocolTokenPromise) return mediaProtocolTokenPromise;

  const pending = bridge
    .mediaGetProtocolToken()
    .then((token) => {
      const trimmed = typeof token === "string" ? token.trim() : "";
      if (trimmed) {
        mediaProtocolToken = trimmed;
        return trimmed;
      }
      mediaProtocolTokenPromise = null;
      return null;
    })
    .catch((err) => {
      console.warn(
        "[Teza media] Failed to fetch media protocol token:",
        err instanceof Error ? err.message : String(err),
      );
      mediaProtocolTokenPromise = null;
      return null;
    });

  mediaProtocolTokenPromise = pending;
  return pending;
}

export function buildTezaMediaUrl(
  rawUrl: string,
  kind: TezaMediaKind,
  token: string,
  opts?: BuildTezaMediaUrlOptions,
): string {
  const clean = normalizeMediaRequestUrl(rawUrl);
  if (!clean) return "";
  if (isDataUrl(clean) || isBlobUrl(clean) || isTezaMediaUrl(clean)) {
    return clean;
  }
  if (!isRemoteMediaUrl(clean)) {
    return "";
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
  } catch {
    return "";
  }
  const trimmedToken = token.trim();
  if (!trimmedToken) {
    return clean;
  }
  const params: string[] = [
    `url=${encodeURIComponent(clean)}`,
    `kind=${encodeURIComponent(kind)}`,
    `t=${encodeURIComponent(trimmedToken)}`,
  ];
  const tid = opts?.threadId?.trim();
  if (tid) {
    params.push(`tid=${encodeURIComponent(tid)}`);
  }
  const mid = opts?.msgId?.trim();
  if (mid) {
    params.push(`mid=${encodeURIComponent(mid)}`);
  }
  if (opts?.retryKey && opts.retryKey > 0) {
    params.push(`r=${encodeURIComponent(String(opts.retryKey))}`);
  }
  if (opts?.priority === "urgent") {
    params.push("p=urgent");
  }
  const base = isWindowsPlatform(opts?.platform)
    ? "http://teza-media.localhost/resolve"
    : "teza-media://localhost/resolve";
  return `${base}?${params.join("&")}`;
}

export async function buildTezaLocalAttachmentUrl(
  filePath: string,
  platform?: string,
): Promise<string | null> {
  const clean = filePath.trim();
  if (!clean || !isTauri()) return null;
  const token = await getMediaProtocolToken();
  if (!token) return null;
  const base = isWindowsPlatform(platform)
    ? "http://teza-media.localhost/local-attachment"
    : "teza-media://localhost/local-attachment";
  return `${base}?path=${encodeURIComponent(clean)}&t=${encodeURIComponent(token)}`;
}

export function sanitizeUrlForLog(raw?: string | null): string {
  const normalized = normalizeMediaRequestUrl(raw);
  if (!normalized) return "(empty)";
  if (isDataUrl(normalized)) return "data:...";
  if (isBlobUrl(normalized)) return "blob:...";
  try {
    const parsed = new URL(normalized);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "(invalid-url)";
  }
}

export function extractLinkHost(raw?: string | null): string {
  const normalized = normalizeMediaRequestUrl(raw);
  if (!isRemoteMediaUrl(normalized)) return "";
  try {
    return new URL(normalized).host;
  } catch {
    return "";
  }
}

export function isExplicitFileMessageType(msgType?: string | null): boolean {
  const t = (msgType ?? "").trim().toLowerCase();
  return t.includes("file") || t === "19" || t === "22" || t === "46" || t === "share.file" || t === "group.file";
}

export function isExternalLinkMessageType(msgType?: string | null): boolean {
  const t = (msgType ?? "").trim().toLowerCase();
  return (
    t === "chat.link" ||
    t === "chat.link.new" ||
    t === "link" ||
    t === "link.preview" ||
    t === "38" ||
    t === "40" ||
    t.endsWith(".link") ||
    t === "chat.url" ||
    t === "share.url" ||
    t === "url" ||
    t.endsWith(".url") ||
    t === "chat.web" ||
    t === "chat.location" ||
    t === "chat.location.new" ||
    t === "location" ||
    t === "17" ||
    t === "43" ||
    t === "chat.recommended" ||
    t === "recommended" ||
    t === "chat.ecard" ||
    t === "ecard"
  );
}

const ZALO_MEDIA_CDN_HOST_RE =
  /(?:^|\.)(?:zalo\.me|zaloapp\.com|zdn\.vn|zadn\.vn|zalo\.vn|zalo\.com|zalo\.cloud|zbox\.vn|zalo\.video|zapps\.me|zaloplatforms\.com|zing\.vn|dlfl\.vn|dlfl\.me|flchat\.vn|flchat\.me|dlmd\.vn|dlmd\.me|mdchat\.vn|mdchat\.me)$/i;
const TRUSTED_GIF_CDN_HOST_RE =
  /(?:^|\.)(?:tenor\.com|tenor\.co|giphy\.com|giphyusercontent\.com|guggy\.com|klipy\.com|klipy\.co)$/i;
const DIRECT_MEDIA_EXT_RE =
  /\.(?:png|jpe?g|webp|gif|bmp|avif|mp4|mov|webm|mkv|aac|m4a|mp3|ogg|opus|wav|amr)$/i;

export function isExternalWebPageUrl(raw?: string | null): boolean {
  const normalized = normalizeMediaRequestUrl(raw);
  if (!normalized || !isRemoteMediaUrl(normalized) || /\s/.test(normalized)) {
    return false;
  }
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (!host.includes(".") || ZALO_MEDIA_CDN_HOST_RE.test(host) || TRUSTED_GIF_CDN_HOST_RE.test(host)) {
      return false;
    }
    return !DIRECT_MEDIA_EXT_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isExternalLinkMessage(msg: {
  msg_type?: string | null;
  attachment_url?: string | null;
  attachment_name?: string | null;
}): boolean {
  if (isExternalLinkMessageType(msg.msg_type)) {
    return true;
  }
  if (isExplicitFileMessageType(msg.msg_type)) {
    return false;
  }
  if (isExternalWebPageUrl(msg.attachment_name)) {
    return true;
  }
  if (isExternalWebPageUrl(msg.attachment_url)) {
    return true;
  }
  return false;
}

export type NonMediaAttachmentAction = "save_file" | "file_no_url" | "open_external" | "none";

export function classifyNonMediaAttachment(msg: {
  msg_type?: string | null;
  attachment_url?: string | null;
  attachment_name?: string | null;
}): NonMediaAttachmentAction {
  const url = normalizeMediaRequestUrl(msg.attachment_url);
  if (isExternalLinkMessage(msg)) {
    return isRemoteMediaUrl(url) || isExternalWebPageUrl(msg.attachment_name)
      ? "open_external"
      : "none";
  }
  if (isExplicitFileMessageType(msg.msg_type)) {
    if (isRemoteMediaUrl(url) || isDataUrl(url)) {
      return "save_file";
    }
    return "file_no_url";
  }
  if (isRemoteMediaUrl(url)) {
    return "open_external";
  }
  return "none";
}

export type DrawerFileAction = "save_file" | "open_external" | "jump";

export function classifyDrawerFileAction(msg: {
  msg_type?: string | null;
  attachment_url?: string | null;
  attachment_name?: string | null;
}): DrawerFileAction {
  const url = normalizeMediaRequestUrl(msg.attachment_url);
  if (!url) return "jump";
  if (isExternalLinkMessage(msg)) {
    return isRemoteMediaUrl(url) ? "open_external" : "jump";
  }
  const t = (msg.msg_type ?? "").trim().toLowerCase();
  const isDownloadableType =
    isExplicitFileMessageType(msg.msg_type) || t.includes("voice") || t === "3" || t === "31";
  if (isDownloadableType) {
    return isRemoteMediaUrl(url) || isDataUrl(url) ? "save_file" : "jump";
  }
  if (isRemoteMediaUrl(url)) {
    return "open_external";
  }
  return "jump";
}

export function setRelayMediaRouting(enabled: boolean) {
  if (relayMediaEnabled === enabled) return;
  relayMediaEnabled = enabled;
  listeners.forEach((fn) => fn(enabled));
}

export function isRelayMediaRouting(): boolean {
  return relayMediaEnabled;
}

export function invalidateCachedMediaUrl(url?: string | null): void {
  const clean = normalizeMediaRequestUrl(url);
  if (!clean) return;
  const existing = resolvedCache.get(clean);
  if (existing !== undefined) {
    resolvedCache.delete(clean);
    resolvedCacheBytes = Math.max(0, resolvedCacheBytes - estimateDataUrlBytes(existing));
  }
  inFlight.delete(clean);
}

export async function fetchCachedMediaDataUrl(url: string): Promise<string> {
  const clean = normalizeMediaRequestUrl(url);
  if (!clean || isDataMediaUrl(clean) || isBlobUrl(clean)) {
    return clean;
  }
  const cached = resolvedCache.get(clean);
  if (cached) {
    resolvedCache.delete(clean);
    resolvedCache.set(clean, cached);
    return cached;
  }
  const existing = inFlight.get(clean);
  if (existing) return existing;

  const pending = bridge
    .fetchImageDataUrl(clean)
    .then((dataUrl) => {
      const commaIdx = typeof dataUrl === "string" ? dataUrl.indexOf(",") : -1;
      if (commaIdx < 0 || dataUrl.length <= commaIdx + 8) {
        throw new Error("Dữ liệu ảnh trống hoặc không hợp lệ");
      }
      putCachedMediaDataUrl(clean, dataUrl);
      return dataUrl;
    })
    .finally(() => {
      inFlight.delete(clean);
    });

  inFlight.set(clean, pending);
  return pending;
}

export function buildMediaAttemptKey(cleanUrl: string, retryKey: number): string {
  return cleanUrl ? `${cleanUrl}|${retryKey}` : "";
}

export interface MediaResolutionStateInput {
  cleanUrl: string;
  kind: TezaMediaKind;
  retryKey: number;
  isRemoteHttp: boolean;
  isPlainHttp: boolean;
  relayActive: boolean;
  forceFetch: boolean;
  protocolToken: string | null;
  protocolTokenReady: boolean;
  fallbackKey: string | null;
  failedKey: string | null;
  cachedDataUrl: string;
  threadId?: string;
  msgId?: string;
  platform?: string;
  priority?: TezaMediaPriority;
}

export interface MediaResolutionState {
  attemptKey: string;
  fallbackTried: boolean;
  useProtocol: boolean;
  shouldFetchViaRust: boolean;
  src: string;
  loading: boolean;
  failed: boolean;
  canRequestFallback: boolean;
}

export function resolveMediaAttemptState(
  input: MediaResolutionStateInput,
): MediaResolutionState {
  const attemptKey = buildMediaAttemptKey(input.cleanUrl, input.retryKey);
  const fallbackTried = Boolean(attemptKey) && input.fallbackKey === attemptKey;
  const useProtocol = input.isRemoteHttp && Boolean(input.protocolToken) && !fallbackTried;
  const protocolUrl =
    useProtocol && input.protocolToken
      ? buildTezaMediaUrl(input.cleanUrl, input.kind, input.protocolToken, {
          threadId: input.threadId,
          msgId: input.msgId,
          retryKey: input.retryKey,
          platform: input.platform,
          priority: input.priority,
        })
      : "";
  const shouldFetchViaRust =
    input.isRemoteHttp &&
    input.protocolTokenReady &&
    !useProtocol &&
    (input.relayActive || input.forceFetch || fallbackTried || input.isPlainHttp);

  let src: string;
  let loading = false;
  let failed = false;

  if (!input.isRemoteHttp) {
    src = input.cleanUrl;
  } else if (!input.protocolTokenReady) {
    src = "";
    loading = true;
  } else if (useProtocol) {
    src = protocolUrl;
  } else if (!shouldFetchViaRust) {
    src = input.cleanUrl;
  } else {
    src = input.cachedDataUrl;
    failed = Boolean(attemptKey) && input.failedKey === attemptKey && !input.cachedDataUrl;
    loading = !input.cachedDataUrl && !failed;
  }

  const canRequestFallback =
    input.isRemoteHttp &&
    !fallbackTried &&
    (useProtocol ? input.kind === "image" || input.kind === "thumb" : !shouldFetchViaRust);

  return {
    attemptKey,
    fallbackTried,
    useProtocol,
    shouldFetchViaRust,
    src,
    loading,
    failed,
    canRequestFallback,
  };
}

export function useResolvedMediaUrl(
  rawUrl: string | null | undefined,
  forceFetch = false,
  opts?: ResolvedMediaOptions,
): {
  src: string;
  loading: boolean;
  failed: boolean;
  requestFallback: () => boolean;
} {
  const clean = normalizeMediaRequestUrl(rawUrl);
  const kind: TezaMediaKind = opts?.kind ?? "image";
  const threadId = opts?.threadId;
  const msgId = opts?.msgId;
  const retryKey = opts?.retryKey ?? 0;
  const priority = opts?.priority;
  const attemptKey = buildMediaAttemptKey(clean, retryKey);
  const isRemoteHttp = isTauri() && isRemoteMediaUrl(clean) && !isTezaMediaUrl(clean);
  const isPlainHttp = isTauri() && /^http:\/\//i.test(clean) && !isTezaMediaUrl(clean);

  const [relayActive, setRelayActive] = useState(relayMediaEnabled);
  const [fallbackKey, setFallbackKey] = useState<string | null>(null);
  const [protocolToken, setProtocolToken] = useState<string | null>(() =>
    isRemoteHttp ? getCachedMediaProtocolToken() : null,
  );
  const [protocolTokenReady, setProtocolTokenReady] = useState<boolean>(
    () => !isRemoteHttp || getCachedMediaProtocolToken() !== null,
  );
  const [fetchedEntry, setFetchedEntry] = useState<{ key: string; dataUrl: string } | null>(() => {
    const hit = clean ? resolvedCache.get(clean) : undefined;
    return hit && attemptKey ? { key: attemptKey, dataUrl: hit } : null;
  });
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const cachedDataUrl =
    fetchedEntry?.key === attemptKey ? fetchedEntry.dataUrl : resolvedCache.get(clean) || "";

  const resolved = resolveMediaAttemptState({
    cleanUrl: clean,
    kind,
    retryKey,
    isRemoteHttp,
    isPlainHttp,
    relayActive,
    forceFetch,
    protocolToken,
    protocolTokenReady,
    fallbackKey,
    failedKey,
    cachedDataUrl,
    threadId,
    msgId,
    priority,
  });

  useEffect(() => {
    listeners.add(setRelayActive);
    return () => {
      listeners.delete(setRelayActive);
    };
  }, []);

  useEffect(() => {
    if (!isRemoteHttp) {
      setProtocolTokenReady(true);
      return;
    }
    const cached = getCachedMediaProtocolToken();
    if (cached) {
      setProtocolToken(cached);
      setProtocolTokenReady(true);
      return;
    }
    let cancelled = false;
    setProtocolTokenReady(false);
    void getMediaProtocolToken().then((tok) => {
      if (!cancelled) {
        setProtocolToken(tok);
        setProtocolTokenReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isRemoteHttp]);

  useEffect(() => {
    if (!resolved.shouldFetchViaRust || !clean) return;
    const hit = resolvedCache.get(clean);
    if (hit) {
      setFetchedEntry({ key: attemptKey, dataUrl: hit });
      setFailedKey((prev) => (prev === attemptKey ? null : prev));
      return;
    }
    let cancelled = false;
    setFailedKey((prev) => (prev === attemptKey ? null : prev));
    void fetchCachedMediaDataUrl(clean)
      .then((dataUrl) => {
        if (!cancelled) {
          setFetchedEntry({ key: attemptKey, dataUrl });
        }
      })
      .catch((err) => {
        console.warn(
          `[Teza media] Failed to fetch ${sanitizeUrlForLog(clean)}:`,
          err instanceof Error ? err.message : String(err),
        );
        if (!cancelled) {
          setFailedKey(attemptKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [clean, attemptKey, resolved.shouldFetchViaRust]);

  return {
    src: resolved.src,
    loading: resolved.loading,
    failed: resolved.failed,
    requestFallback: () => {
      if (!resolved.canRequestFallback) {
        return false;
      }
      setFallbackKey(attemptKey);
      return true;
    },
  };
}
