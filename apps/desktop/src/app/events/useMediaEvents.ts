import { useEffect } from "react";
import { isTauri } from "../../bridge";
import {
  normalizeMediaRequestUrl, TRAY_TRIM_MEDIA_CACHE_BYTES, trimResolvedMediaCache,
} from "../../utils/mediaCache";
import { enforceRecordCap, TRAY_TRIM_GROUP_MEMBERS_MAX } from "../../utils/memoryCaps";
import { applyDownloadProgress } from "../../utils/downloadState";
import { onDesktopEvent } from "../../infrastructure/ipc/desktopEvents";
import { ownSubscriptions } from "../../infrastructure/ipc/subscriptions";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { TransfersModel } from "../media/useTransfers";
import type { ViewerModel } from "../media/useViewer";
import type { DetailsModel } from "../drawer/useDetails";
import type { PeopleModel } from "../contacts/usePeople";
import type { LanguageToolsModel } from "../translation/useLanguageTools";
import type { TezaPeersModel } from "../presence/useTezaPeers";
import type { AssistantEventsModel } from "../ai/useAssistantEvents";
import type { OpenThreadModel } from "../conversation/useOpenThread";

interface Inputs {
  environment: Pick<EnvironmentModel, "isPopoutMode">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel, "setMessages" | "selectedIdRef" | "threadsRef" | "pendingOpenThreadIdRef">;
  transfers: Pick<TransfersModel,
    | "setActiveDownloads" | "setCompletedDownload" | "handledDoneDownloadIdsRef"
  >;
  viewer: Pick<ViewerModel, "setLightboxState" | "setFloatingMediaVideo" | "setMediaHubOpen">;
  details: Pick<DetailsModel, "setGroupMembersCache" | "trimDrawerCache">;
  people: Pick<PeopleModel, "setContactsOpen">;
  languageTools: Pick<LanguageToolsModel, "trimTranslationCache">;
  tezaPeers: Pick<TezaPeersModel, "applyLanPeersList">;
  assistantEvents: AssistantEventsModel;
  openThread: Pick<OpenThreadModel, "openThreadById">;
}

export function useMediaEvents({
  environment: { isPopoutMode },
  lockState: { isLockedRef },
  inbox: { setMessages, selectedIdRef, threadsRef, pendingOpenThreadIdRef },
  transfers: { setActiveDownloads, setCompletedDownload, handledDoneDownloadIdsRef },
  viewer: { setLightboxState, setFloatingMediaVideo, setMediaHubOpen },
  details: { setGroupMembersCache, trimDrawerCache },
  people: { setContactsOpen },
  languageTools: { trimTranslationCache },
  tezaPeers: { applyLanPeersList },
  assistantEvents: { handleJumpToPipMessageRef },
  openThread: { openThreadById },
}: Inputs) {
  useEffect(() => {
    if (!isTauri()) return;
    return ownSubscriptions([
      onDesktopEvent("core://open-thread", (ev) => {
        if (isPopoutMode || !ev.payload) return;
        if (isLockedRef.current) {
          pendingOpenThreadIdRef.current = ev.payload;
          return;
        }
        openThreadById(ev.payload);
      }),
      onDesktopEvent("core://media-viewer-jump", (ev) => {
        if (isPopoutMode || isLockedRef.current || !ev.payload?.msgId) return;
        setMediaHubOpen(false);
        setContactsOpen(false);
        handleJumpToPipMessageRef.current(
          ev.payload.threadId || selectedIdRef.current || "",
          ev.payload.msgId,
        );
      }),
      onDesktopEvent("core://media-viewer-pip", (ev) => {
        if (isPopoutMode || isLockedRef.current || !ev.payload?.url) return;
        const p = ev.payload;
        const threadTitle = p.threadId
          ? threadsRef.current.find((th) => th.id === p.threadId)?.title
          : undefined;
        setLightboxState(null);
        setFloatingMediaVideo({
          url: normalizeMediaRequestUrl(p.url) || p.url,
          title: p.title,
          threadId: p.threadId,
          threadTitle,
          msgId: p.msgId,
          initialTime: p.initialTime,
          autoPlay: p.autoPlay ?? true,
        });
      }),
      onDesktopEvent("teza://memory-trim", () => {
        trimResolvedMediaCache(TRAY_TRIM_MEDIA_CACHE_BYTES);
        trimTranslationCache();
        trimDrawerCache(selectedIdRef.current);
        setGroupMembersCache((prev) =>
          enforceRecordCap(prev, TRAY_TRIM_GROUP_MEMBERS_MAX, selectedIdRef.current),
        );
      }),
      onDesktopEvent("core://download-progress", (ev) => {
        const p = ev.payload;
        setActiveDownloads((prev) => applyDownloadProgress(prev, p));
        if (p.stage === "done" && p.saved_path && !handledDoneDownloadIdsRef.current.has(p.id)) {
          if (handledDoneDownloadIdsRef.current.size > 200) {
            handledDoneDownloadIdsRef.current.clear();
          }
          handledDoneDownloadIdsRef.current.add(p.id);
          setCompletedDownload({
            path: p.saved_path,
            file_name: p.file_name,
            can_open_directly: p.can_open_directly,
          });
        }
      }),
      onDesktopEvent("core://teza-lan-peers", (ev) => {
        applyLanPeersList(ev.payload ?? []);
      }),
      onDesktopEvent("core://message-saved-path", (ev) => {
        const payload = ev.payload;
        if (!payload?.thread_id || !payload?.msg_id || !payload?.saved_path) return;
        if (selectedIdRef.current !== payload.thread_id) return;
        setMessages((prev) => {
          let changed = false;
          const next = prev.map((m) => {
            if (m.msg_id === payload.msg_id && m.saved_path !== payload.saved_path) {
              changed = true;
              return { ...m, saved_path: payload.saved_path };
            }
            return m;
          });
          return changed ? next : prev;
        });
      }),
    ]);
  }, [
    openThreadById, applyLanPeersList,
  ]);
}
