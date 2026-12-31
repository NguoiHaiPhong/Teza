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

export type BotTabId = "overview" | "roles" | "memory" | "queue";

export function BotStudio({
  profiles,
  initialProfileKey,
  initialTab,
  knownThreadsByProfile,
  aiSettingsOpen,
  onOpenAiSettings,
  onOpenThread,
  onBack,
}: {
  profiles: ProfileRow[];
  initialProfileKey?: string;
  initialTab?: BotTabId;
  knownThreadsByProfile?: Record<string, ReadonlyArray<{ id: string; title: string }>>;
  aiSettingsOpen: boolean;
  onOpenAiSettings: () => void;
  onOpenThread?: (profileKey: string, threadId: string) => void;
  onBack: () => void;
}) {
  const [status, setStatus] = useState<BotStatusSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<BotTabId>(initialTab ?? "overview");
  const [visitedTabs, setVisitedTabs] = useState<Set<BotTabId>>(
    () => new Set<BotTabId>([initialTab ?? "overview"]),
  );
  const [saving, setSaving] = useState(false);
  const [checkingAi, setCheckingAi] = useState(false);
  const saveAttempt = useRef(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!initialTab) return;
    setActiveTab(initialTab);
    setVisitedTabs((prev) => (prev.has(initialTab) ? prev : new Set([...prev, initialTab])));
  }, [initialTab]);

  function selectTab(next: BotTabId) {
    setActiveTab(next);
    setVisitedTabs((prev) => (prev.has(next) ? prev : new Set([...prev, next])));
  }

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
  const knownThreads = status?.config.profileKey
    ? (knownThreadsByProfile?.[status.config.profileKey] ?? [])
    : [];

  return (
    <div
      data-testid="bot-studio-panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-stage)", color: "var(--text-primary)" }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto max-w-6xl space-y-4">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Bot size={19} style={{ color: "var(--accent)" }} />
                <h1 className="text-base font-bold tracking-tight">Trợ lý Bot</h1>
                {status && (
                  <span
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}
                  >
                    Tài khoản: <strong style={{ color: "var(--text-primary)" }}>{selected?.name || status.config.profileKey || "Chưa gán"}</strong>
                  </span>
                )}
                {status?.config.enabled && !status.config.emergencyStopped && (
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-400">
                    {available
                      ? selected?.active
                        ? "Đang bật · Nick chính"
                        : "Đang bật · Kết nối nền"
                      : "Đang bật · Chưa kết nối"}
                  </span>
                )}
                {status?.config.emergencyStopped && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-red-400">
                    <ShieldAlert size={11} /> Đã dừng khẩn cấp
                  </span>
                )}
              </div>
              {status && requested && requested.key !== status.config.profileKey && (
                <div className="mt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                  <button
                    type="button"
                    disabled={saving}
                    className="underline disabled:opacity-45"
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
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="bot-studio-back"
              onClick={onBack}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
              style={{ background: "var(--bg-surface)", color: "var(--text-primary)", border }}
            >
              <ArrowLeft size={14} /> Quay lại Quản lý tài khoản
            </button>
          </div>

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
            className="flex flex-wrap gap-1.5 border-b pb-2.5 text-xs"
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
                  onClick={() => selectTab(tab.id as BotTabId)}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-semibold transition"
                  style={
                    active
                      ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                      : { background: "var(--bg-surface)", color: "var(--text-secondary)", border }
                  }
                >
                  <Icon size={13} />
                  <span>{tab.label}</span>
                  {tab.badge > 0 && (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums"
                      style={{
                        background:
                          tab.id === "queue" && !active
                            ? "rgba(249,115,22,0.2)"
                            : active
                              ? "rgba(0,0,0,0.22)"
                              : "var(--accent-soft)",
                        color:
                          tab.id === "queue" && !active
                            ? "#fb923c"
                            : active
                              ? "#ffffff"
                              : "var(--control-active-text)",
                      }}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Keep visited tabs mounted per profileKey so in-progress draft edits & seed checkboxes survive tab switching */}
          {!status ? (
            <div
              className="flex items-center justify-center gap-2 py-12 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <Loader2 size={16} className="animate-spin" style={{ color: "var(--accent)" }} />
              <span>Đang tải cấu hình Trợ lý Bot...</span>
            </div>
          ) : (
            <div key={status.config.profileKey}>
              {visitedTabs.has("overview") && (
                <div className={activeTab === "overview" ? "block" : "hidden"}>
                  <BotOverviewTab
                    aiSettingsOpen={aiSettingsOpen}
                    onOpenAiSettings={onOpenAiSettings}
                    knownThreads={knownThreads}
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
                </div>
              )}

              {visitedTabs.has("roles") && (
                <div className={activeTab === "roles" ? "block" : "hidden"}>
                  <BotRolesTab
                    config={status.config}
                    saving={saving || checkingAi}
                    onSaveConfig={handleSaveConfig}
                  />
                </div>
              )}

              {visitedTabs.has("memory") && (
                <div className={activeTab === "memory" ? "block" : "hidden"}>
                  <BotMemoryTab
                    profileKey={status.config.profileKey}
                    onMemoryChanged={() => void reload(true)}
                  />
                </div>
              )}

              {visitedTabs.has("queue") && (
                <div className={activeTab === "queue" ? "block" : "hidden"}>
                  <BotQueueTab
                    owner={selected?.name || status.config.profileKey}
                    profileKey={status.config.profileKey}
                    canApprove={canApprove && !saving}
                    drafts={visibleDrafts}
                    handoffs={status.handoffs}
                    activity={status.recentActivity}
                    onOpenThread={onOpenThread}
                    onApproveDraft={async (id, text) => {
                      try {
                        await botIpc.approveDraft(id, text);
                      } finally {
                        await reload(true);
                      }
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
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
