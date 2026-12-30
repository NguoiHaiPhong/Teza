import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { QuickComposer } from "./QuickComposer";
import { useI18n } from "../../i18n";
import { mergeLatestPage, routeId, validMessages, type InboxMemory, type Page, type Route } from "../../domain/parallel";
import { parallelIpc } from "../../infrastructure/ipc/parallel";

interface Props {
  route: Route;
  owner: string;
  title: string;
  memory: InboxMemory;
  revision: string;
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
  const latestReq = useRef(0);
  const olderReq = useRef(0);
  const aliveRef = useRef(true);
  const id = routeId(route);
  const [marking, setMarking] = useState(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      ++latestReq.current;
      ++olderReq.current;
    };
  }, [id]);

  useEffect(() => {
    const token = ++latestReq.current;
    void parallelIpc.page(route, null).then(data => {
      if (token !== latestReq.current || !aliveRef.current) return;
      const box = scroll.current;
      if (box) {
        scrollEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
      }
      setPage(prev =>
        prev
          ? { more: prev.more, messages: mergeLatestPage(prev.messages, data.messages) }
          : data,
      );
      setFailed(false);
    }).catch(() => {
      if (token !== latestReq.current || !aliveRef.current) return;
      setPage(prev => prev);
      setFailed(true);
    });
    return () => { ++latestReq.current; };
  }, [id, revision]);

  useEffect(() => {
    if (!page?.messages.some(m => m.ttl > 0)) return;
    const timer = window.setInterval(() => {
      const box = scroll.current;
      if (box) {
        scrollEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
      }
      setPage(prev => {
        if (!prev) return prev;
        const messages = validMessages(prev.messages, Date.now());
        return messages.length === prev.messages.length ? prev : { ...prev, messages };
      });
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
    const token = ++olderReq.current;
    setPaging(true);
    try {
      const data = await parallelIpc.page(route, [first.ts, first.id]);
      if (token !== olderReq.current || !aliveRef.current) return;
      const box = scroll.current;
      if (box) offset.current = box.scrollHeight - box.scrollTop;
      setPage(prev => {
        if (!prev) return data;
        const seen = new Set(prev.messages.map(m => m.id));
        const older = data.messages.filter(m => !seen.has(m.id));
        return { more: data.more, messages: [...older, ...prev.messages] };
      });
      setFailed(false);
    } catch {
      if (token === olderReq.current && aliveRef.current) setFailed(true);
    } finally {
      if (token === olderReq.current && aliveRef.current) setPaging(false);
    }
  }

  return <section className="flex min-w-0 flex-1 flex-col">
    <header className="px-5 py-3" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
      {page && unread > 0 && (
        <button type="button" className="hover-menu float-right rounded-lg p-2 text-xs" disabled={marking}
          onClick={async () => {
            if (!document.hasFocus() || document.hidden) return;
            setMarking(true);
            try {
              await parallelIpc.read(route);
              if (aliveRef.current) refresh();
            } catch {
              if (aliveRef.current) setFailed(true);
            } finally {
              if (aliveRef.current) setMarking(false);
            }
          }}>{t("parallelRead")}</button>
      )}
      {failed && page && <p role="alert">{t("parallelFailed")}</p>}
      <h3 className="truncate font-semibold">{title}</h3>
      <span className="text-xs" style={{ color: "var(--accent)" }}>{owner}</span>
    </header>
    <div
      ref={scroll}
      onScroll={() => {
        const box = scroll.current;
        if (box) scrollEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
      }}
      className="flex-1 overflow-y-auto px-4 py-3"
      style={{ background: "var(--bg-stage)" }}
    >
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
