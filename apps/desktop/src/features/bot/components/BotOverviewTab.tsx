import { useEffect, useMemo, useState } from "react";
import { BotIgnoredSenders } from "./BotIgnoredSenders";
import { BotAiSource, useBotAiService } from "./BotAiSource";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wifi,
} from "lucide-react";
import {
  botIpc,
  type BotConfig,
  type BotSimulateResult,
  type BotStatusSnapshot,
} from "../../../infrastructure/ipc/bot";
import type { ProfileRow } from "../../../infrastructure/ipc/profiles";
import {
  botActionMeta,
  botAiOwner,
  botEmergencyAction,
  botModelSuggestions,
  commitBotModelDraft,
  formatMinutesLeft,
  resolvePausedThreadLabel,
} from "../domain/botHelpers";

export function BotOverviewTab({
  config,
  status,
  profiles,
  knownThreads,
  saving,
  onSaveConfig,
  onToggleEmergency,
  checkingAi,
  onClearTakeover,
  aiSettingsOpen,
  onOpenAiSettings,
}: {
  aiSettingsOpen: boolean;
  onOpenAiSettings: () => void;
  knownThreads: ReadonlyArray<{ id: string; title: string }>;
  config: BotConfig;
  status: BotStatusSnapshot;
  profiles: ProfileRow[];
  saving: boolean;
  checkingAi: boolean;
  onSaveConfig: (next: BotConfig) => Promise<boolean>;
  onToggleEmergency: (stopped: boolean) => Promise<boolean>;
  onClearTakeover: (threadId: string) => Promise<void>;
}) {
  const [botNameDraft, setBotNameDraft] = useState(config.botName);
  const [fastModelDraft, setFastModelDraft] = useState<string | null>(null);
  const [smartModelDraft, setSmartModelDraft] = useState<string | null>(null);
  const [debounceDraft, setDebounceDraft] = useState(String(config.debounceSecs));
  const [takeoverDraft, setTakeoverDraft] = useState(String(config.humanTakeoverMins));
  const [maxHourDraft, setMaxHourDraft] = useState(String(config.maxRepliesPerHourPerThread));
  const [minIntervalDraft, setMinIntervalDraft] = useState(String(config.minIntervalSecsPerThread));
  const [takeoverError, setTakeoverError] = useState("");
  const [limitsOpen, setLimitsOpen] = useState(status.pausedThreads.length > 0);
  const [probedModels, setProbedModels] = useState<string[]>([]);
  const [probingModels, setProbingModels] = useState(false);

  useEffect(() => { setBotNameDraft(config.botName); }, [config.botName]);
  useEffect(() => { setDebounceDraft(String(config.debounceSecs)); }, [config.debounceSecs]);
  useEffect(() => { setTakeoverDraft(String(config.humanTakeoverMins)); }, [config.humanTakeoverMins]);
  useEffect(() => { setMaxHourDraft(String(config.maxRepliesPerHourPerThread)); }, [config.maxRepliesPerHourPerThread]);
  useEffect(() => { setMinIntervalDraft(String(config.minIntervalSecsPerThread)); }, [config.minIntervalSecsPerThread]);
  useEffect(() => {
    if (status.pausedThreads.length > 0) setLimitsOpen(true);
  }, [status.pausedThreads.length]);

  const [simRoleId, setSimRoleId] = useState(config.roles[0]?.id || "sales_cskh");
  const [simSender, setSimSender] = useState("Khách hàng A");
  const [simMessage, setSimMessage] = useState("");
  const [simIsGroup, setSimIsGroup] = useState(false);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState("");
  const [simResult, setSimResult] = useState<BotSimulateResult | null>(null);

  const border = "1px solid var(--border-subtle)";
  const { service: aiService, retry: retryAiService } = useBotAiService(config, aiSettingsOpen);
  const selectedProfile = profiles.find((p) => p.key === config.profileKey);
  const primaryProfile = profiles.find((p) => p.active);
  const aiSourceProfile = profiles.find((p) => p.key === botAiOwner(config));
  const locked = saving || checkingAi;
  const emergencyAction = botEmergencyAction(config.emergencyStopped, saving, checkingAi);

  const modelOptions = useMemo(
    () => botModelSuggestions(aiService?.backend, aiService?.model, probedModels),
    [aiService?.backend, aiService?.model, probedModels],
  );

  async function refreshModelSuggestions() {
    if (probingModels || !aiSourceProfile?.active || aiService?.backend !== "antigravity") return;
    setProbingModels(true);
    try {
      const models = await botIpc.probeActiveAntigravityModels();
      if (models.length > 0) setProbedModels(models);
    } catch {
      // Keep curated preset list if probe fails.
    } finally {
      setProbingModels(false);
    }
  }

  function commitBotName() {
    const botName = botNameDraft.trim();
    if (botName !== config.botName) void onSaveConfig({ ...config, botName });
  }

  function commitNumberField(
    field:
      | "debounceSecs"
      | "humanTakeoverMins"
      | "maxRepliesPerHourPerThread"
      | "minIntervalSecsPerThread",
    raw: string,
    min: number,
    max: number,
    fallback: number,
    reset: (v: string) => void,
  ) {
    const parsed = Number.parseInt(raw.trim(), 10);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
    reset(String(next));
    if (next === config[field]) return;
    void onSaveConfig({ ...config, [field]: next });
  }

  async function runSim() {
    if (!simMessage.trim() || simBusy) return;
    setSimBusy(true);
    setSimError("");
    setSimResult(null);
    try {
      const res = await botIpc.testSimulate({
        roleId: simRoleId,
        senderName: simSender.trim() || "Người dùng thử",
        threadTitle: simIsGroup ? "Nhóm kiểm thử Bot" : simSender.trim() || "Khách hàng",
        isGroup: simIsGroup,
        messageText: simMessage.trim(),
      });
      setSimResult(res);
    } catch (e) {
      setSimError(String(e));
    } finally {
      setSimBusy(false);
    }
  }

  const toggleDisabled =
    locked ||
    !config.profileKey ||
    (!config.enabled && (config.emergencyStopped || !aiService || Boolean(aiService.error)));
  const toggleTitle =
    !config.enabled && config.emergencyStopped
      ? "Hãy bấm Tiếp tục ở nút Dừng khẩn cấp trước khi bật lại Bot."
      : undefined;
  const masterRunning = config.enabled && !config.emergencyStopped;
  const simActionMeta = simResult ? botActionMeta(simResult.action, "sent") : null;

  return (
    <div className="space-y-4">
      <datalist id="bot-model-suggestions">
        {modelOptions.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      {/* Card 1: Master activation + Bot profile + AI source (compact) */}
      <div className="space-y-3 rounded-2xl p-4" style={{ background: "var(--bg-surface)", border }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className="grid h-9 w-9 place-items-center rounded-xl"
              style={{
                background: masterRunning ? "rgba(34,197,94,0.16)" : "var(--bg-sidebar)",
                color: masterRunning ? "#22c55e" : "var(--text-secondary)",
              }}
            >
              <Bot size={18} />
            </span>
            <div>
              <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                Kích hoạt & Nguồn AI
              </h2>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {checkingAi
                  ? "Đang kiểm tra kết nối AI (chưa gửi tin nhắn thật)…"
                  : "Bot gửi ngữ cảnh hội thoại tới dịch vụ AI đã chọn; kiểm tra AI mỗi lần bật/tiếp tục."}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="bot-master-toggle"
              disabled={toggleDisabled}
              title={toggleTitle}
              onClick={() => void onSaveConfig({ ...config, enabled: !config.enabled })}
              className="rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:opacity-45"
              style={{
                background: masterRunning
                  ? "#22c55e"
                  : config.enabled && config.emergencyStopped
                    ? "var(--bg-sidebar)"
                    : "var(--accent)",
                color: masterRunning
                  ? "#ffffff"
                  : config.enabled && config.emergencyStopped
                    ? "var(--text-primary)"
                    : "var(--text-on-accent)",
                border: config.enabled && config.emergencyStopped ? border : undefined,
              }}
            >
              {checkingAi
                ? "Đang kiểm tra AI…"
                : config.enabled && config.emergencyStopped
                  ? "Tắt cấu hình Bot"
                  : config.enabled
                    ? "Đang bật Bot · Tắt"
                    : "Kiểm tra AI và bật Bot"}
            </button>

            <button
              type="button"
              data-testid="bot-emergency-stop"
              disabled={emergencyAction === null}
              onClick={() => void onToggleEmergency(emergencyAction !== "resume")}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-45"
              style={
                config.emergencyStopped
                  ? { background: "#dc2626", color: "#ffffff" }
                  : {
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                      border: "1px solid rgba(239,68,68,0.35)",
                    }
              }
            >
              <ShieldAlert size={13} />
              <span>
                {emergencyAction === "cancel"
                  ? "Hủy kiểm tra và dừng"
                  : config.emergencyStopped
                    ? "Đang dừng khẩn cấp · Tiếp tục"
                    : "Dừng khẩn cấp"}
              </span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
              Tài khoản nhắn tin Bot (nên dùng nick phụ)
            </span>
            <select
              data-testid="bot-profile-select"
              value={config.profileKey}
              disabled={locked}
              onChange={(e) => {
                const key = e.currentTarget.value;
                const row = profiles.find((p) => p.key === key);
                void onSaveConfig({
                  ...config,
                  profileKey: key,
                  botName: row?.name || config.botName,
                });
              }}
              className="w-full rounded-xl px-3 py-2 text-xs outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              <option value="">— Chọn tài khoản chạy Bot —</option>
              {config.profileKey && !selectedProfile && (
                <option disabled value={config.profileKey}>
                  Tài khoản không còn trong danh sách ({config.profileKey})
                </option>
              )}
              {profiles.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name || p.key}{" "}
                  {!p.signedIn
                    ? "(Đã đăng xuất)"
                    : p.active
                      ? "(Nick chính)"
                      : p.connected
                        ? "(Nền · Trực tuyến)"
                        : "(Nền · Chưa kết nối)"}
                </option>
              ))}
            </select>
            {selectedProfile && selectedProfile.key === primaryProfile?.key && (
              <p className="text-[11px]" style={{ color: "#f59e0b" }}>
                Đang chọn nick chính — khuyến nghị gán tài khoản phụ để an toàn hơn.
              </p>
            )}
            {selectedProfile && !selectedProfile.active && !selectedProfile.background && (
              <p className="text-[11px]" style={{ color: "#f59e0b" }}>
                Hãy bật "Duy trì kết nối nền" cho tài khoản này ở trang Quản lý tài khoản.
              </p>
            )}
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
              Tên xưng hô / nhận diện @mention
            </span>
            <input
              type="text"
              data-testid="bot-name-input"
              disabled={locked}
              value={botNameDraft}
              onChange={(e) => setBotNameDraft(e.currentTarget.value)}
              onBlur={commitBotName}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              placeholder="VD: Long Vũ, Trợ lý Shop..."
              className="w-full rounded-xl px-3 py-2 text-xs outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </label>
        </div>

        <BotAiSource
          config={config}
          service={aiService}
          onRetryService={retryAiService}
          profiles={profiles}
          saving={locked}
          onSaveConfig={onSaveConfig}
          onOpenAiSettings={onOpenAiSettings}
        />
      </div>

      {/* Card 2: Interactive Dry-Run Simulator right up front (never sends to Zalo!) */}
      <div className="space-y-2.5 rounded-2xl p-4" style={{ background: "var(--bg-surface)", border }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
            <Play size={13} style={{ color: "var(--accent)" }} />
            Thử nghiệm phản hồi ngay (Mô phỏng an toàn · không gửi thật)
          </h3>
          <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
            <input
              type="checkbox"
              checked={simIsGroup}
              onChange={(e) => setSimIsGroup(e.currentTarget.checked)}
            />
            <span>Giả lập trong nhóm chat</span>
          </label>
        </div>

        <div className="flex flex-wrap gap-2 text-xs">
          <select
            data-testid="bot-sim-role"
            value={simRoleId}
            onChange={(e) => setSimRoleId(e.currentTarget.value)}
            className="w-48 rounded-xl px-2.5 py-2 outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          >
            {config.roles.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
          <input
            type="text"
            value={simSender}
            onChange={(e) => setSimSender(e.currentTarget.value)}
            placeholder="Người hỏi..."
            className="w-36 rounded-xl px-2.5 py-2 outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
          <input
            type="text"
            data-testid="bot-sim-input"
            value={simMessage}
            onChange={(e) => setSimMessage(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSim();
            }}
            placeholder="Nhập thử câu hỏi (VD: Giá vàng hôm nay / Chính sách hoàn tiền...)"
            className="min-w-[200px] flex-1 rounded-xl px-3 py-2 outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
          <button
            type="button"
            data-testid="bot-sim-run"
            disabled={simBusy || !simMessage.trim()}
            onClick={() => void runSim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 font-semibold transition disabled:opacity-45"
            style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
          >
            {simBusy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            <span>Chạy thử</span>
          </button>
        </div>

        {simError && (
          <p className="text-xs" style={{ color: "var(--danger-text)" }}>{simError}</p>
        )}

        {simResult && (
          <div
            data-testid="bot-sim-result"
            className="space-y-1.5 rounded-xl p-3 text-xs"
            style={{ background: "var(--bg-sidebar)", border }}
          >
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span
                className="rounded-full px-2 py-0.5 font-semibold"
                style={{
                  background: "var(--accent-soft)",
                  color: simActionMeta?.color || "var(--control-active-text)",
                }}
              >
                {simActionMeta?.label || simResult.action}
              </span>
              {simResult.usedWebSearch && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-400">
                  <Wifi size={11} /> Internet ({simResult.webSources.length})
                </span>
              )}
              {simResult.knowledgeSources.length > 0 && (
                <span className="rounded-full bg-purple-500/15 px-2 py-0.5 font-medium text-purple-300">
                  Tài liệu: {simResult.knowledgeSources.join(", ")}
                </span>
              )}
              <span style={{ color: "var(--text-secondary)" }}>
                Mô hình: {simResult.modelUsed || "Mặc định"} · {simResult.latencyMs} ms
              </span>
            </div>
            {simResult.replyText && (
              <p className="whitespace-pre-wrap leading-relaxed" style={{ color: "var(--text-primary)" }}>
                {simResult.replyText}
              </p>
            )}
            {simResult.handoffReason && (
              <p className="text-[11px] font-medium" style={{ color: "#fb923c" }}>
                Lý do chuyển người thật: {simResult.handoffReason}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Card 3: Default routing & Model selection with suggestions */}
      <div className="space-y-3 rounded-2xl p-4" style={{ background: "var(--bg-surface)", border }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
            <Sparkles size={14} style={{ color: "var(--accent)" }} />
            Mặc định theo loại hội thoại & Phân tầng mô hình AI
          </h3>
          {aiSourceProfile?.active && aiService?.backend === "antigravity" && (
            <button
              type="button"
              disabled={probingModels}
              onClick={() => void refreshModelSuggestions()}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] disabled:opacity-45"
              style={{ color: "var(--accent)" }}
            >
              <RefreshCw size={11} className={probingModels ? "animate-spin" : ""} />
              <span>{probingModels ? "Đang tải mô hình..." : "Tải gợi ý từ agy"}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>Tin nhắn riêng (DM)</span>
            <select
              disabled={locked}
              value={config.defaultDmEnabled ? config.defaultDmMode : "off"}
              onChange={(e) => {
                const v = e.currentTarget.value;
                if (v === "off") void onSaveConfig({ ...config, defaultDmEnabled: false });
                else void onSaveConfig({ ...config, defaultDmEnabled: true, defaultDmMode: v as "auto" | "copilot" });
              }}
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              <option value="copilot">Chờ duyệt (Co-pilot)</option>
              <option value="auto">Tự động trả lời</option>
              <option value="off">Tắt DM mặc định</option>
            </select>
          </label>

          <label className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>Vai trò mặc định DM</span>
            <select
              disabled={locked}
              value={config.defaultDmRoleId}
              onChange={(e) => void onSaveConfig({ ...config, defaultDmRoleId: e.currentTarget.value })}
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              {config.roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>Kích hoạt trong Nhóm</span>
            <select
              disabled={locked}
              value={config.defaultGroupTrigger}
              onChange={(e) =>
                void onSaveConfig({
                  ...config,
                  defaultGroupTrigger: e.currentTarget.value as BotConfig["defaultGroupTrigger"],
                })
              }
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              <option value="mention_or_reply">Chỉ khi @mention hoặc Reply</option>
              <option value="smart_question">Hỏi đáp thông minh (tự cân nhắc)</option>
              <option value="all_messages">Mọi tin nhắn trong nhóm</option>
              <option value="off">Tắt nhóm mặc định</option>
            </select>
          </label>

          <label className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>Chế độ nhóm mặc định</span>
            <select
              disabled={locked}
              value={config.defaultGroupMode}
              onChange={(e) =>
                void onSaveConfig({ ...config, defaultGroupMode: e.currentTarget.value as "auto" | "copilot" })
              }
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              <option value="copilot">Chờ duyệt (Co-pilot)</option>
              <option value="auto">Tự động trả lời</option>
            </select>
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span style={{ color: "var(--text-secondary)" }}>Vai trò mặc định Nhóm</span>
            <select
              data-testid="bot-default-group-role"
              disabled={locked}
              value={config.defaultGroupRoleId}
              onChange={(e) => void onSaveConfig({ ...config, defaultGroupRoleId: e.currentTarget.value })}
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              {config.roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>Mô hình nhanh (tán gẫu/nhẹ)</span>
            <input
              type="text"
              list="bot-model-suggestions"
              disabled={config.enabled || locked}
              value={fastModelDraft ?? config.fastModel}
              onChange={(e) => setFastModelDraft(e.currentTarget.value)}
              onBlur={() =>
                void commitBotModelDraft(
                  fastModelDraft,
                  config.fastModel,
                  (model) => onSaveConfig({ ...config, fastModel: model }),
                  () => setFastModelDraft(null),
                )
              }
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              placeholder="Mặc định (bấm mũi tên chọn gợi ý)"
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </label>

          <label className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>Mô hình sâu (CSKH/Kỹ thuật/Web)</span>
            <input
              type="text"
              list="bot-model-suggestions"
              disabled={config.enabled || locked}
              value={smartModelDraft ?? config.smartModel}
              onChange={(e) => setSmartModelDraft(e.currentTarget.value)}
              onBlur={() =>
                void commitBotModelDraft(
                  smartModelDraft,
                  config.smartModel,
                  (model) => onSaveConfig({ ...config, smartModel: model }),
                  () => setSmartModelDraft(null),
                )
              }
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              placeholder="Mặc định (bấm mũi tên chọn gợi ý)"
              className="w-full rounded-xl px-2.5 py-2 outline-none disabled:opacity-55"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </label>
        </div>
      </div>

      {/* Card 4: Collapsible Advanced Rate Limits & Web Search Policy */}
      <div className="rounded-2xl p-4" style={{ background: "var(--bg-surface)", border }}>
        <button
          type="button"
          data-testid="bot-limits-toggle"
          onClick={() => setLimitsOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <span className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
            <ShieldCheck size={14} style={{ color: "#22c55e" }} />
            <span>Hạn mức gửi, bỏ qua người gửi và quyền tra cứu</span>
            <span className="rounded-full px-2 py-0.5 text-[10.5px] font-normal normal-case" style={{ background: "var(--bg-sidebar)" }}>
              Gom {config.debounceSecs}s · Tạm nghỉ {config.humanTakeoverMins}p · {config.maxRepliesPerHourPerThread} lượt/giờ · Web: {config.webSearchEnabled ? "Bật" : "Tắt"}
            </span>
          </span>
          {limitsOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>

        {limitsOpen && (
          <div className="mt-3 space-y-3 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <BotIgnoredSenders
              key={config.profileKey}
              profileKey={config.profileKey}
              ids={config.blacklistSenderIds}
              locked={locked}
              onChange={blacklistSenderIds => onSaveConfig({ ...config, blacklistSenderIds })}
            />
            <label className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                checked={config.webSearchEnabled}
                disabled={locked}
                onChange={(e) => void onSaveConfig({ ...config, webSearchEnabled: e.currentTarget.checked })}
              />
              <span style={{ color: "var(--text-secondary)" }}>
                Cho phép các vai trò được bật tra cứu DuckDuckGo (chỉ gửi từ khóa chủ đề công khai về thời tiết, giá cả, thể thao, tin tức và luật; không gửi nội dung tin nhắn hay OCR ảnh).
              </span>
            </label>

            <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
              <label className="space-y-1">
                <span style={{ color: "var(--text-secondary)" }}>Gom tin liên tiếp (giây)</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  disabled={locked}
                  value={debounceDraft}
                  onChange={(e) => setDebounceDraft(e.currentTarget.value)}
                  onBlur={() => commitNumberField("debounceSecs", debounceDraft, 1, 30, 2, setDebounceDraft)}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums disabled:opacity-55"
                  style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                />
              </label>

              <label className="space-y-1">
                <span style={{ color: "var(--text-secondary)" }}>Tự im khi chat tay (phút)</span>
                <input
                  type="number"
                  min={1}
                  max={240}
                  disabled={locked}
                  value={takeoverDraft}
                  onChange={(e) => setTakeoverDraft(e.currentTarget.value)}
                  onBlur={() => commitNumberField("humanTakeoverMins", takeoverDraft, 1, 240, 20, setTakeoverDraft)}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums disabled:opacity-55"
                  style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                />
              </label>

              <label className="space-y-1">
                <span style={{ color: "var(--text-secondary)" }} title={`Một câu trả lời tách thành nhiều tin vẫn tính một lượt. Tổng giới hạn của Bot là ${config.maxRepliesPerHourGlobal} lượt/giờ.`}>Số lượt trả lời/giờ mỗi hội thoại</span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  disabled={locked}
                  value={maxHourDraft}
                  onChange={(e) => setMaxHourDraft(e.currentTarget.value)}
                  onBlur={() =>
                    commitNumberField("maxRepliesPerHourPerThread", maxHourDraft, 1, 120, 20, setMaxHourDraft)
                  }
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums disabled:opacity-55"
                  style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                />
              </label>

              <label className="space-y-1">
                <span style={{ color: "var(--text-secondary)" }}>Khoảng cách giữa các lượt trả lời (giây)</span>
                <input
                  type="number"
                  min={2}
                  max={300}
                  disabled={locked}
                  value={minIntervalDraft}
                  onChange={(e) => setMinIntervalDraft(e.currentTarget.value)}
                  onBlur={() =>
                    commitNumberField("minIntervalSecsPerThread", minIntervalDraft, 2, 300, 8, setMinIntervalDraft)
                  }
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums disabled:opacity-55"
                  style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                />
              </label>
            </div>

            {takeoverError && (
              <p role="alert" className="text-xs" style={{ color: "var(--danger-text)" }}>
                {takeoverError}
              </p>
            )}

            {status.pausedThreads.length > 0 && (
              <div className="space-y-1.5 rounded-xl p-2.5 text-xs" style={{ background: "var(--bg-sidebar)" }}>
                <div className="font-medium" style={{ color: "var(--text-secondary)" }}>
                  Hội thoại đang tạm nghỉ (chủ nhân vừa nhắn tay):
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {status.pausedThreads.map((p) => {
                    const label = resolvePausedThreadLabel(p.threadId, config.threadRules, knownThreads);
                    return (
                      <button
                        key={p.threadId}
                        type="button"
                        onClick={async () => {
                          setTakeoverError("");
                          try {
                            await onClearTakeover(p.threadId);
                          } catch (err) {
                            setTakeoverError(String(err));
                          }
                        }}
                        className="rounded-full px-2.5 py-0.5 text-[11px]"
                        style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
                        title="Bấm để cho Bot hoạt động lại ngay"
                      >
                        {label} (còn {formatMinutesLeft(p.untilTs, Date.now())}p) · Bật lại ×
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
