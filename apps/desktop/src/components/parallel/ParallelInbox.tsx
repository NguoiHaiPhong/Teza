import { useEffect, useMemo, useRef, useState } from "react";
import { Inbox, MessagesSquare, RefreshCw, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { cycle, noticeRoute, routeId, type InboxMemory, type Route, type Target } from "../../domain/parallel";
import { inboxRows, unified } from "../../domain/merged";
import { useProfiles } from "./useProfiles";
import { QuickChat } from "./QuickChat";

type Props = { target: Target; memory: InboxMemory; close: () => void };

export function ParallelInbox({ target, memory, close }: Props) {
  const { t, lang } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const { profiles, snapshots, listFailed, refresh, refreshKey } = useProfiles();
  const [tab, setTab] = useState(memory.tab);
  const [choice, setChoice] = useState<Route>();
  const [limit, setLimit] = useState(80);
  const [search, setSearch] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [excluded, setExcluded] = useState(memory.excluded);
  const [noticeTick, setNoticeTick] = useState(0);
  const merged = tab === unified;
  const handled = useRef<Target | undefined>(undefined);
  const noticeRefreshRef = useRef<{ target: Target; done: boolean } | null>(null);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function choose(route: Route) {
    memory.remember(route);
    if (merged) memory.merged = route;
    setChoice(route);
  }
  function select(key: string, preserveFilters = false) {
    memory.tab = key;
    setTab(key);
    if (!preserveFilters) {
      setSearch("");
      setUnreadOnly(false);
      setLimit(80);
    }
    setChoice(key === unified ? memory.merged : memory.last.get(key));
  }
  useEffect(() => {
    if (!profiles?.length || handled.current === target) return;
    const keys = profiles.map(p => p.key);
    const active = profiles.find(p => p.active)?.key ?? keys[0];
    const start = keys.includes(memory.tab) ? memory.tab : memory.merged?.key ?? active;
    const rawKey = target.step ? cycle(keys, start, target.step) : target.key ?? (memory.tab === unified ? unified : start);
    const key = rawKey === unified || keys.includes(rawKey) ? rawKey : active;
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
              setNoticeTick(n => n + 1);
            }
          });
          return;
        }
        if (!state.done) return;
      }
      handled.current = target;
      memory.last.delete(key);
      if (route) memory.remember(route);
      select(key);
      return;
    }
    handled.current = target;
    select(key, key === tab && !target.thread);
  }, [target, profiles, snapshots, refreshKey, noticeTick, tab]);

  const names = useMemo(() => {
    const result = new Map<string, string>();
    const labels = profiles?.map(p => p.name || t(p.home ? "profilesMain" : "profilesByQr")) ?? [];
    profiles?.forEach((p, i) => result.set(p.key, labels.indexOf(labels[i]) === labels.lastIndexOf(labels[i])
      ? labels[i] : labels[i] + " · " + (i + 1)));
    return result;
  }, [profiles, t]);
  const keys = useMemo(() => (profiles ?? []).map(p => p.key)
    .filter(k => merged ? !excluded.has(k) : k === tab), [profiles, excluded, merged, tab]);
  const rows = useMemo(() => inboxRows(snapshots, keys, merged, limit + 1, unreadOnly, search),
    [snapshots, keys, merged, limit, unreadOnly, search]);
  const loading = !profiles || keys.some(k => snapshots[k] === undefined);
  const failed = listFailed || profiles?.length === 0 || keys.some(k => snapshots[k] === null);
  const snapshot = choice && keys.includes(choice.key) && snapshots[choice.key];
  const row = snapshot && snapshot.epoch === choice?.epoch && snapshot.rows.find(r => r.id === choice.thread);
  const selected = row ? choice : undefined;
  const rowRevision = row ? `${row.ts}:${row.preview}:${row.unread}` : "";

  function toggle(key: string) {
    const next = new Set(excluded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    memory.excluded = next;
    setExcluded(next);
    setLimit(80);
  }

  const secondary = { color: "var(--text-secondary)" };
  const border = "1px solid var(--border-subtle)";
  return <dialog ref={dialog} data-parallel="" aria-label={t("parallelInbox")}
    onCancel={e => { e.preventDefault(); close(); }}
    onKeyDown={e => e.stopPropagation()}
    className="m-auto h-[88vh] max-h-[900px] w-[94vw] max-w-[1150px] overflow-hidden rounded-2xl p-0 shadow-2xl backdrop:bg-black/40"
    style={{ background: "var(--bg-surface)", color: "var(--text-primary)", border }}>
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: border }}>
        <MessagesSquare size={20} color="var(--accent)" />
        <h2 className="min-w-0 flex-1 truncate font-semibold">{t("parallelInbox")}</h2>
        <button type="button" title={t("parallelRefresh")} onClick={refresh} className="hover-menu rounded-lg p-2"><RefreshCw size={17}/></button>
        <button type="button" title={t("close")} onClick={close} className="hover-menu rounded-lg p-2"><X size={18}/></button>
      </header>
      <nav className="flex shrink-0 gap-2 overflow-auto px-4 py-2" style={{ borderBottom: border }}>
        <button type="button" data-testid="parallel-merged" aria-pressed={merged} onClick={() => select(unified)}
          className="flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium"
          style={merged ? { background: "var(--accent)", color: "var(--text-on-accent)" } : { background: "var(--bg-sidebar)" }}>
          <Inbox size={16}/>{t("parallelAll")}
        </button>
        {profiles?.map(p => {
          const unread = snapshots[p.key]?.rows.reduce((n, r) => n + r.unread, 0);
          return <button type="button" key={p.key} aria-pressed={p.key === tab} data-owner={p.key}
            onClick={() => select(p.key)} className="flex max-w-56 shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium"
            style={p.key === tab ? { background: "var(--accent)", color: "var(--text-on-accent)" } : { background: "var(--bg-sidebar)" }}>
            <span className="truncate">{names.get(p.key)}</span>
            {unread ? <b className="text-xs">{unread > 99 ? "99+" : unread}</b> : null}
          </button>;
        })}
      </nav>
      {profiles && profiles.length < 2 && <p className="px-4 py-2 text-xs" style={secondary}>{t("parallelHelp")}</p>}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[34%] max-w-[360px] flex-col overflow-hidden text-sm" style={{ borderRight: border }}>
          <div className="space-y-2 px-3 py-2" style={{ borderBottom: border }}>
            <input type="search" className="w-full rounded-lg px-3 py-2" style={{ background: "var(--bg-sidebar)" }}
              aria-label={t("parallelFind")} placeholder={t("parallelFind")} value={search}
              onChange={e => { setSearch(e.currentTarget.value); setLimit(80); }} />
            <div className="flex max-h-24 flex-wrap gap-2 overflow-y-auto text-xs" style={{ accentColor: "var(--accent)" }}>
              <label className="flex items-center gap-1.5 py-1"><input type="checkbox" checked={unreadOnly}
                onChange={e => { setUnreadOnly(e.currentTarget.checked); setLimit(80); }} />{t("parallelUnread")}</label>
              {merged && profiles?.map(p => <label key={p.key} className="flex min-w-0 items-center gap-1.5 py-1">
                <input type="checkbox" data-filter={p.key} checked={!excluded.has(p.key)} onChange={() => toggle(p.key)} />
                <span className="truncate">{names.get(p.key)}</span>
              </label>)}
            </div>
          </div>
          <div key={JSON.stringify([tab, search, unreadOnly, keys])} className="min-h-0 flex-1 overflow-y-auto p-2">
          {failed && <p className="p-3 text-xs" style={secondary}>{t(merged ? "parallelPartial" : "parallelLocked")}</p>}
          {!rows.length && !failed && <p className="p-3" style={secondary}>{t(loading ? "loading" : "parallelNoResult")}</p>}
          {rows.slice(0, limit).map(({ row: r, route }) => {
            const current = selected && routeId(selected) === routeId(route);
            return <button type="button" key={routeId(route)} data-thread={r.id} data-account={route.key} aria-pressed={!!current}
              onClick={() => choose(route)} className="hover-menu flex w-full items-center gap-2 rounded-xl p-3 text-left"
              style={{ background: current ? "var(--bg-sidebar)" : undefined }}>
              <span className="min-w-0 flex-1">
                {merged && <span className="block truncate text-xs font-medium" style={{ color: "var(--accent)" }}>{names.get(route.key)}</span>}
                <span className="block truncate font-semibold">{r.title || r.id}</span>
                <span className="mt-1 block truncate text-xs" style={secondary}>{r.preview}</span>
              </span>
              <span className="flex flex-col items-end gap-1 text-xs" style={secondary}>
                {r.ts > 0 && new Date(r.ts).toLocaleDateString(lang, { month: "numeric", day: "numeric" })}
                {r.unread > 0 && <span className="rounded-full px-1.5" style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}>{r.unread}</span>}
              </span>
            </button>;
          })}
          {rows.length > limit && <button type="button" className="w-full py-3" onClick={() => setLimit(n => n + 80)}>{t("parallelMore")}</button>}
          </div>
        </aside>
        {selected && row && snapshot ?
          <QuickChat key={routeId(selected)} route={selected} title={row.title} owner={names.get(selected.key)!} memory={memory} revision={rowRevision} unread={row.unread} refresh={refresh}/> :
          <div className="grid flex-1 place-items-center text-sm" style={secondary}>{t("parallelChoose")}</div>}
      </div>
    </div>
  </dialog>;
}
