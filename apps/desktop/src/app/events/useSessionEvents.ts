import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import { upsertMsg } from "../../utils/threadState";
import { mergeOutboxIntoMessages } from "../../utils/outboxState";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { EditorsModel } from "../media/useEditors";
import type { AssistantModel } from "../ai/useAssistant";
import type { ToastsModel } from "../notifications/useToasts";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { BuzzModel } from "../notifications/useBuzz";
import type { ToastStackModel } from "../notifications/useToastStack";
import type { SignInModel } from "../session/useSignIn";
import type { ResetSessionModel } from "../session/useResetSession";
import type { UploadControlsModel } from "../media/useUploadControls";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";
import type { DirectorySyncModel } from "../presence/useDirectorySync";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode" | "tRef">;
  account: Pick<AccountModel,
    | "setAuthed" | "setQrStatus" | "setQrError" | "setConnStatus" | "setMyProfile"
    | "prevConnStatusRef" | "authedRef"
  >;
  lockState: Pick<LockStateModel, "setIsLocked" | "effectiveLockedRef" | "isLockedRef">;
  inbox: Pick<InboxModel,
    | "setMessages" | "selectedIdRef" | "threadsRef" | "serverClockOffsetMsRef"
    | "hasNewerHistoryRef"
  >;
  outbox: Pick<OutboxModel, "outboxByThreadRef" | "lastOptimisticTsRef">;
  details: Pick<DetailsModel, "setDetailsRefreshTick" | "groupMembersCacheRef">;
  editors: Pick<EditorsModel, "closeMemeStudio">;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  toasts: Pick<ToastsModel, "notifyPrefsRef">;
  webWindows: Pick<WebWindowsModel, "webAppInlineTopActiveRef">;
  buzz: Pick<BuzzModel, "buzzTargetRef" | "resetBuzzDispatch">;
  toastStack: Pick<ToastStackModel, "enqueueInAppNotifyToast">;
  signIn: SignInModel;
  resetSession: ResetSessionModel;
  uploadControls: Pick<UploadControlsModel, "refreshShareFileLimits">;
  threadSync: Pick<ThreadSyncModel, "syncRemoteThreads">;
  directorySync: Pick<DirectorySyncModel, "updateDesktopPresence" | "refreshOnlineStatusesRef">;
}

export function useSessionEvents({
  environment: { isPopoutMode, tRef },
  account: {
    setAuthed, setQrStatus, setQrError, setConnStatus, setMyProfile, prevConnStatusRef, authedRef,
  },
  lockState: { setIsLocked, effectiveLockedRef, isLockedRef },
  inbox: {
    setMessages, selectedIdRef, threadsRef, serverClockOffsetMsRef, hasNewerHistoryRef,
  },
  outbox: { outboxByThreadRef, lastOptimisticTsRef },
  details: { setDetailsRefreshTick, groupMembersCacheRef },
  editors: { closeMemeStudio },
  assistant: { aiChatOpenRef },
  toasts: { notifyPrefsRef },
  webWindows: { webAppInlineTopActiveRef },
  buzz: { buzzTargetRef, resetBuzzDispatch },
  toastStack: { enqueueInAppNotifyToast },
  signIn: { refreshQr },
  resetSession: { resetSessionUi },
  uploadControls: { refreshShareFileLimits },
  threadSync: { syncRemoteThreads },
  directorySync: { updateDesktopPresence, refreshOnlineStatusesRef },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://qr-scanned", (ev) => {
        setQrStatus(
          ev.payload
            ? tRef.current("qrStatusScannedUser", { user: ev.payload })
            : tRef.current("qrStatusScannedGeneric"),
        );
      }),
      onDesktopEvent("core://auth-stage", (ev) => {
        setQrStatus(ev.payload);
      }),
      onDesktopEvent("core://notify-handoff", (ev) => {
        if (
          isPopoutMode ||
          isLockedRef.current ||
          !notifyPrefsRef.current.enabled ||
          !notifyPrefsRef.current.notifyWhenFocused ||
          webAppInlineTopActiveRef.current
        ) {
          return;
        }
        for (const item of ev.payload ?? []) {
          if (
            item.thread_id &&
            !aiChatOpenRef.current &&
            item.thread_id === selectedIdRef.current
          ) {
            continue;
          }
          enqueueInAppNotifyToast(item);
        }
      }),
      onDesktopEvent("teza://signing-out", () => {
        buzzTargetRef.current = null;
        closeMemeStudio();
      }),
      onDesktopEvent("teza://passcode-locked", () => {
        if (isPopoutMode) {
          effectiveLockedRef.current = true;
          setIsLocked(true);
          closeMemeStudio();
        }
      }),
      onDesktopEvent("core://auth-authenticated", (ev) => {
        resetBuzzDispatch();
        closeMemeStudio();
        setMyProfile(ev.payload);
        setAuthed(true);
        setQrError(null);
        refreshShareFileLimits();
        void syncRemoteThreads();
      }),
      onDesktopEvent("core://auth-error", (ev) => {
        setQrError(ev.payload);
        setQrStatus(tRef.current("qrStatusAuthFailed"));
      }),
      onDesktopEvent("core://auth-expired", (ev) => {
        if (isPopoutMode) {
          authedRef.current = false;
          closeMemeStudio();
          if (isTauri()) {
            void getCurrentWindow().close().catch(() => undefined);
          }
          return;
        }
        setAuthed(false);
        resetSessionUi();
        setConnStatus("reconnecting");
        setQrError(ev.payload);
        void refreshQr();
      }),
      onDesktopEvent("core://connection-status", (ev) => {
        const prev = prevConnStatusRef.current;
        prevConnStatusRef.current = ev.payload;
        setConnStatus(ev.payload);
        if (prev !== "connected" && ev.payload === "connected") {
          updateDesktopPresence("reconnect");
          void refreshOnlineStatusesRef.current();
          const curTid = selectedIdRef.current;
          if (curTid) {
            const curThread = threadsRef.current.find((t) => t.id === curTid);
            if (
              curThread?.kind === "group" &&
              (groupMembersCacheRef.current[curTid]?.length ?? 0) === 0
            ) {
              setDetailsRefreshTick((n) => n + 1);
            }
          }
        }
        if (
          (prev === "reconnecting" || (prev === "connecting" && threadsRef.current.length > 0)) &&
          ev.payload === "connected"
        ) {
          void syncRemoteThreads();
          const curTid = selectedIdRef.current;
          if (curTid && !hasNewerHistoryRef.current) {
            void bridge
              .loadMessages(curTid, undefined, true)
              .then((page) => {
                if (selectedIdRef.current !== curTid || hasNewerHistoryRef.current) return;
                setMessages((prevMsgs) => {
                  let next = prevMsgs;
                  for (const m of page.messages) {
                    next = upsertMsg(next, m);
                  }
                  return mergeOutboxIntoMessages(curTid, next, outboxByThreadRef.current);
                });
              })
              .catch(() => undefined);
          }
        }
      }),
      onDesktopEvent("core://server-clock-offset", (ev) => {
        const nextOffset = ev.payload;
        if (typeof nextOffset === "number" && Number.isFinite(nextOffset)) {
          const prevOffset = serverClockOffsetMsRef.current;
          serverClockOffsetMsRef.current = nextOffset;
          if (prevOffset - nextOffset > 2_000) {
            lastOptimisticTsRef.current = 0;
          }
        }
      }),
    ]);
  }, [
    syncRemoteThreads, refreshQr, updateDesktopPresence, enqueueInAppNotifyToast, closeMemeStudio,
    resetBuzzDispatch,
  ]);
}
