import { useCallback } from "react";
import { bridge } from "../../bridge";
import { normalizeShareFileLimits, removeUploadProgress } from "../../utils/uploadLimits";
import type { TransfersModel } from "./useTransfers";

interface Inputs {
  transfers: Pick<TransfersModel,
    | "setShareFileLimits" | "setActiveUploads" | "cancelledUploadIdsRef"
  >;
}

export function useUploadControls({
  transfers: { setShareFileLimits, setActiveUploads, cancelledUploadIdsRef },
}: Inputs) {
  const refreshShareFileLimits = useCallback(() => {
    void bridge
      .getAttachmentLimits()
      .then((limits) => setShareFileLimits(normalizeShareFileLimits(limits)))
      .catch(() => undefined);
  }, []);

  const handleCancelUpload = useCallback((uploadId: string) => {
    if (!uploadId) return;
    cancelledUploadIdsRef.current.add(uploadId);
    setActiveUploads((prev) => removeUploadProgress(prev, uploadId));
    void bridge.cancelAttachmentUpload(uploadId).catch(() => undefined);
  }, []);

  return {
    refreshShareFileLimits, handleCancelUpload,
  };
}

export type UploadControlsModel = ReturnType<typeof useUploadControls>;
