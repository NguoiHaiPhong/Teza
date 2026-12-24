import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDriveDownload,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Square,
  Trash2,
  Upload,
  Wifi,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type {
  P2pDownloadProgressDto,
  P2pShareSessionDto,
  P2pStatusDto,
  LanShareSessionDto,
  LanShareStatusDto,
} from "../types";
import { copyTextReliable } from "../utils/clipboard";
import {
  buildInternetP2pChatMessage,
  formatP2pTransportLabel,
} from "../utils/internetP2pCard";
import { buildLanShareChatMessage, formatLanBytes } from "../utils/lanShareCard";
import { generateQrSvg } from "../utils/qrSvg";

export interface LanShareModalProps {
  open: boolean;
  initialMode?: "send" | "receive";
  initialPaths?: string[];
  activeThreadTitle?: string | null;
  activeThreadKind?: "direct" | "group" | "cloud" | string | null;
  peerOnSameLan?: boolean;
  onClose: () => void;
  onSendChatMessage?: (text: string) => Promise<void>;
  onOpenExternalUrl?: (url: string) => void;
}

function qrToDataUri(url: string): string {
  try {
    const svg = generateQrSvg(url, 152);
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
  activeThreadKind = null,
  peerOnSameLan = false,
  onClose,
  onSendChatMessage,
  onOpenExternalUrl,
}: LanShareModalProps) {
  const { lang, t } = useI18n();
  const mountedRef = useRef(true);
  const p2pDlIdRef = useRef(`p2p-modal-${Date.now().toString(36)}`);

  const isGroupShare = activeThreadKind === "group";
  const defaultRoute: "lan" | "internet" | "relay_only" = isGroupShare
    ? "internet"
    : activeThreadTitle && !peerOnSameLan
      ? "internet"
      : "lan";
  const [tab, setTab] = useState<"send" | "receive">(initialMode);
  const [route, setRoute] = useState<"lan" | "internet" | "relay_only">(defaultRoute);
  const [showOptions, setShowOptions] = useState(false);

  const [lanStatus, setLanStatus] = useState<LanShareStatusDto | null>(null);
  const [p2pStatus, setP2pStatus] = useState<P2pStatusDto | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [selectedIp, setSelectedIp] = useState("");
  const [ttlSecs, setTtlSecs] = useState(1800);
  const [pinDraft, setPinDraft] = useState("");
  const [maxDownloads, setMaxDownloads] = useState(0);
  const [saveDir, setSaveDir] = useState("");

  const [creating, setCreating] = useState(false);
  const [sendingSessionId, setSendingSessionId] = useState<string | null>(null);
  const [sentSessionIds, setSentSessionIds] = useState<Set<string>>(() => new Set());
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [ticketDraft, setTicketDraft] = useState("");
  const [recvPin, setRecvPin] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [dlProgress, setDlProgress] = useState<P2pDownloadProgressDto | null>(null);

  const refreshAll = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const [lan, p2p] = await Promise.all([
        bridge.lanShareGetStatus(),
        bridge.p2pGetStatus(),
      ]);
      if (!mountedRef.current) return;
      setLanStatus(lan);
      setP2pStatus(p2p);
      setSelectedIp((prev) => {
        if (prev && lan.interfaces.some((i) => i.ip === prev)) return prev;
        return lan.interfaces.find((i) => i.is_default)?.ip ?? lan.interfaces[0]?.ip ?? "";
      });
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    mountedRef.current = true;
    setTab(initialMode);
    setRoute(
      activeThreadKind === "group"
        ? "internet"
        : activeThreadTitle && !peerOnSameLan
          ? "internet"
          : "lan",
    );
    setShowOptions(false);
    setErrorMsg(null);
    if (initialPaths && initialPaths.length > 0) {
      const seen = new Set<string>();
      const clean: string[] = [];
      for (const p of initialPaths) {
        if (p && !seen.has(p.toLowerCase())) {
          seen.add(p.toLowerCase());
          clean.push(p);
        }
      }
      setSelectedPaths(clean);
    }
    void refreshAll();

    let unlistenLan: (() => void) | null = null;
    let unlistenP2p: (() => void) | null = null;
    let unlistenDl: (() => void) | null = null;
    void bridge
      .onLanShareUpdated((st) => {
        if (mountedRef.current) setLanStatus(st);
      })
      .then((fn) => {
        if (mountedRef.current) unlistenLan = fn;
        else fn();
      })
      .catch(() => undefined);

    void bridge
      .onP2pShareUpdated((st) => {
        if (mountedRef.current) setP2pStatus(st);
      })
      .then((fn) => {
        if (mountedRef.current) unlistenP2p = fn;
        else fn();
      })
      .catch(() => undefined);

    void bridge
      .onP2pDownloadProgress((ev) => {
        if (!mountedRef.current) return;
        if (ev.download_id !== p2pDlIdRef.current) return;
        setDlProgress(ev);
        if (ev.done) setDownloading(false);
      })
      .then((fn) => {
        if (mountedRef.current) unlistenDl = fn;
        else fn();
      })
      .catch(() => undefined);

    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      unlistenLan?.();
      unlistenP2p?.();
      unlistenDl?.();
    };
  }, [open, initialMode, initialPaths, activeThreadTitle, activeThreadKind, peerOnSameLan, refreshAll]);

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
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickFolder = async () => {
    setErrorMsg(null);
    try {
      const picked = await bridge.lanSharePickFolder();
      if (!picked || !mountedRef.current) return;
      setSelectedPaths((prev) =>
        prev.some((p) => p.toLowerCase() === picked.toLowerCase()) ? prev : [...prev, picked],
      );
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickSaveDir = async () => {
    setErrorMsg(null);
    try {
      const picked = await bridge.lanSharePickFolder(t("lanSharePickSaveDirBtn"));
      if (picked && mountedRef.current) setSaveDir(picked);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const markSent = (id: string) => {
    setSentSessionIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  const handlePrimarySend = async () => {
    if (creating || selectedPaths.length === 0) return;
    setCreating(true);
    setErrorMsg(null);
    const shouldAutoSend = Boolean(onSendChatMessage && activeThreadTitle);
    try {
      if (route === "lan") {
        const sess = await bridge.lanShareCreateSend({
          paths: selectedPaths,
          pin: pinDraft.trim() || null,
          ttl_secs: ttlSecs,
          max_downloads: maxDownloads > 0 ? maxDownloads : null,
          selected_ip: selectedIp || null,
        });
        if (shouldAutoSend && onSendChatMessage) {
          const text = buildLanShareChatMessage({
            title: sess.title,
            totalFiles: sess.total_files,
            totalBytes: sess.total_bytes,
            url: sess.url,
            hasPin: sess.has_pin,
          });
          await onSendChatMessage(text);
          if (mountedRef.current) markSent(sess.id);
        } else if (mountedRef.current) {
          setExpandedSessionId(sess.id);
        }
      } else {
        const sess = await bridge.p2pCreateSend({
          paths: selectedPaths,
          pin: pinDraft.trim() || null,
          ttl_secs: ttlSecs,
          force_relay_pipe: route === "relay_only",
        });
        if (shouldAutoSend && onSendChatMessage) {
          const text = buildInternetP2pChatMessage({
            title: sess.title,
            totalFiles: sess.total_files,
            totalBytes: sess.total_bytes,
            ticket: sess.ticket,
            hasPin: sess.has_pin,
          });
          await onSendChatMessage(text);
          if (mountedRef.current) markSent(sess.id);
        } else if (mountedRef.current) {
          setExpandedSessionId(sess.id);
        }
      }
      if (mountedRef.current) {
        setSelectedPaths([]);
        void refreshAll();
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  };

  const handleCreateReceive = async () => {
    if (creating) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      const sess = await bridge.lanShareCreateReceive({
        save_dir: saveDir.trim() || null,
        pin: pinDraft.trim() || null,
        ttl_secs: ttlSecs,
        selected_ip: selectedIp || null,
      });
      if (mountedRef.current) {
        setExpandedSessionId(sess.id);
        void refreshAll();
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  };

  const handleSendLanCard = async (sess: LanShareSessionDto) => {
    if (!onSendChatMessage || sendingSessionId) return;
    setSendingSessionId(sess.id);
    setErrorMsg(null);
    try {
      await onSendChatMessage(
        buildLanShareChatMessage({
          title: sess.title,
          totalFiles: sess.total_files,
          totalBytes: sess.total_bytes,
          url: sess.url,
          hasPin: sess.has_pin,
        }),
      );
      if (mountedRef.current) markSent(sess.id);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setSendingSessionId(null);
    }
  };

  const handleSendP2pCard = async (sess: P2pShareSessionDto) => {
    if (!onSendChatMessage || sendingSessionId) return;
    setSendingSessionId(sess.id);
    setErrorMsg(null);
    try {
      await onSendChatMessage(
        buildInternetP2pChatMessage({
          title: sess.title,
          totalFiles: sess.total_files,
          totalBytes: sess.total_bytes,
          ticket: sess.ticket,
          hasPin: sess.has_pin,
        }),
      );
      if (mountedRef.current) markSent(sess.id);
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setSendingSessionId(null);
    }
  };

  const handleCopy = (id: string, value: string) => {
    void copyTextReliable(value)
      .then(() => {
        if (!mountedRef.current) return;
        setCopiedSessionId(id);
        window.setTimeout(() => {
          if (mountedRef.current) {
            setCopiedSessionId((cur) => (cur === id ? null : cur));
          }
        }, 1500);
      })
      .catch(() => undefined);
  };

  const handleDownloadTicket = async () => {
    const raw = ticketDraft.trim();
    if (!raw || downloading) return;
    const dlId = `p2p-modal-${Date.now().toString(36)}`;
    p2pDlIdRef.current = dlId;
    setDownloading(true);
    setErrorMsg(null);
    setDlProgress(null);
    try {
      const res = await bridge.p2pDownloadFromTicket(dlId, raw, recvPin.trim() || null);
      if (mountedRef.current) setDlProgress(res);
    } catch (err) {
      if (mountedRef.current) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg.replace(/^Error:\s*/i, "").trim());
      }
    } finally {
      if (mountedRef.current) setDownloading(false);
    }
  };

  const interfaces = lanStatus?.interfaces ?? [];
  const lanSendSessions = useMemo(
    () => (lanStatus?.sessions ?? []).filter((s) => s.mode !== "receive"),
    [lanStatus],
  );
  const lanRecvSessions = useMemo(
    () => (lanStatus?.sessions ?? []).filter((s) => s.mode === "receive"),
    [lanStatus],
  );
  const p2pSessions = useMemo(() => p2pStatus?.sessions ?? [], [p2pStatus]);

  const sendRowsCount = lanSendSessions.length + p2pSessions.length;

  const qrCache = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of [...lanSendSessions, ...lanRecvSessions]) {
      map.set(s.url, qrToDataUri(s.url));
    }
    return map;
  }, [lanSendSessions, lanRecvSessions]);

  const dlPct =
    dlProgress && dlProgress.total_bytes > 0
      ? Math.min(100, Math.round((dlProgress.bytes_downloaded / dlProgress.total_bytes) * 100))
      : 0;
  const dlSpeed =
    dlProgress && dlProgress.speed_bps > 0
      ? `${(dlProgress.speed_bps / (1024 * 1024)).toFixed(1)} MB/s`
      : "";

  const canDirectChatSend = Boolean(onSendChatMessage && activeThreadTitle);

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
        className="flex max-h-[86vh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl shadow-2xl"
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
              {route === "lan" ? <Wifi className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">{t("lanShareModalTitle")}</h2>
              <p className="truncate text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("lanShareModalSubtitle")}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={loadingStatus}
              onClick={() => void refreshAll()}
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

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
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
              onClick={() => {
                setTab("send");
                setErrorMsg(null);
              }}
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
              onClick={() => {
                setTab("receive");
                setErrorMsg(null);
              }}
              className="flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
              style={
                tab === "receive"
                  ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                  : { color: "var(--text-secondary)" }
              }
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t("lanShareTabReceive")}</span>
            </button>
          </div>

          {tab === "send" ? (
            <>
              <div
                className="space-y-3 rounded-xl p-3.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="lan-share-pick-files-btn"
                    disabled={creating}
                    onClick={() => void handlePickFiles()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition hover:opacity-85 disabled:opacity-50"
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
                    className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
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

                {selectedPaths.length > 0 && (
                  <div
                    className="max-h-28 divide-y overflow-y-auto rounded-lg"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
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

                {isGroupShare && (
                  <div className="space-y-1.5 pt-0.5" data-testid="group-share-route-selector">
                    <div className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                      {t("quickShareGroupRouteLabel")}
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {(
                        [
                          {
                            id: "internet" as const,
                            icon: Globe,
                            title: t("quickShareRouteAutoTitle"),
                            desc: t("quickShareRouteAutoDesc"),
                          },
                          {
                            id: "lan" as const,
                            icon: Wifi,
                            title: t("quickShareRouteLanTitle"),
                            desc: t("quickShareRouteLanDesc"),
                          },
                          {
                            id: "relay_only" as const,
                            icon: Shield,
                            title: t("quickShareRouteRelayTitle"),
                            desc: t("quickShareRouteRelayDesc"),
                          },
                        ] as const
                      ).map((opt) => {
                        const active = route === opt.id;
                        const Icon = opt.icon;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`group-share-route-${opt.id}`}
                            onClick={() => setRoute(opt.id)}
                            className="flex items-start gap-2.5 rounded-xl px-3 py-2 text-left transition"
                            style={{
                              background: active ? "var(--accent-soft)" : "var(--bg-sidebar)",
                              border: active
                                ? "1px solid var(--accent)"
                                : "1px solid var(--border-subtle)",
                            }}
                          >
                            <Icon
                              className="mt-0.5 h-3.5 w-3.5 shrink-0"
                              style={{ color: active ? "var(--accent)" : "var(--text-secondary)" }}
                            />
                            <div className="min-w-0 flex-1">
                              <div
                                className="text-xs font-semibold"
                                style={{ color: active ? "var(--accent)" : "var(--text-primary)" }}
                              >
                                {opt.title}
                              </div>
                              <div
                                className="text-[11px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {opt.desc}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium"
                      style={{
                        background:
                          route === "lan"
                            ? "rgba(16, 185, 129, 0.12)"
                            : "var(--accent-soft)",
                        color:
                          route === "lan"
                            ? "var(--status-success-text, #34d399)"
                            : "var(--accent)",
                      }}
                    >
                      {route === "lan" ? (
                        <Wifi className="h-3 w-3" />
                      ) : route === "relay_only" ? (
                        <Shield className="h-3 w-3" />
                      ) : (
                        <Globe className="h-3 w-3" />
                      )}
                      <span>
                        {route === "lan"
                          ? t("p2pScopeLan")
                          : route === "relay_only"
                            ? t("p2pScopeRelayOnly")
                            : t("p2pScopeInternet")}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowOptions((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition hover:opacity-80"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      <span>{t("quickShareOptionsBtn")}</span>
                      {showOptions ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="lan-share-create-send-btn"
                    disabled={creating || selectedPaths.length === 0}
                    onClick={() => void handlePrimarySend()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold shadow-xs transition hover:opacity-90 disabled:opacity-50"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    {creating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : canDirectChatSend ? (
                      <Send className="h-3.5 w-3.5" />
                    ) : (
                      <QrCode className="h-3.5 w-3.5" />
                    )}
                    <span className="max-w-[200px] truncate">
                      {creating
                        ? t("p2pCreatingBtn")
                        : canDirectChatSend
                          ? t("quickShareSendBtn", { title: activeThreadTitle! })
                          : t("p2pCreateSendBtn")}
                    </span>
                  </button>
                </div>

                {showOptions && (
                  <div
                    className="space-y-2.5 border-t pt-3"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    <div className="space-y-1">
                      <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {t("quickShareModeLabel")}
                      </div>
                      <div
                        className="grid grid-cols-3 gap-1 rounded-lg p-1"
                        style={{ background: "var(--bg-sidebar)" }}
                      >
                        <button
                          type="button"
                          onClick={() => setRoute("lan")}
                          className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition"
                          style={
                            route === "lan"
                              ? { background: "var(--bg-surface)", color: "var(--accent)" }
                              : { color: "var(--text-secondary)" }
                          }
                        >
                          <Wifi className="h-3 w-3 shrink-0" />
                          <span className="truncate">{t("p2pScopeLan")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRoute("internet")}
                          className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition"
                          style={
                            route === "internet"
                              ? { background: "var(--bg-surface)", color: "var(--accent)" }
                              : { color: "var(--text-secondary)" }
                          }
                        >
                          <Globe className="h-3 w-3 shrink-0" />
                          <span className="truncate">{t("p2pScopeInternet")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRoute("relay_only")}
                          className="flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition"
                          style={
                            route === "relay_only"
                              ? { background: "var(--bg-surface)", color: "var(--accent)" }
                              : { color: "var(--text-secondary)" }
                          }
                        >
                          <Shield className="h-3 w-3 shrink-0" />
                          <span className="truncate">{t("p2pScopeRelayOnly")}</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          className="block text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("lanSharePinLabel")}
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          value={pinDraft}
                          onChange={(e) =>
                            setPinDraft(e.target.value.replace(/\D/g, "").slice(0, 6))
                          }
                          placeholder={t("lanSharePinPlaceholder")}
                          className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          className="block text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("lanShareTtlLabel")}
                        </label>
                        <select
                          value={ttlSecs}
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
                      {route === "lan" && (
                        <>
                          <div className="space-y-1">
                            <label
                              className="block text-[11px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("lanShareIpLabel")}
                            </label>
                            <select
                              value={selectedIp}
                              disabled={interfaces.length === 0}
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
                            <label
                              className="block text-[11px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("lanShareMaxDownloadsLabel")}
                            </label>
                            <select
                              value={maxDownloads}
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
                        </>
                      )}
                    </div>

                    {route === "lan" && (
                      <div
                        className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11px]"
                        style={{
                          background: "var(--bg-sidebar)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                        <span>{t("lanShareFirewallHint")}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
                  style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{errorMsg}</span>
                </div>
              )}

              {sendRowsCount > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">
                      {t("quickShareActiveCount", { count: sendRowsCount })}
                    </span>
                    {sendRowsCount > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          void Promise.all([
                            bridge.lanShareStopAll(),
                            bridge.p2pStopAll(),
                          ]).then(([lan, p2p]) => {
                            if (mountedRef.current) {
                              setLanStatus(lan);
                              setP2pStatus(p2p);
                            }
                          });
                        }}
                        className="rounded-lg px-2 py-0.5 text-[11px] font-semibold"
                        style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                      >
                        {t("lanShareStopAllBtn")}
                      </button>
                    )}
                  </div>

                  {lanSendSessions.map((sess) => {
                    const expanded = expandedSessionId === sess.id;
                    const qrUri = qrCache.get(sess.url) ?? "";
                    const isSent = sentSessionIds.has(sess.id);
                    const isCopied = copiedSessionId === sess.id;
                    return (
                      <div
                        key={sess.id}
                        className="space-y-2 rounded-xl p-2.5"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <Wifi
                            className="h-4 w-4 shrink-0"
                            style={{ color: "var(--status-success-text, #34d399)" }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold" title={sess.title}>
                                {sess.title}
                              </span>
                              {sess.has_pin && (
                                <Lock
                                  className="h-3 w-3 shrink-0"
                                  style={{ color: "var(--status-warn-text, #f59e0b)" }}
                                />
                              )}
                            </div>
                            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                              {formatLanBytes(sess.total_bytes)} •{" "}
                              {t("lanShareSessionExpiresIn", {
                                time: formatRemainingMins(sess.expires_at_ms, nowMs),
                              })}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setExpandedSessionId(expanded ? null : sess.id)}
                              title={expanded ? t("quickShareHideQrBtn") : t("quickShareShowQrBtn")}
                              className="rounded-lg p-1.5 transition hover:opacity-80"
                              style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
                            >
                              <QrCode className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopy(sess.id, sess.url)}
                              title={t("lanShareCopyLinkBtn")}
                              className="rounded-lg p-1.5 transition hover:opacity-80"
                              style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
                            >
                              {isCopied ? (
                                <Check className="h-3.5 w-3.5" style={{ color: "var(--status-success-text)" }} />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {canDirectChatSend && (
                              <button
                                type="button"
                                disabled={sendingSessionId === sess.id}
                                onClick={() => void handleSendLanCard(sess)}
                                title={t("lanShareSendToChatBtn", { title: activeThreadTitle! })}
                                className="rounded-lg p-1.5 transition hover:opacity-85 disabled:opacity-50"
                                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                              >
                                {isSent ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void bridge
                                  .lanShareStopSession(sess.id)
                                  .then((st) => mountedRef.current && setLanStatus(st))
                              }
                              title={t("lanShareStopSessionBtn")}
                              className="rounded-lg p-1.5 transition hover:opacity-80"
                              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                            >
                              <Square className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {expanded && (
                          <div
                            className="flex flex-col items-center gap-2.5 border-t pt-2.5 sm:flex-row"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            {qrUri && (
                              <div className="shrink-0 rounded-lg bg-white p-1.5">
                                <img src={qrUri} alt={sess.url} className="h-[112px] w-[112px]" />
                              </div>
                            )}
                            <div className="w-full min-w-0 flex-1 space-y-1.5">
                              <input
                                type="text"
                                readOnly
                                value={sess.url}
                                onFocus={(e) => e.currentTarget.select()}
                                className="w-full rounded-lg px-2 py-1 font-mono text-[11px] outline-none"
                                style={{
                                  background: "var(--bg-sidebar)",
                                  border: "1px solid var(--border-subtle)",
                                  color: "var(--text-primary)",
                                }}
                              />
                              <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                                {sess.has_pin && <span>PIN: {sess.pin_preview}</span>}
                                <span>
                                  {sess.downloads_count} lượt • {sess.active_transfers} đang truyền
                                </span>
                                {onOpenExternalUrl && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenExternalUrl(sess.url)}
                                    className="inline-flex items-center gap-1 hover:underline"
                                    style={{ color: "var(--accent)" }}
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    <span>{t("lanShareOpenInBrowserBtn")}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {p2pSessions.map((sess) => {
                    const expanded = expandedSessionId === sess.id;
                    const isSent = sentSessionIds.has(sess.id);
                    const isCopied = copiedSessionId === sess.id;
                    return (
                      <div
                        key={sess.id}
                        className="space-y-2 rounded-xl p-2.5"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <Globe
                            className="h-4 w-4 shrink-0"
                            style={{ color: "var(--accent)" }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold" title={sess.title}>
                                {sess.title}
                              </span>
                              {sess.has_pin && (
                                <Lock
                                  className="h-3 w-3 shrink-0"
                                  style={{ color: "var(--status-warn-text, #f59e0b)" }}
                                />
                              )}
                            </div>
                            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                              {formatLanBytes(sess.total_bytes)} •{" "}
                              {t("lanShareSessionExpiresIn", {
                                time: formatRemainingMins(sess.expires_at_ms, nowMs),
                              })}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setExpandedSessionId(expanded ? null : sess.id)}
                              title={expanded ? t("quickShareHideQrBtn") : t("quickShareShowQrBtn")}
                              className="rounded-lg p-1.5 transition hover:opacity-80"
                              style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
                            >
                              {expanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopy(sess.id, sess.ticket)}
                              title={t("p2pCopyTicketBtn")}
                              className="rounded-lg p-1.5 transition hover:opacity-80"
                              style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)" }}
                            >
                              {isCopied ? (
                                <Check className="h-3.5 w-3.5" style={{ color: "var(--status-success-text)" }} />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {canDirectChatSend && (
                              <button
                                type="button"
                                disabled={sendingSessionId === sess.id}
                                onClick={() => void handleSendP2pCard(sess)}
                                title={t("lanShareSendToChatBtn", { title: activeThreadTitle! })}
                                className="rounded-lg p-1.5 transition hover:opacity-85 disabled:opacity-50"
                                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                              >
                                {isSent ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void bridge
                                  .p2pStopSession(sess.id)
                                  .then((st) => mountedRef.current && setP2pStatus(st))
                              }
                              title={t("lanShareStopSessionBtn")}
                              className="rounded-lg p-1.5 transition hover:opacity-80"
                              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                            >
                              <Square className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {expanded && (
                          <div
                            className="space-y-1.5 border-t pt-2"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <input
                              type="text"
                              readOnly
                              value={sess.ticket}
                              onFocus={(e) => e.currentTarget.select()}
                              className="w-full rounded-lg px-2 py-1 font-mono text-[11px] outline-none"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-primary)",
                              }}
                            />
                            <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                              {sess.has_pin ? `PIN: ${sess.pin_preview} • ` : ""}
                              {t("p2pSessionStats", {
                                files: sess.total_files,
                                size: formatLanBytes(sess.total_bytes),
                                sent: formatLanBytes(sess.bytes_sent),
                                active: sess.active_transfers,
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div
                className="space-y-2.5 rounded-xl p-3.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Smartphone className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>{t("quickSharePhoneReceiveTitle")}</span>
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
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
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
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="lan-share-create-receive-btn"
                    disabled={creating}
                    onClick={() => void handleCreateReceive()}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
                    style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                  >
                    {creating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <HardDriveDownload className="h-3.5 w-3.5" />
                    )}
                    <span>{t("lanShareCreateReceiveBtn")}</span>
                  </button>
                </div>

                {lanRecvSessions.map((sess) => {
                  const qrUri = qrCache.get(sess.url) ?? "";
                  return (
                    <div
                      key={sess.id}
                      className="space-y-2 border-t pt-3"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div className="flex flex-col items-center gap-3 sm:flex-row">
                        {qrUri && (
                          <div className="shrink-0 rounded-lg bg-white p-1.5">
                            <img src={qrUri} alt={sess.url} className="h-[116px] w-[116px]" />
                          </div>
                        )}
                        <div className="w-full min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
                            <span>
                              {t("lanShareSessionExpiresIn", {
                                time: formatRemainingMins(sess.expires_at_ms, nowMs),
                              })}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void bridge
                                  .lanShareStopSession(sess.id)
                                  .then((st) => mountedRef.current && setLanStatus(st))
                              }
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold"
                              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                            >
                              <Square className="h-2.5 w-2.5" />
                              <span>{t("lanShareStopSessionBtn")}</span>
                            </button>
                          </div>
                          <input
                            type="text"
                            readOnly
                            value={sess.url}
                            onFocus={(e) => e.currentTarget.select()}
                            className="w-full rounded-lg px-2 py-1 font-mono text-[11px] outline-none"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          />
                          <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                            {sess.received_files.length === 0
                              ? t("lanShareWaitingPhoneUpload")
                              : t("lanShareReceivedFilesHeading", {
                                  count: sess.received_files.length,
                                })}
                          </div>
                        </div>
                      </div>
                      {sess.received_files.length > 0 && (
                        <div className="max-h-28 divide-y overflow-y-auto rounded-lg px-2" style={{ background: "var(--bg-sidebar)" }}>
                          {sess.received_files.map((rf) => (
                            <div
                              key={`${rf.saved_path}-${rf.received_at_ms}`}
                              className="flex items-center justify-between gap-2 py-1.5 text-xs"
                              style={{ borderColor: "var(--border-subtle)" }}
                            >
                              <span className="min-w-0 flex-1 truncate">{rf.name}</span>
                              <div className="flex shrink-0 items-center gap-1">
                                {rf.can_open_directly && (
                                  <button
                                    type="button"
                                    onClick={() => void bridge.openSavedFile(rf.saved_path)}
                                    className="rounded px-2 py-0.5 text-[11px] font-semibold"
                                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                                  >
                                    {t("lanShareOpenFileBtn")}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void bridge.revealSavedFile(rf.saved_path)}
                                  className="rounded px-2 py-0.5 text-[11px]"
                                  style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                                >
                                  {t("lanShareRevealFolderBtn")}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div
                className="space-y-2.5 rounded-xl p-3.5"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Globe className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>{t("p2pReceiveSectionHeading")}</span>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={ticketDraft}
                    disabled={downloading}
                    onChange={(e) => setTicketDraft(e.target.value)}
                    placeholder={t("p2pTicketPlaceholder")}
                    className="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 font-mono text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={recvPin}
                    disabled={downloading}
                    onChange={(e) => setRecvPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="PIN"
                    className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none sm:w-20"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                  {downloading ? (
                    <button
                      type="button"
                      onClick={() => void bridge.p2pCancelDownload(p2pDlIdRef.current)}
                      className="inline-flex shrink-0 items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold"
                      style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                    >
                      <Square className="h-3 w-3" />
                      <span>{t("lanShareCardCancelBtn")}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!ticketDraft.trim()}
                      onClick={() => void handleDownloadTicket()}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
                      style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t("p2pDownloadByTicketBtn")}</span>
                    </button>
                  )}
                </div>

                {downloading && (
                  <div className="space-y-1">
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ background: "var(--bg-sidebar)" }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-150"
                        style={{ width: `${Math.max(4, dlPct)}%`, background: "var(--accent)" }}
                      />
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {dlProgress?.phase === "connecting"
                        ? t("p2pCardConnecting")
                        : `${dlPct}% • ${formatLanBytes(dlProgress?.bytes_downloaded ?? 0)}${
                            dlSpeed ? ` • ${dlSpeed}` : ""
                          } • ${formatP2pTransportLabel(dlProgress?.transport, lang)}`}
                    </div>
                  </div>
                )}

                {dlProgress && dlProgress.done && !dlProgress.cancelled && dlProgress.primary_path && (
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                    <span
                      className="inline-flex items-center gap-1 font-medium"
                      style={{ color: "var(--status-success-text, #34d399)" }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>
                        {t("lanShareCardDone", {
                          count: dlProgress.saved_paths.length,
                          size: formatLanBytes(dlProgress.bytes_downloaded),
                        })}
                        {dlSpeed ? ` • ${dlSpeed}` : ""} (
                        {formatP2pTransportLabel(dlProgress.transport, lang)})
                      </span>
                    </span>
                    {dlProgress.can_open_directly && (
                      <button
                        type="button"
                        onClick={() => void bridge.openSavedFile(dlProgress.primary_path!)}
                        className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                        style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                      >
                        {t("lanShareOpenFileBtn")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void bridge.revealSavedFile(dlProgress.primary_path!)}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>{t("lanShareRevealFolderBtn")}</span>
                    </button>
                  </div>
                )}
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
                  style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{errorMsg}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
