import { Suspense } from "react";
import { setTypingEnabled } from "../../utils/typingPrefs.ts";
import { bridge } from "../../bridge";
import { playMessageSound } from "../../utils/notify";
import { ttsPlayer } from "../../utils/ttsPlayer";
import { formatNotificationContent } from "../../utils/notifyPrefs";
import type { MessageDto } from "../../types";
import { SettingsModal } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ViewerModel } from "../media/useViewer";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { PreferencesModel } from "./usePreferences";
import type { AssistantModel } from "../ai/useAssistant";
import type { ToastsModel } from "../notifications/useToasts";
import type { ShortcutsModel } from "../composer/useShortcuts";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { PeerStateModel } from "../presence/usePeerState";
import type { VersionStateModel } from "../updates/useVersionState";
import type { RelayStateModel } from "../session/useRelayState";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { DevicesModel } from "../calls/useDevices";
import type { PreferenceSyncModel } from "./usePreferenceSync";
import type { TypingModel } from "../conversation/useTyping";
import type { RelayPreferencesModel } from "../session/useRelayPreferences";
import type { AppUpdatesModel } from "../updates/useAppUpdates";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { ToastStackModel } from "../notifications/useToastStack";
import type { SignInModel } from "../session/useSignIn";
import type { ResetSessionModel } from "../session/useResetSession";
import type { AssistantNavigationModel } from "../ai/useAssistantNavigation";
import type { AssistantTasksModel } from "../ai/useAssistantTasks";
import type { DesktopPopupModel } from "../notifications/useDesktopPopup";
import type { ThreadFiltersModel } from "../sidebar/useThreadFilters";
import type { FolderActionsModel } from "../sidebar/useFolderActions";
import type { PasscodeActionsModel } from "../security/usePasscodeActions";
import type { WebAppActionsModel } from "../webapps/useWebAppActions";
import type { HiddenChatsModel } from "../security/useHiddenChats";
import type { MessageActionsModel } from "../messages/useMessageActions";

interface Inputs {
  environment: Pick<EnvironmentModel,
    | "t" | "setFollowSystem" | "setTheme" | "systemTheme" | "theme"
  >;
  account: Pick<AccountModel, "authed" | "setAuthed" | "connStatus" | "myProfile">;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel,
    | "customFolders" | "setFolderModalOpen" | "setEditingFolder" | "hiddenBuiltInFolders"
    | "railDisplayMode" | "setRailDisplayMode"
  >;
  lockState: Pick<LockStateModel,
    | "hasHiddenPin" | "setHiddenListUnlocked" | "setHiddenPinModal" | "passcodeCfg"
    | "setIsLocked" | "focusPasscodeSettings" | "setFocusPasscodeSettings" | "effectiveLocked"
  >;
  inbox: Pick<InboxModel, "selectedId">;
  viewer: Pick<ViewerModel,
    | "setMediaHubOpen" | "setMediaHubInitialThreadId" | "standaloneMediaViewer"
    | "handleStandaloneMediaViewerChange"
  >;
  backupState: Pick<BackupStateModel,
    | "setLocalBackupModalState" | "phoneRelinkProgress" | "phoneSyncStatus"
  >;
  people: Pick<PeopleModel, "setProfileUid" | "setShowBirthdayReminders" | "showBirthdayReminders">;
  preferences: Pick<PreferencesModel,
    | "fontSize" | "setFontSize" | "density" | "setDensity" | "setSettingsOpen"
    | "settingsOpen" | "settingsInitialTab" | "blockedStickersCfg" | "recalledDisplayMode"
    | "sendOnEnter" | "setSendOnEnter" | "setStickerSuggestEnabled" | "stickerSuggestEnabled"
    | "closeToTray" | "setCloseToTray" | "ttsConfigRef"
  >;
  assistant: Pick<AssistantModel,
    | "aiConfig" | "setAiConfig" | "showTezaAiCard" | "aiEmergencyStopping" | "aiConfigRef"
  >;
  toasts: Pick<ToastsModel, "notifyPrefs" | "setNotifyPrefs" | "testNotifySampleSeqRef">;
  shortcuts: Pick<ShortcutsModel, "quickMessages" | "setQuickMessagesModalOpen">;
  webWindows: Pick<WebWindowsModel, "webAppsCfg">;
  peerState: Pick<PeerStateModel, "shareTezaPresence">;
  versionState: Pick<VersionStateModel,
    | "appVersion" | "setUpdateModalOpen" | "availableUpdate" | "updateCheckFailuresRef"
  >;
  relayState: Pick<RelayStateModel, "relayCfg" | "focusRelaySettings" | "setFocusRelaySettings">;
  languageTools: Pick<LanguageToolsModel, "setTranslateModalOpen" | "translateCfg">;
  devices: Pick<DevicesModel,
    | "callDevices" | "callDevicesLoading" | "handleSelectCallDevices" | "refreshCallDevices"
  >;
  preferenceSync: PreferenceSyncModel;
  typing: TypingModel;
  relayPreferences: RelayPreferencesModel;
  appUpdates: Pick<AppUpdatesModel, "checkForUpdates">;
  tezaPeers: Pick<TezaPeersModel, "handleToggleShareTezaPresence">;
  toastStack: Pick<ToastStackModel, "enqueueInAppNotifyToast">;
  signIn: SignInModel;
  resetSession: ResetSessionModel;
  assistantNavigation: Pick<AssistantNavigationModel,
    | "handleToggleShowTezaAiCard" | "handleOpenAiChat" | "handleAntigravityLogin"
    | "handleInstallAntigravity" | "handleProbeAntigravity"
    | "handleSubscribeAntigravityProgress"
  >;
  assistantTasks: Pick<AssistantTasksModel, "handleAiEmergencyStop">;
  desktopPopup: DesktopPopupModel;
  threadFilters: Pick<ThreadFiltersModel, "hiddenThreads" | "nonHiddenThreads">;
  folderActions: Pick<FolderActionsModel, "handleToggleBuiltInFolder">;
  passcodeActions: Pick<PasscodeActionsModel, "handleUpdatePasscode">;
  webAppActions: Pick<WebAppActionsModel, "handleWebAppsCfgChange" | "handleActivateWebApp">;
  hiddenChats: Pick<HiddenChatsModel, "handleResetHiddenPin">;
  messageActions: Pick<MessageActionsModel,
    | "handleUnblockSticker" | "handleBlockedStickerModeChange" | "handleClearBlockedStickers"
  >;
}

export function SettingsDialog({
  environment: { t, setFollowSystem, setTheme, systemTheme, theme },
  account: { authed, setAuthed, connStatus, myProfile },
  feedback: { showError },
  foldersState: {
    customFolders, setFolderModalOpen, setEditingFolder, hiddenBuiltInFolders, railDisplayMode,
    setRailDisplayMode,
  },
  lockState: {
    hasHiddenPin, setHiddenListUnlocked, setHiddenPinModal, passcodeCfg, setIsLocked,
    focusPasscodeSettings, setFocusPasscodeSettings, effectiveLocked,
  },
  inbox: { selectedId },
  viewer: {
    setMediaHubOpen, setMediaHubInitialThreadId, standaloneMediaViewer,
    handleStandaloneMediaViewerChange,
  },
  backupState: { setLocalBackupModalState, phoneRelinkProgress, phoneSyncStatus },
  people: { setProfileUid, setShowBirthdayReminders, showBirthdayReminders },
  preferences: {
    fontSize, setFontSize, density, setDensity, setSettingsOpen, settingsOpen, settingsInitialTab,
    blockedStickersCfg, recalledDisplayMode, sendOnEnter, setSendOnEnter, setStickerSuggestEnabled,
    stickerSuggestEnabled, closeToTray, setCloseToTray, ttsConfigRef,
  },
  assistant: { aiConfig, setAiConfig, showTezaAiCard, aiEmergencyStopping, aiConfigRef },
  toasts: { notifyPrefs, setNotifyPrefs, testNotifySampleSeqRef },
  shortcuts: { quickMessages, setQuickMessagesModalOpen },
  webWindows: { webAppsCfg },
  peerState: { shareTezaPresence },
  versionState: { appVersion, setUpdateModalOpen, availableUpdate, updateCheckFailuresRef },
  relayState: { relayCfg, focusRelaySettings, setFocusRelaySettings },
  languageTools: { setTranslateModalOpen, translateCfg },
  devices: { callDevices, callDevicesLoading, handleSelectCallDevices, refreshCallDevices },
  preferenceSync: { handleRecalledDisplayModeChange },
  typing: { sendTyping, showTyping },
  relayPreferences: { applyRelaySummary },
  appUpdates: { checkForUpdates },
  tezaPeers: { handleToggleShareTezaPresence },
  toastStack: { enqueueInAppNotifyToast },
  signIn: { refreshQr },
  resetSession: { resetSessionUi },
  assistantNavigation: {
    handleToggleShowTezaAiCard, handleOpenAiChat, handleAntigravityLogin, handleInstallAntigravity,
    handleProbeAntigravity, handleSubscribeAntigravityProgress,
  },
  assistantTasks: { handleAiEmergencyStop },
  desktopPopup: { triggerNotifyPopup },
  threadFilters: { hiddenThreads, nonHiddenThreads },
  folderActions: { handleToggleBuiltInFolder },
  passcodeActions: { handleUpdatePasscode },
  webAppActions: { handleWebAppsCfgChange, handleActivateWebApp },
  hiddenChats: { handleResetHiddenPin },
  messageActions: {
    handleUnblockSticker, handleBlockedStickerModeChange, handleClearBlockedStickers,
  },
}: Inputs) {
  return (
    <>
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            authed={authed}
            isLocked={effectiveLocked}
            initialTab={settingsInitialTab}
            myProfile={myProfile}
            connStatus={connStatus}
            initialPhoneSyncStatus={phoneSyncStatus}
            initialPhoneRelinkProgress={phoneRelinkProgress}
            onOpenMyProfile={() => {
              if (myProfile?.uid) setProfileUid(myProfile.uid);
            }}
            onLogout={() => {
              void bridge
                .logout()
                .then(() => {
                  setAuthed(false);
                  resetSessionUi();
                  void refreshQr();
                })
                .catch(showError);
            }}
            theme={theme}
            systemTheme={systemTheme}
            onFollowSystemChange={setFollowSystem}
            onThemeChange={setTheme}
            fontSize={fontSize}
            onFontSizeChange={setFontSize}
            density={density}
            onDensityChange={setDensity}
            standaloneMediaViewer={standaloneMediaViewer}
            onStandaloneMediaViewerChange={handleStandaloneMediaViewerChange}
            showBirthdayReminders={showBirthdayReminders}
            onShowBirthdayRemindersChange={(next) => {
              setShowBirthdayReminders(next);
              try {
                localStorage.setItem("teza.showBirthdayReminders", next ? "1" : "0");
              } catch {
              }
            }}
            sendOnEnter={sendOnEnter}
            onSendOnEnterChange={setSendOnEnter}
            stickerSuggestEnabled={stickerSuggestEnabled}
            onStickerSuggestEnabledChange={setStickerSuggestEnabled}
            notifyPrefs={notifyPrefs}
            onNotifyPrefsChange={setNotifyPrefs}
            onTestSound={() => playMessageSound(true)}
            onTestNotification={() => {
              const candidates = nonHiddenThreads.filter((th) => th.kind !== "cloud");
              const pool = candidates.length > 0 ? candidates : nonHiddenThreads;
              const idx = testNotifySampleSeqRef.current;
              testNotifySampleSeqRef.current += 1;
              const sampleThread = pool.length > 0 ? pool[idx % pool.length] : undefined;
              const syntheticSlot = (idx % Math.max(1, notifyPrefs.maxVisible)) + 1;
              const fallbackThreadId = sampleThread?.id || `preview-thread-${syntheticSlot}`;
              const fallbackTitle = sampleThread?.title || `Teza #${syntheticSlot}`;
              const sampleMsg: MessageDto = {
                msg_id: `preview-${Date.now()}-${idx}`,
                thread_id: fallbackThreadId,
                sender_id: fallbackThreadId,
                sender_name: sampleThread?.kind === "group" ? "" : fallbackTitle,
                text: t("notifySampleText"),
                msg_type: "chat.text",
                ts: Date.now(),
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: null,
                reactions: [],
                attachment_url: null,
                attachment_name: null,
              };
              const { title, body } = formatNotificationContent({
                msg: sampleMsg,
                thread: sampleThread,
                previewMode: notifyPrefs.previewMode,
              });
              triggerNotifyPopup(
                {
                  thread_id: sampleMsg.thread_id,
                  title,
                  body,
                  avatar: sampleThread?.avatar || "",
                  theme,
                  position: notifyPrefs.position,
                  duration_ms: notifyPrefs.durationSec * 1000,
                  msg_id: sampleMsg.msg_id,
                },
                { forceDesktopPopup: true },
              );
            }}
            onTestInAppNotification={() => {
              const candidates = nonHiddenThreads.filter(
                (th) => th.kind !== "cloud" && th.id !== selectedId,
              );
              const pool = candidates.length > 0 ? candidates : nonHiddenThreads;
              const idx = testNotifySampleSeqRef.current;
              testNotifySampleSeqRef.current += 1;
              const sampleThread = pool.length > 0 ? pool[idx % pool.length] : undefined;
              const syntheticSlot = (idx % Math.max(1, notifyPrefs.maxVisible)) + 1;
              const fallbackThreadId = sampleThread?.id || `preview-inapp-${syntheticSlot}`;
              const fallbackTitle = sampleThread?.title || `Teza #${syntheticSlot}`;
              const sampleMsg: MessageDto = {
                msg_id: `preview-inapp-${Date.now()}-${idx}`,
                thread_id: fallbackThreadId,
                sender_id: fallbackThreadId,
                sender_name: sampleThread?.kind === "group" ? "" : fallbackTitle,
                text: t("notifySampleText"),
                msg_type: "chat.text",
                ts: Date.now(),
                is_outgoing: false,
                is_recalled: false,
                is_pinned: false,
                quote: null,
                reactions: [],
                attachment_url: null,
                attachment_name: null,
              };
              const { title, body } = formatNotificationContent({
                msg: sampleMsg,
                thread: sampleThread,
                previewMode: notifyPrefs.previewMode,
              });
              enqueueInAppNotifyToast({
                thread_id: sampleMsg.thread_id,
                title,
                body,
                avatar: sampleThread?.avatar || "",
                theme,
                position: notifyPrefs.position,
                duration_ms: notifyPrefs.durationSec * 1000,
                msg_id: sampleMsg.msg_id,
              });
            }}
            closeToTray={closeToTray}
            onCloseToTrayChange={setCloseToTray}
            customFoldersCount={customFolders.length}
            customFolders={customFolders}
            onTtsConfigChange={(cfg) => {
              ttsConfigRef.current = cfg;
              ttsPlayer.setCachedConfig(cfg);
            }}
            hiddenBuiltInFolders={hiddenBuiltInFolders}
            onToggleBuiltInFolder={handleToggleBuiltInFolder}
            railDisplayMode={railDisplayMode}
            onRailDisplayModeChange={(mode) => {
              setRailDisplayMode(mode);
              localStorage.setItem("teza.railDisplayMode", mode);
            }}
            onOpenFoldersModal={() => {
              setEditingFolder(null);
              setFolderModalOpen(true);
            }}
            quickMessagesCount={quickMessages.length}
            onOpenQuickMessages={() => setQuickMessagesModalOpen(true)}
            webAppsCfg={webAppsCfg}
            onWebAppsCfgChange={handleWebAppsCfgChange}
            onOpenWebApp={handleActivateWebApp}
            passcodeCfg={passcodeCfg}
            onUpdatePasscode={handleUpdatePasscode}
            onLockNow={() => {
              if (passcodeCfg.enabled) setIsLocked(true);
            }}
            hasHiddenPin={hasHiddenPin}
            hiddenThreadsCount={hiddenThreads.length}
            onOpenHiddenChats={() => {
              if (hasHiddenPin) {
                setHiddenPinModal({ mode: "unlock", targetThread: null });
              } else {
                setHiddenListUnlocked(true);
              }
            }}
            onOpenSetupHiddenPin={() => setHiddenPinModal({ mode: "setup", targetThread: null })}
            onOpenChangeHiddenPin={() => setHiddenPinModal({ mode: "change" })}
            onResetHiddenPin={handleResetHiddenPin}
            translateCfg={translateCfg}
            onOpenTranslateModal={() => setTranslateModalOpen(true)}
            threads={nonHiddenThreads}
            aiConfig={aiConfig}
            onAiConfigChange={(cfg) => {
              aiConfigRef.current = cfg;
              setAiConfig(cfg);
            }}
            onOpenAiChat={handleOpenAiChat}
            onProbeAntigravity={handleProbeAntigravity}
            onInstallAntigravity={handleInstallAntigravity}
            onAntigravityLogin={handleAntigravityLogin}
            onSubscribeAntigravityInstallProgress={handleSubscribeAntigravityProgress}
            emergencyStopping={aiEmergencyStopping}
            onEmergencyStop={handleAiEmergencyStop}
            blockedStickersConfig={blockedStickersCfg}
            onBlockedStickerModeChange={handleBlockedStickerModeChange}
            onUnblockStickerRule={handleUnblockSticker}
            onClearBlockedStickers={handleClearBlockedStickers}
            recalledDisplayMode={recalledDisplayMode}
            onRecalledDisplayModeChange={handleRecalledDisplayModeChange}
            showTezaAiCard={showTezaAiCard}
            onToggleShowTezaAiCard={handleToggleShowTezaAiCard}
            relayCfg={relayCfg}
            onRelaySaved={(cfg) => {
              applyRelaySummary(cfg);
              updateCheckFailuresRef.current = 0;
              void checkForUpdates(true);
              if (!authed) {
                void refreshQr();
              }
            }}
            focusRelay={focusRelaySettings}
            focusPasscode={focusPasscodeSettings}
            callDevices={callDevices}
            callDevicesLoading={callDevicesLoading}
            onRefreshCallDevices={refreshCallDevices}
            onSelectCallDevices={handleSelectCallDevices}
            appVersion={appVersion}
            availableUpdate={availableUpdate}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onOpenLocalHistoryBackup={(tab) => setLocalBackupModalState({ open: true, tab })}
            onOpenMediaHub={(tid) => {
              setMediaHubInitialThreadId(tid ?? null);
              setMediaHubOpen(true);
            }}
            sendTyping={sendTyping}
            showTyping={showTyping}
            onToggleTyping={setTypingEnabled}
            shareTezaPresence={shareTezaPresence}
            onToggleShareTezaPresence={handleToggleShareTezaPresence}
            onClose={() => {
              setSettingsOpen(false);
              setFocusRelaySettings(false);
              setFocusPasscodeSettings(false);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
