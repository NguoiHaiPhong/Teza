import type { AppUpdateInfo } from "../types.ts";

export const DISMISSED_UPDATE_VERSION_STORAGE_KEY = "teza.dismissedUpdateVersion";
export const UPDATE_INITIAL_CHECK_DELAY_MS = 4_500;
export const UPDATE_PERIODIC_INTERVAL_MS = 30 * 60 * 1_000;
export const UPDATE_FOCUS_STALE_MS = 15 * 60 * 1_000;
export const UPDATE_ONLINE_MIN_GAP_MS = 30_000;
export const UPDATE_RETRY_DELAYS_MS = [
  2 * 60 * 1_000,
  5 * 60 * 1_000,
  15 * 60 * 1_000,
] as const;

export interface BackgroundUpdateCheckInput {
  nowMs: number;
  lastSuccessAtMs: number | null;
  lastAttemptAtMs: number | null;
  inFlight: boolean;
  installing: boolean;
  minStaleMs: number;
  minAttemptGapMs?: number;
}

export function shouldRunBackgroundUpdateCheck(
  input: BackgroundUpdateCheckInput,
): boolean {
  if (input.inFlight || input.installing) return false;
  const minGap = input.minAttemptGapMs ?? 0;
  if (
    minGap > 0 &&
    input.lastAttemptAtMs !== null &&
    input.nowMs - input.lastAttemptAtMs < minGap
  ) {
    return false;
  }
  if (input.lastSuccessAtMs === null) {
    return true;
  }
  return input.nowMs - input.lastSuccessAtMs >= input.minStaleMs;
}

export function computeUpdateRetryDelayMs(consecutiveFailures: number): number | null {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) {
    return null;
  }
  const idx = Math.floor(consecutiveFailures) - 1;
  return idx >= 0 && idx < UPDATE_RETRY_DELAYS_MS.length
    ? UPDATE_RETRY_DELAYS_MS[idx]
    : null;
}

export type UpdateVersionStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function normalizeUpdateVersion(version: string | null | undefined): string {
  if (typeof version !== "string") return "";
  return version.trim().replace(/^v/i, "").trim();
}

export function formatUpdateVersionTag(version: string | null | undefined): string {
  const normalized = normalizeUpdateVersion(version);
  return normalized ? `v${normalized}` : "";
}

export function isUpdateBannerVisible(
  availableUpdate: Pick<AppUpdateInfo, "version"> | null | undefined,
  dismissedVersion: string | null | undefined,
): boolean {
  if (!availableUpdate) return false;
  const availableNormalized = normalizeUpdateVersion(availableUpdate.version);
  if (!availableNormalized) return false;
  const dismissedNormalized = normalizeUpdateVersion(dismissedVersion);
  if (dismissedNormalized && dismissedNormalized === availableNormalized) {
    return false;
  }
  return true;
}

function getDefaultStorage(): UpdateVersionStorage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
  }
  return null;
}

export function loadDismissedUpdateVersion(
  storage: Pick<Storage, "getItem"> | null = getDefaultStorage(),
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(DISMISSED_UPDATE_VERSION_STORAGE_KEY);
    const normalized = normalizeUpdateVersion(raw);
    return normalized || null;
  } catch {
    return null;
  }
}

export function saveDismissedUpdateVersion(
  version: string | null | undefined,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = getDefaultStorage(),
): string | null {
  const normalized = normalizeUpdateVersion(version);
  if (storage) {
    try {
      if (normalized) {
        storage.setItem(DISMISSED_UPDATE_VERSION_STORAGE_KEY, normalized);
      } else {
        storage.removeItem(DISMISSED_UPDATE_VERSION_STORAGE_KEY);
      }
    } catch {
    }
  }
  return normalized || null;
}
