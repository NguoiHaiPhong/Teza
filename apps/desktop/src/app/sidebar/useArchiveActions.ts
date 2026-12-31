import { bridge } from "../../bridge";
import { applyBatchArchiveToThreads, applyLowPriorityToThreads } from "../../utils/threadBatchSelect";
import type { ThreadDto } from "../../types";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "./useFoldersState";
import type { InboxModel } from "../conversation/useInbox";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel, "setFolder" | "folderRef">;
  inbox: Pick<InboxModel, "setThreads" | "threadsRef">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function useArchiveActions({
  environment: { tRef },
  feedback: { showError },
  foldersState: { setFolder, folderRef },
  inbox: { setThreads, threadsRef },
  alerts: { showSocialNotice },
}: Inputs) {
  const handleToggleArchive = async (target: ThreadDto, archived: boolean, silent = false) => {
    const prevWasLowPriority = Boolean(target.is_low_priority);
    try {
      await bridge.toggleArchive(target.id, archived);
      setThreads((prev) =>
        applyBatchArchiveToThreads(prev, new Set([target.id]), archived),
      );
      if (!archived && folderRef.current === "archived") {
        const remaining = threadsRef.current.filter(
          (t) => t.id !== target.id && Boolean(t.is_archived) && !t.is_hidden,
        ).length;
        if (remaining === 0) {
          setFolder("priority");
        }
      }
      if (!silent) {
        showSocialNotice(
          tRef.current(archived ? "archiveSuccessToast" : "unarchiveSuccessToast", {
            name: target.title,
          }),
          "info",
          {
            label: tRef.current("undoBtn"),
            onClick: () => {
              void (async () => {
                if (archived && prevWasLowPriority) {
                  await handleToggleLowPriority(
                    { ...target, is_archived: true, is_low_priority: false },
                    true,
                    true,
                  );
                } else {
                  await handleToggleArchive(target, !archived, true);
                }
              })();
            },
          },
        );
      }
    } catch (err) {
      showError(err);
    }
  };

  const handleBatchToggleArchive = async (
    threadIds: string[],
    archived: boolean,
    silent = false,
  ): Promise<boolean> => {
    const uniqueIds = Array.from(new Set(threadIds.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return false;
    const prevLowPriorityIds = archived
      ? threadsRef.current
          .filter((t) => uniqueIds.includes(t.id) && Boolean(t.is_low_priority) && !t.is_archived)
          .map((t) => t.id)
      : [];
    try {
      const affectedIds = await bridge.setThreadsArchivedBatch(uniqueIds, archived);
      if (affectedIds.length === 0) return false;
      const affectedSet = new Set(affectedIds);
      setThreads((prev) => applyBatchArchiveToThreads(prev, affectedSet, archived));
      if (!archived && folderRef.current === "archived") {
        const remaining = threadsRef.current.filter(
          (t) => !affectedSet.has(t.id) && Boolean(t.is_archived) && !t.is_hidden,
        ).length;
        if (remaining === 0) {
          setFolder("priority");
        }
      }
      if (!silent) {
        showSocialNotice(
          tRef.current(archived ? "batchArchiveSuccessToast" : "batchUnarchiveSuccessToast", {
            count: affectedIds.length,
          }),
          "info",
          {
            label: tRef.current("undoBtn"),
            onClick: () => {
              void (async () => {
                const undone = await handleBatchToggleArchive(affectedIds, !archived, true);
                if (undone && archived && prevLowPriorityIds.length > 0) {
                  for (const lowId of prevLowPriorityIds) {
                    const row = threadsRef.current.find((t) => t.id === lowId);
                    if (row) {
                      await handleToggleLowPriority(
                        { ...row, is_archived: false, is_low_priority: false },
                        true,
                        true,
                      );
                    }
                  }
                }
              })();
            },
          },
        );
      }
      return true;
    } catch (err) {
      showError(err);
      return false;
    }
  };

  const handleToggleLowPriority = async (
    target: ThreadDto,
    lowPriority: boolean,
    silent = false,
  ) => {
    try {
      await bridge.toggleLowPriority(target.id, lowPriority);
      setThreads((prev) => applyLowPriorityToThreads(prev, target.id, lowPriority));
      if (!silent) {
        showSocialNotice(
          tRef.current(
            lowPriority ? "movedToLowPriorityToast" : "movedToPriorityToast",
            { name: target.title },
          ),
          "info",
          {
            label: tRef.current("undoBtn"),
            onClick: () => void handleToggleLowPriority(target, !lowPriority, true),
          },
        );
      }
    } catch (err) {
      showError(err);
    }
  };

  return {
    handleToggleArchive, handleBatchToggleArchive, handleToggleLowPriority,
  };
}

export type ArchiveActionsModel = ReturnType<typeof useArchiveActions>;
