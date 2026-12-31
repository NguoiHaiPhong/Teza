import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Bot,
  GripVertical,
  Inbox,
  MessageSquare,
  Search,
  UserPlus,
  UsersRound,
  Wifi,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import {
  accountAccent,
  filterAccountCards,
  reorderAccountKeys,
} from "../../domain/parallel";
import { profilesIpc, type ProfileRow } from "../../infrastructure/ipc/profiles";
import { loadNotifyPrefs } from "../../utils/notifyPrefs";
import { AccountCard, type AccountStatusMeta } from "./AccountCard";
import { AccountConfirmModal, type AccountConfirmAction } from "./AccountConfirmModal";

export function AccountDashboard({
  profiles,
  unreadByKey,
  botAttentionCount = 0,
  onRefreshProfiles,
  onReorder,
  onOpenChat,
  onBackToInbox,
  onOpenMainWindow,
  onOpenBotStudio,
  initialAction,
  onConsumeInitialAction,
}: {
  profiles: ProfileRow[];
  unreadByKey: Map<string, number>;
  botAttentionCount?: number;
  onRefreshProfiles: () => Promise<void>;
  onReorder: (keys: string[]) => void;
  onOpenChat: (key: string) => void;
  onBackToInbox: () => void;
  onOpenMainWindow: () => void;
  onOpenBotStudio?: (profileKey?: string) => void;
  initialAction?: "add" | null;
  onConsumeInitialAction?: () => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [copiedUid, setCopiedUid] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<AccountConfirmAction | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);

  useEffect(() => {
    if (initialAction === "add") {
      setConfirmAction({ kind: "add" });
      onConsumeInitialAction?.();
    }
  }, [initialAction, onConsumeInitialAction]);

  useEffect(() => {
    if (!confirmAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!confirmBusy) {
          setConfirmAction(null);
          setError("");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmAction, confirmBusy]);

  const activeProfile = profiles.find((p) => p.active);
  const visibleProfiles = useMemo(() => filterAccountCards(profiles, search), [profiles, search]);

  const stats = useMemo(() => {
    let online = 0;
    let merged = 0;
    let unread = 0;
    for (const p of profiles) {
      const live = p.signedIn && (p.active || p.background);
      if (p.active || p.connected) online += 1;
      if (live && p.includeInMerged !== false) merged += 1;
      unread += unreadByKey.get(p.key) ?? 0;
    }
    return { total: profiles.length, online, merged, unread };
  }, [profiles, unreadByKey]);

  const colorByKey = useMemo(
    () => new Map(profiles.map((p, idx) => [p.key, accountAccent(idx)])),
    [profiles],
  );

  function displayName(row: ProfileRow) {
    return row.name || t(row.home ? "profilesMain" : "profilesByQr");
  }

  function statusMeta(row: ProfileRow): AccountStatusMeta {
    if (row.active) {
      return { label: t("parallelStatusPrimary"), bg: "rgba(34,197,94,0.14)", fg: "#4ade80", dot: "#22c55e", offline: false };
    }
    if (!row.signedIn) {
      return { label: t("parallelStatusSignedOut"), bg: "rgba(234,88,12,0.14)", fg: "#fb923c", dot: "#ea580c", offline: true };
    }
    if (!row.background) {
      return { label: t("parallelStatusBgOff"), bg: "rgba(148,163,184,0.14)", fg: "var(--text-secondary)", dot: "#94a3b8", offline: true };
    }
    if (row.connected) {
      return { label: t("parallelStatusBgOnline"), bg: "rgba(34,197,94,0.14)", fg: "#4ade80", dot: "#22c55e", offline: false };
    }
    return { label: t("parallelStatusBgConnecting"), bg: "rgba(245,158,11,0.14)", fg: "#fbbf24", dot: "#f59e0b", offline: false };
  }

  async function toggleBackground(row: ProfileRow, enabled: boolean) {
    if (!profilesIpc.available()) {
      setError(t("profilesDemo"));
      return;
    }
    setBusyKey(`bg:${row.key}`);
    setError("");
    try {
      await profilesIpc.background(enabled, row.key);
      await onRefreshProfiles();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleMerged(row: ProfileRow, includeInMerged: boolean) {
    if (!profilesIpc.available()) {
      setError(t("profilesDemo"));
      return;
    }
    setBusyKey(`merge:${row.key}`);
    setError("");
    try {
      await profilesIpc.updateMeta(row.key, { includeInMerged });
      await onRefreshProfiles();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function saveLabel(row: ProfileRow) {
    if (!profilesIpc.available()) {
      setEditingKey(null);
      return;
    }
    setBusyKey(`label:${row.key}`);
    setError("");
    try {
      await profilesIpc.updateMeta(row.key, { label: labelDraft.trim() });
      await onRefreshProfiles();
      setEditingKey(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyKey(null);
    }
  }

  async function executeConfirm() {
    if (!confirmAction || confirmBusy) return;
    if (!profilesIpc.available()) {
      setError(t("profilesDemo"));
      return;
    }
    setConfirmBusy(true);
    setError("");
    try {
      if (confirmAction.kind === "forget") {
        await profilesIpc.forget(confirmAction.row.key);
        await onRefreshProfiles();
        setConfirmAction(null);
        setConfirmBusy(false);
        return;
      }
      const prefs = loadNotifyPrefs();
      await profilesIpc.activate(confirmAction.kind === "add" ? null : confirmAction.row.key, {
        direct: prefs.enabled && prefs.notifyDirect,
        group: prefs.enabled && prefs.notifyGroup,
      });
    } catch (e) {
      setError(String(e));
      setConfirmBusy(false);
    }
  }

  function handleDrop(targetKey: string) {
    if (dragIdx === null || search.trim()) {
      setDragIdx(null);
      setOverIdx(null);
      return;
    }
    const targetIndex = profiles.findIndex((p) => p.key === targetKey);
    if (targetIndex >= 0 && targetIndex !== dragIdx) {
      onReorder(reorderAccountKeys(profiles.map((p) => p.key), dragIdx, targetIndex));
    }
    setDragIdx(null);
    setOverIdx(null);
  }

  const border = "1px solid var(--border-subtle)";

  return (
    <div
      data-testid="parallel-account-dashboard"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-stage)" }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <h1 className="text-lg font-bold tracking-tight" style={{ color: "var(--text-primary)" }}>
                  {t("parallelDashboardTitle")}
                </h1>
                <span
                  className="rounded-full px-2.5 py-0.5 text-xs font-semibold"
                  style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
                >
                  {profiles.length} {t("parallelAccountCount")}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {t("parallelDashboardSubtitle")}
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {onOpenBotStudio && (
                <button
                  type="button"
                  data-testid="dashboard-open-bot-studio"
                  onClick={() => onOpenBotStudio()}
                  className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition"
                  style={{ background: "var(--accent-soft)", color: "var(--control-active-text)", border }}
                >
                  <Bot size={14} />
                  <span>Trợ lý Bot AI</span>
                  {botAttentionCount > 0 && (
                    <span className="rounded-full bg-orange-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums">
                      {botAttentionCount > 99 ? "99+" : botAttentionCount}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                data-testid="dashboard-back-inbox"
                onClick={onBackToInbox}
                className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)", border }}
              >
                <ArrowLeft size={14} />
                <span>{t("parallelBackToInbox")}</span>
              </button>
              <button
                type="button"
                data-testid="dashboard-add-account"
                onClick={() => {
                  setError("");
                  setConfirmAction({ kind: "add" });
                }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition hover:brightness-110"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                <UserPlus size={14} />
                <span>{t("profilesNew")}</span>
              </button>
            </div>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { icon: UsersRound, label: t("parallelStatAccounts"), value: stats.total, color: "var(--accent)" },
              { icon: Wifi, label: t("parallelStatOnline"), value: stats.online, color: "#22c55e" },
              { icon: Inbox, label: t("parallelStatMerged"), value: stats.merged, color: "#38bdf8" },
              {
                icon: MessageSquare,
                label: t("parallelStatUnread"),
                value: stats.unread,
                color: stats.unread > 0 ? "#ef4444" : "var(--text-secondary)",
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className="flex items-center gap-3 rounded-2xl px-4 py-3"
                  style={{ background: "var(--bg-surface)", border }}
                >
                  <span
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-xl"
                    style={{ background: "var(--bg-sidebar)", color: item.color }}
                  >
                    <Icon size={17} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-lg font-bold leading-tight tabular-nums" style={{ color: "var(--text-primary)" }}>
                      {item.value}
                    </div>
                    <div className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {item.label}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Search & drag hint bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
              <GripVertical size={14} className="opacity-70" />
              <span>{t("parallelDragHint")}</span>
            </div>

            <div className="relative w-full sm:w-72">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: "var(--text-secondary)" }}
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
                placeholder={t("parallelSearchAccounts")}
                aria-label={t("parallelSearchAccounts")}
                className="w-full rounded-xl py-2 pl-9 pr-8 text-xs outline-none transition"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label={t("parallelClearSearch")}
                  className="hover-menu absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg p-1"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl px-4 py-2.5 text-xs"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
                border: "1px solid rgba(239,68,68,0.3)",
              }}
            >
              <span>{error}</span>
              <button type="button" onClick={() => setError("")} aria-label={t("close")}>
                <X size={14} />
              </button>
            </div>
          )}

          {/* Account Cards Grid */}
          {visibleProfiles.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center rounded-2xl py-12 text-xs"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}
            >
              {t("parallelNoAccountMatch")}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
              {visibleProfiles.map((row) => {
                const fullIndex = profiles.findIndex((p) => p.key === row.key);
                const draggable = !search.trim() && profiles.length > 1;
                return (
                  <AccountCard
                    key={row.key}
                    row={row}
                    name={displayName(row)}
                    accent={colorByKey.get(row.key) ?? accountAccent(0)}
                    status={statusMeta(row)}
                    unread={unreadByKey.get(row.key) ?? 0}
                    draggable={draggable}
                    isDragging={dragIdx === fullIndex}
                    isDropTarget={
                      !search.trim() &&
                      overIdx === fullIndex &&
                      dragIdx !== null &&
                      dragIdx !== fullIndex
                    }
                    isEditingLabel={editingKey === row.key}
                    labelDraft={labelDraft}
                    copiedUid={copiedUid === row.key}
                    busyKey={busyKey}
                    onDragStart={(e) => {
                      if (!draggable || editingKey === row.key) return;
                      setDragIdx(fullIndex);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      if (search.trim()) return;
                      e.preventDefault();
                      if (overIdx !== fullIndex) setOverIdx(fullIndex);
                    }}
                    onDragLeave={() => {
                      if (overIdx === fullIndex) setOverIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDrop(row.key);
                    }}
                    onDragEnd={() => {
                      setDragIdx(null);
                      setOverIdx(null);
                    }}
                    onCopyUid={() => {
                      void navigator.clipboard?.writeText(row.uid);
                      setCopiedUid(row.key);
                      window.setTimeout(() => setCopiedUid((c) => (c === row.key ? null : c)), 1500);
                    }}
                    onStartEditLabel={() => {
                      setEditingKey(row.key);
                      setLabelDraft(row.label || "");
                    }}
                    onChangeLabelDraft={setLabelDraft}
                    onSaveLabel={() => void saveLabel(row)}
                    onCancelEditLabel={() => setEditingKey(null)}
                    onToggleBackground={(next) => void toggleBackground(row, next)}
                    onToggleMerged={(next) => void toggleMerged(row, next)}
                    onOpenChat={() => onOpenChat(row.key)}
                    onOpenMainWindow={onOpenMainWindow}
                    onOpenBotStudio={onOpenBotStudio ? () => onOpenBotStudio(row.key) : undefined}
                    onRequestSwitch={() => {
                      setError("");
                      setConfirmAction({ kind: "switch", row });
                    }}
                    onRequestForget={() => {
                      setError("");
                      setConfirmAction({ kind: "forget", row });
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>

      {confirmAction && (
        <AccountConfirmModal
          action={confirmAction}
          busy={confirmBusy}
          activeBackground={Boolean(activeProfile?.background)}
          displayName={displayName}
          onCancel={() => {
            setConfirmAction(null);
            setError("");
          }}
          onConfirm={() => void executeConfirm()}
        />
      )}
    </div>
  );
}
