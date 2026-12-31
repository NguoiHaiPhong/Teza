import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { bridge } from "../../bridge";
import type { MessageDto } from "../../types";
import type { TranslationKey } from "../../i18n";
import { resolveLocalQuoteTarget, type QuoteJumpHint } from "../../utils/quoteJump";
import { mergeOutboxIntoMessages, type OutboxByThread } from "../../utils/outboxState";
import { dedupeOptimisticPollMessages } from "../../utils/threadState";
import type { RecalledMessageDisplayMode } from "../../utils/recalledDisplay";

interface Options {
  selectedIdRef: RefObject<string | null>;
  messagesRef: RefObject<MessageDto[]>;
  outboxByThreadRef: RefObject<OutboxByThread>;
  serverClockOffsetMsRef?: RefObject<number>;
  stickToBottomRef?: RefObject<boolean>;
  lastProgrammaticScrollAtRef?: RefObject<number>;
  cancelOlderHistoryRef?: RefObject<(() => void) | null>;
  recalledDisplayModeRef: RefObject<RecalledMessageDisplayMode>;
  tRef: RefObject<(key: TranslationKey) => string>;
  scrollVirtualToMsgId: (id: string, align: "center") => boolean;
  handleRecalledDisplayModeChange: (mode: RecalledMessageDisplayMode) => void;
  showSocialNotice: (text: string, tone: "info", action: { label: string; onClick: () => void }) => void;
  showError: (err: unknown) => void;
  setMessages: (messages: MessageDto[]) => void;
  setHasMoreHistory: (value: boolean) => void;
  setHasNewerHistory: (value: boolean) => void;
  setShowScrollDown: (value: boolean) => void;
}

export function useMessageJump({
  selectedIdRef, messagesRef, outboxByThreadRef, serverClockOffsetMsRef,
  stickToBottomRef, lastProgrammaticScrollAtRef, cancelOlderHistoryRef,
  recalledDisplayModeRef, tRef,
  scrollVirtualToMsgId, handleRecalledDisplayModeChange, showSocialNotice, showError,
  setMessages, setHasMoreHistory, setHasNewerHistory, setShowScrollDown,
}: Options) {
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const inChatJumpSeq = useRef<number | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);
  const jumpRetryTimerRef = useRef<number | null>(null);
  const jumpSeqRef = useRef<number>(0);

  const disposeJump = useCallback(() => {
    jumpSeqRef.current++;
    if (jumpRetryTimerRef.current !== null) {
      window.clearTimeout(jumpRetryTimerRef.current);
      jumpRetryTimerRef.current = null;
    }
    if (jumpHighlightTimerRef.current !== null) {
      window.clearTimeout(jumpHighlightTimerRef.current);
      jumpHighlightTimerRef.current = null;
    }
  }, []);
  useLayoutEffect(() => disposeJump, [disposeJump]);

  const cancelJump = useCallback(() => {
    disposeJump();
    setHighlightedId(null);
  }, [disposeJump]);

  const cancelSearchJump = useCallback(() => {
    if (inChatJumpSeq.current === jumpSeqRef.current) cancelJump();
    inChatJumpSeq.current = null;
  }, [cancelJump]);

  const jumpToMsg = useCallback(
    async (msgId: string, fromSearch = false, hint?: QuoteJumpHint) => {
      const seq = ++jumpSeqRef.current;
      if (fromSearch) inChatJumpSeq.current = seq;
      if (jumpRetryTimerRef.current !== null) {
        window.clearTimeout(jumpRetryTimerRef.current);
        jumpRetryTimerRef.current = null;
      }
      const triggerHighlight = (targetId: string) => {
        if (fromSearch) return;
        setHighlightedId(targetId);
        if (jumpHighlightTimerRef.current !== null) {
          window.clearTimeout(jumpHighlightTimerRef.current);
        }
        jumpHighlightTimerRef.current = window.setTimeout(() => {
          jumpHighlightTimerRef.current = null;
          setHighlightedId(null);
        }, 1800);
      };
      const highlightEl = (targetId: string) => {
        const el = document.getElementById(`msg-${targetId}`);
        if (el) {
          if (stickToBottomRef) stickToBottomRef.current = false;
          if (lastProgrammaticScrollAtRef) lastProgrammaticScrollAtRef.current = performance.now();
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          triggerHighlight(targetId);
          return true;
        }
        if (scrollVirtualToMsgId(targetId, "center")) {
          if (stickToBottomRef) stickToBottomRef.current = false;
          if (lastProgrammaticScrollAtRef) lastProgrammaticScrollAtRef.current = performance.now();
          triggerHighlight(targetId);
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              if (jumpSeqRef.current !== seq) return;
              if (lastProgrammaticScrollAtRef) lastProgrammaticScrollAtRef.current = performance.now();
              document
                .getElementById(`msg-${targetId}`)
                ?.scrollIntoView({ behavior: "auto", block: "center" });
            });
          });
          return true;
        }
        return false;
      };
      const offerReveal = (targetId: string) => {
        showSocialNotice(tRef.current("recalledHiddenJumpNotice"), "info", {
          label: tRef.current("recalledShowAgainBtn"),
          onClick: () => {
            if (jumpSeqRef.current !== seq) return;
            handleRecalledDisplayModeChange("show");
            jumpRetryTimerRef.current = window.setTimeout(() => {
              if (jumpSeqRef.current === seq) void jumpToMsg(targetId);
            }, 60);
          },
        });
      };
      const localMatch = resolveLocalQuoteTarget(messagesRef.current, msgId, hint);
      if (localMatch) {
        if (localMatch.is_recalled && recalledDisplayModeRef.current === "hide") {
          offerReveal(localMatch.msg_id);
          return;
        }
        if (highlightEl(localMatch.msg_id)) return;
      } else if (msgId && msgId !== "0" && highlightEl(msgId)) {
        return;
      }
      if (recalledDisplayModeRef.current === "hide") {
        const localRecalled = messagesRef.current.find(
          (m) => m.msg_id === msgId && m.is_recalled,
        );
        if (localRecalled) {
          offerReveal(msgId);
          return;
        }
      }
      const tid = selectedIdRef.current;
      if (!tid) return;
      try {
        const found = await bridge.getMessageById(tid, msgId, hint);
        if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
        if (found) {
          const resolvedId = found.msg_id || msgId;
          if (found.is_recalled && recalledDisplayModeRef.current === "hide") {
            offerReveal(resolvedId);
            return;
          }
          const around = await bridge.loadMessagesAround(tid, found.ts);
          if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
          cancelOlderHistoryRef?.current?.();
          if (stickToBottomRef) stickToBottomRef.current = false;
          if (lastProgrammaticScrollAtRef) lastProgrammaticScrollAtRef.current = performance.now();
          setMessages(
            mergeOutboxIntoMessages(
              tid,
              dedupeOptimisticPollMessages(around.messages),
              outboxByThreadRef.current,
              serverClockOffsetMsRef?.current ?? 0,
            ),
          );
          setHasMoreHistory(Boolean(around.has_more));
          setHasNewerHistory(Boolean(around.has_newer));
          if (around.has_newer) {
            setShowScrollDown(true);
          }
          if (jumpRetryTimerRef.current !== null) {
            window.clearTimeout(jumpRetryTimerRef.current);
          }
          const tryScrollAndHighlight = (attempt: number) => {
            jumpRetryTimerRef.current = null;
            if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
            if (highlightEl(resolvedId)) return;
            if (attempt < 4) {
              jumpRetryTimerRef.current = window.setTimeout(() => {
                tryScrollAndHighlight(attempt + 1);
              }, 80);
            }
          };
          jumpRetryTimerRef.current = window.setTimeout(() => {
            tryScrollAndHighlight(0);
          }, 60);
        } else {
          showError(tRef.current("jumpToMsgNotFound"));
        }
      } catch (err) {
        if (jumpSeqRef.current !== seq || selectedIdRef.current !== tid) return;
        showError(err);
      }
    },
    [
      showError, showSocialNotice, handleRecalledDisplayModeChange, scrollVirtualToMsgId,
      selectedIdRef, messagesRef, outboxByThreadRef, serverClockOffsetMsRef,
      stickToBottomRef, lastProgrammaticScrollAtRef, cancelOlderHistoryRef,
      recalledDisplayModeRef, tRef,
      setMessages, setHasMoreHistory, setHasNewerHistory, setShowScrollDown,
    ],
  );

  // Let a blocking pane close before looking up the target in the main list.
  const deferJump = useCallback((msgId: string, delay: number, hint?: QuoteJumpHint) => {
    if (jumpRetryTimerRef.current !== null) window.clearTimeout(jumpRetryTimerRef.current);
    const expected = selectedIdRef.current;
    const seq = ++jumpSeqRef.current;
    jumpRetryTimerRef.current = window.setTimeout(() => {
      jumpRetryTimerRef.current = null;
      if (jumpSeqRef.current === seq && selectedIdRef.current === expected) {
        void jumpToMsg(msgId, false, hint);
      }
    }, delay);
  }, [jumpToMsg, selectedIdRef]);

  return { jumpToMsg, deferJump, cancelJump, cancelSearchJump, highlightedId };
}
