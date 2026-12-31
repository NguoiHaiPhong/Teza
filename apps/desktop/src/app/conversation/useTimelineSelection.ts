import { useEffect, useMemo } from "react";
import { getEntrySelectableMsgIds } from "../../utils/dragMessageSelect";
import { useTimelineDragSelect } from "../../hooks/useTimelineDragSelect";
import type { MessageDto } from "../../types";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "./useInbox";
import type { RepliesModel } from "./useReplies";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { ViewportModel } from "./useViewport";
import type { PreferencesModel } from "../settings/usePreferences";
import type { OverlayStateModel } from "../shell/useOverlayState";
import type { RailActionsModel } from "../sidebar/useRailActions";
import type { TimelineLayoutModel } from "./useTimelineLayout";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "selectedId" | "activeThread">;
  replies: Pick<RepliesModel, "activeThreadRootId" | "replyGraphRef">;
  actionsState: Pick<ActionsStateModel,
    | "selectMode" | "setSelectMode" | "selectedMsgIds" | "setSelectedMsgIds"
    | "lastSelectAnchorMsgIdRef" | "orderedSelectableMsgIdsRef"
  >;
  viewport: Pick<ViewportModel,
    | "virtualTimelineRef" | "scrollRafRef" | "scrollContainerRef" | "messagesContentRef"
    | "stickToBottomRef"
  >;
  preferences: Pick<PreferencesModel, "blockedStickersCfg">;
  overlayState: OverlayStateModel;
  railActions: Pick<RailActionsModel, "chatStageVisible">;
  timelineLayout: Pick<TimelineLayoutModel, "replyGraph" | "msgIdToEntryIndex" | "timelineMeta">;
}

export function useTimelineSelection({
  account: { authed },
  lockState: { effectiveLocked },
  inbox: { selectedId, activeThread },
  replies: { activeThreadRootId, replyGraphRef },
  actionsState: {
    selectMode, setSelectMode, selectedMsgIds, setSelectedMsgIds, lastSelectAnchorMsgIdRef,
    orderedSelectableMsgIdsRef,
  },
  viewport: {
    virtualTimelineRef, scrollRafRef, scrollContainerRef, messagesContentRef, stickToBottomRef,
  },
  preferences: { blockedStickersCfg },
  overlayState: { hasBlockingOverlay },
  railActions: { chatStageVisible },
  timelineLayout: { replyGraph, msgIdToEntryIndex, timelineMeta },
}: Inputs) {
  const { entrySelectableIds, orderedSelectableMsgIds } = useMemo(() => {
    const byEntry: string[][] = new Array(timelineMeta.length);
    const flat: string[] = [];
    for (let i = 0; i < timelineMeta.length; i++) {
      const ids = getEntrySelectableMsgIds(timelineMeta[i].entry, {
        blockedStickerRules: blockedStickersCfg.rules,
        blockedStickerMode: blockedStickersCfg.mode,
      });
      byEntry[i] = ids;
      for (const id of ids) {
        flat.push(id);
      }
    }
    return { entrySelectableIds: byEntry, orderedSelectableMsgIds: flat };
  }, [timelineMeta, blockedStickersCfg.rules, blockedStickersCfg.mode]);
  orderedSelectableMsgIdsRef.current = orderedSelectableMsgIds;

  const { handleTimelineMouseDown, handleTimelineClickCapture } = useTimelineDragSelect({
    enabled: Boolean(authed && !effectiveLocked && activeThread && !hasBlockingOverlay),
    selectMode,
    selectedMsgIds,
    scrollContainerRef,
    messagesContentRef,
    virtualTimelineRef,
    stickToBottomRef,
    entrySelectableIds,
    msgIdToEntryIndex,
    onSetSelectMode: setSelectMode,
    onSetSelectedMsgIds: setSelectedMsgIds,
    onUpdateLastAnchor: (msgId) => {
      lastSelectAnchorMsgIdRef.current = msgId;
    },
  });

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    virtualTimelineRef.current?.handleViewportResize(el.clientHeight || 720);
    const ro = new ResizeObserver(() => {
      virtualTimelineRef.current?.handleViewportResize(el.clientHeight || 720);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [selectedId, chatStageVisible]);

  const activeThreadRootMsg = useMemo(() => {
    if (!activeThreadRootId) return null;
    const hit = replyGraph.byId.get(activeThreadRootId);
    if (hit) return hit;
    const childList = replyGraph.repliesByRoot[activeThreadRootId];
    const firstQuote = childList?.[0]?.quote;
    if (!firstQuote) return null;
    return {
      msg_id: activeThreadRootId,
      thread_id: selectedId ?? "",
      sender_id: "",
      sender_name: firstQuote.sender_name || "Tin nhắn gốc",
      text: firstQuote.snippet,
      msg_type: "chat.text",
      ts: childList[0].ts,
      is_outgoing: false,
      is_recalled: false,
      is_pinned: false,
      quote: null,
      reactions: [],
      attachment_url: null,
      attachment_name: null,
    } satisfies MessageDto;
  }, [activeThreadRootId, replyGraph, selectedId]);

  replyGraphRef.current = replyGraph;

  return {
    handleTimelineClickCapture, handleTimelineMouseDown, activeThreadRootMsg,
  };
}

export type TimelineSelectionModel = ReturnType<typeof useTimelineSelection>;
