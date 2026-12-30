import { createDesktopPresence } from "../../utils/desktopPresence";
import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { bridge, isTauri } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "./useAccount";
import type { InboxModel } from "../conversation/useInbox";
import type { PeopleModel } from "../contacts/usePeople";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { WebWindowsModel } from "../webapps/useWebWindows";
import type { DirectorySyncModel } from "../presence/useDirectorySync";
import type { ReadReceiptsModel } from "../conversation/useReadReceipts";
import type { QuickMessagesModel } from "../settings/useQuickMessages";
import type { ExpiryModel } from "../conversation/useExpiry";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  account: Pick<AccountModel, "authed" | "myProfile" | "myProfileRef" | "authedRef">;
  inbox: Pick<InboxModel, "selectedIdRef" | "threadsRef" | "hasNewerHistoryRef">;
  people: Pick<PeopleModel,
    | "setPresenceTickNow" | "desktopPresenceRef" | "nativeWindowFocusedRef"
    | "lastOnlineStatusesFetchAtRef"
  >;
  layoutState: Pick<LayoutStateModel, "chatPaneVisibleRef">;
  viewport: Pick<ViewportModel, "pendingMarkReadRef" | "latestMsgSeenForThreadRef">;
  assistant: Pick<AssistantModel, "aiChatOpenRef">;
  webWindows: Pick<WebWindowsModel, "hasActiveWebAppRef" | "webAppHubOpenRef">;
  directorySync: Pick<DirectorySyncModel,
    | "refreshGroupInvitesCount" | "refreshOnlineStatuses" | "canReadHere"
    | "updateDesktopPresence" | "refreshOnlineStatusesRef"
  >;
  readReceipts: Pick<ReadReceiptsModel, "tryAutoMarkReadActiveThread">;
  quickMessages: QuickMessagesModel;
  expiry: Pick<ExpiryModel, "hydrateThreadTtls">;
}

export function useConnectionEffects({
  environment: { isPopoutMode },
  account: { authed, myProfile, myProfileRef, authedRef },
  inbox: { selectedIdRef, threadsRef, hasNewerHistoryRef },
  people: {
    setPresenceTickNow, desktopPresenceRef, nativeWindowFocusedRef, lastOnlineStatusesFetchAtRef,
  },
  layoutState: { chatPaneVisibleRef },
  viewport: { pendingMarkReadRef, latestMsgSeenForThreadRef },
  assistant: { aiChatOpenRef },
  webWindows: { hasActiveWebAppRef, webAppHubOpenRef },
  directorySync: {
    refreshGroupInvitesCount, refreshOnlineStatuses, canReadHere, updateDesktopPresence,
    refreshOnlineStatusesRef,
  },
  readReceipts: { tryAutoMarkReadActiveThread },
  quickMessages: { refreshQuickMessages },
  expiry: { hydrateThreadTtls },
}: Inputs) {
  useEffect(() => {
    if (!authed) return;
    const timer = window.setTimeout(() => {
      void refreshGroupInvitesCount();
      void refreshOnlineStatuses();
      void refreshQuickMessages(false);
      void hydrateThreadTtls(false);
    }, 350);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    authed,
    refreshGroupInvitesCount,
    refreshOnlineStatuses,
    refreshQuickMessages,
    hydrateThreadTtls,
  ]);

  useEffect(() => {
    if (!authed) return;
    setPresenceTickNow(Date.now());
    const tickTimer = window.setInterval(() => {
      setPresenceTickNow(Date.now());
    }, 60_000);
    return () => {
      window.clearInterval(tickTimer);
    };
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    const uid = myProfile?.uid;
    if (isTauri() && !uid) return;
    const presence = createDesktopPresence(
      async (active) => {
        if (isPopoutMode || !authedRef.current || myProfileRef.current?.uid !== uid) return;
        await (active ? bridge.presencePingActive(uid) : bridge.presenceDeactivate(uid));
      },
      (active) => {
        if (!active) {
          latestMsgSeenForThreadRef.current = null;
          if (!isPopoutMode) void bridge.setActiveThread(null);
          return;
        }
        const tid = selectedIdRef.current;
        if (tid) {
          const unread = threadsRef.current.find((t) => t.id === tid)?.unread_count ?? 0;
          if (pendingMarkReadRef.current === tid || unread > 0) {
            tryAutoMarkReadActiveThread();
          } else if (
            !isPopoutMode &&
            canReadHere() &&
            chatPaneVisibleRef.current &&
            !aiChatOpenRef.current &&
            !webAppHubOpenRef.current &&
            !hasActiveWebAppRef.current &&
            !hasNewerHistoryRef.current
          ) {
            void bridge.setActiveThread(tid);
          }
        }
        if (!isPopoutMode && Date.now() - lastOnlineStatusesFetchAtRef.current >= 45_000) {
          void refreshOnlineStatusesRef.current();
        }
      },
    );
    desktopPresenceRef.current = presence;
    let lastMoveAt = 0;
    const input = () => updateDesktopPresence("input");
    const onPointerMove = () => {
      const now = Date.now();
      if (now - lastMoveAt < 2_000) return;
      lastMoveAt = now;
      updateDesktopPresence("input");
    };
    const blur = () => updateDesktopPresence("blur");
    const hide = () => updateDesktopPresence("hide");
    const visibility = () =>
      updateDesktopPresence(document.visibilityState === "visible" ? "tick" : "hide");
    // Native tray/minimize events can precede WebView visibility changes.
    let disposed = false;
    let unlistenFocus: (() => void) | undefined;
    if (isTauri()) {
      const win = getCurrentWindow();
      const setNativeFocus = (focused: boolean) => {
        if (disposed) return;
        nativeWindowFocusedRef.current = focused;
        if (focused) input();
        else blur();
      };
      void win.onFocusChanged(({ payload }) => setNativeFocus(payload))
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlistenFocus = unlisten;
        })
        .catch(() => undefined);
      void win.isFocused().then((focused) => {
        if (nativeWindowFocusedRef.current !== null || disposed) return;
        nativeWindowFocusedRef.current = focused;
        if (focused) input();
        else blur();
      }).catch(() => { if (!disposed) input(); });
    } else {
      input();
    }
    window.addEventListener("pointerdown", input, true);
    window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    window.addEventListener("keydown", input, true);
    window.addEventListener("wheel", input, { capture: true, passive: true });
    window.addEventListener("focus", input);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    let timer: number;
    const tick = () => {
      updateDesktopPresence("tick");
      const remaining = presence.remainingActiveMs(Date.now());
      timer = window.setTimeout(tick, Math.min(15_000, remaining ?? 15_000));
    };
    timer = window.setTimeout(tick, 15_000);
    const refresh = window.setInterval(() => {
      if (!isPopoutMode && canReadHere()) void refreshOnlineStatusesRef.current();
    }, 75_000);

    return () => {
      disposed = true;
      unlistenFocus?.();
      nativeWindowFocusedRef.current = null;
      presence.dispose();
      desktopPresenceRef.current = null;
      window.clearTimeout(timer);
      window.clearInterval(refresh);
      window.removeEventListener("pointerdown", input, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("keydown", input, true);
      window.removeEventListener("wheel", input, true);
      window.removeEventListener("focus", input);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [authed, myProfile?.uid, isPopoutMode, canReadHere, updateDesktopPresence, tryAutoMarkReadActiveThread]);
}
