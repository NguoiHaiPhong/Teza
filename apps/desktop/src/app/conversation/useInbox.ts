import { useMemo, useRef, useState } from "react";
import { type CachedThreadPage } from "../../utils/threadPageCache";
import {
  chatStore, useChatMessages, useChatSelectedId, useChatThreads, useChatThread,
} from "../../stores/chatStore";
import type { MessageDto, ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";

interface Inputs {
  popoutThreadId: string | null;
  popoutTitleHint: string;
  environment: Pick<EnvironmentModel, "isPopoutMode">;
}

export function useInbox({
  popoutThreadId, popoutTitleHint,
  environment: { isPopoutMode },
}: Inputs) {
  const threads = useChatThreads();
  const setThreads = chatStore.setThreads;

  const selectedId = useChatSelectedId();
  const setSelectedId = chatStore.setSelectedId;
  const messages = useChatMessages();
  const setMessages = chatStore.setMessages;
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [hasNewerHistory, setHasNewerHistory] = useState(false);

  const [typingByThread, setTypingByThread] = useState<
    Record<string, Array<{ senderId: string; ts: number }>>
  >({});

  const found = useChatThread(selectedId);
  const activeThread = useMemo(() => {
    if (found) return found;
    if (isPopoutMode && popoutThreadId && selectedId === popoutThreadId) {
      const fallback: ThreadDto = {
        id: popoutThreadId,
        kind: popoutThreadId === "cloud-me" ? "cloud" : "direct",
        title: popoutTitleHint || popoutThreadId,
        avatar: "",
        last_preview: "",
        last_ts: 0,
        unread_count: 0,
        is_pinned: false,
        is_muted: false,
        is_archived: false,
        is_hidden: false,
        is_low_priority: false,
      };
      return fallback;
    }
    return null;
  }, [found, selectedId, isPopoutMode, popoutThreadId, popoutTitleHint]);

  const selectedIdRef = useRef<string | null>(null);
  const messagesRef = useRef<MessageDto[]>(messages);

  const threadsRef = useRef<ThreadDto[]>(threads);

  const serverClockOffsetMsRef = useRef<number>(0);

  const pendingOpenThreadIdRef = useRef<string | null>(null);
  const hasNewerHistoryRef = useRef(false);

  const silentSyncInFlightRef = useRef<boolean>(false);
  const threadsListTimerRef = useRef<number | null>(null);
  const threadsListInFlightRef = useRef<boolean>(false);
  const threadsListQueuedRef = useRef<boolean>(false);
  const threadsListGenRef = useRef<number>(0);

  const openThreadByIdRef = useRef<(tid: string) => void>(() => undefined);

  const recentThreadPagesRef = useRef<Map<string, CachedThreadPage>>(new Map());

  selectedIdRef.current = selectedId;
  messagesRef.current = messages;

  threadsRef.current = threads;

  hasNewerHistoryRef.current = hasNewerHistory;

  return {
    threads, setThreads, selectedId, setSelectedId, messages, setMessages, hasMoreHistory,
    setHasMoreHistory, hasNewerHistory, setHasNewerHistory, setTypingByThread, typingByThread,
    activeThread, selectedIdRef, messagesRef, threadsRef, serverClockOffsetMsRef,
    pendingOpenThreadIdRef, hasNewerHistoryRef, silentSyncInFlightRef, threadsListTimerRef,
    threadsListInFlightRef, threadsListQueuedRef, threadsListGenRef, openThreadByIdRef,
    recentThreadPagesRef,
  };
}

export type InboxModel = ReturnType<typeof useInbox>;
