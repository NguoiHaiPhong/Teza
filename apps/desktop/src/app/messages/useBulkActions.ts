import { useCallback } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import type { BatchSaveFileItemInput, MessageDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { TransfersModel } from "../media/useTransfers";
import type { DetailsModel } from "../drawer/useDetails";
import type { ActionsStateModel } from "./useActionsState";
import type { PinsModel } from "../conversation/usePins";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { PinnedMessagesModel } from "../conversation/usePinnedMessages";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "threads" | "setThreads" | "selectedId" | "setMessages" | "selectedIdRef">;
  transfers: Pick<TransfersModel,
    | "batchDownloadProgress" | "setBatchDownloadProgress" | "savingToCloud"
    | "setSavingToCloud"
  >;
  details: Pick<DetailsModel, "setDetailsRefreshTick">;
  actionsState: Pick<ActionsStateModel,
    | "setSelectMode" | "selectedMsgIds" | "setSelectedMsgIds" | "bulkRecalling"
    | "setBulkRecalling"
  >;
  pins: Pick<PinsModel, "pinnedMsgIdsRef">;
  shortcuts: Pick<ShortcutsModel, "setStickerStoreOpen" | "setStickerStoreInitialCateId">;
  pinnedMessages: PinnedMessagesModel;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function useBulkActions({
  environment: { tRef },
  feedback: { showError },
  inbox: { threads, setThreads, selectedId, setMessages, selectedIdRef },
  transfers: {
    batchDownloadProgress, setBatchDownloadProgress, savingToCloud, setSavingToCloud,
  },
  details: { setDetailsRefreshTick },
  actionsState: {
    setSelectMode, selectedMsgIds, setSelectedMsgIds, bulkRecalling, setBulkRecalling,
  },
  pins: { pinnedMsgIdsRef },
  shortcuts: { setStickerStoreOpen, setStickerStoreInitialCateId },
  pinnedMessages: { refreshPinnedMessages },
  alerts: { showSocialNotice },
}: Inputs) {
  const handleBulkDeleteSelected = useCallback(async () => {
    const targetTid = selectedIdRef.current;
    const ids = Array.from(selectedMsgIds);
    if (!targetTid || ids.length === 0) return;
    try {
      for (const id of ids) {
        await bridge.deleteMessageLocal(targetTid, id);
      }
      if (selectedIdRef.current === targetTid) {
        const deletedSet = new Set(ids);
        setMessages((prev) => prev.filter((m) => !deletedSet.has(m.msg_id)));
        setDetailsRefreshTick((n) => n + 1);
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        if (ids.some((id) => pinnedMsgIdsRef.current.has(id))) {
          void refreshPinnedMessages(targetTid);
        }
      }
    } catch (err) {
      showError(err);
    }
  }, [selectedMsgIds, showError, refreshPinnedMessages]);

  const handleBulkRecallSelected = useCallback(
    async (targets: MessageDto[]) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid || targets.length === 0 || bulkRecalling) return;
      setBulkRecalling(true);
      try {
        let recalledCount = 0;
        let touchedAttachment = false;
        let touchedPin = false;
        let lastErr: unknown = null;
        for (const target of targets) {
          const msgTid = target.thread_id || targetTid;
          try {
            const updated = await bridge.recallMessage(msgTid, target.msg_id);
            recalledCount += 1;
            if (target.attachment_url) touchedAttachment = true;
            if (pinnedMsgIdsRef.current.has(updated.msg_id)) touchedPin = true;
            if (selectedIdRef.current === msgTid) {
              setMessages((list) => upsertMsg(list, updated));
            }
          } catch (err) {
            lastErr = err;
          }
        }
        if (selectedIdRef.current === targetTid) {
          if (touchedAttachment) setDetailsRefreshTick((n) => n + 1);
          if (touchedPin) void refreshPinnedMessages(targetTid);
        }
        if (recalledCount === 0) {
          if (lastErr) showError(lastErr);
          return;
        }
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        if (recalledCount === targets.length) {
          showSocialNotice(
            tRef.current("bulkRecallSuccessToast", { count: recalledCount }),
            "success",
          );
        } else {
          showSocialNotice(
            tRef.current("bulkRecallPartialToast", {
              done: recalledCount,
              total: targets.length,
            }),
            "warn",
          );
          if (lastErr) showError(lastErr);
        }
      } finally {
        setBulkRecalling(false);
      }
    },
    [bulkRecalling, refreshPinnedMessages, showError, showSocialNotice],
  );

  const handleOpenStickerStore = useCallback((cateId?: number | null) => {
    setStickerStoreInitialCateId(cateId && cateId > 0 ? cateId : null);
    setStickerStoreOpen(true);
  }, []);

  const handleOpenStickerPack = useCallback((cateId: number) => {
    if (cateId > 0) {
      setStickerStoreInitialCateId(cateId);
      setStickerStoreOpen(true);
    }
  }, []);

  const handleBatchDownloadSelected = useCallback(
    async (items: BatchSaveFileItemInput[]) => {
      if (items.length === 0 || batchDownloadProgress !== null) return;
      setBatchDownloadProgress({ done: 0, total: items.length, file_name: items[0]?.file_name ?? "" });
      let unlisten: (() => void) | undefined;
      try {
        unlisten = await bridge
          .onBatchSaveProgress((ev) => {
            setBatchDownloadProgress(ev);
          })
          .catch(() => undefined);
        const result = await bridge.saveRemoteFilesBatch(items);
        if (result.cancelled) {
          return;
        }
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        const revealTarget = result.saved_paths[result.saved_paths.length - 1] || "";
        const openFolderAction =
          result.saved_count > 0 && revealTarget
            ? {
                label: tRef.current("batchDownloadOpenFolderBtn"),
                onClick: () => {
                  void bridge.revealSavedFile(revealTarget).catch(showError);
                },
              }
            : undefined;
        if (result.saved_count > 0 && result.failed_count === 0) {
          showSocialNotice(
            tRef.current("batchDownloadSuccessToast", { saved: result.saved_count }),
            "success",
            openFolderAction,
          );
        } else if (result.saved_count > 0) {
          showSocialNotice(
            tRef.current("batchDownloadPartialToast", {
              saved: result.saved_count,
              failed: result.failed_count,
            }),
            "warn",
            openFolderAction,
          );
        } else {
          showSocialNotice(
            tRef.current("batchDownloadFailedToast", {
              failed: Math.max(1, result.failed_count),
            }),
            "error",
          );
        }
      } catch (err) {
        showError(err);
      } finally {
        unlisten?.();
        setBatchDownloadProgress(null);
      }
    },
    [batchDownloadProgress, showError, showSocialNotice],
  );

  const handleSaveSelectedToCloud = useCallback(
    async (msgs: MessageDto[]) => {
      if (msgs.length === 0 || savingToCloud) return;
      const cloudThread = threads.find((th) => th.kind === "cloud");
      if (!cloudThread) {
        showSocialNotice(tRef.current("saveToCloudNotFoundError"), "error");
        return;
      }
      setSavingToCloud(true);
      try {
        let savedCount = 0;
        let lastErr: unknown = null;
        for (const msg of msgs) {
          if (msg.is_recalled || msg.send_status) continue;
          const srcTid = msg.thread_id || selectedIdRef.current || selectedId || "";
          try {
            const sent = await bridge.forwardMessage(srcTid, msg.msg_id, cloudThread.id, {
              text: msg.text,
              msgType: msg.msg_type,
              attachmentUrl: msg.attachment_url,
              attachmentName: msg.attachment_name,
            });
            savedCount += 1;
            setThreads((prev) => bumpThreadList(prev, sent, false));
          } catch (err) {
            lastErr = err;
          }
        }
        if (savedCount === 0) {
          throw lastErr ?? new Error(tRef.current("saveToCloudNotFoundError"));
        }
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        showSocialNotice(
          tRef.current("saveToCloudSuccessToast", { count: savedCount }),
          "success",
        );
        if (lastErr && savedCount < msgs.length) {
          showError(lastErr);
        }
      } catch (err) {
        showError(err);
      } finally {
        setSavingToCloud(false);
      }
    },
    [savingToCloud, threads, selectedId, showError, showSocialNotice],
  );

  return {
    handleBulkDeleteSelected, handleBulkRecallSelected, handleOpenStickerStore,
    handleOpenStickerPack, handleBatchDownloadSelected, handleSaveSelectedToCloud,
  };
}

export type BulkActionsModel = ReturnType<typeof useBulkActions>;
