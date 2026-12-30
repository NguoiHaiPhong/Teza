import { useRef, useState } from "react";
import { type DownloadProgressItem } from "../../utils/downloadState";
import { DEFAULT_SHARE_FILE_LIMITS } from "../../utils/uploadLimits";
import type {
  MessageDto, PendingAttachment, PhotoAlbumBundle, SavedFileResultDto, ShareFileLimitsDto, GifItem,
  UploadProgressEntry,
} from "../../types";

export function useTransfers() {
  const [activeDownloads, setActiveDownloads] = useState<DownloadProgressItem[]>([]);
  const [completedDownload, setCompletedDownload] = useState<SavedFileResultDto | null>(null);

  const [shareFileLimits, setShareFileLimits] = useState<ShareFileLimitsDto>(
    DEFAULT_SHARE_FILE_LIMITS,
  );
  const [activeUploads, setActiveUploads] = useState<UploadProgressEntry[]>([]);
  const cancelledUploadIdsRef = useRef<Set<string>>(new Set());
  const uploadSeqRef = useRef(0);

  const [activeAttachmentUploadIds, setActiveAttachmentUploadIds] = useState<Set<string>>(
    () => new Set(),
  );

  const [batchDownloadProgress, setBatchDownloadProgress] = useState<{
    done: number;
    total: number;
    file_name: string;
  } | null>(null);
  const [savingToCloud, setSavingToCloud] = useState(false);

  const downloadSeqRef = useRef(0);
  const handledDoneDownloadIdsRef = useRef<Set<string>>(new Set());

  const attachmentUploadQueueRef = useRef<Map<string, Promise<void>>>(new Map());

  const activeAttachmentUploadIdsRef = useRef<Set<string>>(new Set());

  const handleSendAttachmentRef = useRef<
    (
      att: PendingAttachment,
      caption: string,
      opts?: {
        threadId?: string;
        rootMsgId?: string;
        clientId?: number;
        normalizedBytes?: Uint8Array;
        normalizedFileName?: string;
        album?: PhotoAlbumBundle | null;
      },
    ) => Promise<MessageDto | false>
  >(async () => false);
  const handleSendGifRef = useRef<
    (
      gif: GifItem,
      opts?: { threadId?: string; rootMsgId?: string; clientId?: number },
    ) => Promise<MessageDto | false>
  >(async () => false);

  return {
    activeDownloads, setActiveDownloads, completedDownload, setCompletedDownload, setShareFileLimits,
    shareFileLimits, activeUploads, setActiveUploads, cancelledUploadIdsRef, uploadSeqRef,
    activeAttachmentUploadIds, setActiveAttachmentUploadIds, batchDownloadProgress,
    setBatchDownloadProgress, savingToCloud, setSavingToCloud, downloadSeqRef,
    handledDoneDownloadIdsRef, attachmentUploadQueueRef, activeAttachmentUploadIdsRef,
    handleSendAttachmentRef, handleSendGifRef,
  };
}

export type TransfersModel = ReturnType<typeof useTransfers>;
