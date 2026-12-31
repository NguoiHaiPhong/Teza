import { useEffect, useMemo, useState } from "react";
import { Bot, Inbox, LayoutGrid, Plus, PowerOff } from "lucide-react";
import { useI18n } from "../i18n";
import {
  accountAccent,
  reorderAccountKeys,
  selectMergedAccountKeys,
  type Snapshot,
} from "../domain/parallel";
import { unified } from "../domain/merged";
import type { ProfileRow } from "../infrastructure/ipc/profiles";

function MiniAccountAvatar({
  avatar,
  name,
  color,
  offline,
  statusColor,
}: {
  avatar: string;
  name: string;
  color: string;
  offline: boolean;
  statusColor: string;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [avatar]);
  const initial = Array.from((name || "?").trim())[0]?.toUpperCase() || "?";

  return (
    <span
      className="relative inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[9.5px] font-bold"
      style={{
        background: color,
        color: "#ffffff",
        filter: offline ? "grayscale(0.75)" : undefined,
        opacity: offline ? 0.72 : 1,
      }}
    >
      {avatar && !broken ? (
        <img
          src={avatar}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="h-full w-full rounded-full object-cover"
          onError={() => setBroken(true)}
        />
      ) : (
        <span>{initial}</span>
      )}
      {offline ? (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 grid h-2.5 w-2.5 place-items-center rounded-full"
          style={{
            background: "#ea580c",
            color: "#ffffff",
            boxShadow: "0 0 0 1.5px var(--bg-rail)",
          }}
        >
          <PowerOff size={6} />
        </span>
      ) : (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full"
          style={{ background: statusColor, boxShadow: "0 0 0 1.5px var(--bg-rail)" }}
        />
      )}
    </span>
  );
}

export interface TitlebarAccountTabsProps {
  profiles: ProfileRow[];
  snapshots: Record<string, Snapshot | null>;
  externalUnreadByKey?: Record<string, number>;
  primaryUnreadCount: number;
  parallelOpen: boolean;
  dashboardOpen: boolean;
  activeParallelTab: string;
  botBadge?: {
    botEnabled: boolean;
    emergencyStopped: boolean;
    totalAttention: number;
    pendingDrafts: number;
    openHandoffs: number;
  };
  onOpenBotStudio?: (tab?: "overview" | "queue") => void;
  onSelectPrimary: () => void;
  onSelectUnified: () => void;
  onSelectAccount: (key: string) => void;
  onToggleDashboard: () => void;
  onAddAccount: () => void;
  onReorderAccounts: (keys: string[]) => void;
}

export function TitlebarAccountTabs({
  profiles,
  snapshots,
  externalUnreadByKey,
  primaryUnreadCount,
  parallelOpen,
  dashboardOpen,
  activeParallelTab,
  botBadge,
  onOpenBotStudio,
  onSelectPrimary,
  onSelectUnified,
  onSelectAccount,
  onToggleDashboard,
  onAddAccount,
  onReorderAccounts,
}: TitlebarAccountTabsProps) {
  const { t } = useI18n();
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);

  const unreadByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of profiles) {
      const snap = snapshots[p.key];
      const snapCount = snap
        ? snap.rows.reduce((sum, r) => sum + (r.muted ? 0 : r.unread), 0)
        : (externalUnreadByKey?.[p.key] ?? 0);
      map.set(p.key, p.active ? (snap ? snapCount : primaryUnreadCount) : snapCount);
    }
    return map;
  }, [profiles, snapshots, externalUnreadByKey, primaryUnreadCount]);

  const mergedKeys = useMemo(() => {
    const live = profiles.filter((p) => p.active || (p.background && p.signedIn));
    return selectMergedAccountKeys(live);
  }, [profiles]);

  const totalUnreadMerged = useMemo(() => {
    let total = 0;
    for (const k of mergedKeys) total += unreadByKey.get(k) ?? 0;
    return total;
  }, [mergedKeys, unreadByKey]);

  const unifiedActive = parallelOpen && !dashboardOpen && activeParallelTab === unified;

  function displayName(row: ProfileRow): string {
    return row.label?.trim() || row.name || t(row.home ? "profilesMain" : "profilesByQr");
  }

  function statusInfo(row: ProfileRow): { label: string; color: string; offline: boolean } {
    if (row.active) return { label: t("parallelStatusPrimary"), color: "#22c55e", offline: false };
    if (!row.signedIn) return { label: t("parallelStatusSignedOut"), color: "#ea580c", offline: true };
    if (!row.background) return { label: t("parallelStatusBgOff"), color: "#ea580c", offline: true };
    if (row.connected) return { label: t("parallelStatusBgOnline"), color: "#22c55e", offline: false };
    return { label: t("parallelStatusBgConnecting"), color: "#f59e0b", offline: false };
  }

  function handleDrop(targetIndex: number) {
    if (dragIdx !== null && dragIdx !== targetIndex) {
      onReorderAccounts(
        reorderAccountKeys(
          profiles.map((p) => p.key),
          dragIdx,
          targetIndex,
        ),
      );
    }
    setDragIdx(null);
    setOverIdx(null);
  }

  return (
    <div className="flex h-full min-w-0 items-center gap-1 overflow-x-auto py-1 pr-2 scrollbar-none">
      <button
        type="button"
        data-testid="parallel-merged"
        aria-pressed={unifiedActive}
        onClick={onSelectUnified}
        title={t("parallelAll")}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-semibold transition"
        style={
          unifiedActive
            ? {
                background: "var(--accent-soft)",
                color: "var(--control-active-text)",
                border: "1px solid var(--accent)",
              }
            : {
                background: "transparent",
                color: "var(--text-secondary)",
                border: "1px solid transparent",
              }
        }
      >
        <Inbox size={13} className="shrink-0" />
        <span>{t("parallelAll")}</span>
        {totalUnreadMerged > 0 && (
          <span
            className="rounded-full px-1.5 py-0.5 text-[9.5px] font-bold leading-none tabular-nums"
            style={{
              background: unifiedActive ? "var(--accent)" : "rgba(239,68,68,0.88)",
              color: unifiedActive ? "var(--text-on-accent)" : "#ffffff",
            }}
          >
            {totalUnreadMerged > 99 ? "99+" : totalUnreadMerged}
          </span>
        )}
      </button>

      <div
        aria-hidden="true"
        className="mx-0.5 h-3.5 w-px shrink-0 opacity-60"
        style={{ background: "var(--border-subtle)" }}
      />

      {profiles.map((row, idx) => {
        const accent = accountAccent(idx);
        const status = statusInfo(row);
        const unread = unreadByKey.get(row.key) ?? 0;
        const isLive = row.signedIn && (row.active || row.background);
        const isActiveTab = row.active
          ? !parallelOpen || (!dashboardOpen && activeParallelTab === row.key)
          : parallelOpen && !dashboardOpen && activeParallelTab === row.key;
        const isDropTarget = overIdx === idx && dragIdx !== null && dragIdx !== idx;
        const label = displayName(row);
        const tooltip = [
          row.name || label,
          row.label ? `[${row.label}]` : "",
          status.label,
          row.uid ? `UID: ${row.uid}` : "",
        ]
          .filter(Boolean)
          .join(" · ");

        return (
          <button
            key={row.key}
            type="button"
            draggable={profiles.length > 1}
            data-owner={row.key}
            data-testid={`titlebar-account-${row.key}`}
            aria-pressed={isActiveTab}
            title={tooltip}
            onDragStart={(e) => {
              setDragIdx(idx);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (overIdx !== idx) setOverIdx(idx);
            }}
            onDragLeave={() => {
              if (overIdx === idx) setOverIdx(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              handleDrop(idx);
            }}
            onDragEnd={() => {
              setDragIdx(null);
              setOverIdx(null);
            }}
            onClick={() => {
              if (row.active) onSelectPrimary();
              else if (isLive) onSelectAccount(row.key);
              else onToggleDashboard();
            }}
            className="hover-menu inline-flex h-7 max-w-[168px] shrink-0 items-center gap-1.5 rounded-lg px-2 text-[11.5px] font-medium transition"
            style={{
              background: isActiveTab ? "var(--accent-soft)" : "transparent",
              color: isActiveTab ? "var(--control-active-text)" : "var(--text-primary)",
              border: isDropTarget
                ? "1px dashed var(--accent)"
                : isActiveTab
                  ? `1px solid ${accent.fg}`
                  : "1px solid transparent",
              opacity: dragIdx === idx ? 0.45 : 1,
            }}
          >
            <MiniAccountAvatar
              avatar={row.avatar}
              name={row.name || label}
              color={accent.fg}
              offline={status.offline}
              statusColor={status.color}
            />
            <span className="truncate font-semibold">{label}</span>
            {unread > 0 && (
              <span
                className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold leading-none tabular-nums"
                style={{
                  background: isActiveTab ? "var(--accent)" : "rgba(239,68,68,0.88)",
                  color: isActiveTab ? "var(--text-on-accent)" : "#ffffff",
                }}
              >
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </button>
        );
      })}

      {onOpenBotStudio && botBadge && (botBadge.botEnabled || botBadge.totalAttention > 0) && (
        <button
          type="button"
          data-testid="titlebar-bot-quick-btn"
          onClick={() => onOpenBotStudio(botBadge.totalAttention > 0 ? "queue" : "overview")}
          title={
            botBadge.totalAttention > 0
              ? `Trợ lý Bot: ${botBadge.pendingDrafts} nháp chờ duyệt, ${botBadge.openHandoffs} yêu cầu người thật`
              : "Trợ lý Bot đang hoạt động — bấm để mở"
          }
          className="hover-menu ml-0.5 inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] font-semibold transition"
          style={
            botBadge.totalAttention > 0
              ? {
                  background: "rgba(249,115,22,0.16)",
                  color: "#fb923c",
                  border: "1px solid rgba(249,115,22,0.38)",
                }
              : {
                  background: "rgba(34,197,94,0.14)",
                  color: "#4ade80",
                  border: "1px solid rgba(34,197,94,0.32)",
                }
          }
        >
          <Bot size={13} />
          <span>Bot</span>
          {botBadge.totalAttention > 0 && (
            <span className="rounded-full bg-orange-500 px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-white tabular-nums">
              {botBadge.totalAttention > 99 ? "99+" : botBadge.totalAttention}
            </span>
          )}
        </button>
      )}

      <button
        type="button"
        data-testid="parallel-dashboard-btn"
        aria-pressed={parallelOpen && dashboardOpen}
        onClick={onToggleDashboard}
        title={t("parallelManageAccounts")}
        aria-label={t("parallelManageAccounts")}
        className="hover-menu ml-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg transition"
        style={
          parallelOpen && dashboardOpen
            ? {
                background: "var(--accent-soft)",
                color: "var(--control-active-text)",
                border: "1px solid var(--accent)",
              }
            : { color: "var(--text-secondary)" }
        }
      >
        <LayoutGrid size={14} />
      </button>

      <button
        type="button"
        data-testid="titlebar-add-account"
        onClick={onAddAccount}
        title={t("profilesNew")}
        aria-label={t("profilesNew")}
        className="hover-menu grid h-7 w-7 shrink-0 place-items-center rounded-lg transition"
        style={{ color: "var(--text-secondary)" }}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}
