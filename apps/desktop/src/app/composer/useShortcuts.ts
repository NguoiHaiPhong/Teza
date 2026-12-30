import { useState } from "react";
import type { QuickMessageItemDto } from "../../types";

export function useShortcuts() {
  const [quickMessages, setQuickMessages] = useState<QuickMessageItemDto[]>([]);
  const [quickMessagesLoading, setQuickMessagesLoading] = useState(false);
  const [quickMessagesModalOpen, setQuickMessagesModalOpen] = useState(false);
  const [stickerStoreOpen, setStickerStoreOpen] = useState(false);
  const [stickerStoreInitialCateId, setStickerStoreInitialCateId] = useState<number | null>(null);

  return {
    quickMessages, setQuickMessages, quickMessagesLoading, setQuickMessagesLoading,
    quickMessagesModalOpen, setQuickMessagesModalOpen, setStickerStoreOpen, stickerStoreOpen,
    setStickerStoreInitialCateId, stickerStoreInitialCateId,
  };
}

export type ShortcutsModel = ReturnType<typeof useShortcuts>;
