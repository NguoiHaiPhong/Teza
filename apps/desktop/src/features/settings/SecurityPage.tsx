import {
    CheckCircle2,
    Cloud, Eye,
    EyeOff, Keyboard, Loader2,
    Lock, MessageSquare, MessagesSquare, Phone, QrCode,
    RefreshCw, Shield, Sparkles, User,
    UserCheck,
    Users, Zap
} from "lucide-react";
import { useI18n } from "../../i18n";
import { hashPasscode, validatePasscodeCandidate, verifyPasscode } from "../../utils/passcode";

import type { SettingsModalProps, SettingsTab, CanonicalSettingsTab } from "./types";
import { SubTabBar, ToggleRow } from "./Controls";
import type { useSecuritySettings } from "./useSecuritySettings";

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  requestSubTabChange: (tab: CanonicalSettingsTab, subTab: string) => void;
  passcodeCfg: SettingsModalProps["passcodeCfg"];
  onUpdatePasscode: SettingsModalProps["onUpdatePasscode"];
  requestClose: () => void;
  onLockNow: SettingsModalProps["onLockNow"];
  hasHiddenPin: Exclude<SettingsModalProps["hasHiddenPin"], undefined>;
  hiddenThreadsCount: Exclude<SettingsModalProps["hiddenThreadsCount"], undefined>;
  onOpenSetupHiddenPin: SettingsModalProps["onOpenSetupHiddenPin"];
  onOpenHiddenChats: SettingsModalProps["onOpenHiddenChats"];
  onClose: SettingsModalProps["onClose"];
  onOpenChangeHiddenPin: SettingsModalProps["onOpenChangeHiddenPin"];
  onResetHiddenPin: SettingsModalProps["onResetHiddenPin"];
  requestTabChange: (tab: SettingsTab, targetSettingId?: string) => void;
  onToggleTyping: SettingsModalProps["onToggleTyping"];
  sendTyping: Exclude<SettingsModalProps["sendTyping"], undefined>;
  showTyping: Exclude<SettingsModalProps["showTyping"], undefined>;
  onToggleShareTezaPresence: SettingsModalProps["onToggleShareTezaPresence"];
  shareTezaPresence: Exclude<SettingsModalProps["shareTezaPresence"], undefined>;
  authed: Exclude<SettingsModalProps["authed"], undefined>;
  state: ReturnType<typeof useSecuritySettings>;
}

export function SecurityPage({
  getSubTab, requestSubTabChange, passcodeCfg, onUpdatePasscode, requestClose, onLockNow,
  hasHiddenPin, hiddenThreadsCount, onOpenSetupHiddenPin, onOpenHiddenChats, onClose,
  onOpenChangeHiddenPin, onResetHiddenPin, requestTabChange, onToggleTyping, sendTyping,
  showTyping, onToggleShareTezaPresence, shareTezaPresence, authed, state,
}: Props) {
  const {
    setCurrentPin, setNewPin, setConfirmPin, setPinFeedback, pinBusy, newPin, confirmPin,
    setPinBusy, currentPin, pinFeedback, confirmResetHiddenPin, setConfirmResetHiddenPin,
    resettingHiddenPin, setResettingHiddenPin, zaloPrivacySavedKey, zaloPrivacyLoading,
    loadZaloPrivacy, zaloPrivacy, zaloPrivacyError, zaloPrivacySavingKeys,
    handleUpdateZaloPrivacy,
  } = state;
  const { t, lang } = useI18n();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("security")}
        onSelect={(id) => requestSubTabChange("security", id)}
        items={[
          { id: "passcode", label: t("subTabSecurityAppPin"), icon: Lock },
          { id: "hidden-pin", label: t("subTabSecurityHiddenPin"), icon: EyeOff },
          { id: "teza", label: t("subTabPrivacyTeza"), icon: Eye },
          { id: "zalo", label: t("subTabPrivacyZalo"), icon: Shield },
        ]}
      />
      <div className="space-y-5 p-5">
        {getSubTab("security") === "passcode" && (
          <section data-setting-id="system-passcode" className="space-y-2">
        <div className="flex items-center justify-between">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            <Lock className="h-3.5 w-3.5" />
            {t("passcodeHeading")}
          </h4>
          <span
            className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            style={{
              background: passcodeCfg.enabled
                ? "rgba(16,185,129,0.16)"
                : "var(--bg-surface)",
              color: passcodeCfg.enabled
                ? "var(--status-success-text)"
                : "var(--text-secondary)",
            }}
          >
            {passcodeCfg.enabled ? t("passcodeOn") : t("passcodeOff")}
          </span>
        </div>
        <div
          className="space-y-3 rounded-xl p-3.5"
          style={{ background: "var(--bg-surface)" }}
        >
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("passcodeDesc")}
          </p>

          {!passcodeCfg.enabled ? (
            <form
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (pinBusy) return;
                const err = validatePasscodeCandidate(newPin, confirmPin, t);
                if (err) {
                  setPinFeedback({ ok: false, text: err });
                  return;
                }
                setPinBusy(true);
                setPinFeedback(null);
                void hashPasscode(newPin)
                  .then(({ salt, hash }) => {
                    onUpdatePasscode({
                      ...passcodeCfg,
                      enabled: true,
                      salt,
                      hash,
                      failedAttempts: 0,
                      lockoutUntilMs: 0,
                    });
                    setNewPin("");
                    setConfirmPin("");
                    setPinFeedback({
                      ok: true,
                      text: t("passcodeEnabledMsg"),
                    });
                  })
                  .catch((err2) => setPinFeedback({ ok: false, text: String(err2) }))
                  .finally(() => setPinBusy(false));
              }}
            >
              <input
                type="password"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder={t("passcodeNewPlaceholder")}
                autoComplete="off"
                className="rounded-lg px-3 py-1.5 text-xs outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              />
              <input
                type="password"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value)}
                placeholder={t("passcodeConfirmPlaceholder")}
                autoComplete="off"
                className="rounded-lg px-3 py-1.5 text-xs outline-none"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              />
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={pinBusy}
                  className="tf-btn rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                >
                  {t("passcodeEnableBtn")}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>
                    {t("passcodeAutoLockLabel")}
                  </span>
                  <select
                    value={passcodeCfg.autoLockMinutes}
                    onChange={(e) =>
                      onUpdatePasscode({
                        ...passcodeCfg,
                        autoLockMinutes: Number(e.target.value) || 0,
                      })
                    }
                    className="rounded-lg px-2.5 py-1 text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <option value={0}>{t("passcodeAutoNever")}</option>
                    <option value={1}>{t("passcodeAuto1m")}</option>
                    <option value={5}>{t("passcodeAuto5m")}</option>
                    <option value={15}>{t("passcodeAuto15m")}</option>
                    <option value={60}>{t("passcodeAuto60m")}</option>
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    requestClose();
                    onLockNow();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{t("passcodeLockNowBtn")}</span>
                </button>
              </div>

              <form
                className="space-y-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (pinBusy || !currentPin) return;
                  const err = validatePasscodeCandidate(newPin, confirmPin, t);
                  if (err) {
                    setPinFeedback({ ok: false, text: err });
                    return;
                  }
                  setPinBusy(true);
                  setPinFeedback(null);
                  void verifyPasscode(currentPin, passcodeCfg)
                    .then(async (ok) => {
                      if (!ok) {
                        setPinFeedback({
                          ok: false,
                          text: t("passcodeWrongCurrent"),
                        });
                        return;
                      }
                      const { salt, hash } = await hashPasscode(newPin);
                      onUpdatePasscode({
                        ...passcodeCfg,
                        enabled: true,
                        salt,
                        hash,
                        failedAttempts: 0,
                        lockoutUntilMs: 0,
                      });
                      setCurrentPin("");
                      setNewPin("");
                      setConfirmPin("");
                      setPinFeedback({ ok: true, text: t("passcodeChangedMsg") });
                    })
                    .catch((err2) => setPinFeedback({ ok: false, text: String(err2) }))
                    .finally(() => setPinBusy(false));
                }}
              >
                <div
                  className="grid grid-cols-1 gap-2 border-t pt-2.5 sm:grid-cols-3"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <input
                    type="password"
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value)}
                    placeholder={t("passcodeCurrentPlaceholder")}
                    autoComplete="off"
                    className="rounded-lg px-3 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <input
                    type="password"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value)}
                    placeholder={t("passcodeChangePlaceholder")}
                    autoComplete="off"
                    className="rounded-lg px-3 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                  <input
                    type="password"
                    value={confirmPin}
                    onChange={(e) => setConfirmPin(e.target.value)}
                    placeholder={t("passcodeConfirmNewPlaceholder")}
                    autoComplete="off"
                    className="rounded-lg px-3 py-1.5 text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={pinBusy || !currentPin}
                    className="tf-btn rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    {t("passcodeChangeBtn")}
                  </button>
                  <button
                    type="button"
                    disabled={pinBusy || !currentPin}
                    onClick={() => {
                      if (pinBusy || !currentPin) return;
                      setPinBusy(true);
                      setPinFeedback(null);
                      void verifyPasscode(currentPin, passcodeCfg)
                        .then((ok) => {
                          if (!ok) {
                            setPinFeedback({
                              ok: false,
                              text: t("passcodeWrongCurrent"),
                            });
                            return;
                          }
                          onUpdatePasscode({
                            ...passcodeCfg,
                            enabled: false,
                            salt: "",
                            hash: "",
                            failedAttempts: 0,
                            lockoutUntilMs: 0,
                          });
                          setCurrentPin("");
                          setNewPin("");
                          setConfirmPin("");
                          setPinFeedback({ ok: true, text: t("passcodeDisabledMsg") });
                        })
                        .catch((err2) => setPinFeedback({ ok: false, text: String(err2) }))
                        .finally(() => setPinBusy(false));
                    }}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium hover:opacity-90 disabled:opacity-50"
                    style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                  >
                    {t("passcodeDisableBtn")}
                  </button>
                </div>
              </form>
            </div>
          )}

          {pinFeedback && (
            <div
              className="rounded-lg px-3 py-1.5 text-xs"
              style={
                pinFeedback.ok
                  ? { background: "rgba(16, 185, 129, 0.15)", color: "var(--status-success-text)" }
                  : { background: "var(--danger-bg)", color: "var(--danger-text)" }
              }
            >
              {pinFeedback.text}
            </div>
          )}
        </div>
      </section>
        )}

        {getSubTab("security") === "hidden-pin" && (
          <section data-setting-id="system-hidden-chat-pin" className="space-y-2">
        <div className="flex items-center justify-between">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            <EyeOff className="h-3.5 w-3.5" />
            {t("hiddenChatPinHeading")}
          </h4>
          <span
            className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            style={{
              background: hasHiddenPin
                ? "rgba(16,185,129,0.16)"
                : "var(--bg-surface)",
              color: hasHiddenPin
                ? "var(--status-success-text)"
                : "var(--text-secondary)",
            }}
          >
            {hasHiddenPin ? t("hiddenChatPinConfigured") : t("hiddenChatPinNotSet")}
          </span>
        </div>
        <div
          className="space-y-3 rounded-xl p-3.5"
          style={{ background: "var(--bg-surface)" }}
        >
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("hiddenChatPinDesc")}
          </p>
          {hasHiddenPin && (
            <div className="text-xs font-medium" style={{ color: "var(--text-primary)" }}>
              {t("hiddenChatCountSummary", { count: hiddenThreadsCount })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {!hasHiddenPin ? (
              <button
                type="button"
                onClick={() => onOpenSetupHiddenPin?.()}
                className="tf-btn rounded-lg px-3.5 py-1.5 text-xs font-semibold"
              >
                {t("hiddenChatPinSetupBtn")}
              </button>
            ) : (
              <>
                {onOpenHiddenChats && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenHiddenChats();
                    }}
                    className="tf-btn rounded-lg px-3 py-1.5 text-xs font-semibold"
                  >
                    {lang === "en"
                      ? "Open hidden chats"
                      : lang === "ko"
                        ? "숨긴 대화 열기"
                        : "Mở danh sách trò chuyện ẩn"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenChangeHiddenPin?.()}
                  className="hover-menu rounded-lg px-3 py-1.5 text-xs font-semibold"
                  style={{
                    background: "var(--bg-sidebar)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {t("hiddenChatPinChangeBtn")}
                </button>
                {!confirmResetHiddenPin ? (
                  <button
                    type="button"
                    onClick={() => setConfirmResetHiddenPin(true)}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium hover:opacity-90"
                    style={{
                      background: "var(--danger-bg)",
                      color: "var(--danger-text)",
                    }}
                  >
                    {t("hiddenChatPinResetBtn")}
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="text-xs font-medium"
                      style={{ color: "var(--danger-text)" }}
                    >
                      {t("hiddenChatPinResetConfirmPrompt")}
                    </span>
                    <button
                      type="button"
                      disabled={resettingHiddenPin}
                      onClick={() => {
                        if (resettingHiddenPin) return;
                        setResettingHiddenPin(true);
                        void Promise.resolve(onResetHiddenPin?.()).finally(() => {
                          setResettingHiddenPin(false);
                          setConfirmResetHiddenPin(false);
                        });
                      }}
                      className="rounded-lg px-2.5 py-1 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                      style={{
                        background: "var(--danger-bg)",
                        color: "var(--danger-text)",
                      }}
                    >
                      {t("confirm")}
                    </button>
                    <button
                      type="button"
                      disabled={resettingHiddenPin}
                      onClick={() => setConfirmResetHiddenPin(false)}
                      className="hover-menu rounded-lg px-2.5 py-1 text-xs font-medium"
                      style={{
                        background: "var(--bg-sidebar)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {t("cancel")}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </section>
        )}

        {getSubTab("security") === "teza" && (
          <>
            <section data-setting-id="privacy-passcode-shortcut" className="space-y-2">
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5"
          style={{ background: "var(--bg-surface)" }}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="text-[13px] font-semibold">{t("passcodeHeading")}</span>
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                style={{
                  background: passcodeCfg.enabled
                    ? "rgba(16,185,129,0.16)"
                    : "var(--bg-sidebar)",
                  color: passcodeCfg.enabled
                    ? "var(--status-success-text)"
                    : "var(--text-secondary)",
                }}
              >
                {passcodeCfg.enabled ? t("passcodeOn") : t("passcodeOff")}
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              {t("passcodeDesc")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {passcodeCfg.enabled && (
              <button
                type="button"
                onClick={() => {
                  requestClose();
                  onLockNow();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>{t("passcodeLockNowBtn")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => requestTabChange("security", "system-passcode")}
              className="tf-btn rounded-lg px-3 py-1.5 text-xs font-semibold"
            >
              {passcodeCfg.enabled ? t("passcodeManageBtn") : t("passcodeEnableBtn")}
            </button>
          </div>
        </div>
      </section>
      {onToggleTyping && (
        <section data-setting-id="typing-send" className="space-y-2">
          <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
            <ToggleRow
              icon={<Keyboard className="h-4 w-4" />}
              label={t("sendTypingLabel")}
              desc={t("sendTypingDesc")}
              checked={sendTyping}
              onChange={(enabled) => onToggleTyping("send", enabled)}
            />
          </div>
        </section>
      )}
      {onToggleTyping && (
        <section data-setting-id="typing-show" className="space-y-2">
          <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
            <ToggleRow
              icon={<Eye className="h-4 w-4" />}
              label={t("showTypingLabel")}
              desc={t("showTypingDesc")}
              checked={showTyping}
              onChange={(enabled) => onToggleTyping("show", enabled)}
            />
          </div>
        </section>
      )}
      {onToggleShareTezaPresence && (
        <section data-setting-id="teza-presence-share" className="space-y-2">
          <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
            <ToggleRow
              icon={<Zap className="h-4 w-4" />}
              label={t("tezaPresenceShareLabel")}
              desc={t("tezaPresenceShareDesc")}
              checked={shareTezaPresence}
              onChange={onToggleShareTezaPresence}
            />
          </div>
        </section>
      )}
          </>
        )}
        {getSubTab("security") === "zalo" && (
          <section data-setting-id="zalo-privacy-settings" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            <Shield className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>{t("zaloPrivacyHeading")}</span>
          </h4>
          {zaloPrivacySavedKey && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold"
              style={{ color: "var(--status-success-text)" }}
            >
              <CheckCircle2 className="h-3 w-3" />
              <span>{t("zaloPrivacySavedBadge")}</span>
            </span>
          )}
        </div>
        {authed && (
          <button
            type="button"
            data-testid="zalo-privacy-refresh-btn"
            disabled={zaloPrivacyLoading}
            onClick={loadZaloPrivacy}
            className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition disabled:opacity-45"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${zaloPrivacyLoading ? "animate-spin" : ""}`}
            />
            <span>{t("zaloPrivacyRefreshBtn")}</span>
          </button>
        )}
      </div>

      <div
        className="flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-xs leading-relaxed"
        style={{
          background: "var(--accent-soft)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <Cloud className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
        <span>{t("zaloPrivacySyncBanner")}</span>
      </div>

      {!authed ? (
        <div
          className="rounded-xl p-5 text-center text-xs"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          {t("zaloPrivacyNotSignedIn")}
        </div>
      ) : zaloPrivacyLoading && !zaloPrivacy ? (
        <div
          className="flex items-center justify-center gap-2 rounded-xl py-10 text-xs"
          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
        >
          <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
          <span>{t("zaloPrivacyLoading")}</span>
        </div>
      ) : zaloPrivacyError && !zaloPrivacy ? (
        <div
          role="alert"
          className="space-y-3 rounded-xl p-4 text-xs"
          style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
        >
          <div className="font-semibold">{t("zaloPrivacyLoadError")}</div>
          <div className="opacity-90">{zaloPrivacyError}</div>
          <button
            type="button"
            onClick={loadZaloPrivacy}
            className="tf-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t("zaloPrivacyRetryBtn")}</span>
          </button>
        </div>
      ) : zaloPrivacy ? (
        <div className="space-y-4">
          {zaloPrivacyError && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2 text-xs"
              style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
            >
              {zaloPrivacyError}
            </div>
          )}

          <div className="space-y-1.5">
            <h5
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("zaloPrivacyGroupPersonal")}
            </h5>
            <div
              className="divide-y rounded-xl p-2"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="shrink-0" style={{ color: "var(--accent)" }}>
                    <User className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium">
                      {t("zaloPrivacyViewBirthdayLabel")}
                    </div>
                    <div
                      className="text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("zaloPrivacyViewBirthdayDesc")}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {zaloPrivacySavingKeys.view_birthday && (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      style={{ color: "var(--accent)" }}
                    />
                  )}
                  <select
                    data-testid="zalo-privacy-view-birthday"
                    value={zaloPrivacy.view_birthday}
                    disabled={Boolean(zaloPrivacySavingKeys.view_birthday)}
                    onChange={(e) =>
                      void handleUpdateZaloPrivacy(
                        "view_birthday",
                        Number(e.target.value),
                      )
                    }
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium outline-none disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value={0}>{t("zaloPrivacyBirthdayHide")}</option>
                    <option value={1}>{t("zaloPrivacyBirthdayFull")}</option>
                    <option value={2}>{t("zaloPrivacyBirthdayDayMonth")}</option>
                  </select>
                </div>
              </div>

              <div style={{ borderColor: "var(--border-subtle)" }}>
                <ToggleRow
                  icon={<Eye className="h-4 w-4" />}
                  label={t("zaloPrivacyShowOnlineLabel")}
                  desc={t("zaloPrivacyShowOnlineDesc")}
                  checked={zaloPrivacy.show_online_status === 1}
                  disabled={Boolean(zaloPrivacySavingKeys.show_online_status)}
                  onChange={(checked) =>
                    void handleUpdateZaloPrivacy("show_online_status", checked ? 1 : 0)
                  }
                  action={
                    zaloPrivacySavingKeys.show_online_status ? (
                      <Loader2
                        className="h-3.5 w-3.5 shrink-0 animate-spin"
                        style={{ color: "var(--accent)" }}
                      />
                    ) : undefined
                  }
                />
              </div>

              <div style={{ borderColor: "var(--border-subtle)" }}>
                <ToggleRow
                  icon={<CheckCircle2 className="h-4 w-4" />}
                  label={t("zaloPrivacyDisplaySeenLabel")}
                  desc={t("zaloPrivacyDisplaySeenDesc")}
                  checked={zaloPrivacy.display_seen_status === 1}
                  disabled={Boolean(zaloPrivacySavingKeys.display_seen_status)}
                  onChange={(checked) =>
                    void handleUpdateZaloPrivacy("display_seen_status", checked ? 1 : 0)
                  }
                  action={
                    zaloPrivacySavingKeys.display_seen_status ? (
                      <Loader2
                        className="h-3.5 w-3.5 shrink-0 animate-spin"
                        style={{ color: "var(--accent)" }}
                      />
                    ) : undefined
                  }
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <h5
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("zaloPrivacyGroupMessaging")}
            </h5>
            <div
              className="divide-y rounded-xl p-2"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="shrink-0" style={{ color: "var(--accent)" }}>
                    <MessageSquare className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium">
                      {t("zaloPrivacyReceiveMsgLabel")}
                    </div>
                    <div
                      className="text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("zaloPrivacyReceiveMsgDesc")}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {zaloPrivacySavingKeys.receive_message && (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      style={{ color: "var(--accent)" }}
                    />
                  )}
                  <select
                    data-testid="zalo-privacy-receive-message"
                    value={zaloPrivacy.receive_message}
                    disabled={Boolean(zaloPrivacySavingKeys.receive_message)}
                    onChange={(e) =>
                      void handleUpdateZaloPrivacy(
                        "receive_message",
                        Number(e.target.value),
                      )
                    }
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium outline-none disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value={1}>{t("zaloPrivacyEveryone")}</option>
                    <option value={2}>{t("zaloPrivacyFriendsOnly")}</option>
                  </select>
                </div>
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-2.5"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="shrink-0" style={{ color: "var(--accent)" }}>
                    <Phone className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium">
                      {t("zaloPrivacyAcceptCallLabel")}
                    </div>
                    <div
                      className="text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("zaloPrivacyAcceptCallDesc")}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {zaloPrivacySavingKeys.accept_stranger_call && (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      style={{ color: "var(--accent)" }}
                    />
                  )}
                  <select
                    data-testid="zalo-privacy-accept-call"
                    value={zaloPrivacy.accept_stranger_call}
                    disabled={Boolean(zaloPrivacySavingKeys.accept_stranger_call)}
                    onChange={(e) =>
                      void handleUpdateZaloPrivacy(
                        "accept_stranger_call",
                        Number(e.target.value),
                      )
                    }
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium outline-none disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value={2}>{t("zaloPrivacyFriendsOnly")}</option>
                    <option value={4}>{t("zaloPrivacyFriendsAndContacted")}</option>
                    <option value={3}>{t("zaloPrivacyEveryone")}</option>
                  </select>
                </div>
              </div>

              <div style={{ borderColor: "var(--border-subtle)" }}>
                <ToggleRow
                  icon={<MessagesSquare className="h-4 w-4" />}
                  label={t("zaloPrivacyShowStrangerDirectLabel")}
                  desc={t("zaloPrivacyShowStrangerDirectDesc")}
                  checked={zaloPrivacy.setting_show_stranger_msg_directly === 1}
                  disabled={Boolean(
                    zaloPrivacySavingKeys.setting_show_stranger_msg_directly,
                  )}
                  onChange={(checked) =>
                    void handleUpdateZaloPrivacy(
                      "setting_show_stranger_msg_directly",
                      checked ? 1 : 0,
                    )
                  }
                  action={
                    zaloPrivacySavingKeys.setting_show_stranger_msg_directly ? (
                      <Loader2
                        className="h-3.5 w-3.5 shrink-0 animate-spin"
                        style={{ color: "var(--accent)" }}
                      />
                    ) : undefined
                  }
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <h5
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("zaloPrivacyGroupFriendSources")}
            </h5>
            <div
              className="divide-y rounded-xl p-2"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {(
                [
                  {
                    key: "add_friend_via_phone" as const,
                    icon: <Phone className="h-4 w-4" />,
                    label: t("zaloPrivacyAddViaPhoneLabel"),
                    desc: t("zaloPrivacyAddViaPhoneDesc"),
                  },
                  {
                    key: "add_friend_via_qr" as const,
                    icon: <QrCode className="h-4 w-4" />,
                    label: t("zaloPrivacyAddViaQrLabel"),
                    desc: t("zaloPrivacyAddViaQrDesc"),
                  },
                  {
                    key: "add_friend_via_group" as const,
                    icon: <Users className="h-4 w-4" />,
                    label: t("zaloPrivacyAddViaGroupLabel"),
                    desc: t("zaloPrivacyAddViaGroupDesc"),
                  },
                  {
                    key: "add_friend_via_contact" as const,
                    icon: <UserCheck className="h-4 w-4" />,
                    label: t("zaloPrivacyAddViaContactLabel"),
                    desc: t("zaloPrivacyAddViaContactDesc"),
                  },
                  {
                    key: "display_on_recommend_friend" as const,
                    icon: <Sparkles className="h-4 w-4" />,
                    label: t("zaloPrivacyRecommendFriendLabel"),
                    desc: t("zaloPrivacyRecommendFriendDesc"),
                  },
                ] as const
              ).map((row) => (
                <div key={row.key} style={{ borderColor: "var(--border-subtle)" }}>
                  <ToggleRow
                    icon={row.icon}
                    label={row.label}
                    desc={row.desc}
                    checked={zaloPrivacy[row.key] === 1}
                    disabled={Boolean(zaloPrivacySavingKeys[row.key])}
                    onChange={(checked) =>
                      void handleUpdateZaloPrivacy(row.key, checked ? 1 : 0)
                    }
                    action={
                      zaloPrivacySavingKeys[row.key] ? (
                        <Loader2
                          className="h-3.5 w-3.5 shrink-0 animate-spin"
                          style={{ color: "var(--accent)" }}
                        />
                      ) : undefined
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </section>
        )}
      </div>
    </>
  );
}
