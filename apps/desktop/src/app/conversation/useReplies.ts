import { useRef, useState } from "react";
import type { MessageDto } from "../../types";

export function useReplies() {
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  const [replyFocusSeq, setReplyFocusSeq] = useState(0);

  const [activeThreadRootId, setActiveThreadRootId] = useState<string | null>(null);
  const [localThreadLinks, setLocalThreadLinks] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem("litechat.threadLinks");
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });

  const persistLocalThreadLinkRef = useRef<
    (msgId: string, rootMsgId: string, replaceTempId?: string) => void
  >(() => undefined);

  const replyGraphRef = useRef<{
    byId: Map<string, MessageDto>;
    resolveRoot: (msgId: string) => string;
    repliesByRoot: Record<string, MessageDto[]>;
  } | null>(null);

  const activeThreadRootIdRef = useRef<string | null>(activeThreadRootId);

  activeThreadRootIdRef.current = activeThreadRootId;

  return {
    replyTo, setReplyTo, replyFocusSeq, setReplyFocusSeq, activeThreadRootId, setActiveThreadRootId,
    localThreadLinks, setLocalThreadLinks, persistLocalThreadLinkRef, replyGraphRef,
    activeThreadRootIdRef,
  };
}

export type RepliesModel = ReturnType<typeof useReplies>;
