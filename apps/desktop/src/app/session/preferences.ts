

export const AI_AUTO_PROBE_COMPLETED_KEY = "teza.aiAutoProbeCompleted";

export function getDraftsStorageKey(uid?: string | null): string {
  const clean = (uid ?? "").trim();
  return clean ? `litechat.drafts.${clean}` : "litechat.drafts";
}

export function hasCompletedAiAutoProbe(): boolean {
  try {
    return localStorage.getItem(AI_AUTO_PROBE_COMPLETED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markAiAutoProbeCompleted(): void {
  try {
    localStorage.setItem(AI_AUTO_PROBE_COMPLETED_KEY, "1");
  } catch {
  }
}
