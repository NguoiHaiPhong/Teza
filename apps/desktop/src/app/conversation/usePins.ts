import { useRef, useState } from "react";
import type { MessageDto } from "../../types";

export function usePins() {
  const [pinnedMessages, setPinnedMessages] = useState<MessageDto[]>([]);
  const [pinnedIdx, setPinnedIdx] = useState(0);
  const [pinnedListOpen, setPinnedListOpen] = useState(false);
  const [dismissedPinBannerByThread, setDismissedPinBannerByThread] = useState<
    Record<string, string[]>
  >({});
  const [confirmUnpinId, setConfirmUnpinId] = useState<string | null>(null);
  const [pinnedFilterQuery, setPinnedFilterQuery] = useState("");

  const pinnedBarRef = useRef<HTMLDivElement | null>(null);

  const pinnedMsgIdsRef = useRef<Set<string>>(new Set());

  pinnedMsgIdsRef.current = new Set(pinnedMessages.map((p) => p.msg_id));

  return {
    pinnedMessages, setPinnedMessages, pinnedIdx, setPinnedIdx, pinnedListOpen, setPinnedListOpen,
    dismissedPinBannerByThread, setDismissedPinBannerByThread, confirmUnpinId, setConfirmUnpinId,
    pinnedFilterQuery, setPinnedFilterQuery, pinnedBarRef, pinnedMsgIdsRef,
  };
}

export type PinsModel = ReturnType<typeof usePins>;
