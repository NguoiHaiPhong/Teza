import { useSyncExternalStore } from "react";
import type { NetworkHealthDto } from "../types.ts";

export const DEFAULT_NETWORK_HEALTH: NetworkHealthDto = {
  tier: "normal",
  is_slow: false,
  ewma_bytes_per_sec: null,
  recent_timeouts: 0,
  reason: null,
  updated_at_ms: 0,
};

let currentHealth: NetworkHealthDto = DEFAULT_NETWORK_HEALTH;
const healthListeners = new Set<() => void>();

export function getNetworkHealthState(): NetworkHealthDto {
  return currentHealth;
}

export function setNetworkHealthState(next: NetworkHealthDto): void {
  const normalized: NetworkHealthDto = {
    tier: next.tier === "slow" || next.is_slow ? "slow" : "normal",
    is_slow: Boolean(next.is_slow || next.tier === "slow"),
    ewma_bytes_per_sec:
      typeof next.ewma_bytes_per_sec === "number" && Number.isFinite(next.ewma_bytes_per_sec)
        ? next.ewma_bytes_per_sec
        : null,
    recent_timeouts:
      typeof next.recent_timeouts === "number" && Number.isFinite(next.recent_timeouts)
        ? next.recent_timeouts
        : 0,
    reason: typeof next.reason === "string" && next.reason.trim() ? next.reason.trim() : null,
    updated_at_ms:
      typeof next.updated_at_ms === "number" && Number.isFinite(next.updated_at_ms)
        ? next.updated_at_ms
        : Date.now(),
  };
  if (
    currentHealth.tier === normalized.tier &&
    currentHealth.is_slow === normalized.is_slow &&
    currentHealth.ewma_bytes_per_sec === normalized.ewma_bytes_per_sec &&
    currentHealth.recent_timeouts === normalized.recent_timeouts &&
    currentHealth.reason === normalized.reason
  ) {
    return;
  }
  currentHealth = normalized;
  for (const listener of healthListeners) {
    listener();
  }
}

export function subscribeNetworkHealth(listener: () => void): () => void {
  healthListeners.add(listener);
  return () => {
    healthListeners.delete(listener);
  };
}

export function useNetworkHealth(): NetworkHealthDto {
  return useSyncExternalStore(
    subscribeNetworkHealth,
    getNetworkHealthState,
    () => DEFAULT_NETWORK_HEALTH,
  );
}

export const MAX_LOADED_FULL_PHOTOS = 600;
const loadedFullPhotos = new Set<string>();

export function isFullPhotoLoaded(url: string | null | undefined): boolean {
  const clean = (url ?? "").trim();
  if (!clean) return false;
  return loadedFullPhotos.has(clean);
}

export function markFullPhotoLoaded(url: string | null | undefined): void {
  const clean = (url ?? "").trim();
  if (!clean) return;
  if (loadedFullPhotos.has(clean)) {
    loadedFullPhotos.delete(clean);
  }
  loadedFullPhotos.add(clean);
  while (loadedFullPhotos.size > MAX_LOADED_FULL_PHOTOS) {
    const oldest = loadedFullPhotos.values().next().value;
    if (typeof oldest === "string") {
      loadedFullPhotos.delete(oldest);
    } else {
      break;
    }
  }
}

export function clearLoadedFullPhotos(): void {
  loadedFullPhotos.clear();
}

function isRemoteHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

export interface PhotoBubbleStrategyInput {
  fullUrl: string;
  thumbUrl?: string | null;
  isGif?: boolean;
  isDoodle?: boolean;
  isSlowNetwork: boolean;
  fullAlreadyCached: boolean;
}

export interface PhotoBubbleStrategy {
  initialUrl: string;
  initialKind: "image" | "thumb";
  upgradeUrl: string | null;
  usingThumbOnly: boolean;
}

export function resolvePhotoBubbleStrategy(
  input: PhotoBubbleStrategyInput,
): PhotoBubbleStrategy {
  const full = (input.fullUrl || "").trim();
  const thumb = (input.thumbUrl || "").trim();

  if (
    input.isGif ||
    input.isDoodle ||
    !thumb ||
    thumb === full ||
    !isRemoteHttpUrl(thumb) ||
    !isRemoteHttpUrl(full)
  ) {
    return {
      initialUrl: full,
      initialKind: "image",
      upgradeUrl: null,
      usingThumbOnly: false,
    };
  }

  if (input.fullAlreadyCached) {
    return {
      initialUrl: full,
      initialKind: "image",
      upgradeUrl: null,
      usingThumbOnly: false,
    };
  }

  if (input.isSlowNetwork) {
    return {
      initialUrl: thumb,
      initialKind: "thumb",
      upgradeUrl: null,
      usingThumbOnly: true,
    };
  }

  return {
    initialUrl: thumb,
    initialKind: "thumb",
    upgradeUrl: full,
    usingThumbOnly: false,
  };
}
