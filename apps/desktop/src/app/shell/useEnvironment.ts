import { useRef, useState } from "react";
import { useWindowTheme } from "../../hooks/useWindowTheme";
import { useI18n } from "../../i18n";
import type { ThemeMode } from "../../types";

interface Inputs {
  popoutThreadId: string | null;
}

export function useEnvironment({
  popoutThreadId,
}: Inputs) {
  const isPopoutMode = Boolean(popoutThreadId);
  const [popoutAlwaysOnTop, setPopoutAlwaysOnTop] = useState(false);
  const { lang, translateCode, t } = useI18n();
  const { theme, systemTheme, setTheme, setFollowSystem, cycleTheme } = useWindowTheme();

  const themeRef = useRef<ThemeMode>(theme);
  const tRef = useRef(t);

  const uiLangRef = useRef(lang);
  uiLangRef.current = lang;

  themeRef.current = theme;
  tRef.current = t;

  return {
    isPopoutMode, popoutAlwaysOnTop, setPopoutAlwaysOnTop, lang, t, translateCode, cycleTheme,
    setFollowSystem, setTheme, systemTheme, theme, themeRef, tRef, uiLangRef,
  };
}

export type EnvironmentModel = ReturnType<typeof useEnvironment>;
