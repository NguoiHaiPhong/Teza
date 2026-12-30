import { useCallback } from "react";
import type { MessageDto } from "../../types";
import type { RepliesModel } from "../conversation/useReplies";

interface Inputs {
  replies: Pick<RepliesModel,
    | "setActiveThreadRootId" | "setLocalThreadLinks" | "persistLocalThreadLinkRef"
    | "replyGraphRef"
  >;
}

export function useReplyThreads({
  replies: {
    setActiveThreadRootId, setLocalThreadLinks, persistLocalThreadLinkRef, replyGraphRef,
  },
}: Inputs) {
  const handleOpenReplyThread = useCallback((target: MessageDto) => {
    const graph = replyGraphRef.current;
    if (!graph) {
      setActiveThreadRootId(target.msg_id);
      return;
    }
    const hasOwnReplies = (graph.repliesByRoot[target.msg_id]?.length ?? 0) > 0;
    const rootId =
      hasOwnReplies || !target.quote?.msg_id
        ? target.msg_id
        : graph.byId.has(target.quote.msg_id)
          ? graph.resolveRoot(target.quote.msg_id)
          : target.quote.msg_id;
    setActiveThreadRootId(rootId);
  }, []);

  const persistLocalThreadLink = useCallback((msgId: string, rootMsgId: string, replaceTempId?: string) => {
    setLocalThreadLinks((prev) => {
      const nextMap: Record<string, string> = { ...prev };
      if (replaceTempId && replaceTempId !== msgId) {
        delete nextMap[replaceTempId];
      }
      nextMap[msgId] = rootMsgId;
      const entries = Object.entries(nextMap).slice(-500);
      const next = Object.fromEntries(entries);
      try {
        localStorage.setItem("litechat.threadLinks", JSON.stringify(next));
      } catch {
      }
      return next;
    });
  }, []);

  persistLocalThreadLinkRef.current = persistLocalThreadLink;

  return {
    handleOpenReplyThread, persistLocalThreadLink,
  };
}

export type ReplyThreadsModel = ReturnType<typeof useReplyThreads>;
