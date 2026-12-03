import type { ThreadKind } from "../types.ts";

export const MIN_BACKUP_PASSPHRASE_LEN = 8;
export const DIRECT_HISTORY_BANNER_MAX_MESSAGES = 5;

export interface DirectHistoryRestoreBannerParams {
  threadKind: ThreadKind | null | undefined;
  hasMoreMessages: boolean;
  isLoadingMessages: boolean;
  messageCount: number;
  dismissedThreadIds: Set<string>;
  threadId: string | null | undefined;
}

/**
 * Show the transparent new-device 1-1 history restore banner ONLY when viewing
 * a direct conversation that has finished loading, has no older pages available,
 * has at most 5 messages locally, and has not been dismissed for this session.
 */
export function shouldShowDirectHistoryRestoreBanner(
  params: DirectHistoryRestoreBannerParams,
): boolean {
  const {
    threadKind,
    hasMoreMessages,
    isLoadingMessages,
    messageCount,
    dismissedThreadIds,
    threadId,
  } = params;

  if (threadKind !== "direct") return false;
  if (!threadId || threadId.trim().length === 0) return false;
  if (hasMoreMessages) return false;
  if (isLoadingMessages) return false;
  if (
    !Number.isFinite(messageCount) ||
    messageCount < 0 ||
    messageCount > DIRECT_HISTORY_BANNER_MAX_MESSAGES
  ) {
    return false;
  }
  if (dismissedThreadIds.has(threadId)) return false;
  return true;
}

export type BackupPassphraseError = "empty" | "too_short" | "mismatch" | null;

/**
 * Validate passphrase for `.tezabak` local encrypted history export/import.
 * Uses Unicode code-point count to match Rust's `str::chars().count()`.
 */
export function validateBackupPassphrase(
  passphrase: string,
  confirmPassphrase?: string,
  requireConfirm = false,
): BackupPassphraseError {
  if (!passphrase || passphrase.trim().length === 0) {
    return "empty";
  }
  if (Array.from(passphrase).length < MIN_BACKUP_PASSPHRASE_LEN) {
    return "too_short";
  }
  if (requireConfirm && passphrase !== (confirmPassphrase ?? "")) {
    return "mismatch";
  }
  return null;
}

/**
 * Human-readable byte size formatting for `.tezabak` export summaries.
 */
export function formatBackupFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
