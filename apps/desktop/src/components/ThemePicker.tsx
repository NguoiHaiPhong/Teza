import { useEffect, useState } from "react";
import { Check, Moon, Sun } from "lucide-react";
import { useI18n } from "../i18n";
import { THEMES, THEME_MODES, type SystemTheme, type ThemeMode } from "../utils/theme";
import { changeUiZoom, readUiZoom, UI_ZOOM_KEY, UI_ZOOM_STEPS } from "../utils/uiZoom";

export interface ThemePickerProps {
  theme: ThemeMode;
  systemTheme: SystemTheme;
  onThemeChange: (id: ThemeMode) => void;
  onFollowSystemChange: (enabled: boolean) => void;
}

export function ThemePicker({ theme, systemTheme, onThemeChange, onFollowSystemChange }: ThemePickerProps) {
  const { t } = useI18n();
  const auto = systemTheme.enabled;
  return (
    <section data-setting-id="appearance-theme" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <h4 className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-secondary)" }}>
          {t("themeHeading")}
        </h4>
        <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium">
          <input
            type="checkbox"
            className="h-4 w-4"
            style={{ accentColor: "var(--accent)" }}
            checked={auto}
            onChange={(e) => onFollowSystemChange(e.target.checked)}
          />
          {t("themeFollowSystem")}
        </label>
      </div>
      {auto && (
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          {t("themeChoosePair", { theme: t(THEMES[theme].labelKey) })}
        </p>
      )}
      <div className="grid grid-cols-1 gap-2 @min-[425px]/panel:grid-cols-2">
        {THEME_MODES.map((id) => {
          const item = THEMES[id];
          const selected = auto ? systemTheme[item.mode] === id : theme === id;
          const ModeIcon = item.mode === "light" ? Sun : Moon;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={selected}
              onClick={() => onThemeChange(id)}
              className="flex min-w-0 items-center gap-1.5 rounded-xl border px-2 py-2.5 text-left text-[13.5px] font-medium transition @min-[560px]/panel:px-3"
              style={{
                background: selected ? "var(--accent-soft)" : "var(--bg-surface)",
                borderColor: selected ? "var(--accent)" : "var(--border-subtle)",
                color: selected ? "var(--control-active-text)" : "var(--text-primary)",
              }}
            >
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: item.dot }} />
              <span className="min-w-0 break-words">{t(item.labelKey)}</span>
              {(auto || selected) && (
                <span className="ml-auto flex shrink-0 items-center gap-1">
                  {auto && (
                    <>
                      <span className="sr-only">{t(item.mode === "light" ? "themeDay" : "themeNight")}</span>
                      <ModeIcon aria-hidden className="h-3.5 w-3.5" />
                    </>
                  )}
                  {selected && <Check aria-hidden className="h-3.5 w-3.5 shrink-0" />}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function UiZoomPicker() {
  const { t } = useI18n();
  const [value, setValue] = useState(readUiZoom);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === UI_ZOOM_KEY || event.key === null) setValue(readUiZoom());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  async function change(percent: number) {
    setSaving(true);
    setFailed(false);
    try {
      await changeUiZoom(percent);
      setValue(percent);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <label className="flex items-center gap-2 font-medium">
        {t("uiZoom")}
        <select
          className="rounded-md border px-1.5 py-1"
          style={{ borderColor: "var(--border-subtle)", background: "var(--bg-panel-solid)", color: "var(--text-primary)" }}
          value={value}
          disabled={saving}
          onChange={(event) => void change(Number(event.target.value))}
        >
          {UI_ZOOM_STEPS.map((step) => <option key={step} value={step}>{step}%</option>)}
        </select>
      </label>
      {failed && <span role="alert">{t("uiZoomFailed")}</span>}
    </div>
  );
}
