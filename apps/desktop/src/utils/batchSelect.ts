import type { BatchSaveFileItemInput, MessageDto } from "../types.ts";
import { isStickerMsgType } from "./blockedStickers.ts";
import {
  isDataUrl,
  isExplicitFileMessageType,
  isExternalLinkMessage,
  isExternalWebPageUrl,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
} from "./mediaCache.ts";
import { isDoodleMessageType, isSpecialCardAttachmentName } from "./specialCards.ts";

function isDownloadableMediaMessage(msg: MessageDto, normalizedUrl: string): boolean {
  if (!normalizedUrl) return false;
  if (msg.is_recalled) return false;
  if (isSpecialCardAttachmentName(msg.attachment_name)) return false;
  if ((msg.attachment_name ?? "").startsWith("teza-")) return false;
  if (isStickerMsgType(msg.msg_type)) return false;
  if (isExternalLinkMessage(msg)) return false;
  if (isExternalWebPageUrl(normalizedUrl)) return false;

  // Rust `save_remote_files_batch` supports `http(s)://`, `teza-media`, and `data:` URLs (not raw `blob:` URLs).
  const hasValidUrl = isRemoteMediaUrl(normalizedUrl) || isDataUrl(normalizedUrl);
  if (!hasValidUrl) return false;

  const t = (msg.msg_type ?? "").trim().toLowerCase();
  if (
    t.includes("photo") ||
    t === "2" ||
    t === "11" ||
    t === "32" ||
    isDoodleMessageType(t) ||
    t.includes("gif") ||
    t === "7" ||
    t === "49" ||
    t.includes("video") ||
    t === "18" ||
    t === "44" ||
    t.includes("voice") ||
    t.includes("audio") ||
    t === "3" ||
    t === "31" ||
    isExplicitFileMessageType(t)
  ) {
    return true;
  }

  return false;
}

function defaultBatchFileName(msg: MessageDto, index: number): string {
  const existing = (msg.attachment_name ?? "").trim();
  if (existing && !existing.startsWith("teza-")) {
    return existing;
  }
  const t = (msg.msg_type ?? "").trim().toLowerCase();
  if (isDoodleMessageType(t)) return `doodle_${index + 1}.png`;
  if (t.includes("video") || t === "18" || t === "44") return `video_${index + 1}.mp4`;
  if (t.includes("voice") || t.includes("audio") || t === "3" || t === "31") {
    return `voice_${index + 1}.aac`;
  }
  if (t.includes("gif") || t === "7" || t === "49") return `animation_${index + 1}.gif`;
  if (t.includes("photo") || t === "2" || t === "11" || t === "32") {
    return `photo_${index + 1}.jpg`;
  }
  return `file_${index + 1}`;
}

/**
 * Collect downloadable media/file items (photos, videos, files, voice, doodles)
 * from selected chat messages for `bridge.saveRemoteFilesBatch`.
 */
export function collectDownloadableBatchItems(
  selectedMessages: ReadonlyArray<MessageDto>,
): BatchSaveFileItemInput[] {
  const items: BatchSaveFileItemInput[] = [];
  for (let i = 0; i < selectedMessages.length; i += 1) {
    const msg = selectedMessages[i];
    const url = normalizeMediaRequestUrl(msg.attachment_url);
    if (!isDownloadableMediaMessage(msg, url)) continue;
    items.push({
      url,
      file_name: defaultBatchFileName(msg, items.length),
      msg_id: msg.msg_id,
    });
  }
  return items;
}
