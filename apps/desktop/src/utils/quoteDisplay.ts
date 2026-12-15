import type { MessageDto, QuoteRef } from "../types.ts";
import { formatTezaAppPreview } from "./tezaAppMessage.ts";

export type QuoteDisplayKind =
  | "file"
  | "photo"
  | "video"
  | "voice"
  | "sticker"
  | "gif"
  | "link"
  | "text";

export interface ReplyPreviewDescriptor {
  kind: QuoteDisplayKind;
  text: string;
  caption: string | null;
  fileName: string | null;
  thumbUrl: string | null;
}

export interface QuoteDisplayDescriptor {
  kind: QuoteDisplayKind;
  primaryText: string;
  tooltipText: string;
  thumbUrl: string | null;
}

const GENERIC_PLACEHOLDERS = new Set([
  "",
  "[tin nhắn đính kèm]",
  "[tệp đính kèm]",
  "[tập tin]",
  "[tệp]",
  "[hình ảnh / tệp đính kèm]",
  "[đính kèm]",
  "[attachment]",
  "[file]",
  "[파일]",
  "[첨부파일]",
]);

const MEDIA_TYPE_PLACEHOLDERS = new Set([
  ...GENERIC_PLACEHOLDERS,
  "[hình ảnh]",
  "[ảnh]",
  "[photo]",
  "[image]",
  "[사진]",
  "[video]",
  "[đoạn phim]",
  "[동영상]",
  "[ảnh gif]",
  "[gif]",
  "[nhãn dán]",
  "[sticker]",
  "[스티커]",
  "[hình vẽ]",
  "[doodle]",
  "[tin nhắn thoại]",
  "[voice]",
  "[voice message]",
  "[음성 메시지]",
  "[danh thiếp]",
  "[vị trí]",
  "[liên kết]",
  "[tin nhắn]",
]);

const FILE_SNIPPET_PREFIXES = [
  "[Tập tin] ",
  "[tập tin] ",
  "[File] ",
  "[file] ",
  "[Tệp] ",
  "[tệp] ",
  "[파일] ",
];

export function isGenericAttachmentPlaceholder(raw: string | null | undefined): boolean {
  return GENERIC_PLACEHOLDERS.has((raw || "").trim().toLowerCase());
}

export function isMediaTypePlaceholder(raw: string | null | undefined): boolean {
  return MEDIA_TYPE_PLACEHOLDERS.has((raw || "").trim().toLowerCase());
}

function looksLikeStickerCacheName(name: string): boolean {
  return /^sticker_\d+_\d+(?:[._-].*)?$/i.test(name.trim());
}

function looksLikeImageUrlOrName(value: string): boolean {
  const clean = value.trim().split(/[?#]/)[0] || "";
  return /\.(?:jpe?g|png|gif|webp|bmp|avif|jfif)$/i.test(clean);
}

function looksLikeVideoUrlOrName(value: string): boolean {
  const clean = value.trim().split(/[?#]/)[0] || "";
  return /\.(?:mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(clean);
}

export function sanitizeQuoteAttachmentName(
  raw: string | null | undefined,
  isSticker = false,
): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("teza-") ||
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    isSticker ||
    looksLikeStickerCacheName(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function localizedMediaLabel(kind: QuoteDisplayKind, lang: string): string {
  switch (kind) {
    case "photo":
      return lang === "en" ? "[Photo]" : lang === "ko" ? "[사진]" : "[Hình ảnh]";
    case "gif":
      return lang === "en" ? "[GIF]" : lang === "ko" ? "[GIF]" : "[Ảnh GIF]";
    case "video":
      return lang === "en" ? "[Video]" : lang === "ko" ? "[동영상]" : "[Video]";
    case "voice":
      return lang === "en"
        ? "[Voice message]"
        : lang === "ko"
          ? "[음성 메시지]"
          : "[Tin nhắn thoại]";
    case "sticker":
      return lang === "en" ? "[Sticker]" : lang === "ko" ? "[스티커]" : "[Nhãn dán]";
    case "link":
      return lang === "en" ? "[Link]" : lang === "ko" ? "[링크]" : "[Liên kết]";
    case "file":
      return lang === "en" ? "[File]" : lang === "ko" ? "[파일]" : "[Tập tin]";
    default:
      return lang === "en" ? "[Attachment]" : lang === "ko" ? "[첨부파일]" : "[Tin nhắn đính kèm]";
  }
}

function classifyMsgType(
  rawMsgType: string | null | undefined,
  rawAttUrl?: string | null,
  rawAttName?: string | null,
): QuoteDisplayKind {
  const mt = (rawMsgType || "").trim().toLowerCase();
  const attUrl = (rawAttUrl || "").trim();
  const attName = (rawAttName || "").trim();

  if (mt.includes("sticker") || mt === "4" || mt === "13" || mt === "35" || mt === "36") {
    return "sticker";
  }
  if (mt.includes("video") || mt === "18" || mt === "44") {
    return "video";
  }
  if (mt.includes("voice") || mt.includes("audio") || mt === "3" || mt === "31") {
    return "voice";
  }
  if (mt.includes("gif") || mt === "7" || mt === "49") {
    return "gif";
  }
  if (
    mt.includes("file") ||
    mt === "19" ||
    mt === "22" ||
    mt === "46"
  ) {
    return "file";
  }
  if (
    mt.includes("photo") ||
    mt.includes("image") ||
    mt.includes("doodle") ||
    mt === "2" ||
    mt === "5" ||
    mt === "11" ||
    mt === "32" ||
    mt === "37"
  ) {
    return "photo";
  }
  if (mt.includes("link") || mt === "40") {
    return "link";
  }
  if (
    mt === "chat.poll" ||
    mt === "chat.reminder" ||
    mt === "chat.card" ||
    mt === "chat.contact" ||
    mt === "chat.recommended" ||
    mt === "chat.location" ||
    mt === "chat.location.new" ||
    mt === "chat.call" ||
    mt === "chat.ecard"
  ) {
    return "text";
  }

  // Fallback inference when msg_type is generic/empty
  if (attUrl && looksLikeVideoUrlOrName(attUrl)) {
    return "video";
  }
  if (attUrl && looksLikeImageUrlOrName(attUrl) && !sanitizeQuoteAttachmentName(attName, false)) {
    return "photo";
  }
  if (sanitizeQuoteAttachmentName(attName, false)) {
    if (attUrl && looksLikeImageUrlOrName(attUrl) && looksLikeImageUrlOrName(attName)) {
      return "photo";
    }
    return "file";
  }
  if (attUrl && looksLikeImageUrlOrName(attUrl)) {
    return "photo";
  }
  return "text";
}

function stripFilenamePrefix(text: string, fileName: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === fileName.toLowerCase()) return null;
  for (const prefix of FILE_SNIPPET_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).trim();
      if (!rest) return null;
      if (rest.toLowerCase() === fileName.toLowerCase()) return null;
      if (rest.toLowerCase().startsWith(fileName.toLowerCase())) {
        const afterName = rest.slice(fileName.length).trimStart();
        if (afterName.startsWith("·")) {
          const cap = afterName.slice(1).trim();
          return cap || null;
        }
      }
      return rest;
    }
  }
  return trimmed;
}

function extractFilenameFromPrefixedSnippet(snippet: string): string | null {
  const trimmed = snippet.trim();
  for (const prefix of FILE_SNIPPET_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      const rest = trimmed.slice(prefix.length).trim();
      if (rest && !isMediaTypePlaceholder(rest)) {
        return rest;
      }
    }
  }
  return null;
}

export function describeReplyPreview(msg: MessageDto, lang: string): ReplyPreviewDescriptor {
  const formattedText = formatTezaAppPreview(msg.text).trim();
  const kind = classifyMsgType(msg.msg_type, msg.attachment_url, msg.attachment_name);
  const rawThumb = (msg.thumb_url || "").trim();
  const rawAtt = (msg.attachment_url || "").trim();
  const fileName =
    kind === "file" ? sanitizeQuoteAttachmentName(msg.attachment_name, false) : null;

  const thumbUrl =
    kind === "photo" || kind === "gif"
      ? rawThumb || (rawAtt && !looksLikeVideoUrlOrName(rawAtt) ? rawAtt : null)
      : kind === "video"
        ? rawThumb || null
        : null;

  let caption: string | null = null;
  if (formattedText && !isMediaTypePlaceholder(formattedText)) {
    caption = fileName ? stripFilenamePrefix(formattedText, fileName) : formattedText;
  }

  if (kind === "file") {
    if (fileName) {
      return {
        kind: "file",
        text: caption ? `${fileName} · ${caption}` : fileName,
        caption,
        fileName,
        thumbUrl: null,
      };
    }
    if (caption) {
      const stripped = extractFilenameFromPrefixedSnippet(caption);
      return {
        kind: "file",
        text: stripped || caption,
        caption: stripped ? null : caption,
        fileName: stripped,
        thumbUrl: null,
      };
    }
    return {
      kind: "file",
      text: localizedMediaLabel("file", lang),
      caption: null,
      fileName: null,
      thumbUrl: null,
    };
  }

  if (kind === "photo" || kind === "gif" || kind === "video" || kind === "voice" || kind === "sticker") {
    return {
      kind,
      text: caption || localizedMediaLabel(kind, lang),
      caption,
      fileName: null,
      thumbUrl,
    };
  }

  if (formattedText && !isGenericAttachmentPlaceholder(formattedText)) {
    return {
      kind: kind === "link" ? "link" : "text",
      text: formattedText,
      caption: formattedText,
      fileName: null,
      thumbUrl: null,
    };
  }

  const fallbackName = sanitizeQuoteAttachmentName(msg.attachment_name, false);
  if (fallbackName) {
    return {
      kind: "file",
      text: fallbackName,
      caption: null,
      fileName: fallbackName,
      thumbUrl: null,
    };
  }

  return {
    kind: "file",
    text: localizedMediaLabel("file", lang),
    caption: null,
    fileName: null,
    thumbUrl: null,
  };
}

export function buildOptimisticQuoteRef(quoted: MessageDto, lang: string): QuoteRef {
  const preview = describeReplyPreview(quoted, lang);
  const snippet =
    preview.kind === "file" && preview.fileName
      ? preview.caption
        ? `[Tập tin] ${preview.fileName} · ${preview.caption}`
        : `[Tập tin] ${preview.fileName}`
      : preview.text;

  const mt = (quoted.msg_type || "").trim();
  const storedMt =
    preview.kind === "file"
      ? "share.file"
      : mt && mt.toLowerCase() !== "chat.text" && mt.toLowerCase() !== "webchat"
        ? mt
        : preview.kind === "photo"
          ? "chat.photo"
          : preview.kind === "video"
            ? "chat.video.msg"
            : preview.kind === "gif"
              ? "chat.gif"
              : preview.kind === "voice"
                ? "chat.voice"
                : preview.kind === "sticker"
                  ? "chat.sticker"
                  : null;

  return {
    msg_id: quoted.msg_id,
    sender_name: quoted.sender_name,
    snippet,
    ...(storedMt ? { msg_type: storedMt } : {}),
    ...(preview.fileName ? { attachment_name: preview.fileName } : {}),
    ...(preview.thumbUrl ? { thumb_url: preview.thumbUrl } : {}),
  };
}

export function resolveQuoteDisplay(
  quote: QuoteRef,
  originalMsg: MessageDto | null | undefined,
  lang: string,
): QuoteDisplayDescriptor {
  const usableOriginal = originalMsg && !originalMsg.is_recalled ? originalMsg : null;
  const origPreview = usableOriginal ? describeReplyPreview(usableOriginal, lang) : null;

  const formattedSnippet = formatTezaAppPreview(quote.snippet).trim();
  const snippetIsGeneric = isGenericAttachmentPlaceholder(formattedSnippet);
  const snippetIsMediaPlaceholder = isMediaTypePlaceholder(formattedSnippet);
  const prefixedFileDisplay = extractFilenameFromPrefixedSnippet(formattedSnippet);

  const quoteAttName = sanitizeQuoteAttachmentName(
    quote.attachment_name,
    (quote.msg_type || "").toLowerCase().includes("sticker"),
  );
  let kind = classifyMsgType(quote.msg_type, quote.thumb_url, quoteAttName);
  if (kind === "text" && prefixedFileDisplay) {
    kind = "file";
  }
  if (kind === "text" && origPreview && origPreview.kind !== "text") {
    kind = origPreview.kind;
  }

  const fileName =
    kind === "file" ? quoteAttName || origPreview?.fileName || null : null;
  const thumbUrl =
    kind === "photo" || kind === "gif" || kind === "video"
      ? (quote.thumb_url || "").trim() || origPreview?.thumbUrl || null
      : null;

  if (kind === "file") {
    if (fileName) {
      const caption =
        !snippetIsMediaPlaceholder && formattedSnippet
          ? stripFilenamePrefix(formattedSnippet, fileName)
          : origPreview?.caption || null;
      const primary = caption ? `${fileName} · ${caption}` : fileName;
      return {
        kind: "file",
        primaryText: primary,
        tooltipText: primary,
        thumbUrl: null,
      };
    }
    if (prefixedFileDisplay) {
      return {
        kind: "file",
        primaryText: prefixedFileDisplay,
        tooltipText: prefixedFileDisplay,
        thumbUrl: null,
      };
    }
    if (origPreview && origPreview.text && !isGenericAttachmentPlaceholder(origPreview.text)) {
      return {
        kind: "file",
        primaryText: origPreview.text,
        tooltipText: origPreview.text,
        thumbUrl: null,
      };
    }
    const fallback = !snippetIsGeneric && formattedSnippet
      ? formattedSnippet
      : localizedMediaLabel("file", lang);
    return {
      kind: "file",
      primaryText: fallback,
      tooltipText: fallback,
      thumbUrl: null,
    };
  }

  if (kind === "photo" || kind === "gif" || kind === "video" || kind === "voice" || kind === "sticker") {
    const caption =
      !snippetIsMediaPlaceholder && formattedSnippet
        ? formattedSnippet
        : origPreview?.caption || null;
    const primary = caption || localizedMediaLabel(kind, lang);
    return {
      kind,
      primaryText: primary,
      tooltipText: primary,
      thumbUrl,
    };
  }

  if (snippetIsGeneric && origPreview && origPreview.text) {
    return {
      kind: origPreview.kind,
      primaryText: origPreview.text,
      tooltipText: origPreview.text,
      thumbUrl: origPreview.thumbUrl,
    };
  }

  const primary = formattedSnippet || localizedMediaLabel("text", lang);
  return {
    kind: "text",
    primaryText: primary,
    tooltipText: primary,
    thumbUrl: null,
  };
}
