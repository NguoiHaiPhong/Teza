import { memo, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookmarkPlus,
  Check,
  CheckCheck,
  CheckSquare,
  CornerUpLeft,
  Download,
  Forward,
  Image as ImageIcon,
  Laugh,
  Pin,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { MessageDto, ReactionActorSummary, ThreadKind } from "../types";
import {
  buildAlbumTileBorderRadius,
  computeAlbumMosaicLayout,
} from "../utils/albumLayout";
import { copyImageReliable } from "../utils/clipboard";
import { memeMenuLabel, selectMemeSource, type MemeSelection } from "../utils/memeDraft";
import type { ContactCardCandidateLike } from "../utils/richMessage";
import {
  isBlobUrl,
  isDataImageUrl,
  isDataUrl,
  isRemoteMediaUrl,
  normalizeMediaRequestUrl,
} from "../utils/mediaCache";
import type { MentionCandidate } from "../utils/mentions";
import {
  HOVER_REACTION_HIDE_DELAY_MS,
  HOVER_REACTION_SHOW_DELAY_MS,
  MAX_DIRECT_HOVER_REACTIONS,
  REACTION_DETAIL_POPOVER_HEIGHT,
  REACTION_DETAIL_POPOVER_WIDTH,
  canShowHoverReactionTrigger,
  computeReactionPopoverPosition,
  exceededHoverDwellThreshold,
  formatReactionQuickTooltip,
  getDirectHoverReactions,
  groupReactionActorsByPerson,
  loadRecentReactions,
  normalizeReactionActors,
  recordRecentReaction,
  subscribeRecentReactions,
  summarizeBubbleReactions,
  type PointLike,
  type PopoverLayout,
} from "../utils/reactionPicker";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { getSenderNameColor, normalizeReactions } from "../utils/threadState";
import { DEFAULT_TIME_UNDOMSG_SECS } from "../utils/uploadLimits";
import { RelayImage } from "./RelayImage";
import { EmojiGlyph } from "./RetroEmoticon";
import { ThreadAvatar } from "./ThreadAvatar";

interface Props {
  messages: MessageDto[];
  threadKind: ThreadKind;
  groupedWithPrev: boolean;
  groupedWithNext: boolean;
  highlightedMsgId: string | null;
  isSeen?: boolean;
  senderAvatar?: string;
  currentUserId?: string;
  peerId?: string;
  peerTitle?: string;
  peerAvatar?: string;
  mentionMembers?: MentionCandidate[];
  contactCardCandidates?: ReadonlyArray<ContactCardCandidateLike>;
  aliasByUid?: ReadonlyMap<string, string>;
  selectMode?: boolean;
  selectedMsgIds?: ReadonlySet<string>;
  timeUndoMsgSecs?: number;
  onToggleSelect?: (msgId: string, shiftKey?: boolean) => void;
  onStartSelect?: (msgId: string) => void;
  onTogglePin?: (msg: MessageDto) => void;
  onReply: (msg: MessageDto) => void;
  onReact: (msg: MessageDto, emoji: string) => void;
  onTapReaction?: (msg: MessageDto, emoji: string) => void;
  onRemoveReactions?: (msg: MessageDto) => void;
  onRecall: (msg: MessageDto) => void;
  onDeleteLocal: (msg: MessageDto) => void;
  onDeleteForEveryone?: (msg: MessageDto) => void;
  canDeleteForEveryone?: boolean;
  onOpenImage: (url: string, title: string, opts?: { threadId?: string; msgId?: string }) => void;
  onOpenProfile?: (userId: string) => void;
  onForward?: (msg: MessageDto) => void;
  onCreateMeme?: (selection: MemeSelection) => void;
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
  currentUserId,
  peerId,
  peerTitle,
  peerAvatar,
  mentionMembers = [],
  contactCardCandidates,
  aliasByUid,
  selectMode = false,
  selectedMsgIds,
  timeUndoMsgSecs = DEFAULT_TIME_UNDOMSG_SECS,
  onToggleSelect,
  onStartSelect,
  onTogglePin,
  onReply,
  onReact,
  onTapReaction,
  onRemoveReactions,
  onRecall,
  onDeleteLocal,
  onDeleteForEveryone,
  canDeleteForEveryone = false,
  onOpenImage,
  onOpenProfile,
  onForward,
  onCreateMeme,
  onSaveFile,
  onCopyError,
}: Props) {
  const { t, lang } = useI18n();
  const [contextTarget, setContextTarget] = useState<{
    msg: MessageDto;
    url: string;
    x: number;
    y: number;
  } | null>(null);
  const [hoverActionsVisible, setHoverActionsVisible] = useState(false);
  const [hoverBarBelow, setHoverBarBelow] = useState(false);
  const [recentReactions, setRecentReactions] = useState<string[]>(() => loadRecentReactions());
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [reactionDetailPos, setReactionDetailPos] = useState<{
    layout: PopoverLayout;
    anchorTop: number;
    viewportHeight: number;
  } | null>(null);
  const [reactionWhoTab, setReactionWhoTab] = useState<string>("__all__");
  const hoverShowTimerRef = useRef<number | null>(null);
  const hoverHideTimerRef = useRef<number | null>(null);
  const hoverOriginRef = useRef<PointLike | null>(null);
  const hoverVisibleRef = useRef(false);
  hoverVisibleRef.current = hoverActionsVisible;

  useEffect(() => subscribeRecentReactions(() => setRecentReactions(loadRecentReactions())), []);

  const directHoverReactions = useMemo(
    () => getDirectHoverReactions(recentReactions, MAX_DIRECT_HOVER_REACTIONS),
    [recentReactions],
  );

  const first = messages[0];
  const last = messages[messages.length - 1];
  const isOutgoing = first.is_outgoing;
  const displaySenderName =
    (!isOutgoing && first.sender_id ? aliasByUid?.get(first.sender_id)?.trim() : "") ||
    first.sender_name ||
    first.sender_id;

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

  const albumReactionSummary = useMemo(
    () =>
      summarizeBubbleReactions(
        aggregatedReactions.map((r) => ({ emoji: r.emoji, count: r.count, me: r.me })),
        3,
      ),
    [aggregatedReactions],
  );

  const normalizedReactionActors = useMemo(() => {
    const combined: ReactionActorSummary[] = [];
    for (const m of messages) {
      if (m.reaction_actors && m.reaction_actors.length > 0) {
        combined.push(...m.reaction_actors);
      }
    }
    return normalizeReactionActors(combined, currentUserId);
  }, [messages, currentUserId]);

  const groupedReactionPeople = useMemo(
    () => groupReactionActorsByPerson(normalizedReactionActors),
    [normalizedReactionActors],
  );

  const resolveAlbumActorDisplay = (actorId: string, me: boolean) => {
    if (me) {
      return { label: t("youLabel"), avatar: "", clickableUid: null as string | null };
    }
    const aliasLabel = actorId ? aliasByUid?.get(actorId)?.trim() : "";
    const mentionMember = mentionMembers.find((m) => m.id === actorId);
    const matchedContact = contactCardCandidates?.find((c) => c.userId === actorId);
    const isDirectPeer = threadKind === "direct" && (!peerId || actorId === peerId);
    const label =
      aliasLabel ||
      mentionMember?.name ||
      matchedContact?.displayName ||
      (isDirectPeer && peerTitle ? peerTitle : "") ||
      (actorId === first.sender_id && first.sender_name ? first.sender_name : actorId);
    const avatar =
      matchedContact?.avatar ||
      (isDirectPeer && peerAvatar ? peerAvatar : "") ||
      (actorId === first.sender_id && senderAvatar ? senderAvatar : "");
    const clickableUid =
      onOpenProfile && actorId && actorId !== "me" && actorId !== "0" ? actorId : null;
    return { label, avatar, clickableUid };
  };

  const albumQuickTooltip = formatReactionQuickTooltip(
    groupedReactionPeople,
    albumReactionSummary,
    (actorId, me) => resolveAlbumActorDisplay(actorId, me).label,
    (count) => t("reactionAndOthers", { count }),
    5,
  );

  const handleAlbumTapReaction = (emoji: string, target?: MessageDto) => {
    setRecentReactions(recordRecentReaction(emoji));
    const msgTarget = target ?? last;
    if (onTapReaction) {
      onTapReaction(msgTarget, emoji);
    } else {
      onReact(msgTarget, emoji);
    }
  };

  const handleAlbumRemoveOwnReactions = () => {
    const myMsgs = messages.filter((m) => normalizeReactions(m.reactions).some((r) => r.me));
    const targets = myMsgs.length > 0 ? myMsgs : [last];
    for (const m of targets) {
      if (onRemoveReactions) {
        onRemoveReactions(m);
      } else {
        const myEmoji = normalizeReactions(m.reactions).find((r) => r.me)?.emoji;
        if (myEmoji) onReact(m, myEmoji);
      }
    }
  };

  const openReactionDetail = (anchorEl: HTMLElement | null) => {
    if (!anchorEl) return;
    window.dispatchEvent(new CustomEvent("teza:close-msg-popups", { detail: first.msg_id }));
    setContextTarget(null);
    setReactionWhoTab("__all__");
    const rect = anchorEl.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const layout = computeReactionPopoverPosition(
      rect,
      { width: window.innerWidth, height: viewportHeight },
      REACTION_DETAIL_POPOVER_WIDTH,
      REACTION_DETAIL_POPOVER_HEIGHT,
    );
    setReactionDetailPos({ layout, anchorTop: rect.top, viewportHeight });
  };

  useEffect(() => {
    if (!reactionDetailPos) return;
    if (albumReactionSummary.totalCount === 0) {
      setReactionDetailPos(null);
      setReactionWhoTab("__all__");
      return;
    }
    if (
      reactionWhoTab !== "__all__" &&
      !albumReactionSummary.sorted.some((item) => item.emoji === reactionWhoTab)
    ) {
      setReactionWhoTab("__all__");
    }
  }, [reactionDetailPos, albumReactionSummary, reactionWhoTab]);

  useEffect(() => {
    if (!contextTarget && !reactionDetailPos) return;
    const close = () => {
      setContextTarget(null);
      setReactionDetailPos(null);
    };
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Element && target.closest('[data-teza-floating-popup="true"]')) {
        return;
      }
      close();
    };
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
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("teza:close-msg-popups", onOtherPopup);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("teza:close-msg-popups", onOtherPopup);
    };
  }, [contextTarget, reactionDetailPos, messages]);

  useEffect(() => {
    return () => {
      if (hoverShowTimerRef.current !== null) window.clearTimeout(hoverShowTimerRef.current);
      if (hoverHideTimerRef.current !== null) window.clearTimeout(hoverHideTimerRef.current);
    };
  }, []);

  const clearHoverTimers = () => {
    if (hoverShowTimerRef.current !== null) {
      window.clearTimeout(hoverShowTimerRef.current);
      hoverShowTimerRef.current = null;
    }
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  };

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
      setHoverActionsVisible(false);
      return;
    }
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      setHoverActionsVisible(false);
    }, HOVER_REACTION_HIDE_DELAY_MS);
  };

  useEffect(() => {
    if (selectMode || isOutgoing) {
      clearHoverTimers();
      hoverOriginRef.current = null;
      setHoverActionsVisible(false);
    }
  }, [selectMode, isOutgoing]);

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

  const memeSelection = contextTarget && onCreateMeme && !selectMode
    ? selectMemeSource(contextTarget.msg, "photo")
    : null;
  const canInteractReactions = !selectMode;
  const canShowHoverReactions = canShowHoverReactionTrigger({
    isOutgoing,
    selectMode,
    isRecalled: false,
    hasSendStatus: false,
  });
  const gridWidthPx = messages.length === 2 ? 320 : 344;

  return (
    <div
      data-testid="photo-album-bubble"
      data-album-count={messages.length}
      data-msg-row-id={first.msg_id}
      onWheel={canShowHoverReactions ? () => scheduleHoverHide(true) : undefined}
      className={`group relative flex ${isOutgoing ? "justify-end" : "justify-start"} ${
        hoverActionsVisible ? "z-30" : ""
      } ${selectMode && selectedCount > 0 ? "rounded-xl px-1.5 py-0.5 transition" : ""}`}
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
                title={displaySenderName}
                kind="direct"
                size="xs"
                userId={first.sender_id}
              />
            </button>
          )}
        </div>
      )}

      <div
        ref={bubbleRef}
        onMouseEnter={
          canShowHoverReactions
            ? (e) => {
                const top = bubbleRef.current?.getBoundingClientRect().top ?? 999;
                setHoverBarBelow(top < 96);
                scheduleHoverShow({ x: e.clientX, y: e.clientY });
              }
            : undefined
        }
        onMouseMove={
          canShowHoverReactions
            ? (e) => {
                if (hoverVisibleRef.current) {
                  if (hoverHideTimerRef.current !== null) {
                    window.clearTimeout(hoverHideTimerRef.current);
                    hoverHideTimerRef.current = null;
                  }
                  return;
                }
                if (hoverOriginRef.current === null) {
                  scheduleHoverShow({ x: e.clientX, y: e.clientY });
                  return;
                }
                if (
                  exceededHoverDwellThreshold(hoverOriginRef.current, {
                    x: e.clientX,
                    y: e.clientY,
                  })
                ) {
                  scheduleHoverShow({ x: e.clientX, y: e.clientY });
                }
              }
            : undefined
        }
        onMouseLeave={canShowHoverReactions ? () => scheduleHoverHide(false) : undefined}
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
        {canShowHoverReactions && (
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
            onMouseLeave={() => scheduleHoverHide(false)}
            onFocus={() => setHoverActionsVisible(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                scheduleHoverHide(false);
              }
            }}
            className={`teza-reaction-hover-bar absolute ${
              hoverBarBelow ? "-bottom-3.5" : "-top-3.5"
            } left-1.5 z-20 flex select-none items-center gap-0.5 rounded-full px-1.5 py-0.5 shadow-lg transition-all duration-150 ${
              hoverActionsVisible
                ? "pointer-events-auto scale-100 opacity-100"
                : "pointer-events-none scale-95 opacity-0 focus-within:pointer-events-auto focus-within:scale-100 focus-within:opacity-100"
            }`}
            style={{
              background: "var(--bg-panel-solid)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {directHoverReactions.map((emoji) => {
              const active = aggregatedReactions.some((r) => r.emoji === emoji && r.me);
              const reactionTitle = active
                ? t("reactionTapPlusOneTitle", { emoji })
                : t("reactWithTitle", { emoji });
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={active}
                  aria-label={reactionTitle}
                  title={reactionTitle}
                  onClick={() => handleAlbumTapReaction(emoji, last)}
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
            {albumReactionSummary.hasMine && (
              <button
                type="button"
                aria-label={t("reactionRemoveAllMineTitle")}
                title={t("reactionRemoveAllMineTitle")}
                onClick={() => {
                  handleAlbumRemoveOwnReactions();
                  scheduleHoverHide(true);
                }}
                className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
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
              {displaySenderName}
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
          <div className="group/rxpill relative flex flex-wrap items-center gap-1">
            {albumReactionSummary.totalCount > 0 && (
              <>
                <button
                  type="button"
                  data-testid="album-reaction-summary-pill"
                  aria-haspopup="dialog"
                  aria-expanded={Boolean(reactionDetailPos)}
                  aria-label={`${t("reactionWhoTitle", { count: albumReactionSummary.totalCount })}: ${albumQuickTooltip}`}
                  title={albumQuickTooltip}
                  onClick={(e) => {
                    if (selectMode) return;
                    e.stopPropagation();
                    if (reactionDetailPos) {
                      setReactionDetailPos(null);
                    } else {
                      openReactionDetail(e.currentTarget);
                    }
                  }}
                  className="teza-reaction-summary-pill inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[12px] shadow-xs transition duration-150 hover:brightness-105 active:scale-95"
                  style={
                    albumReactionSummary.hasMine
                      ? {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent)",
                          color: isOutgoing ? "var(--link-out)" : "var(--accent)",
                        }
                      : {
                          background: "var(--bg-surface)",
                          border: "1px solid var(--chip-border)",
                          color: "var(--text-primary)",
                        }
                  }
                >
                  <span className="flex items-center -space-x-1">
                    {albumReactionSummary.topEmojis.map((emoji, idx) => (
                      <span
                        key={emoji}
                        className="teza-reaction-stack-icon inline-flex h-[18px] w-[18px] items-center justify-center rounded-full"
                        style={{
                          zIndex: albumReactionSummary.topEmojis.length - idx,
                          background: "var(--bg-elevated)",
                          boxShadow: "0 0 0 1.5px var(--bg-surface)",
                        }}
                      >
                        <EmojiGlyph emoji={emoji} size={13} animated={false} />
                      </span>
                    ))}
                  </span>
                  <span className="pr-1 font-semibold leading-none tabular-nums">
                    {albumReactionSummary.totalCount}
                  </span>
                </button>
                {!reactionDetailPos && albumQuickTooltip && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-0 mb-1.5 z-30 max-w-[240px] truncate rounded-lg px-2 py-1 text-[11px] font-medium opacity-0 shadow-md transition-opacity duration-150 delay-150 group-hover/rxpill:opacity-100"
                    style={{
                      background: "var(--bg-panel-solid)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {albumQuickTooltip}
                  </div>
                )}
                {reactionDetailPos &&
                  typeof document !== "undefined" &&
                  createPortal(
                    (() => {
                      const { layout: popLayout, anchorTop, viewportHeight } = reactionDetailPos;
                      const bottomPx =
                        popLayout.placement === "above"
                          ? Math.max(12, Math.round(viewportHeight - anchorTop + 8))
                          : undefined;
                      const effectiveMaxHeight =
                        popLayout.placement === "above" && bottomPx !== undefined
                          ? Math.min(popLayout.maxHeight, Math.max(120, viewportHeight - bottomPx - 12))
                          : popLayout.maxHeight;
                      const filteredActors = normalizedReactionActors.filter(
                        (a) => reactionWhoTab === "__all__" || a.emoji === reactionWhoTab,
                      );
                      const fallbackSummaryRows = albumReactionSummary.sorted.filter(
                        (vr) => reactionWhoTab === "__all__" || vr.emoji === reactionWhoTab,
                      );
                      return (
                        <div
                          data-teza-floating-popup="true"
                          data-testid="album-reaction-detail-popover"
                          role="dialog"
                          aria-label={t("reactionWhoTitle", { count: albumReactionSummary.totalCount })}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className="teza-anim-pop teza-reaction-detail-popover fixed z-[80] flex flex-col overflow-hidden rounded-2xl shadow-2xl"
                          style={{
                            left: `${popLayout.left}px`,
                            top: popLayout.placement === "below" ? `${popLayout.top}px` : "auto",
                            bottom: bottomPx !== undefined ? `${bottomPx}px` : undefined,
                            width: `${popLayout.width}px`,
                            maxHeight: `${effectiveMaxHeight}px`,
                            background: "var(--bg-panel-solid)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <div
                            className="flex items-center justify-between gap-2 border-b px-3 py-2"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <span className="text-[12.5px] font-semibold">
                              {t("reactionWhoTitle", { count: albumReactionSummary.totalCount })}
                            </span>
                            <button
                              type="button"
                              aria-label={t("close")}
                              onClick={() => setReactionDetailPos(null)}
                              className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full opacity-75 transition hover:opacity-100"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div
                            role="tablist"
                            className="scrollbar-none flex items-center gap-1 overflow-x-auto border-b px-2.5 py-1.5"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={reactionWhoTab === "__all__"}
                              onClick={() => setReactionWhoTab("__all__")}
                              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-medium tabular-nums transition"
                              style={
                                reactionWhoTab === "__all__"
                                  ? {
                                      background: "var(--accent-soft)",
                                      color: "var(--accent)",
                                      boxShadow: "inset 0 0 0 1px var(--accent)",
                                    }
                                  : {
                                      background: "var(--chip-bg)",
                                      color: "var(--text-secondary)",
                                    }
                              }
                            >
                              <span>{t("reactionAllTab")}</span>
                              <span className="font-semibold">
                                ({albumReactionSummary.totalCount})
                              </span>
                            </button>
                            {albumReactionSummary.sorted.map((vr) => {
                              const activeTab = reactionWhoTab === vr.emoji;
                              return (
                                <button
                                  key={vr.emoji}
                                  type="button"
                                  role="tab"
                                  aria-selected={activeTab}
                                  onClick={() => setReactionWhoTab(vr.emoji)}
                                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-[11.5px] tabular-nums transition"
                                  style={
                                    activeTab
                                      ? {
                                          background: "var(--accent-soft)",
                                          color: "var(--accent)",
                                          boxShadow: "inset 0 0 0 1px var(--accent)",
                                        }
                                      : {
                                          background: "var(--chip-bg)",
                                          color: "var(--text-primary)",
                                        }
                                  }
                                >
                                  <EmojiGlyph emoji={vr.emoji} size={14} animated={false} />
                                  <span className="font-semibold">{vr.count}</span>
                                </button>
                              );
                            })}
                          </div>
                          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-2 text-[12.5px]">
                            {reactionWhoTab === "__all__" && groupedReactionPeople.length > 0
                              ? groupedReactionPeople.map((person) => {
                                  const { label, avatar, clickableUid } =
                                    resolveAlbumActorDisplay(person.actor_id, person.me);
                                  return (
                                    <div
                                      key={`album-person-${person.actor_id}`}
                                      className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 transition"
                                      style={{
                                        background: person.me
                                          ? "var(--accent-soft)"
                                          : "var(--card-bg)",
                                      }}
                                    >
                                      <button
                                        type="button"
                                        disabled={!clickableUid}
                                        onClick={() => {
                                          if (!clickableUid) return;
                                          setReactionDetailPos(null);
                                          onOpenProfile?.(clickableUid);
                                        }}
                                        className={`flex min-w-0 flex-1 items-center gap-2 text-left ${
                                          clickableUid
                                            ? "cursor-pointer hover:underline"
                                            : "cursor-default"
                                        }`}
                                      >
                                        <ThreadAvatar
                                          avatar={avatar}
                                          title={label}
                                          kind="direct"
                                          size="xs"
                                        />
                                        <span className="truncate font-medium">{label}</span>
                                      </button>
                                      <div className="flex shrink-0 items-center gap-1.5">
                                        <span className="inline-flex items-center gap-0.5 text-[12px] tabular-nums">
                                          {person.emojis.slice(0, 4).map((em) => (
                                            <EmojiGlyph
                                              key={em.emoji}
                                              emoji={em.emoji}
                                              size={15}
                                              animated={false}
                                            />
                                          ))}
                                          {person.totalCount > 1 && (
                                            <span
                                              className="ml-0.5 font-semibold"
                                              style={{ color: "var(--text-secondary)" }}
                                            >
                                              {person.totalCount}
                                            </span>
                                          )}
                                        </span>
                                        {person.me && canInteractReactions && (
                                          <button
                                            type="button"
                                            title={t("reactionRemoveAllMineTitle")}
                                            aria-label={t("reactionRemoveAllMineTitle")}
                                            onClick={handleAlbumRemoveOwnReactions}
                                            className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                            style={{
                                              background: "var(--bg-surface)",
                                              color: "var(--text-secondary)",
                                              border: "1px solid var(--border-subtle)",
                                            }}
                                          >
                                            <X className="h-3 w-3" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })
                              : filteredActors.length > 0
                                ? filteredActors.map((a) => {
                                    const { label, avatar, clickableUid } =
                                      resolveAlbumActorDisplay(a.actor_id, a.me);
                                    const targetAgg = aggregatedReactions.find(
                                      (r) => r.emoji === a.emoji,
                                    );
                                    return (
                                      <div
                                        key={`album-${a.actor_id}-${a.emoji}`}
                                        className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 transition"
                                        style={{
                                          background: a.me
                                            ? "var(--accent-soft)"
                                            : "var(--card-bg)",
                                        }}
                                      >
                                        <button
                                          type="button"
                                          disabled={!clickableUid}
                                          onClick={() => {
                                            if (!clickableUid) return;
                                            setReactionDetailPos(null);
                                            onOpenProfile?.(clickableUid);
                                          }}
                                          className={`flex min-w-0 flex-1 items-center gap-2 text-left ${
                                            clickableUid
                                              ? "cursor-pointer hover:underline"
                                              : "cursor-default"
                                          }`}
                                        >
                                          <ThreadAvatar
                                            avatar={avatar}
                                            title={label}
                                            kind="direct"
                                            size="xs"
                                          />
                                          <span className="truncate font-medium">{label}</span>
                                        </button>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                          <span className="inline-flex items-center gap-1 text-[12px] tabular-nums">
                                            <EmojiGlyph
                                              emoji={a.emoji}
                                              size={16}
                                              animated={false}
                                            />
                                            {a.count > 1 && (
                                              <span
                                                className="font-semibold"
                                                style={{ color: "var(--text-secondary)" }}
                                              >
                                                ×{a.count}
                                              </span>
                                            )}
                                          </span>
                                          {a.me && canInteractReactions && (
                                            <button
                                              type="button"
                                              title={t("reactionTapPlusOneTitle", {
                                                emoji: a.emoji,
                                              })}
                                              aria-label={t("reactionTapPlusOneTitle", {
                                                emoji: a.emoji,
                                              })}
                                              onClick={() =>
                                                handleAlbumTapReaction(
                                                  a.emoji,
                                                  targetAgg?.targetMsg ?? last,
                                                )
                                              }
                                              className="inline-flex h-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums transition hover:brightness-110 active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--accent)",
                                                border: "1px solid var(--accent)",
                                              }}
                                            >
                                              +1
                                            </button>
                                          )}
                                          {a.me && canInteractReactions && (
                                            <button
                                              type="button"
                                              title={t("reactionRemoveAllMineTitle")}
                                              aria-label={t("reactionRemoveAllMineTitle")}
                                              onClick={handleAlbumRemoveOwnReactions}
                                              className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--text-secondary)",
                                                border: "1px solid var(--border-subtle)",
                                              }}
                                            >
                                              <X className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })
                                : fallbackSummaryRows.map((vr) => {
                                    const targetAgg = aggregatedReactions.find(
                                      (r) => r.emoji === vr.emoji,
                                    );
                                    return (
                                      <div
                                        key={`album-fallback-${vr.emoji}`}
                                        className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2"
                                        style={{
                                          background: vr.me
                                            ? "var(--accent-soft)"
                                            : "var(--card-bg)",
                                        }}
                                      >
                                        <div className="flex min-w-0 items-center gap-2">
                                          <span
                                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                                            style={{
                                              background: "var(--bg-elevated)",
                                              border: "1px solid var(--border-subtle)",
                                            }}
                                          >
                                            <EmojiGlyph
                                              emoji={vr.emoji}
                                              size={17}
                                              animated={false}
                                            />
                                          </span>
                                          <div className="min-w-0">
                                            <div className="truncate font-medium tabular-nums">
                                              {t("reactionSummaryCountLabel", { count: vr.count })}
                                            </div>
                                            {vr.me && (
                                              <div
                                                className="text-[11px] font-medium"
                                                style={{ color: "var(--accent)" }}
                                              >
                                                {t("youLabel")}
                                              </div>
                                            )}
                                          </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                          {vr.me && canInteractReactions && (
                                            <button
                                              type="button"
                                              title={t("reactionTapPlusOneTitle", {
                                                emoji: vr.emoji,
                                              })}
                                              aria-label={t("reactionTapPlusOneTitle", {
                                                emoji: vr.emoji,
                                              })}
                                              onClick={() =>
                                                handleAlbumTapReaction(
                                                  vr.emoji,
                                                  targetAgg?.targetMsg ?? last,
                                                )
                                              }
                                              className="inline-flex h-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums transition hover:brightness-110 active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--accent)",
                                                border: "1px solid var(--accent)",
                                              }}
                                            >
                                              +1
                                            </button>
                                          )}
                                          {vr.me && canInteractReactions && (
                                            <button
                                              type="button"
                                              title={t("reactionRemoveAllMineTitle")}
                                              aria-label={t("reactionRemoveAllMineTitle")}
                                              onClick={handleAlbumRemoveOwnReactions}
                                              className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--text-secondary)",
                                                border: "1px solid var(--border-subtle)",
                                              }}
                                            >
                                              <X className="h-3 w-3" />
                                            </button>
                                          )}
                                          {!vr.me && canInteractReactions && (
                                            <button
                                              type="button"
                                              title={t("reactWithTitle", { emoji: vr.emoji })}
                                              aria-label={t("reactWithTitle", { emoji: vr.emoji })}
                                              onClick={() =>
                                                handleAlbumTapReaction(
                                                  vr.emoji,
                                                  targetAgg?.targetMsg ?? last,
                                                )
                                              }
                                              className="hover-surface inline-flex h-6 w-6 items-center justify-center rounded-full transition active:scale-95"
                                              style={{
                                                background: "var(--bg-surface)",
                                                color: "var(--text-secondary)",
                                                border: "1px solid var(--border-subtle)",
                                              }}
                                            >
                                              <Plus className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                          </div>
                        </div>
                      );
                    })(),
                    document.body,
                  )}
              </>
            )}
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
              className="teza-anim-pop fixed z-[80] w-52 overflow-y-auto rounded-xl py-1 shadow-2xl"
              style={{
                left: `${contextTarget.x}px`,
                top: `${contextTarget.y}px`,
                maxHeight: `calc(100vh - ${contextTarget.y + 8}px)`,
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
              {memeSelection && onCreateMeme && (
                <button
                  type="button"
                  data-testid="album-create-meme"
                  onClick={() => {
                    setContextTarget(null);
                    onCreateMeme(memeSelection);
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <Laugh className="h-3.5 w-3.5" /> {memeMenuLabel[lang]}
                </button>
              )}
              {contextTarget.msg.attachment_url && (
                <button
                  type="button"
                  data-testid="album-save-to-meme-library"
                  onClick={() => {
                    const m = contextTarget.msg;
                    setContextTarget(null);
                    void bridge
                      .mediaLibrarySaveFromUrl({
                        url: m.attachment_url!,
                        kind: "meme",
                        title: m.attachment_name || "",
                        source: "chat",
                        pinned: true,
                      })
                      .catch(() => {});
                  }}
                  className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />{" "}
                  {lang === "en"
                    ? "Save to Meme library"
                    : lang === "ko"
                      ? "밈 보관함에 저장"
                      : "Lưu vào kho Meme"}
                </button>
              )}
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
              {canDeleteForEveryone &&
                onDeleteForEveryone &&
                !contextTarget.msg.is_recalled &&
                !contextTarget.msg.send_status && (
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteForEveryone(contextTarget.msg);
                      setContextTarget(null);
                    }}
                    className="hover-menu flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13.5px]"
                    style={{ color: "var(--danger-text)" }}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t("deleteForEveryone")}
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
