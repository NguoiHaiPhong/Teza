import { useRef, useState } from "react";
import { type QuoteJumpHint } from "../../utils/quoteJump.ts";
import { type RecentMarkReadEntry } from "../../utils/threadState";
import { type FloatingDatePillHandle } from "../../components/FloatingDatePill";
import { type VirtualizedTimelineHandle } from "../../components/VirtualizedTimelineRows";
import type { MessageDto } from "../../types";

export function useViewport() {
  const [threadRenderLimit, setThreadRenderLimit] = useState(100);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [unreadBelow, setUnreadBelow] = useState(0);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [datePickerValue, setDatePickerValue] = useState("");
  const [dateJumpBusy, setDateJumpBusy] = useState(false);
  const [liveUnreadMentionIds, setLiveUnreadMentionIds] = useState<Set<string>>(() => new Set());
  const [visitedMentionIds, setVisitedMentionIds] = useState<Set<string>>(() => new Set());

  const [unreadDividerCount, setUnreadDividerCount] = useState(0);
  const [unreadWatermarkTs, setUnreadWatermarkTs] = useState(0);

  const loadingLatestHistoryRef = useRef(false);

  const virtualTimelineRef = useRef<VirtualizedTimelineHandle | null>(null);
  const floatingDatePillRef = useRef<FloatingDatePillHandle | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const showScrollDownRef = useRef(false);
  showScrollDownRef.current = showScrollDown;

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(false);
  const initialScrollReadyRef = useRef<boolean>(true);
  const lastProgrammaticScrollAtRef = useRef<number>(0);
  const restoringChatStageScrollRef = useRef<boolean>(false);
  const chatStageVisibleRef = useRef<boolean>(false);
  const savedThreadScrollRef = useRef<
    Map<string, { atBottom: boolean; distFromBottom: number }>
  >(new Map());
  const pendingJumpRef = useRef<{
    threadId: string;
    msgId: string;
    ts?: number;
    hint?: QuoteJumpHint;
  } | null>(null);

  const pendingMarkReadRef = useRef<string | null>(null);
  const recentlyMarkedReadRef = useRef<Map<string, RecentMarkReadEntry>>(new Map());
  const latestMsgSeenForThreadRef = useRef<string | null>(null);
  const prevSelectedIdForReadRef = useRef<string | null>(null);
  const visibleMessagesRef = useRef<MessageDto[]>([]);
  const lastUserScrollIntentAtRef = useRef<number>(0);
  const threadSwitchAtRef = useRef<number>(0);
  const lastObservedScrollTopRef = useRef<number>(0);
  const lastObservedScrollHeightRef = useRef<number>(0);
  const cancelOlderHistoryRef = useRef<(() => void) | null>(null);

  return {
    setThreadRenderLimit, threadRenderLimit, loadingMessages, setLoadingMessages, setShowScrollDown,
    showScrollDown, setUnreadBelow, unreadBelow, datePickerOpen, setDatePickerOpen, datePickerValue,
    setDatePickerValue, dateJumpBusy, setDateJumpBusy, liveUnreadMentionIds, setLiveUnreadMentionIds,
    setVisitedMentionIds, visitedMentionIds, setUnreadDividerCount, unreadDividerCount,
    setUnreadWatermarkTs, unreadWatermarkTs, loadingLatestHistoryRef, virtualTimelineRef,
    floatingDatePillRef, scrollRafRef, showScrollDownRef, bottomRef, scrollContainerRef,
    messagesContentRef, stickToBottomRef, initialScrollReadyRef, lastProgrammaticScrollAtRef,
    restoringChatStageScrollRef, chatStageVisibleRef, savedThreadScrollRef, pendingJumpRef,
    pendingMarkReadRef, recentlyMarkedReadRef, latestMsgSeenForThreadRef, prevSelectedIdForReadRef,
    visibleMessagesRef, lastUserScrollIntentAtRef, threadSwitchAtRef, lastObservedScrollTopRef,
    lastObservedScrollHeightRef, cancelOlderHistoryRef,
  };
}

export type ViewportModel = ReturnType<typeof useViewport>;
