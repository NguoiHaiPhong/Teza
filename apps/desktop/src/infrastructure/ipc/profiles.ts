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
}

export const profilesIpc = {
  available: isTauri,
  list: async (): Promise<ProfileRow[]> => isTauri() ? invoke("profiles_list") : [
    { key: "home", name: "Teza", active: true, home: true, signedIn: true, background: false, connected: false },
    { key: "preview", name: "Demo", active: false, home: false, signedIn: true, background: true, connected: true },
  ],
  background: (enabled: boolean) => invoke<void>("profiles_background", { enabled }),
  activate: (key: string | null) => invoke<void>("profiles_activate", { key }),
  forget: (key: string) => invoke<void>("profiles_forget", { key }),
};
