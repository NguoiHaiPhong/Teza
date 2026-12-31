import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import type {
    AiApprovalDecision,
    AiCliProbeDto,
    AiComposeDraftEvent,
    AiConfigDto,
    AiConfigUpdateDto,
    AiEmergencyStopResult,
    AiInstallAntigravityResponseDto,
    AiInstallZeroClawResponseDto,
    AiMcpStatusDto,
    AiOpenThreadEvent,
    AiStoredMessageDto,
    AiStreamDeltaEvent,
    AiSummaryDeltaEvent,
    AiSummaryDto,
    AiToolActivityEvent,
    AiToolApprovalRequest,
    AiToolApprovalResolvedEvent,
    AiToolAuditEntry,
    AntigravityInstallProgressDto,
    AntigravityProbeDto, DraftTranslateTone, MessageDto, ZeroClawInstallProgressDto
} from "../../types";
import {
    DEFAULT_AI_SYSTEM_PROMPT,
    DEFAULT_CLOUD_API_BASE_URL,
    DEFAULT_CLOUD_API_MODEL, DEFAULT_ZEROCLAW_MODEL,
    DEFAULT_ZEROCLAW_PATH,
    detectAiCloudProvider,
    getAiCloudProviderPreset,
    type AiCommandResultDto,
    type AiModelInfoDto,
    type AiSessionDto
} from "../../utils/automationHelpers.ts";

import {
    DEFAULT_ANTIGRAVITY_PATH,
    normalizeAntigravityEffort,
    stripAntigravityAuthMarker,
} from "../../utils/antigravity.ts";
import { isTauri } from "./runtime.ts";

let DEMO_AI_CONFIG: AiConfigDto = {
  enabled: false,
  backend: "zeroclaw",
  model: DEFAULT_ZEROCLAW_MODEL,
  api_base_url: DEFAULT_CLOUD_API_BASE_URL,
  has_api_key: false,
  api_key_preview: "",
  zeroclaw_path: DEFAULT_ZEROCLAW_PATH,
  zeroclaw_gateway_url: "",
  has_zeroclaw_token: false,
  zeroclaw_token_preview: "",
  zeroclaw_safe_tools: false,
  teza_access_level: "isolated",
  system_access_level: "safe",
  zeroclaw_allowed_roots: [],
  zeroclaw_allowed_thread_ids: [],
  allow_miniapp_builder: false,
  allow_auto_file_write: false,
  antigravity_path: DEFAULT_ANTIGRAVITY_PATH,
  antigravity_effort: "",
  system_prompt: DEFAULT_AI_SYSTEM_PROMPT,
  summary_language: "vi",
  max_summary_messages: 40,
};
const DEMO_AI_INIT_TS = Date.now();
let DEMO_AI_SESSIONS: AiSessionDto[] = [
  {
    id: "default",
    title: "Cuộc trò chuyện AI",
    created_ts: DEMO_AI_INIT_TS,
    updated_ts: DEMO_AI_INIT_TS,
    message_count: 0,
    last_preview: "",
  },
];
let DEMO_AI_MESSAGES: AiStoredMessageDto[] = [];
let DEMO_AI_PENDING_APPROVALS: AiToolApprovalRequest[] = [];
const DEMO_AI_TOOL_AUDIT_LOGS: AiToolAuditEntry[] = [];
const DEMO_AI_STREAM_LISTENERS = new Set<(ev: AiStreamDeltaEvent) => void>();
const DEMO_AI_SUMMARY_LISTENERS = new Set<(ev: AiSummaryDeltaEvent) => void>();
const DEMO_AI_TOOL_ACTIVITY_LISTENERS = new Set<(ev: AiToolActivityEvent) => void>();
const DEMO_AI_TOOL_APPROVAL_LISTENERS = new Set<(ev: AiToolApprovalRequest) => void>();
const DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS = new Set<
  (ev: AiToolApprovalResolvedEvent) => void
>();
const DEMO_AI_COMPOSE_DRAFT_LISTENERS = new Set<(ev: AiComposeDraftEvent) => void>();
const DEMO_AI_OPEN_THREAD_LISTENERS = new Set<(ev: AiOpenThreadEvent) => void>();

function normalizeDemoAiPreview(raw: string, maxLen = 96): string {
  const collapsed = (raw || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function deriveDemoAiSessionTitle(raw: string): string {
  const collapsed = (raw || "").replace(/\s+/g, " ").trim();
  if (!collapsed) return "Cuộc trò chuyện mới";
  return collapsed.length > 48 ? `${collapsed.slice(0, 47)}…` : collapsed;
}

function hydrateDemoAiSession(session: AiSessionDto): AiSessionDto {
  const msgs = DEMO_AI_MESSAGES.filter((m) => m.session_id === session.id);
  const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
  return {
    ...session,
    message_count: msgs.length,
    last_preview: lastMsg ? normalizeDemoAiPreview(lastMsg.content) : "",
  };
}

function touchDemoAiSessionOnMessage(msg: AiStoredMessageDto): void {
  const idx = DEMO_AI_SESSIONS.findIndex((s) => s.id === msg.session_id);
  if (idx < 0) {
    const created: AiSessionDto = {
      id: msg.session_id,
      title: msg.role === "user" ? deriveDemoAiSessionTitle(msg.content) : "Cuộc trò chuyện mới",
      created_ts: msg.ts,
      updated_ts: msg.ts,
      message_count: 1,
      last_preview: normalizeDemoAiPreview(msg.content),
    };
    DEMO_AI_SESSIONS = [created, ...DEMO_AI_SESSIONS];
    return;
  }
  const existing = DEMO_AI_SESSIONS[idx];
  const shouldAutoTitle =
    msg.role === "user" &&
    (!existing.title.trim() || existing.title.trim() === "Cuộc trò chuyện mới");
  const updated: AiSessionDto = {
    ...existing,
    title: shouldAutoTitle ? deriveDemoAiSessionTitle(msg.content) : existing.title,
    updated_ts: Math.max(existing.updated_ts, msg.ts),
  };
  DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.map((s) =>
    s.id === msg.session_id ? hydrateDemoAiSession(updated) : s,
  );
}

export function createAiIpc(DEMO_MESSAGES: Record<string, MessageDto[]>) {
  return {
    async aiGetConfig(): Promise<AiConfigDto> {
      if (!isTauri()) {
        return {
          ...DEMO_AI_CONFIG,
          zeroclaw_allowed_roots: [...(DEMO_AI_CONFIG.zeroclaw_allowed_roots ?? [])],
          zeroclaw_allowed_thread_ids: [...(DEMO_AI_CONFIG.zeroclaw_allowed_thread_ids ?? [])],
        };
      }
      return invoke<AiConfigDto>("ai_get_config");
    },
    async aiUpdateConfig(update: AiConfigUpdateDto): Promise<AiConfigDto> {
      if (!isTauri()) {
        const next: AiConfigDto = {
          ...DEMO_AI_CONFIG,
          zeroclaw_allowed_roots: [...(DEMO_AI_CONFIG.zeroclaw_allowed_roots ?? [])],
          zeroclaw_allowed_thread_ids: [...(DEMO_AI_CONFIG.zeroclaw_allowed_thread_ids ?? [])],
        };
        const prevBackend = DEMO_AI_CONFIG.backend;
        if (typeof update.enabled === "boolean") next.enabled = update.enabled;
        if (
          update.backend === "cloud_api" ||
          update.backend === "zeroclaw" ||
          update.backend === "antigravity"
        ) {
          next.backend = update.backend;
        }
        if (typeof update.api_base_url === "string") {
          next.api_base_url = update.api_base_url.trim() || DEFAULT_CLOUD_API_BASE_URL;
        }
        if (update.clear_api_key) {
          next.has_api_key = false;
          next.api_key_preview = "";
        } else if (typeof update.api_key === "string" && update.api_key.trim()) {
          const cleanKey = update.api_key.trim();
          next.has_api_key = true;
          next.api_key_preview =
            cleanKey.length > 8 ? `${cleanKey.slice(0, 4)}...${cleanKey.slice(-4)}` : "••••";
        }
        if (typeof update.model === "string") {
          const cleanModel = update.model.trim();
          next.model =
            next.backend === "antigravity"
              ? cleanModel === DEFAULT_ZEROCLAW_MODEL
                ? ""
                : cleanModel
              : cleanModel ||
                (next.backend === "cloud_api" ? DEFAULT_CLOUD_API_MODEL : DEFAULT_ZEROCLAW_MODEL);
        } else if (next.backend === "cloud_api" && next.model === DEFAULT_ZEROCLAW_MODEL) {
          next.model = DEFAULT_CLOUD_API_MODEL;
        } else if (
          next.backend === "antigravity" &&
          (prevBackend !== "antigravity" || next.model === DEFAULT_ZEROCLAW_MODEL)
        ) {
          next.model = "";
        }
        if (typeof update.zeroclaw_path === "string") {
          next.zeroclaw_path = update.zeroclaw_path.trim() || DEFAULT_ZEROCLAW_PATH;
        }
        if (typeof update.antigravity_path === "string") {
          next.antigravity_path = update.antigravity_path.trim() || DEFAULT_ANTIGRAVITY_PATH;
        }
        if (typeof update.antigravity_effort === "string") {
          next.antigravity_effort = normalizeAntigravityEffort(update.antigravity_effort);
        }
        if (typeof update.zeroclaw_gateway_url === "string") {
          next.zeroclaw_gateway_url = update.zeroclaw_gateway_url.trim();
        }
        if (typeof update.zeroclaw_safe_tools === "boolean") {
          next.zeroclaw_safe_tools = update.zeroclaw_safe_tools;
        }
        if (
          update.teza_access_level === "isolated" ||
          update.teza_access_level === "read_only" ||
          update.teza_access_level === "supervised" ||
          update.teza_access_level === "autonomous"
        ) {
          next.teza_access_level = update.teza_access_level;
        }
        if (
          update.system_access_level === "safe" ||
          update.system_access_level === "supervised" ||
          update.system_access_level === "full"
        ) {
          next.system_access_level = update.system_access_level;
        }
        if (Array.isArray(update.zeroclaw_allowed_roots)) {
          const seenRoots = new Set<string>();
          const cleanedRoots: string[] = [];
          for (const raw of update.zeroclaw_allowed_roots) {
            if (cleanedRoots.length >= 32) break;
            if (typeof raw !== "string") continue;
            const clean = raw.trim().replace(/^"(.*)"$/, "$1").trim();
            if (!clean || clean.length > 512) continue;
            const key = clean.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
            if (seenRoots.has(key)) continue;
            seenRoots.add(key);
            cleanedRoots.push(clean);
          }
          next.zeroclaw_allowed_roots = cleanedRoots;
        }
        if (Array.isArray(update.zeroclaw_allowed_thread_ids)) {
          const seenIds = new Set<string>();
          const cleanedIds: string[] = [];
          for (const raw of update.zeroclaw_allowed_thread_ids) {
            if (cleanedIds.length >= 200) break;
            if (typeof raw !== "string") continue;
            const clean = raw.trim();
            if (!clean || seenIds.has(clean)) continue;
            seenIds.add(clean);
            cleanedIds.push(clean);
          }
          next.zeroclaw_allowed_thread_ids = cleanedIds;
        }
        if (typeof update.obsidian_vault_path === "string") {
          next.obsidian_vault_path = update.obsidian_vault_path
            .trim()
            .replace(/^"(.*)"$/, "$1")
            .trim();
        }
        if (typeof update.allow_miniapp_builder === "boolean") {
          next.allow_miniapp_builder = update.allow_miniapp_builder;
        }
        if (typeof update.allow_auto_file_write === "boolean") {
          next.allow_auto_file_write = update.allow_auto_file_write;
        }
        if (typeof update.system_prompt === "string") {
          next.system_prompt = update.system_prompt;
        }
        if (typeof update.summary_language === "string") {
          next.summary_language = update.summary_language;
        }
        if (typeof update.max_summary_messages === "number") {
          next.max_summary_messages = update.max_summary_messages;
        }
        if (update.clear_zeroclaw_token) {
          next.has_zeroclaw_token = false;
          next.zeroclaw_token_preview = "";
        } else if (typeof update.zeroclaw_token === "string" && update.zeroclaw_token.trim()) {
          const cleanTok = update.zeroclaw_token.trim();
          next.has_zeroclaw_token = true;
          next.zeroclaw_token_preview =
            cleanTok.length > 8 ? `${cleanTok.slice(0, 4)}••••${cleanTok.slice(-4)}` : "••••";
        }
        DEMO_AI_CONFIG = next;
        return {
          ...next,
          zeroclaw_allowed_roots: [...(next.zeroclaw_allowed_roots ?? [])],
          zeroclaw_allowed_thread_ids: [...(next.zeroclaw_allowed_thread_ids ?? [])],
        };
      }
      return invoke<AiConfigDto>("ai_update_config", {
        update: {
          ...update,
          clear_api_key: Boolean(update.clear_api_key),
          clear_zeroclaw_token: Boolean(update.clear_zeroclaw_token),
        },
      });
    },
    async aiListModels(baseUrl?: string, apiKey?: string): Promise<AiModelInfoDto[]> {
      if (!isTauri()) {
        const targetUrl = baseUrl?.trim() || DEMO_AI_CONFIG.api_base_url;
        const preset = getAiCloudProviderPreset(detectAiCloudProvider(targetUrl));
        return (preset?.recommendedModels ?? []).map((m) => ({
          id: m.id,
          is_free: Boolean(m.isFree),
          owned_by: preset?.name ?? null,
        }));
      }
      return invoke<AiModelInfoDto[]>("ai_list_models", {
        baseUrl: baseUrl?.trim() ? baseUrl.trim() : null,
        apiKey: apiKey?.trim() ? apiKey.trim() : null,
      });
    },
    async aiProbeCli(cliPath?: string, gatewayUrl?: string): Promise<AiCliProbeDto> {
      if (!isTauri()) {
        return {
          available: false,
          resolved_path: null,
          version: null,
          mode: gatewayUrl?.trim() ? "gateway" : "cli",
          error: "ZeroClaw chỉ chạy trên ứng dụng Teza cài đặt cho máy tính.",
        };
      }
      return invoke<AiCliProbeDto>("ai_probe_cli", {
        cliPath: cliPath ?? null,
        gatewayUrl: gatewayUrl ?? null,
      });
    },
    async aiInstallZeroClaw(): Promise<AiInstallZeroClawResponseDto> {
      if (!isTauri()) {
        throw new Error("Tải và cài đặt ZeroClaw chỉ hỗ trợ trên ứng dụng máy tính.");
      }
      return invoke<AiInstallZeroClawResponseDto>("ai_install_zeroclaw");
    },
    async onZeroClawInstallProgress(
      handler: (ev: ZeroClawInstallProgressDto) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<ZeroClawInstallProgressDto>("core://zeroclaw-install-progress", (event) => {
        handler(event.payload);
      });
    },
    async aiProbeAntigravity(cliPath?: string): Promise<AntigravityProbeDto> {
      if (!isTauri()) {
        return {
          available: false,
          supports_acp: false,
          needs_update: false,
          authenticated: false,
          version: null,
          resolved_path: cliPath?.trim() || null,
          tier_name: null,
          auth_methods: [
            {
              id: "oauth-personal",
              name: "Google Account",
              description: "Sign in with your Google account",
            },
          ],
          models: [],
          effort_levels: [],
          current_model: null,
          current_effort: null,
          error: "Antigravity CLI (agy acp) chỉ chạy trên ứng dụng Teza cài đặt cho máy tính.",
        };
      }
      return invoke<AntigravityProbeDto>("ai_probe_antigravity", {
        cliPath: cliPath ?? null,
      });
    },
    async aiInstallAntigravity(): Promise<AiInstallAntigravityResponseDto> {
      if (!isTauri()) {
        throw new Error("Tải và cài đặt Antigravity CLI chỉ hỗ trợ trên ứng dụng máy tính.");
      }
      return invoke<AiInstallAntigravityResponseDto>("ai_install_antigravity");
    },
    async aiAntigravityLogin(methodId?: string): Promise<AntigravityProbeDto> {
      if (!isTauri()) {
        throw new Error("Đăng nhập Antigravity CLI bằng Google chỉ hỗ trợ trên ứng dụng máy tính.");
      }
      return invoke<AntigravityProbeDto>("ai_antigravity_login", {
        methodId: methodId ?? null,
      });
    },
    async aiListAntigravityModels(): Promise<AntigravityProbeDto> {
      if (!isTauri()) {
        return this.aiProbeAntigravity(DEMO_AI_CONFIG.antigravity_path);
      }
      return invoke<AntigravityProbeDto>("ai_list_antigravity_models");
    },
    async onAntigravityInstallProgress(
      handler: (ev: AntigravityInstallProgressDto) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<AntigravityInstallProgressDto>("core://antigravity-install-progress", (event) => {
        handler(event.payload);
      });
    },
    async aiListSessions(limit?: number): Promise<AiSessionDto[]> {
      if (!isTauri()) {
        const knownIds = new Set(DEMO_AI_SESSIONS.map((s) => s.id));
        for (const msg of DEMO_AI_MESSAGES) {
          if (!knownIds.has(msg.session_id)) {
            knownIds.add(msg.session_id);
            touchDemoAiSessionOnMessage(msg);
          }
        }
        const hydrated = DEMO_AI_SESSIONS.map((s) => hydrateDemoAiSession(s)).sort(
          (a, b) => b.updated_ts - a.updated_ts || b.id.localeCompare(a.id),
        );
        return limit && limit > 0 ? hydrated.slice(0, limit) : hydrated;
      }
      return invoke<AiSessionDto[]>("ai_list_sessions", {
        limit: limit ?? null,
      });
    },
    async aiCreateSession(title?: string): Promise<AiSessionDto> {
      if (!isTauri()) {
        const now = Date.now();
        const cleanTitle = (title ?? "").trim().slice(0, 120) || "Cuộc trò chuyện mới";
        const created: AiSessionDto = {
          id: `ai-${now}-${Math.random().toString(36).slice(2, 6)}`,
          title: cleanTitle,
          created_ts: now,
          updated_ts: now,
          message_count: 0,
          last_preview: "",
        };
        DEMO_AI_SESSIONS = [created, ...DEMO_AI_SESSIONS];
        return { ...created };
      }
      return invoke<AiSessionDto>("ai_create_session", {
        title: title ?? null,
      });
    },
    async aiRenameSession(sessionId: string, title: string): Promise<AiSessionDto> {
      if (!isTauri()) {
        const sid = (sessionId || "").trim();
        const cleanTitle = (title || "").trim().slice(0, 120);
        if (!sid) {
          throw new Error("Mã cuộc trò chuyện AI không hợp lệ.");
        }
        if (!cleanTitle) {
          throw new Error("Tiêu đề cuộc trò chuyện AI không được để trống.");
        }
        const existing = DEMO_AI_SESSIONS.find((s) => s.id === sid);
        if (!existing) {
          throw new Error("Không tìm thấy cuộc trò chuyện AI.");
        }
        const updated: AiSessionDto = {
          ...existing,
          title: cleanTitle,
        };
        DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.map((s) => (s.id === sid ? updated : s));
        return hydrateDemoAiSession(updated);
      }
      return invoke<AiSessionDto>("ai_rename_session", {
        sessionId,
        title,
      });
    },
    async aiDeleteSession(sessionId: string): Promise<number> {
      if (!isTauri()) {
        const sid = (sessionId || "").trim();
        const before = DEMO_AI_MESSAGES.length;
        DEMO_AI_MESSAGES = DEMO_AI_MESSAGES.filter((m) => m.session_id !== sid);
        DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.filter((s) => s.id !== sid);
        return before - DEMO_AI_MESSAGES.length;
      }
      return invoke<number>("ai_delete_session", {
        sessionId,
      });
    },
    async aiListMessages(sessionId?: string, limit?: number): Promise<AiStoredMessageDto[]> {
      if (!isTauri()) {
        const sid = sessionId || "default";
        const list = DEMO_AI_MESSAGES.filter((m) => m.session_id === sid);
        return (limit ? list.slice(-limit) : list).map((m) => ({ ...m }));
      }
      return invoke<AiStoredMessageDto[]>("ai_list_messages", {
        sessionId: sessionId ?? null,
        limit: limit ?? null,
      });
    },
    async aiClearMessages(sessionId?: string): Promise<number> {
      if (!isTauri()) {
        const sid = sessionId || "default";
        const before = DEMO_AI_MESSAGES.length;
        DEMO_AI_MESSAGES = DEMO_AI_MESSAGES.filter((m) => m.session_id !== sid);
        DEMO_AI_SESSIONS = DEMO_AI_SESSIONS.map((s) =>
          s.id === sid ? { ...s, message_count: 0, last_preview: "" } : s,
        );
        return before - DEMO_AI_MESSAGES.length;
      }
      return invoke<number>("ai_clear_messages", {
        sessionId: sessionId ?? null,
      });
    },
    async aiChatSend(prompt: string, sessionId?: string): Promise<AiStoredMessageDto> {
      if (!isTauri()) {
        if (!DEMO_AI_CONFIG.enabled) {
          throw new Error("Trợ lý AI đang tắt. Hãy bật trong Cài đặt → Trợ lý AI.");
        }
        const sid = sessionId || "default";
        const now = Date.now();
        const userMsg: AiStoredMessageDto = {
          id: `demo-ai-u-${now}`,
          session_id: sid,
          role: "user",
          content: prompt,
          model: DEMO_AI_CONFIG.model,
          backend: DEMO_AI_CONFIG.backend,
          ts: now,
        };
        DEMO_AI_MESSAGES = [...DEMO_AI_MESSAGES, userMsg];
        touchDemoAiSessionOnMessage(userMsg);
        const backendNote =
          DEMO_AI_CONFIG.backend === "antigravity"
            ? "Antigravity CLI (agy acp)"
            : DEMO_AI_CONFIG.backend === "cloud_api"
              ? "khóa API đã cấu hình"
              : "ZeroClaw";
        const replyText = `[Chế độ demo] Đã nhận câu hỏi: "${prompt.trim().slice(0, 140)}".\n\n- Đây là phản hồi mô phỏng cục bộ khi chạy ngoài Tauri.\n- Khi chạy trên ứng dụng máy tính, Trợ lý AI sẽ xử lý trực tiếp bằng **${backendNote}**.`;
        for (const fn of DEMO_AI_STREAM_LISTENERS) {
          try {
            fn({ session_id: sid, delta: replyText });
          } catch {
          }
        }
        const modelMsg: AiStoredMessageDto = {
          id: `demo-ai-m-${now + 1}`,
          session_id: sid,
          role: "model",
          content: replyText,
          model: DEMO_AI_CONFIG.model,
          backend: DEMO_AI_CONFIG.backend,
          ts: now + 1,
        };
        DEMO_AI_MESSAGES = [...DEMO_AI_MESSAGES, modelMsg];
        touchDemoAiSessionOnMessage(modelMsg);
        return { ...modelMsg };
      }
      return invoke<AiStoredMessageDto>("ai_chat_send", {
        prompt,
        sessionId: sessionId ?? null,
      });
    },
    async aiChatCancel(sessionId?: string): Promise<boolean> {
      if (!isTauri()) {
        return false;
      }
      return invoke<boolean>("ai_chat_cancel", {
        sessionId: sessionId ?? null,
      });
    },
    async aiRunZeroClawCommand(
      command: string,
      sessionId?: string,
    ): Promise<AiCommandResultDto> {
      if (!isTauri()) {
        const norm = (command || "").trim().toLowerCase();
        const sid = (sessionId || "default").trim() || "default";
        switch (norm) {
          case "memory":
          case "memory_list":
          case "memory_stats": {
            const msgCount = DEMO_AI_MESSAGES.filter((m) => m.session_id === sid).length;
            return {
              command: norm,
              title: "Trí nhớ ZeroClaw",
              output: `Chế độ xem trước — phiên "${sid}" hiện có ${msgCount} tin nhắn cục bộ. Trí nhớ ZeroClaw thật chỉ hoạt động trên ứng dụng Teza máy tính.`,
              ok: true,
            };
          }
          case "memory_clear":
            return {
              command: "memory_clear",
              title: "Xóa trí nhớ ZeroClaw",
              output: `Đã xóa trí nhớ mô phỏng của phiên "${sid}" (chế độ xem trước).`,
              ok: true,
            };
          case "skills":
          case "skills_list":
            return {
              command: "skills",
              title: "Kỹ năng ZeroClaw",
              output:
                "Chưa có kỹ năng nào được cài trong chế độ xem trước. Mở Teza trên máy tính để xem danh sách kỹ năng ZeroClaw.",
              ok: true,
            };
          case "status":
            return {
              command: "status",
              title: "Trạng thái ZeroClaw",
              output: `Chế độ xem trước (ngoài Tauri) — công cụ an toàn: ${DEMO_AI_CONFIG.zeroclaw_safe_tools ? "Đang bật" : "Đang tắt"}.`,
              ok: true,
            };
          default:
            throw new Error(`Lệnh ZeroClaw không được hỗ trợ: ${command}`);
        }
      }
      return invoke<AiCommandResultDto>("ai_run_zeroclaw_command", {
        command,
        sessionId: sessionId ?? null,
      });
    },
    async aiSummarizeUnread(threadId: string): Promise<AiSummaryDto> {
      if (!isTauri()) {
        if (!DEMO_AI_CONFIG.enabled) {
          throw new Error("Trợ lý AI đang tắt. Hãy bật trong Cài đặt → Trợ lý AI.");
        }
        const list = (DEMO_MESSAGES[threadId] ?? []).slice(-DEMO_AI_CONFIG.max_summary_messages);
        const summaryText =
          list.length > 0
            ? `Tóm tắt nhanh ${list.length} tin nhắn gần đây trong hội thoại (chế độ demo).`
            : "Không có tin nhắn chưa đọc nào cần tóm tắt.";
        for (const fn of DEMO_AI_SUMMARY_LISTENERS) {
          try {
            fn({ thread_id: threadId, delta: summaryText });
          } catch {
          }
        }
        return {
          summary: summaryText,
          bullet_points: list
            .slice(-3)
            .map((m) => `${m.sender_name}: ${(m.text || m.attachment_name || "").slice(0, 80)}`),
          action_items: list.length > 0 ? ["Xem lại tin nhắn mới nhất và phản hồi khi thuận tiện."] : [],
          message_count: list.length,
          backend: DEMO_AI_CONFIG.backend,
          model: DEMO_AI_CONFIG.model,
        };
      }
      try {
        return await invoke<AiSummaryDto>("ai_summarize_unread", { threadId });
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const clean = stripAntigravityAuthMarker(raw);
        throw new Error(clean || raw);
      }
    },
    async aiTranslateText(
      text: string,
      targetLang: string,
      tone?: DraftTranslateTone,
    ): Promise<string> {
      if (!isTauri()) {
        return `[AI Demo${tone === "polite" ? " (Polite)" : ""} -> ${targetLang}] ${text}`;
      }
      try {
        return await invoke<string>("ai_translate_text", {
          text,
          targetLang,
          tone: tone ?? null,
        });
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const clean = stripAntigravityAuthMarker(raw);
        throw new Error(clean || raw);
      }
    },
    async cancelMemeRequest(requestId: string): Promise<void> {
      if (!isTauri()) return;
      await Promise.allSettled([
        invoke("ai_cancel_meme_request", { requestId }),
        emit("teza://meme-cancel", requestId),
      ]);
    },
    async aiGenerateMemeImage(params: import("../../utils/memeStudio").MemeImageCommand): Promise<ArrayBuffer> {
      if (!isTauri()) throw new Error("MEME_IMAGE_UNAVAILABLE");
      if (!params.memeRequestId || params.expectedBackend !== "antigravity" || typeof params.expectedModel !== "string" ||
        !(params.mode === "create" && params.memePhoto === undefined || params.mode === "edit" && params.memePhoto?.consent === true)) {
        throw new Error("MEME_IMAGE_INPUT");
      }
      const { instruction, mode, expectedBackend, expectedModel, memeRequestId, memePhoto, aspectRatio, stylePreset, purpose } = params;
      return invoke<ArrayBuffer>("ai_generate_meme_image", {
        instruction, mode, expectedBackend, expectedModel, memeRequestId,
        aspectRatio: aspectRatio ?? null,
        stylePreset: stylePreset ?? null,
        purpose: purpose ?? null,
        ...(memePhoto && { memePhoto: {
          width: memePhoto.width, height: memePhoto.height, rgbaBase64: memePhoto.rgbaBase64, consent: true,
        } }),
      });
    },
    async aiComposeStyledMessage(params: {
      instruction: string;
      memeRequestId?: string;
      preset?: string;
      recipientName?: string;
      tone?: string;
      lang?: string;
      expectedBackend?: "cloud_api" | "antigravity";
      expectedApiBaseUrl?: string;
      expectedModel?: string;
      memePhoto?: { width: number; height: number; rgbaBase64: string; consent: true };
    }): Promise<import("../../utils/automationHelpers").AiComposedMessageDto> {
      if (!isTauri()) {
        const { demoComposedMessage } = await import("../../utils/aiComposeDemo.ts");
        return demoComposedMessage(params);
      }
      if (params.preset === "meme") {
        const validProvider = params.expectedBackend === "antigravity"
          ? typeof params.expectedModel === "string" && params.expectedApiBaseUrl === undefined
          : params.expectedBackend === "cloud_api" && !!params.expectedApiBaseUrl && !!params.expectedModel;
        if (!validProvider || !params.memeRequestId || (params.memePhoto && params.memePhoto.consent !== true)) {
          throw new Error("meme-unavailable");
        }
      }
      try {
        return await invoke<import("../../utils/automationHelpers").AiComposedMessageDto>(
          "ai_compose_styled_message",
          {
            instruction: params.instruction,
            preset: params.preset ?? "custom",
            recipientName: params.preset === "meme" ? "" : params.recipientName ?? "",
            tone: params.tone ?? "warm",
            lang: params.lang ?? "vi",
            ...(params.preset === "meme" && {
              memeRequestId: params.memeRequestId,
              expectedBackend: params.expectedBackend,
              ...(params.expectedBackend === "cloud_api" && { expectedApiBaseUrl: params.expectedApiBaseUrl }),
              expectedModel: params.expectedModel,
              memePhoto: params.memePhoto && {
                width: params.memePhoto.width,
                height: params.memePhoto.height,
                rgbaBase64: params.memePhoto.rgbaBase64,
                consent: params.memePhoto.consent,
              },
            }),
          },
        );
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(stripAntigravityAuthMarker(raw) || raw);
      }
    },
    async aiGenerateCardDesign(params: {
      instruction: string;
      preset?: string;
      recipientName?: string;
      tone?: string;
      lang?: string;
    }): Promise<import("../../utils/automationHelpers").AiCardDesignDto> {
      if (!isTauri()) {
        const { demoCardDesign } = await import("../../utils/aiComposeDemo.ts");
        return demoCardDesign(params);
      }
      try {
        return await invoke<import("../../utils/automationHelpers").AiCardDesignDto>(
          "ai_generate_card_design",
          {
            instruction: params.instruction,
            preset: params.preset ?? "custom",
            recipientName: params.recipientName ?? "",
            tone: params.tone ?? "warm",
            lang: params.lang ?? "vi",
          },
        );
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        throw new Error(stripAntigravityAuthMarker(raw) || raw);
      }
    },
    async onAiStreamDelta(handler: (ev: AiStreamDeltaEvent) => void): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_STREAM_LISTENERS.add(handler);
        return () => {
          DEMO_AI_STREAM_LISTENERS.delete(handler);
        };
      }
      return listen<AiStreamDeltaEvent>("core://ai-stream-delta", (event) => {
        handler(event.payload);
      });
    },
    async onAiSummaryDelta(handler: (ev: AiSummaryDeltaEvent) => void): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_SUMMARY_LISTENERS.add(handler);
        return () => {
          DEMO_AI_SUMMARY_LISTENERS.delete(handler);
        };
      }
      return listen<AiSummaryDeltaEvent>("core://ai-summary-delta", (event) => {
        handler(event.payload);
      });
    },
    async aiResolveToolApproval(
      approvalId: string,
      decision: AiApprovalDecision,
    ): Promise<boolean> {
      if (!isTauri()) {
        const idx = DEMO_AI_PENDING_APPROVALS.findIndex((a) => a.approval_id === approvalId);
        if (idx < 0) return false;
        const [removed] = DEMO_AI_PENDING_APPROVALS.splice(idx, 1);
        for (const fn of DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS) {
          try {
            fn({ approval_id: approvalId, session_id: removed.session_id, decision });
          } catch {
          }
        }
        return true;
      }
      return invoke<boolean>("ai_resolve_tool_approval", { approvalId, decision });
    },
    async aiEmergencyStop(): Promise<AiEmergencyStopResult> {
      if (!isTauri()) {
        const cleared = DEMO_AI_PENDING_APPROVALS;
        DEMO_AI_PENDING_APPROVALS = [];
        for (const req of cleared) {
          for (const fn of DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS) {
            try {
              fn({
                approval_id: req.approval_id,
                session_id: req.session_id,
                decision: "cancelled",
              });
            } catch {
            }
          }
        }
        return {
          cancelled_approvals: cleared.length,
          killed_processes: 0,
        };
      }
      return invoke<AiEmergencyStopResult>("ai_emergency_stop");
    },
    async aiListToolAuditLogs(limit?: number): Promise<AiToolAuditEntry[]> {
      if (!isTauri()) {
        return (limit && limit > 0
          ? DEMO_AI_TOOL_AUDIT_LOGS.slice(0, limit)
          : DEMO_AI_TOOL_AUDIT_LOGS
        ).map((row) => ({ ...row }));
      }
      return invoke<AiToolAuditEntry[]>("ai_list_tool_audit_logs", {
        limit: limit ?? null,
      });
    },
    async aiMcpStatus(): Promise<AiMcpStatusDto> {
      if (!isTauri()) {
        const tezaLevel = DEMO_AI_CONFIG.teza_access_level ?? "isolated";
        const sysLevel = DEMO_AI_CONFIG.system_access_level ?? "safe";
        const tezaCount =
          tezaLevel === "read_only" ? 10 : tezaLevel === "supervised" || tezaLevel === "autonomous" ? 21 : 0;
        const sysCount = sysLevel === "supervised" || sysLevel === "full" ? 6 : 0;
        const obsidianCount = (DEMO_AI_CONFIG.obsidian_vault_path ?? "").trim() ? 4 : 0;
        const miniAppCount = DEMO_AI_CONFIG.allow_miniapp_builder ? 8 : 0;
        const totalTools = tezaCount + sysCount + obsidianCount + miniAppCount;
        const running = Boolean(
          DEMO_AI_CONFIG.enabled &&
            (DEMO_AI_CONFIG.backend === "zeroclaw" || DEMO_AI_CONFIG.backend === "antigravity") &&
            totalTools > 0,
        );
        return {
          running,
          exposed_tools_count: running ? totalTools : 0,
          pending_approvals_count: DEMO_AI_PENDING_APPROVALS.length,
          active_powershell_count: 0,
          workspace_dir: "LocalAppData/Teza/ai_workspace",
          forbidden_paths: [
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Program Files",
            "~/.ssh",
            "~/.gnupg",
            "~/.aws",
            "Teza DB & DPAPI keys",
          ],
        };
      }
      return invoke<AiMcpStatusDto>("ai_mcp_status");
    },
    async aiPickAllowedRootDir(title?: string): Promise<string | null> {
      if (!isTauri()) {
        return null;
      }
      return invoke<string | null>("ai_pick_allowed_root_dir", { title: title ?? null });
    },
    async onAiToolActivity(handler: (ev: AiToolActivityEvent) => void): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_TOOL_ACTIVITY_LISTENERS.add(handler);
        return () => {
          DEMO_AI_TOOL_ACTIVITY_LISTENERS.delete(handler);
        };
      }
      return listen<AiToolActivityEvent>("core://ai-tool-activity", (event) => {
        handler(event.payload);
      });
    },
    async onAiToolApproval(handler: (ev: AiToolApprovalRequest) => void): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_TOOL_APPROVAL_LISTENERS.add(handler);
        return () => {
          DEMO_AI_TOOL_APPROVAL_LISTENERS.delete(handler);
        };
      }
      return listen<AiToolApprovalRequest>("core://ai-tool-approval", (event) => {
        handler(event.payload);
      });
    },
    async onAiToolApprovalResolved(
      handler: (ev: AiToolApprovalResolvedEvent) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS.add(handler);
        return () => {
          DEMO_AI_TOOL_APPROVAL_RESOLVED_LISTENERS.delete(handler);
        };
      }
      return listen<AiToolApprovalResolvedEvent>("core://ai-tool-approval-resolved", (event) => {
        handler(event.payload);
      });
    },
    async onAiComposeDraft(handler: (ev: AiComposeDraftEvent) => void): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_COMPOSE_DRAFT_LISTENERS.add(handler);
        return () => {
          DEMO_AI_COMPOSE_DRAFT_LISTENERS.delete(handler);
        };
      }
      return listen<AiComposeDraftEvent>("core://ai-compose-draft", (event) => {
        handler(event.payload);
      });
    },
    async onAiOpenThread(handler: (ev: AiOpenThreadEvent) => void): Promise<() => void> {
      if (!isTauri()) {
        DEMO_AI_OPEN_THREAD_LISTENERS.add(handler);
        return () => {
          DEMO_AI_OPEN_THREAD_LISTENERS.delete(handler);
        };
      }
      return listen<AiOpenThreadEvent>("core://ai-open-thread", (event) => {
        handler(event.payload);
      });
    },
  };
}
