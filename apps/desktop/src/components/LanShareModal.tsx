import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  FilePlus,
  FolderOpen,
  FolderPlus,
  HardDriveDownload,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  Shield,
  Smartphone,
  Square,
  Trash2,
  Upload,
  Wifi,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { LanShareSessionDto, LanShareStatusDto } from "../types";
import { copyTextReliable } from "../utils/clipboard";
import { buildLanShareChatMessage, formatLanBytes } from "../utils/lanShareCard";
import { generateQrSvg } from "../utils/qrSvg";

export interface LanShareModalProps {
  open: boolean;
  initialMode?: "send" | "receive";
  initialPaths?: string[];
  activeThreadTitle?: string | null;
  peerOnSameLan?: boolean;
  onClose: () => void;
  onSendChatMessage?: (text: string) => Promise<void>;
  onOpenExternalUrl?: (url: string) => void;
}

function qrToDataUri(url: string): string {
  try {
    const svg = generateQrSvg(url, 168);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    return "";
  }
}

function formatRemainingMins(expiresAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.ceil(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

export function LanShareModal({
  open,
  initialMode = "send",
  initialPaths,
  activeThreadTitle = null,
  peerOnSameLan = false,
  onClose,
  onSendChatMessage,
  onOpenExternalUrl,
}: LanShareModalProps) {
  const { t } = useI18n();
  const mountedRef = useRef(true);

  const [tab, setTab] = useState<"send" | "receive">(initialMode);
  const [status, setStatus] = useState<LanShareStatusDto | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [selectedIp, setSelectedIp] = useState<string>("");
  const [ttlSecs, setTtlSecs] = useState<number>(1800);
  const [pinDraft, setPinDraft] = useState<string>("");
  const [maxDownloads, setMaxDownloads] = useState<number>(0);
  const [saveDir, setSaveDir] = useState<string>("");

  const [creating, setCreating] = useState(false);
  const [sendingSessionId, setSendingSessionId] = useState<string | null>(null);
  const [sentSessionIds, setSentSessionIds] = useState<Set<string>>(() => new Set());
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const st = await bridge.lanShareGetStatus();
      if (!mountedRef.current) return;
      setStatus(st);
      setSelectedIp((prev) => {
        if (prev && st.interfaces.some((i) => i.ip === prev)) return prev;
        return st.interfaces.find((i) => i.is_default)?.ip ?? st.interfaces[0]?.ip ?? "";
      });
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setLoadingStatus(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    mountedRef.current = true;
    setTab(initialMode);
    setErrorMsg(null);
    if (initialPaths && initialPaths.length > 0) {
      setSelectedPaths((prev) => {
        const seen = new Set(prev.map((p) => p.toLowerCase()));
        const next = [...prev];
        for (const p of initialPaths) {
          if (p && !seen.has(p.toLowerCase())) {
            seen.add(p.toLowerCase());
            next.push(p);
          }
        }
        return next;
      });
    }
    void refreshStatus();

    let unlisten: (() => void) | null = null;
    void bridge
      .onLanShareUpdated((st) => {
        if (mountedRef.current) {
          setStatus(st);
        }
      })
      .then((fn) => {
        if (mountedRef.current) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => undefined);

    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, [open, initialMode, initialPaths, refreshStatus]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const handlePickFiles = async () => {
    setErrorMsg(null);
    try {
      const picked = await bridge.lanSharePickFiles();
      if (!picked.length || !mountedRef.current) return;
      setSelectedPaths((prev) => {
        const seen = new Set(prev.map((p) => p.toLowerCase()));
        const next = [...prev];
        for (const p of picked) {
          if (!seen.has(p.toLowerCase())) {
            seen.add(p.toLowerCase());
            next.push(p);
          }
        }
        return next;
      });
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handlePickFolder = async () => {
    setErrorMsg(null);
    try {
      const picked = await bridge.lanSharePickFolder();
      if (!picked || !mountedRef.current) return;
      setSelectedPaths((prev) => {
        if (prev.some((p) => p.toLowerCase() === picked.toLowerCase())) return prev;
        return [...prev, picked];
      });
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handlePickSaveDir = async () => {
    setErrorMsg(null);
    try {
      const picked = await bridge.lanSharePickFolder(t("lanSharePickSaveDirBtn"));
      if (picked && mountedRef.current) {
        setSaveDir(picked);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleCreateSend = async () => {
    if (creating || selectedPaths.length === 0) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      await bridge.lanShareCreateSend({
        paths: selectedPaths,
        pin: pinDraft.trim() || null,
        ttl_secs: ttlSecs,
        max_downloads: maxDownloads > 0 ? maxDownloads : null,
        selected_ip: selectedIp || null,
      });
      if (mountedRef.current) {
        setSelectedPaths([]);
        void refreshStatus();
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setCreating(false);
      }
    }
  };

  const handleCreateReceive = async () => {
    if (creating) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      await bridge.lanShareCreateReceive({
        save_dir: saveDir.trim() || null,
        pin: pinDraft.trim() || null,
        ttl_secs: ttlSecs,
        selected_ip: selectedIp || null,
      });
      if (mountedRef.current) {
        void refreshStatus();
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setCreating(false);
      }
    }
  };

  const handleSendCardToChat = async (sess: LanShareSessionDto) => {
    if (!onSendChatMessage || sendingSessionId) return;
    setSendingSessionId(sess.id);
    setErrorMsg(null);
    try {
      const text = buildLanShareChatMessage({
        title: sess.title,
        totalFiles: sess.total_files,
        totalBytes: sess.total_bytes,
        url: sess.url,
        hasPin: sess.has_pin,
      });
      await onSendChatMessage(text);
      if (mountedRef.current) {
        setSentSessionIds((prev) => {
          const next = new Set(prev);
          next.add(sess.id);
          return next;
        });
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setSendingSessionId(null);
      }
    }
  };

  const handleCopyUrl = (sess: LanShareSessionDto) => {
    void copyTextReliable(sess.url)
      .then(() => {
        if (!mountedRef.current) return;
        setCopiedSessionId(sess.id);
        window.setTimeout(() => {
          if (mountedRef.current) {
            setCopiedSessionId((cur) => (cur === sess.id ? null : cur));
          }
        }, 1600);
      })
      .catch(() => undefined);
  };

  const interfaces = status?.interfaces ?? [];
  const sessions = status?.sessions ?? [];
  const qrCache = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sessions) {
      map.set(s.url, qrToDataUri(s.url));
    }
    return map;
  }, [sessions]);

  if (!open) return null;

  return (
    <div
      data-testid="lan-share-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("lanShareModalTitle")}
        className="flex max-h-[88vh] w-full max-w-[660px] flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-4 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Wifi className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold">{t("lanShareModalTitle")}</h2>
                {peerOnSameLan && (
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                    style={{
                      background: "rgba(16, 185, 129, 0.14)",
                      color: "var(--status-success-text, #34d399)",
                    }}
                  >
                    {t("lanSharePeerSameLanBadge")}
                  </span>
                )}
              </div>
              <p className="truncate text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("lanShareModalSubtitle")}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={loadingStatus}
              onClick={() => void refreshStatus()}
              className="hover-menu rounded-lg p-1.5 transition disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
              title={t("photoCoverageRefreshBtn")}
            >
              <RefreshCw className={`h-4 w-4 ${loadingStatus ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="hover-menu rounded-lg p-1.5 transition"
              style={{ color: "var(--text-secondary)" }}
              title={t("close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
          <div
            role="tablist"
            className="grid grid-cols-2 gap-1 rounded-xl p-1"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "send"}
              onClick={() => setTab("send")}
              className="flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
              style={
                tab === "send"
                  ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                  : { color: "var(--text-secondary)" }
              }
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{t("lanShareTabSend")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "receive"}
              onClick={() => setTab("receive")}
              className="flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
              style={
                tab === "receive"
                  ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                  : { color: "var(--text-secondary)" }
              }
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span>{t("lanShareTabReceive")}</span>
            </button>
          </div>

          <div
            className="space-y-3 rounded-xl p-3.5"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {tab === "send" ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="lan-share-pick-files-btn"
                    disabled={creating}
                    onClick={() => void handlePickFiles()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                    style={{
                      background: "var(--chip-bg)",
                      border: "1px solid var(--chip-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <FilePlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>{t("lanSharePickFilesBtn")}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="lan-share-pick-folder-btn"
                    disabled={creating}
                    onClick={() => void handlePickFolder()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                    style={{
                      background: "var(--chip-bg)",
                      border: "1px solid var(--chip-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <FolderPlus className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>{t("lanSharePickFolderBtn")}</span>
                  </button>
                  {selectedPaths.length > 0 && (
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => setSelectedPaths([])}
                      className="ml-auto inline-flex items-center gap-1 text-[11.5px] font-medium hover:underline"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{t("lanShareClearSelectionBtn")}</span>
                    </button>
                  )}
                </div>

                {selectedPaths.length === 0 ? (
                  <div
                    className="rounded-lg px-3 py-2.5 text-xs"
                    style={{
                      background: "var(--bg-sidebar)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {t("lanShareEmptySelectionHint")}
                  </div>
                ) : (
                  <div
                    className="max-h-32 divide-y overflow-y-auto rounded-lg"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div
                      className="px-2.5 py-1.5 text-[11px] font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("lanShareSelectedItemsHeading", { count: selectedPaths.length })}
                    </div>
                    {selectedPaths.map((p) => (
                      <div
                        key={p}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <span className="min-w-0 flex-1 truncate" title={p}>
                          {p}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPaths((prev) => prev.filter((item) => item !== p))
                          }
                          className="shrink-0 rounded p-0.5 hover:opacity-75"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("lanShareSaveDirLabel")}
                </div>
                <div className="flex items-center gap-2">
                  <div
                    className="min-w-0 flex-1 truncate rounded-lg px-2.5 py-1.5 text-xs"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: saveDir ? "var(--text-primary)" : "var(--text-secondary)",
                    }}
                    title={saveDir || t("lanShareSaveDirDefaultHint")}
                  >
                    {saveDir || t("lanShareSaveDirDefaultHint")}
                  </div>
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => void handlePickSaveDir()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                    style={{
                      background: "var(--chip-bg)",
                      border: "1px solid var(--chip-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <FolderOpen className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>{t("lanSharePickSaveDirBtn")}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("lanShareIpLabel")}
                </label>
                <select
                  value={selectedIp}
                  disabled={creating || interfaces.length === 0}
                  onChange={(e) => setSelectedIp(e.target.value)}
                  className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {interfaces.map((iface) => (
                    <option key={iface.ip} value={iface.ip}>
                      {iface.ip} — {iface.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("lanShareTtlLabel")}
                </label>
                <select
                  value={ttlSecs}
                  disabled={creating}
                  onChange={(e) => setTtlSecs(Number(e.target.value) || 1800)}
                  className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value={600}>{t("lanShareTtl10m")}</option>
                  <option value={1800}>{t("lanShareTtl30m")}</option>
                  <option value={7200}>{t("lanShareTtl2h")}</option>
                  <option value={86400}>{t("lanShareTtl24h")}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("lanSharePinLabel")}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  disabled={creating}
                  value={pinDraft}
                  onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder={t("lanSharePinPlaceholder")}
                  className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              {tab === "send" && (
                <div className="space-y-1">
                  <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {t("lanShareMaxDownloadsLabel")}
                  </label>
                  <select
                    value={maxDownloads}
                    disabled={creating}
                    onChange={(e) => setMaxDownloads(Number(e.target.value) || 0)}
                    className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value={0}>{t("lanShareMaxDownloadsUnlimited")}</option>
                    <option value={1}>1</option>
                    <option value={5}>5</option>
                    <option value={20}>20</option>
                  </select>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end">
              {tab === "send" ? (
                <button
                  type="button"
                  data-testid="lan-share-create-send-btn"
                  disabled={creating || selectedPaths.length === 0}
                  onClick={() => void handleCreateSend()}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold shadow-xs transition hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  {creating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <QrCode className="h-3.5 w-3.5" />
                  )}
                  <span>{creating ? t("lanShareCreatingBtn") : t("lanShareCreateSendBtn")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="lan-share-create-receive-btn"
                  disabled={creating}
                  onClick={() => void handleCreateReceive()}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold shadow-xs transition hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: "var(--accent)",
                    color: "var(--text-on-accent)",
                  }}
                >
                  {creating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <HardDriveDownload className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {creating ? t("lanShareCreatingBtn") : t("lanShareCreateReceiveBtn")}
                  </span>
                </button>
              )}
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {sessions.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  {t("lanShareActiveSessionsHeading", { count: sessions.length })}
                </span>
                {sessions.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      void bridge
                        .lanShareStopAll()
                        .then((st) => {
                          if (mountedRef.current) setStatus(st);
                        })
                        .catch((err) => {
                          if (mountedRef.current) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          }
                        })
                    }
                    className="rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-85"
                    style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                  >
                    {t("lanShareStopAllBtn")}
                  </button>
                )}
              </div>

              {sessions.map((sess) => {
                const qrUri = qrCache.get(sess.url) ?? "";
                const isReceive = sess.mode === "receive";
                const isSent = sentSessionIds.has(sess.id);
                const isCopied = copiedSessionId === sess.id;
                return (
                  <div
                    key={sess.id}
                    data-testid={`lan-share-session-${sess.id}`}
                    className="space-y-2.5 rounded-xl p-3"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row">
                      {qrUri && (
                        <div className="flex shrink-0 items-center justify-center self-center rounded-xl bg-white p-2 shadow-xs">
                          <img
                            src={qrUri}
                            alt={sess.url}
                            className="h-[136px] w-[136px] select-none"
                          />
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                              style={{
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                            >
                              {isReceive
                                ? t("lanShareModeReceiveBadge")
                                : t("lanShareModeSendBadge")}
                            </span>
                            {sess.has_pin && (
                              <span
                                className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                                style={{
                                  background: "rgba(245, 158, 11, 0.14)",
                                  color: "var(--status-warn-text, #f59e0b)",
                                }}
                              >
                                <Lock className="h-2.5 w-2.5" />
                                <span>PIN: {sess.pin_preview}</span>
                              </span>
                            )}
                          </div>
                          <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                            {t("lanShareSessionExpiresIn", {
                              time: formatRemainingMins(sess.expires_at_ms, nowMs),
                            })}
                          </span>
                        </div>

                        <div className="truncate text-[13px] font-semibold" title={sess.title}>
                          {sess.title}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            readOnly
                            value={sess.url}
                            onFocus={(e) => e.currentTarget.select()}
                            className="min-w-0 flex-1 rounded-lg px-2 py-1 font-mono text-[11px] outline-none"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          />
                          {interfaces.length > 1 && (
                            <select
                              value={sess.ip}
                              onChange={(e) =>
                                void bridge
                                  .lanShareUpdateIp(sess.id, e.target.value)
                                  .then((st) => {
                                    if (!mountedRef.current) return;
                                    setStatus(st);
                                    setSentSessionIds((prev) => {
                                      if (!prev.has(sess.id)) return prev;
                                      const next = new Set(prev);
                                      next.delete(sess.id);
                                      return next;
                                    });
                                  })
                                  .catch((err) => {
                                    if (mountedRef.current) {
                                      setErrorMsg(err instanceof Error ? err.message : String(err));
                                    }
                                  })
                              }
                              className="max-w-[128px] shrink-0 rounded-lg px-1.5 py-1 text-[11px] outline-none"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-primary)",
                              }}
                              title={t("lanShareIpLabel")}
                            >
                              {interfaces.map((iface) => (
                                <option key={iface.ip} value={iface.ip}>
                                  {iface.ip}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                          {t("lanShareSessionStats", {
                            files: isReceive ? sess.received_files.length : sess.total_files,
                            size: formatLanBytes(
                              isReceive ? sess.bytes_transferred : sess.total_bytes,
                            ),
                            downloads: sess.downloads_count,
                            active: sess.active_transfers,
                          })}
                          {sess.last_client_ip ? ` • ${sess.last_client_ip}` : ""}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopyUrl(sess)}
                            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition hover:opacity-85"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {isCopied ? (
                              <Check className="h-3.5 w-3.5" style={{ color: "var(--status-success-text)" }} />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>{isCopied ? t("lanShareCopiedBtn") : t("lanShareCopyLinkBtn")}</span>
                          </button>

                          {!isReceive && onSendChatMessage && activeThreadTitle && (
                            <button
                              type="button"
                              data-testid="lan-share-send-to-chat-btn"
                              disabled={sendingSessionId === sess.id}
                              onClick={() => void handleSendCardToChat(sess)}
                              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-90 disabled:opacity-50"
                              style={{
                                background: "var(--accent)",
                                color: "var(--text-on-accent)",
                              }}
                            >
                              {sendingSessionId === sess.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : isSent ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <Send className="h-3.5 w-3.5" />
                              )}
                              <span className="max-w-[180px] truncate">
                                {isSent
                                  ? t("lanShareSentToChatBtn")
                                  : t("lanShareSendToChatBtn", { title: activeThreadTitle })}
                              </span>
                            </button>
                          )}

                          {onOpenExternalUrl && (
                            <button
                              type="button"
                              onClick={() => onOpenExternalUrl(sess.url)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition hover:opacity-85"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }}
                              title={t("lanShareOpenInBrowserBtn")}
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              void bridge
                                .lanShareStopSession(sess.id)
                                .then((st) => {
                                  if (mountedRef.current) setStatus(st);
                                })
                                .catch((err) => {
                                  if (mountedRef.current) {
                                    setErrorMsg(err instanceof Error ? err.message : String(err));
                                  }
                                })
                            }
                            className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition hover:opacity-85"
                            style={{
                              background: "var(--danger-bg)",
                              color: "var(--danger-text)",
                            }}
                          >
                            <Square className="h-3 w-3" />
                            <span>{t("lanShareStopSessionBtn")}</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {isReceive && (
                      <div
                        className="space-y-1.5 rounded-lg p-2.5 text-xs"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                          {t("lanShareReceivedFilesHeading", {
                            count: sess.received_files.length,
                          })}
                        </div>
                        {sess.received_files.length === 0 ? (
                          <div className="text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                            {t("lanShareWaitingPhoneUpload")}
                          </div>
                        ) : (
                          <div className="max-h-36 divide-y overflow-y-auto">
                            {sess.received_files.map((rf) => (
                              <div
                                key={`${rf.saved_path}-${rf.received_at_ms}`}
                                className="flex items-center justify-between gap-2 py-1.5"
                                style={{ borderColor: "var(--border-subtle)" }}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-medium">{rf.name}</div>
                                  <div
                                    className="text-[10.5px]"
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    {formatLanBytes(rf.size_bytes)}
                                    {!rf.can_open_directly
                                      ? ` • ${t("lanShareDangerousFileBlocked")}`
                                      : ""}
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  {rf.can_open_directly && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void bridge.openSavedFile(rf.saved_path).catch((err) =>
                                          setErrorMsg(
                                            err instanceof Error ? err.message : String(err),
                                          ),
                                        )
                                      }
                                      className="rounded-md px-2 py-1 text-[11px] font-semibold"
                                      style={{
                                        background: "var(--accent-soft)",
                                        color: "var(--accent)",
                                      }}
                                    >
                                      {t("lanShareOpenFileBtn")}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void bridge.revealSavedFile(rf.saved_path).catch(() => undefined)
                                    }
                                    className="rounded-md px-2 py-1 text-[11px] font-medium"
                                    style={{
                                      background: "var(--bg-surface)",
                                      border: "1px solid var(--border-subtle)",
                                      color: "var(--text-secondary)",
                                    }}
                                  >
                                    {t("lanShareRevealFolderBtn")}
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div
            className="flex items-start gap-2 rounded-xl px-3 py-2 text-[11px]"
            style={{
              background: "var(--bg-sidebar)",
              color: "var(--text-secondary)",
            }}
          >
            <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{t("lanShareFirewallHint")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
