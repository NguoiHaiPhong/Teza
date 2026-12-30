import { useEffect, useRef } from "react";
import { isTauri } from "../../bridge";
import { profilesIpc, type SharedUiPrefs } from "../../infrastructure/ipc/profiles";
import { UI_LANG_STORAGE_KEY, normalizeUiLanguage, saveUiLanguage } from "../../i18n/core";
import {
  SYSTEM_THEME_KEY,
  isThemeMode,
  parseSystemTheme,
  readThemeSettings,
  type SystemTheme,
} from "../../utils/theme";
import type { DensityMode, FontSizeScale } from "../../features/settings";
import type { ThemeMode } from "../../types";
import type { UiLanguage } from "../../i18n";

interface Inputs {
  isPopoutMode: boolean;
  fontSize: FontSizeScale;
  setFontSize: (next: FontSizeScale) => void;
  density: DensityMode;
  setDensity: (next: DensityMode) => void;
  theme: ThemeMode;
  systemTheme: SystemTheme;
  lang: UiLanguage;
}

/**
 * Keeps global visual preferences (font size, density, theme, UI language)
 * synchronized across isolated per-account WebView2 storage directories.
 */
export function useSharedUiPrefsSync({
  isPopoutMode,
  fontSize,
  setFontSize,
  density,
  setDensity,
  theme,
  systemTheme,
  lang,
}: Inputs): void {
  const hydratedRef = useRef(false);
  const lastSavedJsonRef = useRef("");
  const pendingHydrationRef = useRef<Partial<Pick<SharedUiPrefs, "fontSize" | "density">> | null>(
    null,
  );
  const latestRef = useRef<SharedUiPrefs>({
    fontSize,
    density,
    theme: readThemeSettings().manual,
    systemTheme: JSON.stringify(systemTheme),
    lang,
  });
  latestRef.current = {
    fontSize,
    density,
    theme: readThemeSettings().manual,
    systemTheme: JSON.stringify(systemTheme),
    lang,
  };

  useEffect(() => {
    if (isPopoutMode || !isTauri()) {
      hydratedRef.current = true;
      return;
    }
    let alive = true;
    void profilesIpc
      .getUiPrefs()
      .then((saved) => {
        if (!alive) return;
        const current = latestRef.current;
        const merged: SharedUiPrefs = { ...current };
        const pending: Partial<Pick<SharedUiPrefs, "fontSize" | "density">> = {};
        let needsSeed = false;

        if (
          saved.fontSize === "sm" ||
          saved.fontSize === "md" ||
          saved.fontSize === "lg" ||
          saved.fontSize === "xl"
        ) {
          merged.fontSize = saved.fontSize;
          if (saved.fontSize !== current.fontSize) {
            localStorage.setItem("litechat.fontSize", saved.fontSize);
            document.documentElement.setAttribute("data-font-size", saved.fontSize);
            pending.fontSize = saved.fontSize;
            setFontSize(saved.fontSize);
          }
        } else {
          needsSeed = true;
        }

        if (saved.density === "comfortable" || saved.density === "compact") {
          merged.density = saved.density;
          if (saved.density !== current.density) {
            localStorage.setItem("litechat.density", saved.density);
            document.documentElement.setAttribute("data-density", saved.density);
            pending.density = saved.density;
            setDensity(saved.density);
          }
        } else {
          needsSeed = true;
        }

        let themeChanged = false;
        if (saved.theme && isThemeMode(saved.theme)) {
          merged.theme = saved.theme;
          if (localStorage.getItem("litechat.theme") !== saved.theme) {
            localStorage.setItem("litechat.theme", saved.theme);
            themeChanged = true;
          }
        } else {
          needsSeed = true;
        }

        if (saved.systemTheme) {
          const parsedSystem = JSON.stringify(parseSystemTheme(saved.systemTheme));
          merged.systemTheme = parsedSystem;
          if (localStorage.getItem(SYSTEM_THEME_KEY) !== parsedSystem) {
            localStorage.setItem(SYSTEM_THEME_KEY, parsedSystem);
            themeChanged = true;
          }
        } else {
          needsSeed = true;
        }

        if (themeChanged) {
          window.dispatchEvent(new StorageEvent("storage", { key: "litechat.theme" }));
        }

        if (saved.lang === "vi" || saved.lang === "en" || saved.lang === "ko") {
          const normLang = normalizeUiLanguage(saved.lang);
          merged.lang = normLang;
          if (normLang !== current.lang) {
            saveUiLanguage(normLang);
            window.dispatchEvent(
              new StorageEvent("storage", { key: UI_LANG_STORAGE_KEY, newValue: normLang }),
            );
          }
        } else {
          needsSeed = true;
        }

        pendingHydrationRef.current =
          pending.fontSize !== undefined || pending.density !== undefined ? pending : null;
        lastSavedJsonRef.current = JSON.stringify(merged);
        hydratedRef.current = true;
        if (needsSeed) {
          void profilesIpc.setUiPrefs(merged).catch(() => undefined);
        }
      })
      .catch(() => {
        if (alive) hydratedRef.current = true;
      });
    return () => {
      alive = false;
    };
  }, [isPopoutMode, setDensity, setFontSize]);

  useEffect(() => {
    if (isPopoutMode || !isTauri() || !hydratedRef.current) return;
    const pending = pendingHydrationRef.current;
    if (pending) {
      if (
        (pending.fontSize && fontSize !== pending.fontSize) ||
        (pending.density && density !== pending.density)
      ) {
        return;
      }
      pendingHydrationRef.current = null;
    }
    const next: SharedUiPrefs = {
      fontSize,
      density,
      theme: readThemeSettings().manual,
      systemTheme: JSON.stringify(systemTheme),
      lang,
    };
    const serialized = JSON.stringify(next);
    if (serialized === lastSavedJsonRef.current) return;
    lastSavedJsonRef.current = serialized;
    void profilesIpc.setUiPrefs(next).catch(() => undefined);
  }, [isPopoutMode, fontSize, density, theme, systemTheme, lang]);
}
