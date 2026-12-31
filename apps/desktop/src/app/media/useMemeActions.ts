import { useCallback, useLayoutEffect, useMemo } from "react";
import { bridge } from "../../bridge";
import {
  assertMemeAccess, loadMemePhoto, matchesMemeSource, type MemeSelection,
} from "../../utils/memeDraft";
import type { MemeStudioSession } from "./memeSession";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { AccountModel } from "../session/useAccount";
import type { LockStateModel } from "../security/useLockState";
import type { InboxModel } from "../conversation/useInbox";
import type { RepliesModel } from "../conversation/useReplies";
import type { OutboxModel } from "../composer/useOutbox";
import type { EditorsModel } from "./useEditors";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { ViewportModel } from "../conversation/useViewport";
import type { AssistantModel } from "../ai/useAssistant";
import type { RelayStateModel } from "../session/useRelayState";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  account: Pick<AccountModel, "authedRef">;
  lockState: Pick<LockStateModel, "effectiveLockedRef">;
  inbox: Pick<InboxModel, "activeThread" | "selectedIdRef">;
  replies: Pick<RepliesModel, "replyGraphRef">;
  outbox: Pick<OutboxModel, "composerTarget" | "composerTargetRef">;
  editors: Pick<EditorsModel, "memeStudio" | "setMemeStudio" | "memeStudioRef" | "closeMemeStudio">;
  layoutState: Pick<LayoutStateModel, "hasBlockingOverlayRef">;
  viewport: Pick<ViewportModel, "chatStageVisibleRef">;
  assistant: Pick<AssistantModel, "aiConfig">;
  relayState: Pick<RelayStateModel, "relayCfg" | "relayCfgLoaded">;
}

export function useMemeActions({
  environment: { tRef },
  account: { authedRef },
  lockState: { effectiveLockedRef },
  inbox: { activeThread, selectedIdRef },
  replies: { replyGraphRef },
  outbox: { composerTarget, composerTargetRef },
  editors: { memeStudio, setMemeStudio, memeStudioRef, closeMemeStudio },
  layoutState: { hasBlockingOverlayRef },
  viewport: { chatStageVisibleRef },
  assistant: { aiConfig },
  relayState: { relayCfg, relayCfgLoaded },
}: Inputs) {
  const isCurrentMemeStudio = useCallback((studio: MemeStudioSession) => {
    const { selection, target, source } = studio;
    const graph = replyGraphRef.current;
    const baseValid =
      memeStudioRef.current === studio &&
      authedRef.current &&
      !effectiveLockedRef.current &&
      chatStageVisibleRef.current &&
      selectedIdRef.current === target.threadId &&
      composerTargetRef.current === target;
    if (!baseValid) return false;
    if (source.kind === "blank") return true;
    return (
      matchesMemeSource(selection, graph?.byId.get(selection.msgId)) &&
      (!target.rootMsgId ||
        Boolean(graph?.repliesByRoot[target.rootMsgId]?.some((m) => m.msg_id === selection.msgId)))
    );
  }, []);

  const validateMemeStudio = useCallback(async (studio: MemeStudioSession) => {
    try {
      await assertMemeAccess(() => isCurrentMemeStudio(studio), bridge.appGetPasscodeLocked);
    } catch (err) {
      if (studio === memeStudioRef.current) closeMemeStudio();
      throw err;
    }
  }, [closeMemeStudio, isCurrentMemeStudio]);

  const handleOpenMeme = useCallback((selection: MemeSelection) => {
    if (hasBlockingOverlayRef.current || selection.threadId !== composerTarget.threadId ||
        composerTargetRef.current !== composerTarget || !composerTarget.accountUid) return;
    const title = activeThread?.title || composerTarget.threadId;
    const rootId = composerTarget.rootMsgId;
    const studio: MemeStudioSession = {
      target: composerTarget,
      selection,
      destination: rootId
        ? tRef.current("replyThreadTitle", { title, count: replyGraphRef.current?.repliesByRoot[rootId]?.length ?? 0 })
        : title,
      source: selection.kind === "text" ? { kind: "text", text: selection.text } : {
        kind: "photo",
        loadImage: async (signal) => {
          await validateMemeStudio(studio);
          const photo = await loadMemePhoto(selection, signal);
          await validateMemeStudio(studio);
          return photo;
        },
      },
    };
    memeStudioRef.current = studio;
    void validateMemeStudio(studio).then(() => {
      if (isCurrentMemeStudio(studio)) setMemeStudio(studio);
    }).catch(() => undefined);
  }, [composerTarget, activeThread?.title, validateMemeStudio, isCurrentMemeStudio]);

  const memeAiConfig = useMemo(() => relayCfgLoaded && relayCfg && aiConfig ? {
    enabled: aiConfig.enabled,
    backend: aiConfig.backend,
    has_api_key: aiConfig.has_api_key,
    api_base_url: aiConfig.api_base_url,
    model: aiConfig.model,
  } : null, [relayCfgLoaded, relayCfg, aiConfig]);
  const activeMemeStudio = memeStudio && isCurrentMemeStudio(memeStudio) ? memeStudio : null;
  useLayoutEffect(() => {
    if (memeStudio && !activeMemeStudio) closeMemeStudio();
  }, [memeStudio, activeMemeStudio, closeMemeStudio]);

  return {
    isCurrentMemeStudio, validateMemeStudio, handleOpenMeme, memeAiConfig, activeMemeStudio,
  };
}

export type MemeActionsModel = ReturnType<typeof useMemeActions>;
