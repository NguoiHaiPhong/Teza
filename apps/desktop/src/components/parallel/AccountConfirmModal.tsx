import { Loader2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type { ProfileRow } from "../../infrastructure/ipc/profiles";

export type AccountConfirmAction =
  | { kind: "add" }
  | { kind: "switch"; row: ProfileRow }
  | { kind: "forget"; row: ProfileRow };

export function AccountConfirmModal({
  action,
  busy,
  activeBackground,
  displayName,
  onCancel,
  onConfirm,
}: {
  action: AccountConfirmAction;
  busy: boolean;
  activeBackground: boolean;
  displayName: (row: ProfileRow) => string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const isForget = action.kind === "forget";

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="dashboard-confirm-dialog"
      className="fixed inset-x-0 top-9 bottom-0 z-[90] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl p-5 shadow-2xl"
        style={{
          background: "var(--bg-surface)",
          color: "var(--text-primary)",
          border: "1px solid var(--border-subtle)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold">
            {action.kind === "add" ? t("profilesNew") : displayName(action.row)}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="hover-menu rounded-lg p-1.5"
            aria-label={t("close")}
          >
            <X size={16} />
          </button>
        </div>
        <p className="mt-2.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {t(
            isForget
              ? "profilesKeep"
              : activeBackground
                ? "profilesReopenBg"
                : "profilesReopen",
          )}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            data-testid="dashboard-confirm-submit"
            disabled={busy}
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
            style={{
              background: isForget ? "#dc2626" : "var(--accent)",
              color: isForget ? "#ffffff" : "var(--text-on-accent)",
            }}
          >
            {busy && <Loader2 size={13} className="animate-spin" />}
            <span>
              {t(
                isForget
                  ? "profilesForget"
                  : busy
                    ? "profilesPending"
                    : action.kind === "add"
                      ? "profilesByQr"
                      : "profilesSwitch",
              )}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
