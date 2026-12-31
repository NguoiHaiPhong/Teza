import { Suspense } from "react";
import { bridge } from "../../bridge";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import type { PendingAttachment } from "../../types";
import {
  CreatePollModal, LanShareModal, QuickVietQrModal, AiComposeModal,
} from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ShareDialogsModel } from "./useShareDialogs";
import type { EditorsModel } from "../media/useEditors";
import type { PreferencesModel } from "../settings/usePreferences";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { SendTextModel } from "./useSendText";
import type { FileActionsModel } from "../media/useFileActions";
import type { PermissionsModel } from "../groups/usePermissions";
import type { AttachmentDeliveryModel } from "./useAttachmentDelivery";

interface Inputs {
  environment: Pick<EnvironmentModel, "lang" | "t">;
  account: Pick<AccountModel, "authed" | "myProfile" | "myProfileRef" | "authedRef">;
  lockState: Pick<LockStateModel, "effectiveLockedRef" | "effectiveLocked">;
  inbox: Pick<InboxModel, "setThreads" | "setMessages" | "activeThread" | "selectedIdRef">;
  shareDialogs: Pick<ShareDialogsModel,
    | "lanShareModalOpen" | "setLanShareModalOpen" | "lanShareInitialMode"
    | "lanShareInitialPaths" | "setLanShareInitialPaths" | "quickVietQrTransfer"
    | "setQuickVietQrTransfer" | "createPollOpen" | "setCreatePollOpen"
  >;
  editors: Pick<EditorsModel, "aiComposeModalState" | "setAiComposeModalState">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "settingsOpen" | "setSettingsInitialTab">;
  languageTools: Pick<LanguageToolsModel, "aiTranslateSetupOpen" | "translateModalOpen">;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  sendText: Pick<SendTextModel, "sendTextInternal" | "handleSendText">;
  fileActions: Pick<FileActionsModel, "handleOpenExternalUrl">;
  permissions: Pick<PermissionsModel, "activeThreadHasLanPeer">;
  attachmentDelivery: AttachmentDeliveryModel;
}

export function CreationDialogs({
  environment: { lang, t },
  account: { authed, myProfile, myProfileRef, authedRef },
  lockState: { effectiveLockedRef, effectiveLocked },
  inbox: { setThreads, setMessages, activeThread, selectedIdRef },
  shareDialogs: {
    lanShareModalOpen, setLanShareModalOpen, lanShareInitialMode, lanShareInitialPaths,
    setLanShareInitialPaths, quickVietQrTransfer, setQuickVietQrTransfer, createPollOpen,
    setCreatePollOpen,
  },
  editors: { aiComposeModalState, setAiComposeModalState },
  preferences: { setSettingsOpen, settingsOpen, setSettingsInitialTab },
  languageTools: { aiTranslateSetupOpen, translateModalOpen },
  scrollControls: { snapScrollToBottom },
  sendText: { sendTextInternal, handleSendText },
  fileActions: { handleOpenExternalUrl },
  permissions: { activeThreadHasLanPeer },
  attachmentDelivery: { handleSendAttachment },
}: Inputs) {
  return (
    <>
      {aiComposeModalState && authed && aiComposeModalState.accountUid === myProfile?.uid && (
        <Suspense fallback={null}>
          <AiComposeModal
            key={aiComposeModalState.targetThreadId}
            initialView={aiComposeModalState.view}
            initialPreset={aiComposeModalState.preset}
            initialRecipientName={aiComposeModalState.recipientName}
            action={aiComposeModalState.action}
            destination={aiComposeModalState.targetName}
            isLocked={effectiveLocked || aiTranslateSetupOpen || translateModalOpen || settingsOpen}
            onClose={() => setAiComposeModalState(null)}
            onOpenAiSetup={() => {
              setAiComposeModalState(null);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onApply={async (res) => {
              const { action, accountUid, targetThreadId, apply } = aiComposeModalState;
              if (!targetThreadId || effectiveLockedRef.current || !authedRef.current || myProfileRef.current?.uid !== accountUid) {
                throw new Error(t("sendErrorFallback"));
              }
              if (action === "draft") {
                if (!apply || selectedIdRef.current !== targetThreadId) {
                  throw new Error(lang === "en" ? "The chat has changed. Your draft was not replaced." : lang === "ko" ? "채팅이 변경되어 초안을 바꾸지 않았습니다." : "Hội thoại đã thay đổi. Bản nháp chưa bị thay thế.");
                }
                apply(res.text, res.text_styles);
                return;
              }
              const sent = await sendTextInternal(targetThreadId, res.text, null, undefined, 0, res.text_styles);
              if (!sent) throw new Error(t("sendErrorFallback"));
            }}
            onSubmitFile={async (file, caption) => {
              const { targetThreadId, accountUid } = aiComposeModalState;
              if (!targetThreadId || effectiveLockedRef.current || !authedRef.current || myProfileRef.current?.uid !== accountUid) {
                throw new Error(t("sendErrorFallback"));
              }
              const att: PendingAttachment = {
                kind: "raw",
                file,
                fileName: file.name,
                sizeBytes: file.size,
                isImage: true,
                previewUrl: null,
                skipNormalize: true,
              };
              const sent = await handleSendAttachment(att, caption, { threadId: targetThreadId });
              if (sent === false) {
                throw new Error(t("sendFailedPrefix"));
              }
            }}
          />
        </Suspense>
      )}

      {lanShareModalOpen && (
        <Suspense fallback={null}>
          <LanShareModal
            open={lanShareModalOpen}
            initialMode={lanShareInitialMode}
            initialPaths={lanShareInitialPaths}
            activeThreadTitle={activeThread?.title ?? null}
            activeThreadKind={activeThread?.kind ?? null}
            peerOnSameLan={activeThreadHasLanPeer}
            onClose={() => {
              setLanShareModalOpen(false);
              setLanShareInitialPaths([]);
            }}
            onSendChatMessage={
              activeThread && !effectiveLocked
                ? async (text) => {
                    const sent = await handleSendText(text);
                    if (sent === false) {
                      throw new Error(t("sendFailedPrefix"));
                    }
                  }
                : undefined
            }
            onOpenExternalUrl={handleOpenExternalUrl}
          />
        </Suspense>
      )}

      {quickVietQrTransfer && (
        <Suspense fallback={null}>
          <QuickVietQrModal
            transfer={quickVietQrTransfer}
            isLocked={effectiveLocked}
            onClose={() => setQuickVietQrTransfer(null)}
          />
        </Suspense>
      )}

      {activeThread && activeThread.kind === "group" && createPollOpen && (
        <Suspense fallback={null}>
          <CreatePollModal
            open={createPollOpen}
            isLocked={effectiveLocked}
            groupTitle={activeThread.title}
            onClose={() => setCreatePollOpen(false)}
            onSubmit={async (payload) => {
              const msg = await bridge.createPoll(
                activeThread.id,
                payload.question,
                payload.options,
                payload.expiredTimeMs,
                payload.allowMulti,
                payload.allowAddOption,
                payload.isAnonymous,
              );
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              snapScrollToBottom();
            }}
          />
        </Suspense>
      )}
    </>
  );
}
