import { useCallback, useEffect } from "react";
import { bridge } from "../../bridge";
import type { EnvironmentModel } from "../shell/useEnvironment";
import type { FeedbackModel } from "../shell/useFeedback";
import type { LayoutStateModel } from "../shell/useLayoutState";
import type { AssistantModel } from "../ai/useAssistant";
import type { MiniSessionsModel } from "./useMiniSessions";
import type { ResponsiveLayoutModel } from "../shell/useResponsiveLayout";
import type { AlertsModel } from "../notifications/useAlerts";
import type { AssistantNavigationModel } from "../ai/useAssistantNavigation";

interface Inputs {
  environment: Pick<EnvironmentModel, "tRef">;
  feedback: Pick<FeedbackModel, "showError">;
  layoutState: Pick<LayoutStateModel, "setMobilePane">;
  assistant: Pick<AssistantModel,
    | "setAiChatOpen" | "setAiDraftBySession" | "activeAiSessionIdRef" | "aiConfigRef"
  >;
  miniSessions: Pick<MiniSessionsModel,
    | "pendingAiMiniAppBuild" | "setPendingAiMiniAppBuild" | "enablingMiniAppBuilder"
    | "setEnablingMiniAppBuilder"
  >;
  responsiveLayout: Pick<ResponsiveLayoutModel, "leaveWebApps" | "layout">;
  alerts: Pick<AlertsModel, "showSocialNotice">;
  assistantNavigation: Pick<AssistantNavigationModel, "handleAiQuickSwitchConfig">;
}

export function useAiBuilder({
  environment: { tRef },
  feedback: { showError },
  layoutState: { setMobilePane },
  assistant: { setAiChatOpen, setAiDraftBySession, activeAiSessionIdRef, aiConfigRef },
  miniSessions: {
    pendingAiMiniAppBuild, setPendingAiMiniAppBuild, enablingMiniAppBuilder,
    setEnablingMiniAppBuilder,
  },
  responsiveLayout: { leaveWebApps, layout },
  alerts: { showSocialNotice },
  assistantNavigation: { handleAiQuickSwitchConfig },
}: Inputs) {
  const openAiMiniAppBuildChat = useCallback(
    (groupId?: string, groupTitle?: string, customPrompt?: string) => {
      const prompt =
        customPrompt ??
        (groupId
          ? tRef.current("miniAppAiQuickPromptGroup", {
              group: groupTitle || groupId,
              groupId,
            })
          : tRef.current("miniAppAiQuickPromptPersonal"));
      const sid = activeAiSessionIdRef.current || "default";
      setAiDraftBySession((prev) => ({
        ...prev,
        [sid]: prompt,
      }));
      leaveWebApps();
      setAiChatOpen(true);
      if (layout.mode === "single") setMobilePane("chat");
    },
    [layout.mode, leaveWebApps],
  );

  const handleQuickBuildMiniAppWithAi = useCallback(
    (groupId?: string, groupTitle?: string, customPrompt?: string) => {
      if (!aiConfigRef.current?.allow_miniapp_builder) {
        setPendingAiMiniAppBuild({ groupId, groupTitle, customPrompt });
        return;
      }
      openAiMiniAppBuildChat(groupId, groupTitle, customPrompt);
    },
    [openAiMiniAppBuildChat],
  );

  const handleForkMiniAppWithAi = useCallback(
    async (opts: {
      appId: string;
      name: string;
      groupId?: string;
      groupTitle?: string;
      version?: string;
    }) => {
      try {
        const forked = await bridge.miniappForkToDraft({
          source_app_id: opts.appId,
          group_id: opts.groupId ?? null,
          version: opts.version ?? null,
        });
        showSocialNotice(
          tRef.current("miniAppForkedToDraftToast", {
            draftId: forked.draftId,
            name: opts.name || forked.manifestName,
          }),
          "success",
        );
        const filesSummary = forked.files.join(", ");
        const prompt = opts.groupId
          ? tRef.current("miniAppAiEditPromptGroup", {
              name: opts.name || forked.manifestName,
              sourceAppId: forked.sourceAppId,
              draftId: forked.draftId,
              manifestId: forked.manifestId,
              version: forked.manifestVersion,
              files: filesSummary,
              group: opts.groupTitle || opts.groupId,
              groupId: opts.groupId,
            })
          : tRef.current("miniAppAiEditPromptPersonal", {
              name: opts.name || forked.manifestName,
              sourceAppId: forked.sourceAppId,
              draftId: forked.draftId,
              manifestId: forked.manifestId,
              version: forked.manifestVersion,
              files: filesSummary,
            });
        handleQuickBuildMiniAppWithAi(opts.groupId, opts.groupTitle, prompt);
      } catch (err) {
        showError(err);
      }
    },
    [handleQuickBuildMiniAppWithAi, showError, showSocialNotice],
  );

  const handleConfirmEnableAiMiniAppBuilder = useCallback(async () => {
    if (!pendingAiMiniAppBuild || enablingMiniAppBuilder) return;
    const target = pendingAiMiniAppBuild;
    setEnablingMiniAppBuilder(true);
    try {
      await handleAiQuickSwitchConfig({ allow_miniapp_builder: true });
      setPendingAiMiniAppBuild(null);
      showSocialNotice(tRef.current("miniAppAiBuilderEnabledToast"), "success");
      openAiMiniAppBuildChat(target.groupId, target.groupTitle, target.customPrompt);
    } catch (err) {
      showError(err);
    } finally {
      setEnablingMiniAppBuilder(false);
    }
  }, [
    enablingMiniAppBuilder,
    handleAiQuickSwitchConfig,
    openAiMiniAppBuildChat,
    pendingAiMiniAppBuild,
    showError,
    showSocialNotice,
  ]);

  useEffect(() => {
    if (!pendingAiMiniAppBuild) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !enablingMiniAppBuilder) {
        e.preventDefault();
        setPendingAiMiniAppBuild(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingAiMiniAppBuild, enablingMiniAppBuilder]);

  return {
    handleQuickBuildMiniAppWithAi, handleForkMiniAppWithAi, handleConfirmEnableAiMiniAppBuilder,
  };
}

export type AiBuilderModel = ReturnType<typeof useAiBuilder>;
