import { useState } from "react";
import { useI18n } from "../i18n";
import { THEME_MODES, THEMES } from "../utils/theme";

// Development only. Keep fixtures local so this view never needs a signed-in account.
export default function AppearanceLab() {
  const { t } = useI18n();
  const [size, setSize] = useState("md");
  const [compact, setCompact] = useState(false);
  return (
    <main className="h-full overflow-auto p-4">
      <header className="mb-4 flex flex-wrap items-center gap-4">
        <h1 className="font-semibold">Teza · {t("themeHeading")}</h1>
        <select
          aria-label={t("fontSizeHeading")}
          value={size}
          onChange={(e) => setSize(e.target.value)}
          style={{ background: "var(--bg-surface)" }}
        >
          <option value="sm">{t("fontSmall")}</option>
          <option value="md">{t("fontMedium")}</option>
          <option value="lg">{t("fontLarge")}</option>
          <option value="xl">{t("fontExtraLarge")}</option>
        </select>
        <label><input type="checkbox" checked={compact} onChange={(e) => setCompact(e.target.checked)} /> {t("densityCompact")}</label>
      </header>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-4">
        {THEME_MODES.map((id) => (
          <section key={id} data-theme={id} data-font-size={size} data-density={compact ? "compact" : "comfortable"} className="overflow-hidden rounded-xl border"
            style={{ background: "var(--bg-stage)", color: "var(--text-primary)", borderColor: "var(--border-subtle)" }}>
            <h2 className="px-4 py-2 text-sm font-semibold" style={{ background: "var(--bg-rail)", color: "var(--rail-text)" }}>
              {t(THEMES[id].labelKey)}
            </h2>
            <div className="flex items-center justify-between gap-2 px-4 text-sm"
              style={{ paddingBlock: "var(--row-py)", background: "var(--bg-active)", color: "var(--text-on-active)" }}>
              Teza
              <span className="rounded-full px-2 text-xs" style={{ background: "var(--control-fill)", color: "var(--text-on-accent)" }}>12</span>
            </div>
            <div className="flex flex-col gap-3 p-4">
              <div className="msg-body-text mr-5 rounded-xl px-3" style={{ background: "var(--bg-bubble-in)", paddingBlock: "var(--bubble-py)" }}>
                {t("fontSizePreviewSample")}
                <div className="msg-meta-text" style={{ color: "var(--text-secondary)" }}>09:30</div>
              </div>
              <div className="msg-body-text ml-5 rounded-xl px-3" style={{ background: "var(--bg-bubble-out)", paddingBlock: "var(--bubble-py)" }}>
                <div className="msg-meta-text rounded-lg px-2 py-1" style={{ color: "var(--text-bubble-out-meta)", background: "var(--quote-bg)" }}>
                  {t("fontSizePreviewSample")}
                </div>
                <span style={{ color: "var(--link-out)" }}>teza.example</span>
                <div className="msg-meta-text" style={{ color: "var(--text-bubble-out-meta)" }}>09:31 ✓</div>
              </div>
              <span className="rounded-lg p-2 text-sm" style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}>
                {t("themeHeading")}
              </span>
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
