import { Cloud, Copy, Download, Forward, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { collectRecallableMessages } from "../../utils/dragMessageSelect";
import { collectDownloadableBatchItems } from "../../utils/batchSelect";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { InboxModel } from "../conversation/useInbox";
import type { TransfersModel } from "../media/useTransfers";
import type { ShareDialogsModel } from "../composer/useShareDialogs";
import type { ActionsStateModel } from "./useActionsState";
import type { SelectionModel } from "./useSelection";
import type { BulkActionsModel } from "./useBulkActions";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "t">;
  inbox: Pick<InboxModel, "messages" | "activeThread">;
  transfers: Pick<TransfersModel, "shareFileLimits" | "batchDownloadProgress" | "savingToCloud">;
  shareDialogs: Pick<ShareDialogsModel, "setForwardMessages">;
  actionsState: Pick<ActionsStateModel,
    | "setSelectMode" | "selectedMsgIds" | "setSelectedMsgIds" | "bulkRecalling"
  >;
  selection: Pick<SelectionModel, "handleCopySelectedMessages">;
  bulkActions: Pick<BulkActionsModel,
    | "handleBulkDeleteSelected" | "handleBulkRecallSelected" | "handleBatchDownloadSelected"
    | "handleSaveSelectedToCloud"
  >;
}

export function SelectionFooter({
  environment: { lang, t },
  inbox: { messages, activeThread },
  transfers: { shareFileLimits, batchDownloadProgress, savingToCloud },
  shareDialogs: { setForwardMessages },
  actionsState: { setSelectMode, selectedMsgIds, setSelectedMsgIds, bulkRecalling },
  selection: { handleCopySelectedMessages },
  bulkActions: {
    handleBulkDeleteSelected, handleBulkRecallSelected, handleBatchDownloadSelected,
    handleSaveSelectedToCloud,
  },
}: Inputs) {
  if (!activeThread) return null;
  return (
    <footer
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
      style={{
        background: "var(--bg-sidebar)",
        borderTop: "1px solid var(--border-subtle)",
      }}
    >
      <div className="flex min-w-0 flex-col">
        <div className="text-[14px] font-medium">
          {t("selectedMessagesCount", { count: selectedMsgIds.size })}
        </div>
        <div className="hidden text-[11px] @[540px]:block" style={{ color: "var(--text-secondary)" }}>
          {t("selectModeDragHint")}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {(() => {
          const copyableList = messages.filter(
            (x) => selectedMsgIds.has(x.msg_id) && !x.is_recalled,
          );
          const forwardableList = copyableList.filter((x) => !x.send_status);
          const recallableList = collectRecallableMessages(
            forwardableList,
            activeThread.kind,
            shareFileLimits.time_undomsg_secs,
          );
          const downloadableItems = collectDownloadableBatchItems(copyableList);
          const batchBusy = batchDownloadProgress !== null;
          return (
            <>
              <button
                type="button"
                data-testid="select-mode-download-btn"
                disabled={downloadableItems.length === 0 || batchBusy}
                onClick={() => void handleBatchDownloadSelected(downloadableItems)}
                className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {batchBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>
                      {t("batchDownloadingProgress", {
                        done: batchDownloadProgress.done,
                        total: batchDownloadProgress.total,
                      })}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    <span>
                      {t("batchDownloadSelectedBtn", {
                        count: downloadableItems.length,
                      })}
                    </span>
                  </>
                )}
              </button>
              {activeThread.kind !== "cloud" && (
                <button
                  type="button"
                  data-testid="select-mode-save-cloud-btn"
                  disabled={forwardableList.length === 0 || savingToCloud}
                  onClick={() => void handleSaveSelectedToCloud(forwardableList)}
                  className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--accent)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {savingToCloud ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t("savingToCloudBtn")}</span>
                    </>
                  ) : (
                    <>
                      <Cloud className="h-4 w-4" />
                      <span>{t("saveToCloudSelectedBtn")}</span>
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                data-testid="select-mode-copy-btn"
                disabled={copyableList.length === 0}
                onClick={handleCopySelectedMessages}
                className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Copy className="h-4 w-4" />
                <span>{lang === "en" ? "Copy" : lang === "ko" ? "복사" : "Sao chép"}</span>
              </button>
              <button
                type="button"
                disabled={forwardableList.length === 0}
                onClick={() => {
                  if (forwardableList.length > 0) setForwardMessages(forwardableList);
                }}
                className="tf-btn flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Forward className="h-4 w-4" />
                <span>{t("forwardSelected")}</span>
              </button>
              {activeThread.kind !== "cloud" && recallableList.length > 0 && (
                <button
                  type="button"
                  data-testid="select-mode-recall-btn"
                  disabled={bulkRecalling}
                  onClick={() => void handleBulkRecallSelected(recallableList)}
                  className="hover-surface flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--status-warn-text)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {bulkRecalling ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t("recallingSelectedBtn")}</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="h-4 w-4" />
                      <span>{t("recallSelectedBtn", { count: recallableList.length })}</span>
                    </>
                  )}
                </button>
              )}
            </>
          );
        })()}
        <button
          type="button"
          disabled={selectedMsgIds.size === 0}
          onClick={() => void handleBulkDeleteSelected()}
          className="flex items-center gap-1.5 rounded-xl bg-rose-600/90 px-3.5 py-2 text-[13.5px] font-semibold text-white transition hover:bg-rose-600 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Trash2 className="h-4 w-4" />
          <span>{t("deleteLocalSelected")}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setSelectMode(false);
            setSelectedMsgIds(new Set());
          }}
          className="hover-surface rounded-xl px-3 py-2 text-[13.5px] font-medium transition"
          style={{
            background: "var(--bg-surface)",
            color: "var(--text-secondary)",
          }}
        >
          {t("cancel")}
        </button>
      </div>
    </footer>
  );
}
