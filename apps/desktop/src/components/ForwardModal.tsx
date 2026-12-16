import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  FileText,
  Forward,
  Image as ImageIcon,
  Loader2,
  Mic,
  Search,
  Smile,
  Video,
  X,
} from "lucide-react";
import { useI18n, type TranslationKey, type UiLanguage } from "../i18n";
import type { MessageDto, PendingAttachment, ThreadDto } from "../types";
import { isExternalLinkMessageType } from "../utils/mediaCache";
import { CALL_PREFIX, POLL_PREFIX, REMINDER_PREFIX } from "../utils/richMessage";
import { filterThreadsBySearchQuery, isImeComposingEvent } from "../utils/searchNormalize";
import { getDisplayBodyText } from "../utils/threadState";
import { ThreadAvatar } from "./ThreadAvatar";

export interface ForwardCaptureAttachment {
  attachment: PendingAttachment;
  width?: number | null;
  height?: number | null;
}

interface Props {
  messages: MessageDto[];
  captureAttachment?: ForwardCaptureAttachment | null;
  threads: ThreadDto[];
  isLocked?: boolean;
  onClose: () => void;
  onForwardTo: (targetThreadIds: string[], messages: MessageDto[]) => Promise<boolean>;
  onSendAttachmentTo?: (
    targetThreadIds: string[],
    attachment: PendingAttachment,
    caption: string,
  ) => Promise<boolean>;
}

type ForwardMediaKind = "image" | "gif" | "video" | "voice" | "file" | "sticker" | "text";

interface ForwardMessagePreview {
  kind: ForwardMediaKind;
  label: string;
  detail: string;
}

function stripMediaPlaceholder(text: string): string {
  const trimmed = text.trim();
  if (
    trimmed === "[Hình ảnh]" ||
    trimmed === "[GIF]" ||
    trimmed === "[Video]" ||
    trimmed === "[Tin nhắn thoại]" ||
    trimmed === "[Tập tin]" ||
    trimmed === "[Nhãn dán]"
  ) {
    return "";
  }
  return trimmed;
}

function describeForwardMessagePreview(
  msg: MessageDto,
  lang: UiLanguage,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): ForwardMessagePreview {
  const mt = (msg.msg_type || "").trim().toLowerCase();
  const url = (msg.attachment_url || "").trim();
  const rawAttName = (msg.attachment_name || "").trim();
  const isInternalRichMeta =
    rawAttName.startsWith(POLL_PREFIX) ||
    rawAttName.startsWith(REMINDER_PREFIX) ||
    rawAttName.startsWith(CALL_PREFIX);
  const attName = isInternalRichMeta ? "" : stripMediaPlaceholder(rawAttName);
  const bodyCaption = stripMediaPlaceholder(getDisplayBodyText(msg));

  const isSticker =
    mt.includes("sticker") || mt === "4" || mt === "13" || mt === "35" || mt === "36";
  if (isSticker) {
    return {
      kind: "sticker",
      label: t("stickerAlt"),
      detail: bodyCaption,
    };
  }

  const isGif =
    mt.includes("gif") ||
    mt === "7" ||
    mt === "49" ||
    /\.gif(?:$|[?#])/i.test(url) ||
    /\.gif$/i.test(attName);
  if (isGif) {
    return {
      kind: "gif",
      label: "GIF",
      detail: bodyCaption || attName,
    };
  }

  const isPhoto =
    mt.includes("photo") ||
    mt === "2" ||
    mt === "11" ||
    mt === "32" ||
    mt.includes("doodle") ||
    mt === "5" ||
    mt === "37" ||
    mt.includes("image") ||
    /^data:image\//i.test(url);
  if (isPhoto) {
    return {
      kind: "image",
      label: t("photoAlt"),
      detail: bodyCaption || attName,
    };
  }

  const isVideo =
    mt.includes("video") || mt === "18" || mt === "44" || /^data:video\//i.test(url);
  if (isVideo) {
    const detail =
      attName && bodyCaption && attName.toLowerCase() !== bodyCaption.toLowerCase()
        ? `${attName} — ${bodyCaption}`
        : bodyCaption || attName;
    return {
      kind: "video",
      label: lang === "ko" ? "동영상" : "Video",
      detail,
    };
  }

  const isVoice =
    mt.includes("voice") || mt === "3" || mt === "31" || /^data:audio\//i.test(url);
  if (isVoice) {
    return {
      kind: "voice",
      label: lang === "en" ? "Voice message" : lang === "ko" ? "음성 메시지" : "Tin nhắn thoại",
      detail: bodyCaption || attName,
    };
  }

  const isExplicitText = mt === "chat.text" || mt === "text" || mt === "webchat";
  const isRichCard =
    isInternalRichMeta || mt.includes("poll") || mt.includes("reminder") || mt.includes("call");
  const isFile =
    mt.includes("file") ||
    mt === "19" ||
    mt === "share.file" ||
    (!isExplicitText && !isRichCard && !isExternalLinkMessageType(mt) && Boolean(url || attName));
  if (isFile) {
    const detail =
      attName && bodyCaption && attName.toLowerCase() !== bodyCaption.toLowerCase()
        ? `${attName} — ${bodyCaption}`
        : attName || bodyCaption;
    return {
      kind: "file",
      label: lang === "en" ? "File" : lang === "ko" ? "파일" : "Tập tin",
      detail,
    };
  }

  return {
    kind: "text",
    label: "",
    detail: bodyCaption || attName || (msg.text || "").trim() || t("msgFallbackLabel"),
  };
}

function renderForwardKindIcon(kind: ForwardMediaKind) {
  const cls = "h-3.5 w-3.5 shrink-0";
  const style = { color: "var(--accent)" };
  switch (kind) {
    case "image":
    case "gif":
      return <ImageIcon className={cls} style={style} />;
    case "video":
      return <Video className={cls} style={style} />;
    case "voice":
      return <Mic className={cls} style={style} />;
    case "file":
      return <FileText className={cls} style={style} />;
    case "sticker":
      return <Smile className={cls} style={style} />;
    default:
      return null;
  }
}

export function ForwardModal({
  messages,
  captureAttachment = null,
  threads,
  isLocked = false,
  onClose,
  onForwardTo,
  onSendAttachmentTo,
}: Props) {
  const { t, lang } = useI18n();
  const [query, setQuery] = useState("");
  const [captureCaption, setCaptureCaption] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const sendingRef = useRef(false);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  const isCaptureMode = Boolean(captureAttachment && onSendAttachmentTo);
  const active = messages.length > 0 || isCaptureMode;
  const busy = sendingId !== null;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const filtered = useMemo(
    () => filterThreadsBySearchQuery(threads, query, 40),
    [threads, query],
  );

  useEffect(() => {
    setActiveIndex((prev) =>
      filtered.length === 0 ? 0 : Math.min(prev, filtered.length - 1),
    );
  }, [filtered.length]);

  useEffect(() => {
    if (!active) {
      setQuery("");
      setCaptureCaption("");
      setSendingId(null);
      setSelectedIds([]);
      setActiveIndex(0);
      sendingRef.current = false;
      return;
    }
  }, [active]);

  const toggleTarget = (id: string) => {
    if (busy) return;
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const triggerForward = (targetIds: string[], labelKey: string) => {
    if (sendingRef.current || busy || targetIds.length === 0) return;
    sendingRef.current = true;
    setSendingId(labelKey);
    const task =
      captureAttachment && onSendAttachmentTo
        ? onSendAttachmentTo(targetIds, captureAttachment.attachment, captureCaption)
        : onForwardTo(targetIds, messages);
    void task
      .then((ok) => {
        if (ok) {
          onClose();
        }
      })
      .finally(() => {
        sendingRef.current = false;
        setSendingId(null);
      });
  };

  useEffect(() => {
    if (!active || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !sendingRef.current) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (busy || filtered.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => {
          const next = (prev + 1) % filtered.length;
          itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => {
          const next = (prev - 1 + filtered.length) % filtered.length;
          itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (selectedIds.length > 0) {
          triggerForward(selectedIds, "__multi__");
        } else {
          const target = filtered[activeIndex];
          if (target) {
            triggerForward([target.id], target.id);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    active,
    isLocked,
    busy,
    filtered,
    activeIndex,
    selectedIds,
    captureCaption,
    captureAttachment,
    onSendAttachmentTo,
    onForwardTo,
    messages,
    onClose,
  ]);

  if (!active) return null;

  const previewItems = messages.slice(0, 3).map((m) => ({
    id: m.msg_id,
    preview: describeForwardMessagePreview(m, lang, t),
  }));
  const remainingPreviewCount = Math.max(0, messages.length - previewItems.length);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-md flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{ background: "var(--bg-panel-solid)", border: "1px solid var(--border-subtle)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2 text-[15px] font-semibold">
            <Forward className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <span>
              {isCaptureMode
                ? t("captureForwardModalTitle")
                : messages.length > 1
                  ? t("forwardManyTitle", { count: messages.length })
                  : t("forwardOneTitle")}
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            title={t("close")}
            aria-label={t("close")}
            className="hover-menu rounded-lg p-1 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          </button>
        </div>

        <div className="px-4 pt-3">
          {isCaptureMode && captureAttachment ? (
            <div
              className="mb-3 space-y-2 rounded-xl p-2.5 text-[13px]"
              style={{ background: "var(--quote-bg)", color: "var(--text-secondary)" }}
            >
              <div className="flex items-center gap-3">
                {captureAttachment.attachment.previewUrl ? (
                  <img
                    src={captureAttachment.attachment.previewUrl}
                    alt={captureAttachment.attachment.fileName}
                    className="h-16 w-24 shrink-0 rounded-lg border object-contain bg-black/25"
                    style={{ borderColor: "var(--border-subtle)" }}
                  />
                ) : (
                  <div
                    className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg border"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <ImageIcon className="h-6 w-6 opacity-60" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                    {captureAttachment.attachment.fileName}
                  </div>
                  {captureAttachment.width && captureAttachment.height ? (
                    <div className="mt-0.5 text-xs">
                      {captureAttachment.width} × {captureAttachment.height} px
                    </div>
                  ) : null}
                </div>
              </div>
              <input
                type="text"
                disabled={busy}
                value={captureCaption}
                onChange={(e) => setCaptureCaption(e.target.value)}
                placeholder={t("captureForwardCaptionPlaceholder")}
                className="w-full rounded-lg border px-2.5 py-1.5 text-[13px] outline-none disabled:opacity-60"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          ) : (
            <div
              className="mb-3 space-y-1 rounded-xl px-3 py-2 text-[13px]"
              style={{ background: "var(--quote-bg)", color: "var(--text-secondary)" }}
            >
              <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
                {messages.length > 1
                  ? t("forwardSelectedPrefix", { count: messages.length })
                  : t("forwardContentPrefix")}
              </div>
              {previewItems.map(({ id, preview }) => (
                <div key={id} className="flex items-start gap-1.5">
                  {preview.kind !== "text" && (
                    <span className="mt-0.5 inline-flex shrink-0 items-center">
                      {renderForwardKindIcon(preview.kind)}
                    </span>
                  )}
                  <span className="line-clamp-1 min-w-0 break-words">
                    {preview.label && (
                      <span className="font-medium" style={{ color: "var(--text-primary)" }}>
                        {preview.label}
                      </span>
                    )}
                    {preview.label && preview.detail ? " · " : ""}
                    {preview.detail}
                  </span>
                </div>
              ))}
              {remainingPreviewCount > 0 && (
                <div className="text-[11.5px] font-medium" style={{ color: "var(--accent)" }}>
                  +{remainingPreviewCount}
                </div>
              )}
            </div>
          )}

          <div
            className="flex items-center gap-2 rounded-xl px-3 py-2"
            style={{ background: "var(--bg-surface)" }}
          >
            <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
            <input
              autoFocus
              disabled={busy}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              placeholder={t("forwardDestPlaceholder")}
              className="w-full bg-transparent text-[15px] outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />
          </div>
        </div>

        <div className="mt-2 flex-1 overflow-y-auto px-2 pb-3" aria-busy={busy}>
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
              {t("emptySearch")}
            </div>
          ) : (
            filtered.map((tItem, idx) => {
              const isSendingThis = sendingId === tItem.id || (sendingId === "__multi__" && selectedSet.has(tItem.id));
              const isChecked = selectedSet.has(tItem.id);
              const isFocused = idx === activeIndex;
              return (
                <div
                  key={tItem.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => toggleTarget(tItem.id)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left transition ${
                    busy && !isSendingThis ? "pointer-events-none opacity-45" : ""
                  }`}
                  style={{
                    background: isChecked
                      ? "var(--accent-soft)"
                      : isFocused
                        ? "var(--bg-hover)"
                        : "transparent",
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span
                      role="checkbox"
                      aria-checked={isChecked}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded border transition"
                      style={{
                        borderColor: isChecked ? "var(--accent)" : "var(--border-subtle)",
                        background: isChecked ? "var(--accent)" : "transparent",
                        color: "var(--text-on-accent)",
                      }}
                    >
                      {isChecked && <Check className="h-3 w-3" />}
                    </span>
                    <ThreadAvatar avatar={tItem.avatar} title={tItem.title} kind={tItem.kind} size="sm" />
                    <div className="min-w-0">
                      <div className="truncate text-[15px] font-medium">{tItem.title}</div>
                      <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        {tItem.kind === "group"
                          ? t("threadKindGroupShort")
                          : tItem.kind === "cloud"
                            ? t("folderCloud")
                            : t("threadKindDirectShort")}
                      </div>
                    </div>
                  </div>
                  {selectedIds.length === 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerForward([tItem.id], tItem.id);
                      }}
                      className="tf-btn inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[13px] font-semibold disabled:cursor-not-allowed"
                    >
                      {isSendingThis && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{isSendingThis ? t("sendingStatus") : t("sendBtn")}</span>
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {selectedIds.length > 0 && (
          <div
            className="flex items-center justify-between gap-2 border-t px-4 py-2.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelectedIds([])}
              className="hover-menu rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-45"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("clearAllStagedAttachments")} ({selectedIds.length})
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => triggerForward(selectedIds, "__multi__")}
              className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-[13.5px] font-semibold disabled:opacity-50"
            >
              {sendingId === "__multi__" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {sendingId === "__multi__"
                  ? t("sendingStatus")
                  : `${t("sendBtn")} (${selectedIds.length})`}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
