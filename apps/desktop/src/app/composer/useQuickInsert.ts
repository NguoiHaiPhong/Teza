import { useCallback } from "react";
import { fetchCachedMediaDataUrl, isDataUrl } from "../../utils/mediaCache";
import { extFromMime } from "../../utils/clipboardParse";
import { getQuickMessageImageUrl } from "../../utils/quickMessages";
import type { QuickMessageItemDto } from "../../types";
import { mergeComposerInsertText } from "../../utils/miniAppBridge";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { DetailsModel } from "../drawer/useDetails";
import type { DraftsModel } from "./useDrafts";
import type { EditDraftModel } from "./useEditDraft";
import type { AlertsModel } from "../notifications/useAlerts";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "selectedIdRef">;
  details: Pick<DetailsModel,
    | "setDrawerOpen" | "setDrawerStack" | "drawerTtlSectionRef" | "setDrawerSettingsOpen"
  >;
  drafts: Pick<DraftsModel, "draftsSnapshotRef">;
  editDraft: EditDraftModel;
  alerts: Pick<AlertsModel, "addPendingAttachments">;
}

export function useQuickInsert({
  feedback: { showError },
  inbox: { selectedIdRef },
  details: { setDrawerOpen, setDrawerStack, drawerTtlSectionRef, setDrawerSettingsOpen },
  drafts: { draftsSnapshotRef },
  editDraft: { setDraftForThread },
  alerts: { addPendingAttachments },
}: Inputs) {
  const handleJumpToDrawerTtl = useCallback(() => {
    setDrawerStack([]);
    setDrawerSettingsOpen(true);
    setDrawerOpen(true);
    window.setTimeout(() => {
      const target = drawerTtlSectionRef.current;
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("teza-setting-highlight");
      void target.offsetWidth;
      target.classList.add("teza-setting-highlight");
      window.setTimeout(() => {
        target.classList.remove("teza-setting-highlight");
      }, 1800);
    }, 120);
  }, []);

  const handleInsertQuickMessageFromModal = useCallback(
    (item: QuickMessageItemDto) => {
      const targetTid = selectedIdRef.current;
      if (!targetTid) return;
      if (item.title) {
        const cur = draftsSnapshotRef.current[targetTid] ?? "";
        const merged = mergeComposerInsertText(cur, item.title, "append");
        setDraftForThread(targetTid, merged);
      }
      const mediaUrl = getQuickMessageImageUrl(item);
      if (mediaUrl) {
        void (async () => {
          try {
            const dataUrl = isDataUrl(mediaUrl)
              ? mediaUrl
              : await fetchCachedMediaDataUrl(mediaUrl);
            if (selectedIdRef.current !== targetTid) return;
            const res = await fetch(dataUrl);
            if (selectedIdRef.current !== targetTid) return;
            const blob = await res.blob();
            if (selectedIdRef.current !== targetTid) return;
            const mime = blob.type && blob.type.startsWith("image/") ? blob.type : "image/jpeg";
            const ext = extFromMime(mime) || "jpg";
            const safeBase =
              item.keyword.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "quick_message";
            const file = new File([blob], `qm_${safeBase}.${ext}`, { type: mime });
            const previewUrl = URL.createObjectURL(file);
            if (selectedIdRef.current !== targetTid) {
              URL.revokeObjectURL(previewUrl);
              return;
            }
            addPendingAttachments([
              {
                id: `qm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                kind: "raw",
                file,
                fileName: file.name,
                sizeBytes: file.size,
                isImage: true,
                previewUrl,
              },
            ]);
          } catch (err) {
            if (selectedIdRef.current !== targetTid) return;
            showError(err);
          }
        })();
      }
    },
    [addPendingAttachments, setDraftForThread, showError],
  );

  return {
    handleJumpToDrawerTtl, handleInsertQuickMessageFromModal,
  };
}

export type QuickInsertModel = ReturnType<typeof useQuickInsert>;
