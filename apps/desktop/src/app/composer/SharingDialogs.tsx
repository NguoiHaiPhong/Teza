import { Suspense } from "react";
import { bridge } from "../../bridge";
import { createMemeAttachment } from "../../utils/memeDraft";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import { MAX_STAGED_ATTACHMENTS } from "../../utils/outboxState";
import type { PendingAttachment } from "../../types";
import { SendContactCardModal, SendBankAccountModal, MemeStudioModal } from "../shell/lazyWindows";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { MembershipModel } from "../groups/useMembership";
import type { ShareDialogsModel } from "./useShareDialogs";
import type { EditorsModel } from "../media/useEditors";
import type { PreferencesModel } from "../settings/usePreferences";
import type { RelayStateModel } from "../session/useRelayState";
import type { AlertsModel } from "../notifications/useAlerts";
import type { ScrollControlsModel } from "../conversation/useScrollControls";
import type { ContactActionsModel } from "../contacts/useContactActions";
import type { SendTextModel } from "./useSendText";
import type { PermissionsModel } from "../groups/usePermissions";
import type { MemeActionsModel } from "../media/useMemeActions";
import type { AttachmentDeliveryModel } from "./useAttachmentDelivery";

interface Inputs {
  environment: Pick<EnvironmentModel, "t">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "setThreads" | "setMessages" | "activeThread">;
  replies: Pick<RepliesModel, "setReplyFocusSeq">;
  membership: Pick<MembershipModel, "groupSendLockedRef">;
  shareDialogs: Pick<ShareDialogsModel,
    | "sendContactCardOpen" | "setSendContactCardOpen" | "sendBankAccountOpen"
    | "setSendBankAccountOpen"
  >;
  editors: Pick<EditorsModel, "memeStudioRef" | "closeMemeStudio">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  relayState: Pick<RelayStateModel, "relayCfg">;
  alerts: Pick<AlertsModel, "addPendingAttachments">;
  scrollControls: Pick<ScrollControlsModel, "snapScrollToBottom">;
  contactActions: Pick<ContactActionsModel, "orderedContacts">;
  sendText: Pick<SendTextModel, "handleSendText">;
  permissions: Pick<PermissionsModel, "isGroupSendLocked">;
  memeActions: Pick<MemeActionsModel,
    | "isCurrentMemeStudio" | "validateMemeStudio" | "memeAiConfig" | "activeMemeStudio"
  >;
  attachmentDelivery: AttachmentDeliveryModel;
}

export function SharingDialogs({
  environment: { t },
  lockState: { effectiveLocked },
  inbox: { setThreads, setMessages, activeThread },
  replies: { setReplyFocusSeq },
  membership: { groupSendLockedRef },
  shareDialogs: {
    sendContactCardOpen, setSendContactCardOpen, sendBankAccountOpen, setSendBankAccountOpen,
  },
  editors: { memeStudioRef, closeMemeStudio },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  relayState: { relayCfg },
  alerts: { addPendingAttachments },
  scrollControls: { snapScrollToBottom },
  contactActions: { orderedContacts },
  sendText: { handleSendText },
  permissions: { isGroupSendLocked },
  memeActions: { isCurrentMemeStudio, validateMemeStudio, memeAiConfig, activeMemeStudio },
  attachmentDelivery: { handleSendAttachment },
}: Inputs) {
  return (
    <>
      {activeThread && sendContactCardOpen && (
        <Suspense fallback={null}>
          <SendContactCardModal
            open={sendContactCardOpen}
            isLocked={effectiveLocked}
            threadTitle={activeThread.title}
            candidates={orderedContacts}
            onClose={() => setSendContactCardOpen(false)}
            onSubmit={async (contact, phoneNumber) => {
              const msg = await bridge.sendContactCard(activeThread.id, {
                userId: contact.userId,
                displayName: contact.displayName,
                avatar: contact.avatar,
                phoneNumber,
              });
              setMessages((prev) => upsertMsg(prev, msg));
              setThreads((prev) => bumpThreadList(prev, msg, false));
              snapScrollToBottom();
            }}
          />
        </Suspense>
      )}

      {activeThread && sendBankAccountOpen && (
        <Suspense fallback={null}>
          <SendBankAccountModal
            open={sendBankAccountOpen}
            threadTitle={activeThread.title}
            onClose={() => setSendBankAccountOpen(false)}
            onSendQrCard={async (file, caption) => {
              const att: PendingAttachment = {
                kind: "raw",
                file,
                fileName: file.name,
                sizeBytes: file.size,
                isImage: true,
                previewUrl: null,
                skipNormalize: true,
              };
              const sent = await handleSendAttachment(att, caption);
              if (sent === false) {
                throw new Error(t("bankSendFailed"));
              }
            }}
            onSendText={async (text) => {
              const sent = await handleSendText(text);
              if (sent === false) {
                throw new Error(t("bankSendFailed"));
              }
            }}
          />
        </Suspense>
      )}

      {activeMemeStudio && (
        <Suspense fallback={null}>
          <MemeStudioModal
            source={activeMemeStudio.source}
            destination={activeMemeStudio.destination}
            canAttach={!isGroupSendLocked}
            aiConfig={memeAiConfig}
            relayEnabled={Boolean(relayCfg?.enabled)}
            onOpenAiSettings={() => {
              closeMemeStudio();
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onClose={() => {
              if (memeStudioRef.current === activeMemeStudio) closeMemeStudio();
            }}
            onAttach={async (file, signal) => {
              await validateMemeStudio(activeMemeStudio);
              signal.throwIfAborted();
              if (!isCurrentMemeStudio(activeMemeStudio) || groupSendLockedRef.current) {
                throw new DOMException("", "AbortError");
              }
              const att = createMemeAttachment(file, activeMemeStudio.target);
              if (!addPendingAttachments([att])) throw new Error(t("composerAttachmentsMaxLimit", { max: MAX_STAGED_ATTACHMENTS }));
              closeMemeStudio();
              setReplyFocusSeq((n) => n + 1);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
