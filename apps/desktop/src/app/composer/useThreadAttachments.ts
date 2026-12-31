import { useCallback } from "react";
import { matchesDraftReply } from "../../utils/memeDraft";
import type { PendingAttachment, PhotoAlbumBundle } from "../../types";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "./useOutbox";
import type { AttachmentDeliveryModel } from "./useAttachmentDelivery";

interface Inputs {
  replies: Pick<RepliesModel, "replyGraphRef">;
  outbox: Pick<OutboxModel, "composerTarget" | "composerTargetRef">;
  attachmentDelivery: AttachmentDeliveryModel;
}

export function useThreadAttachments({
  replies: { replyGraphRef },
  outbox: { composerTarget, composerTargetRef },
  attachmentDelivery: { handleSendAttachment },
}: Inputs) {
  const handleSendThreadAttachment = useCallback(
    async (
      att: PendingAttachment,
      caption: string,
      rootMsgId: string,
      album?: PhotoAlbumBundle | null,
    ): Promise<boolean> => {
      if (composerTargetRef.current !== composerTarget || !matchesDraftReply(
        composerTarget, rootMsgId, replyGraphRef.current?.repliesByRoot,
      )) return false;
      const sent = await handleSendAttachment(att, caption, { threadId: composerTarget.threadId, rootMsgId, album });
      return Boolean(sent);
    },
    [handleSendAttachment, composerTarget],
  );

  return {
    handleSendThreadAttachment,
  };
}

export type ThreadAttachmentsModel = ReturnType<typeof useThreadAttachments>;
