import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "./useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { FoldersStateModel } from "../sidebar/useFoldersState";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { SignInModel } from "./useSignIn";
import type { ThreadSyncModel } from "../sidebar/useThreadSync";

interface Inputs {
  popoutThreadId: string | null;
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel,
    | "setAuthChecking" | "setAuthed" | "setQrError" | "setMyProfile" | "bootedRef"
    | "bootstrappedAuthRef" | "bootstrappedMoreThreadsRef" | "bootstrappedMessagesRef"
  >;
  feedback: Pick<FeedbackModel, "showError">;
  foldersState: Pick<FoldersStateModel, "setCustomFolders">;
  lockState: Pick<LockStateModel, "setHasHiddenPin">;
  inbox: Pick<InboxModel, "setThreads" | "setSelectedId" | "selectedIdRef" | "threadsRef">;
  signIn: SignInModel;
  threadSync: Pick<ThreadSyncModel, "syncRemoteThreads">;
}

export function useBootstrap({
  popoutThreadId,
  environment: { isPopoutMode },
  account: {
    setAuthChecking, setAuthed, setQrError, setMyProfile, bootedRef, bootstrappedAuthRef,
    bootstrappedMoreThreadsRef, bootstrappedMessagesRef,
  },
  feedback: { showError },
  foldersState: { setCustomFolders },
  lockState: { setHasHiddenPin },
  inbox: { setThreads, setSelectedId, selectedIdRef, threadsRef },
  signIn: { refreshQr },
  threadSync: { syncRemoteThreads },
}: Inputs) {
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void bridge
      .appBootstrapSnapshot(60, 50)
      .then((snap) => {
        if (snap.auth.status === "authenticated") {
          bootstrappedAuthRef.current = true;
          bootstrappedMoreThreadsRef.current = Boolean(snap.has_more_threads);
          setMyProfile(snap.auth.profile);
          threadsRef.current = snap.threads;
          setThreads(snap.threads);
          setCustomFolders(snap.folders);
          setHasHiddenPin(Boolean(snap.has_hidden_pin));
          if (isPopoutMode && popoutThreadId) {
            if (snap.selected_thread_id === popoutThreadId) {
              bootstrappedMessagesRef.current = {
                threadId: popoutThreadId,
                messages: snap.initial_messages,
                hasMore: Boolean(snap.has_more_messages),
              };
            }
            setSelectedId(popoutThreadId);
            setAuthed(true);
            if (!snap.threads.some((th) => th.id === popoutThreadId)) {
              void bridge
                .listThreads("all")
                .then((allList) => {
                  const found = allList.find((th) => th.id === popoutThreadId);
                  if (found) {
                    setThreads((prev) =>
                      prev.some((th) => th.id === found.id) ? prev : [...prev, found],
                    );
                  }
                })
                .catch(() => undefined);
            }
          } else {
            if (!selectedIdRef.current && snap.selected_thread_id) {
              bootstrappedMessagesRef.current = {
                threadId: snap.selected_thread_id,
                messages: snap.initial_messages,
                hasMore: Boolean(snap.has_more_messages),
              };
              setSelectedId(snap.selected_thread_id);
            }
            setAuthed(true);
            void syncRemoteThreads();
          }
        } else {
          if (isPopoutMode) {
            if (isTauri()) {
              void getCurrentWindow().close().catch(() => undefined);
            }
            return;
          }
          if (snap.auth.status === "expired") {
            setQrError(snap.auth.reason);
          }
          void refreshQr();
        }
      })
      .catch((err) => {
        if (isPopoutMode) {
          showError(err);
          return;
        }
        setQrError(String(err));
        void refreshQr();
      })
      .finally(() => {
        setAuthChecking(false);
      });
  }, [refreshQr, syncRemoteThreads, isPopoutMode, popoutThreadId, showError]);
}
