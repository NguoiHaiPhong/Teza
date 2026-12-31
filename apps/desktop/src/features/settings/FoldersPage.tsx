import {
    ArrowDownCircle, Bookmark, FolderKanban, MessagesSquare
} from "lucide-react";
import { useI18n } from "../../i18n";

import type { SettingsModalProps } from "./types";
import { ToggleRow } from "./Controls";

interface Props {
  customFoldersCount: SettingsModalProps["customFoldersCount"];
  onClose: SettingsModalProps["onClose"];
  onOpenFoldersModal: SettingsModalProps["onOpenFoldersModal"];
  railDisplayMode: SettingsModalProps["railDisplayMode"];
  onRailDisplayModeChange: SettingsModalProps["onRailDisplayModeChange"];
  hiddenBuiltInFolders: SettingsModalProps["hiddenBuiltInFolders"];
  onToggleBuiltInFolder: SettingsModalProps["onToggleBuiltInFolder"];
}

export function FoldersPage({
  customFoldersCount, onClose, onOpenFoldersModal, railDisplayMode, onRailDisplayModeChange,
  hiddenBuiltInFolders, onToggleBuiltInFolder,
}: Props) {
  const { t } = useI18n();
  return (
    <section data-setting-id="folders-manage" className="space-y-3 p-5">
      <h4
        className="text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("foldersSectionHeading")}
      </h4>
      <div
        className="flex items-center justify-between gap-3 rounded-xl p-4"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex items-center gap-3">
          <FolderKanban className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
          <div>
            <div className="text-[14px] font-semibold">
              {t("customFoldersCountText", { count: customFoldersCount })}
            </div>
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("customFoldersCountDesc")}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenFoldersModal();
          }}
          className="tf-btn shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold"
        >
          {t("manageFoldersBtn")}
        </button>
      </div>

      <h4
        data-setting-id="folders-rail-display"
        className="pt-2 text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("railDisplayHeading")}
      </h4>
      <div
        className="grid grid-cols-3 gap-2 rounded-xl p-2"
        style={{ background: "var(--bg-surface)" }}
      >
        {(
          [
            { id: "icon-text", label: t("railModeIconText") },
            { id: "icon-only", label: t("railModeIconOnly") },
            { id: "text-only", label: t("railModeTextOnly") },
          ] as const
        ).map((opt) => {
          const active = railDisplayMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onRailDisplayModeChange(opt.id)}
              className="rounded-lg px-3 py-2 text-xs font-semibold transition"
              style={{
                background: active ? "var(--bg-active)" : "var(--bg-sidebar)",
                color: active ? "var(--text-on-active)" : "var(--text-primary)",
                border: active
                  ? "1px solid var(--accent)"
                  : "1px solid var(--border-subtle)",
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <h4
        className="pt-2 text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        {t("builtInFoldersHeading")}
      </h4>
      <div className="space-y-1 rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
        {(
          [
            { id: "low_priority", label: t("folderLowPriority"), desc: t("builtInLowPriorityDesc"), icon: <ArrowDownCircle className="h-4 w-4" /> },
            { id: "all", label: t("folderAll"), desc: t("builtInAllDesc"), icon: <MessagesSquare className="h-4 w-4" /> },
            { id: "cloud", label: t("folderCloud"), desc: t("builtInCloudDesc"), icon: <Bookmark className="h-4 w-4" /> },
          ] as const
        ).map((item) => (
          <ToggleRow
            key={item.id}
            icon={item.icon}
            label={item.label}
            desc={item.desc}
            checked={!hiddenBuiltInFolders.includes(item.id)}
            onChange={() => onToggleBuiltInFolder(item.id)}
          />
        ))}
      </div>
    </section>
  );
}
