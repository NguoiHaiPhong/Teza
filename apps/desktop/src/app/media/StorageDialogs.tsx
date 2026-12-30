import { Suspense } from "react";
import { invalidateCachedMediaUrl, normalizeMediaRequestUrl } from "../../utils/mediaCache";
import type { LightboxItem } from "../../components/MediaLightbox";
import type { MediaHubItemDto } from "../../types";
import { MediaHubModal, PhoneSyncModal } from "../shell/lazyWindows";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ViewerModel } from "./useViewer";
import type { DetailsModel } from "../drawer/useDetails";
import type { BackupStateModel } from "../sync/useBackupState";
import type { PeopleModel } from "../contacts/usePeople";
import type { AlertsModel } from "../notifications/useAlerts";
import type { FileActionsModel } from "./useFileActions";
import type { LightboxModel } from "./useLightbox";
import type { VideoPipModel } from "./useVideoPip";
import type { StorageCleanupModel } from "../drawer/useStorageCleanup";

interface Inputs {
  account: Pick<AccountModel, "connStatus">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "threads" | "activeThread" | "messagesRef">;
  viewer: Pick<ViewerModel, "mediaHubOpen" | "setMediaHubOpen" | "mediaHubInitialThreadId">;
  details: Pick<DetailsModel, "threadDetails" | "visitDrawerUrls">;
  backupState: Pick<BackupStateModel,
    | "phoneSyncModalOpen" | "setPhoneSyncModalOpen" | "phoneSyncPostLoginBanner"
    | "setPhoneSyncPostLoginBanner" | "phoneRelinkProgress" | "phoneSyncStatus"
  >;
  people: Pick<PeopleModel, "setContactsOpen">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  fileActions: Pick<FileActionsModel, "handleSaveRemoteFile" | "handleOpenExternalUrl">;
  lightbox: Pick<LightboxModel, "openMediaLightbox">;
  videoPip: Pick<VideoPipModel, "handleJumpToPipMessage">;
  storageCleanup: Pick<StorageCleanupModel, "refreshActiveThreadStorageUsage">;
}

export function StorageDialogs({
  account: { connStatus },
  lockState: { effectiveLocked },
  inbox: { threads, activeThread, messagesRef },
  viewer: { mediaHubOpen, setMediaHubOpen, mediaHubInitialThreadId },
  details: { threadDetails, visitDrawerUrls },
  backupState: {
    phoneSyncModalOpen, setPhoneSyncModalOpen, phoneSyncPostLoginBanner, setPhoneSyncPostLoginBanner,
    phoneRelinkProgress, phoneSyncStatus,
  },
  people: { setContactsOpen },
  alerts: { showSocialNotice },
  fileActions: { handleSaveRemoteFile, handleOpenExternalUrl },
  lightbox: { openMediaLightbox },
  videoPip: { handleJumpToPipMessage },
  storageCleanup: { refreshActiveThreadStorageUsage },
}: Inputs) {
  return (
    <>
      {mediaHubOpen && (
        <Suspense fallback={null}>
          <MediaHubModal
            open={mediaHubOpen}
            isLocked={effectiveLocked}
            initialThreadId={mediaHubInitialThreadId}
            threads={threads}
            onClose={() => setMediaHubOpen(false)}
            onJumpToMessage={(tid, mid, hint) => {
              setContactsOpen(false);
              handleJumpToPipMessage(tid, mid, hint);
            }}
            onOpenLightbox={(item: MediaHubItemDto, allVisual: MediaHubItemDto[]) => {
              const gallery: LightboxItem[] = allVisual
                .filter((it) => Boolean(it.attachment_url))
                .map((it): LightboxItem & { thumbUrl?: string } => ({
                  url: normalizeMediaRequestUrl(it.attachment_url) || it.attachment_url || "",
                  title: it.attachment_name || it.thread_title || "Media",
                  kind: it.category === "video" ? "video" : "image",
                  threadId: it.thread_id,
                  msgId: it.msg_id,
                  thumbUrl: normalizeMediaRequestUrl(it.thumb_url) || it.thumb_url || undefined,
                }));
              const idx = gallery.findIndex(
                (g) => g.msgId === item.msg_id && g.threadId === item.thread_id,
              );
              if (idx >= 0) {
                openMediaLightbox(gallery, idx);
              } else if (item.attachment_url) {
                const singleItem: LightboxItem & { thumbUrl?: string } = {
                  url: normalizeMediaRequestUrl(item.attachment_url) || item.attachment_url,
                  title: item.attachment_name || item.thread_title || "Media",
                  kind: item.category === "video" ? "video" : "image",
                  threadId: item.thread_id,
                  msgId: item.msg_id,
                  thumbUrl: normalizeMediaRequestUrl(item.thumb_url) || item.thumb_url || undefined,
                };
                openMediaLightbox([singleItem], 0);
              }
            }}
            onSaveFile={(url, fileName, ref) => handleSaveRemoteFile(url, fileName, ref)}
            onOpenExternalUrl={(url) => handleOpenExternalUrl(url)}
            onNotify={(msg) => showSocialNotice(msg, "info")}
            onStorageChanged={() => {
              for (const m of messagesRef.current) {
                invalidateCachedMediaUrl(m.attachment_url);
                invalidateCachedMediaUrl(m.thumb_url);
              }
              if (threadDetails) {
                for (const it of [
                  ...threadDetails.media_items,
                  ...threadDetails.file_items,
                  ...threadDetails.link_items,
                ]) {
                  invalidateCachedMediaUrl(it.attachment_url);
                  invalidateCachedMediaUrl(it.thumb_url);
                }
              }
              visitDrawerUrls(invalidateCachedMediaUrl);
              if (activeThread?.id) void refreshActiveThreadStorageUsage(activeThread.id);
            }}
          />
        </Suspense>
      )}

      {phoneSyncModalOpen && (
        <Suspense fallback={null}>
          <PhoneSyncModal
            open={phoneSyncModalOpen}
            isLocked={effectiveLocked}
            connStatus={connStatus}
            postLoginPrompt={phoneSyncPostLoginBanner}
            initialSyncStatus={phoneSyncStatus}
            initialRelinkProgress={phoneRelinkProgress}
            onClose={() => {
              setPhoneSyncModalOpen(false);
              setPhoneSyncPostLoginBanner(false);
            }}
            onStorageStatsChanged={() => {
              if (activeThread?.id) void refreshActiveThreadStorageUsage(activeThread.id);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
