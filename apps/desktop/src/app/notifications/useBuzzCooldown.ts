import { useEffect, useRef } from "react";
import { computeBuzzCooldownSec, pruneExpiredBuzzCooldowns } from "../../utils/buzz";
import type { InboxModel } from "../conversation/useInbox";
import type { BuzzModel } from "./useBuzz";

interface Inputs {
  inbox: Pick<InboxModel, "selectedId">;
  buzz: Pick<BuzzModel, "buzzCooldownUntil" | "setBuzzCooldownUntil" | "buzzNow" | "setBuzzNow">;
}

export function useBuzzCooldown({
  inbox: { selectedId },
  buzz: { buzzCooldownUntil, setBuzzCooldownUntil, buzzNow, setBuzzNow },
}: Inputs) {
  const activeBuzzUntil = selectedId ? buzzCooldownUntil[selectedId] ?? 0 : 0;
  const activeBuzzUntilRef = useRef(activeBuzzUntil);
  activeBuzzUntilRef.current = activeBuzzUntil;
  const buzzCooldownSec = computeBuzzCooldownSec(activeBuzzUntil, buzzNow);

  useEffect(() => {
    if (activeBuzzUntil <= 0) return;
    const syncNow = () => {
      const now = Date.now();
      setBuzzNow(now);
      if (now >= activeBuzzUntil) {
        setBuzzCooldownUntil((prev) => pruneExpiredBuzzCooldowns(prev, now));
        return true;
      }
      return false;
    };
    if (syncNow()) return;

    const remainingMs = Math.max(0, activeBuzzUntil - Date.now());
    const intervalId = window.setInterval(() => {
      if (syncNow()) {
        window.clearInterval(intervalId);
      }
    }, 250);
    const exactExpiryId = window.setTimeout(() => {
      window.clearInterval(intervalId);
      syncNow();
    }, remainingMs + 25);
    const onResume = () => {
      if (syncNow()) {
        window.clearInterval(intervalId);
      }
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(exactExpiryId);
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [selectedId, activeBuzzUntil]);

  return {
    activeBuzzUntilRef, buzzCooldownSec,
  };
}

export type BuzzCooldownModel = ReturnType<typeof useBuzzCooldown>;
