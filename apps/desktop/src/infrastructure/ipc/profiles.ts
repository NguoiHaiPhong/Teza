import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./runtime.ts";

export interface ProfileRow {
  key: string;
  uid: string;
  name: string;
  avatar: string;
  label: string;
  includeInMerged: boolean;
  active: boolean;
  coordinator?: boolean;
  home: boolean;
  signedIn: boolean;
  background: boolean;
  connected: boolean;
  notice: number;
}

export interface SharedUiPrefs {
  fontSize?: "sm" | "md" | "lg" | "xl";
  density?: "comfortable" | "compact";
  theme?: string;
  systemTheme?: string;
  lang?: "vi" | "en" | "ko";
}

export interface WorkspaceBotBadge {
  botEnabled: boolean;
  emergencyStopped: boolean;
  profileKey: string;
  pendingDrafts: number;
  openHandoffs: number;
  totalAttention: number;
}

export interface WorkspaceChrome {
  unreadByKey: Record<string, number>;
  bot: WorkspaceBotBadge;
}

export type WorkspaceRoute =
  | { kind: "account"; key: string; target?: { thread: string; epoch: number } }
  | { kind: "bot"; tab?: "overview" | "roles" | "memory" | "queue" }
  | { kind: "unified" | "manage" | "add" };

export const profilesIpc = {
  openWorkspace: (route: WorkspaceRoute) => invoke<void>("profile_workspace_open", { route }),
  syncWorkspaceChrome: (chrome: WorkspaceChrome) =>
    invoke<void>("profile_workspace_sync_chrome", { chrome }),
  getWorkspaceChrome: () => invoke<WorkspaceChrome | null>("profile_workspace_chrome"),
  onWorkspaceChrome: (fn: (chrome: WorkspaceChrome) => void) =>
    listen<WorkspaceChrome>("teza://workspace-chrome", event => fn(event.payload)),
  onWorkspaceThread: (fn: () => void) => listen("teza://workspace-thread", fn),
  onWorkspaceReturn: (fn: (route: WorkspaceRoute) => void) =>
    listen<WorkspaceRoute>("teza://workspace-return", event => fn(event.payload)),
  available: isTauri,
  list: async (): Promise<ProfileRow[]> => isTauri() ? invoke("profiles_list") : [
    { key: "home", uid: "10001", name: "Teza", avatar: "", label: "Chính", includeInMerged: true, active: true, home: true, signedIn: true, background: false, connected: false, notice: 0 },
    { key: "preview", uid: "10002", name: "Demo", avatar: "", label: "CSKH", includeInMerged: true, active: false, home: false, signedIn: true, background: true, connected: true, notice: 0 },
  ],
  background: (enabled: boolean, key?: string) =>
    invoke<void>("profiles_background", { enabled, key: key ?? null }),
  updateMeta: (key: string, patch: { label?: string; includeInMerged?: boolean }) =>
    invoke<void>("profiles_update_meta", {
      key,
      label: patch.label ?? null,
      includeInMerged: patch.includeInMerged ?? null,
    }),
  reorder: (keys: string[]) => invoke<void>("profiles_reorder", { keys }),
  getUiPrefs: async (): Promise<SharedUiPrefs> =>
    isTauri() ? invoke<SharedUiPrefs>("profiles_ui_prefs_get") : {},
  setUiPrefs: async (patch: SharedUiPrefs): Promise<SharedUiPrefs> =>
    isTauri() ? invoke<SharedUiPrefs>("profiles_ui_prefs_set", { patch }) : patch,
  activate: (key: string | null, rules: { direct: boolean; group: boolean }, notice?: number) =>
    invoke<void>("profiles_activate", { key, rules, notice: notice ?? null }),
  destination: () => isTauri() ? invoke<string | null>("profiles_destination") : Promise.resolve(null),
  onStatus: (fn: (slot: string) => void) =>
    listen<string>("teza://background-profile-status", event => fn(event.payload)),
  onInboxChanged: (fn: (slot: string) => void) =>
    listen<string>("teza://background-inbox-dirty", event => fn(event.payload)),
  resolveNotice: (key: string, serial: number) =>
    invoke<{ thread: string; epoch: number }>("parallel_notice", { key, serial }),
  onMessage: (fn: (slot: string) => void) =>
    listen<string>("teza://background-message", (event) => fn(event.payload)),
  forget: (key: string) => invoke<void>("profiles_forget", { key }),
};
