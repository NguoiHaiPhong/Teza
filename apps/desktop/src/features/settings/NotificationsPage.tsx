import {
    AtSign,
    Bell, Eye, MessageSquare, Monitor, User, Users,
    Volume2, Zap
} from "lucide-react";
import { useI18n, type TranslationKey } from "../../i18n";
import type {
    NotificationPrefs,
    NotifyBadgeMode,
    NotifyPosition,
    NotifyPreviewMode
} from "../../types";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";
import { SubTabBar, ToggleRow } from "./Controls";

const POSITION_CORNERS: { id: NotifyPosition; labelKey: TranslationKey }[] = [
  { id: "top-left", labelKey: "posTopLeft" },
  { id: "top-right", labelKey: "posTopRight" },
  { id: "bottom-left", labelKey: "posBottomLeft" },
  { id: "bottom-right", labelKey: "posBottomRight" },
];

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  selectSubTab: (tab: CanonicalSettingsTab, subTab: string) => void;
  notifyPrefs: SettingsModalProps["notifyPrefs"];
  patchNotify: (patch: Partial<NotificationPrefs>) => void;
  onTestInAppNotification: SettingsModalProps["onTestInAppNotification"];
  onTestSound: SettingsModalProps["onTestSound"];
  setActiveTab: (tab: CanonicalSettingsTab) => void;
  onTestNotification: SettingsModalProps["onTestNotification"];
}

export function NotificationsPage({
  getSubTab, selectSubTab, notifyPrefs, patchNotify, onTestInAppNotification, onTestSound,
  setActiveTab, onTestNotification,
}: Props) {
  const { t } = useI18n();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("notifications")}
        onSelect={(id) => selectSubTab("notifications", id)}
        items={[
          { id: "general", label: t("subTabNotifyGeneral"), icon: Bell },
          { id: "display", label: t("subTabNotifyDisplay"), icon: Monitor },
        ]}
      />
      <div className="space-y-5 p-5">
        {getSubTab("notifications") === "general" && (
          <>
            <section data-setting-id="notify-general" className="space-y-2">
        <h4
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("notifyGeneralHeading")}
        </h4>
        <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
          <ToggleRow
            icon={<Bell className="h-4 w-4" />}
            label={t("notifyEnableLabel")}
            desc={t("notifyEnableDesc")}
            checked={notifyPrefs.enabled}
            onChange={(enabled) => patchNotify({ enabled })}
          />
          <ToggleRow
            icon={<Monitor className="h-4 w-4" />}
            label={t("notifyCustomPopupLabel")}
            desc={t("notifyCustomPopupDesc")}
            checked={notifyPrefs.useCustomPopup}
            onChange={(useCustomPopup) => patchNotify({ useCustomPopup })}
          />
          <ToggleRow
            icon={<MessageSquare className="h-4 w-4" />}
            label={t("notifyFocusedLabel")}
            desc={t("notifyFocusedDesc")}
            checked={notifyPrefs.notifyWhenFocused}
            onChange={(notifyWhenFocused) => patchNotify({ notifyWhenFocused })}
            action={
              onTestInAppNotification ? (
                <button
                  type="button"
                  onClick={onTestInAppNotification}
                  className="hover-menu shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold"
                  style={{
                    border: "1px solid var(--border-subtle)",
                    color: "var(--accent)",
                  }}
                >
                  {t("notifyTestBtn")}
                </button>
              ) : undefined
            }
          />
          <ToggleRow
            icon={<Volume2 className="h-4 w-4" />}
            label={t("notifySoundLabel")}
            desc={t("notifySoundDesc")}
            checked={notifyPrefs.sound}
            onChange={(sound) => patchNotify({ sound })}
            action={
              <button
                type="button"
                onClick={onTestSound}
                className="hover-menu shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold"
                style={{
                  border: "1px solid var(--border-subtle)",
                  color: "var(--accent)",
                }}
              >
                {t("notifyTestSoundBtn")}
              </button>
            }
          />
          <ToggleRow
            icon={<Zap className="h-4 w-4" />}
            label={t("notifyBuzzLabel")}
            desc={t("notifyBuzzDesc")}
            checked={notifyPrefs.buzz}
            onChange={(buzz) => patchNotify({ buzz })}
          />
          <div className="hover-menu flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 transition">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="shrink-0" style={{ color: "var(--accent)" }}>
                <Volume2 className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{t("ttsNotifyHeading")}</div>
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {t("ttsNotifyShortcutDesc")}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveTab("ai");
                selectSubTab("ai", "tts");
              }}
              className="hover-menu shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold"
              style={{
                border: "1px solid var(--border-subtle)",
                color: "var(--accent)",
              }}
            >
              {t("tabTtsVoice")}
            </button>
          </div>
        </div>
      </section>

      <section data-setting-id="notify-rules" className="space-y-2">
        <h4
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("notifyRulesHeading")}
        </h4>
        <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
          <ToggleRow
            icon={<User className="h-4 w-4" />}
            label={t("notifyDirectLabel")}
            checked={notifyPrefs.notifyDirect}
            onChange={(notifyDirect) => patchNotify({ notifyDirect })}
          />
          <ToggleRow
            icon={<Users className="h-4 w-4" />}
            label={t("notifyGroupLabel")}
            checked={notifyPrefs.notifyGroup}
            onChange={(notifyGroup) => patchNotify({ notifyGroup })}
          />
            <ToggleRow
              icon={<AtSign className="h-4 w-4" />}
              label={t("notifyMentionLabel")}
              desc={t("notifyMentionDesc")}
              checked={notifyPrefs.mentionOverride}
              onChange={(mentionOverride) => patchNotify({ mentionOverride })}
            />
          </div>
        </section>
          </>
        )}

        {getSubTab("notifications") === "display" && (
          <>
            <section data-setting-id="notify-position" className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4
            className="text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("notifyPosHeading")}
          </h4>
          <button
            type="button"
            onClick={onTestNotification}
            className="tf-btn rounded-lg px-3 py-1 text-xs font-semibold"
          >
            {t("notifyTestBtn")}
          </button>
        </div>

        <div
          className="space-y-3 rounded-xl p-3.5"
          style={{ background: "var(--bg-surface)" }}
        >
          <div
            className="grid grid-cols-2 gap-2.5 rounded-xl p-3"
            style={{
              background: "var(--bg-stage)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {POSITION_CORNERS.map((corner) => {
              const active = notifyPrefs.position === corner.id;
              return (
                <button
                  key={corner.id}
                  type="button"
                  onClick={() => patchNotify({ position: corner.id })}
                  className="flex h-14 flex-col justify-between rounded-xl p-2 text-left text-xs font-medium transition"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                    border: `1.5px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                    color: active ? "var(--control-active-text)" : "var(--text-secondary)",
                  }}
                >
                  <div
                    className={`flex w-full ${
                      corner.id.includes("right") ? "justify-end" : "justify-start"
                    }`}
                  >
                    <span
                      className="h-2.5 w-8 rounded-full"
                      style={{
                        background: active ? "var(--accent)" : "var(--text-muted)",
                        opacity: active ? 1 : 0.45,
                      }}
                    />
                  </div>
                  <span>{t(corner.labelKey)}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {t("notifyDurationLabel")}
            </span>
            <div
              className="grid grid-cols-3 gap-1 rounded-xl p-1"
              style={{ background: "var(--bg-sidebar)" }}
            >
              {[3, 5, 8].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => patchNotify({ durationSec: sec })}
                  className="rounded-lg px-3 py-1 text-xs font-medium transition"
                  style={{
                    background:
                      notifyPrefs.durationSec === sec ? "var(--accent)" : "transparent",
                    color:
                      notifyPrefs.durationSec === sec
                        ? "var(--text-on-accent)"
                        : "var(--text-secondary)",
                  }}
                >
                  {t("secondsUnit", { sec })}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {t("notifyMaxVisibleLabel")}
            </span>
            <div
              role="group"
              aria-label={t("notifyMaxVisibleLabel")}
              className="grid grid-cols-5 gap-1 rounded-xl p-1"
              style={{ background: "var(--bg-sidebar)" }}
            >
              {([1, 2, 3, 4, 5] as const).map((count) => {
                const active = notifyPrefs.maxVisible === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => patchNotify({ maxVisible: count })}
                    className="rounded-lg px-2.5 py-1 text-xs font-semibold transition"
                    style={{
                      background: active ? "var(--accent)" : "transparent",
                      color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                    }}
                  >
                    {count}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <section data-setting-id="notify-privacy" className="space-y-2">
        <h4
          className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          <Eye className="h-3.5 w-3.5" />
          {t("notifyPrivacyHeading")}
        </h4>
        <div
          className="grid grid-cols-3 gap-1.5 rounded-xl p-1.5"
          style={{ background: "var(--bg-surface)" }}
        >
          {(
            [
              { id: "full", label: t("privacyFull") },
              { id: "sender_only", label: t("privacySenderOnly") },
              { id: "hidden", label: t("privacyHidden") },
            ] as { id: NotifyPreviewMode; label: string }[]
          ).map((opt) => {
            const active = notifyPrefs.previewMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchNotify({ previewMode: opt.id })}
                className="rounded-lg px-2 py-2 text-xs font-medium transition"
                style={{
                  background: active ? "var(--accent)" : "transparent",
                  color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </section>

      <section data-setting-id="notify-badge" className="space-y-2">
        <h4
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("notifyBadgeHeading")}
        </h4>
        <div className="space-y-2 rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
          <div
            className="grid grid-cols-2 gap-1 rounded-xl p-1"
            style={{ background: "var(--bg-sidebar)" }}
          >
            {(
              [
                { id: "unread_messages", label: t("badgeCountMsgs") },
                { id: "unread_chats", label: t("badgeCountChats") },
              ] as { id: NotifyBadgeMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchNotify({ badgeMode: opt.id })}
                className="rounded-lg py-1.5 text-xs font-medium transition"
                style={{
                  background:
                    notifyPrefs.badgeMode === opt.id ? "var(--accent)" : "transparent",
                  color:
                    notifyPrefs.badgeMode === opt.id
                      ? "var(--text-on-accent)"
                      : "var(--text-secondary)",
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <ToggleRow
            icon={<Bell className="h-4 w-4" />}
            label={t("badgeIncludeMuted")}
            checked={notifyPrefs.includeMutedInBadge}
            onChange={(includeMutedInBadge) => patchNotify({ includeMutedInBadge })}
          />
        </div>
      </section>
          </>
        )}
      </div>
    </>
  );
}
