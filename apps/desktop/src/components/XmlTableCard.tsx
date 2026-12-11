import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Code2,
  Copy,
  Download,
  FileText,
  Loader2,
  Maximize2,
  Search,
  Table2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import { copyTextReliable } from "../utils/clipboard";
import {
  contrastTextForHexBg,
  copyTableForExcel,
  parseXmlToTableData,
  type ParsedTableData,
  type TableCell,
} from "../utils/excelTableXml";

interface XmlTableCardProps {
  url: string;
  fileName: string;
  threadId: string;
  msgId: string;
  isOutgoing: boolean;
  selectMode?: boolean;
  onSaveFile?: (
    url: string,
    suggestedName: string,
    meta?: { threadId?: string; msgId?: string },
  ) => void;
  onShowNotice?: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

interface CachedXmlEntry {
  rawXml: string;
  table: ParsedTableData | null;
}

const XML_CARD_CACHE = new Map<string, CachedXmlEntry>();
const XML_CARD_CACHE_MAX = 60;
const INLINE_MAX_PREVIEW_ROWS = 8;
const MODAL_MAX_RENDER_ROWS = 600;

function cacheXmlEntry(key: string, entry: CachedXmlEntry) {
  if (XML_CARD_CACHE.size >= XML_CARD_CACHE_MAX) {
    const oldest = XML_CARD_CACHE.keys().next().value;
    if (oldest !== undefined) {
      XML_CARD_CACHE.delete(oldest);
    }
  }
  XML_CARD_CACHE.set(key, entry);
}

function getCellInlineStyle(cell: TableCell, isHeaderRow: boolean): React.CSSProperties {
  const style: React.CSSProperties = {
    borderColor: "var(--border-subtle)",
    textAlign: cell.align ?? (cell.isNumber ? "right" : "left"),
    fontWeight: cell.bold || cell.isHeader || isHeaderRow ? 600 : 400,
    fontStyle: cell.italic ? "italic" : undefined,
  };
  if (cell.bgColor) {
    style.background = cell.bgColor;
    style.color = cell.textColor || contrastTextForHexBg(cell.bgColor);
  } else if (isHeaderRow) {
    style.background = "var(--bg-surface)";
    if (cell.textColor) style.color = cell.textColor;
  } else if (cell.textColor) {
    style.color = cell.textColor;
  }
  return style;
}

export function XmlTableCard({
  url,
  fileName,
  threadId,
  msgId,
  isOutgoing,
  selectMode = false,
  onSaveFile,
  onShowNotice,
}: XmlTableCardProps) {
  const { t, lang } = useI18n();
  const cacheKey = `${threadId}|${msgId}|${url}`;
  const cached = XML_CARD_CACHE.get(cacheKey);

  const [loading, setLoading] = useState(!cached);
  const [rawXml, setRawXml] = useState<string>(cached?.rawXml ?? "");
  const [table, setTable] = useState<ParsedTableData | null>(cached?.table ?? null);
  const [failed, setFailed] = useState(false);
  const [copiedKind, setCopiedKind] = useState<"excel" | "xml" | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTab, setModalTab] = useState<"table" | "raw">("table");
  const [searchQuery, setSearchQuery] = useState("");
  const backdropMouseDownRef = useRef(false);

  const clearCopiedTimer = () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearCopiedTimer();
    };
  }, []);

  useEffect(() => {
    clearCopiedTimer();
    setCopiedKind(null);
  }, [modalTab]);

  useEffect(() => {
    const hit = XML_CARD_CACHE.get(cacheKey);
    if (hit) {
      setRawXml(hit.rawXml);
      setTable(hit.table);
      setLoading(false);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void bridge
      .fetchXmlFileText(url, fileName, threadId, msgId)
      .then((xmlText) => {
        if (cancelled) return;
        const parsed = parseXmlToTableData(xmlText);
        cacheXmlEntry(cacheKey, { rawXml: xmlText, table: parsed });
        setRawXml(xmlText);
        setTable(parsed);
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, url, fileName, threadId, msgId]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setModalOpen(false);
      }
    };
    const onPasscodeLocked = () => {
      setModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("teza:passcode-locked", onPasscodeLocked);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("teza:passcode-locked", onPasscodeLocked);
    };
  }, [modalOpen]);

  const handleCopyForExcel = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!table) return;
    try {
      await copyTableForExcel(table);
      clearCopiedTimer();
      setCopiedKind("excel");
      onShowNotice?.(t("xmlTableCopiedForExcel"), "success");
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedKind((prev) => (prev === "excel" ? null : prev));
      }, 2000);
    } catch (err) {
      onShowNotice?.(
        err instanceof Error ? err.message : t("xmlTableLoadFallback"),
        "error",
      );
    }
  };

  const handleCopyRawXml = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!rawXml) return;
    try {
      await copyTextReliable(rawXml);
      clearCopiedTimer();
      setCopiedKind("xml");
      onShowNotice?.(t("xmlTableCopiedRawXml"), "success");
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedKind((prev) => (prev === "xml" ? null : prev));
      }, 2000);
    } catch (err) {
      onShowNotice?.(
        err instanceof Error ? err.message : t("xmlTableLoadFallback"),
        "error",
      );
    }
  };

  const handleSave = (e: React.MouseEvent) => {
    if (selectMode) return;
    e.stopPropagation();
    onSaveFile?.(url, fileName || "table.xml", { threadId, msgId });
  };

  const isFiltered = searchQuery.trim().length > 0;
  const hasModalHeaderRow = Boolean(table && table.rows.length > 1);
  const modalHeaderRow = hasModalHeaderRow && table ? table.rows[0] : null;
  const totalDataRows = table ? (hasModalHeaderRow ? table.rows.length - 1 : table.rows.length) : 0;
  const matchedDataRows = useMemo(() => {
    if (!table) return [];
    const dataStartIdx = table.rows.length > 1 ? 1 : 0;
    const dataRows = table.rows.slice(dataStartIdx);
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return dataRows.map((row, offset) => ({ row, idx: offset + dataStartIdx }));
    }
    const out: Array<{ row: TableCell[]; idx: number }> = [];
    for (let i = 0; i < dataRows.length; i++) {
      const row = dataRows[i];
      if (row.some((c) => c.text.toLowerCase().includes(q))) {
        out.push({ row, idx: i + dataStartIdx });
      }
    }
    return out;
  }, [table, searchQuery]);
  const renderedModalDataRows = useMemo(
    () => matchedDataRows.slice(0, MODAL_MAX_RENDER_ROWS),
    [matchedDataRows],
  );
  const noMatchingRowsLabel =
    lang === "en"
      ? "No matching rows"
      : lang === "ko"
        ? "일치하는 행이 없습니다"
        : "Không tìm thấy dòng phù hợp";

  // Loading state
  if (loading) {
    return (
      <div
        className="mb-1 flex min-w-0 max-w-full items-center gap-2.5 rounded-xl px-3 py-2"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <Loader2
          className="h-4 w-4 shrink-0 animate-spin"
          style={{ color: isOutgoing ? "var(--link-out)" : "var(--accent)" }}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">{fileName}</div>
          <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            {t("xmlTableLoading")}
          </div>
        </div>
        {onSaveFile && (
          <button
            type="button"
            onClick={handleSave}
            title={t("clickToDownloadFile")}
            className="hover-menu rounded-lg p-1.5"
            style={{ color: isOutgoing ? "var(--link-out)" : "var(--accent)" }}
          >
            <Download className="h-4 w-4" />
          </button>
        )}
      </div>
    );
  }

  // Fallback to standard file attachment button if fetch failed or XML is not tabular
  if (failed || !table) {
    return (
      <button
        type="button"
        onClick={handleSave}
        title={t("clickToDownloadFile")}
        className="mb-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition hover:brightness-95"
        style={{ background: "var(--card-bg)" }}
      >
        <FileText
          className="h-5 w-5 shrink-0"
          style={{ color: isOutgoing ? "var(--link-out)" : "var(--accent)" }}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-medium">
            {fileName || t("attachedFileTitle")}
          </div>
          <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {failed ? t("xmlTableLoadFallback") : t("attachedFileHint")}
          </div>
        </div>
        <span
          className="rounded-lg p-1.5"
          style={{ color: isOutgoing ? "var(--link-out)" : "var(--accent)" }}
        >
          <Download className="h-4 w-4" />
        </span>
      </button>
    );
  }

  const previewRows = table.rows.slice(0, INLINE_MAX_PREVIEW_ROWS);
  const hasMoreRows = table.rows.length > INLINE_MAX_PREVIEW_ROWS;
  const accentColor = isOutgoing ? "var(--link-out)" : "var(--accent)";

  return (
    <>
      <div
        data-testid="xml-table-card"
        onClick={(e) => {
          if (!selectMode) e.stopPropagation();
        }}
        onCopy={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          if (!selectMode) e.stopPropagation();
        }}
        className="mb-1 w-full min-w-0 max-w-full overflow-hidden rounded-xl"
        style={{
          maxWidth: "min(520px, 100%)",
          background: "var(--bg-sidebar)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        {/* Header bar */}
        <div
          className="select-none flex items-center justify-between gap-2 px-2.5 py-1.5"
          style={{
            background: "var(--card-bg)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <Table2 className="h-3.5 w-3.5 shrink-0" style={{ color: accentColor }} />
            <span className="truncate text-[12px] font-semibold" title={fileName}>
              {fileName}
            </span>
            <span
              className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
              style={{
                background: "var(--chip-bg)",
                color: "var(--text-secondary)",
              }}
            >
              {t("xmlTableDimensions", { rows: table.rowCount, cols: table.colCount })}
            </span>
          </div>
          {!selectMode && (
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={(e) => void handleCopyForExcel(e)}
                title={t("xmlTableCopyForExcel")}
                className="hover-menu rounded-md p-1 transition"
                style={{
                  color: copiedKind === "excel" ? "var(--status-success-text)" : "var(--text-secondary)",
                }}
              >
                {copiedKind === "excel" ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setModalTab("table");
                  setSearchQuery("");
                  setModalOpen(true);
                }}
                title={t("xmlTableExpandView")}
                className="hover-menu rounded-md p-1 transition"
                style={{ color: "var(--text-secondary)" }}
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              {onSaveFile && (
                <button
                  type="button"
                  onClick={handleSave}
                  title={t("clickToDownloadFile")}
                  className="hover-menu rounded-md p-1 transition"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Inline table preview */}
        <div className="max-h-[260px] overflow-auto">
          <table
            className={`w-full border-collapse text-[12px] leading-snug ${
              selectMode ? "select-none" : "selectable-text"
            }`}
          >
            <tbody>
              {previewRows.map((row, rIdx) => {
                const isFirstHeader = rIdx === 0 && table.rowCount > 1;
                return (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => {
                      const Tag = cell.isHeader || isFirstHeader ? "th" : "td";
                      return (
                        <Tag
                          key={cIdx}
                          colSpan={cell.colSpan}
                          rowSpan={cell.rowSpan}
                          className={`max-w-[200px] border px-2 py-1 align-middle whitespace-pre-wrap break-words ${
                            selectMode ? "" : "cursor-text"
                          }`}
                          style={getCellInlineStyle(cell, isFirstHeader)}
                        >
                          {cell.text}
                        </Tag>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Footer expand CTA */}
        {(hasMoreRows || table.colCount > 6) && !selectMode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setModalTab("table");
              setSearchQuery("");
              setModalOpen(true);
            }}
            className="hover-menu select-none flex w-full items-center justify-center gap-1.5 border-t px-2.5 py-1.5 text-[11.5px] font-semibold transition"
            style={{
              borderColor: "var(--border-subtle)",
              color: accentColor,
            }}
          >
            <Maximize2 className="h-3 w-3" />
            <span>{t("xmlTableViewAllRows", { rows: table.rowCount, cols: table.colCount })}</span>
          </button>
        )}
      </div>

      {/* Fullscreen Modal Viewer */}
      {modalOpen &&
        createPortal(
          <div
            data-teza-floating-popup="true"
            className="fixed inset-0 z-[75] flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
            onMouseDown={(e) => {
              backdropMouseDownRef.current = e.target === e.currentTarget;
            }}
            onClick={(e) => {
              if (backdropMouseDownRef.current && e.target === e.currentTarget) {
                setModalOpen(false);
              }
              backdropMouseDownRef.current = false;
            }}
            onCopy={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {/* Modal header */}
              <div
                className="select-none flex flex-wrap items-center justify-between gap-2 px-4 py-3"
                style={{ borderBottom: "1px solid var(--border-subtle)" }}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Table2 className="h-4.5 w-4.5 shrink-0" style={{ color: "var(--accent)" }} />
                  <div className="min-w-0">
                    <div className="truncate text-[14.5px] font-semibold">{fileName}</div>
                    <div className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                      {t("xmlTableDimensions", { rows: table.rowCount, cols: table.colCount })}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div
                    className="inline-flex rounded-lg p-0.5 text-xs"
                    style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
                  >
                    <button
                      type="button"
                      onClick={() => setModalTab("table")}
                      className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition"
                      style={
                        modalTab === "table"
                          ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      <Table2 className="h-3.5 w-3.5" />
                      <span>{t("xmlTableTabTable")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalTab("raw")}
                      className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition"
                      style={
                        modalTab === "raw"
                          ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                          : { color: "var(--text-secondary)" }
                      }
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>{t("xmlTableTabRaw")}</span>
                    </button>
                  </div>

                  {(() => {
                    const isModalCopied =
                      modalTab === "raw" ? copiedKind === "xml" : copiedKind === "excel";
                    return (
                      <button
                        type="button"
                        onClick={(e) =>
                          void (modalTab === "raw" ? handleCopyRawXml(e) : handleCopyForExcel(e))
                        }
                        className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition"
                        style={{
                          background: "var(--accent-soft)",
                          color: isModalCopied ? "var(--status-success-text)" : "var(--accent)",
                        }}
                      >
                        {isModalCopied ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {modalTab === "raw" ? t("xmlTableCopyRawXml") : t("xmlTableCopyForExcel")}
                        </span>
                      </button>
                    );
                  })()}

                  {onSaveFile && (
                    <button
                      type="button"
                      onClick={handleSave}
                      className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition"
                      style={{
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t("downloadFileTitle")}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    title={t("close")}
                    className="hover-menu rounded-lg p-1.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Search bar on Table tab */}
              {modalTab === "table" && (
                <div
                  className="flex items-center justify-between gap-2 px-4 py-2"
                  style={{ borderBottom: "1px solid var(--border-subtle)", background: "var(--bg-surface)" }}
                >
                  <div className="relative min-w-0 flex-1 max-w-sm">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
                      style={{ color: "var(--text-secondary)" }}
                    />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t("xmlTableSearchPlaceholder")}
                      className="w-full rounded-lg py-1.5 pl-8 pr-3 text-xs outline-none"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </div>
                  <span className="select-none text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                    {t("xmlTableMatchedRows", {
                      shown: matchedDataRows.length,
                      total: totalDataRows,
                    })}
                  </span>
                </div>
              )}

              {/* Modal Body */}
              <div className="min-h-0 flex-1 overflow-auto p-3">
                {modalTab === "table" ? (
                  <table className="selectable-text w-full border-collapse text-[13px] leading-snug">
                    {modalHeaderRow && (
                      <thead
                        className="sticky top-0 z-10"
                        style={{ background: "var(--bg-panel-solid)" }}
                      >
                        <tr>
                          {modalHeaderRow.map((cell, cIdx) => (
                            <th
                              key={cIdx}
                              colSpan={cell.colSpan}
                              className="cursor-text border px-2.5 py-1.5 align-middle whitespace-pre-wrap break-words"
                              style={{
                                ...getCellInlineStyle(cell, true),
                                ...(!cell.bgColor
                                  ? { background: "var(--bg-panel-solid)" }
                                  : undefined),
                                boxShadow: "inset 0 -1px 0 var(--border-subtle)",
                              }}
                            >
                              {cell.text}
                            </th>
                          ))}
                        </tr>
                      </thead>
                    )}
                    <tbody>
                      {renderedModalDataRows.length === 0 ? (
                        <tr data-testid="xml-table-empty-search">
                          <td
                            colSpan={Math.max(1, table.colCount)}
                            className="border px-4 py-10 text-center text-xs"
                            style={{
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {noMatchingRowsLabel}
                          </td>
                        </tr>
                      ) : (
                        renderedModalDataRows.map(({ row, idx }) => (
                          <tr key={idx}>
                            {row.map((cell, cIdx) => {
                              const Tag = cell.isHeader ? "th" : "td";
                              return (
                                <Tag
                                  key={cIdx}
                                  colSpan={cell.colSpan}
                                  rowSpan={isFiltered ? undefined : cell.rowSpan}
                                  className="cursor-text border px-2.5 py-1.5 align-middle whitespace-pre-wrap break-words"
                                  style={getCellInlineStyle(cell, false)}
                                >
                                  {cell.text}
                                </Tag>
                              );
                            })}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                ) : (
                  <pre
                    className="selectable-text cursor-text overflow-auto rounded-xl p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {rawXml}
                  </pre>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
