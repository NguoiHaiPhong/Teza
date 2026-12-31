import { useCallback, useRef } from "react";
import { bridge } from "../../bridge";
import { aiStreamStore } from "../../stores/aiStreamStore";
import { isRevocableBlobUrl, removeOutboxEntriesForThread } from "../../utils/outboxState";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { ViewerModel } from "../media/useViewer";
import type { DetailsModel } from "../drawer/useDetails";
import type { MembershipModel } from "./useMembership";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { PinsModel } from "../conversation/usePins";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { MessageQueryModel } from "../search/useMessageQuery";
import type { DraftsModel } from "../composer/useDrafts";
import type { BuzzModel } from "../notifications/useBuzz";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { StagingModel } from "../composer/useStaging";
import type { DraftStorageModel } from "../composer/useDraftStorage";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  foldersState: Pick<FoldersStateModel, "setCustomFolders">;
  inbox: Pick<InboxModel,
    | "setThreads" | "setSelectedId" | "setMessages" | "setHasMoreHistory"
    | "setHasNewerHistory" | "selectedIdRef" | "threadsRef" | "recentThreadPagesRef"
  >;
  replies: Pick<RepliesModel, "setReplyTo" | "setActiveThreadRootId">;
  outbox: Pick<OutboxModel, "outboxByThreadRef">;
  viewer: Pick<ViewerModel, "setLightboxState">;
  details: Pick<DetailsModel,
    | "setDrawerOpen" | "setThreadDetails" | "setGroupMembersCache" | "detailsFetchKeyRef"
    | "detailsInFlightRef"
  >;
  membership: Pick<MembershipModel,
    | "setLeaveGroupTarget" | "setLeaveGroupSilent" | "setLeaveGroupBusy"
    | "setLeaveGroupError" | "setDeleteThreadTarget" | "setKickTarget" | "setAddMembersOpen"
    | "recentlyLeftGroupIdsRef" | "recentlyLeftTimersRef"
  >;
  shareDialogs: Pick<ShareDialogsModel,
    | "setCreateReminderOpen" | "setSendContactCardOpen" | "setCreatePollOpen"
    | "setForwardMessages" | "setForwardCaptureAttachment"
  >;
  actionsState: Pick<ActionsStateModel,
    | "setDeleteForEveryoneTarget" | "setSelectMode" | "setSelectedMsgIds"
  >;
  pins: Pick<PinsModel, "setPinnedMessages" | "setPinnedListOpen">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  viewport: Pick<ViewportModel,
    | "setUnreadBelow" | "setUnreadDividerCount" | "setUnreadWatermarkTs"
    | "pendingMarkReadRef"
  >;
  messageQuery: Pick<MessageQueryModel, "setInChatSearchOpen" | "setInChatSearchQuery">;
  drafts: Pick<DraftsModel, "setDraftsByThread" | "draftsSnapshotRef">;
  buzz: Pick<BuzzModel, "setBuzzToast">;
  languageTools: Pick<LanguageToolsModel, "setThreadAutoTranslate">;
  staging: Pick<StagingModel, "commitOutbox" | "replacePendingAttachments">;
  draftStorage: Pick<DraftStorageModel, "flushDraftsToStorage">;
}

export function useGroupExit({
  environment: { isPopoutMode },
  foldersState: { setCustomFolders },
  inbox: {
    setThreads, setSelectedId, setMessages, setHasMoreHistory, setHasNewerHistory, selectedIdRef,
    threadsRef, recentThreadPagesRef,
  },
  replies: { setReplyTo, setActiveThreadRootId },
  outbox: { outboxByThreadRef },
  viewer: { setLightboxState },
  details: {
    setDrawerOpen, setThreadDetails, setGroupMembersCache, detailsFetchKeyRef, detailsInFlightRef,
  },
  membership: {
    setLeaveGroupTarget, setLeaveGroupSilent, setLeaveGroupBusy, setLeaveGroupError,
    setDeleteThreadTarget, setKickTarget, setAddMembersOpen, recentlyLeftGroupIdsRef,
    recentlyLeftTimersRef,
  },
  shareDialogs: {
    setCreateReminderOpen, setSendContactCardOpen, setCreatePollOpen, setForwardMessages,
    setForwardCaptureAttachment,
  },
  actionsState: { setDeleteForEveryoneTarget, setSelectMode, setSelectedMsgIds },
  pins: { setPinnedMessages, setPinnedListOpen },
  layoutState: { setMobilePane },
  viewport: {
    setUnreadBelow, setUnreadDividerCount, setUnreadWatermarkTs, pendingMarkReadRef,
  },
  messageQuery: { setInChatSearchOpen, setInChatSearchQuery },
  drafts: { setDraftsByThread, draftsSnapshotRef },
  buzz: { setBuzzToast },
  languageTools: { setThreadAutoTranslate },
  staging: { commitOutbox, replacePendingAttachments },
  draftStorage: { flushDraftsToStorage },
}: Inputs) {
  const removeGroupThreadLocally = useCallback((groupId: string) => {
    threadsRef.current = threadsRef.current.filter((item) => item.id !== groupId);
    setThreads((prev) => prev.filter((item) => item.id !== groupId));
    setGroupMembersCache((prev) => {
      if (!(groupId in prev)) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    setCustomFolders((prev) =>
      prev.map((cf) => {
        const inInc = cf.thread_ids.includes(groupId);
        const inExc = (cf.excluded_thread_ids ?? []).includes(groupId);
        if (!inInc && !inExc) return cf;
        return {
          ...cf,
          thread_ids: inInc ? cf.thread_ids.filter((id) => id !== groupId) : cf.thread_ids,
          excluded_thread_ids: inExc
            ? (cf.excluded_thread_ids ?? []).filter((id) => id !== groupId)
            : cf.excluded_thread_ids,
        };
      }),
    );
    setKickTarget((prev) => (prev?.groupId === groupId ? null : prev));
    setLeaveGroupTarget((prev) => (prev?.id === groupId ? null : prev));
    setDeleteThreadTarget((prev) => (prev?.id === groupId ? null : prev));
    setDeleteForEveryoneTarget((prev) => (prev?.threadId === groupId ? null : prev));
    aiStreamStore.deleteSummary(groupId);
    setThreadAutoTranslate((prev) => {
      if (!(groupId in prev)) return prev;
      const next = { ...prev };
      delete next[groupId];
      return next;
    });
    setBuzzToast((prev) => (prev?.threadId === groupId ? null : prev));
    setDraftsByThread((prev) => {
      const threadPrefix = `${groupId}:thread:`;
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (k === groupId || k.startsWith(threadPrefix)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      if (changed) {
        draftsSnapshotRef.current = next;
        flushDraftsToStorage();
      }
      return changed ? next : prev;
    });
    recentThreadPagesRef.current.delete(groupId);
    const clearedOutbox = removeOutboxEntriesForThread(outboxByThreadRef.current, groupId);
    if (clearedOutbox.removed.length > 0) {
      for (const entry of clearedOutbox.removed) {
        if (isRevocableBlobUrl(entry.attachment?.ownedPreviewUrl)) {
          URL.revokeObjectURL(entry.attachment.ownedPreviewUrl);
        }
      }
      commitOutbox(clearedOutbox.next);
    }
    if (selectedIdRef.current === groupId) {
      selectedIdRef.current = null;
      if (pendingMarkReadRef.current === groupId) {
        pendingMarkReadRef.current = null;
      }
      detailsFetchKeyRef.current = null;
      detailsInFlightRef.current = null;
      setSelectedId(null);
      setMessages([]);
      replacePendingAttachments([]);
      setThreadDetails(null);
      setDrawerOpen(false);
      setAddMembersOpen(false);
      setCreatePollOpen(false);
      setCreateReminderOpen(false);
      setSendContactCardOpen(false);
      setActiveThreadRootId(null);
      setReplyTo(null);
      setPinnedMessages([]);
      setPinnedListOpen(false);
      setLightboxState(null);
      setSelectMode(false);
      setSelectedMsgIds(new Set());
      setForwardMessages([]);
      setForwardCaptureAttachment(null);
      setInChatSearchOpen(false);
      setInChatSearchQuery("");
      setUnreadDividerCount(0);
      setUnreadWatermarkTs(0);
      setUnreadBelow(0);
      setHasMoreHistory(false);
      setHasNewerHistory(false);
      setMobilePane(isPopoutMode ? "chat" : "list");
      if (!isPopoutMode) void bridge.setActiveThread(null);
    }
  }, [commitOutbox, replacePendingAttachments, flushDraftsToStorage, isPopoutMode]);

  const removeThreadLocallyRef = useRef(removeGroupThreadLocally);
  removeThreadLocallyRef.current = removeGroupThreadLocally;

  const markRecentlyLeftGroup = useCallback((groupId: string) => {
    recentlyLeftGroupIdsRef.current.add(groupId);
    const prevTimer = recentlyLeftTimersRef.current.get(groupId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timerId = window.setTimeout(() => {
      recentlyLeftTimersRef.current.delete(groupId);
      recentlyLeftGroupIdsRef.current.delete(groupId);
    }, 10_000);
    recentlyLeftTimersRef.current.set(groupId, timerId);
  }, []);

  const unmarkRecentlyLeftGroup = useCallback((groupId: string) => {
    recentlyLeftGroupIdsRef.current.delete(groupId);
    const prevTimer = recentlyLeftTimersRef.current.get(groupId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      recentlyLeftTimersRef.current.delete(groupId);
    }
  }, []);

  const handleOpenLeaveGroupDialog = useCallback((target: ThreadDto) => {
    setLeaveGroupSilent(false);
    setLeaveGroupError(null);
    setLeaveGroupBusy(false);
    setLeaveGroupTarget(target);
  }, []);

  return {
    removeGroupThreadLocally, removeThreadLocallyRef, markRecentlyLeftGroup, unmarkRecentlyLeftGroup,
    handleOpenLeaveGroupDialog,
  };
}

export type GroupExitModel = ReturnType<typeof useGroupExit>;
