import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./runtime.ts";

export interface ProfileRow {
  key: string;
  name: string;
  active: boolean;
  home: boolean;
  signedIn: boolean;
  background: boolean;
  connected: boolean;
  notice: number;
}

export const profilesIpc = {
  available: isTauri,
  list: async (): Promise<ProfileRow[]> => isTauri() ? invoke("profiles_list") : [
    { key: "home", name: "Teza", active: true, home: true, signedIn: true, background: false, connected: false, notice: 0 },
    { key: "preview", name: "Demo", active: false, home: false, signedIn: true, background: true, connected: true, notice: 0 },
  ],
  background: (enabled: boolean) => invoke<void>("profiles_background", { enabled }),
  activate: (key: string | null, rules: { direct: boolean; group: boolean }, notice?: number) =>
    invoke<void>("profiles_activate", { key, rules, notice: notice ?? null }),
  destination: () => isTauri() ? invoke<string | null>("profiles_destination") : Promise.resolve(null),
  onInboxChanged: (fn: (slot: string) => void) =>
    listen<string>("teza://background-inbox-dirty", event => fn(event.payload)),
  resolveNotice: (key: string, serial: number) =>
    invoke<{ thread: string; epoch: number }>("parallel_notice", { key, serial }),
  onMessage: (fn: (slot: string) => void) =>
    listen<string>("teza://background-message", (event) => fn(event.payload)),
  forget: (key: string) => invoke<void>("profiles_forget", { key }),
};
