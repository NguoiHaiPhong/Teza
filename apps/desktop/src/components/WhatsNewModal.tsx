import { useEffect } from "react";
import { Sparkles, X } from "lucide-react";
import { useI18n } from "../i18n";
import { formatReleaseDate, type PendingWhatsNewRecord } from "../utils/releaseNotes";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { ReleaseNotesView } from "./ReleaseNotesView";

interface Props {
  entry: PendingWhatsNewRecord | null;
  isLocked?: boolean;
  onClose: () => void;
}

export function WhatsNewModal({ entry, isLocked = false, onClose }: Props) {
  const { t, lang } = useI18n();

  useEffect(() => {
    if (!entry || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [entry, isLocked, onClose]);

  if (!entry || isLocked) return null;

  const formattedDate = formatReleaseDate(entry.date, lang);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("whatsNewModalTitle", { version: entry.version })}
        className="w-full max-w-lg overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <Sparkles className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
            <div className="min-w-0">
              <h3 className="truncate text-[16px] font-semibold">
                {t("whatsNewModalTitle", { version: entry.version })}
              </h3>
              <p className="truncate text-[12px]" style={{ color: "var(--text-secondary)" }}>
                {formattedDate
                  ? `${t("whatsNewModalSubtitle")} • ${formattedDate}`
                  : t("whatsNewModalSubtitle")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 hover:bg-black/10"
            title={t("close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div
            className="max-h-80 overflow-y-auto rounded-xl p-4"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <ReleaseNotesView body={entry.body} emptyText={t("updateNoReleaseNotes")} />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="tf-btn rounded-xl px-4 py-2 text-[14px] font-semibold"
            >
              {t("whatsNewGotItBtn")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
