import { useCallback } from "react";
import { getDisplayBodyText } from "../../utils/threadState";
import { copyTextReliable } from "../../utils/clipboard";
import { computeShiftClickSelection } from "../../utils/dragMessageSelect";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { ActionsStateModel } from "./useActionsState";
import type { SelectionShortcutsModel } from "./useSelectionShortcuts";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang">;
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "messagesRef">;
  actionsState: Pick<ActionsStateModel,
    | "setSelectMode" | "selectedMsgIds" | "setSelectedMsgIds" | "lastSelectAnchorMsgIdRef"
    | "orderedSelectableMsgIdsRef"
  >;
  selectionShortcuts: SelectionShortcutsModel;
  alerts: Pick<AlertsModel, "showSocialNotice">;
}

export function useSelection({
  environment: { lang },
  feedback: { showError },
  inbox: { messagesRef },
  actionsState: {
    setSelectMode, selectedMsgIds, setSelectedMsgIds, lastSelectAnchorMsgIdRef,
    orderedSelectableMsgIdsRef,
  },
  selectionShortcuts: { handleCopySelectedMessagesRef },
  alerts: { showSocialNotice },
}: Inputs) {
  const handleToggleSelectMsg = useCallback((msgId: string, shiftKey = false) => {
    setSelectedMsgIds((prev) => {
      if (shiftKey && lastSelectAnchorMsgIdRef.current) {
        return computeShiftClickSelection({
          currentSelection: prev,
          anchorMsgId: lastSelectAnchorMsgIdRef.current,
          targetMsgId: msgId,
          orderedSelectableMsgIds: orderedSelectableMsgIdsRef.current,
        });
      }
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
    lastSelectAnchorMsgIdRef.current = msgId;
  }, []);

  const handleStartSelect = useCallback((msgId: string) => {
    setSelectMode(true);
    setSelectedMsgIds(new Set([msgId]));
    lastSelectAnchorMsgIdRef.current = msgId;
  }, []);

  const handleCopySelectedMessages = useCallback(() => {
    const copyableList = messagesRef.current.filter(
      (x) => selectedMsgIds.has(x.msg_id) && !x.is_recalled,
    );
    const lines = copyableList
      .map((x) => getDisplayBodyText(x).trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) return;
    void copyTextReliable(lines.join("\n"))
      .then(() => {
        showSocialNotice(
          lang === "en"
            ? `Copied ${lines.length} message${lines.length > 1 ? "s" : ""}`
            : lang === "ko"
              ? `메시지 ${lines.length}개를 복사했습니다`
              : `Đã sao chép ${lines.length} tin nhắn`,
          "success",
        );
        setSelectMode(false);
        setSelectedMsgIds(new Set());
        lastSelectAnchorMsgIdRef.current = null;
      })
      .catch(showError);
  }, [lang, selectedMsgIds, showError, showSocialNotice]);

  handleCopySelectedMessagesRef.current = handleCopySelectedMessages;

  return {
    handleToggleSelectMsg, handleStartSelect, handleCopySelectedMessages,
  };
}

export type SelectionModel = ReturnType<typeof useSelection>;
