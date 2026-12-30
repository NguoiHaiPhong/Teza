import { useCallback, useRef, useState } from "react";

export function useFeedback() {
  const [toastError, setToastError] = useState<string | null>(null);

  const [socialNotice, setSocialNotice] = useState<{
    text: string;
    tone: "info" | "success" | "warn" | "error";
    action?: { label: string; onClick: () => void };
  } | null>(null);

  const toastErrorTimerRef = useRef<number | null>(null);

  const socialNoticeTimerRef = useRef<number | null>(null);

  const showError = useCallback((err: unknown) => {
    setToastError(String(err));
    if (toastErrorTimerRef.current !== null) {
      window.clearTimeout(toastErrorTimerRef.current);
    }
    toastErrorTimerRef.current = window.setTimeout(() => {
      toastErrorTimerRef.current = null;
      setToastError(null);
    }, 5000);
  }, []);

  return {
    setToastError, toastError, setSocialNotice, socialNotice, toastErrorTimerRef,
    socialNoticeTimerRef, showError,
  };
}

export type FeedbackModel = ReturnType<typeof useFeedback>;
