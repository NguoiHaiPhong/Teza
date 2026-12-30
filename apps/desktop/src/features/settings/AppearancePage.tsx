import {
    Cake, ExternalLink, EyeOff, Languages, MessageSquareText, Palette, Send, Sparkles
} from "lucide-react";
import { UI_LANGUAGE_OPTIONS, useI18n } from "../../i18n";
import { useEmojiStyle } from "../../utils/emojiStyleContext";
import { RetroEmoticon } from "../../components/RetroEmoticon";
import { MAX_QUICK_MESSAGES } from "../../utils/quickMessages";
import { ThemePicker, UiZoomPicker } from "../../components/ThemePicker";
import { RelayImage } from "../../components/RelayImage";

import type { SettingsModalProps, CanonicalSettingsTab, ConfirmAction } from "./types";
import { SubTabBar, ToggleRow } from "./Controls";

interface Props {
  getSubTab: (tab: CanonicalSettingsTab) => string;
  selectSubTab: (tab: CanonicalSettingsTab, subTab: string) => void;
  blockedStickersConfig: SettingsModalProps["blockedStickersConfig"];
  theme: SettingsModalProps["theme"];
  systemTheme: SettingsModalProps["systemTheme"];
  onThemeChange: SettingsModalProps["onThemeChange"];
  onFollowSystemChange: SettingsModalProps["onFollowSystemChange"];
  onFontSizeChange: SettingsModalProps["onFontSizeChange"];
  fontSize: SettingsModalProps["fontSize"];
  onDensityChange: SettingsModalProps["onDensityChange"];
  density: SettingsModalProps["density"];
  onStandaloneMediaViewerChange: SettingsModalProps["onStandaloneMediaViewerChange"];
  standaloneMediaViewer: Exclude<SettingsModalProps["standaloneMediaViewer"], undefined>;
  onShowBirthdayRemindersChange: SettingsModalProps["onShowBirthdayRemindersChange"];
  showBirthdayReminders: Exclude<SettingsModalProps["showBirthdayReminders"], undefined>;
  sendOnEnter: SettingsModalProps["sendOnEnter"];
  onSendOnEnterChange: SettingsModalProps["onSendOnEnterChange"];
  stickerSuggestEnabled: SettingsModalProps["stickerSuggestEnabled"];
  onStickerSuggestEnabledChange: SettingsModalProps["onStickerSuggestEnabledChange"];
  onOpenQuickMessages: SettingsModalProps["onOpenQuickMessages"];
  quickMessagesCount: Exclude<SettingsModalProps["quickMessagesCount"], undefined>;
  authed: Exclude<SettingsModalProps["authed"], undefined>;
  onClose: SettingsModalProps["onClose"];
  onClearBlockedStickers: SettingsModalProps["onClearBlockedStickers"];
  confirmAction: ConfirmAction;
  setConfirmAction: React.Dispatch<React.SetStateAction<ConfirmAction>>;
  onBlockedStickerModeChange: SettingsModalProps["onBlockedStickerModeChange"];
  threads: Exclude<SettingsModalProps["threads"], undefined>;
  onUnblockStickerRule: SettingsModalProps["onUnblockStickerRule"];
}

export function AppearancePage({
  getSubTab, selectSubTab, blockedStickersConfig, theme, systemTheme, onThemeChange,
  onFollowSystemChange, onFontSizeChange, fontSize, onDensityChange, density,
  onStandaloneMediaViewerChange, standaloneMediaViewer, onShowBirthdayRemindersChange,
  showBirthdayReminders, sendOnEnter, onSendOnEnterChange, stickerSuggestEnabled,
  onStickerSuggestEnabledChange, onOpenQuickMessages, quickMessagesCount, authed, onClose,
  onClearBlockedStickers, confirmAction, setConfirmAction, onBlockedStickerModeChange, threads,
  onUnblockStickerRule,
}: Props) {
  const { t, lang, setLang } = useI18n();
  const { emojiStyle, setEmojiStyle } = useEmojiStyle();
  return (
    <>
      <SubTabBar
        activeId={getSubTab("appearance")}
        onSelect={(id) => selectSubTab("appearance", id)}
        items={[
          { id: "display", label: t("subTabAppearanceDisplay"), icon: Palette },
          { id: "composer", label: t("subTabAppearanceComposer"), icon: MessageSquareText },
          ...(blockedStickersConfig
            ? [
                {
                  id: "stickers",
                  label: t("subTabAppearanceStickers"),
                  icon: EyeOff,
                  badge:
                    blockedStickersConfig.rules.length > 0
                      ? blockedStickersConfig.rules.length
                      : null,
                },
              ]
            : []),
        ]}
      />
      <div className="space-y-5 p-5">
        {getSubTab("appearance") === "display" && (
          <>
            <section data-setting-id="appearance-language" className="space-y-2.5">
        <h4
          className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          <Languages className="h-3.5 w-3.5" />
          {t("uiLanguageHeading")}
        </h4>
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          {t("uiLanguageDesc")}
        </p>
        <div className="grid grid-cols-3 gap-2">
          {UI_LANGUAGE_OPTIONS.map((opt) => {
            const active = lang === opt.code;
            return (
              <button
                key={opt.code}
                type="button"
                onClick={() => setLang(opt.code)}
                className="rounded-xl px-3 py-2.5 text-center text-[13.5px] font-semibold transition"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                  border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                  color: active ? "var(--control-active-text)" : "var(--text-primary)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </section>

      <ThemePicker
        theme={theme}
        systemTheme={systemTheme}
        onThemeChange={onThemeChange}
        onFollowSystemChange={onFollowSystemChange}
      />

      <section data-setting-id="appearance-font-density" className="space-y-2.5">
        <div className="grid grid-cols-1 gap-3 @min-[560px]/panel:grid-cols-2">
        <div>
          <div
            className="mb-1.5 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("fontSizeHeading")}
          </div>
          <div
            className="grid grid-cols-4 gap-1 rounded-xl p-1"
            style={{ background: "var(--bg-surface)" }}
          >
            {(
              [
                { id: "sm", label: t("fontSmall") },
                { id: "md", label: t("fontMedium") },
                { id: "lg", label: t("fontLarge") },
                { id: "xl", label: t("fontExtraLarge") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onFontSizeChange(opt.id)}
                className="rounded-lg px-1 py-1.5 text-xs font-medium transition"
                style={{
                  background: fontSize === opt.id ? "var(--control-fill)" : "transparent",
                  color:
                    fontSize === opt.id
                      ? "var(--text-on-accent)"
                      : "var(--text-secondary)",
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div
            className="mb-1.5 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("densityHeading")}
          </div>
          <div
            className="grid grid-cols-2 gap-1 rounded-xl p-1"
            style={{ background: "var(--bg-surface)" }}
          >
            {(
              [
                { id: "comfortable", label: t("densityComfortable") },
                { id: "compact", label: t("densityCompact") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onDensityChange(opt.id)}
                className="rounded-lg py-1.5 text-xs font-medium transition"
                style={{
                  background: density === opt.id ? "var(--control-fill)" : "transparent",
                  color:
                    density === opt.id
                      ? "var(--text-on-accent)"
                      : "var(--text-secondary)",
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        </div>
        <div
          className="rounded-xl px-3 py-2.5"
          style={{
            background: "var(--bg-surface)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="list-title-text font-semibold leading-snug" style={{ color: "var(--list-title)" }}>
              Teza
            </div>
            <UiZoomPicker />
          </div>
          <div className="msg-body-text mt-1 leading-snug" style={{ color: "var(--text-primary)" }}>
            {t("fontSizePreviewSample")}
          </div>
        </div>
      </section>

      {onStandaloneMediaViewerChange && (
        <section data-setting-id="appearance-media-viewer" className="space-y-2">
          <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
            <ToggleRow
              icon={<ExternalLink className="h-4 w-4" />}
              label={t("appearanceMediaViewerLabel")}
              desc={t("appearanceMediaViewerDesc")}
              checked={standaloneMediaViewer}
              onChange={onStandaloneMediaViewerChange}
            />
          </div>
        </section>
      )}
      {onShowBirthdayRemindersChange && (
        <section data-setting-id="appearance-birthday-reminders" className="space-y-2">
          <div className="rounded-xl p-1" style={{ background: "var(--bg-surface)" }}>
            <ToggleRow
              icon={<Cake className="h-4 w-4" />}
              label={
                lang === "en"
                  ? "Friend birthday reminders"
                  : lang === "ko"
                    ? "친구 생일 알림"
                    : "Nhắc sinh nhật bạn bè"
              }
              desc={
                lang === "en"
                  ? "Show a subtle banner and cake icon on friends' birthdays with 1-click AI card & wish."
                  : lang === "ko"
                    ? "생일인 친구 배너와 케이크 아이콘을 표시하여 바로 AI 카드/메시지를 보냅니다."
                    : "Hiển thị nhắc sinh nhật và biểu tượng bánh kem để gửi thiệp/lời chúc AI nhanh."
              }
              checked={showBirthdayReminders}
              onChange={onShowBirthdayRemindersChange}
            />
          </div>
        </section>
      )}
          </>
        )}

        {getSubTab("appearance") === "composer" && (
          <>
            <section data-setting-id="appearance-composer" className="space-y-2">
        <h4
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("effectsComposerHeading")}
        </h4>
        <div className="space-y-2 rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
          <div className="px-2 pt-1">
            <div className="mb-1 flex items-center justify-between gap-2 text-xs font-medium">
              <span>{t("emojiStyleHeading")}</span>
              <div className="flex items-center gap-1">
                {(["smile", "rofl", "wink", "love", "devil", "cry"] as const).map(
                  (emoId) => (
                    <RetroEmoticon key={emoId} id={emoId} size={17} />
                  ),
                )}
              </div>
            </div>
            <div
              className="mb-2 text-[11.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("emojiStyleDesc")}
            </div>
            <div
              className="grid grid-cols-2 gap-1 rounded-xl p-1"
              style={{ background: "var(--bg-sidebar)" }}
            >
              <button
                type="button"
                onClick={() => setEmojiStyle("retro")}
                className="rounded-lg px-2 py-1.5 text-xs font-medium transition"
                style={{
                  background:
                    emojiStyle === "retro" ? "var(--accent)" : "transparent",
                  color:
                    emojiStyle === "retro"
                      ? "var(--text-on-accent)"
                      : "var(--text-secondary)",
                }}
              >
                {t("emojiStyleRetro")}
              </button>
              <button
                type="button"
                onClick={() => setEmojiStyle("system")}
                className="rounded-lg px-2 py-1.5 text-xs font-medium transition"
                style={{
                  background:
                    emojiStyle === "system" ? "var(--accent)" : "transparent",
                  color:
                    emojiStyle === "system"
                      ? "var(--text-on-accent)"
                      : "var(--text-secondary)",
                }}
              >
                {t("emojiStyleSystem")}
              </button>
            </div>
          </div>
          <div
            className="border-t pt-1.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <ToggleRow
              icon={<Send className="h-4 w-4" />}
              label={t("sendOnEnterLabel")}
              desc={t("sendOnEnterDesc")}
              checked={sendOnEnter}
              onChange={onSendOnEnterChange}
            />
          </div>
          <div
            className="border-t pt-1.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <ToggleRow
              icon={<Sparkles className="h-4 w-4" />}
              label={t("stickerSuggestLabel")}
              desc={t("stickerSuggestDesc")}
              checked={stickerSuggestEnabled}
              onChange={onStickerSuggestEnabledChange}
            />
          </div>
        </div>
      </section>

      {onOpenQuickMessages && (
        <section data-setting-id="appearance-quick-messages" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4
              className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              <span>{t("qmSettingsHeading")}</span>
            </h4>
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {t("qmCountBadge", {
                count: quickMessagesCount,
                max: MAX_QUICK_MESSAGES,
              })}
            </span>
          </div>
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5"
            style={{ background: "var(--bg-surface)" }}
          >
            <p
              className="min-w-0 flex-1 text-xs leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("qmSettingsDesc")}
            </p>
            <button
              type="button"
              data-testid="settings-open-quick-messages-btn"
              disabled={!authed}
              onClick={() => {
                onClose();
                onOpenQuickMessages();
              }}
              className="tf-btn inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              <span>{t("qmSettingsOpenBtn")}</span>
            </button>
          </div>
        </section>
      )}
          </>
        )}

        {getSubTab("appearance") === "stickers" && blockedStickersConfig && (
          <section data-setting-id="appearance-blocked-stickers" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4
                className="text-xs font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("blockedStickersSectionTitle")}
              </h4>
              {blockedStickersConfig.rules.length > 0 && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  {blockedStickersConfig.rules.length}
                </span>
              )}
            </div>
            {blockedStickersConfig.rules.length > 1 && onClearBlockedStickers && (
              confirmAction?.kind === "clear_blocked_stickers" ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="text-xs font-medium"
                    style={{ color: "var(--danger-text)" }}
                  >
                    {t("blockedStickersClearAllConfirm", {
                      count: blockedStickersConfig.rules.length,
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmAction(null);
                      onClearBlockedStickers();
                    }}
                    className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-rose-500"
                  >
                    {t("confirm")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="hover-menu rounded-lg px-2 py-1 text-xs font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {t("cancel")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ kind: "clear_blocked_stickers" })}
                  className="rounded-lg px-2.5 py-1 text-xs font-medium transition hover:bg-rose-500/10"
                  style={{ color: "var(--danger-text)" }}
                >
                  {t("blockedStickersClearAll")}
                </button>
              )
            )}
          </div>

          <div
            className="space-y-3 rounded-xl px-4 py-3"
            style={{ background: "var(--bg-surface)" }}
          >
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {t("blockedStickersSectionDesc")}
            </p>

            {onBlockedStickerModeChange && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-medium">
                  {t("blockedStickersModeLabel")}
                </span>
                <div
                  className="inline-flex rounded-xl p-1"
                  style={{
                    background: "var(--bg-stage)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {(
                    [
                      { id: "collapse" as const, label: t("blockedStickersModeCollapse") },
                      { id: "hide" as const, label: t("blockedStickersModeHide") },
                    ] as const
                  ).map((opt) => {
                    const active = blockedStickersConfig.mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onBlockedStickerModeChange(opt.id)}
                        className="rounded-lg px-2.5 py-1 text-xs font-medium transition"
                        style={{
                          background: active ? "var(--accent)" : "transparent",
                          color: active
                            ? "var(--text-on-accent)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div
              className="border-t pt-2.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              {blockedStickersConfig.rules.length === 0 ? (
                <div
                  className="flex items-center gap-2 py-2 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <EyeOff className="h-4 w-4 shrink-0 opacity-70" />
                  <span>{t("blockedStickersEmpty")}</span>
                </div>
              ) : (
                <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
                  {blockedStickersConfig.rules.map((rule) => {
                    const liveThreadTitle = rule.scopeThreadId
                      ? threads.find((th) => th.id === rule.scopeThreadId)?.title ||
                        rule.scopeThreadTitle ||
                        rule.scopeThreadId
                      : null;
                    const kindLabel =
                      rule.kind === "category"
                        ? t("blockedStickersKindPack")
                        : t("blockedStickersKindSticker");
                    const displayTag =
                      rule.label ||
                      (/^\d+$/.test(rule.value) ? `#${rule.value}` : "");
                    return (
                      <div
                        key={rule.id}
                        className="flex items-center justify-between gap-2.5 rounded-xl px-2.5 py-2"
                        style={{
                          background: "var(--bg-stage)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {rule.previewUrl ? (
                            <RelayImage
                              src={rule.previewUrl}
                              alt=""
                              className="h-9 w-9 shrink-0 rounded-lg object-contain p-0.5"
                              style={{ background: "var(--bg-surface)" }}
                            />
                          ) : (
                            <div
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                              style={{
                                background: "var(--bg-surface)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              <EyeOff className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                                style={{
                                  background: "var(--chip-bg)",
                                  color: "var(--text-primary)",
                                }}
                              >
                                {kindLabel}
                              </span>
                              {displayTag && (
                                <span
                                  className="truncate font-mono text-[11px]"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  {displayTag}
                                </span>
                              )}
                            </div>
                            <div
                              className="mt-0.5 truncate text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {liveThreadTitle ?? t("blockedStickersScopeGlobal")}
                            </div>
                          </div>
                        </div>
                        {onUnblockStickerRule && (
                          <button
                            type="button"
                            onClick={() => onUnblockStickerRule(rule.id)}
                            className="hover-menu shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium"
                            style={{
                              background: "var(--accent-soft)",
                              color: "var(--accent)",
                            }}
                          >
                            {t("blockedStickerUnblock")}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>
        )}
      </div>
    </>
  );
}
