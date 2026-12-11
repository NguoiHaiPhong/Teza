import { useEffect } from "react";
import { Smartphone, X, Zap } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  ConnectionStatus,
  LocalMediaRelinkProgressDto,
  PhoneSyncStatusDto,
} from "../types";
import { isImeComposingEvent } from "../utils/searchNormalize";
import PhoneHistorySyncPanel from "./PhoneHistorySyncPanel";

interface Props {
  open: boolean;
  isLocked?: boolean;
  connStatus: ConnectionStatus;
  postLoginPrompt?: boolean;
  initialSyncStatus?: PhoneSyncStatusDto | null;
  initialRelinkProgress?: LocalMediaRelinkProgressDto | null;
  onClose: () => void;
  onStorageStatsChanged?: () => void;
}

export default function PhoneSyncModal({
  open,
  isLocked = false,
  connStatus,
  postLoginPrompt = false,
  initialSyncStatus,
  initialRelinkProgress,
  onClose,
  onStorageStatsChanged,
}: Props) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, isLocked, onClose]);

  if (!open) return null;

  const showFastBanner = Boolean(
    postLoginPrompt && initialSyncStatus?.has_temp_key && !initialSyncStatus?.active,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t("phoneSyncModalTitle")}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Smartphone className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold">{t("phoneSyncModalTitle")}</h3>
              <p className="truncate text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("phoneSyncModalSubtitle")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="hover-menu flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {showFastBanner && (
            <div
              className="flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-xs"
              style={{
                background: "rgba(16, 185, 129, 0.12)",
                border: "1px solid rgba(16, 185, 129, 0.3)",
                color: "var(--text-primary)",
              }}
            >
              <Zap
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: "var(--status-success-text, #34d399)" }}
              />
              <div className="space-y-0.5">
                <div
                  className="font-semibold"
                  style={{ color: "var(--status-success-text, #34d399)" }}
                >
                  {t("phoneSyncPostLoginBannerTitle")}
                </div>
                <div className="leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                  {t("phoneSyncPostLoginBannerDesc")}
                </div>
              </div>
            </div>
          )}

          <PhoneHistorySyncPanel
            connStatus={connStatus}
            initialSyncStatus={initialSyncStatus}
            initialRelinkProgress={initialRelinkProgress}
            onStorageStatsChanged={onStorageStatsChanged}
          />
        </div>
      </div>
    </div>
  );
}
