export interface PopoutWindowParams {
  threadId: string;
  titleHint: string;
}

/**
 * Parses `?view=chat&threadId=...&title=...` query parameters for detached pop-out chat windows.
 * Returns `null` for the main window or notification toast window.
 */
export function parsePopoutWindowParams(search: string): PopoutWindowParams | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  if (params.get("view") !== "chat") return null;
  const threadId = (params.get("threadId") ?? "").trim();
  if (!threadId) return null;
  const titleHint = (params.get("title") ?? "").trim();
  return { threadId, titleHint };
}

/**
 * Formats the OS window title for a detached pop-out chat window.
 */
export function formatPopoutWindowTitle(title: string, unreadCount: number): string {
  const cleanTitle = title.trim() || "Teza";
  const base = cleanTitle === "Teza" ? "Teza" : `${cleanTitle} — Teza`;
  return unreadCount > 0 ? `(${unreadCount}) ${base}` : base;
}

/**
 * Safely merges a single thread's draft into the persisted drafts JSON map without
 * overwriting drafts typed concurrently in other open chat windows.
 */
export function mergeSingleThreadDraft(
  existingRawJson: string | null,
  threadId: string,
  draftText: string,
  maxEntries: number = 80,
): string {
  let map: Record<string, string> = {};
  if (existingRawJson) {
    try {
      const parsed = JSON.parse(existingRawJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === "string") {
            map[k] = v;
          }
        }
      }
    } catch {
      map = {};
    }
  }
  if (draftText.trim().length > 0) {
    // Delete & re-insert so updated entry stays at the tail when trimming to maxEntries
    delete map[threadId];
    map[threadId] = draftText;
  } else {
    delete map[threadId];
  }
  const entries = Object.entries(map).slice(-Math.max(1, maxEntries));
  return JSON.stringify(Object.fromEntries(entries));
}
