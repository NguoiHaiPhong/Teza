import { Suspense } from "react";
import { MediaLightbox, MediaVideoPip } from "../shell/lazyWindows";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ViewerModel } from "./useViewer";
import type { PeopleModel } from "../contacts/usePeople";
import type { PreferencesModel } from "../settings/usePreferences";
import type { LightboxModel } from "./useLightbox";
import type { VideoPipModel } from "./useVideoPip";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLocked">;
  inbox: Pick<InboxModel, "selectedIdRef">;
  viewer: Pick<ViewerModel,
    | "lightboxState" | "setLightboxState" | "floatingMediaVideo" | "setFloatingMediaVideo"
    | "setMediaHubOpen"
  >;
  people: Pick<PeopleModel, "setContactsOpen">;
  preferences: Pick<PreferencesModel, "setSettingsOpen" | "setSettingsInitialTab">;
  lightbox: Pick<LightboxModel, "openLightboxForVideo" | "handleOpenMediaVideoPip">;
  videoPip: Pick<VideoPipModel, "handleJumpToPipMessage">;
}

export function ViewerDialogs({
  feedback: { showError },
  lockState: { effectiveLocked },
  inbox: { selectedIdRef },
  viewer: {
    lightboxState, setLightboxState, floatingMediaVideo, setFloatingMediaVideo, setMediaHubOpen,
  },
  people: { setContactsOpen },
  preferences: { setSettingsOpen, setSettingsInitialTab },
  lightbox: { openLightboxForVideo, handleOpenMediaVideoPip },
  videoPip: { handleJumpToPipMessage },
}: Inputs) {
  return (
    <>
      {lightboxState && (
        <Suspense fallback={null}>
          <MediaLightbox
            items={lightboxState.items}
            activeIndex={lightboxState.index}
            isLocked={effectiveLocked}
            onIndexChange={(idx) =>
              setLightboxState((prev) => (prev ? { ...prev, index: idx } : null))
            }
            onClose={() => setLightboxState(null)}
            onNotify={showError}
            onOpenAiSetup={() => {
              setLightboxState(null);
              setSettingsInitialTab("ai");
              setSettingsOpen(true);
            }}
            onJumpToMessage={(item) => {
              if (!item.msgId) return;
              setMediaHubOpen(false);
              setContactsOpen(false);
              handleJumpToPipMessage(item.threadId || selectedIdRef.current || "", item.msgId, {
                attachmentUrl: item.url || null,
                thumbUrl: item.thumbUrl ?? null,
              });
            }}
            onOpenVideoPip={(item, currentTime, autoPlay) =>
              handleOpenMediaVideoPip({
                url: item.url,
                title: item.title,
                threadId: item.threadId,
                msgId: item.msgId,
                initialTime: currentTime,
                autoPlay,
              })
            }
          />
        </Suspense>
      )}

      {floatingMediaVideo && (
        <Suspense fallback={null}>
          <MediaVideoPip
            video={floatingMediaVideo}
            isLocked={effectiveLocked}
            onClose={() => setFloatingMediaVideo(null)}
            onExpandToLightbox={(video, currentTime) => {
              setFloatingMediaVideo(null);
              openLightboxForVideo(video.url, video.title, {
                threadId: video.threadId,
                msgId: video.msgId,
                initialTime: currentTime,
              });
            }}
            onJumpToMessage={handleJumpToPipMessage}
          />
        </Suspense>
      )}
    </>
  );
}
