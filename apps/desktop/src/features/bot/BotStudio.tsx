import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Brain,
  ClipboardList,
  Loader2,
  ShieldAlert,
  Sliders,
  Sparkles,
} from "lucide-react";
import {
  botIpc,
  type BotConfig,
  type BotStatusSnapshot,
} from "../../infrastructure/ipc/bot";
import type { ProfileRow } from "../../infrastructure/ipc/profiles";
import { botCanApprove } from "./domain/botHelpers";
import { BotMemoryTab } from "./components/BotMemoryTab";
import { BotOverviewTab } from "./components/BotOverviewTab";
import { BotQueueTab } from "./components/BotQueueTab";
import { BotRolesTab } from "./components/BotRolesTab";

type BotTabId = "overview" | "roles" | "memory" | "queue";

export function BotStudio({
  profiles,
  initialProfileKey,
  aiSettingsOpen,
  onOpenAiSettings,
  onBack,
}: {
  profiles: ProfileRow[];
  initialProfileKey?: string;
  aiSettingsOpen: boolean;
  onOpenAiSettings: () => void;
  onBack: () => void;
}) {
  const [status, setStatus] = useState<BotStatusSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<BotTabId>("overview");
  const [saving, setSaving] = useState(false);
  const [checkingAi, setCheckingAi] = useState(false);
  const saveAttempt = useRef(0);
  const [error, setError] = useState("");

  const latest = useRef(0);
  const selected = profiles.find((p) => p.key === status?.config.profileKey);
  const requested = profiles.find((p) => p.key === initialProfileKey);
  const available = Boolean(selected?.signedIn && (selected.active || selected.connected));
  const canApprove = botCanApprove(status?.config, selected);

  const reload = useCallback(async (preserveError = false) => {
    const request = ++latest.current;
    if (!botIpc.available()) return;
    try {
      const snap = await botIpc.getStatus();
      if (latest.current !== request) return;
      setStatus(snap);
      if (!preserveError) setError("");
    } catch (e) {
      if (latest.current === request) setError(String(e));
    }
  }, []);

  useEffect(() => {
    void reload(false);
    if (!botIpc.available()) return;
    let alive = true;
    const unsubs: Array<() => void> = [];
    void Promise.all([
      botIpc.onStatus(() => {
        if (alive) void reload(true);
      }),
      botIpc.onDraft(() => {
        if (alive) void reload(true);
      }),
      botIpc.onHandoff(() => {
        if (alive) void reload(true);
      }),
    ]).then((fns) => {
      if (!alive) fns.forEach((f) => f());
      else unsubs.push(...fns);
    });
    return () => {
      alive = false;
      ++latest.current;
      unsubs.forEach((f) => f());
    };
  }, [reload]);

  async function updateConfig(commit: () => Promise<BotConfig>, checking: boolean): Promise<boolean> {
    const attempt = ++saveAttempt.current;
    setCheckingAi(checking);
    setSaving(true);
    setError("");
    try {
      const saved = await commit();
      if (saveAttempt.current !== attempt) return false;
      ++latest.current;
      let needsFullReload = false;
      setStatus((prev) => {
        if (!prev || prev.config.profileKey !== saved.profileKey) {
          needsFullReload = true;
          return null;
        }
        const sourceChanged = prev.config.aiSourceKey !== saved.aiSourceKey;
        return {
          ...prev,
          restoreError: null,
          pendingDrafts: sourceChanged ? [] : prev.pendingDrafts,
          config: saved,
        };
      });
      if (needsFullReload) {
        await reload(false);
      }
      return true;
    } catch (e) {
      if (saveAttempt.current === attempt) setError(String(e));
      return false;
    } finally {
      if (saveAttempt.current === attempt) {
        setCheckingAi(false);
        setSaving(false);
      }
    }
  }

  async function handleSaveConfig(next: BotConfig): Promise<boolean> {
    if (checkingAi) return false;
    return updateConfig(() => botIpc.saveConfig(next), next.enabled && !status?.config.enabled);
  }

  async function handleEmergency(stopped: boolean): Promise<boolean> {
    return updateConfig(
      () => botIpc.emergencyStop(stopped),
      !stopped && Boolean(status?.config.enabled),
    );
  }

  const border = "1px solid var(--border-subtle)";
  const openHandoffs = status?.handoffs.filter((h) => !h.resolved).length ?? 0;
  const visibleDrafts =
    status?.pendingDrafts.filter((d) => d.profileKey === status.config.profileKey) ?? [];
  const queueBadge = visibleDrafts.length + openHandoffs;

  return (
    <div
      data-testid="bot-studio-panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-stage)", color: "var(--text-primary)" }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2.5">
                <Bot size={20} style={{ color: "var(--accent)" }} />
                <h1 className="text-lg font-bold tracking-tight">Trợ lý Bot</h1>
                {status?.config.enabled && !status.config.emergencyStopped && (
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-400">
                    {available
                      ? selected?.active
                        ? "Đã bật · Tài khoản chính"
                        : "Đã bật · Đã kết nối nền"
                      : "Đã bật · Chưa kết nối"}
                  </span>
                )}
                {status?.config.emergencyStopped && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-2.5 py-0.5 text-xs font-semibold text-red-400">
                    <ShieldAlert size={12} /> Đã dừng khẩn cấp
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                Gán 1 tài khoản phụ làm Bot đa vai trò: CSKH, bán hàng, tra cứu Internet, trợ lý kỹ thuật & tán gẫu có trí nhớ tách phạm vi.
              </p>
            </div>

            <button
              type="button"
              data-testid="bot-studio-back"
              onClick={onBack}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium"
              style={{ background: "var(--bg-surface)", color: "var(--text-primary)", border }}
            >
              <ArrowLeft size={14} /> Quay lại Quản lý tài khoản
            </button>
          </div>

          {status && (
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Tài khoản Bot hiện tại:{" "}
              <strong>{selected?.name || status.config.profileKey || "Chưa gán"}</strong>
              {requested && requested.key !== status.config.profileKey && (
                <button
                  type="button"
                  disabled={saving}
                  className="ml-3 underline disabled:opacity-45"
                  onClick={() =>
                    void handleSaveConfig({
                      ...status.config,
                      enabled: false,
                      profileKey: requested.key,
                      botName: requested.name || status.config.botName,
                    })
                  }
                >
                  Chuyển sang {requested.name || requested.key}
                  {status.config.enabled ? " và tắt Bot" : ""}
                </button>
              )}
            </div>
          )}

          {(error || status?.restoreError) && (
            <div
              role="alert"
              className="rounded-xl px-4 py-2.5 text-xs"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
                border: "1px solid rgba(239,68,68,0.3)",
              }}
            >
              {error || status?.restoreError}
            </div>
          )}

          {/* Tabs */}
          <div
            className="flex flex-wrap gap-1.5 border-b pb-3 text-xs"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            {[
              { id: "overview", label: "Tổng quan & Thử nghiệm", icon: Sliders, badge: 0 },
              {
                id: "roles",
                label: "Vai trò & Gán nhóm",
                icon: Sparkles,
                badge: status?.config.roles.length ?? 0,
              },
              {
                id: "memory",
                label: "Trí nhớ & Nạp từ nick chính",
                icon: Brain,
                badge:
                  (status?.memoryStats.contactCount ?? 0) +
                  (status?.memoryStats.topicCount ?? 0),
              },
              {
                id: "queue",
                label: "Chờ duyệt & Nhật ký",
                icon: ClipboardList,
                badge: queueBadge,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`bot-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id as BotTabId)}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 font-semibold transition"
                  style={
                    active
                      ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                      : { background: "var(--bg-surface)", color: "var(--text-secondary)", border }
                  }
                >
                  <Icon size={14} />
                  <span>{tab.label}</span>
                  {tab.badge > 0 && (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums"
                      style={{
                        background: active ? "rgba(0,0,0,0.22)" : "var(--accent-soft)",
                        color: active ? "#ffffff" : "var(--control-active-text)",
                      }}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {!status ? (
            <div
              className="flex items-center justify-center gap-2 py-12 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <Loader2 size={16} className="animate-spin" style={{ color: "var(--accent)" }} />
              <span>Đang tải cấu hình Trợ lý Bot...</span>
            </div>
          ) : activeTab === "overview" ? (
            <BotOverviewTab
              key={status.config.profileKey}
              aiSettingsOpen={aiSettingsOpen}
              onOpenAiSettings={onOpenAiSettings}
              config={status.config}
              status={status}
              profiles={profiles}
              saving={saving}
              onSaveConfig={handleSaveConfig}
              checkingAi={checkingAi}
              onToggleEmergency={handleEmergency}
              onClearTakeover={async (tid) => {
                await botIpc.clearHumanTakeover(tid);
                await reload(true);
              }}
            />
          ) : activeTab === "roles" ? (
            <BotRolesTab
              key={status.config.profileKey}
              config={status.config}
              saving={saving || checkingAi}
              onSaveConfig={handleSaveConfig}
            />
          ) : activeTab === "memory" ? (
            <BotMemoryTab
              key={status.config.profileKey}
              profileKey={status.config.profileKey}
              onMemoryChanged={() => void reload(true)}
            />
          ) : (
            <BotQueueTab
              key={status.config.profileKey}
              owner={selected?.name || status.config.profileKey}
              canApprove={canApprove && !saving}
              drafts={visibleDrafts}
              handoffs={status.handoffs}
              activity={status.recentActivity}
              onApproveDraft={async (id, text) => {
                await botIpc.approveDraft(id, text);
                await reload(true);
              }}
              onDismissDraft={async (id) => {
                await botIpc.dismissDraft(id);
                await reload(true);
              }}
              onResolveHandoff={async (id) => {
                await botIpc.resolveHandoff(id);
                await reload(true);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
