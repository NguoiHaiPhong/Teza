import {
    Bell, Bot, Cloud, FolderKanban, HardDrive, Keyboard, Palette,
    Phone, Shield,
    SlidersHorizontal, User
} from "lucide-react";
import { type TranslationKey } from "../../i18n";

import type { SettingsTab, CanonicalSettingsTab } from "./types";
export function resolveCanonicalSettingsTarget(tab: SettingsTab): {
  tab: CanonicalSettingsTab;
  subTab?: string;
} {
  switch (tab) {
    case "zalo-privacy":
      return { tab: "security", subTab: "teza" };
    case "translate":
      return { tab: "ai", subTab: "translate" };
    case "webapps":
      return { tab: "system", subTab: "webapps" };
    case "network":
      return { tab: "system", subTab: "network" };
    case "local-api":
      return { tab: "system", subTab: "local-api" };
    default:
      return { tab };
  }
}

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

export const DEFAULT_SUB_TABS: Record<string, string> = {
  notifications: "general",
  appearance: "display",
  security: "passcode",
  storage: "vault",
  "sync-backup": "gdrive",
  ai: "assistant",
  system: "general",
};

export const SETTING_SUBTAB_MAP: Record<string, { tab: CanonicalSettingsTab; subTab: string }> = {
  "notify-general": { tab: "notifications", subTab: "general" },
  "notify-rules": { tab: "notifications", subTab: "general" },
  "notify-position": { tab: "notifications", subTab: "display" },
  "notify-privacy": { tab: "notifications", subTab: "display" },
  "notify-badge": { tab: "notifications", subTab: "display" },
  "appearance-language": { tab: "appearance", subTab: "display" },
  "appearance-theme": { tab: "appearance", subTab: "display" },
  "appearance-font-density": { tab: "appearance", subTab: "display" },
  "appearance-media-viewer": { tab: "appearance", subTab: "display" },
  "appearance-birthday-reminders": { tab: "appearance", subTab: "display" },
  "appearance-composer": { tab: "appearance", subTab: "composer" },
  "appearance-quick-messages": { tab: "appearance", subTab: "composer" },
  "appearance-blocked-stickers": { tab: "appearance", subTab: "stickers" },
  "privacy-passcode-shortcut": { tab: "security", subTab: "teza" },
  "typing-send": { tab: "security", subTab: "teza" },
  "typing-show": { tab: "security", subTab: "teza" },
  "teza-presence-share": { tab: "security", subTab: "teza" },
  "zalo-privacy-settings": { tab: "security", subTab: "zalo" },
  "system-passcode": { tab: "security", subTab: "passcode" },
  "system-hidden-chat-pin": { tab: "security", subTab: "hidden-pin" },
  "storage-vault": { tab: "storage", subTab: "vault" },
  "storage-klipy": { tab: "storage", subTab: "vault" },
  "storage-keep-recalled": { tab: "storage", subTab: "vault" },
  "storage-auto-download": { tab: "storage", subTab: "auto-download" },
  "storage-by-thread": { tab: "storage", subTab: "by-thread" },
  "storage-gdrive": { tab: "sync-backup", subTab: "gdrive" },
  "storage-phone-sync": { tab: "sync-backup", subTab: "phone-sync" },
  "storage-local-backup": { tab: "sync-backup", subTab: "local-backup" },
  "ai-assistant": { tab: "ai", subTab: "assistant" },
  "translate-config": { tab: "ai", subTab: "translate" },
  "ai-tts": { tab: "ai", subTab: "tts" },
  "system-tray-update": { tab: "system", subTab: "general" },
  "webapps-hub": { tab: "system", subTab: "webapps" },
  "network-relay": { tab: "system", subTab: "network" },
  "local-api-server": { tab: "system", subTab: "local-api" },
  "system-changelog": { tab: "system", subTab: "history" },
  "system-diagnostics": { tab: "system", subTab: "diagnostics" },
};
