import { useEffect, useRef, useState } from "react";
import { Pencil, Trash2, X } from "lucide-react";
import { useI18n } from "../i18n";
import { ThreadAvatar } from "./ThreadAvatar";

export interface EditAliasTarget {
  uid: string;
  title: string;
  alias?: string;
  originalName?: string;
  avatar?: string;
}

export interface EditAliasModalProps {
  target: EditAliasTarget | null;
  busy?: boolean;
  onClose: () => void;
  onSave: (uid: string, nextAlias: string) => Promise<void> | void;
}

export function EditAliasModal({
  target,
  busy = false,
  onClose,
  onSave,
}: EditAliasModalProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!target) return;
    setDraft(target.alias?.trim() || "");
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(id);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, busy, onClose]);

  if (!target) return null;

  const baseName = target.originalName?.trim() || target.title;
  const hasExistingAlias = Boolean(target.alias?.trim());

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    void onSave(target.uid, draft.trim());
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("contactAliasEditBtn")}
      data-testid="edit-alias-modal"
      className="fixed inset-0 z-[72] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="teza-anim-pop w-full max-w-md overflow-hidden rounded-2xl p-5 shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 font-semibold">
            <Pencil className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="truncate text-[15px]">{t("contactAliasEditBtn")}</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title={t("close")}
            className="hover-menu rounded-lg p-1 transition disabled:opacity-50"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="mt-3.5 flex items-center gap-3 rounded-xl px-3 py-2.5"
          style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
        >
          <ThreadAvatar
            avatar={target.avatar || ""}
            title={baseName}
            kind="direct"
            size="sm"
            userId={target.uid}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold">{baseName}</div>
            {hasExistingAlias && (
              <div className="truncate text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("contactAliasCurrentLabel", { alias: target.alias?.trim() || "" })}
              </div>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div>
            <input
              ref={inputRef}
              type="text"
              maxLength={60}
              disabled={busy}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t("contactAliasPlaceholder")}
              data-testid="edit-alias-input"
              className="w-full rounded-xl px-3.5 py-2.5 text-[14px] outline-none transition focus:ring-2"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            <p className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
              {t("contactAliasHint")}
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            {hasExistingAlias ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSave(target.uid, "")}
                data-testid="edit-alias-clear-btn"
                className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ color: "var(--danger-text)" }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("contactAliasClearBtn")}</span>
              </button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("cancel")}
              </button>
              <button
                type="submit"
                disabled={busy}
                data-testid="edit-alias-save-btn"
                className="tf-btn rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {t("save")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
