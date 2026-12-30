import { Suspense } from "react";
import { bridge } from "../../bridge";
import { HiddenChatPinModal } from "../../components/HiddenChatPinModal";
import { ScheduledMessagesModal } from "../shell/lazyWindows";
import type { AccountModel } from "../session/useAccount";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { ScheduleStateModel } from "./useScheduleState";
import type { EditorsModel } from "../media/useEditors";
import type { PreferencesModel } from "../settings/usePreferences";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { ScheduledItemsModel } from "./useScheduledItems";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";
import type { HiddenChatsModel } from "../security/useHiddenChats";

interface Inputs {
  account: Pick<AccountModel, "authed">;
  foldersState: Pick<FoldersStateModel, "customFolders">;
  lockState: Pick<LockStateModel, "hiddenPinModal" | "setHiddenPinModal" | "effectiveLocked">;
  scheduleState: Pick<ScheduleStateModel,
    | "scheduledInitialSendAtTs" | "setScheduledInitialSendAtTs"
    | "scheduledInitialPromptContext" | "setScheduledInitialPromptContext" | "schedules"
    | "schedulesLoading" | "scheduledModalOpen" | "setScheduledModalOpen"
    | "scheduledInitialThreadId"
  >;
  editors: Pick<EditorsModel, "setAiComposeModalState">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "settingsOpen" | "setSettingsInitialTab">;
  languageTools: Pick<LanguageToolsModel, "aiTranslateSetupOpen" | "translateModalOpen">;
  scheduledItems: Pick<ScheduledItemsModel, "refreshSchedules">;
  threadFilters: Pick<ThreadFiltersModel, "nonHiddenThreads">;
  hiddenChats: Pick<HiddenChatsModel,
    | "handleSubmitSetupHiddenPin" | "handleSubmitChangeHiddenPin"
    | "handleSubmitUnlockHiddenPin"
  >;
}

export function ScheduleDialogs({
  account: { authed },
  foldersState: { customFolders },
  lockState: { hiddenPinModal, setHiddenPinModal, effectiveLocked },
  scheduleState: {
    scheduledInitialSendAtTs, setScheduledInitialSendAtTs, scheduledInitialPromptContext,
    setScheduledInitialPromptContext, schedules, schedulesLoading, scheduledModalOpen,
    setScheduledModalOpen, scheduledInitialThreadId,
  },
  editors: { setAiComposeModalState },
  preferences: { setSettingsOpen, settingsOpen, setSettingsInitialTab },
  languageTools: { aiTranslateSetupOpen, translateModalOpen },
  scheduledItems: { refreshSchedules },
  threadFilters: { nonHiddenThreads },
  hiddenChats: {
    handleSubmitSetupHiddenPin, handleSubmitChangeHiddenPin, handleSubmitUnlockHiddenPin,
  },
}: Inputs) {
  return (
    <>
      {authed && scheduledModalOpen && (
        <Suspense fallback={null}>
          <ScheduledMessagesModal
            open={scheduledModalOpen}
            isLocked={effectiveLocked}
            aiSetupOpen={aiTranslateSetupOpen || translateModalOpen || settingsOpen}
            threads={nonHiddenThreads}
            customFolders={customFolders}
            schedules={schedules}
            loading={schedulesLoading}
            initialThreadId={scheduledInitialThreadId}
            initialSendAtTs={scheduledInitialSendAtTs}
            initialPromptContext={scheduledInitialPromptContext}
            onClose={() => {
              setScheduledModalOpen(false);
              setScheduledInitialSendAtTs(null);
              setScheduledInitialPromptContext(null);
            }}
            onRefresh={refreshSchedules}
            onCreate={async (input) => {
              const created = await bridge.scheduleCreate(input);
              await refreshSchedules();
              return created;
            }}
            onCreateBatch={async (input) => {
              const created = await bridge.scheduleCreateBatch(input);
              await refreshSchedules();
              return created;
            }}
            onUpdate={async (id, input) => {
              const updated = await bridge.scheduleUpdate(id, input);
              await refreshSchedules();
              return updated;
            }}
            onCancel={async (id) => {
              const ok = await bridge.scheduleCancel(id);
              await refreshSchedules();
              return ok;
            }}
            onCancelBatch={async (batchId) => {
              const count = await bridge.scheduleCancelBatch(batchId);
              await refreshSchedules();
              return count;
            }}
            onDelete={async (id) => {
              const ok = await bridge.scheduleDelete(id);
              await refreshSchedules();
              return ok;
            }}
            onDeleteBatch={async (batchId) => {
              const count = await bridge.scheduleDeleteBatch(batchId);
              await refreshSchedules();
              return count;
            }}
            onSendNow={async (id) => {
              const updated = await bridge.scheduleSendNow(id);
              await refreshSchedules();
              return updated;
            }}
            onOpenAiSetup={() => {
              setAiComposeModalState(null);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
          />
        </Suspense>
      )}
      <HiddenChatPinModal
        open={Boolean(hiddenPinModal)}
        mode={hiddenPinModal?.mode ?? "setup"}
        targetThread={hiddenPinModal?.targetThread ?? null}
        onClose={() => setHiddenPinModal(null)}
        onSubmitSetup={handleSubmitSetupHiddenPin}
        onSubmitChange={handleSubmitChangeHiddenPin}
        onSubmitUnlock={handleSubmitUnlockHiddenPin}
      />
    </>
  );
}
