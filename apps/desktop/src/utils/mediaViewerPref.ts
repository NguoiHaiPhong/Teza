export const MEDIA_VIEWER_STANDALONE_STORAGE_KEY = "teza.mediaViewerStandalone.v1";

export interface StandaloneStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StandaloneLightboxItem {
  url: string;
  title: string;
  kind?: "image" | "video";
  thumbUrl?: string;
  previewOnly?: boolean;
  threadId?: string;
  msgId?: string;
  initialTime?: number;
}

function getDefaultStorage(): StandaloneStorageLike | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
  }
  return null;
}

export function loadMediaViewerStandalone(
  storage: Pick<StandaloneStorageLike, "getItem"> | null = getDefaultStorage(),
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(MEDIA_VIEWER_STANDALONE_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function saveMediaViewerStandalone(
  enabled: boolean,
  storage: Pick<StandaloneStorageLike, "setItem"> | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(MEDIA_VIEWER_STANDALONE_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
  }
}

export function isTransferableMediaViewerUrl(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return false;
  const lower = raw.trim().toLowerCase();
  return (
    lower.startsWith("teza-media://") ||
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("data:image/")
  );
}

export function isBlobUrlString(raw: string | null | undefined): boolean {
  return typeof raw === "string" && raw.trim().toLowerCase().startsWith("blob:");
}

export async function prepareItemsForStandaloneViewer(
  items: StandaloneLightboxItem[],
  activeIndex: number,
  convertBlobImage?: (blobUrl: string) => Promise<string | null>,
): Promise<{ items: StandaloneLightboxItem[]; activeIndex: number } | null> {
  if (!Array.isArray(items) || items.length === 0) return null;
  const clampedActive = Math.max(0, Math.min(activeIndex, items.length - 1));
  const out: StandaloneLightboxItem[] = [];
  let mappedActive = -1;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const isActive = i === clampedActive;
    let url = item.url;
    if (isBlobUrlString(url)) {
      if (item.kind === "video" || !convertBlobImage) {
        if (isActive) return null;
        continue;
      }
      const dataUrl = await convertBlobImage(url).catch(() => null);
      if (!dataUrl || !isTransferableMediaViewerUrl(dataUrl)) {
        if (isActive) return null;
        continue;
      }
      url = dataUrl;
    } else if (!isTransferableMediaViewerUrl(url)) {
      if (isActive) return null;
      continue;
    }

    const thumbUrl =
      item.thumbUrl && isTransferableMediaViewerUrl(item.thumbUrl)
        ? item.thumbUrl
        : undefined;

    if (isActive) {
      mappedActive = out.length;
    }
    out.push({
      url,
      title: item.title,
      kind: item.kind,
      thumbUrl,
      ...(item.previewOnly ? { previewOnly: true } : {}),
      threadId: item.threadId,
      msgId: item.msgId,
      initialTime: item.initialTime,
    });
  }

  if (out.length === 0 || mappedActive < 0) return null;
  return { items: out, activeIndex: mappedActive };
}
