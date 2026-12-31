import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { bridge } from "../../bridge";
import type { MessageDto } from "../../types";
import type { VirtualizedTimelineHandle } from "../../components/VirtualizedTimelineRows";
import { compareMessages, dedupeOptimisticPollMessages } from "../../utils/threadState";
import { computeAnchorScrollDelta } from "../../utils/virtualTimeline";
import { createPageRequests } from "./domain/pageRequests";

interface Options {
  selectedId: string | null;
  accountId?: string;
  authed: boolean;
  selectedIdRef: RefObject<string | null>;
  messages: MessageDto[];
  messagesRef: RefObject<MessageDto[]>;
  hasMoreHistory: boolean;
  setHasMoreHistory: (value: boolean) => void;
  setMessages: (update: (previous: MessageDto[]) => MessageDto[]) => void;
  showError: (error: unknown) => void;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  messagesContentRef: RefObject<HTMLDivElement | null>;
  lastProgrammaticScrollAtRef: RefObject<number>;
  virtualTimelineRef: RefObject<VirtualizedTimelineHandle | null>;
  stickToBottomRef: RefObject<boolean>;
}

export function useOlderHistory({
  selectedId, accountId, authed, selectedIdRef, messages, messagesRef, hasMoreHistory,
  setHasMoreHistory, setMessages, showError, scrollContainerRef, messagesContentRef,
  lastProgrammaticScrollAtRef, virtualTimelineRef, stickToBottomRef,
}: Options) {
  const [requests] = useState(createPageRequests);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const olderScrollAnchorRef = useRef<{
    threadId: string;
    msgId: string;
    prevOffsetTop: number;
    prevEntryOffset?: number;
  } | null>(null);
  const lastOlderCursorRef = useRef<string | null>(null);

  const resetHistory = useCallback(() => {
    requests.reset();
    lastOlderCursorRef.current = null;
    olderScrollAnchorRef.current = null;
    setLoadingOlder(false);
  }, [requests]);

  useLayoutEffect(() => {
    resetHistory();
    return requests.reset;
  }, [accountId, authed, selectedId, requests, resetHistory]);

  useLayoutEffect(() => {
    const pending = olderScrollAnchorRef.current;
    if (!pending) return;
    olderScrollAnchorRef.current = null;
    if (pending.threadId !== selectedId) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const contentTop = messagesContentRef.current?.offsetTop ?? 0;
    const anchorEl = document.getElementById(`msg-${pending.msgId}`);
    if (anchorEl) {
      const containerRect = container.getBoundingClientRect();
      const nextOffsetTop = anchorEl.getBoundingClientRect().top - containerRect.top;
      const delta = nextOffsetTop - pending.prevOffsetTop;
      if (Math.abs(delta) > 0.5) {
        lastProgrammaticScrollAtRef.current = performance.now();
        container.scrollTop += delta;
      }
      virtualTimelineRef.current?.commitScrollAnchor(
        Math.max(0, container.scrollTop - contentTop),
        container.clientHeight || 720,
      );
      return;
    }
    const nextEntryOffset = virtualTimelineRef.current?.getEntryOffsetByMsgId(pending.msgId);
    if (
      nextEntryOffset !== null &&
      nextEntryOffset !== undefined &&
      pending.prevEntryOffset !== undefined
    ) {
      const delta = computeAnchorScrollDelta(pending.prevEntryOffset, nextEntryOffset);
      if (Math.abs(delta) > 0.5) {
        lastProgrammaticScrollAtRef.current = performance.now();
        container.scrollTop += delta;
      }
    }
    virtualTimelineRef.current?.commitScrollAnchor(
      Math.max(0, container.scrollTop - contentTop),
      container.clientHeight || 720,
    );
  }, [messages, selectedId]);

  const loadOlderMessages = useCallback(async () => {
    if (!selectedId || !authed || !hasMoreHistory || messages.length === 0) return;
    const request = requests.begin();
    if (!request) return;
    stickToBottomRef.current = false;
    const oldest = messages[0];
    const prevCursor = lastOlderCursorRef.current;
    lastOlderCursorRef.current = oldest.msg_id;

    const spinnerTimer = window.setTimeout(() => {
      if (request.active()) {
        setLoadingOlder(true);
      }
    }, 120);
    try {
      const page = await bridge.loadMessages(selectedId, oldest.ts, false, oldest.msg_id);
      if (!request.active() || selectedIdRef.current !== selectedId) return;
      const liveIds = new Set(messagesRef.current.map((m) => m.msg_id));
      const freshRows = page.messages.filter((m) => !liveIds.has(m.msg_id));
      if (freshRows.length > 0) {
        const container = scrollContainerRef.current;
        if (container) {
          const containerRect = container.getBoundingClientRect();
          const msgNodes = container.querySelectorAll<HTMLElement>("[id^='msg-']");
          let anchor: {
            threadId: string;
            msgId: string;
            prevOffsetTop: number;
            prevEntryOffset?: number;
          } | null = null;
          for (const node of msgNodes) {
            const rect = node.getBoundingClientRect();
            if (rect.bottom > containerRect.top + 1) {
              const mid = node.id.slice(4);
              const entryOff = virtualTimelineRef.current?.getEntryOffsetByMsgId(mid);
              anchor = {
                threadId: selectedId,
                msgId: mid,
                prevOffsetTop: rect.top - containerRect.top,
                prevEntryOffset: entryOff ?? undefined,
              };
              break;
            }
          }
          olderScrollAnchorRef.current = anchor;
          if (anchor && anchor.prevEntryOffset !== undefined) {
            virtualTimelineRef.current?.preparePrependAnchor(anchor.msgId, anchor.prevEntryOffset);
          }
        }
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.msg_id));
          const fresh = page.messages.filter((m) => !seen.has(m.msg_id));
          if (fresh.length === 0) {
            olderScrollAnchorRef.current = null;
            return prev;
          }
          return dedupeOptimisticPollMessages([...fresh, ...prev].sort(compareMessages));
        });
        setHasMoreHistory(page.has_more);
      } else {
        setHasMoreHistory(page.has_more && prevCursor !== oldest.msg_id);
      }
    } catch (err) {
      if (request.active()) showError(err);
    } finally {
      window.clearTimeout(spinnerTimer);
      if (request.finish()) setLoadingOlder(false);
    }
  }, [
    selectedId, authed, selectedIdRef, messages, messagesRef, hasMoreHistory, setHasMoreHistory,
    setMessages, showError, scrollContainerRef, messagesContentRef, lastProgrammaticScrollAtRef,
    virtualTimelineRef, stickToBottomRef, requests,
  ]);

  return { loadOlderMessages, loadingOlder, resetHistory };
}
