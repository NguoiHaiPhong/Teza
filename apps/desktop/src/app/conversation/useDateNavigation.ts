import { useCallback, useEffect, useRef } from "react";
import { bridge } from "../../bridge";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import {
  findMessageForLocalDate, formatLocalInputDate, parseLocalDateToStartMs,
} from "../../utils/chatNavigation";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "./useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewportModel } from "./useViewport";
import type { MessageNavigationModel } from "./useMessageNavigation";
import type { VisibleHistoryModel } from "./useVisibleHistory";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel,
    | "selectedId" | "setMessages" | "setHasMoreHistory" | "setHasNewerHistory"
    | "selectedIdRef" | "serverClockOffsetMsRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  viewport: Pick<ViewportModel,
    | "setShowScrollDown" | "datePickerOpen" | "setDatePickerOpen" | "setDatePickerValue"
    | "dateJumpBusy" | "setDateJumpBusy" | "setVisitedMentionIds" | "virtualTimelineRef"
    | "floatingDatePillRef" | "messagesContentRef" | "stickToBottomRef"
    | "lastProgrammaticScrollAtRef" | "cancelOlderHistoryRef"
  >;
  messageNavigation: Pick<MessageNavigationModel, "deferJump" | "jumpToMsg">;
  visibleHistory: Pick<VisibleHistoryModel,
    | "visibleMessages" | "availableMessageDays" | "unreadMentionIds"
  >;
}

export function useDateNavigation({
  environment: { t },
  feedback: { showError },
  inbox: {
    selectedId, setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef,
    serverClockOffsetMsRef,
  },
  outbox: { outboxByThreadRef },
  viewport: {
    setShowScrollDown, datePickerOpen, setDatePickerOpen, setDatePickerValue, dateJumpBusy,
    setDateJumpBusy, setVisitedMentionIds, virtualTimelineRef, floatingDatePillRef,
    messagesContentRef, stickToBottomRef, lastProgrammaticScrollAtRef, cancelOlderHistoryRef,
  },
  messageNavigation: { deferJump, jumpToMsg },
  visibleHistory: { visibleMessages, availableMessageDays, unreadMentionIds },
}: Inputs) {
  const dateJumpSeqRef = useRef(0);
  const updateFloatingDateFromScroll = useCallback((el: HTMLDivElement) => {
    const contentTopOffset = messagesContentRef.current?.offsetTop ?? 0;
    const relScrollTop = Math.max(0, el.scrollTop - contentTopOffset + 16);
    const picked = virtualTimelineRef.current?.getFirstVisibleMeta(relScrollTop);
    let key = picked?.dayKeyStr ?? "";
    let ts = picked?.firstMsgTs ?? 0;

    if (!key || ts <= 0) {
      const content = messagesContentRef.current;
      if (!content) return;
      const anchors = content.querySelectorAll<HTMLElement>("[data-date-anchor]");
      if (anchors.length === 0) {
        floatingDatePillRef.current?.update("", 0, false);
        return;
      }
      const containerTop = el.getBoundingClientRect().top;
      let activeAnchor: HTMLElement | null = null;
      for (const node of anchors) {
        if (node.getBoundingClientRect().top <= containerTop + 16) {
          activeAnchor = node;
        } else {
          break;
        }
      }
      const fallback = activeAnchor ?? anchors[0];
      key = fallback.dataset.dateAnchor || "";
      ts = Number(fallback.dataset.dateTs || "0");
    }

    const scrolledEnough = el.scrollHeight - el.clientHeight > 120;
    floatingDatePillRef.current?.update(key, ts, scrolledEnough);
  }, []);

  const openDatePickerForTs = useCallback(
    (ts?: number) => {
      const refTs =
        ts ||
        floatingDatePillRef.current?.getCurrentTs() ||
        availableMessageDays[availableMessageDays.length - 1]?.ts ||
        Date.now();
      setDatePickerValue(formatLocalInputDate(refTs));
      setDatePickerOpen((prev) => !prev);
    },
    [availableMessageDays],
  );

  const handleCloseDatePicker = useCallback(() => {
    setDatePickerOpen(false);
  }, []);

  const handleJumpToDate = useCallback(
    async (yyyyMmDd: string) => {
      if (!selectedId || !yyyyMmDd.trim() || dateJumpBusy) return;
      const inLoaded = findMessageForLocalDate(visibleMessages, yyyyMmDd, false);
      if (inLoaded) {
        setDatePickerOpen(false);
        floatingDatePillRef.current?.hide();
        void jumpToMsg(inLoaded.msg_id);
        return;
      }
      const startMs = parseLocalDateToStartMs(yyyyMmDd);
      if (startMs === null) return;
      const seq = ++dateJumpSeqRef.current;
      const targetTid = selectedId;
      setDateJumpBusy(true);
      try {
        const around = await bridge.loadMessagesAround(targetTid, startMs + 12 * 3600 * 1000);
        if (dateJumpSeqRef.current !== seq || selectedIdRef.current !== targetTid) return;
        const cleanLoaded = dedupeOptimisticPollMessages(around.messages);
        if (cleanLoaded.length === 0) {
          showError(t("jumpToDateNotFound"));
          return;
        }
        cancelOlderHistoryRef.current?.();
        stickToBottomRef.current = false;
        lastProgrammaticScrollAtRef.current = performance.now();
        setMessages(
          mergeOutboxIntoMessages(
            targetTid,
            cleanLoaded,
            outboxByThreadRef.current,
            serverClockOffsetMsRef.current,
          ),
        );
        setHasMoreHistory(Boolean(around.has_more));
        setHasNewerHistory(Boolean(around.has_newer));
        if (around.has_newer) setShowScrollDown(true);
        const target = findMessageForLocalDate(cleanLoaded, yyyyMmDd, true) ?? cleanLoaded[0];
        setDatePickerOpen(false);
        floatingDatePillRef.current?.hide();
        if (target) {
          deferJump(target.msg_id, 60);
        }
      } catch (err) {
        if (dateJumpSeqRef.current === seq && selectedIdRef.current === targetTid) {
          showError(err);
        }
      } finally {
        if (dateJumpSeqRef.current === seq) {
          setDateJumpBusy(false);
        }
      }
    },
    [selectedId, dateJumpBusy, visibleMessages, jumpToMsg, deferJump, showError, t],
  );

  const handleJumpToNextUnreadMention = useCallback(() => {
    const nextId = unreadMentionIds[0];
    if (!nextId) return;
    setVisitedMentionIds((prev) => {
      if (prev.has(nextId)) return prev;
      const next = new Set(prev);
      next.add(nextId);
      return next;
    });
    void jumpToMsg(nextId);
  }, [unreadMentionIds, jumpToMsg]);

  useEffect(() => {
    if (!datePickerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDatePickerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [datePickerOpen]);

  return {
    updateFloatingDateFromScroll, openDatePickerForTs, handleCloseDatePicker, handleJumpToDate,
    handleJumpToNextUnreadMention,
  };
}

export type DateNavigationModel = ReturnType<typeof useDateNavigation>;
