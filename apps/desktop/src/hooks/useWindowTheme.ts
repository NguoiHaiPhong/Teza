import { useLayoutEffect, useState } from "react";
import {
  nextTheme, readThemeSettings, resolveTheme, saveThemeSettings, selectTheme,
  subscribeTheme, systemIsDark, THEMES, type ThemeMode, type ThemeSettings,
} from "../utils/theme";

export function useWindowTheme() {
  const [settings, setSettings] = useState(() => readThemeSettings());
  const [dark, setDark] = useState(systemIsDark);
  const theme = resolveTheme(settings, dark);

  useLayoutEffect(() => {
    const syncScheme = () => setDark(systemIsDark());
    const stop = subscribeTheme(() => setSettings(readThemeSettings()), syncScheme);
    syncScheme();
    return stop;
  }, []);

  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  function update(next: ThemeSettings) {
    saveThemeSettings(next, settings);
    setSettings(next);
  }
  const setTheme = (id: ThemeMode) => update(selectTheme(settings, id));
  const setFollowSystem = (enabled: boolean) => update({ ...settings, system: { ...settings.system, enabled } });
  function cycleTheme() {
    let next = nextTheme(theme);
    // A quick switch should always change the currently visible palette.
    while (settings.system.enabled && THEMES[next].mode !== THEMES[theme].mode) {
      next = nextTheme(next);
    }
    setTheme(next);
  }
  return { theme, systemTheme: settings.system, setTheme, setFollowSystem, cycleTheme };
}
