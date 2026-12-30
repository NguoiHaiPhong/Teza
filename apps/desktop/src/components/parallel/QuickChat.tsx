import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { QuickComposer } from "./QuickComposer";
import { useI18n } from "../../i18n";
import { routeId, validMessages, type InboxMemory, type Page, type Route } from "../../domain/parallel";
import { parallelIpc } from "../../infrastructure/ipc/parallel";

interface Props {
  route: Route;
  owner: string;
  title: string;
  memory: InboxMemory;
  revision: object;
  unread: number;
  refresh: () => void;
}

export function QuickChat({ route, owner, title, memory, revision, unread, refresh }: Props) {
  const { t, lang } = useI18n();
  const [page, setPage] = useState<Page>();
  const [failed, setFailed] = useState(false);
  const [paging, setPaging] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const offset = useRef<number | undefined>(undefined);
  const scrollEnd = useRef(true);
  const request = useRef(0);
  const id = routeId(route);
  const [marking, setMarking] = useState(false);

  useEffect(() => {
    const token = ++request.current;
    setPaging(false);
    void parallelIpc.page(route, null).then(data => {
      if (token !== request.current) return;
      const box = scroll.current;
      scrollEnd.current = !box || box.scrollHeight - box.clientHeight - box.scrollTop < 48;
      setPage(data);
      setFailed(false);
    }).catch(() => {
      if (token === request.current) { setPage(undefined); setFailed(true); }
    });
    return () => { ++request.current; };
  }, [id, revision]);

  useEffect(() => {
    if (!page?.messages.some(m => m.ttl > 0)) return;
    const timer = window.setInterval(() => {
      const messages = validMessages(page.messages, Date.now());
      if (messages.length !== page.messages.length) setPage({ ...page, messages });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [page]);

  useLayoutEffect(() => {
    const box = scroll.current;
    if (!box) return;
    if (offset.current !== undefined) box.scrollTop = box.scrollHeight - offset.current;
    else if (scrollEnd.current) box.scrollTop = box.scrollHeight;
    offset.current = undefined;
  }, [page]);

  async function earlier() {
    const first = page?.messages[0];
    if (!first || paging) return;
    const token = ++request.current;
    setPaging(true);
    try {
      const data = await parallelIpc.page(route, [first.ts, first.id]);
      if (token !== request.current) return;
      const box = scroll.current;
      if (box) offset.current = box.scrollHeight - box.scrollTop;
      setPage(prev => ({ more: data.more, messages: [...data.messages, ...(prev?.messages ?? [])] }));
    } catch {
      if (token === request.current) { setPage(undefined); setFailed(true); }
    } finally {
      if (token === request.current) setPaging(false);
    }
  }

  return <section className="flex min-w-0 flex-1 flex-col">
    <header className="px-5 py-3" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
      {page && unread > 0 && (
        <button type="button" className="hover-menu float-right rounded-lg p-2 text-xs" disabled={marking}
          onClick={async () => {
            if (!document.hasFocus() || document.hidden) return;
            setMarking(true);
            try { await parallelIpc.read(route); refresh(); }
            catch { setFailed(true); }
            finally { setMarking(false); }
          }}>{t("parallelRead")}</button>
      )}
      {failed && page && <p role="alert">{t("parallelFailed")}</p>}
      <h3 className="truncate font-semibold">{title}</h3>
      <span className="text-xs" style={{ color: "var(--accent)" }}>{owner}</span>
    </header>
    <div ref={scroll} className="flex-1 overflow-y-auto px-4 py-3" style={{ background: "var(--bg-stage)" }}>
      {!page && <p className="text-center text-sm">{t(failed ? "parallelLocked" : "loading")}</p>}
      {page?.more && <button type="button" className="mx-auto block text-xs" disabled={paging} onClick={earlier}>{t("parallelOlder")}</button>}
      {page && !page.messages.length && <p className="text-center text-sm">{t("parallelEmpty")}</p>}
      {validMessages(page?.messages ?? [], Date.now()).map(m => (
        <article key={m.id} className={"my-2 w-fit max-w-[85%] rounded-2xl px-4 py-2 " + (m.outgoing ? "ml-auto" : "")}
          style={m.outgoing ? { background: "var(--accent)", color: "var(--text-on-accent)" } : { background: "var(--bg-surface)" }}>
          {!m.outgoing && <p className="text-xs font-semibold" style={{ color: "var(--accent)" }}>{m.sender}</p>}
          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{m.recalled ? t("recalledMessagePlaceholder") : m.text || m.file || t("parallelAttachment")}</p>
          <time className="block text-right text-[11px] opacity-75">{new Date(m.ts).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" })}</time>
        </article>
      ))}
    </div>
    {page && <QuickComposer route={route} owner={owner} memory={memory} />}
  </section>;
}
