import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Contact, Loader2, Phone, Search, Send, X } from "lucide-react";
import { useI18n } from "../i18n";
import { isImeComposingEvent, matchesSearchQuery } from "../utils/searchNormalize";
import { ThreadAvatar } from "./ThreadAvatar";

export interface ContactCardCandidate {
  userId: string;
  displayName: string;
  avatar: string;
  isSelf?: boolean;
}

interface Props {
  open: boolean;
  isLocked?: boolean;
  threadTitle: string;
  candidates: ContactCardCandidate[];
  onClose: () => void;
  onSubmit: (contact: ContactCardCandidate, phoneNumber: string) => Promise<void>;
}

export function SendContactCardModal({
  open,
  isLocked = false,
  threadTitle,
  candidates,
  onClose,
  onSubmit,
}: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      sendingRef.current = false;
      setSending(false);
      return;
    }
    sendingRef.current = false;
    setSending(false);
    setQuery("");
    setSelectedUid(candidates[0]?.userId ?? null);
    setPhoneNumber("");
    setError(null);
    window.setTimeout(() => searchRef.current?.focus(), 40);
  }, [open, candidates]);

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isLocked || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!sending && !sendingRef.current) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, sending, onClose]);

  const filteredCandidates = useMemo(() => {
    const q = query.trim();
    if (!q) return candidates;
    return candidates.filter((c) => matchesSearchQuery(`${c.displayName}\n${c.userId}`, q));
  }, [candidates, query]);

  const selectedContact = useMemo(
    () =>
      candidates.find((c) => c.userId === selectedUid) ??
      filteredCandidates[0] ??
      null,
    [candidates, filteredCandidates, selectedUid],
  );

  if (!open) return null;

  const handleRequestClose = () => {
    if (sending || sendingRef.current) return;
    onClose();
  };

  const handleConfirmSend = async () => {
    if (!selectedContact || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      await onSubmit(selectedContact, phoneNumber.trim());
      if (mountedRef.current) {
        onClose();
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(String(err).replace(/^Error:\s*/i, "").trim() || String(err));
      }
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) {
        setSending(false);
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="send-contact-card-modal"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={handleRequestClose}
    >
      <div
        className="teza-anim-pop flex max-h-[84vh] w-full max-w-md flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-4 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Contact className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">
                {t("sendContactCardModalTitle")}
              </div>
              <div className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {threadTitle}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={sending}
            onClick={handleRequestClose}
            title={t("close")}
            className="rounded-lg p-1 hover:bg-white/10 disabled:opacity-45"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="shrink-0 px-4 pt-3">
          <div
            className="flex items-center gap-2 rounded-xl px-3 py-2"
            style={{
              background: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <Search className="h-4 w-4 shrink-0 opacity-65" />
            <input
              ref={searchRef}
              type="text"
              data-testid="contact-card-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("sendContactCardSearchPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              style={{ color: "var(--text-primary)" }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                title={t("clearSearchTitle")}
                className="rounded p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2.5">
          {filteredCandidates.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("sendContactCardEmpty")}
            </div>
          ) : (
            <div className="space-y-1">
              {filteredCandidates.map((c) => {
                const isSelected = selectedContact?.userId === c.userId;
                return (
                  <button
                    key={c.userId}
                    type="button"
                    data-testid={`contact-card-option-${c.userId}`}
                    onClick={() => setSelectedUid(c.userId)}
                    onDoubleClick={() => {
                      setSelectedUid(c.userId);
                      void handleConfirmSend();
                    }}
                    className="hover-menu flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition"
                    style={
                      isSelected
                        ? {
                            background: "var(--accent-soft)",
                            border: "1px solid var(--accent)",
                          }
                        : {
                            background: "transparent",
                            border: "1px solid transparent",
                          }
                    }
                  >
                    <ThreadAvatar
                      avatar={c.avatar}
                      title={c.displayName}
                      kind="direct"
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold">{c.displayName}</span>
                        {c.isSelf && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--accent)",
                            }}
                          >
                            {t("sendContactCardSelfLabel")}
                          </span>
                        )}
                      </div>
                      <div
                        className="truncate font-mono text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        ID: {c.userId}
                      </div>
                    </div>
                    {isSelected && (
                      <span
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                        style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                      >
                        <Check className="h-3 w-3" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div
          className="shrink-0 space-y-2.5 px-4 py-3"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <div>
            <label
              className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              <Phone className="h-3 w-3" />
              <span>{t("sendContactCardPhoneOptionalLabel")}</span>
            </label>
            <input
              type="tel"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder={t("sendContactCardPhonePlaceholder")}
              className="w-full rounded-xl px-3 py-1.5 text-xs outline-none"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl px-3 py-2 text-xs"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={sending}
              onClick={handleRequestClose}
              className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium disabled:opacity-45"
              style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              data-testid="contact-card-submit-btn"
              disabled={!selectedContact || sending}
              onClick={() => void handleConfirmSend()}
              className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-45"
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>{t("sendContactCardSubmitBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
