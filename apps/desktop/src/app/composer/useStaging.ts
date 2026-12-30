import { useCallback, useLayoutEffect } from "react";
import {
  diffRevocableAttachmentUrls, removeStagedAttachmentAt, type OutboxByThread,
} from "../../utils/outboxState";
import type { PendingAttachment } from "../../types";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "./useOutbox";

interface Inputs {
  inbox: Pick<InboxModel, "selectedIdRef" | "messagesRef" | "serverClockOffsetMsRef">;
  outbox: Pick<OutboxModel,
    | "setPendingAttachments" | "setOutboxByThread" | "pendingAttachmentsRef"
    | "composerTarget" | "composerTargetRef" | "composerAttachments" | "outboxByThreadRef"
    | "reconciledOutboxIdsRef" | "reconciledOutboxTimersRef" | "lastOptimisticTsRef"
  >;
}

export function useStaging({
  inbox: { selectedIdRef, messagesRef, serverClockOffsetMsRef },
  outbox: {
    setPendingAttachments, setOutboxByThread, pendingAttachmentsRef, composerTarget,
    composerTargetRef, composerAttachments, outboxByThreadRef, reconciledOutboxIdsRef,
    reconciledOutboxTimersRef, lastOptimisticTsRef,
  },
}: Inputs) {
  const nextOptimisticTs = useCallback((targetThreadId?: string) => {
    const offset = Number.isFinite(serverClockOffsetMsRef.current)
      ? serverClockOffsetMsRef.current
      : 0;
    const estimatedNow = Date.now() + offset;
    let floor = estimatedNow;
    const prevOpt = lastOptimisticTsRef.current;
    if (prevOpt >= estimatedNow && prevOpt <= estimatedNow + 5_000) {
      floor = Math.max(floor, prevOpt + 1);
    }
    if (
      targetThreadId &&
      targetThreadId === selectedIdRef.current &&
      messagesRef.current.length > 0
    ) {
      const lastVisibleTs = messagesRef.current[messagesRef.current.length - 1]?.ts ?? 0;
      if (lastVisibleTs >= floor && lastVisibleTs <= estimatedNow + 5_000) {
        floor = lastVisibleTs + 1;
      }
    }
    lastOptimisticTsRef.current = floor;
    return floor;
  }, []);

  const commitOutbox = useCallback((next: OutboxByThread) => {
    outboxByThreadRef.current = next;
    setOutboxByThread(next);
  }, []);

  const markOutboxReconciled = useCallback((tempId: string) => {
    reconciledOutboxIdsRef.current.add(tempId);
    const prevTimer = reconciledOutboxTimersRef.current.get(tempId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timerId = window.setTimeout(() => {
      reconciledOutboxIdsRef.current.delete(tempId);
      reconciledOutboxTimersRef.current.delete(tempId);
    }, 120_000);
    reconciledOutboxTimersRef.current.set(tempId, timerId);
  }, []);

  const clearReconciledOutboxTracking = useCallback(() => {
    for (const timerId of reconciledOutboxTimersRef.current.values()) {
      window.clearTimeout(timerId);
    }
    reconciledOutboxTimersRef.current.clear();
    reconciledOutboxIdsRef.current.clear();
  }, []);

  const replacePendingAttachments = useCallback((next: PendingAttachment[]) => {
    const prev = pendingAttachmentsRef.current;
    for (const url of diffRevocableAttachmentUrls(prev, next)) {
      URL.revokeObjectURL(url);
    }
    pendingAttachmentsRef.current = next;
    setPendingAttachments(next);
  }, []);

  const removePendingAttachment = useCallback((index: number) => {
    const res = removeStagedAttachmentAt(pendingAttachmentsRef.current, index);
    for (const url of res.revokedUrls) {
      URL.revokeObjectURL(url);
    }
    if (res.next !== pendingAttachmentsRef.current) {
      pendingAttachmentsRef.current = res.next;
      setPendingAttachments(res.next);
    }
  }, []);

  const removeComposerAttachment = useCallback((index: number) => {
    if (composerTargetRef.current !== composerTarget) return;
    const item = composerAttachments[index];
    if (item) removePendingAttachment(pendingAttachmentsRef.current.indexOf(item));
  }, [composerAttachments, composerTarget, removePendingAttachment]);

  const clearComposerAttachments = useCallback(() => {
    if (composerTargetRef.current !== composerTarget) return;
    replacePendingAttachments(pendingAttachmentsRef.current.filter((item) => !composerAttachments.includes(item)));
  }, [composerAttachments, composerTarget, replacePendingAttachments]);

  useLayoutEffect(() => {
    const items = pendingAttachmentsRef.current;
    const kept = items.filter(({ memeTarget }) => !memeTarget || (
      memeTarget.accountUid === composerTarget.accountUid && memeTarget.threadId === composerTarget.threadId
    ));
    if (kept.length !== items.length) replacePendingAttachments(kept);
  }, [composerTarget.accountUid, composerTarget.threadId, replacePendingAttachments]);

  return {
    nextOptimisticTs, commitOutbox, markOutboxReconciled, clearReconciledOutboxTracking,
    replacePendingAttachments, removePendingAttachment, removeComposerAttachment,
    clearComposerAttachments,
  };
}

export type StagingModel = ReturnType<typeof useStaging>;
