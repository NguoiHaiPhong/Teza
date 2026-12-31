import { useState } from "react";
import { BotAiSource, useBotAiService } from "./BotAiSource";
import {
  Bot,
  Loader2,
  Play,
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

export function BotOverviewTab({
  config,
  status,
  profiles,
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
  config: BotConfig;
  status: BotStatusSnapshot;
  profiles: ProfileRow[];
  saving: boolean;
  checkingAi: boolean;
  onSaveConfig: (next: BotConfig) => Promise<void>;
  onToggleEmergency: (stopped: boolean) => Promise<void>;
  onClearTakeover: (threadId: string) => Promise<void>;
}) {
  const [simRoleId, setSimRoleId] = useState(config.roles[0]?.id || "sales_cskh");
  const [simSender, setSimSender] = useState("Khách hàng A");
  const [simMessage, setSimMessage] = useState("");
  const [simIsGroup, setSimIsGroup] = useState(false);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState("");
  const [simResult, setSimResult] = useState<BotSimulateResult | null>(null);

  const border = "1px solid var(--border-subtle)";
  const aiService = useBotAiService(config, aiSettingsOpen);
  const selectedProfile = profiles.find((p) => p.key === config.profileKey);
  const primaryProfile = profiles.find((p) => p.active);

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

  return (
    <div className="space-y-5">
      {/* Master activation & assigned profile card */}
      <div
        className="rounded-2xl p-4 space-y-4"
        style={{ background: "var(--bg-surface)", border }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span
              className="grid h-10 w-10 place-items-center rounded-xl"
              style={{
                background: config.enabled && !config.emergencyStopped
                  ? "rgba(34,197,94,0.16)"
                  : "var(--bg-sidebar)",
                color: config.enabled && !config.emergencyStopped ? "#22c55e" : "var(--text-secondary)",
              }}
            >
              <Bot size={20} />
            </span>
            <div>
              <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                Tài khoản Bot
              </h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Bot có thể gửi ngữ cảnh hội thoại, tài liệu và chữ đọc từ ảnh đến dịch vụ AI đã chọn, kể cả ở chế độ chờ duyệt.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="bot-master-toggle"
              disabled={saving || !config.profileKey || (!config.enabled && (config.emergencyStopped || !aiService || !!aiService.error))}
              onClick={() => void onSaveConfig({ ...config, enabled: !config.enabled })}
              className="rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-45"
              style={{
                background: config.enabled ? "#22c55e" : "var(--accent)",
                color: config.enabled ? "#ffffff" : "var(--text-on-accent)",
              }}
            >
              {checkingAi ? "Đang kiểm tra AI…" : config.enabled ? "Đang bật Bot · Tắt" : "Kiểm tra AI và bật Bot"}
            </button>

            <button
              type="button"
              data-testid="bot-emergency-stop"
              disabled={saving && !checkingAi}
              onClick={() => void onToggleEmergency(checkingAi || !config.emergencyStopped)}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition"
              style={
                config.emergencyStopped
                  ? { background: "#dc2626", color: "#ffffff" }
                  : { background: "var(--danger-bg)", color: "var(--danger-text)", border: "1px solid rgba(239,68,68,0.35)" }
              }
            >
              <ShieldAlert size={14} />
              <span>{checkingAi ? "Hủy kiểm tra và dừng" : config.emergencyStopped ? "Đang dừng khẩn · Tiếp tục" : "Dừng khẩn cấp"}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="space-y-1.5 text-xs">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
              Tài khoản được gán làm Bot (khuyến nghị chọn tài khoản phụ)
            </span>
            <select
              data-testid="bot-profile-select"
              value={config.profileKey}
              disabled={saving}
              onChange={(e) => {
                const key = e.currentTarget.value;
                const row = profiles.find((p) => p.key === key);
                void onSaveConfig({
                  ...config,
                  profileKey: key,
                  botName: row?.name || config.botName,
                });
              }}
              className="w-full rounded-xl px-3 py-2 text-xs outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            >
              <option value="">— Chọn tài khoản chạy Bot —</option>
              {profiles.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name || p.key} {p.active ? "(Nick chính)" : p.connected ? "(Nền · Trực tuyến)" : "(Nền · Chưa kết nối)"}
                </option>
              ))}
            </select>
            {selectedProfile && selectedProfile.key === primaryProfile?.key && (
              <p className="text-[11px]" style={{ color: "#f59e0b" }}>
                Lưu ý: Đang chọn tài khoản chính. Nên chọn tài khoản phụ chuyên dụng để tránh rủi ro hạn chế tài khoản cá nhân.
              </p>
            )}
            {selectedProfile && !selectedProfile.active && !selectedProfile.background && (
              <p className="text-[11px]" style={{ color: "#f59e0b" }}>
                Hãy bật công tắc "Duy trì kết nối nền" cho tài khoản này ở trang Quản lý đa tài khoản để Bot nhận tin 24/7.
              </p>
            )}
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
              Tên xưng hô / nhận diện @mention của Bot
            </span>
            <input
              type="text"
              value={config.botName}
              onChange={(e) => void onSaveConfig({ ...config, botName: e.currentTarget.value })}
              placeholder="VD: Long Vũ, Trợ lý Shop..."
              className="w-full rounded-xl px-3 py-2 text-xs outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </label>
        </div>
        <BotAiSource config={config} service={aiService} profiles={profiles} saving={saving}
          onSaveConfig={onSaveConfig} onOpenAiSettings={onOpenAiSettings} />
        {config.profileKey && (
          <p role="status" className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {checkingAi ? "Đang chờ phản hồi từ AI. Bot chưa gửi tin nhắn." :
              "Khi bật hoặc tiếp tục, Teza gửi một yêu cầu thử cho mỗi mô hình được chọn. Kiểm tra dùng hạn mức AI và không gửi nội dung hội thoại."}
          </p>
        )}
      </div>

      {/* Default routing & Safety Guardrails */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl p-4 space-y-3" style={{ background: "var(--bg-surface)", border }}>
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
            <Sparkles size={14} style={{ color: "var(--accent)" }} />
            Chế độ trả lời và mô hình AI
          </h3>

          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Tin nhắn riêng (DM)</span>
              <select
                value={config.defaultDmEnabled ? config.defaultDmMode : "off"}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  if (v === "off") void onSaveConfig({ ...config, defaultDmEnabled: false });
                  else void onSaveConfig({ ...config, defaultDmEnabled: true, defaultDmMode: v as "auto" | "copilot" });
                }}
                className="w-full rounded-xl px-2.5 py-2 outline-none"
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
                value={config.defaultDmRoleId}
                onChange={(e) => void onSaveConfig({ ...config, defaultDmRoleId: e.currentTarget.value })}
                className="w-full rounded-xl px-2.5 py-2 outline-none"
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
                value={config.defaultGroupTrigger}
                onChange={(e) =>
                  void onSaveConfig({
                    ...config,
                    defaultGroupTrigger: e.currentTarget.value as BotConfig["defaultGroupTrigger"],
                  })
                }
                className="w-full rounded-xl px-2.5 py-2 outline-none"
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
                value={config.defaultGroupMode}
                onChange={(e) =>
                  void onSaveConfig({ ...config, defaultGroupMode: e.currentTarget.value as "auto" | "copilot" })
                }
                className="w-full rounded-xl px-2.5 py-2 outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              >
                <option value="copilot">Chờ duyệt (Co-pilot)</option>
                <option value="auto">Tự động trả lời</option>
              </select>
            </label>

            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Model nhanh (tán gẫu/nhẹ)</span>
              <input
                type="text"
                disabled={config.enabled || checkingAi}
                value={config.fastModel}
                onChange={(e) => void onSaveConfig({ ...config, fastModel: e.currentTarget.value })}
                placeholder="Dùng mô hình mặc định"
                className="w-full rounded-xl px-2.5 py-2 outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>

            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Model sâu (CSKH/Kỹ thuật/Web)</span>
              <input
                type="text"
                disabled={config.enabled || checkingAi}
                value={config.smartModel}
                onChange={(e) => void onSaveConfig({ ...config, smartModel: e.currentTarget.value })}
                placeholder="Dùng mô hình mặc định"
                className="w-full rounded-xl px-2.5 py-2 outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>
          </div>
        </div>

        <div className="rounded-2xl p-4 space-y-3" style={{ background: "var(--bg-surface)", border }}>
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
            <ShieldCheck size={14} style={{ color: "#22c55e" }} />
            Hạn mức gửi và quyền tra cứu
          </h3>

          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={config.webSearchEnabled} disabled={saving}
              onChange={e => void onSaveConfig({ ...config, webSearchEnabled: e.currentTarget.checked })} />
            <span>Cho phép các vai trò đã chọn tra cứu trên DuckDuckGo, kể cả khi chờ duyệt.
              Bot chỉ gửi từ khóa công khai có sẵn về thời tiết, giá cả, thể thao, tin tức và luật.
              Nội dung tin nhắn và chữ đọc từ ảnh không được gửi tới công cụ tìm kiếm.</span>
          </label>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Gom tin liên tiếp (giây)</span>
              <input
                type="number"
                min={1}
                max={30}
                value={config.debounceSecs}
                onChange={(e) =>
                  void onSaveConfig({ ...config, debounceSecs: Number(e.currentTarget.value) || 4 })
                }
                className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>

            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Tự im khi chủ chat tay (phút)</span>
              <input
                type="number"
                min={1}
                max={240}
                value={config.humanTakeoverMins}
                onChange={(e) =>
                  void onSaveConfig({ ...config, humanTakeoverMins: Number(e.currentTarget.value) || 20 })
                }
                className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>

            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Giới hạn tin/giờ mỗi nhóm</span>
              <input
                type="number"
                min={1}
                max={120}
                value={config.maxRepliesPerHourPerThread}
                onChange={(e) =>
                  void onSaveConfig({
                    ...config,
                    maxRepliesPerHourPerThread: Number(e.currentTarget.value) || 20,
                  })
                }
                className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>

            <label className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Khoảng cách tối thiểu (giây)</span>
              <input
                type="number"
                min={2}
                max={300}
                value={config.minIntervalSecsPerThread}
                onChange={(e) =>
                  void onSaveConfig({
                    ...config,
                    minIntervalSecsPerThread: Number(e.currentTarget.value) || 8,
                  })
                }
                className="w-full rounded-xl px-2.5 py-2 outline-none tabular-nums"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>
          </div>

          {status.pausedThreads.length > 0 && (
            <div className="rounded-xl p-2.5 text-xs space-y-1.5" style={{ background: "var(--bg-sidebar)" }}>
              <div className="font-medium" style={{ color: "var(--text-secondary)" }}>
                Hội thoại đang tạm nghỉ (Human Takeover):
              </div>
              <div className="flex flex-wrap gap-1.5">
                {status.pausedThreads.map((p) => (
                  <button
                    key={p.threadId}
                    type="button"
                    onClick={() => void onClearTakeover(p.threadId)}
                    className="rounded-full px-2.5 py-0.5 text-[11px]"
                    style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
                    title="Bấm để cho Bot hoạt động lại ngay"
                  >
                    {p.threadId} · Bật lại ×
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Interactive Dry-Run Simulator (never sends to Zalo!) */}
      <div className="rounded-2xl p-4 space-y-3" style={{ background: "var(--bg-surface)", border }}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
              <Play size={13} style={{ color: "var(--accent)" }} />
              Thử nghiệm phản hồi Bot ngay (mô phỏng an toàn, không gửi thật)
            </h3>
            <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
              Mô phỏng có thể gọi AI và tra cứu web nếu được phép. Không gửi tin đến Zalo.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-xs">
          <select
            data-testid="bot-sim-role"
            value={simRoleId}
            onChange={(e) => setSimRoleId(e.currentTarget.value)}
            className="rounded-xl px-3 py-2 outline-none"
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
            placeholder="Tên người hỏi..."
            className="rounded-xl px-3 py-2 outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
          <label className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: "var(--bg-sidebar)", border }}>
            <input
              type="checkbox"
              checked={simIsGroup}
              onChange={(e) => setSimIsGroup(e.currentTarget.checked)}
            />
            <span>Giả lập trong nhóm chat</span>
          </label>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            data-testid="bot-sim-input"
            value={simMessage}
            onChange={(e) => setSimMessage(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSim();
            }}
            placeholder="Nhập thử câu hỏi (VD: Giá vàng hôm nay thế nào? / Chính sách bảo hành ra sao?)"
            className="min-w-0 flex-1 rounded-xl px-3 py-2 text-xs outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
          <button
            type="button"
            data-testid="bot-sim-run"
            disabled={simBusy || !simMessage.trim()}
            onClick={() => void runSim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-45"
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
            className="rounded-xl p-3 space-y-2 text-xs"
            style={{ background: "var(--bg-sidebar)", border }}
          >
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="rounded-full px-2 py-0.5 font-semibold" style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}>
                Hành động: {simResult.action}
              </span>
              {simResult.usedWebSearch && (
                <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium" style={{ background: "rgba(16,185,129,0.16)", color: "#34d399" }}>
                  <Wifi size={11} /> Tra cứu Internet ({simResult.webSources.length})
                </span>
              )}
              {simResult.knowledgeSources.length > 0 && (
                <span className="rounded-full px-2 py-0.5 font-medium" style={{ background: "rgba(168,85,247,0.16)", color: "#c084fc" }}>
                  Kho tài liệu: {simResult.knowledgeSources.join(", ")}
                </span>
              )}
              <span style={{ color: "var(--text-secondary)" }}>
                Model: {simResult.modelUsed || "default"} · {simResult.latencyMs} ms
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
    </div>
  );
}
