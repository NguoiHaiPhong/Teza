import { BellOff, Loader2, Pin, RefreshCw, Search, UserPlus, X } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  accountAccent,
  formatParallelRowTime,
  routeId,
  type AccountAccent,
  type Route,
  type Thread,
} from "../../domain/parallel";
import { unified } from "../../domain/merged";
import type { ProfileRow } from "../../infrastructure/ipc/profiles";
import { ThreadAvatar } from "./QuickMedia";

export interface ParallelThreadListProps {
  tab: string;
  merged: boolean;
  search: string;
  unreadOnly: boolean;
  loading: boolean;
  failed: boolean;
  mergedEmptyByConfig: boolean;
  limit: number;
  now: number;
  rosterCount: number;
  profiles?: ProfileRow[];
  mergedDefaultSet: Set<string>;
  excluded: Set<string>;
  unreadByKey?: Map<string, number>;
  keys: string[];
  rows: Array<{ row: Thread; route: Route }>;
  selected?: Route;
  names: Map<string, string>;
  shortTags: Map<string, string>;
  avatars: Map<string, string>;
  accents: Map<string, AccountAccent>;
  onSearchChange: (value: string) => void;
  onClearSearch: () => void;
  onToggleUnreadOnly: () => void;
  onToggleAccountFilter: (key: string) => void;
  onSelectTab: (key: string, preserveFilters?: boolean) => void;
  onRefresh: () => void;
  onChooseRoute: (route: Route) => void;
  onOpenFullThread?: (route: Route) => void;
  onLoadMore: () => void;
  onOpenDashboard: (addAccount?: boolean) => void;
}

export function ParallelThreadList({
  tab,
  merged,
  search,
  unreadOnly,
  loading,
  failed,
  mergedEmptyByConfig,
  limit,
  now,
  rosterCount,
  profiles,
  mergedDefaultSet,
  excluded,
  unreadByKey,
  keys,
  rows,
  selected,
  names,
  shortTags,
  avatars,
  accents,
  onSearchChange,
  onClearSearch,
  onToggleUnreadOnly,
  onToggleAccountFilter,
  onSelectTab,
  onRefresh,
  onChooseRoute,
  onOpenFullThread,
  onLoadMore,
  onOpenDashboard,
}: ParallelThreadListProps) {
  const { t, lang } = useI18n();
  const border = "1px solid var(--border-subtle)";

  return (
    <aside
      className="flex w-[320px] shrink-0 flex-col overflow-hidden sm:w-[348px]"
      style={{ background: "var(--bg-sidebar)", borderRight: border }}
    >
      <div className="space-y-2 px-3 py-2.5" style={{ borderBottom: border }}>
        <div className="flex items-center gap-1.5">
          <div
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2"
            style={{ background: "var(--bg-surface)", border }}
          >
            <Search size={15} className="shrink-0" style={{ color: "var(--text-secondary)" }} />
            <input
              type="search"
              className="composer-input-text min-w-0 flex-1 bg-transparent outline-none"
              style={{ color: "var(--text-primary)" }}
              aria-label={t("parallelFind")}
              placeholder={t("parallelFind")}
              value={search}
              onChange={(e) => onSearchChange(e.currentTarget.value)}
            />
            {search && (
              <button
                type="button"
                aria-label={t("parallelClearSearch")}
                onClick={onClearSearch}
                className="hover-menu rounded-md p-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            title={t("parallelRefresh")}
            aria-label={t("parallelRefresh")}
            onClick={onRefresh}
            className="hover-menu grid h-9 w-9 shrink-0 place-items-center rounded-xl transition"
            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </button>
        </div>

        {!merged && search.trim() && (profiles?.length ?? 0) > 1 && (
          <div
            className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11px]"
            style={{ background: "var(--bg-surface)", border }}
          >
            <span className="truncate" style={{ color: "var(--text-secondary)" }}>
              {t("parallelSearchScopeIn")}{" "}
              <strong style={{ color: "var(--text-primary)" }}>{names.get(tab)}</strong>
            </span>
            <button
              type="button"
              onClick={() => onSelectTab(unified, true)}
              className="shrink-0 font-semibold hover:underline"
              style={{ color: "var(--accent)" }}
            >
              {t("parallelSearchAllAccounts")}
            </button>
          </div>
        )}

        <div className="flex max-h-20 flex-wrap items-center gap-1.5 overflow-y-auto text-[11px]">
          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={onToggleUnreadOnly}
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition"
            style={
              unreadOnly
                ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                : { background: "var(--bg-surface)", color: "var(--text-secondary)", border }
            }
          >
            <span>{t("parallelUnread")}</span>
          </button>

          {merged &&
            profiles &&
            profiles.length > 1 &&
            profiles
              .filter((p) => mergedDefaultSet.has(p.key))
              .map((p) => {
                const accent = accents.get(p.key) ?? accountAccent(0);
                const included = !excluded.has(p.key);
                const count = unreadByKey?.get(p.key) ?? 0;
                return (
                  <button
                    key={p.key}
                    type="button"
                    data-filter={p.key}
                    aria-pressed={included}
                    onClick={() => onToggleAccountFilter(p.key)}
                    className="inline-flex max-w-40 items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition"
                    style={
                      included
                        ? {
                            background: accent.bg,
                            color: accent.fg,
                            border: `1px solid ${accent.border}`,
                          }
                        : {
                            background: "var(--bg-surface)",
                            color: "var(--text-secondary)",
                            border,
                            opacity: 0.6,
                          }
                    }
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: accent.fg }}
                    />
                    <span className="truncate">{shortTags.get(p.key)}</span>
                    {count > 0 && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[9.5px] font-bold leading-none tabular-nums"
                        style={{ background: accent.fg, color: "#ffffff" }}
                      >
                        {count > 99 ? "99+" : count}
                      </span>
                    )}
                  </button>
                );
              })}
        </div>

        {rosterCount < 2 && (
          <div
            className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-[11px]"
            style={{ background: "var(--bg-surface)", border }}
          >
            <span className="leading-snug" style={{ color: "var(--text-secondary)" }}>
              {t("parallelHelp")}
            </span>
            <button
              type="button"
              onClick={() => onOpenDashboard(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-semibold transition"
              style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
            >
              <UserPlus size={12} />
              <span>{t("profilesNew")}</span>
            </button>
          </div>
        )}
      </div>

      <div
        key={JSON.stringify([tab, search, unreadOnly, keys])}
        className="min-h-0 flex-1 overflow-y-auto p-1.5"
      >
        {mergedEmptyByConfig && (
          <div className="space-y-2 p-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
            <p>{t("parallelMergedSelectionEmpty")}</p>
            <button
              type="button"
              onClick={() => onOpenDashboard(false)}
              className="rounded-xl px-3 py-1.5 text-xs font-semibold"
              style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
            >
              {t("parallelManageAccounts")}
            </button>
          </div>
        )}
        {failed && !mergedEmptyByConfig && (
          <p className="p-3 text-xs" style={{ color: "var(--text-secondary)" }}>
            {t(merged ? "parallelPartial" : "parallelLocked")}
          </p>
        )}
        {!rows.length && !failed && !mergedEmptyByConfig && (
          <div
            className="flex flex-col items-center justify-center gap-2 py-10 text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            {loading && <Loader2 size={16} className="animate-spin" style={{ color: "var(--accent)" }} />}
            <span>{t(loading ? "loading" : "parallelNoResult")}</span>
          </div>
        )}

        {rows.slice(0, limit).map(({ row: r, route }) => {
          const current = selected && routeId(selected) === routeId(route);
          const accent = accents.get(route.key) ?? accountAccent(0);
          const timeStr = formatParallelRowTime(r.ts, now, lang, t("parallelYesterday"));
          return (
            <button
              type="button"
              key={routeId(route)}
              data-thread={r.id}
              data-account={route.key}
              aria-pressed={!!current}
              title={onOpenFullThread ? `${r.title || r.id} · Nhấn đúp để mở khung chat chính` : undefined}
              onClick={() => onChooseRoute(route)}
              onDoubleClick={() => onOpenFullThread?.(route)}
              className="hover-menu mb-0.5 flex w-full items-center gap-2.5 rounded-xl px-2.5 text-left transition"
              style={{
                background: current ? "var(--bg-active)" : undefined,
                paddingBlock: "var(--row-py)",
              }}
            >
              <ThreadAvatar
                title={r.title || r.id}
                avatar={r.avatar}
                kind={r.kind}
                size={42}
                accountColor={merged ? accent.fg : undefined}
                accountAvatar={merged ? avatars.get(route.key) : undefined}
                accountName={merged ? names.get(route.key) : undefined}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span
                    className={`list-title-text min-w-0 flex-1 truncate ${r.unread > 0 ? "font-bold" : "font-semibold"}`}
                    style={{ color: current ? "var(--text-on-active)" : "var(--list-title)" }}
                  >
                    {r.title || r.id}
                  </span>
                  {r.pinned && (
                    <Pin size={11} className="shrink-0 opacity-70" style={{ color: "var(--text-secondary)" }} />
                  )}
                  {r.muted && (
                    <BellOff size={11} className="shrink-0 opacity-70" style={{ color: "var(--text-secondary)" }} />
                  )}
                  {timeStr && (
                    <span
                      className="msg-meta-text shrink-0"
                      style={{ color: current ? "var(--text-secondary-on-active)" : "var(--text-secondary)" }}
                    >
                      {timeStr}
                    </span>
                  )}
                </span>

                <span className="mt-0.5 flex items-center gap-1.5">
                  {merged && (
                    <span
                      className="max-w-[96px] shrink-0 truncate rounded px-1.5 py-0.25 text-[10px] font-semibold"
                      style={{ background: accent.bg, color: accent.fg }}
                    >
                      {shortTags.get(route.key)}
                    </span>
                  )}
                  <span
                    className="list-preview-text min-w-0 flex-1 truncate"
                    style={{ color: current ? "var(--text-secondary-on-active)" : "var(--text-secondary)" }}
                  >
                    {r.preview}
                  </span>
                  {r.unread > 0 && (
                    <span
                      className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none"
                      style={
                        r.muted
                          ? { background: "var(--bg-surface)", color: "var(--text-secondary)", border }
                          : { background: "var(--accent)", color: "var(--text-on-accent)" }
                      }
                    >
                      {r.unread > 99 ? "99+" : r.unread}
                    </span>
                  )}
                </span>
              </span>
            </button>
          );
        })}

        {rows.length > limit && (
          <button
            type="button"
            className="hover-menu mt-1 w-full rounded-xl py-2.5 text-xs font-medium"
            style={{ color: "var(--accent)" }}
            onClick={onLoadMore}
          >
            {t("parallelMore")}
          </button>
        )}
      </div>
    </aside>
  );
}
