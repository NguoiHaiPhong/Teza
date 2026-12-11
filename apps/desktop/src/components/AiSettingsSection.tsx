import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Blocks,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  OctagonX,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScrollText,
  Shield,
  ShieldAlert,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { useI18n, type TranslationKey } from "../i18n";
import type {
  AiBackendKind,
  AiConfigDto,
  AiConfigUpdateDto,
  AiInstallAntigravityResponseDto,
  AiInstallZeroClawResponseDto,
  AntigravityInstallProgressDto,
  AntigravityProbeDto,
  ThreadDto,
} from "../types";
import { copyTextReliable } from "../utils/clipboard";
import {
  ANTIGRAVITY_INSTALL_PS1_CMD,
  DEFAULT_ANTIGRAVITY_PATH,
  deriveAntigravityReadiness,
  describeAntigravityInstallProgress,
  mergeAntigravityEffortOptions,
  mergeAntigravityModelOptions,
  normalizeAntigravityEffort,
  pickDefaultAntigravityAuthMethod,
  type AntigravityEffortLevel,
  type AntigravityInstallProgressLabels,
} from "../utils/antigravity";
import {
  DEFAULT_FORBIDDEN_PATHS_SUMMARY,
  DEFAULT_SYSTEM_ACCESS_LEVEL,
  DEFAULT_TEZA_ACCESS_LEVEL,
  MAX_ALLOWED_ROOTS,
  formatAuditDecisionLabel,
  formatToolDisplayName,
  getAuditDecisionTone,
  isHighRiskCombination,
  normalizeAllowedRoots,
  normalizeAllowedThreadIds,
  normalizeSystemAccessLevel,
  normalizeTezaAccessLevel,
  type AiMcpStatusDto,
  type AiToolAuditEntry,
  type SystemAccessLevel,
  type TezaAccessLevel,
} from "../utils/aiPermissions";
import {
  AI_CLOUD_PROVIDERS,
  AI_SUMMARY_LANGUAGES,
  DEFAULT_AI_SYSTEM_PROMPT,
  DEFAULT_CLOUD_API_BASE_URL,
  DEFAULT_CLOUD_API_MODEL,
  DEFAULT_ZEROCLAW_MODEL,
  DEFAULT_ZEROCLAW_PATH,
  clampSummaryMessageCount,
  detectAiCloudProvider,
  formatInstallSizeMb,
  formatLocalDateTime,
  formatThreadKindLabel,
  getAiCloudProviderPreset,
  isPublicCloudModelsProvider,
  isSameCloudApiHost,
  isValidAiModelName,
  isValidHttpsApiBaseUrl,
  type AiCliProbeDto,
  type AiCloudProviderPreset,
  type AiModelInfoDto,
  type BadgeTone,
  type ZeroClawInstallProgressDto,
} from "../utils/automationHelpers";

export interface AiSettingsSectionProps {
  config: AiConfigDto | null;
  loading?: boolean;
  relayEnabled?: boolean;
  threads?: ThreadDto[];
  mcpStatus?: AiMcpStatusDto | null;
  auditLogs?: AiToolAuditEntry[];
  emergencyStopping?: boolean;
  onSave: (update: AiConfigUpdateDto) => Promise<AiConfigDto | void>;
  onProbeCli: (cliPath: string, gatewayUrl: string) => Promise<AiCliProbeDto>;
  onInstallZeroClaw: () => Promise<AiInstallZeroClawResponseDto>;
  onListModels?: (baseUrl?: string, apiKey?: string) => Promise<AiModelInfoDto[]>;
  onSubscribeInstallProgress?: (
    handler: (ev: ZeroClawInstallProgressDto) => void,
  ) => Promise<() => void>;
  onProbeAntigravity?: (cliPath?: string) => Promise<AntigravityProbeDto>;
  onInstallAntigravity?: () => Promise<AiInstallAntigravityResponseDto>;
  onAntigravityLogin?: (methodId?: string) => Promise<AntigravityProbeDto>;
  onSubscribeAntigravityInstallProgress?: (
    handler: (ev: AntigravityInstallProgressDto) => void,
  ) => Promise<() => void>;
  onOpenAiChat?: () => void;
  onPickAllowedRootDir?: (title?: string) => Promise<string | null>;
  onRefreshMcpAudit?: () => Promise<void> | void;
  onEmergencyStop?: () => Promise<void> | void;
  onDirtyChange?: (dirty: boolean) => void;
}

function auditBadgeStyle(tone: BadgeTone): React.CSSProperties {
  switch (tone) {
    case "success":
      return { background: "rgba(34, 197, 94, 0.14)", color: "var(--status-success-text)" };
    case "warn":
      return { background: "rgba(245, 158, 11, 0.16)", color: "var(--status-warn-text)" };
    case "danger":
      return { background: "var(--danger-bg)", color: "var(--danger-text)" };
    case "info":
      return { background: "var(--accent-soft)", color: "var(--accent)" };
    case "neutral":
    default:
      return { background: "var(--chip-bg)", color: "var(--text-secondary)" };
  }
}

function describeInstallProgress(progress: ZeroClawInstallProgressDto | null): string {
  if (!progress) return "Đang chuẩn bị cài đặt ZeroClaw...";
  switch (progress.stage) {
    case "checking":
      return "Đang tìm phiên bản ZeroClaw mới nhất...";
    case "downloading": {
      const done = formatInstallSizeMb(progress.downloaded_bytes);
      if (progress.total_bytes && progress.total_bytes > 0) {
        const total = formatInstallSizeMb(progress.total_bytes);
        const pct = Math.min(100, Math.round((progress.downloaded_bytes / progress.total_bytes) * 100));
        return `Đang tải ZeroClaw ${progress.tag ? `(${progress.tag}) ` : ""}— ${done} / ${total} (${pct}%)`;
      }
      return `Đang tải ZeroClaw... (${done})`;
    }
    case "verifying":
      return "Đang kiểm tra độ an toàn của tệp tải về...";
    case "extracting":
      return "Đang cài đặt ZeroClaw vào máy...";
    case "ready":
      return "Cài đặt hoàn tất!";
    default:
      return "Đang cài đặt ZeroClaw...";
  }
}

export function AiSettingsSection({
  config,
  loading = false,
  relayEnabled = false,
  threads = [],
  mcpStatus = null,
  auditLogs = [],
  emergencyStopping = false,
  onSave,
  onProbeCli,
  onInstallZeroClaw,
  onListModels,
  onSubscribeInstallProgress,
  onProbeAntigravity,
  onInstallAntigravity,
  onAntigravityLogin,
  onSubscribeAntigravityInstallProgress,
  onOpenAiChat,
  onPickAllowedRootDir,
  onRefreshMcpAudit,
  onEmergencyStop,
  onDirtyChange,
}: AiSettingsSectionProps) {
  const { t, lang } = useI18n();
  const tr = useCallback(
    (key: string, fallback: string, vars?: Record<string, string | number>): string => {
      const translated = t(key as TranslationKey, vars);
      if (translated !== key) return translated;
      if (!vars) return fallback;
      let text = fallback;
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v));
      }
      return text;
    },
    [t],
  );

  const [enabled, setEnabled] = useState(false);
  const [backend, setBackend] = useState<AiBackendKind>("zeroclaw");

  // Cloud API state (Groq / OpenRouter / xAI Grok / custom HTTPS)
  const [apiBaseUrl, setApiBaseUrl] = useState(DEFAULT_CLOUD_API_BASE_URL);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [cloudModel, setCloudModel] = useState(DEFAULT_CLOUD_API_MODEL);
  const [remoteModels, setRemoteModels] = useState<AiModelInfoDto[]>([]);
  const [modelFilter, setModelFilter] = useState("");
  const [showAllRemoteModels, setShowAllRemoteModels] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsFeedback, setModelsFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  // ZeroClaw local & 2-axis MCP permission state
  const [zeroclawPath, setZeroclawPath] = useState(DEFAULT_ZEROCLAW_PATH);
  const [zeroclawGatewayUrl, setZeroclawGatewayUrl] = useState("");
  const [zeroclawTokenInput, setZeroclawTokenInput] = useState("");
  const [showZeroclawToken, setShowZeroclawToken] = useState(false);
  const [clearZeroclawToken, setClearZeroclawToken] = useState(false);
  const [zeroclawSafeTools, setZeroclawSafeTools] = useState(false);
  const [tezaAccessLevel, setTezaAccessLevel] = useState<TezaAccessLevel>(
    DEFAULT_TEZA_ACCESS_LEVEL,
  );
  const [systemAccessLevel, setSystemAccessLevel] = useState<SystemAccessLevel>(
    DEFAULT_SYSTEM_ACCESS_LEVEL,
  );
  const [allowedRoots, setAllowedRoots] = useState<string[]>([]);
  const [allowedRootInput, setAllowedRootInput] = useState("");
  const [pickingRootDir, setPickingRootDir] = useState(false);
  const [obsidianVaultPath, setObsidianVaultPath] = useState("");
  const [pickingObsidianDir, setPickingObsidianDir] = useState(false);
  const [allowMiniAppBuilder, setAllowMiniAppBuilder] = useState(false);
  const [allowAutoFileWrite, setAllowAutoFileWrite] = useState(false);
  const [allowedThreadIds, setAllowedThreadIds] = useState<string[]>([]);
  const [selectedThreadIdToAdd, setSelectedThreadIdToAdd] = useState("");
  const [manualThreadIdInput, setManualThreadIdInput] = useState("");
  const [showAuditLog, setShowAuditLog] = useState(false);
  const [refreshingAudit, setRefreshingAudit] = useState(false);
  const [localEstopBusy, setLocalEstopBusy] = useState(false);

  // Antigravity CLI (agy acp) state
  const [antigravityPath, setAntigravityPath] = useState(DEFAULT_ANTIGRAVITY_PATH);
  const [antigravityModel, setAntigravityModel] = useState("");
  const [antigravityEffort, setAntigravityEffort] = useState<AntigravityEffortLevel>("");
  const [probingAgy, setProbingAgy] = useState(false);
  const [agyProbe, setAgyProbe] = useState<AntigravityProbeDto | null>(null);
  const [installingAgy, setInstallingAgy] = useState(false);
  const [agyInstallProgress, setAgyInstallProgress] =
    useState<AntigravityInstallProgressDto | null>(null);
  const [loggingInAgy, setLoggingInAgy] = useState(false);
  const [showAgyManualInstall, setShowAgyManualInstall] = useState(false);
  const [copiedAgyManualCmd, setCopiedAgyManualCmd] = useState(false);
  const agyProbeReqSeqRef = useRef(0);
  const agyCopyTimerRef = useRef<number | null>(null);

  // Shared preferences
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_AI_SYSTEM_PROMPT);
  const [summaryLanguage, setSummaryLanguage] = useState("vi");
  const [maxSummaryMessages, setMaxSummaryMessages] = useState(40);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probingCli, setProbingCli] = useState(false);
  const [cliProbe, setCliProbe] = useState<AiCliProbeDto | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installProgress, setInstallProgress] = useState<ZeroClawInstallProgressDto | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(
    null,
  );
  const modelsReqSeqRef = useRef(0);
  const hydratedConfigRef = useRef(false);
  const shouldHydrateNextConfigRef = useRef(true);
  const apiKeyInputRef = useRef(apiKeyInput);
  apiKeyInputRef.current = apiKeyInput;
  const zeroclawGatewayUrlRef = useRef(zeroclawGatewayUrl);
  zeroclawGatewayUrlRef.current = zeroclawGatewayUrl;
  const hasSavedKeyForCurrentHostRef = useRef(false);

  useEffect(() => {
    return () => {
      if (agyCopyTimerRef.current !== null) window.clearTimeout(agyCopyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!config) return;
    if (hydratedConfigRef.current && !shouldHydrateNextConfigRef.current) {
      // Preserve unsaved form edits across non-save config refreshes (e.g. 1-click CLI installs).
      setZeroclawPath(config.zeroclaw_path || DEFAULT_ZEROCLAW_PATH);
      setAntigravityPath(config.antigravity_path || DEFAULT_ANTIGRAVITY_PATH);
      return;
    }
    hydratedConfigRef.current = true;
    shouldHydrateNextConfigRef.current = false;
    setEnabled(config.enabled);
    setBackend(
      config.backend === "cloud_api"
        ? "cloud_api"
        : config.backend === "antigravity"
          ? "antigravity"
          : "zeroclaw",
    );

    const baseUrl = config.api_base_url || DEFAULT_CLOUD_API_BASE_URL;
    setApiBaseUrl(baseUrl);
    const matchedPreset = getAiCloudProviderPreset(detectAiCloudProvider(baseUrl));
    const hasConcreteModel = Boolean(config.model && config.model !== DEFAULT_ZEROCLAW_MODEL);
    setCloudModel(
      config.backend === "antigravity"
        ? matchedPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL
        : hasConcreteModel
          ? config.model
          : config.backend === "zeroclaw" && config.zeroclaw_gateway_url
            ? DEFAULT_ZEROCLAW_MODEL
            : matchedPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL,
    );
    setApiKeyInput("");
    setClearApiKey(false);

    setAntigravityPath(config.antigravity_path || DEFAULT_ANTIGRAVITY_PATH);
    setAntigravityEffort(normalizeAntigravityEffort(config.antigravity_effort));
    setAntigravityModel(
      config.backend === "antigravity" && hasConcreteModel ? config.model.trim() : "",
    );

    setZeroclawPath(config.zeroclaw_path || DEFAULT_ZEROCLAW_PATH);
    setZeroclawGatewayUrl(config.zeroclaw_gateway_url || "");
    setZeroclawTokenInput("");
    setClearZeroclawToken(false);
    setZeroclawSafeTools(Boolean(config.zeroclaw_safe_tools));
    setTezaAccessLevel(normalizeTezaAccessLevel(config.teza_access_level));
    setSystemAccessLevel(normalizeSystemAccessLevel(config.system_access_level));
    setAllowedRoots(normalizeAllowedRoots(config.zeroclaw_allowed_roots));
    setAllowedThreadIds(normalizeAllowedThreadIds(config.zeroclaw_allowed_thread_ids));
    setObsidianVaultPath((config.obsidian_vault_path ?? "").trim());
    setAllowMiniAppBuilder(Boolean(config.allow_miniapp_builder));
    setAllowAutoFileWrite(Boolean(config.allow_auto_file_write));

    setSystemPrompt(config.system_prompt || DEFAULT_AI_SYSTEM_PROMPT);
    setSummaryLanguage(config.summary_language || "vi");
    setMaxSummaryMessages(clampSummaryMessageCount(config.max_summary_messages));
  }, [config]);

  const threadTitleMap = useMemo(() => {
    const map = new Map<string, ThreadDto>();
    for (const th of threads) {
      map.set(th.id, th);
    }
    return map;
  }, [threads]);

  const availableThreadsToAdd = useMemo(() => {
    const chosen = new Set(allowedThreadIds);
    return threads.filter((th) => !chosen.has(th.id));
  }, [threads, allowedThreadIds]);

  const handleAddAllowedRoot = (rawPath: string) => {
    const next = normalizeAllowedRoots([...allowedRoots, rawPath]);
    setAllowedRoots(next);
    setAllowedRootInput("");
  };

  const handleRemoveAllowedRoot = (rootToRemove: string) => {
    setAllowedRoots((prev) => prev.filter((item) => item !== rootToRemove));
  };

  const handlePickAllowedRoot = async () => {
    if (!onPickAllowedRootDir || pickingRootDir) return;
    setPickingRootDir(true);
    try {
      const picked = await onPickAllowedRootDir();
      if (picked && picked.trim()) {
        setAllowedRoots((prev) => normalizeAllowedRoots([...prev, picked]));
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPickingRootDir(false);
    }
  };

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const hydratedBaseline = useMemo(() => {
    if (!config) return null;
    const baseBackend: AiBackendKind =
      config.backend === "cloud_api"
        ? "cloud_api"
        : config.backend === "antigravity"
          ? "antigravity"
          : "zeroclaw";
    const baseUrl = config.api_base_url || DEFAULT_CLOUD_API_BASE_URL;
    const matchedPreset = getAiCloudProviderPreset(detectAiCloudProvider(baseUrl));
    const hasConcreteModel = Boolean(config.model && config.model !== DEFAULT_ZEROCLAW_MODEL);
    const baseModel =
      config.backend === "antigravity"
        ? matchedPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL
        : hasConcreteModel
          ? config.model
          : config.backend === "zeroclaw" && config.zeroclaw_gateway_url
            ? DEFAULT_ZEROCLAW_MODEL
            : matchedPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL;
    const baseAgyModel =
      config.backend === "antigravity" && hasConcreteModel ? config.model.trim() : "";
    return {
      enabled: Boolean(config.enabled),
      backend: baseBackend,
      cloudModel: baseModel.trim(),
      antigravityModel: baseAgyModel,
      antigravityPath: (config.antigravity_path || DEFAULT_ANTIGRAVITY_PATH).trim(),
      antigravityEffort: normalizeAntigravityEffort(config.antigravity_effort),
      apiBaseUrl: baseUrl.trim(),
      zeroclawPath: (config.zeroclaw_path || DEFAULT_ZEROCLAW_PATH).trim(),
      zeroclawGatewayUrl: (config.zeroclaw_gateway_url || "").trim(),
      zeroclawSafeTools: Boolean(config.zeroclaw_safe_tools),
      tezaAccessLevel: normalizeTezaAccessLevel(config.teza_access_level),
      systemAccessLevel: normalizeSystemAccessLevel(config.system_access_level),
      obsidianVaultPath: (config.obsidian_vault_path ?? "").trim(),
      allowMiniAppBuilder: Boolean(config.allow_miniapp_builder),
      allowAutoFileWrite: Boolean(config.allow_auto_file_write),
      allowedRootsJson: JSON.stringify(normalizeAllowedRoots(config.zeroclaw_allowed_roots)),
      allowedThreadIdsJson: JSON.stringify(
        normalizeAllowedThreadIds(config.zeroclaw_allowed_thread_ids),
      ),
      systemPrompt: (config.system_prompt || DEFAULT_AI_SYSTEM_PROMPT).trim(),
      summaryLanguage: config.summary_language || "vi",
      maxSummaryMessages: clampSummaryMessageCount(config.max_summary_messages),
    };
  }, [config]);
  const isFormDirty = Boolean(
    hydratedConfigRef.current &&
      hydratedBaseline &&
      (enabled !== hydratedBaseline.enabled ||
        backend !== hydratedBaseline.backend ||
        cloudModel.trim() !== hydratedBaseline.cloudModel ||
        antigravityModel.trim() !== hydratedBaseline.antigravityModel ||
        antigravityPath.trim() !== hydratedBaseline.antigravityPath ||
        antigravityEffort !== hydratedBaseline.antigravityEffort ||
        apiBaseUrl.trim() !== hydratedBaseline.apiBaseUrl ||
        apiKeyInput.trim().length > 0 ||
        clearApiKey ||
        zeroclawPath.trim() !== hydratedBaseline.zeroclawPath ||
        zeroclawGatewayUrl.trim() !== hydratedBaseline.zeroclawGatewayUrl ||
        zeroclawTokenInput.trim().length > 0 ||
        clearZeroclawToken ||
        zeroclawSafeTools !== hydratedBaseline.zeroclawSafeTools ||
        tezaAccessLevel !== hydratedBaseline.tezaAccessLevel ||
        systemAccessLevel !== hydratedBaseline.systemAccessLevel ||
        obsidianVaultPath.trim() !== hydratedBaseline.obsidianVaultPath ||
        allowMiniAppBuilder !== hydratedBaseline.allowMiniAppBuilder ||
        allowAutoFileWrite !== hydratedBaseline.allowAutoFileWrite ||
        allowedRootInput.trim().length > 0 ||
        selectedThreadIdToAdd.trim().length > 0 ||
        manualThreadIdInput.trim().length > 0 ||
        JSON.stringify(normalizeAllowedRoots(allowedRoots)) !==
          hydratedBaseline.allowedRootsJson ||
        JSON.stringify(normalizeAllowedThreadIds(allowedThreadIds)) !==
          hydratedBaseline.allowedThreadIdsJson ||
        systemPrompt.trim() !== hydratedBaseline.systemPrompt ||
        summaryLanguage !== hydratedBaseline.summaryLanguage ||
        clampSummaryMessageCount(maxSummaryMessages) !== hydratedBaseline.maxSummaryMessages),
  );
  useEffect(() => {
    onDirtyChangeRef.current?.(isFormDirty);
  }, [isFormDirty]);
  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false);
    };
  }, []);

  const handlePickObsidianVault = async () => {
    if (!onPickAllowedRootDir || pickingObsidianDir) return;
    setPickingObsidianDir(true);
    try {
      const picked = await onPickAllowedRootDir(
        tr("aiObsidianPickDialogTitle", "Chọn thư mục Obsidian Vault"),
      );
      if (picked && picked.trim()) {
        setObsidianVaultPath(picked.trim());
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPickingObsidianDir(false);
    }
  };

  const handleAddAllowedThread = (rawId: string) => {
    const clean = rawId.trim();
    if (!clean) return;
    setAllowedThreadIds((prev) => normalizeAllowedThreadIds([...prev, clean]));
    setSelectedThreadIdToAdd("");
    setManualThreadIdInput("");
  };

  const handleRemoveAllowedThread = (threadId: string) => {
    setAllowedThreadIds((prev) => prev.filter((id) => id !== threadId));
  };

  const handleRefreshMcpAuditClick = async () => {
    if (!onRefreshMcpAudit || refreshingAudit) return;
    setRefreshingAudit(true);
    try {
      await onRefreshMcpAudit();
    } finally {
      setRefreshingAudit(false);
    }
  };

  const handleEmergencyStopClick = async () => {
    if (!onEmergencyStop || emergencyStopping || localEstopBusy) return;
    setLocalEstopBusy(true);
    try {
      await onEmergencyStop();
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLocalEstopBusy(false);
    }
  };

  const runProbe = useCallback(
    async (cliPath: string, gwUrl: string) => {
      setProbingCli(true);
      try {
        const result = await onProbeCli(cliPath.trim() || DEFAULT_ZEROCLAW_PATH, gwUrl.trim());
        setCliProbe(result);
      } catch (err) {
        setCliProbe({
          available: false,
          resolved_path: null,
          version: null,
          mode: gwUrl.trim() ? "gateway" : "cli",
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setProbingCli(false);
      }
    },
    [onProbeCli],
  );

  // Auto-check ZeroClaw status when ZeroClaw backend is active.
  useEffect(() => {
    if (!config || backend !== "zeroclaw") return;
    void runProbe(config.zeroclaw_path || DEFAULT_ZEROCLAW_PATH, config.zeroclaw_gateway_url || "");
  }, [backend, config?.zeroclaw_path, config?.zeroclaw_gateway_url, runProbe]);

  useEffect(() => {
    if (!onSubscribeInstallProgress) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void onSubscribeInstallProgress((ev) => {
      if (active) setInstallProgress(ev);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [onSubscribeInstallProgress]);

  const runAgyProbe = useCallback(
    async (cliPath?: string) => {
      if (!onProbeAntigravity || relayEnabled) return null;
      const seq = ++agyProbeReqSeqRef.current;
      setProbingAgy(true);
      try {
        const result = await onProbeAntigravity(cliPath?.trim() || DEFAULT_ANTIGRAVITY_PATH);
        if (seq === agyProbeReqSeqRef.current) {
          setAgyProbe(result);
        }
        return result;
      } catch (err) {
        const fallbackProbe: AntigravityProbeDto = {
          available: false,
          supports_acp: false,
          needs_update: false,
          authenticated: false,
          version: null,
          resolved_path: null,
          tier_name: null,
          auth_methods: [],
          models: [],
          effort_levels: [],
          current_model: null,
          current_effort: null,
          error: err instanceof Error ? err.message : String(err),
        };
        if (seq === agyProbeReqSeqRef.current) {
          setAgyProbe(fallbackProbe);
        }
        return fallbackProbe;
      } finally {
        if (seq === agyProbeReqSeqRef.current) {
          setProbingAgy(false);
        }
      }
    },
    [onProbeAntigravity, relayEnabled],
  );

  // Auto-probe Antigravity CLI when Antigravity backend is selected (skipped under intranet relay).
  useEffect(() => {
    if (!config || backend !== "antigravity" || relayEnabled || !onProbeAntigravity) return;
    void runAgyProbe(config.antigravity_path || DEFAULT_ANTIGRAVITY_PATH);
  }, [backend, config?.antigravity_path, relayEnabled, onProbeAntigravity, runAgyProbe]);

  useEffect(() => {
    if (!onSubscribeAntigravityInstallProgress) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void onSubscribeAntigravityInstallProgress((ev) => {
      if (active) setAgyInstallProgress(ev);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [onSubscribeAntigravityInstallProgress]);

  const activeProviderId = detectAiCloudProvider(apiBaseUrl);
  const activeProviderPreset = getAiCloudProviderPreset(activeProviderId);
  const hasApiKey = Boolean(config?.has_api_key) && !clearApiKey;
  const hasSavedKeyForCurrentHost =
    hasApiKey && isSameCloudApiHost(apiBaseUrl, config?.api_base_url || DEFAULT_CLOUD_API_BASE_URL);
  hasSavedKeyForCurrentHostRef.current = hasSavedKeyForCurrentHost;
  const isPublicModelsHost = isPublicCloudModelsProvider(apiBaseUrl);
  const hasZeroclawToken = Boolean(config?.has_zeroclaw_token) && !clearZeroclawToken;

  const fetchLiveModels = useCallback(
    async (targetUrl: string, keyOverride: string | undefined, isAuto: boolean) => {
      if (!onListModels) return;
      const seq = ++modelsReqSeqRef.current;
      setLoadingModels(true);
      if (!isAuto) setModelsFeedback(null);
      try {
        const list = await onListModels(targetUrl, keyOverride);
        if (seq !== modelsReqSeqRef.current) return;
        setRemoteModels(list);
        setModelFilter("");
        setShowAllRemoteModels(false);
        if (list.length === 0) {
          if (!isAuto) {
            setModelsFeedback({
              tone: "error",
              text: "Không nhận được mẫu AI nào từ nhà cung cấp này. Bạn vẫn có thể chọn từ danh sách gợi ý.",
            });
          }
        } else {
          const freeCount = list.filter((m) => m.is_free).length;
          setModelsFeedback({
            tone: "ok",
            text:
              freeCount > 0
                ? `Đã quét ${list.length} mẫu AI (${freeCount} mẫu miễn phí ở trên cùng). Bấm để chọn.`
                : `Đã tải ${list.length} mẫu AI mới nhất. Bấm vào một mẫu bên dưới để chọn.`,
          });
        }
      } catch (err) {
        if (seq !== modelsReqSeqRef.current) return;
        if (!isAuto) {
          setModelsFeedback({
            tone: "error",
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        if (seq === modelsReqSeqRef.current) {
          setLoadingModels(false);
        }
      }
    },
    [onListModels],
  );

  // Auto-scan live models in BOTH Cloud API and ZeroClaw modes when OpenRouter (keyless) is
  // selected or when a key is saved / typed for Groq or xAI Grok (debounced 450ms while typing).
  useEffect(() => {
    if (!onListModels || backend === "antigravity") return;
    const targetUrl = apiBaseUrl.trim() || DEFAULT_CLOUD_API_BASE_URL;
    if (!isValidHttpsApiBaseUrl(targetUrl)) {
      modelsReqSeqRef.current += 1;
      setLoadingModels(false);
      return;
    }

    const typedKey = apiKeyInput.trim();
    const canScan =
      isPublicModelsHost || hasSavedKeyForCurrentHost || typedKey.length >= 8;
    if (!canScan) {
      modelsReqSeqRef.current += 1;
      setLoadingModels(false);
      return;
    }

    const delayMs = typedKey.length > 0 ? 450 : 120;
    const timer = window.setTimeout(() => {
      void fetchLiveModels(targetUrl, typedKey || undefined, true);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [
    backend,
    apiBaseUrl,
    apiKeyInput,
    isPublicModelsHost,
    hasSavedKeyForCurrentHost,
    onListModels,
    fetchLiveModels,
  ]);

  const filteredRemoteModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return remoteModels;
    return remoteModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.owned_by && m.owned_by.toLowerCase().includes(q)) ||
        (q === "free" && m.is_free) ||
        (q === "miễn phí" && m.is_free),
    );
  }, [remoteModels, modelFilter]);

  const visibleRemoteModels = showAllRemoteModels
    ? filteredRemoteModels
    : filteredRemoteModels.slice(0, 16);

  const handleSelectCloudProvider = (preset: AiCloudProviderPreset) => {
    modelsReqSeqRef.current += 1;
    setLoadingModels(false);
    setApiBaseUrl(preset.baseUrl);
    setCloudModel(preset.defaultModel);
    setRemoteModels([]);
    setModelFilter("");
    setShowAllRemoteModels(false);
    setModelsFeedback(null);
    setFeedback(null);
  };

  const handleLoadLatestModels = async () => {
    if (!onListModels || loadingModels) return;
    const targetUrl = apiBaseUrl.trim() || DEFAULT_CLOUD_API_BASE_URL;
    if (!isValidHttpsApiBaseUrl(targetUrl)) {
      setModelsFeedback({
        tone: "error",
        text: "Địa chỉ máy chủ AI phải bắt đầu bằng https:// và đúng định dạng.",
      });
      return;
    }
    const typedKey = apiKeyInput.trim();
    if (!typedKey && !hasSavedKeyForCurrentHost && !isPublicModelsHost) {
      setModelsFeedback({
        tone: "error",
        text: "Hãy dán khóa API ở ô trên trước, sau đó bấm tải danh sách mẫu.",
      });
      return;
    }

    await fetchLiveModels(targetUrl, typedKey || undefined, false);
  };

  const handleInstallZeroClaw = async () => {
    if (installing) return;
    setInstalling(true);
    setFeedback(null);
    setInstallProgress({
      stage: "checking",
      downloaded_bytes: 0,
      total_bytes: null,
      tag: null,
    });
    try {
      const res = await onInstallZeroClaw();
      setZeroclawPath(
        res.install.installed_path || res.config.zeroclaw_path || DEFAULT_ZEROCLAW_PATH,
      );
      setBackend("zeroclaw");
      setCliProbe({
        available: true,
        resolved_path: res.install.installed_path,
        version: res.install.version || res.install.tag,
        mode: "cli",
        error: null,
      });
      const hasKeyReady =
        Boolean(apiKeyInputRef.current.trim()) ||
        hasSavedKeyForCurrentHostRef.current ||
        Boolean(zeroclawGatewayUrlRef.current.trim());
      setFeedback({
        tone: "ok",
        text: hasKeyReady
          ? `Đã tải và cài đặt ZeroClaw (${res.install.version || res.install.tag}) thành công! Bạn có thể bật Trợ lý AI và bấm Lưu cài đặt để dùng ngay.`
          : `Đã tải và cài đặt ZeroClaw (${res.install.version || res.install.tag}) thành công! Tiếp theo, hãy chọn dịch vụ AI, dán khóa API ở mục bên dưới rồi bấm Lưu cài đặt.`,
      });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstalling(false);
      setInstallProgress(null);
    }
  };

  const handleInstallAntigravity = async () => {
    if (!onInstallAntigravity || installingAgy || loggingInAgy) return;
    setInstallingAgy(true);
    setFeedback(null);
    setAgyInstallProgress({
      stage: "checking",
      downloaded_bytes: 0,
      total_bytes: null,
      version: null,
    });
    try {
      const res = await onInstallAntigravity();
      const installedPath =
        res.install.installed_path || res.config.antigravity_path || DEFAULT_ANTIGRAVITY_PATH;
      setAntigravityPath(installedPath);
      setBackend("antigravity");
      const freshProbe = await runAgyProbe(installedPath);
      const versionLabel = res.install.version || freshProbe?.version || "latest";
      setFeedback({
        tone: "ok",
        text: freshProbe?.authenticated
          ? tr(
              "aiAgyInstallSuccessReady",
              "Đã cài đặt Antigravity CLI ({version}) thành công và đã sẵn sàng dùng ngay!",
              { version: versionLabel },
            )
          : tr(
              "aiAgyInstallSuccessNeedLogin",
              'Đã cài đặt Antigravity CLI ({version}) thành công! Tiếp theo, hãy bấm "Đăng nhập bằng Google" để hoàn tất.',
              { version: versionLabel },
            ),
      });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstallingAgy(false);
      setAgyInstallProgress(null);
    }
  };

  const handleAntigravityLogin = async () => {
    if (!onAntigravityLogin || loggingInAgy || installingAgy) return;
    setLoggingInAgy(true);
    setFeedback(null);
    try {
      const methodId = pickDefaultAntigravityAuthMethod(agyProbe?.auth_methods);
      const result = await onAntigravityLogin(methodId);
      setAgyProbe(result);
      if (result.authenticated) {
        setFeedback({
          tone: "ok",
          text: tr(
            "aiAgyLoginSuccess",
            "Đã đăng nhập Antigravity CLI bằng tài khoản Google thành công!",
          ),
        });
      } else {
        setFeedback({
          tone: "warn",
          text:
            result.error ||
            tr(
              "aiAgyNeedsLoginDesc",
              "Bấm nút bên dưới để mở trình duyệt và đăng nhập bằng tài khoản Google của bạn.",
            ),
        });
      }
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoggingInAgy(false);
    }
  };

  const handleCopyAgyManualCmd = () => {
    void copyTextReliable(ANTIGRAVITY_INSTALL_PS1_CMD)
      .then(() => {
        setCopiedAgyManualCmd(true);
        if (agyCopyTimerRef.current !== null) window.clearTimeout(agyCopyTimerRef.current);
        agyCopyTimerRef.current = window.setTimeout(() => setCopiedAgyManualCmd(false), 1800);
      })
      .catch(() => {
        // Ignore clipboard failures silently
      });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (backend === "antigravity") {
      const cleanModel = antigravityModel.trim();
      if (cleanModel && !isValidAiModelName(cleanModel)) {
        setFeedback({
          tone: "error",
          text: "Tên mẫu AI chứa ký tự không hợp lệ. Hãy chọn một mẫu có sẵn bên dưới.",
        });
        return;
      }

      setSaving(true);
      setFeedback(null);
      try {
        const pendingRoot = allowedRootInput.trim();
        const mergedRoots = pendingRoot ? [...allowedRoots, pendingRoot] : allowedRoots;
        const pendingThreadIds = [selectedThreadIdToAdd.trim(), manualThreadIdInput.trim()].filter(
          Boolean,
        );
        const mergedThreadIds =
          pendingThreadIds.length > 0
            ? [...allowedThreadIds, ...pendingThreadIds]
            : allowedThreadIds;
        const normalizedRoots = normalizeAllowedRoots(mergedRoots);
        const normalizedThreadIds = normalizeAllowedThreadIds(mergedThreadIds);
        const payload: AiConfigUpdateDto = {
          enabled,
          backend: "antigravity",
          model: cleanModel,
          antigravity_path: antigravityPath.trim() || DEFAULT_ANTIGRAVITY_PATH,
          antigravity_effort: normalizeAntigravityEffort(antigravityEffort),
          teza_access_level: tezaAccessLevel,
          system_access_level: systemAccessLevel,
          zeroclaw_allowed_roots: normalizedRoots,
          zeroclaw_allowed_thread_ids: normalizedThreadIds,
          obsidian_vault_path: obsidianVaultPath.trim(),
          allow_miniapp_builder: allowMiniAppBuilder,
          allow_auto_file_write: allowAutoFileWrite,
          system_prompt: systemPrompt.trim() || DEFAULT_AI_SYSTEM_PROMPT,
          summary_language: summaryLanguage || "vi",
          max_summary_messages: clampSummaryMessageCount(maxSummaryMessages),
        };

        shouldHydrateNextConfigRef.current = true;
        await onSave(payload);
        setAllowedRootInput("");
        setSelectedThreadIdToAdd("");
        setManualThreadIdInput("");
        const agyState = deriveAntigravityReadiness(agyProbe);
        if (!enabled) {
          setFeedback({
            tone: "ok",
            text: tr("aiAgySavedDisabled", "Đã lưu cài đặt (Trợ lý AI hiện đang tắt)."),
          });
        } else if (agyState === "ready") {
          setFeedback({
            tone: "ok",
            text: tr("aiAgySavedReady", "Đã lưu cài đặt. Antigravity CLI đã sẵn sàng trò chuyện ngay!"),
          });
        } else {
          setFeedback({
            tone: "warn",
            text: tr(
              "aiAgySavedNeedsSetup",
              "Đã lưu cài đặt Antigravity CLI. Hãy cài đặt và đăng nhập Google ở trên để bắt đầu trò chuyện.",
            ),
          });
        }
      } catch (err) {
        shouldHydrateNextConfigRef.current = false;
        setFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setSaving(false);
      }
      return;
    }

    const cleanUrl = apiBaseUrl.trim() || DEFAULT_CLOUD_API_BASE_URL;
    if (!isValidHttpsApiBaseUrl(cleanUrl)) {
      setFeedback({
        tone: "error",
        text: "Địa chỉ máy chủ AI phải bắt đầu bằng https:// và không chứa tham số thừa.",
      });
      return;
    }

    const trimmedApiKey = apiKeyInput.trim();
    const willHaveApiKey =
      Boolean(trimmedApiKey) || (hasSavedKeyForCurrentHost && !clearApiKey);

    if (backend === "cloud_api") {
      const cleanModel =
        cloudModel.trim() && cloudModel.trim() !== DEFAULT_ZEROCLAW_MODEL
          ? cloudModel.trim()
          : activeProviderPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL;
      if (!isValidAiModelName(cleanModel)) {
        setFeedback({
          tone: "error",
          text: "Tên mẫu AI chứa ký tự không hợp lệ. Hãy chọn một mẫu có sẵn bên dưới.",
        });
        return;
      }
      if (enabled && !willHaveApiKey) {
        setFeedback({
          tone: "error",
          text: `Vui lòng dán khóa API${activeProviderPreset ? ` của ${activeProviderPreset.name}` : ""} trước khi bật Trợ lý AI.`,
        });
        return;
      }

      setSaving(true);
      setFeedback(null);
      try {
        const payload: AiConfigUpdateDto = {
          enabled,
          backend: "cloud_api",
          api_base_url: cleanUrl,
          model: cleanModel,
          system_prompt: systemPrompt.trim() || DEFAULT_AI_SYSTEM_PROMPT,
          summary_language: summaryLanguage || "vi",
          max_summary_messages: clampSummaryMessageCount(maxSummaryMessages),
        };
        if (trimmedApiKey) {
          payload.api_key = trimmedApiKey;
          payload.clear_api_key = false;
        } else if (clearApiKey) {
          payload.clear_api_key = true;
        }

        shouldHydrateNextConfigRef.current = true;
        await onSave(payload);
        setApiKeyInput("");
        setClearApiKey(false);
        setFeedback({
          tone: "ok",
          text: enabled
            ? "Đã lưu cài đặt. Trợ lý AI đã sẵn sàng sử dụng ngay!"
            : "Đã lưu cài đặt (Trợ lý AI hiện đang tắt).",
        });
      } catch (err) {
        shouldHydrateNextConfigRef.current = false;
        setFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setSaving(false);
      }
      return;
    }

    const usingGateway = Boolean(zeroclawGatewayUrl.trim());
    const cleanModel = usingGateway
      ? cloudModel.trim() || DEFAULT_ZEROCLAW_MODEL
      : cloudModel.trim() && cloudModel.trim() !== DEFAULT_ZEROCLAW_MODEL
        ? cloudModel.trim()
        : activeProviderPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL;
    if (!isValidAiModelName(cleanModel)) {
      setFeedback({
        tone: "error",
        text: "Tên mẫu AI chứa ký tự không hợp lệ. Hãy chọn một mẫu có sẵn bên dưới.",
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const pendingRoot = allowedRootInput.trim();
      const mergedRoots = pendingRoot ? [...allowedRoots, pendingRoot] : allowedRoots;
      const pendingThreadIds = [selectedThreadIdToAdd.trim(), manualThreadIdInput.trim()].filter(
        Boolean,
      );
      const mergedThreadIds =
        pendingThreadIds.length > 0 ? [...allowedThreadIds, ...pendingThreadIds] : allowedThreadIds;
      const normalizedRoots = normalizeAllowedRoots(mergedRoots);
      const normalizedThreadIds = normalizeAllowedThreadIds(mergedThreadIds);
      const payload: AiConfigUpdateDto = {
        enabled,
        backend: "zeroclaw",
        api_base_url: cleanUrl,
        model: cleanModel,
        zeroclaw_path: zeroclawPath.trim() || DEFAULT_ZEROCLAW_PATH,
        zeroclaw_gateway_url: zeroclawGatewayUrl.trim(),
        zeroclaw_safe_tools: zeroclawSafeTools,
        teza_access_level: tezaAccessLevel,
        system_access_level: systemAccessLevel,
        zeroclaw_allowed_roots: normalizedRoots,
        zeroclaw_allowed_thread_ids: normalizedThreadIds,
        obsidian_vault_path: obsidianVaultPath.trim(),
        allow_miniapp_builder: allowMiniAppBuilder,
        allow_auto_file_write: allowAutoFileWrite,
        system_prompt: systemPrompt.trim() || DEFAULT_AI_SYSTEM_PROMPT,
        summary_language: summaryLanguage || "vi",
        max_summary_messages: clampSummaryMessageCount(maxSummaryMessages),
      };
      if (trimmedApiKey) {
        payload.api_key = trimmedApiKey;
        payload.clear_api_key = false;
      } else if (clearApiKey) {
        payload.clear_api_key = true;
      }
      if (zeroclawTokenInput.trim()) {
        payload.zeroclaw_token = zeroclawTokenInput.trim();
        payload.clear_zeroclaw_token = false;
      } else if (clearZeroclawToken) {
        payload.clear_zeroclaw_token = true;
      }

      shouldHydrateNextConfigRef.current = true;
      await onSave(payload);
      setAllowedRootInput("");
      setSelectedThreadIdToAdd("");
      setManualThreadIdInput("");
      setApiKeyInput("");
      setClearApiKey(false);
      setZeroclawTokenInput("");
      setClearZeroclawToken(false);
      if (!enabled) {
        setFeedback({
          tone: "ok",
          text: "Đã lưu cài đặt (Trợ lý AI hiện đang tắt).",
        });
      } else if (!usingGateway && !willHaveApiKey) {
        setFeedback({
          tone: "warn",
          text: "Đã lưu cài đặt ZeroClaw. Lưu ý: bạn chưa dán khóa API — nếu chưa tự cấu hình sẵn ZeroClaw trên máy, hãy chọn dịch vụ AI và dán khóa API ở trên để ZeroClaw trả lời.",
        });
      } else {
        setFeedback({
          tone: "ok",
          text: "Đã lưu cài đặt. ZeroClaw đã liên kết xong và sẵn sàng trả lời ngay!",
        });
      }
    } catch (err) {
      shouldHydrateNextConfigRef.current = false;
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !config) {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
        style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
      >
        <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
        <span>{t("aiLoadingSettings")}</span>
      </div>
    );
  }

  const downloadPct =
    installProgress?.stage === "downloading" &&
    installProgress.total_bytes &&
    installProgress.total_bytes > 0
      ? Math.min(100, Math.round((installProgress.downloaded_bytes / installProgress.total_bytes) * 100))
      : installProgress?.stage === "verifying"
        ? 92
        : installProgress?.stage === "extracting"
          ? 96
          : installProgress?.stage === "ready"
            ? 100
            : null;

  const agyDownloadPct =
    agyInstallProgress?.stage === "downloading" &&
    agyInstallProgress.total_bytes &&
    agyInstallProgress.total_bytes > 0
      ? Math.min(
          100,
          Math.round((agyInstallProgress.downloaded_bytes / agyInstallProgress.total_bytes) * 100),
        )
      : agyInstallProgress?.stage === "verifying"
        ? 92
        : agyInstallProgress?.stage === "installing"
          ? 96
          : agyInstallProgress?.stage === "ready"
            ? 100
            : null;

  const agyReadiness = deriveAntigravityReadiness(agyProbe);
  const agyModelOptions = mergeAntigravityModelOptions(agyProbe?.models, antigravityModel);
  const agyEffortOptions = mergeAntigravityEffortOptions(agyProbe?.effort_levels);
  const agyProgressLabels: Partial<AntigravityInstallProgressLabels> = {
    preparing: tr("aiAgyProgPreparing", "Đang chuẩn bị cài đặt Antigravity CLI..."),
    checking: tr("aiAgyProgChecking", "Đang tìm phiên bản Antigravity CLI mới nhất..."),
    downloadingPrefix: tr("aiAgyProgDownloading", "Đang tải Antigravity CLI"),
    verifying: tr("aiAgyProgVerifying", "Đang kiểm tra chữ ký SHA-512 của tệp tải về..."),
    installing: tr("aiAgyProgInstalling", "Đang cài đặt Antigravity CLI vào máy..."),
    ready: tr("aiAgyProgReady", "Cài đặt Antigravity CLI hoàn tất!"),
    fallback: tr("aiAgyProgFallback", "Đang cài đặt Antigravity CLI..."),
  };
  const formatAgyEffortLabel = (value: string, fallbackName: string): string => {
    switch (value.trim().toLowerCase()) {
      case "low":
        return tr("aiAgyEffortLow", "Thấp");
      case "medium":
        return tr("aiAgyEffortMedium", "Trung bình");
      case "high":
        return tr("aiAgyEffortHigh", "Cao");
      case "xhigh":
        return tr("aiAgyEffortExtra", "Rất cao");
      case "max":
        return tr("aiAgyEffortMax", "Tối đa");
      default:
        return fallbackName || value;
    }
  };
  const isAntigravityBackend = backend === "antigravity";
  const isLocalAgentBackend = backend === "zeroclaw" || backend === "antigravity";

  const canOpenChatNow = enabled && (!relayEnabled || backend === "cloud_api") && Boolean(onOpenAiChat);
  const highRiskCombo = isHighRiskCombination(tezaAccessLevel, systemAccessLevel);
  const estopBusy = emergencyStopping || localEstopBusy;
  const protectedPaths =
    mcpStatus && mcpStatus.forbidden_paths.length > 0
      ? mcpStatus.forbidden_paths
      : DEFAULT_FORBIDDEN_PATHS_SUMMARY;
  const showSettingsEstop =
    Boolean(onEmergencyStop) &&
    (Boolean(mcpStatus?.running) ||
      Boolean(mcpStatus && mcpStatus.pending_approvals_count > 0) ||
      Boolean(mcpStatus && mcpStatus.active_powershell_count > 0) ||
      tezaAccessLevel !== "isolated" ||
      systemAccessLevel !== "safe");

  const tezaAccessOptions: {
    id: TezaAccessLevel;
    title: string;
    desc: string;
    badge?: { text: string; tone: "neutral" | "recommended" | "warn" | "danger" };
  }[] = [
    {
      id: "isolated",
      title: tr("aiPermTezaT0Title", "T0 — Cô lập"),
      desc: isAntigravityBackend
        ? tr(
            "aiPermTezaT0DescAntigravity",
            "Không gắn công cụ Teza MCP nào. Antigravity chỉ trò chuyện độc lập.",
          )
        : tr(
            "aiPermTezaT0Desc",
            "Không gắn công cụ Teza MCP nào. ZeroClaw chỉ trò chuyện độc lập.",
          ),
      badge: { text: tr("aiPermBadgeDefault", "Mặc định"), tone: "neutral" },
    },
    {
      id: "read_only",
      title: tr("aiPermTezaT1Title", "T1 — Đọc & Soạn nháp"),
      desc: tr(
        "aiPermTezaT1Desc",
        "Đọc tài khoản, bạn/nhóm, lịch sử chat, tìm kiếm FTS5, xuất tệp đính kèm và điền bản nháp vào ô soạn thảo.",
      ),
    },
    {
      id: "supervised",
      title: tr("aiPermTezaT2Title", "T2 — Toàn quyền có duyệt"),
      desc: tr(
        "aiPermTezaT2Desc",
        "Toàn bộ T1 + gửi tin/tệp, lịch hẹn, bình chọn, nhắc hẹn, kết bạn/nhóm. Mọi thao tác gửi/thay đổi đều hiện Thẻ duyệt 1 chạm.",
      ),
      badge: { text: tr("aiPermBadgeRecommended", "Khuyên dùng"), tone: "recommended" },
    },
    {
      id: "autonomous",
      title: tr("aiPermTezaT3Title", "T3 — Tự động hoàn toàn"),
      desc: tr(
        "aiPermTezaT3Desc",
        "Tự thực thi lệnh điều khiển Teza không cần bấm duyệt từng lần (hỗ trợ giới hạn hội thoại; rời nhóm/mời khỏi nhóm vẫn hỏi xác nhận).",
      ),
      badge: { text: tr("aiPermBadgeAutoExec", "Tự thực thi"), tone: "warn" },
    },
  ];

  const systemAccessOptions: {
    id: SystemAccessLevel;
    title: string;
    desc: string;
    badge?: { text: string; tone: "neutral" | "recommended" | "warn" | "danger" };
  }[] = [
    {
      id: "safe",
      title: tr("aiPermSysS0Title", "S0 — An toàn"),
      desc: tr(
        "aiPermSysS0Desc",
        "Không chạy Shell/PowerShell và không truy cập tệp Windows; chỉ dùng công cụ mạng/tính toán an toàn (nếu bật).",
      ),
      badge: { text: tr("aiPermBadgeDefault", "Mặc định"), tone: "neutral" },
    },
    {
      id: "supervised",
      title: tr("aiPermSysS1Title", "S1 — Windows & Office có duyệt"),
      desc: tr(
        "aiPermSysS1Desc",
        "Mở bộ công cụ PowerShell, Python, Excel, Word, PDF trong các thư mục được phép. Mọi lệnh ghi tệp/PowerShell/mở tệp đều hiện Thẻ duyệt nguyên văn.",
      ),
      badge: {
        text: tr("aiPermBadgeSystemRecommended", "Khuyên dùng — PowerShell, Excel, Word"),
        tone: "recommended",
      },
    },
    {
      id: "full",
      title: tr("aiPermSysS2Title", "S2 — Toàn quyền Windows"),
      desc: isAntigravityBackend
        ? tr(
            "aiPermSysS2DescAntigravity",
            "Chạy Antigravity không hộp cát kèm --dangerously-skip-permissions (tự duyệt toàn bộ lệnh shell/tệp Windows mà không hỏi lại). Các quy tắc Teza MCP (T0–T3) và duyệt cài Mini App vẫn được giữ nguyên — chỉ bật khi tin cậy hoàn toàn.",
          )
        : tr(
            "aiPermSysS2Desc",
            "Mở 100% công cụ gốc ZeroClaw (powershell, python, node, git…) không giới hạn thư mục và tự duyệt lệnh win_* (vẫn chặn thư mục lõi OS & khóa Teza).",
          ),
      badge: { text: tr("aiPermBadgeAdvancedRisk", "Nâng cao · Rủi ro cao"), tone: "danger" },
    },
  ];

  const renderPermBadge = (badge: {
    text: string;
    tone: "neutral" | "recommended" | "warn" | "danger";
  }) => {
    const style: React.CSSProperties =
      badge.tone === "recommended"
        ? { background: "rgba(16, 185, 129, 0.16)", color: "var(--status-success-text)" }
        : badge.tone === "warn"
          ? { background: "rgba(245, 158, 11, 0.18)", color: "var(--status-warn-text)" }
          : badge.tone === "danger"
            ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
            : { background: "var(--chip-bg)", color: "var(--text-secondary)" };
    return (
      <span
        className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
        style={style}
      >
        {badge.text}
      </span>
    );
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="@container space-y-4">
      {/* 1. Bật / Tắt Trợ lý AI */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4
            className="text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("aiSettingsSectionHeading")}
          </h4>
          {canOpenChatNow && onOpenAiChat && (
            <button
              type="button"
              onClick={onOpenAiChat}
              className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--accent)",
              }}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{t("aiOpenChatBtn")}</span>
            </button>
          )}
        </div>

        <div
          className="rounded-xl p-3.5"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span
                className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold">{t("aiEnableTitle")}</div>
                <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {t("aiEnableDesc")}
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="mt-1.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
            />
          </label>
        </div>

        {relayEnabled && backend === "antigravity" && (
          <div
            className="flex items-start gap-2.5 rounded-xl p-3 text-xs leading-relaxed"
            style={{
              background: "rgba(245, 158, 11, 0.10)",
              border: "1px solid rgba(245, 158, 11, 0.35)",
              color: "var(--text-primary)",
            }}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div>
              {tr(
                "aiAgyRelayBlockedSettingsNotice",
                "Máy tính đang kết nối qua mạng nội bộ công ty, nên Antigravity CLI tạm thời được khóa. Bạn có thể chuyển sang mục Dùng khóa API bên dưới để trò chuyện với Trợ lý AI nếu mạng công ty cho phép.",
              )}
            </div>
          </div>
        )}

        {relayEnabled && backend === "zeroclaw" && (
          <div
            className="flex items-start gap-2.5 rounded-xl p-3 text-xs leading-relaxed"
            style={{
              background: "rgba(245, 158, 11, 0.10)",
              border: "1px solid rgba(245, 158, 11, 0.35)",
              color: "var(--text-primary)",
            }}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div>
              Máy tính đang kết nối qua <strong>mạng nội bộ công ty</strong>, nên ZeroClaw tạm
              thời được khóa. Bạn có thể chuyển sang mục <strong>Dùng khóa API</strong> bên dưới để
              trò chuyện với Trợ lý AI nếu mạng công ty cho phép.
            </div>
          </div>
        )}

        {relayEnabled && backend === "cloud_api" && (
          <div
            className="flex items-start gap-2.5 rounded-xl p-3 text-xs leading-relaxed"
            style={{
              background: "rgba(245, 158, 11, 0.08)",
              border: "1px solid rgba(245, 158, 11, 0.28)",
              color: "var(--text-primary)",
            }}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div>
              Đang dùng <strong>mạng nội bộ công ty</strong>: bạn vẫn có thể hỏi đáp trong khung
              chat AI (nếu máy chủ công ty cho phép), còn tính năng tóm tắt và dịch tin nhắn hội
              thoại được tự động khóa để giữ riêng tư.
            </div>
          </div>
        )}
      </section>

      {/* 2. Chọn cách sử dụng Trợ lý AI (3 thẻ rõ ràng) */}
      <section className="space-y-2">
        <div
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("aiBackendSectionHeading")}
        </div>
        <div className="grid grid-cols-1 gap-2.5 @lg:grid-cols-3">
          <button
            type="button"
            disabled={relayEnabled && backend !== "antigravity"}
            onClick={() => {
              setBackend("antigravity");
              setFeedback(null);
            }}
            className="flex flex-col items-start gap-1.5 rounded-xl p-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              background: backend === "antigravity" ? "var(--accent-soft)" : "var(--bg-surface)",
              border:
                backend === "antigravity"
                  ? "1.5px solid var(--accent)"
                  : "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold">
                <Terminal
                  className="h-4 w-4 shrink-0"
                  style={{
                    color: backend === "antigravity" ? "var(--accent)" : "var(--text-secondary)",
                  }}
                />
                <span className="truncate">
                  {tr("aiAgyCardTitle", "Antigravity CLI (agy acp)")}
                </span>
              </span>
              {backend === "antigravity" && (
                <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {relayEnabled ? (
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  style={{
                    background: "rgba(245, 158, 11, 0.16)",
                    color: "var(--status-warn-text)",
                  }}
                >
                  {tr("aiAgyRelayDisabledBadge", "Tạm khóa mạng công ty")}
                </span>
              ) : (
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  style={{
                    background: "rgba(16, 185, 129, 0.15)",
                    color: "var(--status-success-text)",
                  }}
                >
                  {tr("aiAgyCardBadgeNoKey", "Không cần API key")}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {tr(
                "aiAgyCardDesc",
                "Dùng trực tiếp tài khoản Google qua agy acp — không cần khóa API, cài 1 chạm và hỗ trợ phân quyền 2 trục.",
              )}
            </p>
          </button>

          <button
            type="button"
            disabled={relayEnabled && backend !== "zeroclaw"}
            onClick={() => {
              setBackend("zeroclaw");
              setFeedback(null);
            }}
            className="flex flex-col items-start gap-1.5 rounded-xl p-3.5 text-left transition disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              background: backend === "zeroclaw" ? "var(--accent-soft)" : "var(--bg-surface)",
              border:
                backend === "zeroclaw"
                  ? "1.5px solid var(--accent)"
                  : "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold">
                <Cpu
                  className="h-4 w-4 shrink-0"
                  style={{ color: backend === "zeroclaw" ? "var(--accent)" : "var(--text-secondary)" }}
                />
                <span className="truncate">{t("aiZeroClawCardTitle")}</span>
              </span>
              {backend === "zeroclaw" && (
                <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              )}
            </div>
            {relayEnabled && (
              <span
                className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                style={{
                  background: "rgba(245, 158, 11, 0.16)",
                  color: "var(--status-warn-text)",
                }}
              >
                {tr("aiAgyRelayDisabledBadge", "Tạm khóa mạng công ty")}
              </span>
            )}
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("aiZeroClawCardDesc")}
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setBackend("cloud_api");
              if (cloudModel.trim() === DEFAULT_ZEROCLAW_MODEL) {
                setCloudModel(activeProviderPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL);
              }
              setFeedback(null);
            }}
            className="flex flex-col items-start gap-1.5 rounded-xl p-3.5 text-left transition"
            style={{
              background: backend === "cloud_api" ? "var(--accent-soft)" : "var(--bg-surface)",
              border:
                backend === "cloud_api"
                  ? "1.5px solid var(--accent)"
                  : "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold">
                <KeyRound
                  className="h-4 w-4 shrink-0"
                  style={{ color: backend === "cloud_api" ? "var(--accent)" : "var(--text-secondary)" }}
                />
                <span className="truncate">{t("aiCloudApiCardTitle")}</span>
              </span>
              {backend === "cloud_api" && (
                <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              )}
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("aiCloudApiCardDesc")}
            </p>
          </button>
        </div>
      </section>

      {/* 3-AGY. Antigravity CLI (agy acp) */}
      {backend === "antigravity" && (
        <section
          className="space-y-3.5 rounded-xl p-4"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13.5px] font-semibold">
                {tr("aiAgySectionTitle", "Antigravity CLI (agy acp) trên máy")}
              </div>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                {tr(
                  "aiAgySectionSubtitle",
                  "Kết nối trực tiếp tài khoản Google của bạn qua ACP — không cần khóa API riêng.",
                )}
              </p>
            </div>
            {probingAgy ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                {tr("aiAgyStatusChecking", "Đang kiểm tra...")}
              </span>
            ) : agyReadiness === "ready" ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold"
                style={{ color: "var(--status-success-text)" }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  {agyProbe?.version
                    ? agyProbe.version.startsWith("v")
                      ? agyProbe.version
                      : `v${agyProbe.version}`
                    : tr("aiAgyStatusReady", "Sẵn sàng")}
                  {agyProbe?.tier_name ? ` · ${agyProbe.tier_name}` : ""}
                </span>
              </span>
            ) : agyReadiness === "needs_login" ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                style={{
                  background: "rgba(245, 158, 11, 0.16)",
                  color: "var(--status-warn-text)",
                }}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {tr("aiAgyStatusNeedsLogin", "Cần đăng nhập Google")}
              </span>
            ) : agyReadiness === "needs_update" ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                style={{
                  background: "rgba(245, 158, 11, 0.16)",
                  color: "var(--status-warn-text)",
                }}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {tr("aiAgyStatusNeedsUpdate", "Cần cập nhật CLI")}
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
              >
                {tr("aiAgyStatusNotInstalled", "Chưa cài đặt")}
              </span>
            )}
          </div>

          {/* Readiness-specific status card */}
          {agyReadiness === "ready" && (
            <div
              className="space-y-2.5 rounded-xl p-3"
              style={{
                background: "rgba(34, 197, 94, 0.08)",
                border: "1px solid rgba(34, 197, 94, 0.30)",
              }}
            >
              <div className="flex items-start gap-2 text-xs leading-relaxed">
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0"
                  style={{ color: "var(--status-success-text)" }}
                />
                <div className="min-w-0 space-y-1">
                  <div className="font-semibold" style={{ color: "var(--status-success-text)" }}>
                    {tr(
                      "aiAgyReadySignedInText",
                      "Đã đăng nhập tài khoản Google (không cần API key).",
                    )}
                  </div>
                  {agyProbe?.resolved_path && (
                    <div
                      className="flex flex-wrap items-baseline gap-1.5 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span className="font-semibold">
                        {tr("aiAgyResolvedPathLabel", "Đường dẫn:")}
                      </span>
                      <code className="break-all font-mono">{agyProbe.resolved_path}</code>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onInstallAntigravity && (
                  <button
                    type="button"
                    disabled={installingAgy || loggingInAgy || relayEnabled}
                    onClick={() => void handleInstallAntigravity()}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-55"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {installingAgy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {installingAgy
                        ? tr("aiAgyInstallingBtn", "Đang tải & cài đặt...")
                        : tr("aiAgyUpdateBtn", "Cập nhật Antigravity CLI")}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={probingAgy || installingAgy || loggingInAgy || relayEnabled}
                  onClick={() => void runAgyProbe(antigravityPath)}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-55"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {probingAgy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{tr("aiAgyReprobeBtn", "Kiểm tra lại")}</span>
                </button>
              </div>
            </div>
          )}

          {agyReadiness === "needs_login" && (
            <div
              className="space-y-2.5 rounded-xl p-3"
              style={{
                background: "rgba(245, 158, 11, 0.10)",
                border: "1px solid rgba(245, 158, 11, 0.35)",
              }}
            >
              <div className="flex items-start gap-2 text-xs leading-relaxed">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold">
                    {tr("aiAgyNeedsLoginTitle", "Chưa đăng nhập Antigravity CLI")}
                  </div>
                  <p style={{ color: "var(--text-secondary)" }}>
                    {tr(
                      "aiAgyNeedsLoginDesc",
                      "Bấm nút bên dưới để mở trình duyệt và đăng nhập bằng tài khoản Google của bạn.",
                    )}
                  </p>
                  {agyProbe?.resolved_path && (
                    <div
                      className="pt-0.5 font-mono text-[10.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {agyProbe.version ? `v${agyProbe.version.replace(/^v/, "")} · ` : ""}
                      {agyProbe.resolved_path}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onAntigravityLogin && (
                  <button
                    type="button"
                    disabled={loggingInAgy || installingAgy || relayEnabled}
                    onClick={() => void handleAntigravityLogin()}
                    className="tf-btn inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {loggingInAgy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <LogIn className="h-4 w-4" />
                    )}
                    <span>
                      {loggingInAgy
                        ? tr("aiAgyLoginBusy", "Đang chờ đăng nhập trên trình duyệt...")
                        : tr("aiAgyLoginBtn", "Đăng nhập bằng Google")}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={probingAgy || installingAgy || loggingInAgy || relayEnabled}
                  onClick={() => void runAgyProbe(antigravityPath)}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-55"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {probingAgy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{tr("aiAgyReprobeBtn", "Kiểm tra lại")}</span>
                </button>
              </div>
            </div>
          )}

          {(agyReadiness === "not_installed" ||
            agyReadiness === "needs_update" ||
            agyReadiness === "unknown") && (
            <div
              className="space-y-2.5 rounded-xl p-3"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="space-y-0.5 text-xs leading-relaxed">
                <div className="font-semibold">
                  {agyReadiness === "needs_update"
                    ? tr("aiAgyNeedsUpdateTitle", "Antigravity CLI trên máy cần cập nhật")
                    : tr("aiAgyNotInstalledTitle", "Chưa cài đặt Antigravity CLI")}
                </div>
                <p style={{ color: "var(--text-secondary)" }}>
                  {agyReadiness === "needs_update"
                    ? tr(
                        "aiAgyNeedsUpdateDesc",
                        "Phiên bản hiện tại chưa hỗ trợ đầy đủ chế độ ACP (agy acp). Hãy cập nhật lên bản mới nhất.",
                      )
                    : tr(
                        "aiAgyNotInstalledDesc",
                        "Teza có thể tự tải bản chính thức từ Google, xác thực SHA-512 và cài đặt chỉ với 1 chạm.",
                      )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {onInstallAntigravity && (
                  <button
                    type="button"
                    disabled={installingAgy || loggingInAgy || relayEnabled}
                    onClick={() => void handleInstallAntigravity()}
                    className="tf-btn inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {installingAgy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    <span>
                      {installingAgy
                        ? tr("aiAgyInstallingBtn", "Đang tải & cài đặt...")
                        : agyReadiness === "needs_update"
                          ? tr("aiAgyUpdateBtn", "Cập nhật Antigravity CLI")
                          : tr("aiAgyInstallBtn", "Tải & Cài đặt Antigravity CLI")}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={probingAgy || installingAgy || loggingInAgy || relayEnabled}
                  onClick={() => void runAgyProbe(antigravityPath)}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-55"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {probingAgy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{tr("aiAgyReprobeBtn", "Kiểm tra lại")}</span>
                </button>
              </div>

              {!installingAgy && agyProbe?.error && (
                <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {agyProbe.error}
                </p>
              )}

              {/* Secondary collapsible manual PowerShell install snippet */}
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => setShowAgyManualInstall((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium hover:underline"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {showAgyManualInstall ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {tr("aiAgyManualInstallToggle", "Hoặc cài thủ công bằng PowerShell")}
                  </span>
                </button>
                {showAgyManualInstall && (
                  <div
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <code className="selectable-text break-all font-mono text-[11.5px]">
                      {ANTIGRAVITY_INSTALL_PS1_CMD}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyAgyManualCmd}
                      className="hover-menu inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                        color: copiedAgyManualCmd
                          ? "var(--status-success-text)"
                          : "var(--text-secondary)",
                      }}
                    >
                      {copiedAgyManualCmd ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>
                        {copiedAgyManualCmd
                          ? tr("aiAgyManualInstallCopied", "Đã chép")
                          : tr("aiAgyManualInstallCopy", "Sao chép lệnh")}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Live 1-click installer progress bar */}
          {installingAgy && (
            <div className="space-y-1.5 pt-0.5">
              <div
                className="flex items-center justify-between text-[11.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span>
                  {describeAntigravityInstallProgress(agyInstallProgress, agyProgressLabels)}
                </span>
                {agyDownloadPct !== null && (
                  <span className="font-semibold tabular-nums">{agyDownloadPct}%</span>
                )}
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ background: "var(--bg-sidebar)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${agyDownloadPct ?? 18}%`,
                    background: "var(--accent)",
                  }}
                />
              </div>
            </div>
          )}

          {/* Model & Thinking Level pickers */}
          <div
            className="grid grid-cols-1 gap-3 border-t pt-3.5 @md:grid-cols-2"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="space-y-1.5">
              <label className="text-xs font-semibold">
                {tr("aiAgyModelLabel", "Mẫu AI (Antigravity)")}
              </label>
              <select
                value={antigravityModel}
                onChange={(e) => setAntigravityModel(e.target.value)}
                className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                style={{
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="">
                  {tr("aiAgyModelDefaultOption", "Mặc định tài khoản")}
                  {agyProbe?.current_model ? ` (${agyProbe.current_model})` : ""}
                </option>
                {agyModelOptions.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.name}
                  </option>
                ))}
              </select>
              <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {tr(
                  "aiAgyModelHint",
                  "Danh sách mẫu được cập nhật trực tiếp từ agy acp theo gói tài khoản Google của bạn.",
                )}
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold">
                {tr("aiAgyEffortLabel", "Mức suy luận (Thinking level)")}
              </label>
              <select
                value={antigravityEffort}
                onChange={(e) => setAntigravityEffort(normalizeAntigravityEffort(e.target.value))}
                className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                style={{
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="">{tr("aiAgyEffortDefault", "Mặc định")}</option>
                {agyEffortOptions.map((item) => (
                  <option key={item.value} value={item.value}>
                    {formatAgyEffortLabel(item.value, item.name)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>
      )}

      {/* 3B. Bộ xử lý ZeroClaw trên máy (chỉ hiện khi chọn ZeroClaw) */}
      {backend === "zeroclaw" && (
        <section
          className="space-y-3 rounded-xl p-4"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13.5px] font-semibold">{t("aiZeroClawLocalTitle")}</div>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                {t("aiZeroClawLocalDesc")}
              </p>
            </div>
            {probingCli ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-3 w-3 animate-spin" />
                {t("aiAgyStatusChecking")}
              </span>
            ) : cliProbe?.available ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold"
                style={{ color: "var(--status-success-text)" }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {t("aiZeroClawStatusReady")}
                {cliProbe.version ? ` · ${cliProbe.version}` : ""}
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
              >
                {t("aiAgyStatusNotInstalled")}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstallZeroClaw()}
              className="tf-btn inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
            >
              {installing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>
                {installing
                  ? t("aiAgyInstallingBtn")
                  : cliProbe?.available
                    ? t("aiZeroClawUpdateBtn")
                    : t("aiZeroClawInstallBtn")}
              </span>
            </button>

            <button
              type="button"
              disabled={probingCli || installing}
              onClick={() => void runProbe(zeroclawPath, zeroclawGatewayUrl)}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium disabled:opacity-55"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {probingCli ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{t("aiAgyReprobeBtn")}</span>
            </button>
          </div>

          {installing && (
            <div className="space-y-1.5 pt-1">
              <div
                className="flex items-center justify-between text-[11.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span>{describeInstallProgress(installProgress)}</span>
                {downloadPct !== null && (
                  <span className="font-semibold tabular-nums">{downloadPct}%</span>
                )}
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ background: "var(--bg-sidebar)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${downloadPct ?? 18}%`,
                    background: "var(--accent)",
                  }}
                />
              </div>
            </div>
          )}

          {!installing && cliProbe && !cliProbe.available && cliProbe.error && (
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {cliProbe.error}
            </p>
          )}

          {/* Tìm kiếm web & công cụ an toàn cho ZeroClaw */}
          <div
            className="rounded-xl p-3"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <span
                  className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                  style={{
                    background: zeroclawSafeTools ? "var(--accent-soft)" : "var(--bg-surface)",
                    color: zeroclawSafeTools ? "var(--accent)" : "var(--text-secondary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <Globe className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold">
                    {t("aiSafeToolsTitle")}
                  </div>
                  <p
                    className="mt-0.5 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {systemAccessLevel === "safe"
                      ? tr(
                          "aiSafeToolsDescS0",
                          "Khi bật, ZeroClaw có thể tự tra cứu web (DuckDuckGo), đọc nội dung trang web, tính toán và tra cứu bộ nhớ trong lúc trò chuyện. Ở chế độ S0 hiện tại, lệnh hệ thống và ghi tệp máy tính vẫn luôn bị khóa.",
                        )
                      : tr(
                          "aiSafeToolsDescElevated",
                          "Khi bật, ZeroClaw có thể tự tra cứu web (DuckDuckGo), đọc nội dung trang web, tính toán và tra cứu bộ nhớ. Quyền tệp và lệnh hệ thống tuân theo mức phân quyền Trục 2 bạn chọn bên dưới.",
                        )}
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={zeroclawSafeTools}
                onChange={(e) => setZeroclawSafeTools(e.target.checked)}
                className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
              />
            </label>
          </div>
        </section>
      )}

      {/* 3C. Phân quyền 2 trục cho ZeroClaw & Antigravity CLI (Teza MCP & Hệ thống Windows) */}
      {isLocalAgentBackend && (
        <section
          className="space-y-4 rounded-xl p-4"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-start gap-2.5">
            <span
              className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Shield className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-[13.5px] font-semibold">
                {isAntigravityBackend
                  ? tr(
                      "aiPermSectionTitleAntigravity",
                      "Phân quyền 2 trục cho Antigravity CLI (Teza MCP)",
                    )
                  : tr("aiPermSectionTitle", "Phân quyền 2 trục cho ZeroClaw (Teza MCP)")}
              </div>
              <p className="mt-0.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {tr(
                  "aiPermSectionSubtitle",
                  "Tách riêng quyền thao tác với dữ liệu Teza và quyền chạy công cụ trên Windows. Luôn lưu cài đặt để áp dụng.",
                )}
              </p>
            </div>
          </div>

            {/* Trục 1 — Quyền với Teza */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <MessageSquare className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                <span>{tr("aiPermTezaAxisLabel", "Trục 1 — Quyền với Teza")}</span>
              </div>
              <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
                {tezaAccessOptions.map((opt) => {
                  const selected = tezaAccessLevel === opt.id;
                  const isWarnSelected = selected && opt.id === "autonomous";
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setTezaAccessLevel(opt.id);
                        setFeedback(null);
                      }}
                      className="flex flex-col items-start gap-1.5 rounded-xl p-3 text-left transition"
                      style={{
                        background: isWarnSelected
                          ? "rgba(245, 158, 11, 0.12)"
                          : selected
                            ? "var(--accent-soft)"
                            : "var(--bg-sidebar)",
                        border: isWarnSelected
                          ? "1.5px solid rgba(245, 158, 11, 0.7)"
                          : selected
                            ? "1.5px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="flex w-full flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[12.5px] font-semibold">{opt.title}</span>
                        <div className="flex items-center gap-1.5">
                          {opt.badge && renderPermBadge(opt.badge)}
                          {selected && (
                            <CheckCircle2
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: isWarnSelected ? "#f59e0b" : "var(--accent)" }}
                            />
                          )}
                        </div>
                      </div>
                      <p
                        className="text-[11.5px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Trục 2 — Quyền Hệ thống Windows & ZeroClaw */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Terminal className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                <span>
                  {isAntigravityBackend
                    ? tr(
                        "aiPermSystemAxisLabelAntigravity",
                        "Trục 2 — Quyền Hệ thống Windows & Antigravity",
                      )
                    : tr("aiPermSystemAxisLabel", "Trục 2 — Quyền Hệ thống Windows & ZeroClaw")}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {systemAccessOptions.map((opt) => {
                  const selected = systemAccessLevel === opt.id;
                  const isDangerSelected = selected && opt.id === "full";
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSystemAccessLevel(opt.id);
                        setFeedback(null);
                      }}
                      className="flex flex-col items-start gap-1.5 rounded-xl p-3 text-left transition"
                      style={{
                        background: isDangerSelected
                          ? "rgba(239, 68, 68, 0.12)"
                          : selected
                            ? "var(--accent-soft)"
                            : "var(--bg-sidebar)",
                        border: isDangerSelected
                          ? "1.5px solid rgba(239, 68, 68, 0.65)"
                          : selected
                            ? "1.5px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                      }}
                    >
                      <div className="flex w-full flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[12.5px] font-semibold">{opt.title}</span>
                        <div className="flex items-center gap-1.5">
                          {opt.badge && renderPermBadge(opt.badge)}
                          {selected && (
                            <CheckCircle2
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: isDangerSelected ? "#ef4444" : "var(--accent)" }}
                            />
                          )}
                        </div>
                      </div>
                      <p
                        className="text-[11.5px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Cảnh báo rủi ro tổ hợp (Prompt Injection / T3 / S2) */}
            {highRiskCombo && (
              <div
                className="flex items-start gap-2.5 rounded-xl p-3 text-xs leading-relaxed"
                style={{
                  background: "rgba(239, 68, 68, 0.12)",
                  border: "1px solid rgba(239, 68, 68, 0.42)",
                  color: "var(--text-primary)",
                }}
              >
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  style={{ color: "var(--danger-text)" }}
                />
                <div className="space-y-0.5">
                  <div className="font-semibold" style={{ color: "var(--danger-text)" }}>
                    {tr(
                      "aiPermHighRiskTitle",
                      "Cảnh báo bảo mật: Nguy cơ Prompt Injection & Tự động thực thi",
                    )}
                  </div>
                  <p className="text-[11.5px] leading-relaxed">
                    {tr(
                      "aiPermHighRiskBody",
                      "Khi AI vừa đọc nội dung hội thoại Teza vừa có toàn quyền Windows (S2) hoặc chế độ tự động (T3), tin nhắn chứa lệnh ẩn từ người khác có thể kích hoạt gửi tin hoặc chạy lệnh máy tính ngoài ý muốn. Hãy giới hạn phạm vi bên dưới và dùng nút đỏ E-Stop trong khung chat AI để dừng khẩn cấp bất cứ lúc nào.",
                    )}
                  </p>
                </div>
              </div>
            )}

            {/* Thư mục Windows được phép truy cập (zeroclaw_allowed_roots) */}
            {systemAccessLevel !== "safe" && (
              <div
                className="space-y-2.5 rounded-xl p-3"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <FolderOpen className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>
                      {tr("aiPermAllowedRootsTitle", "Thư mục Windows được phép truy cập")}
                    </span>
                  </div>
                  <span
                    className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold tabular-nums"
                    style={{ background: "var(--chip-bg)", color: "var(--text-secondary)" }}
                  >
                    {allowedRoots.length}/{MAX_ALLOWED_ROOTS}
                  </span>
                </div>

                {allowedRoots.length === 0 ? (
                  <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {tr(
                      "aiPermAllowedRootsEmpty",
                      "Để trống để dùng mặc định an toàn (Desktop, Documents, Downloads và thư mục làm việc AI).",
                    )}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {allowedRoots.map((root) => (
                      <span
                        key={root}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 font-mono text-[11px]"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <span className="truncate" title={root}>
                          {root}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveAllowedRoot(root)}
                          className="shrink-0 rounded p-0.5 opacity-70 transition hover:bg-rose-500/15 hover:text-[var(--danger-text)] hover:opacity-100"
                          title={t("delete")}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={allowedRootInput}
                    disabled={allowedRoots.length >= MAX_ALLOWED_ROOTS}
                    onChange={(e) => setAllowedRootInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (allowedRootInput.trim()) {
                          handleAddAllowedRoot(allowedRootInput);
                        }
                      }
                    }}
                    placeholder={tr(
                      "aiPermAllowedRootsPlaceholder",
                      "Nhập đường dẫn thư mục Windows (ví dụ: C:\\Users\\TenBan\\Documents\\BaoCao)...",
                    )}
                    className="min-w-[200px] flex-1 rounded-xl px-3 py-1.5 font-mono text-xs outline-none disabled:opacity-50"
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="button"
                    disabled={!allowedRootInput.trim() || allowedRoots.length >= MAX_ALLOWED_ROOTS}
                    onClick={() => handleAddAllowedRoot(allowedRootInput)}
                    className="hover-menu inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                    style={{
                      background: "var(--accent-soft)",
                      border: "1px solid var(--chip-border)",
                      color: "var(--accent)",
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t("add")}</span>
                  </button>
                  {onPickAllowedRootDir && (
                    <button
                      type="button"
                      disabled={pickingRootDir || allowedRoots.length >= MAX_ALLOWED_ROOTS}
                      onClick={() => void handlePickAllowedRoot()}
                      className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {pickingRootDir ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <FolderPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                      )}
                      <span>{tr("aiPermPickFolderBtn", "Chọn thư mục...")}</span>
                    </button>
                  )}
                </div>

                {systemAccessLevel === "supervised" && (
                  <div
                    className="flex items-start justify-between gap-3 rounded-lg px-2.5 py-2"
                    style={{
                      background: "var(--bg-surface)",
                      border: allowAutoFileWrite
                        ? "1px solid var(--accent)"
                        : "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-semibold">
                        {tr(
                          "aiPermAutoFileWriteTitle",
                          "Tự động đọc / ghi / tạo mới tệp trong Thư mục được phép (không hỏi duyệt)",
                        )}
                      </div>
                      <p
                        className="text-[11px] leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {tr(
                          "aiPermAutoFileWriteDesc",
                          "Cho phép AI tự do tạo mới, sửa hoặc nối tệp bên trong các thư mục được phép & ai_workspace mà không dừng chờ bấm duyệt (rất tiện cho tác vụ hẹn giờ tự động). Lệnh PowerShell và mở ứng dụng ở mức S1 vẫn hỏi duyệt.",
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      data-testid="ai-auto-file-write-toggle"
                      aria-checked={allowAutoFileWrite}
                      aria-label={tr(
                        "aiPermAutoFileWriteTitle",
                        "Tự động đọc / ghi / tạo mới tệp trong Thư mục được phép",
                      )}
                      onClick={() => setAllowAutoFileWrite((prev) => !prev)}
                      className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition"
                      style={{
                        background: allowAutoFileWrite ? "var(--accent)" : "var(--chip-bg)",
                      }}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                          allowAutoFileWrite ? "translate-x-[18px]" : "translate-x-[3px]"
                        }`}
                      />
                    </button>
                  </div>
                )}

                {/* Read-only note showing workspace_dir & protected forbidden_paths */}
                <div
                  className="space-y-1 rounded-lg px-2.5 py-2 text-[11px] leading-relaxed"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {mcpStatus?.workspace_dir && (
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <span className="font-semibold">
                        {tr("aiPermWorkspaceDirLabel", "Thư mục làm việc AI (ai_workspace):")}
                      </span>
                      <code className="break-all font-mono text-[10.5px]">
                        {mcpStatus.workspace_dir}
                      </code>
                    </div>
                  )}
                  <div className="flex items-start gap-1.5">
                    <Lock className="mt-0.5 h-3 w-3 shrink-0 opacity-80" />
                    <div className="min-w-0">
                      <span className="font-semibold">
                        {tr(
                          "aiPermProtectedPathsLabel",
                          "Luôn được bảo vệ cứng (không thể truy cập):",
                        )}{" "}
                      </span>
                      <span className="break-all font-mono text-[10.5px]">
                        {protectedPaths.join(" · ")}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Obsidian Vault Integration (ZeroClaw MCP) */}
            <div
              className="space-y-2 rounded-xl p-3"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <FolderOpen className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  <span>{tr("aiObsidianVaultTitle", "Kho ghi chú Obsidian (Obsidian Vault)")}</span>
                </div>
                {obsidianVaultPath.trim() && (() => {
                  const isSavedVault =
                    obsidianVaultPath.trim() === (config?.obsidian_vault_path ?? "").trim();
                  return (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                      style={
                        isSavedVault
                          ? { background: "rgba(16, 185, 129, 0.16)", color: "var(--status-success-text)" }
                          : { background: "rgba(245, 158, 11, 0.16)", color: "var(--status-warn-text)" }
                      }
                    >
                      {isSavedVault
                        ? tr("aiObsidianVaultConnected", "Đã gắn 4 công cụ Obsidian")
                        : tr("aiObsidianVaultUnsaved", "Chưa lưu — bấm Lưu cài đặt")}
                    </span>
                  );
                })()}
              </div>
              <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {isAntigravityBackend
                  ? tr(
                      "aiObsidianVaultDescAntigravity",
                      "Chọn thư mục Vault chứa các tệp Markdown (.md) của Obsidian để Antigravity tìm kiếm, đọc ghi chú, tạo ghi chú mới và ghi nối Daily Note trực tiếp (chặn truy cập ra ngoài Vault; lệnh ghi yêu cầu duyệt trừ khi ở S2/T3).",
                    )
                  : tr(
                      "aiObsidianVaultDesc",
                      "Chọn thư mục Vault chứa các tệp Markdown (.md) của Obsidian để ZeroClaw tìm kiếm, đọc ghi chú, tạo ghi chú mới và ghi nối Daily Note trực tiếp (chặn truy cập ra ngoài Vault; lệnh ghi yêu cầu duyệt trừ khi ở S2/T3).",
                    )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={obsidianVaultPath}
                  onChange={(e) => setObsidianVaultPath(e.target.value)}
                  placeholder={tr(
                    "aiObsidianVaultPlaceholder",
                    "Ví dụ: D:\\Obsidian\\MyVault (để trống nếu không dùng)",
                  )}
                  className="min-w-[180px] flex-1 rounded-xl px-3 py-1.5 font-mono text-xs outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                {onPickAllowedRootDir && (
                  <button
                    type="button"
                    disabled={pickingObsidianDir}
                    onClick={() => void handlePickObsidianVault()}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {pickingObsidianDir ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FolderPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    )}
                    <span>{tr("aiPermPickFolderBtn", "Chọn thư mục...")}</span>
                  </button>
                )}
                {obsidianVaultPath.trim() && (
                  <button
                    type="button"
                    onClick={() => setObsidianVaultPath("")}
                    className="hover-menu inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                    title={tr("aiObsidianVaultClearBtn", "Gỡ liên kết Obsidian Vault")}
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>{tr("aiObsidianVaultClearShort", "Gỡ")}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Independent AI Mini App Builder Toggle (isolated ai_workspace/miniapps/) */}
            <div
              data-testid="ai-miniapp-builder-section"
              className="space-y-2 rounded-xl p-3"
              style={{
                background: "var(--bg-sidebar)",
                border: allowMiniAppBuilder
                  ? "1px solid var(--accent)"
                  : "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                  <Blocks className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span>{t("aiMiniAppBuilderTitle")}</span>
                  {Boolean(config?.allow_miniapp_builder) !== allowMiniAppBuilder ? (
                    <>
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={{
                          background: "rgba(245, 158, 11, 0.16)",
                          color: "var(--status-warn-text)",
                        }}
                      >
                        {t("aiObsidianVaultUnsaved")}
                      </span>
                      <button
                        type="submit"
                        disabled={saving}
                        className="rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold transition hover:opacity-90 disabled:opacity-50"
                        style={{
                          background: "var(--accent)",
                          color: "var(--text-on-accent)",
                        }}
                      >
                        {t("aiMiniAppBuilderSaveNowBtn")}
                      </button>
                    </>
                  ) : allowMiniAppBuilder ? (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                      style={{
                        background: "rgba(16, 185, 129, 0.16)",
                        color: "var(--status-success-text)",
                      }}
                    >
                      {t("aiMiniAppBuilderActiveBadge")}
                    </span>
                  ) : null}
                </div>

                <button
                  type="button"
                  role="switch"
                  data-testid="ai-miniapp-builder-toggle"
                  aria-checked={allowMiniAppBuilder}
                  aria-label={t("aiMiniAppBuilderTitle")}
                  onClick={() => setAllowMiniAppBuilder((prev) => !prev)}
                  className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition"
                  style={{
                    background: allowMiniAppBuilder ? "var(--accent)" : "var(--chip-bg)",
                  }}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                      allowMiniAppBuilder ? "translate-x-[18px]" : "translate-x-[3px]"
                    }`}
                  />
                </button>
              </div>
              <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {t("aiMiniAppBuilderDesc")}
              </p>
              <div
                className="flex flex-wrap items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px]"
                style={{
                  background: "var(--bg-surface)",
                  color: "var(--text-secondary)",
                }}
              >
                <Shield className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                <span>{t("aiMiniAppBuilderSafetyNote")}</span>
              </div>
            </div>

            {/* Giới hạn hội thoại cho T3 Autonomous (zeroclaw_allowed_thread_ids) */}
            {tezaAccessLevel === "autonomous" && (
              <div
                className="space-y-2.5 rounded-xl p-3"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Lock className="h-3.5 w-3.5 text-amber-500" />
                    <span>
                      {tr("aiPermAllowedThreadsTitle", "Giới hạn hội thoại cho chế độ Tự động (T3)")}
                    </span>
                  </div>
                  {allowedThreadIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setAllowedThreadIds([])}
                      className="text-[11px] font-medium hover:underline"
                      style={{ color: "var(--danger-text)" }}
                    >
                      {tr("aiPermClearAllThreads", "Bỏ giới hạn (mọi hội thoại)")}
                    </button>
                  )}
                </div>
                <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {isAntigravityBackend
                    ? tr(
                        "aiPermAllowedThreadsHintAntigravity",
                        "Để trống = áp dụng cho tất cả hội thoại. Thêm hội thoại cụ thể để chỉ cho phép AI tự động thao tác trong các đoạn chat đó.",
                      )
                    : tr(
                        "aiPermAllowedThreadsHint",
                        "Để trống = áp dụng cho tất cả hội thoại. Thêm hội thoại cụ thể để chỉ cho phép ZeroClaw tự động thao tác trong các đoạn chat đó.",
                      )}
                </p>

                {allowedThreadIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {allowedThreadIds.map((tid) => {
                      const th = threadTitleMap.get(tid);
                      const label = th
                        ? `${th.title || tid} (${formatThreadKindLabel(th.kind)})`
                        : tid;
                      return (
                        <span
                          key={tid}
                          className="inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium"
                          style={{
                            background: "var(--bg-surface)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <span className="truncate" title={tid}>
                            {label}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveAllowedThread(tid)}
                            className="shrink-0 rounded p-0.5 opacity-70 transition hover:bg-rose-500/15 hover:text-[var(--danger-text)] hover:opacity-100"
                            title={t("delete")}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                {threads.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedThreadIdToAdd}
                      onChange={(e) => setSelectedThreadIdToAdd(e.target.value)}
                      className="min-w-[200px] flex-1 rounded-xl px-3 py-1.5 text-xs outline-none"
                      style={{
                        background: "var(--bg-input)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <option value="">
                        {tr("aiPermSelectThreadPlaceholder", "Chọn cuộc hội thoại cần cho phép...")}
                      </option>
                      {availableThreadsToAdd.map((th) => (
                        <option key={th.id} value={th.id}>
                          {th.title || th.id} · {formatThreadKindLabel(th.kind)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!selectedThreadIdToAdd}
                      onClick={() => handleAddAllowedThread(selectedThreadIdToAdd)}
                      className="hover-menu inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                      style={{
                        background: "var(--accent-soft)",
                        border: "1px solid var(--chip-border)",
                        color: "var(--accent)",
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t("add")}</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={manualThreadIdInput}
                      onChange={(e) => setManualThreadIdInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (manualThreadIdInput.trim()) {
                            handleAddAllowedThread(manualThreadIdInput);
                          }
                        }
                      }}
                      placeholder={tr("aiPermManualThreadIdPlaceholder", "Hoặc nhập ID hội thoại...")}
                      className="min-w-[200px] flex-1 rounded-xl px-3 py-1.5 font-mono text-xs outline-none"
                      style={{
                        background: "var(--bg-input)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <button
                      type="button"
                      disabled={!manualThreadIdInput.trim()}
                      onClick={() => handleAddAllowedThread(manualThreadIdInput)}
                      className="hover-menu inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
                      style={{
                        background: "var(--accent-soft)",
                        border: "1px solid var(--chip-border)",
                        color: "var(--accent)",
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t("add")}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Trạng thái MCP Bridge & Nhật ký hành động AI thu gọn */}
            <div
              className="overflow-hidden rounded-xl"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      mcpStatus?.running ? "animate-pulse bg-emerald-400" : "bg-zinc-400"
                    }`}
                  />
                  <span className="font-medium">
                    {mcpStatus?.running
                      ? tr("aiMcpStatusRunning", "MCP Bridge đang chạy · {count} công cụ sẵn sàng", {
                          count: mcpStatus.exposed_tools_count,
                        })
                      : mcpStatus
                        ? tr("aiMcpStatusIdle", "MCP Bridge đang chờ (chưa kích hoạt công cụ)")
                        : tr(
                            "aiMcpStatusReadyHint",
                            "MCP Bridge sẽ tự khởi chạy khi bật quyền T1–T3, S1–S2 hoặc gắn Obsidian Vault.",
                          )}
                  </span>
                  {mcpStatus && mcpStatus.pending_approvals_count > 0 && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{ background: "rgba(245, 158, 11, 0.16)", color: "var(--status-warn-text)" }}
                    >
                      {tr("aiMcpPendingApprovalsBadge", "{count} chờ duyệt", {
                        count: mcpStatus.pending_approvals_count,
                      })}
                    </span>
                  )}
                  {mcpStatus && mcpStatus.active_powershell_count > 0 && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      {tr("aiMcpActivePsBadge", "{count} PowerShell đang chạy", {
                        count: mcpStatus.active_powershell_count,
                      })}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {onRefreshMcpAudit && (
                    <button
                      type="button"
                      disabled={refreshingAudit}
                      onClick={() => void handleRefreshMcpAuditClick()}
                      className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-50"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                      title={t("friendRequestsRefresh")}
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${refreshingAudit ? "animate-spin" : ""}`}
                      />
                      <span>{t("friendRequestsRefresh")}</span>
                    </button>
                  )}
                  {showSettingsEstop && (
                    <button
                      type="button"
                      disabled={estopBusy}
                      onClick={() => void handleEmergencyStopClick()}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
                      title={tr(
                        "aiEstopTooltip",
                        "Dừng khẩn cấp: hủy ngay lượt AI đang chạy, từ chối thẻ chờ duyệt và diệt mọi tiến trình PowerShell con",
                      )}
                    >
                      {estopBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <OctagonX className="h-3 w-3" />
                      )}
                      <span>
                        {estopBusy
                          ? tr("aiEstopStopping", "Đang dừng khẩn cấp...")
                          : tr("aiEstopBtn", "E-Stop")}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              <div className="border-t" style={{ borderColor: "var(--border-subtle)" }}>
                <button
                  type="button"
                  onClick={() => {
                    const nextOpen = !showAuditLog;
                    setShowAuditLog(nextOpen);
                    if (nextOpen && onRefreshMcpAudit && auditLogs.length === 0) {
                      void handleRefreshMcpAuditClick();
                    }
                  }}
                  className="flex w-full items-center justify-between px-3 py-2 text-left text-[11.5px] font-semibold transition hover:opacity-90"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ScrollText className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>
                      {tr("aiAuditLogToggleTitle", "Nhật ký hành động AI ({count})", {
                        count: auditLogs.length,
                      })}
                    </span>
                  </span>
                  {showAuditLog ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>

                {showAuditLog && (
                  <div
                    className="border-t px-3 pb-3 pt-2"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    {auditLogs.length === 0 ? (
                      <div
                        className="rounded-lg px-3 py-3 text-center text-[11.5px]"
                        style={{
                          background: "var(--bg-surface)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {tr("aiAuditLogEmpty", "Chưa ghi nhận hành động công cụ nào.")}
                      </div>
                    ) : (
                      <div
                        className="max-h-60 overflow-auto rounded-lg"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <table className="w-full border-collapse text-left text-[11px]">
                          <thead>
                            <tr
                              className="border-b"
                              style={{
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              <th className="whitespace-nowrap px-2.5 py-1.5 font-semibold">
                                {tr("aiAuditColTime", "Thời gian")}
                              </th>
                              <th className="whitespace-nowrap px-2.5 py-1.5 font-semibold">
                                {tr("aiAuditColTool", "Công cụ")}
                              </th>
                              <th className="whitespace-nowrap px-2.5 py-1.5 font-semibold">
                                {tr("aiAuditColDecision", "Quyết định")}
                              </th>
                              <th className="px-2.5 py-1.5 font-semibold">
                                {tr("aiAuditColSummary", "Tóm tắt")}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {auditLogs.map((entry) => {
                              const tone = getAuditDecisionTone(entry.decision, entry.ok);
                              return (
                                <tr
                                  key={entry.id}
                                  className="border-b last:border-b-0"
                                  style={{ borderColor: "var(--border-subtle)" }}
                                >
                                  <td
                                    className="whitespace-nowrap px-2.5 py-1.5 align-top font-mono text-[10.5px]"
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    {formatLocalDateTime(entry.ts, true)}
                                  </td>
                                  <td className="whitespace-nowrap px-2.5 py-1.5 align-top">
                                    <div className="font-medium">
                                      {formatToolDisplayName(entry.tool_name, lang)}
                                    </div>
                                    <div
                                      className="text-[10px]"
                                      style={{ color: "var(--text-secondary)" }}
                                    >
                                      {entry.category === "system"
                                        ? tr("aiApprovalCategorySystem", "Windows / PowerShell")
                                        : tr("aiApprovalCategoryTeza", "Teza")}
                                    </div>
                                  </td>
                                  <td className="whitespace-nowrap px-2.5 py-1.5 align-top">
                                    <span
                                      className="inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold"
                                      style={auditBadgeStyle(tone)}
                                    >
                                      {formatAuditDecisionLabel(entry.decision, lang)}
                                    </span>
                                  </td>
                                  <td className="max-w-[260px] px-2.5 py-1.5 align-top">
                                    <div className="break-words">{entry.summary}</div>
                                    {entry.error && (
                                      <div
                                        className="mt-0.5 break-words text-[10.5px]"
                                        style={{ color: "var(--danger-text)" }}
                                      >
                                        {entry.error}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
        </section>
      )}

      {/* 3A. Thiết lập dịch vụ AI, khóa API & mẫu AI (dùng chung cho cả Cloud API và ZeroClaw) */}
      {backend !== "antigravity" && (
      <section
        className="space-y-4 rounded-xl p-4"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        {backend === "zeroclaw" && (
          <div className="space-y-0.5">
            <div className="text-[13.5px] font-semibold">
              {t("aiZeroClawApiLinkTitle")}
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("aiZeroClawApiLinkDesc")}
            </p>
          </div>
        )}

        {/* 3 nút chọn nhà cung cấp */}
        <div className="space-y-2">
          <label className="text-xs font-semibold">{t("aiProviderSelectLabel")}</label>
          <div className="grid grid-cols-3 gap-2">
            {AI_CLOUD_PROVIDERS.map((provider) => {
              const active = activeProviderId === provider.id;
              return (
                <button
                  key={provider.id}
                  type="button"
                  onClick={() => handleSelectCloudProvider(provider)}
                  className="rounded-xl px-3 py-2 text-xs font-semibold transition"
                  style={{
                    background: active ? "var(--accent)" : "var(--bg-sidebar)",
                    color: active ? "var(--text-on-accent)" : "var(--text-primary)",
                    border: active
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border-subtle)",
                  }}
                >
                  {provider.name}
                </button>
              );
            })}
          </div>
          {activeProviderPreset && (
            <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {activeProviderPreset.hint}
            </p>
          )}
        </div>

        {/* Ô dán Khóa API */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold">{t("aiApiKeyLabel")}</label>
            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {clearApiKey
                ? "Khóa cũ sẽ được xóa khi bấm Lưu"
                : hasSavedKeyForCurrentHost
                  ? `Đã lưu: ${config?.api_key_preview || "••••"}`
                  : hasApiKey
                    ? `Chưa có khóa cho ${activeProviderPreset?.name || "dịch vụ này"}`
                    : "Chưa có khóa"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div
              className="flex min-w-0 flex-1 items-center rounded-xl px-3"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <input
                type={showApiKey ? "text" : "password"}
                value={apiKeyInput}
                onChange={(e) => {
                  setApiKeyInput(e.target.value);
                  if (clearApiKey) setClearApiKey(false);
                }}
                placeholder={
                  hasSavedKeyForCurrentHost
                    ? "Để trống để giữ nguyên khóa đã lưu, hoặc dán khóa mới..."
                    : `Dán khóa API ${activeProviderPreset?.name || ""} của bạn (${activeProviderPreset?.keyPlaceholder || "sk-..."})`
                }
                className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                className="p-1 opacity-75 hover:opacity-100"
                title={showApiKey ? "Ẩn khóa API" : "Hiện khóa API"}
              >
                {showApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            {hasSavedKeyForCurrentHost && (
              <button
                type="button"
                onClick={() => {
                  setClearApiKey(true);
                  setApiKeyInput("");
                }}
                className="shrink-0 rounded-xl px-3 py-2 text-xs font-medium transition hover:bg-rose-500/10"
                style={{
                  border: "1px solid var(--border-subtle)",
                  color: "var(--danger-text)",
                }}
              >
                {t("aiApiKeyClearBtn")}
              </button>
            )}
          </div>
          <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            {hasApiKey && !hasSavedKeyForCurrentHost
              ? `Bạn vừa đổi sang ${activeProviderPreset?.name || "dịch vụ khác"} — hãy dán khóa API tương ứng để dùng (khóa cũ sẽ không được gửi sang dịch vụ mới).`
              : "Khóa được lưu bảo mật ngay trên máy tính của bạn."}
          </p>
        </div>

        {/* Chọn mẫu AI */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold">{t("aiModelSelectLabel")}</label>
            {onListModels && (
              <button
                type="button"
                disabled={loadingModels}
                onClick={() => void handleLoadLatestModels()}
                className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium disabled:opacity-55"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--accent)",
                }}
              >
                {loadingModels ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                <span>{loadingModels ? t("aiLoadModelsLoading") : t("aiLoadModelsBtn")}</span>
              </button>
            )}
          </div>

          <input
            type="text"
            value={cloudModel}
            onChange={(e) => setCloudModel(e.target.value)}
            placeholder={activeProviderPreset?.defaultModel || DEFAULT_CLOUD_API_MODEL}
            className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
            style={{
              background: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />

          {modelsFeedback && (
            <p
              className="text-[11.5px] leading-relaxed"
              style={{
                color:
                  modelsFeedback.tone === "ok"
                    ? "var(--status-success-text)"
                    : "var(--danger-text)",
              }}
            >
              {modelsFeedback.text}
            </p>
          )}

          {/* Quick clickable model chips (remote if loaded, else curated presets) */}
          {remoteModels.length > 0 ? (
            <div className="space-y-2">
              {remoteModels.length > 12 && (
                <input
                  type="text"
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  placeholder="Lọc nhanh tên mẫu (ví dụ: llama, grok, free)..."
                  className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              )}
              <div className="flex flex-wrap gap-1.5">
                {visibleRemoteModels.map((item) => {
                  const selected = cloudModel.trim() === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setCloudModel(item.id)}
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition"
                      style={{
                        background: selected ? "var(--accent)" : "var(--bg-sidebar)",
                        color: selected ? "var(--text-on-accent)" : "var(--text-primary)",
                        border: selected
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                      }}
                    >
                      <span className="max-w-[230px] truncate">{item.id}</span>
                      {item.is_free && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            background: selected
                              ? "rgba(255,255,255,0.22)"
                              : "rgba(16,185,129,0.16)",
                            color: selected ? "var(--text-on-accent)" : "var(--status-success-text)",
                          }}
                        >
                          {t("aiModelFreeBadge")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {filteredRemoteModels.length > 16 && (
                <button
                  type="button"
                  onClick={() => setShowAllRemoteModels((v) => !v)}
                  className="text-[11.5px] font-medium underline opacity-85 hover:opacity-100"
                  style={{ color: "var(--accent)" }}
                >
                  {showAllRemoteModels
                    ? "Thu gọn danh sách"
                    : `Xem tất cả ${filteredRemoteModels.length} mẫu`}
                </button>
              )}
            </div>
          ) : (
            activeProviderPreset && (
              <div className="flex flex-wrap gap-1.5">
                {activeProviderPreset.recommendedModels.map((item) => {
                  const selected = cloudModel.trim() === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setCloudModel(item.id)}
                      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition"
                      style={{
                        background: selected ? "var(--accent)" : "var(--bg-sidebar)",
                        color: selected ? "var(--text-on-accent)" : "var(--text-primary)",
                        border: selected
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                      }}
                      title={item.id}
                    >
                      <span>{item.label}</span>
                      {item.isFree && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            background: selected
                              ? "rgba(255,255,255,0.22)"
                              : "rgba(16,185,129,0.16)",
                            color: selected ? "var(--text-on-accent)" : "var(--status-success-text)",
                          }}
                        >
                          {t("aiModelFreeBadge")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )
          )}
        </div>
      </section>
      )}

      {/* 4. Tùy chỉnh cách trả lời & tóm tắt */}
      <section
        className="space-y-3.5 rounded-xl p-4"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold">{t("aiSummaryLangLabel")}</label>
            <select
              value={summaryLanguage}
              onChange={(e) => setSummaryLanguage(e.target.value)}
              className="w-full rounded-xl px-3 py-2 text-xs outline-none"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {AI_SUMMARY_LANGUAGES.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label className="font-semibold">{t("aiSummaryCountLabel")}</label>
              <span className="font-semibold tabular-nums" style={{ color: "var(--accent)" }}>
                {t("aiMsgCountShort", { count: maxSummaryMessages })}
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={120}
              step={5}
              value={maxSummaryMessages}
              onChange={(e) => setMaxSummaryMessages(clampSummaryMessageCount(Number(e.target.value)))}
              className="mt-1.5 w-full cursor-pointer accent-[var(--accent)]"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold">{t("aiSystemPromptLabel")}</label>
            <button
              type="button"
              onClick={() => setSystemPrompt(DEFAULT_AI_SYSTEM_PROMPT)}
              className="inline-flex items-center gap-1 text-[11px] opacity-80 hover:opacity-100"
              style={{ color: "var(--accent)" }}
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t("aiUseDefaultBtn")}</span>
            </button>
          </div>
          <textarea
            rows={3}
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="Ví dụ: Trả lời ngắn gọn, dễ hiểu bằng tiếng Việt..."
            className="w-full resize-y rounded-xl px-3 py-2 text-xs leading-relaxed outline-none"
            style={{
              background: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>
      </section>

      {/* 5. Tùy chọn nâng cao (thu gọn mặc định để không làm rối người dùng phổ thông) */}
      <section
        className="rounded-xl"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold"
          style={{ color: "var(--text-secondary)" }}
        >
          <span>{t("aiAdvancedOptionsToggle")}</span>
          {showAdvanced ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </button>

        {showAdvanced && (
          <div
            className="space-y-3 border-t px-4 pb-4 pt-3"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            {backend === "antigravity" ? (
              <div className="space-y-1">
                <label className="text-xs font-medium">
                  {tr("aiAgyPathLabel", "Vị trí tệp Antigravity CLI (agy)")}
                </label>
                <input
                  type="text"
                  value={antigravityPath}
                  onChange={(e) => setAntigravityPath(e.target.value)}
                  placeholder={tr("aiAgyPathPlaceholder", "Để mặc định là agy")}
                  className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
                  style={{
                    background: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {tr(
                    "aiAgyPathHint",
                    'Nếu bạn dùng nút "Tải & Cài đặt Antigravity CLI" ở trên, đường dẫn sẽ tự động được điền sẵn.',
                  )}
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-xs font-medium">
                  Địa chỉ máy chủ AI tùy chỉnh (chỉ hỗ trợ HTTPS)
                </label>
                <input
                  type="text"
                  value={apiBaseUrl}
                  onChange={(e) => {
                    modelsReqSeqRef.current += 1;
                    setLoadingModels(false);
                    setApiBaseUrl(e.target.value);
                    setRemoteModels([]);
                    setModelsFeedback(null);
                  }}
                  placeholder={DEFAULT_CLOUD_API_BASE_URL}
                  className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
                  style={{
                    background: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
                <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Mục này đã được tự điền sẵn khi bạn chọn Groq, OpenRouter hoặc xAI Grok. Chỉ cần
                  thay đổi nếu bạn dùng địa chỉ máy chủ riêng hỗ trợ https://.
                </p>
              </div>
            )}

            {backend === "zeroclaw" && (
              <>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Vị trí tệp ZeroClaw trên máy</label>
                  <input
                    type="text"
                    value={zeroclawPath}
                    onChange={(e) => setZeroclawPath(e.target.value)}
                    placeholder="Để mặc định là zeroclaw"
                    className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    Nếu bạn dùng nút "Tải &amp; Cài đặt ZeroClaw" ở trên, mục này sẽ tự động được
                    điền sẵn.
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Địa chỉ ZeroClaw đang chạy nền trên máy (để trống nếu không dùng)
                  </label>
                  <input
                    type="text"
                    value={zeroclawGatewayUrl}
                    onChange={(e) => setZeroclawGatewayUrl(e.target.value)}
                    placeholder="Ví dụ: http://127.0.0.1:42617"
                    className="w-full rounded-xl px-3 py-2 font-mono text-xs outline-none"
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>

                {zeroclawGatewayUrl.trim() && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-medium">Mã bảo vệ kết nối (nếu có)</label>
                      <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {hasZeroclawToken
                          ? `Đã lưu: ${config?.zeroclaw_token_preview || "••••"}`
                          : "Không bắt buộc"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div
                        className="flex min-w-0 flex-1 items-center rounded-xl px-3"
                        style={{
                          background: "var(--bg-input)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <input
                          type={showZeroclawToken ? "text" : "password"}
                          value={zeroclawTokenInput}
                          onChange={(e) => {
                            setZeroclawTokenInput(e.target.value);
                            if (clearZeroclawToken) setClearZeroclawToken(false);
                          }}
                          placeholder={
                            hasZeroclawToken
                              ? "Để trống để giữ nguyên mã đã lưu..."
                              : "Nhập mã nếu ZeroClaw có bật xác thực"
                          }
                          className="min-w-0 flex-1 bg-transparent py-2 text-xs outline-none"
                          style={{ color: "var(--text-primary)" }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowZeroclawToken((v) => !v)}
                          className="p-1 opacity-75 hover:opacity-100"
                        >
                          {showZeroclawToken ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                      {hasZeroclawToken && (
                        <button
                          type="button"
                          onClick={() => {
                            setClearZeroclawToken(true);
                            setZeroclawTokenInput("");
                          }}
                          className="rounded-xl px-2.5 py-2 text-xs font-medium transition hover:bg-rose-500/10"
                          style={{
                            border: "1px solid var(--border-subtle)",
                            color: "var(--danger-text)",
                          }}
                        >
                          {t("delete")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {feedback && (
        <div
          className="rounded-xl px-3.5 py-2.5 text-xs font-medium leading-relaxed"
          style={{
            background:
              feedback.tone === "ok"
                ? "rgba(34, 197, 94, 0.12)"
                : feedback.tone === "warn"
                  ? "rgba(245, 158, 11, 0.12)"
                  : "var(--danger-bg)",
            border: `1px solid ${
              feedback.tone === "ok"
                ? "rgba(34, 197, 94, 0.35)"
                : feedback.tone === "warn"
                  ? "rgba(245, 158, 11, 0.38)"
                  : "rgba(239, 68, 68, 0.35)"
            }`,
            color:
              feedback.tone === "ok"
                ? "var(--status-success-text)"
                : feedback.tone === "warn"
                  ? "var(--text-primary)"
                  : "var(--danger-text)",
          }}
        >
          {feedback.text}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="submit"
          disabled={saving || installing || installingAgy || loggingInAgy}
          className="tf-btn inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span>{saving ? t("aiSavingBtn") : t("aiSaveSettingsBtn")}</span>
        </button>
      </div>
    </form>
  );
}

export default AiSettingsSection;
