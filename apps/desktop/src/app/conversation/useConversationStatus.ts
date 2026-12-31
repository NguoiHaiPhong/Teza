import { useMemo } from "react";
import { canStartVoiceCall } from "../../utils/callState";
import { shouldShowDirectHistoryRestoreBanner } from "../../utils/historyRestore";
import type { AccountModel } from "../session/useAccount";
import type { InboxModel } from "./useInbox";
import type { BackupStateModel } from "../sync/useBackupState";
import type { ViewportModel } from "./useViewport";
import type { RelayStateModel } from "../session/useRelayState";
import type { CallStateModel } from "../calls/useCallState";

interface Inputs {
  account: Pick<AccountModel, "authed" | "myProfile">;
  inbox: Pick<InboxModel,
    | "selectedId" | "messages" | "hasMoreHistory" | "hasNewerHistory" | "activeThread"
  >;
  backupState: Pick<BackupStateModel, "dismissedRestoreBannerIds">;
  viewport: Pick<ViewportModel, "loadingMessages">;
  relayState: Pick<RelayStateModel, "relayCfg">;
  callState: Pick<CallStateModel, "callState">;
}

export function useConversationStatus({
  account: { authed, myProfile },
  inbox: { selectedId, messages, hasMoreHistory, hasNewerHistory, activeThread },
  backupState: { dismissedRestoreBannerIds },
  viewport: { loadingMessages },
  relayState: { relayCfg },
  callState: { callState },
}: Inputs) {
  const showDirectHistoryRestoreBanner = useMemo(
    () =>
      shouldShowDirectHistoryRestoreBanner({
        threadKind: activeThread?.kind,
        hasMoreMessages: hasMoreHistory || hasNewerHistory,
        isLoadingMessages: loadingMessages,
        messageCount: messages.length,
        dismissedThreadIds: dismissedRestoreBannerIds,
        threadId: selectedId,
      }),
    [
      activeThread?.kind,
      hasMoreHistory,
      hasNewerHistory,
      loadingMessages,
      messages.length,
      dismissedRestoreBannerIds,
      selectedId,
    ],
  );
  const hasActiveThread = Boolean(activeThread);
  const activeCallCheck = useMemo(
    () =>
      canStartVoiceCall({
        threadKind: activeThread?.kind ?? null,
        threadId: activeThread?.id ?? "",
        myUid: myProfile?.uid ?? "",
        relayEnabled: Boolean(relayCfg?.enabled),
        callPhase: callState.phase,
        authed,
      }),
    [
      activeThread?.kind,
      activeThread?.id,
      myProfile?.uid,
      relayCfg?.enabled,
      callState.phase,
      authed,
    ],
  );

  return {
    showDirectHistoryRestoreBanner, hasActiveThread, activeCallCheck,
  };
}

export type ConversationStatusModel = ReturnType<typeof useConversationStatus>;
