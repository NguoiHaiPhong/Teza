import { useCallback, useEffect, useRef, useState } from "react";
import { botIpc, type BotHandoffAlert } from "../../infrastructure/ipc/bot";

export interface BotQuickBadgeState {
  botEnabled: boolean;
  emergencyStopped: boolean;
  profileKey: string;
  pendingDrafts: number;
  openHandoffs: number;
  totalAttention: number;
}

const EMPTY_BADGE: BotQuickBadgeState = {
  botEnabled: false,
  emergencyStopped: false,
  profileKey: "",
  pendingDrafts: 0,
  openHandoffs: 0,
  totalAttention: 0,
};

/**
 * Lightweight live badge subscriber for Titlebar / AccountDashboard / in-app Handoff notices.
 * Consumes zero polling timers — only refreshes on initial mount and push events from BotManager.
 */
export function useBotQuickBadge(
  active: boolean,
  onHandoffAlert?: (alert: BotHandoffAlert) => void,
): BotQuickBadgeState {
  const [badge, setBadge] = useState<BotQuickBadgeState>(EMPTY_BADGE);
  const handoffRef = useRef(onHandoffAlert);
  handoffRef.current = onHandoffAlert;

  const refresh = useCallback(async () => {
    if (!botIpc.available()) return;
    try {
      const snap = await botIpc.getStatus();
      const drafts = snap.pendingDrafts.filter((d) => d.profileKey === snap.config.profileKey).length;
      const handoffs = snap.handoffs.filter((h) => !h.resolved).length;
      setBadge({
        botEnabled: snap.config.enabled && !snap.config.emergencyStopped,
        emergencyStopped: snap.config.emergencyStopped,
        profileKey: snap.config.profileKey,
        pendingDrafts: drafts,
        openHandoffs: handoffs,
        totalAttention: drafts + handoffs,
      });
    } catch {
      // Ignore transient/locked IPC reads; next event reconciles state.
    }
  }, []);

  useEffect(() => {
    if (!active || !botIpc.available()) {
      setBadge(EMPTY_BADGE);
      return;
    }
    let alive = true;
    void refresh();
    const unsubs: Array<() => void> = [];
    void Promise.all([
      botIpc.onStatus(() => {
        if (alive) void refresh();
      }),
      botIpc.onDraft(() => {
        if (alive) void refresh();
      }),
      botIpc.onHandoff((alert) => {
        if (!alive) return;
        handoffRef.current?.(alert);
        void refresh();
      }),
    ]).then((fns) => {
      if (!alive) fns.forEach((f) => f());
      else unsubs.push(...fns);
    });
    return () => {
      alive = false;
      unsubs.forEach((f) => f());
    };
  }, [active, refresh]);

  return badge;
}
