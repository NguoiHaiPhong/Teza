import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  CheckCheck,
  CheckSquare,
  CornerUpLeft,
  Download,
  Forward,
  Image as ImageIcon,
  Pin,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { MessageDto, ThreadKind } from "../types";
import {
  buildAlbumTileBorderRadius,
  computeAlbumMosaicLayout,
} from "../utils/albumLayout";
import { copyImageReliable } from "../utils/clipboard";
import {
  isBlobUrl,
  isDataImageUrl,
  isDataUrl,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
} from "../utils/mediaCache";
import {
  HOVER_REACTION_HIDE_DELAY_MS,
  HOVER_REACTION_SHOW_DELAY_MS,
  exceededHoverDwellThreshold,
  type PointLike,
} from "../utils/reactionPicker";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { getSenderNameColor, normalizeReactions } from "../utils/threadState";
import { DEFAULT_TIME_UNDOMSG_SECS } from "../utils/uploadLimits";
import { RelayImage } from "./RelayImage";
import { EmojiGlyph } from "./RetroEmoticon";
import { ThreadAvatar } from "./ThreadAvatar";

const ALBUM_HOVER_REACTIONS = ["❤️", "👍", "😂", "😮", "😢", "😡"] as const;

interface Props {
  messages: MessageDto[];
  threadKind: ThreadKind;
  groupedWithPrev: boolean;
  groupedWithNext: boolean;
  highlightedMsgId: string | null;
  isSeen?: boolean;
  senderAvatar?: string;
  selectMode?: boolean;
  selectedMsgIds?: ReadonlySet<string>;
  timeUndoMsgSecs?: number;
  onToggleSelect?: (msgId: string, shiftKey?: boolean) => void;
  onStartSelect?: (msgId: string) => void;
  onTogglePin?: (msg: MessageDto) => void;
  onReply: (msg: MessageDto) => void;
  onReact: (msg: MessageDto, emoji: string) => void;
  onRecall: (msg: MessageDto) => void;
  onDeleteLocal: (msg: MessageDto) => void;
  onOpenImage: (url: string, title: string, opts?: { threadId?: string; msgId?: string }) => void;
  onOpenProfile?: (userId: string) => void;
  onForward?: (msg: MessageDto) => void;
  onSaveFile?: (url: string, name: string, opts?: { threadId?: string; msgId?: string }) => void;
  onCopyError?: (err: unknown) => void;
}

function formatClock(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts > 1e12 ? ts : ts * 1000);
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

export const PhotoAlbumBubble = memo(function PhotoAlbumBubble({
  messages,
  threadKind,
  groupedWithPrev,
  groupedWithNext,
  highlightedMsgId,
  isSeen = false,
  senderAvatar,
  selectMode = false,
  selectedMsgIds,
  timeUndoMsgSecs = DEFAULT_TIME_UNDOMSG_SECS,
  onToggleSelect,
  onStartSelect,
  onTogglePin,
  onReply,
  onReact,
  onRecall,
  onDeleteLocal,
  onOpenImage,
  onOpenProfile,
  onForward,
  onSaveFile,
  onCopyError,
}: Props) {
  const { t } = useI18n();
  const [contextTarget, setContextTarget] = useState<{
    msg: MessageDto;
    url: string;
    x: number;
    y: number;
  } | null>(null);
  const [hoverActionsVisible, setHoverActionsVisible] = useState(false);
  const hoverShowTimerRef = useRef<number | null>(null);
  const hoverHideTimerRef = useRef<number | null>(null);
  const hoverOriginRef = useRef<PointLike | null>(null);
  const hoverVisibleRef = useRef(false);
  hoverVisibleRef.current = hoverActionsVisible;

  const first = messages[0];
  const last = messages[messages.length - 1];
  const isOutgoing = first.is_outgoing;

  const layout = useMemo(() => computeAlbumMosaicLayout(messages.length), [messages.length]);

  const anyHighlighted = useMemo(
    () => Boolean(highlightedMsgId && messages.some((m) => m.msg_id === highlightedMsgId)),
    [highlightedMsgId, messages],
  );

  const selectedCount = useMemo(() => {
    if (!selectedMsgIds) return 0;
    let count = 0;
    for (const m of messages) {
      if (selectedMsgIds.has(m.msg_id)) count += 1;
    }
    return count;
  }, [messages, selectedMsgIds]);

  const aggregatedReactions = useMemo(() => {
    const byEmoji = new Map<string, { emoji: string; count: number; me: boolean; targetMsg: MessageDto }>();
    for (const m of messages) {
      for (const r of normalizeReactions(m.reactions)) {
        const prev = byEmoji.get(r.emoji);
        if (prev) {
          prev.count += r.count;
          if (r.me) {
            prev.me = true;
            prev.targetMsg = m;
          }
        } else {
          byEmoji.set(r.emoji, { emoji: r.emoji, count: r.count, me: r.me, targetMsg: m });
        }
      }
    }
    return Array.from(byEmoji.values());
  }, [messages]);

  useEffect(() => {
    if (!contextTarget) return;
    const close = () => setContextTarget(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isImeComposingEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    const onOtherPopup = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (!messages.some((m) => m.msg_id === detail)) {
        close();
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("teza:close-msg-popups", onOtherPopup);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("teza:close-msg-popups", onOtherPopup);
    };
  }, [contextTarget, messages]);

  useEffect(() => {
    return () => {
      if (hoverShowTimerRef.current !== null) window.clearTimeout(hoverShowTimerRef.current);
      if (hoverHideTimerRef.current !== null) window.clearTimeout(hoverHideTimerRef.current);
    };
  }, []);

  const scheduleHoverShow = (point: PointLike) => {
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (hoverVisibleRef.current) return;
    hoverOriginRef.current = point;
    if (hoverShowTimerRef.current !== null) {
      window.clearTimeout(hoverShowTimerRef.current);
    }
    hoverShowTimerRef.current = window.setTimeout(() => {
      hoverShowTimerRef.current = null;
      setHoverActionsVisible(true);
    }, HOVER_REACTION_SHOW_DELAY_MS);
  };

  const scheduleHoverHide = (immediate = false) => {
    if (hoverShowTimerRef.current !== null) {
      window.clearTimeout(hoverShowTimerRef.current);
      hoverShowTimerRef.current = null;
    }
    hoverOriginRef.current = null;
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (immediate) {
      if (hoverVisibleRef.current) setHoverActionsVisible(false);
      return;
    }
    if (!hoverVisibleRef.current) return;
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      setHoverActionsVisible(false);
    }, HOVER_REACTION_HIDE_DELAY_MS);
  };

  const bubbleCornerClass = isOutgoing
    ? groupedWithPrev && groupedWithNext
      ? "rounded-2xl rounded-r-[6px]"
      : groupedWithPrev && !groupedWithNext
        ? "rounded-2xl rounded-tr-[6px]"
        : !groupedWithPrev && groupedWithNext
          ? "rounded-2xl rounded-tr-[4px] rounded-br-[6px]"
          : "rounded-2xl rounded-tr-[4px]"
    : groupedWithPrev && groupedWithNext
      ? "rounded-2xl rounded-l-[6px]"
      : groupedWithPrev && !groupedWithNext
        ? "rounded-2xl rounded-tl-[6px]"
        : !groupedWithPrev && groupedWithNext
          ? "rounded-2xl rounded-tl-[4px] rounded-bl-[6px]"
          : "rounded-2xl rounded-tl-[4px]";

  const canInteractReactions = !selectMode;
  const gridWidthPx = messages.length === 2 ? 320 : 344;

  return (
    <div
      data-testid="photo-album-bubble"
      data-album-count={messages.length}
      data-msg-row-id={first.msg_id}
      onMouseEnter={
        canInteractReactions
          ? (e) => scheduleHoverShow({ x: e.clientX, y: e.clientY })
          : undefined
      }
      onMouseMove={
        canInteractReactions
          ? (e) => {
              if (hoverVisibleRef.current) {
                if (hoverHideTimerRef.current !== null) {
                  window.clearTimeout(hoverHideTimerRef.current);
                  hoverHideTimerRef.current = null;
                }
                return;
              }
              const pt = { x: e.clientX, y: e.clientY };
              if (exceededHoverDwellThreshold(hoverOriginRef.current, pt)) {
                scheduleHoverShow(pt);
              }
            }
          : undefined
      }
      onMouseLeave={canInteractReactions ? () => scheduleHoverHide(false) : undefined}
      onWheel={canInteractReactions ? () => scheduleHoverHide(true) : undefined}
      className={`group relative flex ${isOutgoing ? "justify-end" : "justify-start"} ${
        selectMode && selectedCount > 0 ? "rounded-xl px-1.5 py-0.5 transition" : ""
      }`}
      style={{
        marginTop: groupedWithPrev
          ? "var(--msg-gap-grouped)"
          : threadKind === "group"
            ? "var(--msg-gap-group-chat)"
            : "var(--msg-gap-group)",
        ...(selectMode && selectedCount > 0 ? { background: "var(--accent-soft)" } : undefined),
      }}
    >
      {!isOutgoing && threadKind === "group" && (
        <div className="order-1 mt-0.5 mr-2.5 flex w-7 shrink-0 items-start justify-center self-start">
          {!groupedWithPrev && (
            <button
              type="button"
              disabled={!onOpenProfile || !first.sender_id}
              onClick={() => first.sender_id && onOpenProfile?.(first.sender_id)}
              title={t("viewProfileTitle")}
              className="rounded-full transition hover:opacity-85"
            >
              <ThreadAvatar
                avatar={senderAvatar || ""}
                title={first.sender_name}
                kind="direct"
                size="xs"
                userId={first.sender_id}
              />
            </button>
          )}
        </div>
      )}

      <div
        className={`relative order-2 min-w-0 w-full p-1.5 shadow-sm transition ${bubbleCornerClass} ${
          anyHighlighted ? "ring-2 ring-sky-400" : ""
        }`}
        style={{
          maxWidth: `min(78%, ${gridWidthPx + 12}px)`,
          background: isOutgoing ? "var(--bg-bubble-out)" : "var(--bg-bubble-in)",
          color: "var(--text-primary)",
          border: isOutgoing ? "1px solid var(--bubble-out-border)" : "1px solid var(--bubble-in-border)",
        }}
      >
        {canInteractReactions && (
          <div
            data-no-copy="true"
            data-no-dblclick-reply="true"
            data-hover-visible={hoverActionsVisible ? "true" : "false"}
            onClick={(e) => e.stopPropagation()}
            onMouseEnter={() => {
              if (hoverHideTimerRef.current !== null) {
                window.clearTimeout(hoverHideTimerRef.current);
                hoverHideTimerRef.current = null;
              }
            }}
            className={`teza-reaction-hover-bar absolute -top-3.5 z-20 flex select-none items-center gap-0.5 rounded-full px-1.5 py-0.5 shadow-lg transition-all duration-150 ${
              isOutgoing ? "right-1.5" : "left-1.5"
            } ${
              hoverActionsVisible
                ? "pointer-events-auto scale-100 opacity-100"
                : "pointer-events-none scale-95 opacity-0 focus-within:pointer-events-auto focus-within:scale-100 focus-within:opacity-100"
            }`}
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {ALBUM_HOVER_REACTIONS.map((emoji) => {
              const active = aggregatedReactions.some((r) => r.emoji === emoji && r.me);
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={active}
                  title={active ? t("reactToggleRemoveTitle") : t("reactWithTitle", { emoji })}
                  onClick={() => onReact(last, emoji)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full transition-transform duration-150 hover:scale-125 active:scale-95"
                  style={
                    active
                      ? {
                          background: "var(--accent-soft)",
                          boxShadow: "inset 0 0 0 1px var(--accent)",
                        }
                      : undefined
                  }
                >
                  <EmojiGlyph emoji={emoji} size={15} />
                </button>
              );
            })}
          </div>
        )}
        {!isOutgoing && threadKind === "group" && !groupedWithPrev && (
          <div data-no-copy="true" className="mb-1 select-none px-1">
            <button
              type="button"
              disabled={!onOpenProfile || !first.sender_id}
              onClick={() => first.sender_id && onOpenProfile?.(first.sender_id)}
              className="text-xs font-semibold hover:underline disabled:no-underline"
              style={{ color: getSenderNameColor(first.sender_id, first.sender_name) }}
            >
              {first.sender_name || first.sender_id}
            </button>
          </div>
        )}

        <div
          className="grid w-full gap-[3px]"
          style={{
            gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
          }}
        >
          {layout.tiles.map((tile) => {
            const photo = messages[tile.index];
            const normalizedUrl = normalizeMediaRequestUrl(photo.attachment_url);
            const isTileSelected = Boolean(selectMode && selectedMsgIds?.has(photo.msg_id));
            const isTileHighlighted = highlightedMsgId === photo.msg_id;
            const borderRadius = buildAlbumTileBorderRadius(tile.corners, 12, 3);
            return (
              <div
                key={photo.msg_id}
                id={`msg-${photo.msg_id}`}
                data-testid={`album-tile-${tile.index}`}
                className={`relative overflow-hidden bg-black/20 ${
                  isTileHighlighted ? "ring-2 ring-sky-400" : ""
                }`}
                style={{
                  gridColumn: `${tile.colStart} / span ${tile.colSpan}`,
                  gridRow: `${tile.rowStart} / span ${tile.rowSpan}`,
                  height: tile.rowSpan > 1 ? "100%" : `${tile.heightPx}px`,
                  minHeight: tile.rowSpan > 1 ? `${tile.heightPx}px` : undefined,
                  borderRadius,
                }}
              >
                <button
                  type="button"
                  data-album-tile-msg-id={photo.msg_id}
                  onClick={(e) => {
                    if (selectMode) {
                      e.stopPropagation();
                      onToggleSelect?.(photo.msg_id, e.shiftKey);
                      return;
                    }
                    if (normalizedUrl) {
                      onOpenImage(normalizedUrl, photo.attachment_name || t("photoAlt"), {
                        threadId: photo.thread_id,
                        msgId: photo.msg_id,
                      });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    window.dispatchEvent(
                      new CustomEvent("teza:close-msg-popups", { detail: photo.msg_id }),
                    );
                    const menuW = 210;
                    const menuH = Math.min(340, Math.max(120, window.innerHeight - 16));
                    setContextTarget({
                      msg: photo,
                      url: normalizedUrl,
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
                      y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
                    });
                  }}
                  title={
                    selectMode
                      ? t("selectPhotoItemTitle")
                      : photo.attachment_name || t("photoAlt")
                  }
                  className="group/tile relative block h-full w-full overflow-hidden focus:outline-none"
                >
                  <RelayImage
                    src={normalizedUrl}
                    threadId={photo.thread_id}
                    msgId={photo.msg_id}
                    alt={photo.attachment_name || t("photoAlt")}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    className="pointer-events-none h-full w-full object-cover transition duration-200 group-hover/tile:scale-[1.03] group-hover/tile:brightness-95"
                  />
                  {selectMode && (
                    <span
                      className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full border shadow"
                      style={{
                        background: isTileSelected ? "var(--accent)" : "rgba(0,0,0,0.45)",
                        borderColor: isTileSelected ? "var(--accent)" : "rgba(255,255,255,0.8)",
                        color: isTileSelected ? "var(--text-on-accent)" : undefined,
                      }}
                    >
                      {isTileSelected && <Check className="h-3 w-3" />}
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>

        <div
          data-no-copy="true"
          className="mt-1 flex select-none items-center justify-between gap-2 px-1"
        >
          <div className="flex flex-wrap items-center gap-1">
            {aggregatedReactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                disabled={!canInteractReactions}
                aria-pressed={r.me}
                title={
                  r.me
                    ? t("reactToggleRemoveTitle")
                    : t("reactWithTitle", { emoji: r.emoji })
                }
                onClick={(e) => {
                  e.stopPropagation();
                  if (!canInteractReactions) return;
                  onReact(r.targetMsg, r.emoji);
                }}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] transition hover:opacity-85 disabled:cursor-default"
                style={{
                  background: r.me ? "var(--accent-soft)" : "var(--chip-bg)",
                  border: r.me ? "1px solid var(--accent)" : "1px solid var(--chip-border)",
                  color: r.me ? "var(--accent)" : undefined,
                  fontWeight: r.me ? 600 : undefined,
                }}
              >
                <EmojiGlyph emoji={r.emoji} size={14} animated={false} />
                <span>{r.count}</span>
              </button>
            ))}
          </div>

          <span
            className="inline-flex select-none items-center gap-1.5 text-[11px] leading-none tabular-nums"
            style={{ color: isOutgoing ? "var(--text-bubble-out-meta)" : "var(--text-secondary)" }}
          >
            <span className="opacity-80">{t("albumPhotoCount", { count: messages.length })}</span>
            <span>·</span>
            <span>{formatClock(last.ts)}</span>
            {isOutgoing &&
              (isSeen ? (
                <span title={t("youSeenStatus")}>
                  <CheckCheck className="h-3.5 w-3.5" style={{ color: "var(--link-out)" }} />
                </span>
              ) : (
                <span title={t("youSentStatus")}>
                  <Check className="h-3 w-3 opacity-80" />
                </span>
              ))}
          </span>
        </div>

        {contextTarget &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              data-teza-floating-popup="true"
              onClick={(e) => e.stopPropagation()}
              className="teza-anim-pop fixed z-[80] w-52 overflow-hidden rounded-xl py-1 shadow-2xl"
              style={{
                left: `${contextTarget.x}px`,
                top: `${contextTarget.y}px`,
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  onReply(contextTarget.msg);
                  setContextTarget(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
              >
                <CornerUpLeft className="h-3.5 w-3.5" /> {t("replyTitle")}
              </button>
              {onTogglePin && (
                <button
                  type="button"
                  onClick={() => {
                    onTogglePin(contextTarget.msg);
                    setContextTarget(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <Pin className="h-3.5 w-3.5" /> {t("pinMessage")}
                </button>
              )}
              {onForward && (
                <button
                  type="button"
                  onClick={() => {
                    onForward(contextTarget.msg);
                    setContextTarget(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <Forward className="h-3.5 w-3.5" /> {t("forwardMessage")}
                </button>
              )}
              {onStartSelect && (
                <button
                  type="button"
                  onClick={() => {
                    onStartSelect(contextTarget.msg.msg_id);
                    setContextTarget(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <CheckSquare className="h-3.5 w-3.5" /> {t("selectMultiple")}
                </button>
              )}
              {onSaveFile &&
                (isRemoteMediaUrl(contextTarget.url) ||
                  isDataUrl(contextTarget.url) ||
                  isBlobUrl(contextTarget.url)) && (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveFile(
                        contextTarget.url,
                        contextTarget.msg.attachment_name || "teza-image",
                        {
                          threadId: contextTarget.msg.thread_id,
                          msgId: contextTarget.msg.msg_id,
                        },
                      );
                      setContextTarget(null);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                  >
                    <Download className="h-3.5 w-3.5" /> {t("saveImageMenu")}
                  </button>
                )}
              {(isRemoteMediaUrl(contextTarget.url) ||
                isDataImageUrl(contextTarget.url) ||
                isBlobUrl(contextTarget.url)) && (
                <button
                  type="button"
                  onClick={() => {
                    const url = contextTarget.url;
                    setContextTarget(null);
                    void copyImageReliable(url).catch((err) => onCopyError?.(err));
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <ImageIcon className="h-3.5 w-3.5" /> {t("copyImage")}
                </button>
              )}
              {contextTarget.msg.is_outgoing &&
                threadKind !== "cloud" &&
                !contextTarget.msg.is_recalled &&
                !contextTarget.msg.send_status &&
                (!contextTarget.msg.ts ||
                  Date.now() -
                    (contextTarget.msg.ts > 1e12
                      ? contextTarget.msg.ts
                      : contextTarget.msg.ts * 1000) <=
                    (timeUndoMsgSecs > 0 ? timeUndoMsgSecs : DEFAULT_TIME_UNDOMSG_SECS) * 1000) && (
                <button
                  type="button"
                  onClick={() => {
                    onRecall(contextTarget.msg);
                    setContextTarget(null);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                  style={{ color: "var(--status-warn-text)" }}
                >
                  <RotateCcw className="h-3.5 w-3.5" /> {t("recallMessage")}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onDeleteLocal(contextTarget.msg);
                  setContextTarget(null);
                }}
                className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                style={{ color: "var(--danger-text)" }}
              >
                <Trash2 className="h-3.5 w-3.5" /> {t("deleteOnDevice")}
              </button>
            </div>,
            document.body,
          )}
      </div>
    </div>
  );
});
