import { useState } from "react";
import type { MessageDto } from "../../types";
import type { DetectedBankTransfer } from "../../utils/vietQr";
import type { ForwardCaptureAttachment } from "../../components/ForwardModal";

export function useShareDialogs() {
  const [createReminderOpen, setCreateReminderOpen] = useState(false);
  const [sendContactCardOpen, setSendContactCardOpen] = useState(false);
  const [sendBankAccountOpen, setSendBankAccountOpen] = useState(false);

  const [lanShareModalOpen, setLanShareModalOpen] = useState(false);
  const [lanShareInitialMode, setLanShareInitialMode] = useState<"send" | "receive">("send");
  const [lanShareInitialPaths, setLanShareInitialPaths] = useState<string[]>([]);
  const [lanShareActiveCount, setLanShareActiveCount] = useState(0);
  const [quickVietQrTransfer, setQuickVietQrTransfer] = useState<DetectedBankTransfer | null>(null);
  const [createPollOpen, setCreatePollOpen] = useState(false);

  const [forwardMessages, setForwardMessages] = useState<MessageDto[]>([]);
  const [forwardCaptureAttachment, setForwardCaptureAttachment] =
    useState<ForwardCaptureAttachment | null>(null);

  return {
    createReminderOpen, setCreateReminderOpen, sendContactCardOpen, setSendContactCardOpen,
    sendBankAccountOpen, setSendBankAccountOpen, lanShareModalOpen, setLanShareModalOpen,
    lanShareInitialMode, setLanShareInitialMode, lanShareInitialPaths, setLanShareInitialPaths,
    lanShareActiveCount, setLanShareActiveCount, quickVietQrTransfer, setQuickVietQrTransfer,
    createPollOpen, setCreatePollOpen, forwardMessages, setForwardMessages, forwardCaptureAttachment,
    setForwardCaptureAttachment,
  };
}

export type ShareDialogsModel = ReturnType<typeof useShareDialogs>;
