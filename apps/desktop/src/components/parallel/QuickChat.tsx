import type { RecalledMessageDisplayMode } from "../../utils/recalledDisplay";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRightLeft, CheckCheck, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import { inboxTimeline } from "../../domain/inboxRecall";
import { QuickComposer } from "./QuickComposer";
import { QuickLightbox, ThreadAvatar } from "./QuickMedia";
import { QuickMessageRow } from "./QuickMessageRow";
import { useI18n } from "../../i18n";
import {
  localDayKey,
  followInboxEnd,
  refreshHistory,
  routeId,
  validMessages,
  type InboxMemory,
  type Message,
  type Page,
  type Route,
  type Thread,
} from "../../domain/parallel";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { profilesIpc } from "../../infrastructure/ipc/profiles";
import { loadNotifyPrefs } from "../../utils/notifyPrefs";

interface Props {
  route: Route;
  thread: Thread;
  owner: string;
  ownerColor: string;
  ownerBg: string;
  isActiveAccount: boolean;
  memory: InboxMemory;
  revision: object;
  recallMode: RecalledMessageDisplayMode;
  refresh: () => void;
  onOpenMainThread?: (threadId: string) => void;
}

export function QuickChat({
  route,
  thread,
  owner,
  ownerColor,
  ownerBg,
  isActiveAccount,
  memory,
  revision,
  recallMode,
  refresh,
  onOpenMainThread,
}: Props) {
  const { t } = useI18n();
  const id = routeId(route);
  const [page, setPage] = useState<Page>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const [paging, setPaging] = useState(false);
  const [marking, setMarking] = useState(false);
  const [replyTarget, setReplyTarget] = useState<Message | null>(() => memory.replies.get(id) ?? null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const [lightbox, setLightbox] = useState<{ msgId: string; src: string; caption?: string; recalled: boolean; mode: RecalledMessageDisplayMode } | null>(null);

  const scroll = useRef<HTMLDivElement>(null);
  const offset = useRef<number | undefined>(undefined);
  const scrollEnd = useRef(true);
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const box = scroll.current;
    const rows = content.current;
    if (!box || !rows || typeof ResizeObserver === "undefined") return;
    // Media may acquire its intrinsic size after the page effect has run.
    const observer = new ResizeObserver(() => {
      if (followInboxEnd(scrollEnd.current, pagingRef.current, offset.current !== undefined)) {
        box.scrollTop = box.scrollHeight;
      }
    });
    observer.observe(rows);
    observer.observe(box);
    return () => observer.disconnect();
  }, [id]);
  const latestReq = useRef(0);
  const pageRef = useRef(page);
  pageRef.current = page;
  const pagingRef = useRef(false);
  const deferredRefreshRef = useRef(false);
  const olderReq = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      ++latestReq.current;
      ++olderReq.current;
    };
  }, [id]);

  useEffect(() => {
    if (pagingRef.current) {
      deferredRefreshRef.current = true;
      return;
    }
    deferredRefreshRef.current = false;
    const token = ++latestReq.current;
    const previous = pageRef.current;
    const request = previous
      ? refreshHistory(previous, before => parallelIpc.page(route, before, true),
          () => token === latestReq.current && aliveRef.current)
      : parallelIpc.page(route, null);
    void request
      .then((data) => {
        if (token !== latestReq.current || !aliveRef.current) return;
        const box = scroll.current;
        if (box) {
          scrollEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
        }
        setPage(data);
        setFailed(false);
      })
      .catch(() => {
        if (token !== latestReq.current || !aliveRef.current) return;
        setPage((prev) => prev);
        setFailed(true);
      });
    return () => {
      ++latestReq.current;
    };
  }, [id, revision, retry]);

  useEffect(() => {
    if (!page?.messages.some((m) => m.ttl > 0)) return;
    const timer = window.setInterval(() => {
      const box = scroll.current;
      if (box) {
        scrollEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
      }
      setPage((prev) => {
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
    if (!first || pagingRef.current) return;
    ++latestReq.current;
    const token = ++olderReq.current;
    setOlderFailed(false);
    pagingRef.current = true;
    setPaging(true);
    try {
      const data = await parallelIpc.page(route, [first.ts, first.id]);
      if (token !== olderReq.current || !aliveRef.current) return;
      const box = scroll.current;
      if (box) offset.current = box.scrollHeight - box.scrollTop;
      setPage((prev) => {
        if (!prev) return data;
        const seen = new Set(prev.messages.map((m) => m.id));
        const older = data.messages.filter((m) => !seen.has(m.id));
        return { more: data.more, messages: [...older, ...prev.messages] };
      });
      setFailed(false);
    } catch {
      if (token === olderReq.current && aliveRef.current) setOlderFailed(true);
    } finally {
      if (token === olderReq.current && aliveRef.current) {
        pagingRef.current = false;
        setPaging(false);
        if (deferredRefreshRef.current) {
          deferredRefreshRef.current = false;
          setRetry((n) => n + 1);
        }
      }
    }
  }

  async function handleReact(msg: Message, emoji = "❤️") {
    try {
      const reactions = await parallelIpc.react(route, msg.id, emoji);
      if (!aliveRef.current) return;
      setPage((prev) =>
        prev
          ? {
              ...prev,
              messages: prev.messages.map((m) => (m.id === msg.id ? { ...m, reactions } : m)),
            }
          : prev,
      );
    } catch {
      if (aliveRef.current) setFailed(true);
    }
  }

  async function handleSwitchProfile() {
    if (switching) return;
    setSwitching(true);
    setSwitchError("");
    try {
      const prefs = loadNotifyPrefs();
      await profilesIpc.activate(route.key, {
        direct: prefs.enabled && prefs.notifyDirect,
        group: prefs.enabled && prefs.notifyGroup,
      });
    } catch (e) {
      if (aliveRef.current) {
        setSwitchError(String(e));
        setSwitching(false);
      }
    }
  }

  const visibleMessages = inboxTimeline(validMessages(page?.messages ?? [], Date.now()), recallMode);
  const currentReply = replyTarget && visibleMessages.find(m => m.id === replyTarget.id && !m.recalled);
  const previewValid = lightbox && lightbox.mode === recallMode &&
    visibleMessages.some(m => m.id === lightbox.msgId && m.recalled === lightbox.recalled);
  useEffect(() => {
    if (replyTarget && page && !currentReply) {
      memory.replies.delete(id);
      setReplyTarget(null);
    }
    if (lightbox && !previewValid) setLightbox(null);
  }, [id, replyTarget, page, currentReply, memory, lightbox, previewValid]);
  const now = Date.now();
  const kindLabel =
    thread.kind === "group"
      ? t("parallelGroupBadge")
      : thread.kind === "cloud"
        ? t("parallelCloudBadge")
        : "";

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header
        className="flex h-14 shrink-0 items-center gap-3 px-4"
        style={{ background: "var(--bg-surface)", borderBottom: "1px solid var(--border-subtle)" }}
      >
        <ThreadAvatar
          title={thread.title || thread.id}
          avatar={thread.avatar}
          kind={thread.kind}
          size={38}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="chat-header-title truncate font-semibold" style={{ color: "var(--text-primary)" }}>
              {thread.title || thread.id}
            </h3>
            {kindLabel && (
              <span
                className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}
              >
                {kindLabel}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs">
            <span
              className="inline-flex max-w-[200px] items-center gap-1.5 truncate rounded-full px-2 py-0.5 text-[11px] font-medium"
              style={{ background: ownerBg, color: ownerColor }}
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: ownerColor }} />
              <span className="truncate">{owner}</span>
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {page && thread.unread > 0 && (
            <button
              type="button"
              disabled={marking}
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
              }}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition disabled:opacity-50"
              style={{
                background: "var(--bg-sidebar)",
                color: "var(--text-primary)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {marking ? <Loader2 size={13} className="animate-spin" /> : <CheckCheck size={14} />}
              <span>{t("parallelRead")}</span>
            </button>
          )}
          {isActiveAccount && onOpenMainThread ? (
            <button
              type="button"
              onClick={() => onOpenMainThread(route.thread)}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition"
              style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
              title={t("parallelOpenInMain")}
            >
              <ExternalLink size={13} />
              <span>{t("parallelOpenInMain")}</span>
            </button>
          ) : (
            !isActiveAccount &&
            profilesIpc.available() && (
              <button
                type="button"
                onClick={() => {
                  setConfirmSwitch((v) => !v);
                  setSwitchError("");
                }}
                className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition"
                style={{
                  background: "var(--bg-sidebar)",
                  color: "var(--accent)",
                  border: "1px solid var(--border-subtle)",
                }}
                title={t("parallelSwitchHere")}
              >
                <ArrowRightLeft size={13} />
                <span>{t("parallelSwitchHere")}</span>
              </button>
            )
          )}
        </div>
      </header>

      {confirmSwitch && !isActiveAccount && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs"
          style={{ background: "var(--bg-sidebar)", borderBottom: "1px solid var(--border-subtle)" }}
        >
          <span style={{ color: "var(--text-secondary)" }}>
            {switchError || t("parallelSwitchConfirm")}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={switching}
              onClick={() => {
                setConfirmSwitch(false);
                setSwitchError("");
              }}
              className="hover-menu rounded-lg px-2.5 py-1 font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              disabled={switching}
              onClick={() => void handleSwitchProfile()}
              className="rounded-lg px-2.5 py-1 font-semibold transition disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
            >
              {switching ? t("profilesPending") : t("profilesSwitch")}
            </button>
          </div>
        </div>
      )}

      {(failed || olderFailed) && page && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-4 py-1.5 text-xs"
          style={{
            background: "rgba(239,68,68,0.12)",
            color: "var(--danger-text)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <span>{t("parallelFailed")}</span>
          <button
            type="button"
            onClick={() => olderFailed ? void earlier() : setRetry(n => n + 1)}
            className="inline-flex items-center gap-1 font-semibold underline"
          >
            <RotateCcw size={12} />
            {t("parallelRetry")}
          </button>
        </div>
      )}

      <div
        ref={scroll}
        onScroll={() => {
          const box = scroll.current;
          if (box) scrollEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 48;
        }}
        className="flex-1 overflow-y-auto px-5 py-4"
        style={{ background: "var(--bg-stage)" }}
      >
        {!page && (
          <div
            className="flex h-full flex-col items-center justify-center gap-2 text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            {failed ? (
              <>
                <p>{t("parallelLocked")}</p>
                <button
                  type="button"
                  onClick={() => setRetry(n => n + 1)}
                  className="hover-menu mt-1 inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <RotateCcw size={13} />
                  {t("parallelRetry")}
                </button>
              </>
            ) : (
              <>
                <Loader2 size={20} className="animate-spin" style={{ color: "var(--accent)" }} />
                <span>{t("loading")}</span>
              </>
            )}
          </div>
        )}

        {page?.more && (
          <div className="mb-3 flex justify-center">
            <button
              type="button"
              disabled={paging}
              onClick={() => void earlier()}
              className="hover-menu inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition disabled:opacity-60"
              style={{
                background: "var(--bg-surface)",
                color: "var(--text-secondary)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {paging && <Loader2 size={12} className="animate-spin" />}
              <span>{t("parallelOlder")}</span>
            </button>
          </div>
        )}

        {page && !visibleMessages.length && (
          <p className="py-10 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
            {t("parallelEmpty")}
          </p>
        )}

        <div ref={content} className="flow-root">
        {visibleMessages.map((m, idx) => {
          const prev = idx > 0 ? visibleMessages[idx - 1] : undefined;
          const showDayDivider = !prev || localDayKey(prev.ts) !== localDayKey(m.ts);
          const groupedWithPrev =
            !showDayDivider &&
            Boolean(prev) &&
            prev!.outgoing === m.outgoing &&
            (prev!.senderId ? prev!.senderId === m.senderId : prev!.sender === m.sender) &&
            m.ts - prev!.ts < 5 * 60_000;

          return (
            <QuickMessageRow
              key={JSON.stringify([m.id, m.recalled, recallMode])}
              recallMode={recallMode}
              message={m}
              route={route}
              now={now}
              showDayDivider={showDayDivider}
              groupedWithPrev={groupedWithPrev}
              copied={copiedId === m.id}
              onReact={(msg, emoji) => void handleReact(msg, emoji)}
              onReply={(msg) => {
                memory.replies.set(id, msg);
                setReplyTarget(msg);
              }}
              onCopy={(msg) => {
                void navigator.clipboard?.writeText(msg.text);
                setCopiedId(msg.id);
                window.setTimeout(() => setCopiedId((c) => (c === msg.id ? null : c)), 1400);
              }}
              onPreview={payload => setLightbox({ ...payload, recalled: m.recalled, mode: recallMode })}
            />
          );
        })}
        </div>
      </div>

      <QuickComposer
        route={route}
        owner={owner}
        ownerColor={ownerColor}
        memory={memory}
        replyTarget={currentReply ?? null}
        onClearReply={() => setReplyTarget(null)}
      />

      {lightbox && previewValid && (
        <QuickLightbox
          route={route}
          msgId={lightbox.msgId}
          initialSrc={lightbox.src}
          caption={lightbox.caption}
          onClose={() => setLightbox(null)}
        />
      )}
    </section>
  );
}
