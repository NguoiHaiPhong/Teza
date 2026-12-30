import { useEffect, useRef, useState } from "react";
import { MessagesSquare, RefreshCw, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { cycle, routeId, type InboxMemory, type Route, type Target } from "../../domain/parallel";
import { useProfiles } from "./useProfiles";
import { QuickChat } from "./QuickChat";

type Props = { target: Target; memory: InboxMemory; close: () => void };

export function ParallelInbox({ target, memory, close }: Props) {
  const { t, lang } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const { profiles, snapshots, refresh } = useProfiles();
  const [tab, setTab] = useState(memory.tab);
  const [choice, setChoice] = useState<Route>();
  const [limit, setLimit] = useState(80);
  const handled = useRef<Target | undefined>(undefined);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function select(key: string, thread?: string) {
    memory.tab = key;
    setTab(key);
    setLimit(80);
    const snap = snapshots[key];
    if (thread && snap) memory.remember({ key, thread, epoch: snap.epoch });
    setChoice(memory.last.get(key));
  }
  useEffect(() => {
    if (!profiles?.length || handled.current === target) return;
    const keys = profiles.map(p => p.key);
    const active = profiles.find(p => p.active)?.key ?? keys[0];
    const start = keys.includes(memory.tab) ? memory.tab : active;
    const key = target.step ? cycle(keys, start, target.step) : target.key ?? start;
    if (target.thread && snapshots[key] === undefined && keys.includes(key)) return;
    handled.current = target;
    select(key, target.thread);
  }, [target, profiles, snapshots]);

  const profile = profiles?.find(p => p.key === tab);
  const snapshot = profile && snapshots[tab];
  const selected = choice && snapshot && memory.restore(tab, snapshot);
  const row = selected && snapshot?.rows.find(r => r.id === selected.thread);
  const owner = profile?.name || t(profile?.home ? "profilesMain" : "profilesByQr");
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
        {profiles?.map(p => {
          const unread = snapshots[p.key]?.rows.reduce((n, r) => n + r.unread, 0);
          return <button type="button" key={p.key} aria-pressed={p.key === tab} data-owner={p.key}
            onClick={() => select(p.key)} className="flex max-w-56 shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium"
            style={p.key === tab ? { background: "var(--accent)", color: "var(--text-on-accent)" } : { background: "var(--bg-sidebar)" }}>
            <span className="truncate">{p.name || t(p.home ? "profilesMain" : "profilesByQr")}</span>
            {unread ? <b className="text-xs">{unread > 99 ? "99+" : unread}</b> : null}
          </button>;
        })}
      </nav>
      {profiles && profiles.length < 2 && <p className="px-4 py-2 text-xs" style={secondary}>{t("parallelHelp")}</p>}
      <div className="flex min-h-0 flex-1">
        <aside className="w-[34%] max-w-[360px] overflow-auto p-2 text-sm" style={{ borderRight: border }}>
          {!snapshot && <p className="p-3" style={secondary}>{t(snapshot === null || !profiles?.length && profiles ? "parallelLocked" : "loading")}</p>}
          {snapshot && !snapshot.rows.length && <p className="p-3" style={secondary}>{t("parallelEmpty")}</p>}
          {snapshot?.rows.slice(0, limit).map(r => (
            <button type="button" key={r.id} data-thread={r.id} aria-pressed={selected?.thread === r.id}
              onClick={() => select(tab, r.id)} className="hover-menu flex w-full items-center gap-2 rounded-xl p-3 text-left"
              style={{ background: selected?.thread === r.id ? "var(--bg-sidebar)" : undefined }}>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{r.title || r.id}</span>
                <span className="mt-1 block truncate text-xs" style={secondary}>{r.preview}</span>
              </span>
              <span className="flex flex-col items-end gap-1 text-xs" style={secondary}>
                {r.ts > 0 && new Date(r.ts).toLocaleDateString(lang, { month: "numeric", day: "numeric" })}
                {r.unread > 0 && <span className="rounded-full px-1.5" style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}>{r.unread}</span>}
              </span>
            </button>
          ))}
          {snapshot && snapshot.rows.length > limit && <button type="button" className="w-full py-3" onClick={() => setLimit(n => n + 80)}>{t("parallelMore")}</button>}
        </aside>
        {selected && row && snapshot ?
          <QuickChat key={routeId(selected)} route={selected} title={row.title} owner={owner} memory={memory} revision={snapshot} unread={row.unread} refresh={refresh}/> :
          <div className="grid flex-1 place-items-center text-sm" style={secondary}>{t("parallelChoose")}</div>}
      </div>
    </div>
  </dialog>;
}
