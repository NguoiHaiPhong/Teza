import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useI18n } from "../i18n";
import { isTauri } from "../infrastructure/ipc/runtime";
import { TitlebarAccountTabs, type TitlebarAccountTabsProps } from "./TitlebarAccountTabs";

export interface AppTitlebarProps extends TitlebarAccountTabsProps {
  showAccounts: boolean;
}

export function AppTitlebar({
  showAccounts,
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
}: AppTitlebarProps) {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    const win = getCurrentWindow();
    const syncMax = () => {
      void win
        .isMaximized()
        .then((m) => {
          if (alive) setMaximized(m);
        })
        .catch(() => undefined);
    };
    syncMax();
    let unlisten: (() => void) | undefined;
    void win
      .onResized(() => syncMax())
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const showAccountTabs =
    showAccounts &&
    (profiles.length > 1 ||
      parallelOpen ||
      Boolean(botBadge?.botEnabled || (botBadge?.totalAttention ?? 0) > 0));

  function handleDoubleClickDrag() {
    if (!isTauri()) return;
    void getCurrentWindow().toggleMaximize().catch(() => undefined);
  }

  return (
    <div
      data-testid="app-titlebar"
      className="relative z-[110] flex h-9 shrink-0 select-none items-center overflow-hidden"
      style={{
        background: "var(--bg-rail)",
        borderBottom: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      {/* Brand + drag handle */}
      <div
        data-tauri-drag-region
        onDoubleClick={handleDoubleClickDrag}
        className="flex h-full shrink-0 items-center gap-2 pl-3 pr-2"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 64 64"
          className="pointer-events-none h-[18px] w-[18px] shrink-0 rounded-[4px]"
          aria-hidden="true"
        >
          <rect width="64" height="64" rx="16" fill="#161411" />
          <path d="M18 20h28v7H36v21h-8V27H18z" fill="#cfa13a" />
        </svg>
        {!showAccountTabs && (
          <span className="pointer-events-none text-xs font-semibold tracking-wide opacity-90">
            Teza
          </span>
        )}
      </div>

      {/* Multi-Account Tabs right inside Titlebar (ONLY when >= 2 accounts or parallel workspace open) */}
      {showAccountTabs && (
        <TitlebarAccountTabs
          profiles={profiles}
          snapshots={snapshots}
          externalUnreadByKey={externalUnreadByKey}
          primaryUnreadCount={primaryUnreadCount}
          parallelOpen={parallelOpen}
          dashboardOpen={dashboardOpen}
          activeParallelTab={activeParallelTab}
          botBadge={botBadge}
          onOpenBotStudio={onOpenBotStudio}
          onSelectPrimary={onSelectPrimary}
          onSelectUnified={onSelectUnified}
          onSelectAccount={onSelectAccount}
          onToggleDashboard={onToggleDashboard}
          onAddAccount={onAddAccount}
          onReorderAccounts={onReorderAccounts}
        />
      )}

      {/* Draggable flexible spacer */}
      <div
        data-tauri-drag-region
        onDoubleClick={handleDoubleClickDrag}
        className="h-full min-w-[40px] flex-1"
      />

      {/* Native-style Windows window controls */}
      <div className="flex h-full shrink-0 items-center">
        <button
          type="button"
          data-testid="titlebar-minimize"
          onClick={() => {
            if (isTauri()) void getCurrentWindow().minimize().catch(() => undefined);
          }}
          aria-label="Minimize"
          className="hover-menu grid h-full w-11 place-items-center transition"
          style={{ color: "var(--text-secondary)" }}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          data-testid="titlebar-maximize"
          onClick={() => {
            if (isTauri()) void getCurrentWindow().toggleMaximize().catch(() => undefined);
          }}
          aria-label={maximized ? "Restore" : "Maximize"}
          className="hover-menu grid h-full w-11 place-items-center transition"
          style={{ color: "var(--text-secondary)" }}
        >
          {maximized ? <Copy size={12} /> : <Square size={12} />}
        </button>
        <button
          type="button"
          data-testid="titlebar-close"
          onClick={() => {
            if (isTauri()) void getCurrentWindow().close().catch(() => undefined);
          }}
          aria-label={t("close")}
          className="grid h-full w-11 place-items-center transition hover:bg-[#e81123] hover:text-white"
          style={{ color: "var(--text-secondary)" }}
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
