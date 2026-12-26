import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Square,
  Trash2,
  Volume2,
  Wifi,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import { ttsPlayer, useTtsPlayer } from "../utils/ttsPlayer";
import type {
  ChatFolderDto,
  TtsConfigDto,
  TtsConfigUpdateDto,
  TtsDownloadProgressDto,
  TtsNotifyScope,
  TtsProsody,
  TtsServerTestResultDto,
  TtsSource,
  TtsStatusDto,
  TtsVoiceInfoDto,
} from "../types";

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface TtsSettingsSectionProps {
  customFolders: ChatFolderDto[];
  onConfigUpdated?: (cfg: TtsConfigDto) => void;
}

export function TtsSettingsSection({
  customFolders,
  onConfigUpdated,
}: TtsSettingsSectionProps) {
  const { t } = useI18n();
  const playerSnap = useTtsPlayer();

  const [config, setConfig] = useState<TtsConfigDto | null>(null);
  const [status, setStatus] = useState<TtsStatusDto | null>(null);
  const [voices, setVoices] = useState<TtsVoiceInfoDto[]>([]);
  const [progress, setProgress] = useState<TtsDownloadProgressDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [serverUrlDraft, setServerUrlDraft] = useState("");
  const [serverKeyDraft, setServerKeyDraft] = useState("");
  const [serverTesting, setServerTesting] = useState(false);
  const [serverTestRes, setServerTestRes] = useState<TtsServerTestResultDto | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refreshAll = async () => {
    try {
      const [cfg, st, voiceList] = await Promise.all([
        bridge.ttsGetConfig(),
        bridge.ttsGetStatus(),
        bridge.ttsListVoices(),
      ]);
      setConfig(cfg);
      setStatus(st);
      setVoices(voiceList);
      setServerUrlDraft(cfg.server_url || "");
      ttsPlayer.setCachedConfig(cfg);
      onConfigUpdated?.(cfg);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshAll();
    let unlisten: (() => void) | null = null;
    void bridge.onTtsDownloadProgress((ev) => {
      setProgress(ev);
      if (ev.stage === "ready" || ev.stage === "error" || ev.stage === "paused") {
        void bridge.ttsGetStatus().then(setStatus).catch(() => undefined);
        if (ev.stage === "ready") {
          void bridge.ttsListVoices().then(setVoices).catch(() => undefined);
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const patchConfig = async (update: TtsConfigUpdateDto) => {
    setSaving(true);
    setActionError(null);
    try {
      const next = await bridge.ttsUpdateConfig(update);
      setConfig(next);
      ttsPlayer.setCachedConfig(next);
      onConfigUpdated?.(next);
      const st = await bridge.ttsGetStatus();
      setStatus(st);
      if (update.local_dir !== undefined || update.source !== undefined) {
        const v = await bridge.ttsListVoices();
        setVoices(v);
      }
    } catch (err) {
      setActionError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const groupedVoices = useMemo(() => {
    const groups: Record<string, TtsVoiceInfoDto[]> = {
      "Miền Bắc": [],
      "Miền Trung": [],
      "Miền Nam": [],
    };
    for (const v of voices) {
      if (v.region === "Trung") groups["Miền Trung"].push(v);
      else if (v.region === "Nam") groups["Miền Nam"].push(v);
      else groups["Miền Bắc"].push(v);
    }
    return groups;
  }, [voices]);

  const isPreviewPlaying =
    (playerSnap.speaking || playerSnap.loading) && playerSnap.currentSourceKey === "tts-preview";

  if (loading || !config || !status) {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
        style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
      >
        <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
        <span>{t("loadingPanelLabel")}</span>
      </div>
    );
  }

  const dlPercent =
    progress && (status.downloading || progress.stage === "verifying" || progress.stage === "extracting")
      ? progress.percent
      : status.partial_bytes > 0 && status.total_pack_bytes > 0
        ? Math.min(99, Math.floor((status.partial_bytes * 100) / status.total_pack_bytes))
        : 0;

  return (
    <div data-setting-id="ai-tts" className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Volume2 className="h-4 w-4" style={{ color: "var(--accent)" }} />
          <h4 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
            {t("ttsHeading")}
          </h4>
        </div>
        <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {t("ttsDesc")}
        </p>
      </div>

      {actionError && (
        <div className="flex items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="flex-1">{actionError}</span>
          <button type="button" onClick={() => setActionError(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Source selector */}
      <div
        className="space-y-3 rounded-xl p-3.5 text-xs"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
          {t("ttsSourceLabel")}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              { id: "vieneu_auto" as TtsSource, label: t("ttsSourceVieneuAuto") },
              { id: "vieneu_local" as TtsSource, label: t("ttsSourceVieneuLocal") },
              { id: "openai_server" as TtsSource, label: t("ttsSourceOpenaiServer") },
              { id: "system" as TtsSource, label: t("ttsSourceSystem") },
            ] as const
          ).map((opt) => {
            const active = config.source === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={saving}
                onClick={() => void patchConfig({ source: opt.id })}
                className="rounded-lg px-3 py-2 text-left text-xs font-medium transition"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--bg-sidebar)",
                  color: active ? "var(--accent)" : "var(--text-primary)",
                  border: active ? "1px solid var(--accent)" : "1px solid var(--border-subtle)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Managed VieNeu Q8 Runtime Card */}
        {config.source === "vieneu_auto" && (
          <div
            className="space-y-2.5 rounded-lg p-3"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {status.managed_installed ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : status.downloading ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" style={{ color: "var(--accent)" }} />
                ) : (
                  <HardDrive className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
                )}
                <span className="font-medium" style={{ color: "var(--text-primary)" }}>
                  {status.managed_installed
                    ? `${t("ttsStatusReady")} (${formatMb(status.managed_bytes)})`
                    : status.downloading
                      ? status.download_throttled
                        ? t("ttsStatusDownloadingBg", { percent: dlPercent })
                        : t("ttsStatusDownloading", { percent: dlPercent })
                      : t("ttsStatusNotInstalled")}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {!status.managed_installed && !status.downloading && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionError(null);
                      void bridge
                        .ttsDownloadRuntime(true)
                        .then((st) => {
                          setStatus(st);
                          return bridge.ttsListVoices().then(setVoices);
                        })
                        .catch((e) => setActionError(String(e)));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition hover:brightness-110"
                    style={{
                      background: "var(--accent)",
                      color: "var(--text-on-accent)",
                    }}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{t("ttsDownloadNowBtn")}</span>
                  </button>
                )}
                {status.downloading && status.download_throttled && (
                  <button
                    type="button"
                    onClick={() => void bridge.ttsDownloadRuntime(true).then(setStatus).catch(() => undefined)}
                    className="rounded-lg px-2 py-1 text-[11px] font-semibold"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      border: "1px solid var(--accent)",
                    }}
                  >
                    {t("ttsBoostDownloadBtn")}
                  </button>
                )}
                {status.downloading && (
                  <button
                    type="button"
                    onClick={() => void bridge.ttsCancelDownload()}
                    className="hover-menu rounded-lg px-2 py-1 text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("ttsCancelDownloadBtn")}
                  </button>
                )}
                {status.managed_installed && (
                  <button
                    type="button"
                    onClick={() =>
                      void bridge
                        .ttsDeleteRuntime()
                        .then((st) => {
                          setStatus(st);
                          setProgress(null);
                          return refreshAll();
                        })
                        .catch((e) => setActionError(String(e)))
                    }
                    className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-500"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>{t("ttsDeleteRuntimeBtn")}</span>
                  </button>
                )}
              </div>
            </div>

            {(status.downloading || (status.partial_bytes > 0 && !status.managed_installed)) && (
              <div className="space-y-1">
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-200"
                    style={{ width: `${dlPercent}%`, background: "var(--accent)" }}
                  />
                </div>
                <div
                  className="flex items-center justify-between text-[11px] tabular-nums"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>
                    {formatMb(progress?.downloaded_bytes ?? status.partial_bytes)} /{" "}
                    {formatMb(status.total_pack_bytes)}
                    {progress?.stage === "verifying"
                      ? " · SHA-256..."
                      : progress?.stage === "extracting"
                        ? " · Đang giải nén..."
                        : ""}
                  </span>
                  {progress && progress.bytes_per_sec > 0 && status.downloading && (
                    <span>{formatMb(progress.bytes_per_sec)}/s</span>
                  )}
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-start justify-between gap-3 pt-1">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
                  <Wifi className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                  <span>{t("ttsAutoPrefetchLabel")}</span>
                </div>
                <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("ttsAutoPrefetchDesc")}
                </p>
              </div>
              <input
                type="checkbox"
                checked={config.auto_prefetch}
                onChange={(e) =>
                  void patchConfig({
                    auto_prefetch: e.target.checked,
                    prefetch_opted_out: e.target.checked ? false : config.prefetch_opted_out,
                  })
                }
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
              />
            </label>
          </div>
        )}

        {/* Custom local folder */}
        {config.source === "vieneu_local" && (
          <div
            className="space-y-2 rounded-lg p-3"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="font-medium" style={{ color: "var(--text-primary)" }}>
              {t("ttsLocalDirLabel")}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={config.local_dir}
                onChange={(e) => setConfig({ ...config, local_dir: e.target.value })}
                onBlur={() => void patchConfig({ local_dir: config.local_dir })}
                placeholder={t("ttsLocalDirPlaceholder")}
                className="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                onClick={() =>
                  void bridge
                    .ttsPickLocalDir()
                    .then((picked) => {
                      if (picked) return patchConfig({ local_dir: picked });
                    })
                    .catch((e) => setActionError(String(e)))
                }
                className="hover-menu inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>{t("ttsPickDirBtn")}</span>
              </button>
            </div>
            {config.local_dir && (
              <div className="flex items-center gap-1.5 text-[11px]">
                {status.local_dir_ready ? (
                  <span className="inline-flex items-center gap-1 text-emerald-500">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{t("ttsStatusReady")}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-amber-500">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>{status.local_dir_error || "Thư mục chưa đủ tệp VieNeu."}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* OpenAI-compatible LAN Server */}
        {config.source === "openai_server" && (
          <div
            className="space-y-2 rounded-lg p-3"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
              <Server className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
              <span>{t("ttsServerUrlLabel")}</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={serverUrlDraft}
                onChange={(e) => setServerUrlDraft(e.target.value)}
                onBlur={() => {
                  if (serverUrlDraft.trim() !== config.server_url) {
                    void patchConfig({ server_url: serverUrlDraft });
                  }
                }}
                placeholder={t("ttsServerUrlPlaceholder")}
                className="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                disabled={serverTesting || !serverUrlDraft.trim()}
                onClick={async () => {
                  setServerTesting(true);
                  setServerTestRes(null);
                  try {
                    await patchConfig({
                      server_url: serverUrlDraft,
                      ...(serverKeyDraft.trim() ? { server_api_key: serverKeyDraft.trim() } : {}),
                    });
                    const res = await bridge.ttsTestServer(serverUrlDraft, serverKeyDraft);
                    setServerTestRes(res);
                  } catch (e) {
                    setServerTestRes({ ok: false, message: String(e), voices_count: null, latency_ms: 0 });
                  } finally {
                    setServerTesting(false);
                  }
                }}
                className="hover-menu inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{
                  background: "var(--accent-soft)",
                  border: "1px solid var(--accent)",
                  color: "var(--accent)",
                }}
              >
                {serverTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                <span>{t("ttsServerTestBtn")}</span>
              </button>
            </div>
            <input
              type="password"
              value={serverKeyDraft}
              onChange={(e) => setServerKeyDraft(e.target.value)}
              onBlur={() => {
                if (serverKeyDraft.trim()) {
                  void patchConfig({ server_api_key: serverKeyDraft.trim() });
                }
              }}
              placeholder={
                config.has_server_api_key
                  ? "•••••••• (đã lưu khóa API — nhập mới để thay)"
                  : t("ttsServerApiKeyPlaceholder")
              }
              className="w-full rounded-lg px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
            {serverTestRes && (
              <div
                className={`flex items-center gap-1.5 text-[11px] ${
                  serverTestRes.ok ? "text-emerald-500" : "text-rose-500"
                }`}
              >
                {serverTestRes.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>
                  {serverTestRes.message}
                  {serverTestRes.latency_ms > 0 ? ` (${serverTestRes.latency_ms} ms)` : ""}
                </span>
              </div>
            )}
          </div>
        )}

        {config.source !== "system" && (
          <label className="flex cursor-pointer items-start justify-between gap-3 pt-1">
            <div className="min-w-0 flex-1">
              <div className="font-medium" style={{ color: "var(--text-primary)" }}>
                {t("ttsFallbackSystemLabel")}
              </div>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("ttsFallbackSystemDesc")}
              </p>
            </div>
            <input
              type="checkbox"
              checked={config.fallback_to_system}
              onChange={(e) => void patchConfig({ fallback_to_system: e.target.checked })}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
            />
          </label>
        )}
      </div>

      {/* Voice, Speed, Prosody, Volume & Preview */}
      <div
        className="space-y-3 rounded-xl p-3.5 text-xs"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold" style={{ color: "var(--text-primary)" }}>
            {t("ttsVoiceLabel")}
          </label>
          <button
            type="button"
            onClick={() => {
              ttsPlayer.toggleSource("tts-preview", {
                text: t("ttsSampleSentence"),
                label: t("ttsSampleBtn"),
                voice: config.voice,
                speed: config.speed,
              });
            }}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:brightness-110"
            style={{
              background: isPreviewPlaying ? "var(--danger-bg)" : "var(--accent)",
              color: isPreviewPlaying ? "var(--danger-text)" : "var(--text-on-accent)",
            }}
          >
            {isPreviewPlaying ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                <span>{t("ttsStopBtn")}</span>
              </>
            ) : (
              <>
                <Play className="h-3 w-3 fill-current" />
                <span>{t("ttsSampleBtn")}</span>
              </>
            )}
          </button>
        </div>

        <select
          value={config.voice}
          onChange={(e) => void patchConfig({ voice: e.target.value })}
          className="w-full rounded-lg px-3 py-2 text-xs outline-none"
          style={{
            background: "var(--bg-sidebar)",
            border: "1px solid var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {Object.entries(groupedVoices).map(([groupLabel, items]) =>
            items.length > 0 ? (
              <optgroup key={groupLabel} label={groupLabel}>
                {items.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.featured ? `⭐ ` : ""}
                    {v.name} — {v.gender === "female" ? "Nữ" : "Nam"}
                    {v.description ? ` (${v.description})` : ""}
                  </option>
                ))}
              </optgroup>
            ) : null,
          )}
        </select>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span style={{ color: "var(--text-secondary)" }}>{t("ttsSpeedLabel")}</span>
              <span className="font-mono font-semibold tabular-nums" style={{ color: "var(--accent)" }}>
                {config.speed.toFixed(2)}×
              </span>
            </div>
            <input
              type="range"
              min={0.7}
              max={1.5}
              step={0.05}
              value={config.speed}
              onChange={(e) => void patchConfig({ speed: Number(e.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span style={{ color: "var(--text-secondary)" }}>{t("ttsVolumeLabel")}</span>
              <span className="font-mono font-semibold tabular-nums" style={{ color: "var(--accent)" }}>
                {Math.round(config.volume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.2}
              max={1.0}
              step={0.05}
              value={config.volume}
              onChange={(e) => void patchConfig({ volume: Number(e.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span style={{ color: "var(--text-secondary)" }}>{t("ttsProsodyLabel")}</span>
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "auto" as TtsProsody, label: t("ttsProsodyAuto") },
                { id: "expressive" as TtsProsody, label: t("ttsProsodyExpressive") },
                { id: "off" as TtsProsody, label: t("ttsProsodyOff") },
              ] as const
            ).map((opt) => {
              const active = config.prosody === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void patchConfig({ prosody: opt.id })}
                  className="rounded-lg px-2.5 py-1 text-[11px] font-medium transition"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--bg-sidebar)",
                    color: active ? "var(--accent)" : "var(--text-secondary)",
                    border: active ? "1px solid var(--accent)" : "1px solid var(--border-subtle)",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Smart Notification Reading */}
      <div
        className="space-y-3 rounded-xl p-3.5 text-xs"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
          {t("ttsNotifyHeading")}
        </div>

        <label className="flex cursor-pointer items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-medium" style={{ color: "var(--text-primary)" }}>
              {t("ttsNotifyEnableLabel")}
            </div>
            <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("ttsNotifyEnableDesc")}
            </p>
          </div>
          <input
            type="checkbox"
            checked={config.notify_read_enabled}
            onChange={(e) => void patchConfig({ notify_read_enabled: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
        </label>

        {config.notify_read_enabled && (
          <div className="space-y-3 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="space-y-1.5">
              <div style={{ color: "var(--text-secondary)" }}>{t("ttsNotifyScopeLabel")}</div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {(
                  [
                    { id: "mentions_and_urgent" as TtsNotifyScope, label: t("ttsNotifyScopeMentionsUrgent") },
                    { id: "all" as TtsNotifyScope, label: t("ttsNotifyScopeAll") },
                    { id: "direct_only" as TtsNotifyScope, label: t("ttsNotifyScopeDirect") },
                    { id: "selected_folders" as TtsNotifyScope, label: t("ttsNotifyScopeFolders") },
                  ] as const
                ).map((opt) => {
                  const active = config.notify_read_scope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void patchConfig({ notify_read_scope: opt.id })}
                      className="rounded-lg px-2.5 py-1.5 text-left text-[11.5px] font-medium transition"
                      style={{
                        background: active ? "var(--accent-soft)" : "var(--bg-sidebar)",
                        color: active ? "var(--accent)" : "var(--text-primary)",
                        border: active ? "1px solid var(--accent)" : "1px solid var(--border-subtle)",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {config.notify_read_scope === "selected_folders" && (
              <div className="space-y-1.5">
                {customFolders.length === 0 ? (
                  <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    {t("ttsNotifyFoldersEmpty")}
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {customFolders.map((f) => {
                      const checked = config.notify_read_folder_ids.includes(f.id);
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            const next = checked
                              ? config.notify_read_folder_ids.filter((id) => id !== f.id)
                              : [...config.notify_read_folder_ids, f.id];
                            void patchConfig({ notify_read_folder_ids: next });
                          }}
                          className="rounded-full px-2.5 py-1 text-[11px] font-medium transition"
                          style={{
                            background: checked ? "var(--accent-soft)" : "var(--bg-sidebar)",
                            color: checked ? "var(--accent)" : "var(--text-secondary)",
                            border: checked ? "1px solid var(--accent)" : "1px solid var(--border-subtle)",
                          }}
                        >
                          {f.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span style={{ color: "var(--text-secondary)" }}>{t("ttsNotifyMaxCharsLabel")}</span>
                <span className="font-mono font-semibold tabular-nums" style={{ color: "var(--accent)" }}>
                  {config.notify_read_max_chars}
                </span>
              </div>
              <input
                type="range"
                min={60}
                max={300}
                step={15}
                value={config.notify_read_max_chars}
                onChange={(e) => void patchConfig({ notify_read_max_chars: Number(e.target.value) })}
                className="w-full accent-[var(--accent)]"
              />
            </div>
          </div>
        )}
      </div>

      {/* AI Assistant TTS Integration */}
      <div
        className="space-y-2.5 rounded-xl p-3.5 text-xs"
        style={{
          background: "var(--bg-surface)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-1.5 font-semibold" style={{ color: "var(--text-primary)" }}>
          <Bot className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          <span>{t("ttsAiHeading")}</span>
        </div>

        <label className="flex cursor-pointer items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-medium" style={{ color: "var(--text-primary)" }}>
              {t("ttsAiAutoReadLabel")}
            </div>
            <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("ttsAiAutoReadDesc")}
            </p>
          </div>
          <input
            type="checkbox"
            checked={config.ai_auto_read_replies}
            onChange={(e) => void patchConfig({ ai_auto_read_replies: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
        </label>

        <label className="flex cursor-pointer items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-medium" style={{ color: "var(--text-primary)" }}>
              {t("ttsAiAllowToolLabel")}
            </div>
            <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("ttsAiAllowToolDesc")}
            </p>
          </div>
          <input
            type="checkbox"
            checked={config.ai_allow_speak_tool}
            onChange={(e) => void patchConfig({ ai_allow_speak_tool: e.target.checked })}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]"
          />
        </label>
      </div>
    </div>
  );
}
