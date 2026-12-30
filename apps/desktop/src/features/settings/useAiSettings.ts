import { useEffect, useRef, useState } from "react";
import { bridge } from "../../bridge";
import type {
    AiConfigDto, AiMcpStatusDto,
    AiToolAuditEntry
} from "../../types";

import type { SettingsModalProps } from "./types";

interface Options {
  aiConfig: Exclude<SettingsModalProps["aiConfig"], undefined>;
  onAiConfigChange: SettingsModalProps["onAiConfigChange"];
  mountedRef: React.RefObject<boolean>;
  open: SettingsModalProps["open"];
  aiSubTabActive: boolean;
}

export function useAiSettings({
  aiConfig, onAiConfigChange, mountedRef, open, aiSubTabActive,
}: Options) {
  const [aiLocalConfig, setAiLocalConfig] = useState<AiConfigDto | null>(aiConfig);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMcpStatus, setAiMcpStatus] = useState<AiMcpStatusDto | null>(null);
  const [aiToolAuditLogs, setAiToolAuditLogs] = useState<AiToolAuditEntry[]>([]);
  const aiMcpReqSeqRef = useRef(0);

  const aiDirtyRef = useRef(false);

  const onAiConfigChangeRef = useRef(onAiConfigChange);
  onAiConfigChangeRef.current = onAiConfigChange;

  useEffect(() => {
    setAiLocalConfig(aiConfig);
  }, [aiConfig]);

  const refreshAiMcpAndAudit = async () => {
    const seq = ++aiMcpReqSeqRef.current;
    const [statusRes, logsRes] = await Promise.allSettled([
      bridge.aiMcpStatus(),
      bridge.aiListToolAuditLogs(100),
    ]);
    if (!mountedRef.current || seq !== aiMcpReqSeqRef.current) return;
    if (statusRes.status === "fulfilled") {
      setAiMcpStatus(statusRes.value);
    }
    if (logsRes.status === "fulfilled") {
      setAiToolAuditLogs(logsRes.value);
    }
  };

  useEffect(() => {
    if (!open || !aiSubTabActive) return;
    let cancelled = false;
    const seq = ++aiMcpReqSeqRef.current;
    setAiLoading(true);
    void Promise.allSettled([
      bridge.aiGetConfig(),
      bridge.aiMcpStatus(),
      bridge.aiListToolAuditLogs(100),
    ])
      .then(([cfgRes, statusRes, logsRes]) => {
        if (cancelled || !mountedRef.current || seq !== aiMcpReqSeqRef.current) return;
        if (cfgRes.status === "fulfilled") {
          setAiLocalConfig(cfgRes.value);
          onAiConfigChangeRef.current?.(cfgRes.value);
        }
        if (statusRes.status === "fulfilled") {
          setAiMcpStatus(statusRes.value);
        }
        if (logsRes.status === "fulfilled") {
          setAiToolAuditLogs(logsRes.value);
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setAiLoading(false);
      });
    return () => {
      cancelled = true;
      setAiLoading(false);
    };
  }, [open, aiSubTabActive]);

  return {
    aiMcpReqSeqRef, aiDirtyRef, aiLocalConfig, aiLoading, aiMcpStatus, aiToolAuditLogs,
    setAiLocalConfig, refreshAiMcpAndAudit,
  };
}
