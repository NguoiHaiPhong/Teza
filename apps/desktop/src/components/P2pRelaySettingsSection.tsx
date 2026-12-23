import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Settings2 } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { P2pRelayConfigDto } from "../types";

export function P2pRelaySettingsSection() {
  const { t } = useI18n();
  const [relayCfg, setRelayCfg] = useState<P2pRelayConfigDto | null>(null);
  const [relayUrl, setRelayUrl] = useState("https://relay.longvu.xyz/");
  const [pipeHost, setPipeHost] = useState("relay.longvu.xyz");
  const [pipePort, setPipePort] = useState("443");
  const [pipeToken, setPipeToken] = useState("");
  const [preferPipe, setPreferPipe] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const st = await bridge.p2pGetStatus();
      setRelayCfg(st.relay);
      setRelayUrl(st.relay.relay_url);
      setPipeHost(st.relay.pipe_host);
      setPipePort(String(st.relay.pipe_port));
      setPreferPipe(st.relay.prefer_pipe_relay);
    } catch {
      return;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (saving) return;
    const portNum = Number(pipePort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setFeedback({ ok: false, text: "Pipe port must be 1–65535" });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const st = await bridge.p2pSaveRelayConfig({
        relay_url: relayUrl.trim(),
        pipe_host: pipeHost.trim(),
        pipe_port: portNum,
        pipe_auth_token: pipeToken.trim() ? pipeToken.trim() : null,
        prefer_pipe_relay: preferPipe,
      });
      setRelayCfg(st.relay);
      setPipeToken("");
      setFeedback({ ok: true, text: t("p2pSavedRelayNotice") });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const tokenSource = relayCfg?.pipe_token_source ?? "none";
  const tokenStatusLabel =
    tokenSource === "custom"
      ? t("p2pPipeTokenStatusCustom")
      : tokenSource === "env"
        ? t("p2pPipeTokenStatusEnv")
        : tokenSource === "builtin"
          ? t("p2pPipeTokenStatusBuiltin")
          : t("p2pPipeTokenStatusNone");

  return (
    <div data-setting-id="network-p2p-relay" className="space-y-2.5 pt-2">
      <div className="flex items-center gap-1.5">
        <Settings2 className="h-3.5 w-3.5" style={{ color: "var(--text-secondary)" }} />
        <h4
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("p2pRelayConfigTitle")}
        </h4>
      </div>
      <div
        className="space-y-2.5 rounded-xl p-3"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("p2pRelayUrlLabel")}
            </label>
            <input
              type="text"
              value={relayUrl}
              onChange={(e) => setRelayUrl(e.target.value)}
              className="w-full rounded-lg px-2.5 py-1.5 font-mono text-xs outline-none"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("p2pPipeHostLabel")}
            </label>
            <input
              type="text"
              value={pipeHost}
              onChange={(e) => setPipeHost(e.target.value)}
              className="w-full rounded-lg px-2.5 py-1.5 font-mono text-xs outline-none"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("p2pPipePortLabel")}
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              value={pipePort}
              onChange={(e) => setPipePort(e.target.value)}
              className="w-full rounded-lg px-2.5 py-1.5 font-mono text-xs outline-none"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <div className="flex items-center justify-between text-[11px]">
              <label style={{ color: "var(--text-secondary)" }}>{t("p2pPipeTokenLabel")}</label>
              <span style={{ color: "var(--accent)" }}>{tokenStatusLabel}</span>
            </div>
            <input
              type="password"
              value={pipeToken}
              onChange={(e) => setPipeToken(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-lg px-2.5 py-1.5 font-mono text-xs outline-none"
              style={{
                background: "var(--bg-sidebar)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
        </div>
        <label
          className="flex cursor-pointer items-center gap-2 text-xs"
          style={{ color: "var(--text-primary)" }}
        >
          <input
            type="checkbox"
            checked={preferPipe}
            onChange={(e) => setPreferPipe(e.target.checked)}
            className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
          />
          <span>{t("p2pPreferPipeLabel")}</span>
        </label>
        {feedback && (
          <div
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
            style={{
              background: feedback.ok ? "rgba(16,185,129,0.12)" : "var(--danger-bg)",
              color: feedback.ok ? "var(--status-success-text)" : "var(--danger-text)",
            }}
          >
            {feedback.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
        <div className="flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="tf-btn flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{t("p2pSaveRelayBtn")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
