import {
    AlertTriangle, CheckCircle2, EyeOff, Heart, Keyboard, Monitor, RotateCcw, X
} from "lucide-react";
import { useI18n } from "../../i18n";
import {
    formatHotkeyDisplay
} from "../../utils/captureHotkeys";
import { EmojiGlyph } from "../../components/RetroEmoticon";
import {
    QUICK_REACT_SHORTCUT_EMOJIS, saveQuickReactShortcutPref, type QuickReactModifier
} from "../../utils/reactionPicker";

import type { SettingsModalProps } from "./types";
import type { useShortcutsSettings } from "./useShortcutsSettings";

interface Props {
  sendOnEnter: SettingsModalProps["sendOnEnter"];
  state: ReturnType<typeof useShortcutsSettings>;
}

export function ShortcutsPage({
  sendOnEnter, state,
}: Props) {
  const {
    setRecordingCaptureKey, setCaptureHotkeyError, captureHotkeySaving, captureHotkeys,
    saveCaptureHotkeys, recordingCaptureKey, captureHotkeyError, quickReactPref,
    setQuickReactPref,
  } = state;
  const { t } = useI18n();
  return (
    <section data-setting-id="system-shortcuts" className="space-y-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            <Keyboard className="h-3.5 w-3.5" />
            {t("shortcutsHeading")}
          </h4>
        </div>

        <div
          className="space-y-2.5 rounded-xl p-3 text-xs"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
              {t("captureHotkeysHeading")}
            </span>
            <button
              type="button"
              disabled={
                captureHotkeySaving ||
                (captureHotkeys.hide_hotkey === captureHotkeys.default_hide_hotkey &&
                  captureHotkeys.include_hotkey === captureHotkeys.default_include_hotkey)
              }
              onClick={() =>
                void saveCaptureHotkeys(
                  captureHotkeys.default_hide_hotkey,
                  captureHotkeys.default_include_hotkey,
                )
              }
              className="hover-menu inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t("captureHotkeysResetBtn")}</span>
            </button>
          </div>

          {(
            [
              {
                slot: "hide" as const,
                icon: EyeOff,
                label: t("shortcutScreenshotHideWindow"),
                value: captureHotkeys.hide_hotkey,
                registered: captureHotkeys.hide_registered,
                conflict: captureHotkeys.hide_conflict,
              },
              {
                slot: "include" as const,
                icon: Monitor,
                label: t("shortcutScreenshotIncludeWindow"),
                value: captureHotkeys.include_hotkey,
                registered: captureHotkeys.include_registered,
                conflict: captureHotkeys.include_conflict,
              },
            ] as const
          ).map((row) => {
            const Icon = row.icon;
            const isRec = recordingCaptureKey === row.slot;
            return (
              <div
                key={row.slot}
                className="space-y-1.5 rounded-lg p-2.5"
                style={{
                  background: "var(--bg-sidebar)",
                  border: isRec
                    ? "1px solid var(--accent)"
                    : row.conflict
                      ? "1px solid rgba(245, 158, 11, 0.55)"
                      : "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Icon
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                    />
                    <span
                      className="truncate font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {row.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {isRec ? (
                      <span
                        className="animate-pulse rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                          border: "1px solid var(--accent)",
                        }}
                      >
                        {t("captureHotkeyRecordingPrompt")}
                      </span>
                    ) : (
                      <kbd
                        className="rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: row.value ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        {row.value ? formatHotkeyDisplay(row.value) : t("captureHotkeyDisabled")}
                      </kbd>
                    )}
                    <button
                      type="button"
                      disabled={captureHotkeySaving}
                      onClick={() => {
                        setCaptureHotkeyError(null);
                        setRecordingCaptureKey((cur) => (cur === row.slot ? null : row.slot));
                      }}
                      className="hover-menu rounded-md px-2 py-1 text-[11px] font-medium disabled:opacity-45"
                      style={{
                        background: isRec ? "var(--accent-soft)" : "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        color: isRec ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      {isRec ? t("cancel") : t("captureHotkeyChangeBtn")}
                    </button>
                    {row.value && !isRec && (
                      <button
                        type="button"
                        disabled={captureHotkeySaving}
                        title={t("captureHotkeyClearBtn")}
                        onClick={() => {
                          const nextHide =
                            row.slot === "hide" ? "" : captureHotkeys.hide_hotkey;
                          const nextInclude =
                            row.slot === "include" ? "" : captureHotkeys.include_hotkey;
                          void saveCaptureHotkeys(nextHide, nextInclude);
                        }}
                        className="hover-menu rounded-md p-1 text-[11px] disabled:opacity-45"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11px]">
                  {row.conflict ? (
                    <span className="inline-flex items-center gap-1 font-medium text-amber-500">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>{t("captureHotkeyConflictWarn")}</span>
                    </span>
                  ) : row.value && row.registered ? (
                    <span className="inline-flex items-center gap-1 text-emerald-500">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>{t("captureHotkeyActiveGlobal")}</span>
                    </span>
                  ) : (
                    <span style={{ color: "var(--text-secondary)" }}>
                      {t("captureHotkeyDisabledHint")}
                    </span>
                  )}
                </div>
              </div>
            );
          })}

          {captureHotkeyError && (
            <div className="flex items-center gap-1.5 rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-500">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{captureHotkeyError}</span>
            </div>
          )}
        </div>

        <div
          data-setting-id="quick-react-shortcut"
          className="space-y-2.5 rounded-xl p-3 text-xs"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: "var(--text-primary)" }}>
              <Heart className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span>{t("shortcutQuickReactHeading")}</span>
            </div>
            <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("shortcutQuickReactDesc")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "shift" as QuickReactModifier, label: "Shift + Click" },
                { id: "alt" as QuickReactModifier, label: "Alt + Click" },
                { id: "off" as QuickReactModifier, label: t("shortcutQuickReactOff") },
              ] as const
            ).map((opt) => {
              const active = quickReactPref.modifier === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`quick-react-modifier-${opt.id}`}
                  aria-pressed={active}
                  onClick={() =>
                    setQuickReactPref(
                      saveQuickReactShortcutPref({
                        ...quickReactPref,
                        modifier: opt.id,
                      }),
                    )
                  }
                  className="rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--bg-sidebar)",
                    color: active ? "var(--control-active-text)" : "var(--text-secondary)",
                    border: active
                      ? "1px solid var(--accent)"
                      : "1px solid var(--border-subtle)",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {quickReactPref.modifier !== "off" && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {t("shortcutQuickReactEmojiLabel")}
              </span>
              <div className="flex items-center gap-1">
                {QUICK_REACT_SHORTCUT_EMOJIS.map((emoji) => {
                  const active = quickReactPref.emoji === emoji;
                  return (
                    <button
                      key={emoji}
                      type="button"
                      data-testid="quick-react-emoji-btn"
                      data-emoji={emoji}
                      aria-pressed={active}
                      onClick={() =>
                        setQuickReactPref(
                          saveQuickReactShortcutPref({
                            ...quickReactPref,
                            emoji,
                          }),
                        )
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg transition-transform hover:scale-110 active:scale-95"
                      style={{
                        background: active ? "var(--accent-soft)" : "var(--bg-sidebar)",
                        border: active
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                      }}
                    >
                      <EmojiGlyph emoji={emoji} size={16} animated={false} />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div
          className="space-y-1.5 rounded-xl p-3 text-xs"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {[
            { key: "Ctrl + K", desc: t("shortcutGlobalSearch") },
            { key: "Ctrl + F", desc: t("shortcutInChatSearch") },
            { key: "Ctrl + 1..9", desc: t("shortcutSwitchFolder") },
            { key: "Alt + ↑ / ↓", desc: t("shortcutSwitchThread") },
            { key: "Alt + Shift + ↓", desc: t("shortcutNextUnread") },
            { key: "Ctrl + ,", desc: t("shortcutOpenSettings") },
            { key: "Ctrl + L", desc: t("shortcutLockApp") },
            { key: "Ctrl + Shift + T", desc: t("shortcutDraftTranslate") },
            { key: "F1", desc: t("shortcutFeatureGuide") },
            {
              key: sendOnEnter ? "Shift + Enter" : "Enter",
              desc: t("shortcutNewline"),
            },
            ...(quickReactPref.modifier !== "off"
              ? [
                  {
                    key:
                      quickReactPref.modifier === "alt"
                        ? "Alt + Click"
                        : "Shift + Click",
                    desc: t("shortcutQuickReact", { emoji: quickReactPref.emoji }),
                  },
                ]
              : []),
            { key: "Double-click / Ctrl + Click", desc: t("shortcutQuickReply") },
            { key: "Ctrl + Right-click", desc: t("shortcutCopyNumber") },
            { key: "Esc", desc: t("shortcutEsc") },
          ].map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-2 py-0.5">
              <span style={{ color: "var(--text-secondary)" }}>{item.desc}</span>
              <kbd
                className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--accent)",
                }}
              >
                {item.key}
              </kbd>
            </div>
          ))}
        </div>
      </section>
  );
}
