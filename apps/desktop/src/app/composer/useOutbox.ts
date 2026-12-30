import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "../../bridge";
import {
  visibleDraftAttachments, type DraftAttachment, type MemeDestination,
} from "../../utils/memeDraft";
import { createTextQueue } from "../../features/outbox";
import { type OutboxByThread } from "../../utils/outboxState";
import type { PendingAttachment } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";

interface Inputs {
  account: Pick<AccountModel, "authed" | "myProfile">;
  inbox: Pick<InboxModel, "selectedId">;
  replies: Pick<RepliesModel, "activeThreadRootId">;
}

export function useOutbox({
  account: { authed, myProfile },
  inbox: { selectedId },
  replies: { activeThreadRootId },
}: Inputs) {
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [outboxByThread, setOutboxByThread] = useState<OutboxByThread>({});

  const pendingAttachmentsRef = useRef<DraftAttachment[]>(pendingAttachments);
  const composerTarget = useMemo<MemeDestination>(() => ({
    accountUid: authed ? myProfile?.uid ?? (isTauri() ? "" : "demo") : "",
    threadId: selectedId ?? "",
    rootMsgId: activeThreadRootId,
  }), [authed, myProfile?.uid, selectedId, activeThreadRootId]);
  const composerTargetRef = useRef(composerTarget);
  composerTargetRef.current = composerTarget;
  const composerAttachments = useMemo(
    () => visibleDraftAttachments(pendingAttachments, composerTarget),
    [pendingAttachments, composerTarget],
  );
  const outboxByThreadRef = useRef<OutboxByThread>(outboxByThread);
  const reconciledOutboxIdsRef = useRef<Set<string>>(new Set());
  const reconciledOutboxTimersRef = useRef<Map<string, number>>(new Map());

  const outboxSeqRef = useRef(0);
  const lastOptimisticTsRef = useRef(0);

  const [textQueue] = useState(createTextQueue);
  useLayoutEffect(() => textQueue.reset, [textQueue, authed, myProfile?.uid]);

  pendingAttachmentsRef.current = pendingAttachments;

  return {
    setPendingAttachments, outboxByThread, setOutboxByThread, pendingAttachmentsRef, composerTarget,
    composerTargetRef, composerAttachments, outboxByThreadRef, reconciledOutboxIdsRef,
    reconciledOutboxTimersRef, outboxSeqRef, lastOptimisticTsRef, textQueue,
  };
}

export type OutboxModel = ReturnType<typeof useOutbox>;
