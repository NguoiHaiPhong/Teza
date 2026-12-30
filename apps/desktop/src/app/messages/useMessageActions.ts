import { useCallback } from "react";
import { bridge } from "../../bridge";
import { invalidateCachedMediaUrl } from "../../utils/mediaCache";
import {
  addBlockedStickerRule, buildBlockedStickerRuleFromMessage, removeBlockedStickerRule,
  saveBlockedStickersConfig, setBlockedStickerDisplayMode, type BlockedStickerDisplayMode,
  type BlockedStickerKind, type BlockedStickersConfig,
} from "../../utils/blockedStickers";
import { upsertMsg } from "../../utils/threadState";
import type { MessageDto } from "../../types";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { ActionsStateModel } from "./useActionsState";
import type { PinsModel } from "../conversation/usePins";
import type { PreferencesModel } from "../settings/usePreferences";
import type { PinnedMessagesModel } from "../conversation/usePinnedMessages";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel, "deleteForEveryoneTarget" | "setDeleteForEveryoneTarget">;
  inbox: Pick<InboxModel, "selectedId" | "setMessages" | "selectedIdRef" | "threadsRef">;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  actionsState: Pick<ActionsStateModel, "deleteForEveryoneBusy" | "setDeleteForEveryoneBusy">;
  pins: Pick<PinsModel, "setDismissedPinBannerByThread" | "pinnedMsgIdsRef">;
  preferences: Pick<PreferencesModel, "setBlockedStickersCfg">;
  pinnedMessages: PinnedMessagesModel;
}

export function useMessageActions({
  feedback: { showError },
  foldersState: { deleteForEveryoneTarget, setDeleteForEveryoneTarget },
  inbox: { selectedId, setMessages, selectedIdRef, threadsRef },
  details: { setDetailsRefreshTick },
  actionsState: { deleteForEveryoneBusy, setDeleteForEveryoneBusy },
  pins: { setDismissedPinBannerByThread, pinnedMsgIdsRef },
  preferences: { setBlockedStickersCfg },
  pinnedMessages: { refreshPinnedMessages },
}: Inputs) {
  const handleRecallMessage = useCallback(
    (target: MessageDto) => {
      const targetTid = target.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      void bridge
        .recallMessage(targetTid, target.msg_id)
        .then((updated) => {
          if (selectedIdRef.current !== targetTid) return;
          setMessages((list) => upsertMsg(list, updated));
          if (target.attachment_url) {
            setDetailsRefreshTick((n) => n + 1);
          }
          if (pinnedMsgIdsRef.current.has(updated.msg_id)) {
            void refreshPinnedMessages(targetTid);
          }
        })
        .catch(showError);
    },
    [showError, refreshPinnedMessages],
  );

  const handleDeleteLocalMessage = useCallback(
    async (target: MessageDto): Promise<void> => {
      const targetTid = target.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      try {
        await bridge.deleteMessageLocal(targetTid, target.msg_id);
        invalidateCachedMediaUrl(target.attachment_url);
        invalidateCachedMediaUrl(target.thumb_url);
        if (selectedIdRef.current !== targetTid) return;
        setMessages((list) => list.filter((x) => x.msg_id !== target.msg_id));
        setDetailsRefreshTick((n) => n + 1);
        if (pinnedMsgIdsRef.current.has(target.msg_id)) {
          void refreshPinnedMessages(targetTid);
        }
      } catch (err) {
        showError(err);
      }
    },
    [showError, refreshPinnedMessages],
  );

  const handleDeleteForEveryone = useCallback(
    (target: MessageDto) => {
      if (!selectedId) return;
      setDeleteForEveryoneTarget({ threadId: selectedId, msg: target });
    },
    [selectedId],
  );

  const handleConfirmDeleteForEveryone = useCallback(async () => {
    const pending = deleteForEveryoneTarget;
    if (!pending || deleteForEveryoneBusy) return;
    setDeleteForEveryoneBusy(true);
    try {
      await bridge.deleteMessageLocal(pending.threadId, pending.msg.msg_id, false);
      if (selectedIdRef.current === pending.threadId) {
        setMessages((list) => list.filter((x) => x.msg_id !== pending.msg.msg_id));
        setDetailsRefreshTick((n) => n + 1);
        if (pinnedMsgIdsRef.current.has(pending.msg.msg_id)) {
          void refreshPinnedMessages(pending.threadId);
        }
      }
      setDeleteForEveryoneTarget(null);
    } catch (err) {
      showError(err);
    } finally {
      setDeleteForEveryoneBusy(false);
    }
  }, [deleteForEveryoneTarget, deleteForEveryoneBusy, showError, refreshPinnedMessages]);

  const handleTogglePinMessage = useCallback(
    (target: MessageDto) => {
      const targetTid = target.thread_id || selectedIdRef.current;
      if (!targetTid) return;
      void bridge
        .togglePinMessage(targetTid, target.msg_id, !target.is_pinned)
        .then((updated) => {
          if (updated.is_pinned) {
            setDismissedPinBannerByThread((prev) => {
              if (!prev[targetTid]) return prev;
              const next = { ...prev };
              delete next[targetTid];
              return next;
            });
          }
          if (selectedIdRef.current === targetTid) {
            setMessages((list) => upsertMsg(list, updated));
            void refreshPinnedMessages(targetTid);
          }
        })
        .catch(showError);
    },
    [showError, refreshPinnedMessages],
  );

  const handleBlockSticker = useCallback(
    (target: MessageDto, opts: { kind: BlockedStickerKind; global: boolean }) => {
      const threadTitle = threadsRef.current.find((th) => th.id === target.thread_id)?.title;
      const input = buildBlockedStickerRuleFromMessage(target, {
        kind: opts.kind,
        global: opts.global,
        threadTitle,
      });
      if (!input) return;
      setBlockedStickersCfg((prev) => {
        const next = addBlockedStickerRule(prev, input);
        if (next !== prev) {
          saveBlockedStickersConfig(next);
        }
        return next;
      });
    },
    [],
  );

  const handleUnblockSticker = useCallback((ruleId: string) => {
    setBlockedStickersCfg((prev) => {
      const next = removeBlockedStickerRule(prev, ruleId);
      if (next !== prev) {
        saveBlockedStickersConfig(next);
      }
      return next;
    });
  }, []);

  const handleBlockedStickerModeChange = useCallback((mode: BlockedStickerDisplayMode) => {
    setBlockedStickersCfg((prev) => {
      const next = setBlockedStickerDisplayMode(prev, mode);
      if (next !== prev) {
        saveBlockedStickersConfig(next);
      }
      return next;
    });
  }, []);

  const handleClearBlockedStickers = useCallback(() => {
    setBlockedStickersCfg((prev) => {
      if (prev.rules.length === 0) return prev;
      const next: BlockedStickersConfig = { ...prev, rules: [] };
      saveBlockedStickersConfig(next);
      return next;
    });
  }, []);

  return {
    handleRecallMessage, handleDeleteLocalMessage, handleDeleteForEveryone,
    handleConfirmDeleteForEveryone, handleTogglePinMessage, handleBlockSticker, handleUnblockSticker,
    handleBlockedStickerModeChange, handleClearBlockedStickers,
  };
}

export type MessageActionsModel = ReturnType<typeof useMessageActions>;
