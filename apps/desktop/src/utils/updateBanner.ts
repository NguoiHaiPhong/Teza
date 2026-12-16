import type { AppUpdateInfo } from "../types.ts";

export const DISMISSED_UPDATE_VERSION_STORAGE_KEY = "teza.dismissedUpdateVersion";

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
