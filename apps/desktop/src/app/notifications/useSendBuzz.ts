import { useCallback, useLayoutEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import { BUZZ_COOLDOWN_MS, sendConfirmedBuzz } from "../../utils/buzz";
import { bumpThreadList, upsertMsg } from "../../utils/threadState";
import type { AccountModel } from "../session/useAccount";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { OutboxModel } from "../composer/useOutbox";
import type { MembershipModel } from "../groups/useMembership";
import type { ActionsStateModel } from "../messages/useActionsState";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { BuzzModel } from "./useBuzz";
import type { OverlayStateModel } from "../shell/useOverlayState";
import type { BuzzCooldownModel } from "./useBuzzCooldown";
import type { RailActionsModel } from "../sidebar/useRailActions";
import type { PermissionsModel } from "../groups/usePermissions";

interface Inputs {
  popoutThreadId: string | null;
  account: Pick<AccountModel, "authedRef">;
  feedback: Pick<FeedbackModel, "showError">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  inbox: Pick<InboxModel, "setThreads" | "setMessages" | "activeThread" | "selectedIdRef">;
  outbox: Pick<OutboxModel, "composerTarget" | "composerTargetRef">;
  membership: Pick<MembershipModel, "groupSendLockedRef">;
  actionsState: Pick<ActionsStateModel, "selectMode">;
  layoutState: Pick<LayoutStateModel, "hasBlockingOverlayRef">;
  viewport: Pick<ViewportModel, "bottomRef" | "chatStageVisibleRef">;
  buzz: Pick<BuzzModel,
    | "setBuzzCooldownUntil" | "buzzSendingThreadRef" | "buzzTargetRef" | "setBuzzNow"
  >;
  overlayState: OverlayStateModel;
  buzzCooldown: Pick<BuzzCooldownModel, "activeBuzzUntilRef">;
  railActions: Pick<RailActionsModel, "chatStageVisible">;
  permissions: Pick<PermissionsModel, "isGroupSendLocked">;
}

export function useSendBuzz({
  popoutThreadId,
  account: { authedRef },
  feedback: { showError },
  lockState: { effectiveLockedRef },
  inbox: { setThreads, setMessages, activeThread, selectedIdRef },
  outbox: { composerTarget, composerTargetRef },
  membership: { groupSendLockedRef },
  actionsState: { selectMode },
  layoutState: { hasBlockingOverlayRef },
  viewport: { bottomRef, chatStageVisibleRef },
  buzz: { setBuzzCooldownUntil, buzzSendingThreadRef, buzzTargetRef, setBuzzNow },
  overlayState: { hasBlockingOverlay },
  buzzCooldown: { activeBuzzUntilRef },
  railActions: { chatStageVisible },
  permissions: { isGroupSendLocked },
}: Inputs) {
  const buzzSession = buzzSendingThreadRef.current;
  const buzzAvailable = Boolean(composerTarget.accountUid) && chatStageVisible &&
    !selectMode && !hasBlockingOverlay && !isGroupSendLocked &&
    !composerTarget.rootMsgId &&
    activeThread?.kind !== "cloud" && activeThread?.id === composerTarget.threadId &&
    (!popoutThreadId || popoutThreadId === composerTarget.threadId);
  const buzzTarget = useMemo(() => buzzAvailable ? { ...composerTarget } : null,
    [buzzAvailable, composerTarget, buzzSession]);
  useLayoutEffect(() => {
    buzzTargetRef.current = buzzTarget;
    return () => { buzzTargetRef.current = null; };
  }, [buzzTarget]);

  const handleSendBuzz = useCallback(async () => {
    if (!buzzTarget || buzzSession !== buzzSendingThreadRef.current) return;
    const targetTid = buzzTarget.threadId;
    if (buzzSession.has(targetTid) || activeBuzzUntilRef.current > Date.now()) return;
    const current = () => authedRef.current && !effectiveLockedRef.current && !groupSendLockedRef.current &&
      !hasBlockingOverlayRef.current && chatStageVisibleRef.current && selectedIdRef.current === targetTid &&
      composerTargetRef.current === composerTarget && document.visibilityState === "visible" && document.hasFocus()
        ? buzzTargetRef.current : null;
    if (current() !== buzzTarget) return;
    buzzSession.add(targetTid);
    const now = Date.now();
    const optimisticUntil = now + BUZZ_COOLDOWN_MS;
    setBuzzCooldownUntil((prev) => ({ ...prev, [targetTid]: optimisticUntil }));
    setBuzzNow(now);
    let sent = false;
    try {
      const msg = await sendConfirmedBuzz(buzzTarget, current, bridge.appGetPasscodeLocked, bridge.sendText);
      sent = Boolean(msg);
      if (!msg || buzzSession !== buzzSendingThreadRef.current || !authedRef.current ||
          composerTargetRef.current.accountUid !== buzzTarget.accountUid) return;
      const sentAt = Date.now();
      setBuzzCooldownUntil((prev) => ({ ...prev, [targetTid]: sentAt + BUZZ_COOLDOWN_MS }));
      setBuzzNow(sentAt);
      setThreads((prev) => bumpThreadList(prev, msg, false));
      if (selectedIdRef.current === targetTid) {
        setMessages((prev) => upsertMsg(prev, msg));
        setTimeout(() => {
          if (current() === buzzTarget) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
        }, 40);
      }
    } catch (err) {
      if (current() === buzzTarget) showError(err);
    } finally {
      buzzSession.delete(targetTid);
      if (!sent && buzzSession === buzzSendingThreadRef.current) {
        setBuzzCooldownUntil((prev) => {
          if (prev[targetTid] !== optimisticUntil) return prev;
          const next = { ...prev };
          delete next[targetTid];
          return next;
        });
      }
    }
  }, [buzzTarget, buzzSession, composerTarget, showError]);

  return {
    buzzTarget, handleSendBuzz,
  };
}

export type SendBuzzModel = ReturnType<typeof useSendBuzz>;
