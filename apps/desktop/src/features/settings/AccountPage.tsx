import {
    LogOut
} from "lucide-react";
import { useI18n } from "../../i18n";
import { ThreadAvatar } from "../../components/ThreadAvatar";

import type { SettingsModalProps } from "./types";

interface Props {
  myProfile: SettingsModalProps["myProfile"];
  connStatus: SettingsModalProps["connStatus"];
  onClose: SettingsModalProps["onClose"];
  onOpenMyProfile: SettingsModalProps["onOpenMyProfile"];
  onLogout: SettingsModalProps["onLogout"];
}

export function AccountPage({
  myProfile, connStatus, onClose, onOpenMyProfile, onLogout,
}: Props) {
  const { t } = useI18n();
  return (
    <section data-setting-id="account-current" className="space-y-3 p-5">
      <h4
        className="text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("accountHeading")}
      </h4>
      <div
        className="flex items-center justify-between gap-3 rounded-xl p-4"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <ThreadAvatar
            avatar={myProfile?.avatar || ""}
            title={myProfile?.display_name || "Teza"}
            kind="direct"
            size="lg"
          />
          <div className="min-w-0">
            <div className="truncate text-[15px] font-bold">
              {myProfile?.display_name ||
                (myProfile?.uid ? t("accountFallbackName") : t("notSignedIn"))}
            </div>
            {myProfile?.uid && (
              <div className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                UID: {myProfile.uid}
              </div>
            )}
            <div className="mt-1 text-xs font-medium" style={{
              color:
                connStatus === "connected"
                  ? "var(--status-success-text)"
                  : connStatus === "connecting"
                    ? "var(--status-warn-text)"
                    : "var(--danger-text)",
            }}>
              {connStatus === "connected"
                ? t("onlineDot")
                : connStatus === "connecting"
                  ? t("connectingDot")
                  : t("reconnectingDot")}
            </div>
          </div>
        </div>
        {myProfile?.uid && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenMyProfile();
            }}
            className="hover-menu shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold"
            style={{
              border: "1px solid var(--border-subtle)",
              color: "var(--accent)",
            }}
          >
            {t("viewProfileBtn")}
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          onClose();
          onLogout();
        }}
        className="flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[13.5px] font-semibold transition hover:opacity-90"
        style={{
          background: "var(--danger-bg)",
          color: "var(--danger-text)",
        }}
      >
        <LogOut className="h-4 w-4" />
        <span>{t("logoutAccountBtn")}</span>
      </button>
    </section>
  );
}
