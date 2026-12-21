import { useEffect, useRef, useState } from "react";
import { Loader2, Pencil, X } from "lucide-react";
import { useI18n } from "../i18n";
import { GROUP_NAME_MAX_CHARS, validateGroupName } from "../utils/groupAdmin";
import { ThreadAvatar } from "./ThreadAvatar";

export interface EditGroupNameTarget {
  groupId: string;
  title: string;
  avatar?: string;
}

export interface EditGroupNameModalProps {
  target: EditGroupNameTarget | null;
  busy?: boolean;
  onClose: () => void;
  onSave: (groupId: string, nextName: string) => Promise<void>;
}

export function EditGroupNameModal({
  target,
  busy = false,
  onClose,
  onSave,
}: EditGroupNameModalProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!target) return;
    setDraft(target.title || "");
    setError(null);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const validation = validateGroupName(draft, true);
    if (!validation.ok) {
      setError(
        validation.reason === "too_long"
          ? t("groupAdminRenameTooLongError")
          : t("groupAdminRenameEmptyError"),
      );
      return;
    }
    if (validation.value === target.title.trim()) {
      onClose();
      return;
    }
    setError(null);
    try {
      await onSave(target.groupId, validation.value);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : String(err).replace(/^Error:\s*/i, "").trim();
      setError(msg || t("groupAdminSettingsSaveError"));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("groupAdminRenameBtn")}
      data-testid="edit-group-name-modal"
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
            <span className="truncate text-[15px]">{t("groupAdminRenameBtn")}</span>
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
            title={target.title}
            kind="group"
            size="sm"
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold">{target.title}</div>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div>
            <input
              ref={inputRef}
              type="text"
              maxLength={GROUP_NAME_MAX_CHARS}
              disabled={busy}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (error) setError(null);
              }}
              placeholder={t("groupAdminRenamePlaceholder")}
              aria-label={t("groupAdminRenameInputAria")}
              data-testid="edit-group-name-input"
              className="w-full rounded-xl px-3.5 py-2.5 text-[14px] outline-none transition focus:ring-2"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            {error && (
              <p
                role="alert"
                className="mt-1.5 text-[11.5px]"
                style={{ color: "var(--danger-text)" }}
              >
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="hover-menu rounded-xl px-4 py-2 text-xs font-medium transition disabled:opacity-50"
              style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
            >
              {t("groupAdminRenameCancelBtn")}
            </button>
            <button
              type="submit"
              disabled={busy}
              data-testid="edit-group-name-save-btn"
              className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t("groupAdminRenameSaveBtn")}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
