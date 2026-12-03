import { ArchiveRestore, Cloud, History, Loader2, X } from "lucide-react";
import { useI18n } from "../i18n";

export interface DirectHistoryRestoreBannerProps {
  gdriveBusy?: boolean;
  onRestoreGoogleDrive: () => void;
  onImportLocalBackup: () => void;
  onDismiss: () => void;
}

export function DirectHistoryRestoreBanner({
  gdriveBusy = false,
  onRestoreGoogleDrive,
  onImportLocalBackup,
  onDismiss,
}: DirectHistoryRestoreBannerProps) {
  const { t } = useI18n();

  return (
    <div
      data-testid="direct-history-restore-banner"
      className="mx-auto mb-3.5 mt-1 w-full max-w-[600px] rounded-2xl px-4 py-3.5 shadow-xs"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <History className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h4 className="text-[13.5px] font-semibold leading-snug">
              {t("historyRestoreBannerTitle")}
            </h4>
            <button
              type="button"
              onClick={onDismiss}
              title={t("historyRestoreDismissTitle")}
              aria-label={t("historyRestoreDismissTitle")}
              className="-mr-1 -mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition hover:opacity-85"
              style={{
                color: "var(--text-secondary)",
                background: "transparent",
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p
            className="mt-1 text-[12.5px] leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("historyRestoreBannerDesc")}
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={gdriveBusy}
              onClick={onRestoreGoogleDrive}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              style={{
                background: "var(--accent)",
                color: "var(--text-on-accent)",
              }}
            >
              {gdriveBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Cloud className="h-3.5 w-3.5" />
              )}
              <span>
                {gdriveBusy ? t("historyRestoreGDriveBusyBtn") : t("historyRestoreGDriveBtn")}
              </span>
            </button>

            <button
              type="button"
              onClick={onImportLocalBackup}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85"
              style={{
                background: "var(--chip-bg)",
                color: "var(--text-primary)",
                border: "1px solid var(--chip-border)",
              }}
            >
              <ArchiveRestore className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
              <span>{t("historyRestoreImportLocalBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
