import {
    useCallback
} from "react";
import { bridge } from "../../bridge";
import type {
    AiConfigDto,
    AiConfigUpdateDto, AntigravityInstallProgressDto,
    ZeroClawInstallProgressDto
} from "../../types";

interface Options {
  aiAutoProbeDoneRef: React.RefObject<boolean>;
  aiConfigRef: React.RefObject<AiConfigDto | null>;
  setAiConfig: (cfg: AiConfigDto) => void;
  markCompleted: () => void;
}

export function useAiProviders({ aiAutoProbeDoneRef, aiConfigRef, setAiConfig, markCompleted }: Options) {
  const handleAiQuickSwitchConfig = useCallback(async (update: AiConfigUpdateDto) => {
    const saved = await bridge.aiUpdateConfig(update);
    aiAutoProbeDoneRef.current = true;
    markCompleted();
    aiConfigRef.current = saved;
    setAiConfig(saved);
    return saved;
  }, [aiAutoProbeDoneRef, aiConfigRef, markCompleted, setAiConfig]);

  const handleAiListModels = useCallback((baseUrl?: string, apiKey?: string) => {
    return bridge.aiListModels(baseUrl, apiKey);
  }, []);

  const handleAiInstallZeroClaw = useCallback(async () => {
    const res = await bridge.aiInstallZeroClaw();
    aiConfigRef.current = res.config;
    setAiConfig(res.config);
    return res;
  }, []);

  const handleSubscribeZeroClawProgress = useCallback(
    (handler: (ev: ZeroClawInstallProgressDto) => void) => {
      return bridge.onZeroClawInstallProgress(handler);
    },
    [],
  );

  const handleProbeAntigravity = useCallback((cliPath?: string) => {
    return bridge.aiProbeAntigravity(cliPath);
  }, []);

  const handleInstallAntigravity = useCallback(async () => {
    const res = await bridge.aiInstallAntigravity();
    aiConfigRef.current = res.config;
    setAiConfig(res.config);
    return res;
  }, []);

  const handleAntigravityLogin = useCallback((methodId?: string) => {
    return bridge.aiAntigravityLogin(methodId);
  }, []);

  const handleSubscribeAntigravityProgress = useCallback(
    (handler: (ev: AntigravityInstallProgressDto) => void) => {
      return bridge.onAntigravityInstallProgress(handler);
    },
    [],
  );

  return {
    handleAiQuickSwitchConfig, handleProbeAntigravity, handleInstallAntigravity,
    handleAntigravityLogin, handleSubscribeAntigravityProgress, handleAiListModels,
    handleAiInstallZeroClaw, handleSubscribeZeroClawProgress,
  };
}
