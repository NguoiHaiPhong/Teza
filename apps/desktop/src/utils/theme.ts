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

export function applyWindowTheme(fallback?: string): void {
  let theme = isThemeMode(fallback) ? fallback : "zalo-light";
  try {
    const saved = window.localStorage.getItem("litechat.theme");
    if (isThemeMode(saved)) theme = saved;
  } catch {
  }
  document.documentElement.setAttribute("data-theme", theme);
}

export function watchWindowTheme(): () => void {
  const sync = (event: StorageEvent) => {
    if (event.key === "litechat.theme" || event.key === null) applyWindowTheme();
  };
  applyWindowTheme();
  window.addEventListener("storage", sync);
  return () => window.removeEventListener("storage", sync);
}
