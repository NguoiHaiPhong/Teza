import type { TranslationKey } from "../i18n/vi.ts";

export const THEMES = {
  light: { labelKey: "themeLight", dot: "#2e6da4", mode: "light" },
  "zalo-light": { labelKey: "themeZaloLight", dot: "#0091ff", mode: "light" },
  triforce: { labelKey: "themeObsidianGold", dot: "#cfa13a", mode: "dark" },
  "night-blue": { labelKey: "themeNightBlue", dot: "#4c82b8", mode: "dark" },
  "blue-slate": { labelKey: "themeBlueSlate", dot: "#63adff", mode: "dark" },
  dark: { labelKey: "themeDarkViolet", dot: "#7c68cf", mode: "dark" },
} as const satisfies Record<string, { labelKey: TranslationKey; dot: string; mode: "light" | "dark" }>;

export type ThemeMode = keyof typeof THEMES;
export const THEME_MODES = Object.keys(THEMES) as readonly ThemeMode[];

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === "string" && Object.hasOwn(THEMES, value);
}

export function nextTheme(theme: ThemeMode): ThemeMode {
  return THEME_MODES[(THEME_MODES.indexOf(theme) + 1) % THEME_MODES.length];
}

export const SYSTEM_THEME_KEY = "litechat.systemTheme";
const MANUAL_THEME_KEY = "litechat.theme";
const SYSTEM_DARK = "(prefers-color-scheme: dark)";

export type SystemTheme = { enabled: boolean; light: ThemeMode; dark: ThemeMode };

export function parseSystemTheme(raw: string | null): SystemTheme {
  let saved: Partial<SystemTheme> | null = null;
  try {
    if (raw) saved = JSON.parse(raw);
  } catch {
    // An unreadable preference should never replace the user's manual theme.
  }
  return {
    enabled: saved?.enabled === true,
    light: isThemeMode(saved?.light) && THEMES[saved.light].mode === "light" ? saved.light : "zalo-light",
    dark: isThemeMode(saved?.dark) && THEMES[saved.dark].mode === "dark" ? saved.dark : "blue-slate",
  };
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function readThemeSettings(fallback?: string) {
  const saved = read(MANUAL_THEME_KEY);
  const manual: ThemeMode = isThemeMode(saved) ? saved : isThemeMode(fallback) ? fallback : "zalo-light";
  return { manual, system: parseSystemTheme(read(SYSTEM_THEME_KEY)) };
}

export type ThemeSettings = ReturnType<typeof readThemeSettings>;

export function resolveTheme(settings: ThemeSettings, dark: boolean): ThemeMode {
  return settings.system.enabled ? settings.system[dark ? "dark" : "light"] : settings.manual;
}

export function selectTheme(settings: ThemeSettings, theme: ThemeMode): ThemeSettings {
  if (!settings.system.enabled) return { ...settings, manual: theme };
  return { ...settings, system: { ...settings.system, [THEMES[theme].mode]: theme } };
}

export function saveThemeSettings(settings: ThemeSettings, previous: ThemeSettings): void {
  // Only user actions write preferences. OS changes and secondary windows just read them.
  if (settings.manual !== previous.manual) window.localStorage.setItem(MANUAL_THEME_KEY, settings.manual);
  if (settings.system !== previous.system) window.localStorage.setItem(SYSTEM_THEME_KEY, JSON.stringify(settings.system));
}

export function systemIsDark(): boolean {
  return window.matchMedia?.(SYSTEM_DARK).matches ?? false;
}

export function subscribeTheme(onSettings: () => void, onScheme: () => void): () => void {
  const sync = (event: StorageEvent) => {
    if (event.key === MANUAL_THEME_KEY || event.key === SYSTEM_THEME_KEY || event.key === null) onSettings();
  };
  const media = window.matchMedia?.(SYSTEM_DARK);
  window.addEventListener("storage", sync);
  media?.addEventListener("change", onScheme);
  return () => {
    window.removeEventListener("storage", sync);
    media?.removeEventListener("change", onScheme);
  };
}

export function applyWindowTheme(fallback?: string): void {
  document.documentElement.setAttribute("data-theme", resolveTheme(readThemeSettings(fallback), systemIsDark()));
}

export function watchWindowTheme(): () => void {
  const sync = () => applyWindowTheme();
  sync();
  return subscribeTheme(sync, sync);
}
