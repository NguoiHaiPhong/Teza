import type { MessageDto, PendingAttachment } from "../types.ts";
import { MAX_PHOTO_BYTES as MAX_OUTPUT_BYTES } from "./imageNormalize.ts";
import {
  buildTezaMediaUrl,
  getMediaProtocolToken,
  isBlobUrl,
  isRemoteMediaUrl,
  isTezaMediaUrl,
  normalizeMediaRequestUrl,
} from "./mediaCache.ts";

export const memeMenuLabel = { vi: "Tạo meme…", en: "Create meme…", ko: "밈 만들기…" };

export type MemeSelection = Readonly<{
  threadId: string;
  msgId: string;
} & ({ kind: "text"; text: string; rawText: string } | { kind: "photo"; url: string })>;

export type MemeDestination = Readonly<{
  accountUid: string;
  threadId: string;
  rootMsgId: string | null;
}>;

export type DraftAttachment = PendingAttachment & { readonly memeTarget?: MemeDestination };

const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const RASTER_DATA = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i;

function supportedPhoto(url: string): boolean {
  return (isRemoteMediaUrl(url) && !isTezaMediaUrl(url)) || isBlobUrl(url) || RASTER_DATA.test(url);
}

export function selectMemeSource(
  msg: MessageDto,
  kind: "text" | "photo",
  displayText = msg.text,
): MemeSelection | null {
  if (msg.is_recalled || msg.send_status || !msg.thread_id || !msg.msg_id) return null;
  const ids = { threadId: msg.thread_id, msgId: msg.msg_id };
  const url = normalizeMediaRequestUrl(msg.attachment_url);
  if (kind === "photo") return supportedPhoto(url) ? { ...ids, kind, url } : null;
  if (url || !displayText.trim() || !msg.text.trim() || !/^(?:chat\.text|webchat|text|1)$/i.test(msg.msg_type)) {
    return null;
  }
  return { ...ids, kind, text: displayText, rawText: msg.text };
}

export function matchesMemeSource(selection: MemeSelection, msg?: MessageDto): boolean {
  if (!msg || msg.thread_id !== selection.threadId || msg.msg_id !== selection.msgId) return false;
  const current = selectMemeSource(msg, selection.kind);
  return selection.kind === "text"
    ? current?.kind === "text" && current.rawText === selection.rawText
    : current?.kind === "photo" && current.url === selection.url;
}

export async function loadMemePhoto(
  source: Extract<MemeSelection, { kind: "photo" }>,
  signal: AbortSignal,
): Promise<Blob> {
  signal.throwIfAborted();
  let url = source.url;
  if (!supportedPhoto(url)) throw new Error("photo");
  if (isRemoteMediaUrl(url)) {
    const token = await getMediaProtocolToken();
    signal.throwIfAborted();
    if (!token) throw new Error("photo");
    url = buildTezaMediaUrl(url, "image", token, { threadId: source.threadId, msgId: source.msgId });
    if (!isTezaMediaUrl(url)) throw new Error("photo");
  } else if (url.length > 4 * Math.ceil(MAX_PHOTO_BYTES / 3) + 64) {
    throw new Error("meme-photo-size");
  }
  const response = await fetch(url, {
    signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
  });
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_PHOTO_BYTES) {
    await response.body?.cancel();
    throw new Error(response.ok ? "meme-photo-size" : "photo");
  }
  const blob = await response.blob();
  signal.throwIfAborted();
  if (blob.size > MAX_PHOTO_BYTES) throw new Error("meme-photo-size");
  if (!blob.size || !/^image\/(?:png|jpe?g|gif|webp|bmp)$/i.test(blob.type)) {
    throw new Error("photo");
  }
  return blob;
}

export function matchesMemeDestination(target: MemeDestination, current: MemeDestination): boolean {
  return Boolean(target.accountUid && target.threadId) &&
    target.accountUid === current.accountUid && target.threadId === current.threadId &&
    target.rootMsgId === current.rootMsgId;
}

export function matchesDraftReply(
  current: MemeDestination,
  replyTo: string | null,
  repliesByRoot?: Record<string, MessageDto[]>,
): boolean {
  if (current.rootMsgId === replyTo) return true;
  return Boolean(current.rootMsgId && replyTo && repliesByRoot?.[current.rootMsgId]?.some(
    (msg) => msg.msg_id === replyTo && msg.thread_id === current.threadId,
  ));
}

export async function assertMemeAccess(isCurrent: () => boolean, isLocked: () => Promise<boolean>) {
  if (!isCurrent() || await isLocked() || !isCurrent()) throw new DOMException("", "AbortError");
}

export function visibleDraftAttachments(items: DraftAttachment[], current: MemeDestination) {
  if (!items.some((item) => item.memeTarget)) return items;
  return items.filter(({ memeTarget }) => !memeTarget || matchesMemeDestination(memeTarget, current));
}

export function canEditDraftImage(att: DraftAttachment): boolean {
  return att.isImage && !att.memeTarget;
}

export function createMemeAttachment(file: File, target: MemeDestination): DraftAttachment {
  const ext = file.type === "image/gif" ? "gif" : file.type === "image/png" ? "png" : null;
  if (!ext || !file.size || file.size > MAX_OUTPUT_BYTES || !file.name.toLowerCase().endsWith(`.${ext}`)) {
    throw new Error("attachment");
  }
  return {
    kind: "raw",
    file,
    fileName: file.name,
    sizeBytes: file.size,
    isImage: true,
    skipNormalize: true,
    memeTarget: { ...target },
    previewUrl: URL.createObjectURL(file),
  };
}
