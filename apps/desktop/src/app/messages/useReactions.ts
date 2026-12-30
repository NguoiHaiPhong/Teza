import { useCallback } from "react";
import { bridge } from "../../bridge";
import {
  applyOptimisticReaction, applyOptimisticRemoveOwnReactions, applyOptimisticTapReaction,
  normalizeReactionEmoji, normalizeReactions, reconcileUpdatedMessage,
} from "../../utils/threadState";
import type { MessageDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { ActionsStateModel } from "./useActionsState";

interface Inputs {
  account: Pick<AccountModel, "myProfileRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "setMessages" | "selectedIdRef">;
  actionsState: Pick<ActionsStateModel,
    | "reactionSeqCounterRef" | "reactionSeqByMsgRef" | "reactionQueueByMsgRef"
  >;
}

export function useReactions({
  account: { myProfileRef },
  feedback: { showError },
  inbox: { setMessages, selectedIdRef },
  actionsState: { reactionSeqCounterRef, reactionSeqByMsgRef, reactionQueueByMsgRef },
}: Inputs) {
  const handleReactMessage = useCallback(
    (target: MessageDto, emoji: string) => {
      const threadId = target.thread_id || selectedIdRef.current;
      const canonicalEmoji = normalizeReactionEmoji(emoji);
      if (!threadId || !canonicalEmoji || target.is_recalled || target.send_status) return;

      const msgKey = `${threadId}:${target.msg_id}`;
      const seq = ++reactionSeqCounterRef.current;
      reactionSeqByMsgRef.current.set(msgKey, seq);
      const prevReactions = normalizeReactions(target.reactions);

      setMessages((list) =>
        list.map((m) =>
          m.msg_id === target.msg_id
            ? { ...m, reactions: applyOptimisticReaction(m.reactions, canonicalEmoji) }
            : m,
        ),
      );

      void bridge
        .reactMessage(threadId, target.msg_id, canonicalEmoji)
        .then((updated) => {
          if (reactionSeqByMsgRef.current.get(msgKey) !== seq) return;
          reactionSeqByMsgRef.current.delete(msgKey);
          if (selectedIdRef.current === updated.thread_id) {
            setMessages((list) => reconcileUpdatedMessage(list, updated));
          }
        })
        .catch((err) => {
          if (reactionSeqByMsgRef.current.get(msgKey) === seq) {
            reactionSeqByMsgRef.current.delete(msgKey);
            if (selectedIdRef.current === threadId) {
              setMessages((list) =>
                list.map((m) =>
                  m.msg_id === target.msg_id ? { ...m, reactions: prevReactions } : m,
                ),
              );
            }
          }
          showError(err);
        });
    },
    [showError],
  );

  const handleTapReaction = useCallback(
    (target: MessageDto, emoji: string) => {
      const threadId = target.thread_id || selectedIdRef.current;
      const canonicalEmoji = normalizeReactionEmoji(emoji);
      if (!threadId || !canonicalEmoji || target.is_recalled || target.send_status) return;

      const msgKey = `${threadId}:${target.msg_id}`;
      const seq = ++reactionSeqCounterRef.current;
      reactionSeqByMsgRef.current.set(msgKey, seq);

      setMessages((list) =>
        list.map((m) =>
          m.msg_id === target.msg_id
            ? {
                ...m,
                ...applyOptimisticTapReaction(m, canonicalEmoji, myProfileRef.current?.uid),
              }
            : m,
        ),
      );

      const prevQueue = reactionQueueByMsgRef.current.get(msgKey) ?? Promise.resolve();
      const nextTask = prevQueue
        .catch(() => {})
        .then(async () => {
          try {
            const updated = await bridge.tapReaction(threadId, target.msg_id, canonicalEmoji);
            if (reactionSeqByMsgRef.current.get(msgKey) !== seq) return;
            reactionSeqByMsgRef.current.delete(msgKey);
            if (selectedIdRef.current === updated.thread_id) {
              setMessages((list) => reconcileUpdatedMessage(list, updated));
            }
          } catch (err) {
            if (reactionSeqByMsgRef.current.get(msgKey) === seq) {
              reactionSeqByMsgRef.current.delete(msgKey);
              try {
                const fresh = await bridge.getMessageById(threadId, target.msg_id);
                if (fresh && selectedIdRef.current === fresh.thread_id) {
                  setMessages((list) => reconcileUpdatedMessage(list, fresh));
                }
              } catch {
              }
            }
            showError(err);
          }
        });
      reactionQueueByMsgRef.current.set(msgKey, nextTask);
      void nextTask.finally(() => {
        if (reactionQueueByMsgRef.current.get(msgKey) === nextTask) {
          reactionQueueByMsgRef.current.delete(msgKey);
        }
      });
    },
    [showError],
  );

  const handleRemoveReactions = useCallback(
    (target: MessageDto) => {
      const threadId = target.thread_id || selectedIdRef.current;
      if (!threadId || target.is_recalled || target.send_status) return;

      const msgKey = `${threadId}:${target.msg_id}`;
      const seq = ++reactionSeqCounterRef.current;
      reactionSeqByMsgRef.current.set(msgKey, seq);

      setMessages((list) =>
        list.map((m) =>
          m.msg_id === target.msg_id
            ? {
                ...m,
                ...applyOptimisticRemoveOwnReactions(m, myProfileRef.current?.uid),
              }
            : m,
        ),
      );

      const prevQueue = reactionQueueByMsgRef.current.get(msgKey) ?? Promise.resolve();
      const nextTask = prevQueue
        .catch(() => {})
        .then(async () => {
          try {
            const updated = await bridge.removeReactions(threadId, target.msg_id);
            if (reactionSeqByMsgRef.current.get(msgKey) !== seq) return;
            reactionSeqByMsgRef.current.delete(msgKey);
            if (selectedIdRef.current === updated.thread_id) {
              setMessages((list) => reconcileUpdatedMessage(list, updated));
            }
          } catch (err) {
            if (reactionSeqByMsgRef.current.get(msgKey) === seq) {
              reactionSeqByMsgRef.current.delete(msgKey);
              try {
                const fresh = await bridge.getMessageById(threadId, target.msg_id);
                if (fresh && selectedIdRef.current === fresh.thread_id) {
                  setMessages((list) => reconcileUpdatedMessage(list, fresh));
                }
              } catch {
              }
            }
            showError(err);
          }
        });
      reactionQueueByMsgRef.current.set(msgKey, nextTask);
      void nextTask.finally(() => {
        if (reactionQueueByMsgRef.current.get(msgKey) === nextTask) {
          reactionQueueByMsgRef.current.delete(msgKey);
        }
      });
    },
    [showError],
  );

  return {
    handleReactMessage, handleTapReaction, handleRemoveReactions,
  };
}

export type ReactionsModel = ReturnType<typeof useReactions>;
