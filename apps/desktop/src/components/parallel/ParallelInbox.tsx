import type { RecalledMessageDisplayMode } from "../../utils/recalledDisplay";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  accountAccent,
  cycle,
  noticeRoute,
  resolveUnifiedThreadAction,
  routeId,
  selectMergedAccountKeys,
  type AccountAccent,
  type InboxMemory,
  type Route,
  type Target,
} from "../../domain/parallel";
import { inboxRows, selectedRow, unified } from "../../domain/merged";
import { profilesIpc } from "../../infrastructure/ipc/profiles";
import type { ProfilesStoreState } from "./useProfiles";
import { AccountDashboard } from "./AccountDashboard";
import { ParallelThreadList } from "./ParallelThreadList";
import { openInbox } from "./launcher";
import { QuickChat } from "./QuickChat";
import { BotStudio } from "../../features/bot";

type Props = {
  target: Target;
  memory: InboxMemory;
  profilesState: ProfilesStoreState;
  aiSettingsOpen: boolean;
  onOpenAiSettings: () => void;
  botAttentionCount?: number;
  recallMode: RecalledMessageDisplayMode;
  close: () => void;
  onOpenMainThread?: (threadId: string) => void;
  onViewStateChange?: (view: { tab: string; dashboardOpen: boolean }) => void;
};

export function ParallelInbox({
  target,
  memory,
  profilesState,
  aiSettingsOpen,
  onOpenAiSettings,
  botAttentionCount = 0,
  recallMode,
  close,
  onOpenMainThread,
  onViewStateChange,
}: Props) {
  const { t } = useI18n();
  const { allProfiles, profiles, snapshots, listFailed, refresh, refreshKey } = profilesState;
  const [tab, setTab] = useState(memory.tab);
  // undefined = initial selection pending, null = unresolved notice, no default.
  const [choice, setChoice] = useState<Route | null>();
  const [handledTarget, setHandledTarget] = useState<Target>();
  const [limit, setLimit] = useState(80);
  const [search, setSearch] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [excluded, setExcluded] = useState(memory.excluded);
  const [noticeTick, setNoticeTick] = useState(0);
  const [dashboardOpen, setDashboardOpen] = useState(Boolean(target.manage || target.addAccount));
  const [botStudioOpen, setBotStudioOpen] = useState(Boolean(target.botStudio));
  const [botProfileKey, setBotProfileKey] = useState<string | undefined>(target.botProfileKey);
  const [botInitialTab, setBotInitialTab] = useState<Target["botTab"]>(target.botTab);
  const [dashboardAction, setDashboardAction] = useState<"add" | null>(
    target.addAccount ? "add" : null,
  );
  const merged = tab === unified;
  const handled = useRef<Target | undefined>(undefined);
  const noticeRefreshRef = useRef<{ target: Target; done: boolean } | null>(null);

  useEffect(() => {
    onViewStateChange?.({ tab, dashboardOpen: dashboardOpen || botStudioOpen });
  }, [tab, dashboardOpen, botStudioOpen, onViewStateChange]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      if (botStudioOpen) {
        e.preventDefault();
        setBotStudioOpen(false);
        setDashboardOpen(true);
        return;
      }
      if (dashboardOpen) {
        e.preventDefault();
        if (tab) setDashboardOpen(false);
        else select(unified);
        return;
      }
      if (search.trim()) {
        e.preventDefault();
        setSearch("");
        return;
      }
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, dashboardOpen, botStudioOpen, search, tab]);

  function choose(route: Route) {
    memory.remember(route);
    if (merged) memory.merged = route;
    setChoice(route);
  }

  function select(key: string, preserveFilters = false) {
    setHandledTarget(target);
    memory.tab = key;
    setTab(key);
    setDashboardOpen(false);
    setBotStudioOpen(false);
    if (!preserveFilters) {
      setSearch("");
      setUnreadOnly(false);
      setLimit(80);
    }
    setChoice(key === unified ? memory.merged : memory.last.get(key));
  }

  useEffect(() => {
    if (!profiles?.length || handled.current === target) return;
    if (target.botStudio) {
      handled.current = target;
      setHandledTarget(target);
      setDashboardOpen(false);
      setBotProfileKey(target.botProfileKey);
      setBotInitialTab(target.botTab);
      setBotStudioOpen(true);
      return;
    }
    if (target.manage || target.addAccount) {
      handled.current = target;
      setHandledTarget(target);
      setBotStudioOpen(false);
      setDashboardOpen(true);
      if (target.addAccount) setDashboardAction("add");
      return;
    }
    const keys = profiles.map((p) => p.key);
    const active = profiles.find((p) => p.active)?.key ?? keys[0];
    const start = keys.includes(memory.tab) ? memory.tab : memory.merged?.key ?? active;
    const rawKey = target.step
      ? cycle(keys, start, target.step)
      : target.key ?? (memory.tab === unified ? unified : start);
    const key = rawKey === unified || keys.includes(rawKey) ? rawKey : active;
    if (target.thread && (!target.key || !keys.includes(target.key))) {
      handled.current = target;
      select(active);
      setChoice(null);
      return;
    }
    if (target.thread && keys.includes(key)) {
      const route = noticeRoute(target, snapshots[key]);
      if (!route) {
        if (snapshots[key] === undefined) return;
        const state = noticeRefreshRef.current;
        if (!state || state.target !== target) {
          noticeRefreshRef.current = { target, done: false };
          void refreshKey(key).finally(() => {
            if (noticeRefreshRef.current?.target === target) {
              noticeRefreshRef.current.done = true;
              setNoticeTick((n) => n + 1);
            }
          });
          return;
        }
        if (!state.done) return;
      }
      handled.current = target;
      select(key);
      if (route) memory.remember(route);
      setChoice(route ?? null);
      return;
    }
    handled.current = target;
    select(key, key === tab && !target.thread);
  }, [target, profiles, snapshots, refreshKey, noticeTick, tab]);

  const roster = allProfiles ?? profiles ?? [];

  const { names, shortTags, avatars, accents, activeKey } = useMemo(() => {
    const nameMap = new Map<string, string>();
    const tagMap = new Map<string, string>();
    const avatarMap = new Map<string, string>();
    const accentMap = new Map<string, AccountAccent>();
    const labels = roster.map((p) => p.name || t(p.home ? "profilesMain" : "profilesByQr"));
    let active = "";
    roster.forEach((p, i) => {
      if (p.active) active = p.key;
      const disambiguated =
        labels.indexOf(labels[i]) === labels.lastIndexOf(labels[i])
          ? labels[i]
          : `${labels[i]} · ${i + 1}`;
      nameMap.set(p.key, disambiguated);
      tagMap.set(p.key, p.label?.trim() || disambiguated);
      avatarMap.set(p.key, p.avatar || "");
      accentMap.set(p.key, accountAccent(i));
    });
    return {
      names: nameMap,
      shortTags: tagMap,
      avatars: avatarMap,
      accents: accentMap,
      activeKey: active,
    };
  }, [roster, t]);

  const mergedDefaultKeys = useMemo(() => selectMergedAccountKeys(profiles ?? []), [profiles]);
  const mergedDefaultSet = useMemo(() => new Set(mergedDefaultKeys), [mergedDefaultKeys]);

  const unreadByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of profiles ?? []) {
      const snap = snapshots[p.key];
      const count = snap ? snap.rows.reduce((sum, r) => sum + (r.muted ? 0 : r.unread), 0) : 0;
      map.set(p.key, count);
    }
    return map;
  }, [profiles, snapshots]);

  const keys = useMemo(() => {
    if (!profiles) return [];
    if (!merged) return profiles.map((p) => p.key).filter((k) => k === tab);
    return mergedDefaultKeys.filter((k) => !excluded.has(k));
  }, [profiles, merged, tab, mergedDefaultKeys, excluded]);

  const rows = useMemo(
    () => inboxRows(snapshots, keys, merged, limit + 1, unreadOnly, search),
    [snapshots, keys, merged, limit, unreadOnly, search],
  );
  const ready = handledTarget === target;
  useEffect(() => {
    if (!ready || dashboardOpen || choice !== undefined || !rows.length) return;
    const first = rows[0].route;
    if (merged) memory.merged = first;
    else memory.remember(first);
    setChoice(first);
  }, [ready, dashboardOpen, choice, rows, merged, memory]);

  const selected = ready ? choice ?? undefined : undefined;
  const row = useMemo(() => selectedRow(selected, snapshots, keys, unreadOnly, search),
    [selected, snapshots, keys, unreadOnly, search]);
  const snapshot = selected ? snapshots[selected.key] : undefined;
  const loading = !profiles || keys.some((k) => snapshots[k] === undefined);
  const failed = listFailed || keys.some((k) => snapshots[k] === null);
  const mergedEmptyByConfig =
    merged && (profiles?.length ?? 0) > 0 && mergedDefaultKeys.length === 0;
  const now = Date.now();

  function toggleAccountFilter(key: string) {
    const next = new Set(excluded);
    if (next.has(key)) next.delete(key);
    else if (mergedDefaultKeys.some((k) => k !== key && !next.has(k))) next.add(key);
    memory.excluded = next;
    setExcluded(next);
    setLimit(80);
  }

  const handleReorder = useCallback(
    async (orderedKeys: string[]) => {
      if (!profilesIpc.available()) return;
      try {
        await profilesIpc.reorder(orderedKeys);
        await refresh();
      } catch {
        // Ignore transient reorder errors; next refresh reconciles order.
      }
    },
    [refresh],
  );

  const knownThreadsByProfile = useMemo(() => {
    const out: Record<string, ReadonlyArray<{ id: string; title: string }>> = {};
    for (const [k, snap] of Object.entries(snapshots)) {
      if (snap?.rows) {
        out[k] = snap.rows.map((r) => ({ id: r.id, title: r.title }));
      }
    }
    return out;
  }, [snapshots]);

  const hasNativeWorkspaces = Boolean(profiles?.some((p) => p.coordinator !== undefined));

  const handleOpenUnifiedThread = useCallback(
    (route: Route) => {
      const action = resolveUnifiedThreadAction(route, activeKey, hasNativeWorkspaces);
      if (action === "main" && onOpenMainThread) {
        onOpenMainThread(route.thread);
        return;
      }
      if (action === "workspace") {
        openInbox({ key: route.key, epoch: route.epoch, thread: route.thread });
        return;
      }
      choose(route);
    },
    [activeKey, hasNativeWorkspaces, onOpenMainThread],
  );

  const handleOpenBotThread = useCallback(
    (profileKey: string, threadId: string) => {
      if (!threadId) return;
      if (profileKey === activeKey && onOpenMainThread) {
        onOpenMainThread(threadId);
        return;
      }
      const snap = snapshots[profileKey];
      if (snap && profiles?.some(p => p.coordinator)) {
        openInbox({ key: profileKey, epoch: snap.epoch, thread: threadId });
        return;
      }
      select(profileKey);
      choose({ key: profileKey, epoch: snap?.epoch ?? 0, thread: threadId });
    },
    [activeKey, onOpenMainThread, profiles, snapshots],
  );

  return (
    <section
      data-parallel="open"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-stage)", color: "var(--text-primary)" }}
    >
      {botStudioOpen ? (
        <BotStudio
          profiles={roster}
          initialProfileKey={botProfileKey}
          initialTab={botInitialTab}
          knownThreadsByProfile={knownThreadsByProfile}
          aiSettingsOpen={aiSettingsOpen}
          onOpenAiSettings={onOpenAiSettings}
          onOpenThread={handleOpenBotThread}
          onBack={() => {
            setBotStudioOpen(false);
            setDashboardOpen(true);
          }}
        />
      ) : dashboardOpen ? (
        <AccountDashboard
          profiles={roster}
          unreadByKey={unreadByKey}
          botAttentionCount={botAttentionCount}
          onRefreshProfiles={refresh}
          onReorder={(orderedKeys) => void handleReorder(orderedKeys)}
          onOpenChat={(key) => {
            if (profiles?.some((p) => p.key === key)) {
              if (key === activeKey) close();
              else openInbox({ key });
            }
          }}
          onBackToInbox={() => {
            if (tab) setDashboardOpen(false);
            else select(unified);
          }}
          onOpenMainWindow={close}
          onOpenBotStudio={(key) => {
            setBotProfileKey(key);
            setBotInitialTab(botAttentionCount > 0 && !key ? "queue" : "overview");
            setDashboardOpen(false);
            setBotStudioOpen(true);
          }}
          initialAction={dashboardAction}
          onConsumeInitialAction={() => setDashboardAction(null)}
        />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ParallelThreadList
            tab={tab}
            merged={merged}
            search={search}
            unreadOnly={unreadOnly}
            loading={loading}
            failed={failed}
            mergedEmptyByConfig={mergedEmptyByConfig}
            limit={limit}
            now={now}
            rosterCount={roster.length}
            profiles={profiles}
            mergedDefaultSet={mergedDefaultSet}
            excluded={excluded}
            unreadByKey={unreadByKey}
            keys={keys}
            rows={rows}
            selected={selected}
            names={names}
            shortTags={shortTags}
            avatars={avatars}
            accents={accents}
            onSearchChange={(value) => {
              setSearch(value);
              setLimit(80);
            }}
            onClearSearch={() => {
              setSearch("");
              setLimit(80);
            }}
            onToggleUnreadOnly={() => {
              setUnreadOnly((v) => !v);
              setLimit(80);
            }}
            onToggleAccountFilter={toggleAccountFilter}
            onSelectTab={select}
            onRefresh={() => void refresh()}
            onChooseRoute={choose}
            onOpenFullThread={hasNativeWorkspaces ? handleOpenUnifiedThread : undefined}
            onLoadMore={() => setLimit((n) => n + 80)}
            onOpenDashboard={(add) => {
              setDashboardOpen(true);
              if (add) setDashboardAction("add");
            }}
          />

          {selected && row && snapshot ? (
            <QuickChat
              key={routeId(selected)}
              route={selected}
              thread={row}
              owner={shortTags.get(selected.key) ?? names.get(selected.key) ?? ""}
              ownerColor={(accents.get(selected.key) ?? accountAccent(0)).fg}
              ownerBg={(accents.get(selected.key) ?? accountAccent(0)).bg}
              isActiveAccount={selected.key === activeKey}
              memory={memory}
              revision={snapshot}
              recallMode={recallMode}
              refresh={refresh}
              onOpenMainThread={onOpenMainThread}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
              <div
                className="grid h-14 w-14 place-items-center rounded-2xl"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <MessagesSquare size={26} />
              </div>
              <h3 className="text-base font-semibold" style={{ color: "var(--text-primary)" }}>
                {t("parallelChoose")}
              </h3>
              <p className="max-w-sm text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {t(choice === null ? "parallelNoticeExpired" : "parallelChooseHint")}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
