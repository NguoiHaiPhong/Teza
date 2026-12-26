import type {
  ChatFolderDto,
  MessageDto,
  NotifyPreviewMode,
  ThreadDto,
  TtsConfigDto,
} from "../types.ts";
import type { UiLanguage } from "../i18n/types.ts";
import { isMessageMentioningMe, isThreadCurrentlyMuted } from "./notifyPrefs.ts";

/**
 * Clean markdown, code fences, raw URLs, HTML tags, and decorative symbols so TTS reads naturally.
 */
export function sanitizeTextForSpeech(
  raw: string,
  maxChars = 1200,
  lang: UiLanguage = "vi",
): string {
  if (!raw) return "";
  const urlPlaceholder =
    lang === "en" ? "a link" : lang === "ko" ? "링크" : "một đường dẫn";

  let text = raw
    // Drop fenced code blocks entirely (spoken code is awful)
    .replace(/```[\s\S]*?```/g, " ")
    // Replace markdown links [label](url) with just label
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    // Replace bare URLs with a short spoken placeholder
    .replace(/\bhttps?:\/\/[^\s<>()]+/gi, ` ${urlPlaceholder} `)
    // Strip inline code backticks while preserving inner words
    .replace(/`([^`]+)`/g, "$1")
    // Strip markdown heading markers, blockquotes, list bullets, bold/italic markers
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~]+/g, "")
    // Strip markdown table separators like |---|---|
    .replace(/\|[-:\s|]+\|/g, " ")
    .replace(/\|/g, ", ")
    // Strip VieNeu control tokens
    .replace(/<\||\|>/g, " ")
    // Strip standalone emoji/pictograph clusters while keeping Vietnamese/Latin/Hangul/numbers/punctuation
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0E}\u{FE0F}]/gu, " ")
    // Collapse repeated punctuation like "!!!!" -> "!"
    .replace(/([!?.,])\1{2,}/g, "$1")
    // Normalize newlines into gentle pauses
    .replace(/\r?\n+/g, ". ")
    .replace(/\s+/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();

  if (!text) return "";
  const cap = Math.max(40, Math.floor(maxChars));
  if (text.length <= cap) return text;

  const sliced = text.slice(0, cap);
  // Prefer ending at sentence punctuation or whitespace boundary
  const lastPunct = Math.max(
    sliced.lastIndexOf(". "),
    sliced.lastIndexOf("! "),
    sliced.lastIndexOf("? "),
  );
  if (lastPunct >= Math.floor(cap * 0.55)) {
    return sliced.slice(0, lastPunct + 1).trim();
  }
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace >= Math.floor(cap * 0.6)) {
    return `${sliced.slice(0, lastSpace).trim()}…`;
  }
  return `${sliced.trim()}…`;
}

function describeNonTextAttachment(msg: MessageDto, lang: UiLanguage): string {
  const mt = (msg.msg_type || "").toLowerCase();
  if (mt.includes("photo") || mt.includes("image")) {
    return lang === "en" ? "sent a photo" : lang === "ko" ? "사진을 보냈습니다" : "gửi một hình ảnh";
  }
  if (mt.includes("gif")) {
    return lang === "en" ? "sent a GIF" : lang === "ko" ? "GIF를 보냈습니다" : "gửi một ảnh động";
  }
  if (mt.includes("sticker")) {
    return lang === "en" ? "sent a sticker" : lang === "ko" ? "스티커를 보냈습니다" : "gửi một nhãn dán";
  }
  if (mt.includes("voice") || mt.includes("audio")) {
    return lang === "en"
      ? "sent a voice message"
      : lang === "ko"
        ? "음성 메시지를 보냈습니다"
        : "gửi một tin nhắn thoại";
  }
  if (mt.includes("video")) {
    return lang === "en" ? "sent a video" : lang === "ko" ? "동영상을 보냈습니다" : "gửi một video";
  }
  if (mt.includes("file") || msg.attachment_name) {
    return lang === "en" ? "sent a file" : lang === "ko" ? "파일을 보냈습니다" : "gửi một tệp tin";
  }
  return lang === "en"
    ? "sent a new message"
    : lang === "ko"
      ? "새 메시지를 보냈습니다"
      : "gửi một tin nhắn mới";
}

export function formatNotificationForSpeech(params: {
  msg: MessageDto;
  thread?: ThreadDto;
  previewMode: NotifyPreviewMode;
  locked: boolean;
  maxChars: number;
  lang?: UiLanguage;
}): string {
  const { msg, thread, previewMode, locked, maxChars, lang = "vi" } = params;
  const effectivePreview: NotifyPreviewMode = locked ? "hidden" : previewMode;

  if (effectivePreview === "hidden") {
    return lang === "en"
      ? "You have a new message."
      : lang === "ko"
        ? "새 메시지가 도착했습니다."
        : "Bạn có tin nhắn mới.";
  }

  const sender = (msg.sender_name || thread?.title || "").trim() || (lang === "en" ? "Someone" : lang === "ko" ? "상대방" : "Ai đó");
  const isGroup = thread?.kind === "group";
  const groupName = isGroup ? (thread?.title || "").trim() : "";

  if (effectivePreview === "sender_only") {
    if (isGroup && groupName) {
      return lang === "en"
        ? `New message in ${groupName} from ${sender}.`
        : lang === "ko"
          ? `${groupName} 그룹에서 ${sender}님의 새 메시지입니다.`
          : `Nhóm ${groupName} có tin nhắn mới từ ${sender}.`;
    }
    return lang === "en"
      ? `New message from ${sender}.`
      : lang === "ko"
        ? `${sender}님의 새 메시지입니다.`
        : `Bạn có tin nhắn mới từ ${sender}.`;
  }

  const spokenBody = sanitizeTextForSpeech(msg.text || "", maxChars, lang);
  if (!spokenBody) {
    const action = describeNonTextAttachment(msg, lang);
    if (isGroup && groupName) {
      return lang === "en"
        ? `In ${groupName}, ${sender} ${action}.`
        : lang === "ko"
          ? `${groupName} 그룹에서 ${sender}님이 ${action}.`
          : `Nhóm ${groupName}, ${sender} ${action}.`;
    }
    return lang === "en"
      ? `${sender} ${action}.`
      : lang === "ko"
        ? `${sender}님이 ${action}.`
        : `${sender} ${action}.`;
  }

  if (isGroup && groupName) {
    return lang === "en"
      ? `In ${groupName}, ${sender} says: ${spokenBody}`
      : lang === "ko"
        ? `${groupName} 그룹에서 ${sender}님: ${spokenBody}`
        : `Nhóm ${groupName}, ${sender} nhắn: ${spokenBody}`;
  }
  return lang === "en"
    ? `${sender} says: ${spokenBody}`
    : lang === "ko"
      ? `${sender}님: ${spokenBody}`
      : `${sender} nhắn: ${spokenBody}`;
}

export function shouldSpeakIncomingNotification(params: {
  ttsConfig: TtsConfigDto;
  msg: MessageDto;
  thread?: ThreadDto;
  folders: readonly ChatFolderDto[];
  isActiveThread: boolean;
  windowFocused: boolean;
  isInActiveCall: boolean;
  locked: boolean;
  myUid: string;
  myName: string;
  nowMs?: number;
}): boolean {
  const {
    ttsConfig,
    msg,
    thread,
    folders,
    isActiveThread,
    windowFocused,
    isInActiveCall,
    locked,
    myUid,
    myName,
    nowMs,
  } = params;

  if (!ttsConfig.notify_read_enabled) return false;
  if (isInActiveCall) return false;
  if (msg.is_outgoing || msg.is_recalled) return false;
  if (thread?.kind === "cloud" || thread?.is_hidden) return false;
  if (isActiveThread && windowFocused) return false;
  // When locked, only allow speaking if user didn't want total silence; still safe since text becomes generic
  void locked;

  const isMention = isMessageMentioningMe(msg, myUid, myName, {
    allowAll: thread?.kind === "group",
  });
  const isUrgent = (msg.urgency ?? 0) >= 1;

  if (isThreadCurrentlyMuted(thread, nowMs) && !isMention && !isUrgent) {
    return false;
  }

  switch (ttsConfig.notify_read_scope) {
    case "all":
      return true;
    case "direct_only":
      return (thread?.kind ?? "direct") === "direct" || isMention || isUrgent;
    case "mentions_and_urgent":
      return (thread?.kind ?? "direct") === "direct" || isMention || isUrgent;
    case "selected_folders": {
      if (isUrgent || isMention) return true;
      const selected = new Set(ttsConfig.notify_read_folder_ids);
      if (selected.size === 0 || !thread) return false;
      for (const folder of folders) {
        if (!selected.has(folder.id)) continue;
        if (folder.thread_ids.includes(thread.id)) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

export interface BurstTrackerEntry {
  threadId: string;
  count: number;
  lastTs: number;
}

/**
 * Track rapid incoming messages from the same thread within `windowMs`.
 * Returns `null` if this message should be spoken normally, or a summary sentence
 * when 3+ messages arrive rapidly to prevent notification audio spam.
 */
export function evaluateNotificationBurst(
  tracker: Map<string, BurstTrackerEntry>,
  threadId: string,
  threadTitle: string,
  nowMs: number,
  windowMs = 4500,
  lang: UiLanguage = "vi",
): { mode: "speak_single" } | { mode: "skip_burst" } | { mode: "speak_summary"; text: string } {
  const prev = tracker.get(threadId);
  if (!prev || nowMs - prev.lastTs > windowMs) {
    tracker.set(threadId, { threadId, count: 1, lastTs: nowMs });
    return { mode: "speak_single" };
  }
  const nextCount = prev.count + 1;
  tracker.set(threadId, { threadId, count: nextCount, lastTs: nowMs });
  if (nextCount === 2) {
    return { mode: "speak_single" };
  }
  if (nextCount === 3) {
    const label = threadTitle.trim() || (lang === "en" ? "this chat" : lang === "ko" ? "이 대화" : "cuộc trò chuyện này");
    const text =
      lang === "en"
        ? `Multiple new messages in ${label}.`
        : lang === "ko"
          ? `${label}에 여러 개의 새 메시지가 도착했습니다.`
          : `${label} có nhiều tin nhắn mới liên tiếp.`;
    return { mode: "speak_summary", text };
  }
  return { mode: "skip_burst" };
}
