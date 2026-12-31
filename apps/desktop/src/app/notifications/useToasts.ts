import { useRef, useState } from "react";
import { loadNotifyPrefs } from "../../utils/notifyPrefs";
import { type NotifyStackItem } from "../../utils/notifyStack";
import type { NotificationPrefs, NotifyToastPayload } from "../../types";

export function useToasts() {
  const [notifyPrefs, setNotifyPrefs] = useState<NotificationPrefs>(() => loadNotifyPrefs());

  const [inAppNotifyToasts, setInAppNotifyToasts] = useState<NotifyStackItem[]>([]);
  const [inAppToastHovered, setInAppToastHovered] = useState(false);

  const notifyPrefsRef = useRef<NotificationPrefs>(notifyPrefs);

  const inAppToastsRef = useRef<NotifyStackItem[]>([]);
  inAppToastsRef.current = inAppNotifyToasts;
  const inAppToastHoveredRef = useRef(false);
  const inAppToastPendingRef = useRef<NotifyToastPayload[]>([]);
  const inAppToastFlushTimerRef = useRef<number | null>(null);
  const inAppToastTickTimerRef = useRef<number | null>(null);
  const inAppToastHoverGuardRef = useRef<number | null>(null);

  const testNotifySampleSeqRef = useRef(0);

  notifyPrefsRef.current = notifyPrefs;

  return {
    notifyPrefs, setNotifyPrefs, inAppNotifyToasts, setInAppNotifyToasts, inAppToastHovered,
    setInAppToastHovered, notifyPrefsRef, inAppToastsRef, inAppToastHoveredRef, inAppToastPendingRef,
    inAppToastFlushTimerRef, inAppToastTickTimerRef, inAppToastHoverGuardRef, testNotifySampleSeqRef,
  };
}

export type ToastsModel = ReturnType<typeof useToasts>;
