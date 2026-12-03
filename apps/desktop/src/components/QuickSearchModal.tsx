import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Lock, Search, UserPlus, X } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { MessageDto, ThreadDto } from "../types";
import { isImeComposingEvent, scoreSearchMatch } from "../utils/searchNormalize";
import { looksLikePhoneQuery } from "../utils/threadState";
import { ThreadAvatar } from "./ThreadAvatar";

interface Props {
  open: boolean;
  isLocked?: boolean;
  threads: ThreadDto[];
  onClose: () => void;
  onSelectMessage: (msg: MessageDto) => void;
  onSelectThread?: (threadId: string) => void;
  onRequestUnlockHiddenThread?: (thread: ThreadDto) => void;
  onFindPhone?: (phone: string) => void;
}

function formatResultTime(ts: number, locale: string): string {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  return new Date(ms).toLocaleString(locale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function QuickSearchModal({
  open,
  isLocked = false,
  threads,
  onClose,
  onSelectMessage,
  onSelectThread,
  onRequestUnlockHiddenThread,
  onFindPhone,
}: Props) {
  const { lang, locale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MessageDto[]>([]);
  const [resultsQuery, setResultsQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const hiddenThreadIds = useMemo(() => {
    const set = new Set<string>();
    for (const th of threads) {
      if (th.is_hidden) set.add(th.id);
    }
    return set;
  }, [threads]);

  const trimmedQuery = query.trim();
  const resultsAreFresh = Boolean(trimmedQuery) && resultsQuery === trimmedQuery;
  const freshResults = useMemo(
    () => (resultsAreFresh ? results.filter((hit) => !hiddenThreadIds.has(hit.thread_id)) : []),
    [resultsAreFresh, results, hiddenThreadIds],
  );

  const threadTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const th of threads) {
      if (!th.is_hidden) {
        map.set(th.id, th.title);
      }
    }
    return map;
  }, [threads]);

  const showPhoneLookup = Boolean(onFindPhone && looksLikePhoneQuery(trimmedQuery));

  const matchedThreads = useMemo(() => {
    if (!trimmedQuery || (!onSelectThread && !onRequestUnlockHiddenThread)) return [];
    const scored: Array<{ th: ThreadDto; score: number }> = [];
    for (const th of threads) {
      if (th.is_hidden && !onRequestUnlockHiddenThread) continue;
      // For hidden threads, only match against title/id (never leak hidden message preview).
      const titleScore = scoreSearchMatch(`${th.title}\n${th.id}`, trimmedQuery);
      const previewScore =
        !th.is_hidden && titleScore === 0 ? scoreSearchMatch(th.last_preview || "", trimmedQuery) * 0.5 : 0;
      const best = Math.max(titleScore, previewScore);
      if (best > 0) {
        scored.push({ th, score: best });
      }
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        (a.th.is_hidden ? 1 : 0) - (b.th.is_hidden ? 1 : 0) ||
        b.th.last_ts - a.th.last_ts,
    );
    return scored.slice(0, 30).map((item) => item.th);
  }, [threads, trimmedQuery, onSelectThread, onRequestUnlockHiddenThread]);

  const phoneOffset = showPhoneLookup ? 1 : 0;
  const msgOffset = phoneOffset + matchedThreads.length;
  const totalItems = msgOffset + freshResults.length;
  const safeActiveIndex = totalItems > 0 ? Math.min(activeIndex, totalItems - 1) : 0;

  const resetState = useCallback(() => {
    setQuery("");
    setResults([]);
    setResultsQuery("");
    setSearching(false);
    setActiveIndex(0);
  }, []);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [onClose, resetState]);

  const handleSelectHit = useCallback(
    (hit: MessageDto) => {
      resetState();
      onSelectMessage(hit);
      onClose();
    },
    [onClose, onSelectMessage, resetState],
  );

  const handleSelectMatchedThread = useCallback(
    (thread: ThreadDto) => {
      if (thread.is_hidden) {
        if (!onRequestUnlockHiddenThread) return;
        resetState();
        onClose();
        onRequestUnlockHiddenThread(thread);
        return;
      }
      if (!onSelectThread) return;
      resetState();
      onSelectThread(thread.id);
      onClose();
    },
    [onClose, onRequestUnlockHiddenThread, onSelectThread, resetState],
  );

  const handleSelectPhoneLookup = useCallback(() => {
    if (!onFindPhone || !trimmedQuery) return;
    const phone = trimmedQuery;
    resetState();
    onClose();
    onFindPhone(phone);
  }, [onFindPhone, trimmedQuery, resetState, onClose]);

  useEffect(() => {
    if (!open) {
      resetState();
      return;
    }
    let cancelled = false;
    setActiveIndex(0);
    if (!trimmedQuery) {
      setResults([]);
      setResultsQuery("");
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      void bridge
        .searchGlobal(trimmedQuery)
        .then((hits) => {
          if (cancelled) return;
          setResults(hits);
          setResultsQuery(trimmedQuery);
          setSearching(false);
        })
        .catch(() => {
          if (cancelled) return;
          setResults([]);
          setResultsQuery(trimmedQuery);
          setSearching(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, trimmedQuery, resetState]);

  useEffect(() => {
    if (!open || totalItems === 0) return;
    const el = itemRefs.current[safeActiveIndex];
    el?.scrollIntoView({ block: "nearest" });
  }, [open, safeActiveIndex, totalItems]);

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, handleClose]);

  if (!open) return null;

  itemRefs.current.length = totalItems;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-20 backdrop-blur-xs"
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("globalSearchTitle")}
        className="w-full max-w-xl overflow-hidden rounded-2xl shadow-2xl"
        style={{ background: "var(--bg-panel-solid)", border: "1px solid var(--border-subtle)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {searching ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" style={{ color: "var(--accent)" }} />
          ) : (
            <Search className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
          )}
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isLocked || isImeComposingEvent(e)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                handleClose();
              } else if (e.key === "ArrowDown" && totalItems > 0) {
                e.preventDefault();
                setActiveIndex((i) => (i + 1) % totalItems);
              } else if (e.key === "ArrowUp" && totalItems > 0) {
                e.preventDefault();
                setActiveIndex((i) => (i - 1 + totalItems) % totalItems);
              } else if (e.key === "Enter" && totalItems > 0) {
                e.preventDefault();
                if (showPhoneLookup && safeActiveIndex === 0) {
                  handleSelectPhoneLookup();
                } else if (safeActiveIndex < msgOffset) {
                  const chosenThread = matchedThreads[safeActiveIndex - phoneOffset];
                  if (chosenThread) handleSelectMatchedThread(chosenThread);
                } else if (resultsAreFresh) {
                  const chosenMsg = freshResults[safeActiveIndex - msgOffset];
                  if (chosenMsg) handleSelectHit(chosenMsg);
                }
              }
            }}
            placeholder={t("quickSearchPlaceholder")}
            className="w-full bg-transparent text-[15px] outline-none"
          />
          <button
            type="button"
            onClick={handleClose}
            className="hover-menu rounded p-1"
            title={t("close")}
          >
            <X className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2">
          {showPhoneLookup && (
            <button
              ref={(el) => {
                itemRefs.current[0] = el;
              }}
              type="button"
              onMouseEnter={() => setActiveIndex(0)}
              onClick={handleSelectPhoneLookup}
              className="hover-menu mb-1.5 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
                outline: safeActiveIndex === 0 ? "1px solid var(--accent)" : "none",
              }}
            >
              <UserPlus className="h-4 w-4 shrink-0" />
              <span>{t("findFriendByPhonePrompt", { query: trimmedQuery })}</span>
            </button>
          )}
          {matchedThreads.length > 0 && (
            <div className="mb-1.5">
              <div
                className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("quickSearchThreadsSection")}
              </div>
              {matchedThreads.map((th, idx) => {
                const combinedIdx = phoneOffset + idx;
                const selected = combinedIdx === safeActiveIndex;
                return (
                  <button
                    key={th.id}
                    ref={(el) => {
                      itemRefs.current[combinedIdx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIndex(combinedIdx)}
                    onClick={() => handleSelectMatchedThread(th)}
                    className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition"
                    style={{
                      background: selected ? "var(--bg-hover)" : "transparent",
                    }}
                  >
                    <ThreadAvatar avatar={th.avatar} title={th.title} kind={th.kind} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[14px] font-semibold">{th.title}</span>
                        {th.is_hidden && (
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                          >
                            <Lock className="h-2.5 w-2.5" />
                            <span>
                              {lang === "en" ? "Hidden" : lang === "ko" ? "숨김" : "Đã ẩn"}
                            </span>
                          </span>
                        )}
                        {th.is_archived && !th.is_hidden && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                          >
                            {t("archivedBadge")}
                          </span>
                        )}
                      </div>
                      {th.is_hidden ? (
                        <div
                          className="truncate text-[12px] italic"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {lang === "en"
                            ? "Hidden chat — enter PIN to unlock"
                            : lang === "ko"
                              ? "숨긴 대화 — PIN 입력 후 열기"
                              : "Trò chuyện ẩn — Nhập mã PIN để mở"}
                        </div>
                      ) : (
                        th.last_preview && (
                          <div
                            className="truncate text-[12px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {th.last_preview}
                          </div>
                        )
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {!trimmedQuery ? (
            <p className="py-8 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
              {t("quickSearchHint")}
            </p>
          ) : searching || !resultsAreFresh ? (
            matchedThreads.length === 0 && !showPhoneLookup ? (
              <div
                className="flex items-center justify-center gap-2 py-8 text-[13px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                <span>{t("loading")}</span>
              </div>
            ) : null
          ) : matchedThreads.length === 0 && freshResults.length === 0 && !showPhoneLookup ? (
            <p className="py-8 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
              {t("quickSearchNoResults")}
            </p>
          ) : freshResults.length > 0 ? (
            <div>
              {matchedThreads.length > 0 && (
                <div
                  className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("quickSearchMessagesSection")}
                </div>
              )}
              {freshResults.map((m, idx) => {
                const combinedIdx = msgOffset + idx;
                const threadTitle = threadTitleMap.get(m.thread_id) || m.thread_id;
                const selected = combinedIdx === safeActiveIndex;
                return (
                  <button
                    key={`${m.thread_id}-${m.msg_id}`}
                    ref={(el) => {
                      itemRefs.current[combinedIdx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIndex(combinedIdx)}
                    onClick={() => handleSelectHit(m)}
                    className="hover-menu flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition"
                    style={{
                      background: selected ? "var(--bg-hover)" : "transparent",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <span className="flex min-w-0 items-center gap-1.5 truncate font-semibold" style={{ color: "var(--accent)" }}>
                        <span className="truncate">
                          {threadTitle}
                          <span className="font-normal" style={{ color: "var(--text-secondary)" }}>
                            {" · "}
                            {m.sender_name}
                          </span>
                        </span>
                        {m.is_recalled && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{
                              background: "rgba(245, 158, 11, 0.16)",
                              color: "var(--status-warn-text)",
                            }}
                          >
                            {t("recalledArchivedBadge")}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs" style={{ color: "var(--text-secondary)" }}>
                        {formatResultTime(m.ts, locale)}
                      </span>
                    </div>
                    <span className="truncate text-[15px]">{m.text}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
