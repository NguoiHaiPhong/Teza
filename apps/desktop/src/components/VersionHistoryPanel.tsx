import { useEffect, useMemo, useState } from "react";
import { History, Loader2, Search, Sparkles, X } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import {
  filterChangelogVersions,
  formatReleaseDate,
  parseChangelogVersions,
  type ChangelogVersionEntry,
} from "../utils/releaseNotes";
import { normalizeUpdateVersion } from "../utils/updateBanner";
import { ReleaseNotesView } from "./ReleaseNotesView";

interface Props {
  currentVersion: string;
}

let cachedChangelogRaw: string | null = null;

export function VersionHistoryPanel({ currentVersion }: Props) {
  const { t, lang } = useI18n();
  const [rawChangelog, setRawChangelog] = useState<string>(cachedChangelogRaw ?? "");
  const [loading, setLoading] = useState<boolean>(cachedChangelogRaw === null);
  const [query, setQuery] = useState("");
  const [selectedVersion, setSelectedVersion] = useState<string>("");

  const currentNorm = useMemo(
    () => normalizeUpdateVersion(currentVersion),
    [currentVersion],
  );

  useEffect(() => {
    if (cachedChangelogRaw !== null) {
      setRawChangelog(cachedChangelogRaw);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void bridge
      .getAppChangelog()
      .then((text) => {
        if (cancelled) return;
        const clean = typeof text === "string" ? text : "";
        if (clean.trim().length > 0) {
          cachedChangelogRaw = clean;
        }
        setRawChangelog(clean);
      })
      .catch(() => {
        if (!cancelled) setRawChangelog("");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const allEntries = useMemo<ChangelogVersionEntry[]>(
    () => parseChangelogVersions(rawChangelog),
    [rawChangelog],
  );

  const filteredEntries = useMemo<ChangelogVersionEntry[]>(
    () => filterChangelogVersions(allEntries, query),
    [allEntries, query],
  );

  useEffect(() => {
    if (filteredEntries.length === 0) return;
    if (
      selectedVersion &&
      filteredEntries.some((item) => item.version === selectedVersion)
    ) {
      return;
    }
    const currentHit =
      !query.trim() && currentNorm
        ? filteredEntries.find((item) => item.version === currentNorm)
        : null;
    setSelectedVersion(currentHit?.version ?? filteredEntries[0].version);
  }, [filteredEntries, selectedVersion, currentNorm, query]);

  const activeEntry = useMemo(
    () =>
      filteredEntries.find((item) => item.version === selectedVersion) ??
      filteredEntries[0] ??
      null,
    [filteredEntries, selectedVersion],
  );

  return (
    <section data-setting-id="system-changelog" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            <History className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("versionHistoryHeading")}</span>
          </h4>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {t("versionHistoryDesc")}
          </p>
        </div>
        {allEntries.length > 0 && (
          <span
            className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{
              background: "var(--bg-surface)",
              color: "var(--text-secondary)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {query.trim()
              ? t("versionHistoryCountFiltered", {
                  shown: filteredEntries.length,
                  total: allEntries.length,
                })
              : t("versionHistoryCount", { count: allEntries.length })}
          </span>
        )}
      </div>

      <div
        className="flex items-center gap-2 rounded-xl px-3 py-1.5"
        style={{
          background: "var(--bg-input)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("versionHistorySearchPlaceholder")}
          aria-label={t("versionHistorySearchPlaceholder")}
          className="min-w-0 flex-1 bg-transparent text-xs outline-none"
          style={{ color: "var(--text-primary)" }}
        />
        {query.trim() && (
          <button
            type="button"
            onClick={() => setQuery("")}
            className="hover-menu rounded-md p-0.5"
            style={{ color: "var(--text-secondary)" }}
            title={t("settingsSearchClear")}
            aria-label={t("settingsSearchClear")}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {loading ? (
        <div
          className="flex items-center justify-center gap-2 rounded-xl p-8 text-xs"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("versionHistoryLoading")}</span>
        </div>
      ) : allEntries.length === 0 ? (
        <div
          className="rounded-xl p-6 text-center text-xs"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          {t("versionHistoryEmpty")}
        </div>
      ) : filteredEntries.length === 0 ? (
        <div
          className="rounded-xl p-6 text-center text-xs"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          {t("versionHistoryNoMatch")}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[176px_minmax(0,1fr)]">
          <div
            className="flex max-h-[430px] gap-1.5 overflow-x-auto rounded-xl p-1.5 sm:flex-col sm:overflow-y-auto"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {filteredEntries.map((item) => {
              const isSelected = activeEntry?.version === item.version;
              const isCurrent = Boolean(currentNorm && item.version === currentNorm);
              const dateLabel = formatReleaseDate(item.date, lang);
              return (
                <button
                  key={item.version}
                  type="button"
                  onClick={() => setSelectedVersion(item.version)}
                  className="flex shrink-0 flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-left transition sm:w-full"
                  style={{
                    background: isSelected ? "var(--accent-soft)" : "transparent",
                    border: isSelected
                      ? "1px solid var(--accent)"
                      : "1px solid transparent",
                  }}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span
                      className="font-mono text-xs font-semibold"
                      style={{
                        color: isSelected ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      v{item.version}
                    </span>
                    {isCurrent && (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold"
                        style={{
                          background: "rgba(16,185,129,0.16)",
                          color: "var(--status-success-text)",
                        }}
                      >
                        {t("versionHistoryCurrentBadge")}
                      </span>
                    )}
                  </div>
                  {dateLabel && (
                    <span
                      className="text-[10.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {dateLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activeEntry && (
            <div
              className="flex max-h-[430px] flex-col overflow-hidden rounded-xl"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2.5"
                style={{ borderBottom: "1px solid var(--border-subtle)" }}
              >
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  <span className="text-[14px] font-semibold">
                    Teza v{activeEntry.version}
                  </span>
                  {currentNorm && activeEntry.version === currentNorm && (
                    <span
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                      style={{
                        background: "rgba(16,185,129,0.16)",
                        color: "var(--status-success-text)",
                      }}
                    >
                      {t("versionHistoryCurrentBadge")}
                    </span>
                  )}
                </div>
                {formatReleaseDate(activeEntry.date, lang) && (
                  <span
                    className="text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {formatReleaseDate(activeEntry.date, lang)}
                  </span>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                <ReleaseNotesView
                  body={activeEntry.body}
                  emptyText={t("updateNoReleaseNotes")}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
