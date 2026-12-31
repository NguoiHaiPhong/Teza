import {
    Bell, Bot, Cloud, FolderKanban, HardDrive, Keyboard, Palette,
    Phone, Shield,
    SlidersHorizontal, User
} from "lucide-react";
import { type TranslationKey } from "../../i18n";

import type { CanonicalSettingsTab } from "./types";
export {
  DEFAULT_SUB_TABS,
  SETTING_SUBTAB_MAP,
  resolveCanonicalSettingsTarget,
  resolveSettingsJumpSubTab,
} from "./targetResolver";

export const NAV_GROUPS: {
  id: string;
  labelKey: TranslationKey;
  tabs: { id: CanonicalSettingsTab; labelKey: TranslationKey; icon: typeof Bell }[];
}[] = [
  {
    id: "account-security",
    labelKey: "settingsGroupAccountSecurity",
    tabs: [
      { id: "account", labelKey: "tabAccount", icon: User },
      { id: "security", labelKey: "tabSecurity", icon: Shield },
    ],
  },
  {
    id: "experience",
    labelKey: "settingsGroupExperience",
    tabs: [
      { id: "appearance", labelKey: "tabAppearance", icon: Palette },
      { id: "notifications", labelKey: "tabNotifications", icon: Bell },
      { id: "folders", labelKey: "tabFolders", icon: FolderKanban },
      { id: "shortcuts", labelKey: "tabShortcuts", icon: Keyboard },
    ],
  },
  {
    id: "data-sync",
    labelKey: "settingsGroupDataSync",
    tabs: [
      { id: "storage", labelKey: "settingsTabStorage", icon: HardDrive },
      { id: "sync-backup", labelKey: "tabSyncBackup", icon: Cloud },
    ],
  },
  {
    id: "tools-system",
    labelKey: "settingsGroupToolsSystem",
    tabs: [
      { id: "ai", labelKey: "tabAiAssistant", icon: Bot },
      { id: "calls", labelKey: "tabCalls", icon: Phone },
      { id: "system", labelKey: "tabSystem", icon: SlidersHorizontal },
    ],
  },
];

export const NAV_TABS = NAV_GROUPS.flatMap((group) => group.tabs);
