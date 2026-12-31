import { Suspense, lazy } from "react";
import {
    ArchiveRestore, Cloud,
    Download, Loader2, Phone, Shield, Upload
} from "lucide-react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";

import type { SettingsModalProps, SettingsTab, CanonicalSettingsTab } from "./types";
import { SubTabBar } from "./Controls";

const CloudStoragePanel = lazy(() => import("../../components/CloudStoragePanel"));
const PhoneHistorySyncPanel = lazy(() => import("../../components/PhoneHistorySyncPanel"));

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  selectSubTab: (tab: CanonicalSettingsTab, subTab: string) => void;
  relayCfg: SettingsModalProps["relayCfg"];
  requestTabChange: (tab: SettingsTab, targetSettingId?: string) => void;
  connStatus: SettingsModalProps["connStatus"];
  initialPhoneSyncStatus: Exclude<SettingsModalProps["initialPhoneSyncStatus"], undefined>;
  initialPhoneRelinkProgress: Exclude<SettingsModalProps["initialPhoneRelinkProgress"], undefined>;
  onOpenLocalHistoryBackup: SettingsModalProps["onOpenLocalHistoryBackup"];
  handleRefreshStorageStats: () => Promise<void>;
}

export function SyncPage({
  getSubTab, selectSubTab, relayCfg, requestTabChange, connStatus, initialPhoneSyncStatus,
  initialPhoneRelinkProgress, onOpenLocalHistoryBackup, handleRefreshStorageStats,
}: Props) {
  const { t } = useI18n();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("sync-backup")}
        onSelect={(id) => selectSubTab("sync-backup", id)}
        items={[
          { id: "gdrive", label: t("subTabSyncGDrive"), icon: Cloud },
          { id: "phone-sync", label: t("subTabSyncPhone"), icon: Phone },
          { id: "local-backup", label: t("subTabSyncLocalBackup"), icon: ArchiveRestore },
        ]}
      />
      <div className="space-y-5 p-5">
        {getSubTab("sync-backup") === "gdrive" && (
          <section data-setting-id="storage-gdrive" className="space-y-2">
            <h5
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              <Cloud className="h-3.5 w-3.5" />
              {t("storageCloudSectionTitle")}
            </h5>
            <Suspense
              fallback={
                <div
                  className="flex items-center justify-center gap-2 rounded-xl p-5 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    style={{ color: "var(--accent)" }}
                  />
                  <span>{t("storageLoading")}</span>
                </div>
              }
            >
              <CloudStoragePanel
                relayEnabled={Boolean(relayCfg?.enabled)}
                onOpenNetworkTab={() => requestTabChange("network")}
                onLockVault={async () => {
                  await bridge.gdriveLockVault();
                }}
              />
            </Suspense>
          </section>
        )}

        {getSubTab("sync-backup") === "phone-sync" && (
          <section data-setting-id="storage-phone-sync" className="space-y-2">
            <h5
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              <Phone className="h-3.5 w-3.5" />
              {t("phoneSyncSectionHeading")}
            </h5>
            <Suspense
              fallback={
                <div
                  className="flex items-center justify-center gap-2 rounded-xl p-5 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    style={{ color: "var(--accent)" }}
                  />
                  <span>{t("storageLoading")}</span>
                </div>
              }
            >
              <PhoneHistorySyncPanel
                connStatus={connStatus}
                initialSyncStatus={initialPhoneSyncStatus}
                initialRelinkProgress={initialPhoneRelinkProgress}
                onStorageStatsChanged={() => void handleRefreshStorageStats()}
              />
            </Suspense>
          </section>
        )}

        {getSubTab("sync-backup") === "local-backup" && (
          <section data-setting-id="storage-local-backup" className="space-y-2">
            <h5
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              <ArchiveRestore className="h-3.5 w-3.5" />
              {t("storageLocalBackupHeading")}
            </h5>
            <div
              className="space-y-3 rounded-xl p-3.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium">
                    {t("storageLocalBackupTitle")}
                  </span>
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    <Shield className="h-3 w-3" />
                    {t("localBackupSecurityBadge")}
                  </span>
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("storageLocalBackupDesc")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!onOpenLocalHistoryBackup}
                  onClick={() => onOpenLocalHistoryBackup?.("export")}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("storageLocalBackupExportBtn")}</span>
                </button>
                <button
                  type="button"
                  disabled={!onOpenLocalHistoryBackup}
                  onClick={() => onOpenLocalHistoryBackup?.("import")}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                  style={{
                    background: "var(--chip-bg)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--chip-border)",
                  }}
                >
                  <Upload className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  <span>{t("storageLocalBackupImportBtn")}</span>
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
