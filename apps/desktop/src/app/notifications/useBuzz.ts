import { useCallback, useRef, useState } from "react";
import { type BuzzTarget, type BuzzStreakMap } from "../../utils/buzz";

export function useBuzz() {
  const [buzzShaking, setBuzzShaking] = useState(false);
  const [buzzToast, setBuzzToast] = useState<{
    threadId: string;
    threadTitle: string;
    senderName: string;
    streak: number;
    nonce: number;
  } | null>(null);
  const [buzzToastHovered, setBuzzToastHovered] = useState(false);
  const [buzzCooldownUntil, setBuzzCooldownUntil] = useState<Record<string, number>>({});
  const buzzSendingThreadRef = useRef<Set<string>>(new Set());
  const buzzTargetRef = useRef<BuzzTarget | null>(null);
  const resetBuzzDispatch = useCallback(() => {
    buzzTargetRef.current = null;
    buzzSendingThreadRef.current = new Set();
    setBuzzCooldownUntil({});
  }, []);
  const [buzzNow, setBuzzNow] = useState(() => Date.now());

  const buzzStreaksRef = useRef<BuzzStreakMap>(new Map());
  const buzzShakeTimerRef = useRef<number | null>(null);
  const buzzToastTimerRef = useRef<number | null>(null);

  return {
    buzzShaking, setBuzzShaking, buzzToast, setBuzzToast, buzzToastHovered, setBuzzToastHovered,
    buzzCooldownUntil, setBuzzCooldownUntil, buzzSendingThreadRef, buzzTargetRef, resetBuzzDispatch,
    buzzNow, setBuzzNow, buzzStreaksRef, buzzShakeTimerRef, buzzToastTimerRef,
  };
}

export type BuzzModel = ReturnType<typeof useBuzz>;
