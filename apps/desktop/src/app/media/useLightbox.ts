import { useCallback, useEffect, useRef } from "react";
import { bridge, isTauri } from "../../bridge";
import { isDataImageUrl, normalizeMediaRequestUrl } from "../../utils/mediaCache";
import { markFullPhotoLoaded } from "../../utils/networkHealth";
import { isStickerMsgType, matchBlockedStickerRule } from "../../utils/blockedStickers";
import type { LightboxItem } from "../../components/MediaLightbox";
import {
  MEDIA_VIEWER_STANDALONE_STORAGE_KEY, loadMediaViewerStandalone, prepareItemsForStandaloneViewer,
} from "../../utils/mediaViewerPref";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { ViewerModel } from "./useViewer";
import type { PreferencesModel } from "../settings/usePreferences";

interface Inputs {
  account: Pick<AccountModel, "authedRef">;
  lockState: Pick<LockStateModel, "isLockedRef">;
  inbox: Pick<InboxModel, "messagesRef" | "threadsRef">;
  viewer: Pick<ViewerModel,
    | "setLightboxState" | "setFloatingMediaVideo" | "setStandaloneMediaViewer"
    | "standaloneMediaViewerRef"
  >;
  preferences: Pick<PreferencesModel, "blockedStickersCfgRef">;
}

export function useLightbox({
  account: { authedRef },
  lockState: { isLockedRef },
  inbox: { messagesRef, threadsRef },
  viewer: {
    setLightboxState, setFloatingMediaVideo, setStandaloneMediaViewer, standaloneMediaViewerRef,
  },
  preferences: { blockedStickersCfgRef },
}: Inputs) {
  const buildThreadLightboxGallery = useCallback((): LightboxItem[] => {
    const blockedRules = blockedStickersCfgRef.current.rules;
    const out: LightboxItem[] = [];
    for (const m of messagesRef.current) {
      if (m.is_recalled) continue;
      const norm = normalizeMediaRequestUrl(m.attachment_url);
      if (!norm) continue;
      if (isStickerMsgType(m.msg_type) || matchBlockedStickerRule(m, blockedRules) !== null) {
        continue;
      }
      const msgTypeLower = m.msg_type.toLowerCase();
      if (msgTypeLower.includes("voice") || m.msg_type === "3" || m.msg_type === "31") continue;
      const isVid =
        msgTypeLower.includes("video") ||
        m.msg_type === "18" ||
        m.msg_type === "44" ||
        /^data:video\//i.test(norm);
      const thumbUrl = normalizeMediaRequestUrl(m.thumb_url) || m.thumb_url || undefined;
      if (isVid) {
        const videoItem: LightboxItem & { thumbUrl?: string } = {
          url: norm,
          title: m.attachment_name || "Video",
          kind: "video",
          threadId: m.thread_id,
          msgId: m.msg_id,
          thumbUrl,
        };
        out.push(videoItem);
        continue;
      }
      if (
        msgTypeLower.includes("photo") ||
        msgTypeLower.includes("gif") ||
        msgTypeLower.includes("doodle") ||
        m.msg_type === "2" ||
        m.msg_type === "5" ||
        m.msg_type === "7" ||
        m.msg_type === "11" ||
        m.msg_type === "32" ||
        m.msg_type === "37" ||
        m.msg_type === "49" ||
        isDataImageUrl(norm) ||
        /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(norm)
      ) {
        const imageItem: LightboxItem & { thumbUrl?: string } = {
          url: norm,
          title: m.attachment_name || "Hình ảnh",
          kind: "image",
          threadId: m.thread_id,
          msgId: m.msg_id,
          thumbUrl,
        };
        out.push(imageItem);
      }
    }
    return out;
  }, []);

  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === MEDIA_VIEWER_STANDALONE_STORAGE_KEY) {
        setStandaloneMediaViewer(loadMediaViewerStandalone());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const mediaOpenSeqRef = useRef(0);

  const openMediaLightbox = useCallback((items: LightboxItem[], index: number) => {
    if (!items.length || isLockedRef.current || !authedRef.current) return;
    const reqSeq = ++mediaOpenSeqRef.current;
    const clampedIdx = Math.max(0, Math.min(index, items.length - 1));
    if (isTauri() && standaloneMediaViewerRef.current) {
      const convertBlobImage = async (blobUrl: string): Promise<string | null> => {
        try {
          const res = await fetch(blobUrl);
          if (!res.ok) return null;
          const blob = await res.blob();
          if (!blob.type.startsWith("image/")) return null;
          return await new Promise<string | null>((resolve) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve(
                typeof reader.result === "string" &&
                  reader.result.startsWith("data:image/")
                  ? reader.result
                  : null,
              );
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
          });
        } catch {
          return null;
        }
      };
      void prepareItemsForStandaloneViewer(items, clampedIdx, convertBlobImage)
        .then(async (prepared) => {
          if (mediaOpenSeqRef.current !== reqSeq || isLockedRef.current || !authedRef.current) {
            return;
          }
          if (!prepared) {
            setLightboxState({ items, index: clampedIdx });
            return;
          }
          try {
            await bridge.mediaViewerOpen(prepared.items, prepared.activeIndex);
          } catch (err) {
            if (mediaOpenSeqRef.current !== reqSeq || isLockedRef.current || !authedRef.current) {
              return;
            }
            const msg = String(err || "").toLowerCase();
            if (msg.includes("khóa") || msg.includes("đăng nhập") || msg.includes("locked")) {
              return;
            }
            setLightboxState({ items, index: clampedIdx });
          }
        })
        .catch(() => {
          if (mediaOpenSeqRef.current !== reqSeq || isLockedRef.current || !authedRef.current) {
            return;
          }
          setLightboxState({ items, index: clampedIdx });
        });
      return;
    }
    setLightboxState({ items, index: clampedIdx });
  }, []);

  const openLightboxForUrl = useCallback(
    (url: string, title: string, opts?: { threadId?: string; msgId?: string; previewOnly?: boolean }) => {
      const targetUrl = normalizeMediaRequestUrl(url) || url;
      if (targetUrl && !opts?.previewOnly) {
        markFullPhotoLoaded(targetUrl);
      }
      const gallery = buildThreadLightboxGallery();
      const foundIdx = opts?.msgId
        ? gallery.findIndex((item) => item.msgId === opts.msgId)
        : gallery.findIndex((item) => item.url === targetUrl);
      const resolvedIdx =
        foundIdx >= 0 ? foundIdx : gallery.findIndex((item) => item.url === targetUrl);
      if (resolvedIdx >= 0) {
        openMediaLightbox(gallery, resolvedIdx);
      } else {
        openMediaLightbox(
          [
            {
              url: targetUrl,
              title,
              kind: "image",
              previewOnly: opts?.previewOnly,
              threadId: opts?.threadId,
              msgId: opts?.msgId,
            },
          ],
          0,
        );
      }
    },
    [buildThreadLightboxGallery, openMediaLightbox],
  );

  const openLightboxForVideo = useCallback(
    (
      url: string,
      title: string,
      opts?: { threadId?: string; msgId?: string; initialTime?: number },
    ) => {
      const targetUrl = normalizeMediaRequestUrl(url) || url;
      const gallery = buildThreadLightboxGallery();
      const foundIdx = opts?.msgId
        ? gallery.findIndex((item) => item.msgId === opts.msgId)
        : gallery.findIndex((item) => item.url === targetUrl);
      const resolvedIdx =
        foundIdx >= 0 ? foundIdx : gallery.findIndex((item) => item.url === targetUrl);
      if (resolvedIdx >= 0) {
        const itemsWithSeek =
          typeof opts?.initialTime === "number" && opts.initialTime > 0
            ? gallery.map((item, idx) =>
                idx === resolvedIdx ? { ...item, initialTime: opts.initialTime } : item,
              )
            : gallery;
        openMediaLightbox(itemsWithSeek, resolvedIdx);
      } else {
        openMediaLightbox(
          [
            {
              url: targetUrl,
              title,
              kind: "video",
              threadId: opts?.threadId,
              msgId: opts?.msgId,
              initialTime: opts?.initialTime,
            },
          ],
          0,
        );
      }
    },
    [buildThreadLightboxGallery, openMediaLightbox],
  );

  const handleOpenMediaVideoPip = useCallback(
    (opts: {
      url: string;
      title: string;
      threadId?: string;
      msgId?: string;
      initialTime?: number;
      autoPlay?: boolean;
    }) => {
      const threadTitle = opts.threadId
        ? threadsRef.current.find((th) => th.id === opts.threadId)?.title
        : undefined;
      setLightboxState(null);
      setFloatingMediaVideo({
        url: normalizeMediaRequestUrl(opts.url) || opts.url,
        title: opts.title,
        threadId: opts.threadId,
        threadTitle,
        msgId: opts.msgId,
        initialTime: opts.initialTime,
        autoPlay: opts.autoPlay ?? true,
      });
    },
    [],
  );

  return {
    openMediaLightbox, openLightboxForUrl, openLightboxForVideo, handleOpenMediaVideoPip,
  };
}

export type LightboxModel = ReturnType<typeof useLightbox>;
