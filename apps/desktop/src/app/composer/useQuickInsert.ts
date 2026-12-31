import { useCallback } from "react";
import { fetchCachedMediaDataUrl, isDataUrl } from "../../utils/mediaCache";
import { extFromMime } from "../../utils/clipboardParse";
import { getQuickMessageImageUrl } from "../../utils/quickMessages";
import type { QuickMessageItemDto } from "../../types";
import { mergeComposerInsertText } from "../../utils/miniAppBridge";
import type { FeedbackModel } from "../shell/useFeedback";
import type { InboxModel } from "../conversation/useInbox";
import type { DraftsModel } from "./useDrafts";
import type { StagingModel } from "./useStaging";
import type { EditDraftModel } from "./useEditDraft";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
  inbox: Pick<InboxModel, "selectedIdRef">;
  drafts: Pick<DraftsModel, "draftsSnapshotRef">;
  staging: Pick<StagingModel, "addPendingAttachments">;
  editDraft: Pick<EditDraftModel, "setDraftForThread">;
}

export function useQuickInsert({
  feedback: { showError },
  inbox: { selectedIdRef },
  drafts: { draftsSnapshotRef },
  staging: { addPendingAttachments },
  editDraft: { setDraftForThread },
}: Inputs) {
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
    handleInsertQuickMessageFromModal,
  };
}

export type QuickInsertModel = ReturnType<typeof useQuickInsert>;
