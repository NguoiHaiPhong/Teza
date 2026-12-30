import { Suspense, lazy } from "react";
import {
    AlertTriangle, CheckCircle2, Headphones, Loader2, Mic, Phone, RefreshCw, Volume2
} from "lucide-react";
import { bridge } from "../../bridge";
import { useI18n } from "../../i18n";
import type {
    CallAudioTestResultDto
} from "../../types";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";
import type { useCallsSettings } from "./useCallsSettings";

const CallRecordingsSection = lazy(() =>
  import("../../components/CallRecordingsSection").then((m) => ({ default: m.CallRecordingsSection })),
);

interface Props {
  relayCfg: SettingsModalProps["relayCfg"];
  setActiveTab: (tab: CanonicalSettingsTab) => void;
  selectSubTab: (tab: CanonicalSettingsTab, subTab: string) => void;
  rightPanelRef: React.RefObject<HTMLDivElement | null>;
  callDevicesLoading: SettingsModalProps["callDevicesLoading"];
  onRefreshCallDevices: SettingsModalProps["onRefreshCallDevices"];
  callDevices: SettingsModalProps["callDevices"];
  onSelectCallDevices: SettingsModalProps["onSelectCallDevices"];
  myProfile: SettingsModalProps["myProfile"];
  requestSubTabChange: (tab: CanonicalSettingsTab, subTab: string) => void;
  state: ReturnType<typeof useCallsSettings>;
}

export function CallsPage({
  relayCfg, setActiveTab, selectSubTab, rightPanelRef, callDevicesLoading, onRefreshCallDevices,
  callDevices, onSelectCallDevices, myProfile, requestSubTabChange, state,
}: Props) {
  const {
    setCallDevicesSaved, setCallAudioTesting, setCallAudioTestResult, callAudioTesting,
    effectiveCallDevices, callAudioTestResult, callDevicesSaved,
  } = state;
  const { t } = useI18n();
  return (
    <section data-setting-id="calls-audio" className="space-y-4 p-5">
      <h4
        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
        style={{ color: "var(--text-secondary)" }}
      >
        <Phone className="h-3.5 w-3.5" />
        {t("callAudioSettingsHeading")}
      </h4>

      {relayCfg?.enabled ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-xs"
          style={{
            background: "var(--danger-bg)",
            color: "var(--danger-text)",
          }}
        >
          <span className="font-medium">{t("callRelayUnsupportedBanner")}</span>
          <button
            type="button"
            onClick={() => {
              setActiveTab("system");
              selectSubTab("system", "network");
              rightPanelRef.current?.scrollTo({ top: 0 });
            }}
            className="rounded-lg px-2.5 py-1 font-semibold underline hover:opacity-85"
          >
            {t("callOpenNetworkSettings")}
          </button>
        </div>
      ) : (
        <div
          className="flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs"
          style={{
            background: "rgba(16,185,129,0.12)",
            color: "var(--status-success-text)",
          }}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{t("callDirectStatusReady")}</span>
        </div>
      )}

      <div
        className="space-y-3 rounded-xl p-3.5"
        style={{ background: "var(--bg-surface)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13.5px] font-semibold">
            {t("callAudioDevicesBtn")}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={callAudioTesting || callDevicesLoading}
              onClick={() => {
                setCallAudioTesting(true);
                setCallAudioTestResult(null);
                void bridge
                  .callTestAudio()
                  .then((res: CallAudioTestResultDto) => {
                    const deviceLabel =
                      res.output_device || t("callOsDefaultDevice");
                    setCallAudioTestResult({
                      ok: true,
                      warn: res.output_is_virtual,
                      text: res.output_is_virtual
                        ? t("callTestAudioVirtualResult", {
                            device: deviceLabel,
                          })
                        : t("callTestAudioOkResult", {
                            device: deviceLabel,
                          }),
                    });
                  })
                  .catch((err) => {
                    setCallAudioTestResult({
                      ok: false,
                      text:
                        err instanceof Error ? err.message : String(err),
                    });
                  })
                  .finally(() => setCallAudioTesting(false));
              }}
              className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {callAudioTesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              <span>
                {callAudioTesting
                  ? t("callTestingAudioLabel")
                  : t("callTestAudioBtn")}
              </span>
            </button>
            <button
              type="button"
              disabled={callDevicesLoading}
              onClick={onRefreshCallDevices}
              className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--accent)",
              }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${callDevicesLoading ? "animate-spin" : ""}`}
              />
              <span>{t("callRefreshDevicesBtn")}</span>
            </button>
          </div>
        </div>

        {callDevices && !effectiveCallDevices.hasPhysicalInput && (
          <div
            className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs"
            style={{
              background: "rgba(245,158,11,0.12)",
              border: "1px solid rgba(245,158,11,0.3)",
              color: "var(--status-warn-text)",
            }}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("callNoPhysicalMicWarning")}</span>
          </div>
        )}

        {callDevices &&
          (effectiveCallDevices.inputIsVirtual ||
            effectiveCallDevices.outputIsVirtual) && (
            <div
              className="flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs"
              style={{
                background: "rgba(245,158,11,0.12)",
                border: "1px solid rgba(245,158,11,0.3)",
                color: "var(--status-warn-text)",
              }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {t("callVirtualAudioWarningBanner", {
                  input:
                    effectiveCallDevices.effectiveInput?.name ||
                    t("callOsDefaultDevice"),
                  output:
                    effectiveCallDevices.effectiveOutput?.name ||
                    t("callOsDefaultDevice"),
                })}
              </span>
            </div>
          )}

        <label className="block space-y-1">
          <span
            className="flex items-center gap-1.5 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            <Mic className="h-3.5 w-3.5" />
            {t("callInputDeviceLabel")}
          </span>
          <select
            value={callDevices?.selected_input ?? ""}
            onChange={(e) => {
              setCallDevicesSaved(false);
              setCallAudioTestResult(null);
              void Promise.resolve(
                onSelectCallDevices(
                  e.target.value || null,
                  callDevices?.selected_output ?? null,
                ),
              )
                .then((ok) => {
                  if (ok !== false) setCallDevicesSaved(true);
                })
                .catch(() => setCallDevicesSaved(false));
            }}
            className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <option value="">
              {effectiveCallDevices.defaultInput
                ? `${t("callOsDefaultDevice")} — ${effectiveCallDevices.defaultInput.name}${effectiveCallDevices.defaultInput.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}`
                : t("callOsDefaultDevice")}
            </option>
            {(callDevices?.inputs ?? []).map((dev) => (
              <option key={dev.name} value={dev.name}>
                {dev.name}
                {dev.is_default ? ` (${t("callOsDefaultDevice")})` : ""}
                {dev.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span
            className="flex items-center gap-1.5 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            <Headphones className="h-3.5 w-3.5" />
            {t("callOutputDeviceLabel")}
          </span>
          <select
            value={callDevices?.selected_output ?? ""}
            onChange={(e) => {
              setCallDevicesSaved(false);
              setCallAudioTestResult(null);
              void Promise.resolve(
                onSelectCallDevices(
                  callDevices?.selected_input ?? null,
                  e.target.value || null,
                ),
              )
                .then((ok) => {
                  if (ok !== false) setCallDevicesSaved(true);
                })
                .catch(() => setCallDevicesSaved(false));
            }}
            className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            <option value="">
              {effectiveCallDevices.defaultOutput
                ? `${t("callOsDefaultDevice")} — ${effectiveCallDevices.defaultOutput.name}${effectiveCallDevices.defaultOutput.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}`
                : t("callOsDefaultDevice")}
            </option>
            {(callDevices?.outputs ?? []).map((dev) => (
              <option key={dev.name} value={dev.name}>
                {dev.name}
                {dev.is_default ? ` (${t("callOsDefaultDevice")})` : ""}
                {dev.is_virtual ? ` [${t("callVirtualDeviceTag")}]` : ""}
              </option>
            ))}
          </select>
        </label>

        {callAudioTestResult && (
          <div
            className="flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
            style={
              !callAudioTestResult.ok
                ? {
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }
                : callAudioTestResult.warn
                  ? {
                      background: "rgba(245,158,11,0.12)",
                      color: "var(--status-warn-text)",
                    }
                  : {
                      background: "rgba(16,185,129,0.12)",
                      color: "var(--status-success-text)",
                    }
            }
          >
            {!callAudioTestResult.ok || callAudioTestResult.warn ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <span>{callAudioTestResult.text}</span>
          </div>
        )}

        {callDevicesSaved && (
          <div
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs"
            style={{
              background: "rgba(16,185,129,0.12)",
              color: "var(--status-success-text)",
            }}
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{t("callDevicesSavedNotice")}</span>
          </div>
        )}
      </div>

      <Suspense fallback={null}>
        <CallRecordingsSection
          key={myProfile?.uid || "signed-out"}
          onOpenSttSettings={() => {
            setActiveTab("ai");
            requestSubTabChange("ai", "tts");
          }}
        />
      </Suspense>
    </section>
  );
}
