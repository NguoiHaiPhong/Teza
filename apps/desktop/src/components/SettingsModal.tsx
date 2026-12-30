import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowDownCircle,
  ArrowDownToLine,
  AtSign,
  Bell,
  Bookmark,
  Bot,
  Bug,
  Cake,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Film,
  FolderKanban,
  FolderOpen,
  Globe,
  HardDrive,
  Headphones,
  Heart,
  History,
  Image,
  Keyboard,
  Languages,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  MessageSquareText,
  MessagesSquare,
  Mic,
  Monitor,
  Network,
  Palette,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  User,
  UserCheck,
  Users,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import { bridge } from "../bridge";
import { ErrorDiagnosticsCard } from "./ErrorDiagnosticsCard";
import { P2pRelaySettingsSection } from "./P2pRelaySettingsSection";
import { VersionHistoryPanel } from "./VersionHistoryPanel";
import { UI_LANGUAGE_OPTIONS, useI18n, type TranslationKey } from "../i18n";
import {
  DEFAULT_CAPTURE_HIDE_HOTKEY,
  DEFAULT_CAPTURE_INCLUDE_HOTKEY,
  formatHotkeyDisplay,
  recordCaptureHotkeyFromEvent,
} from "../utils/captureHotkeys";
import { useEmojiStyle } from "../utils/emojiStyleContext";
import { EmojiGlyph, RetroEmoticon } from "./RetroEmoticon";
import {
  QUICK_REACT_SHORTCUT_EMOJIS,
  loadQuickReactShortcutPref,
  saveQuickReactShortcutPref,
  subscribeQuickReactShortcutPref,
  type QuickReactModifier,
  type QuickReactShortcutPref,
} from "../utils/reactionPicker";
import type {
  AccountProfile,
  AiConfigDto,
  AiInstallAntigravityResponseDto,
  AiMcpStatusDto,
  AiToolAuditEntry,
  AntigravityInstallProgressDto,
  AntigravityProbeDto,
  ApiAuditLogDto,
  ApiClientDto,
  AppUpdateInfo,
  AutoStartStatusDto,
  BuiltInRailFolderId,
  CallAudioTestResultDto,
  CallDevicesDto,
  CaptureHotkeysStatusDto,
  ChatFolderDto,
  ConnectionStatus,
  LocalApiConfigDto,
  LocalApiStatusDto,
  LocalMediaRelinkProgressDto,
  LocalThreadStorageUsageDto,
  MediaVaultConfigDto,
  MediaVaultStatsDto,
  NotificationPrefs,
  NotifyBadgeMode,
  NotifyPosition,
  NotifyPreviewMode,
  PasscodeConfig,
  PhoneSyncStatusDto,
  RailDisplayMode,
  RelayConfigSummary,
  RelayMode,
  ThreadDto,
  TranslateConfigSummary,
  TtsConfigDto,
  ZaloPrivacySettingsDto,
} from "../types";
import { MAX_QUICK_MESSAGES } from "../utils/quickMessages";
import { ThemePicker, UiZoomPicker, type ThemePickerProps } from "./ThemePicker";
import { DEFAULT_LOCAL_API_AUDIT_LIMIT } from "../utils/automationHelpers";
import { resolveEffectiveCallDevices } from "../utils/callState";
import type {
  BlockedStickerDisplayMode,
  BlockedStickersConfig,
} from "../utils/blockedStickers";
import {
  RECALLED_DISPLAY_MODES,
  type RecalledMessageDisplayMode,
} from "../utils/recalledDisplay";
import { hashPasscode, validatePasscodeCandidate, verifyPasscode } from "../utils/passcode";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { searchSettingsEntries } from "../utils/settingsSearch";
import { formatTranslateProviderLabel } from "../utils/translateBatch";
import {
  extractWebAppDomain,
  normalizeWebUrl,
  type WebAppItem,
  type WebAppOpenMode,
  type WebAppsConfig,
} from "../utils/webApps";
import { RelayImage } from "./RelayImage";
import { ThreadAvatar } from "./ThreadAvatar";
import { WEBAPP_ICON_OPTIONS, renderWebAppIcon } from "./WebAppWorkspace";

import { KlipyMediaLibraryCard } from "./KlipyMediaLibraryCard";
const CloudStoragePanel = lazy(() => import("./CloudStoragePanel"));
const PhoneHistorySyncPanel = lazy(() => import("./PhoneHistorySyncPanel"));
const AiSettingsSection = lazy(() => import("./AiSettingsSection"));
const TtsSettingsSection = lazy(() =>
  import("./TtsSettingsSection").then((m) => ({ default: m.TtsSettingsSection })),
);
const SttSettingsSection = lazy(() =>
  import("./SttSettingsSection").then((m) => ({ default: m.SttSettingsSection })),
);
const CallRecordingsSection = lazy(() =>
  import("./CallRecordingsSection").then((m) => ({ default: m.CallRecordingsSection })),
);
const LocalApiPanel = lazy(() => import("./LocalApiPanel"));

export type FontSizeScale = "sm" | "md" | "lg" | "xl";
export type DensityMode = "comfortable" | "compact";
export type CanonicalSettingsTab =
  | "account"
  | "security"
  | "appearance"
  | "notifications"
  | "folders"
  | "shortcuts"
  | "storage"
  | "sync-backup"
  | "calls"
  | "ai"
  | "system";
export type SettingsTab =
  | CanonicalSettingsTab
  | "zalo-privacy"
  | "translate"
  | "webapps"
  | "network"
  | "local-api";

function resolveCanonicalSettingsTarget(tab: SettingsTab): {
  tab: CanonicalSettingsTab;
  subTab?: string;
} {
  switch (tab) {
    case "zalo-privacy":
      return { tab: "security", subTab: "teza" };
    case "translate":
      return { tab: "ai", subTab: "translate" };
    case "webapps":
      return { tab: "system", subTab: "webapps" };
    case "network":
      return { tab: "system", subTab: "network" };
    case "local-api":
      return { tab: "system", subTab: "local-api" };
    default:
      return { tab };
  }
}

export interface SettingsModalProps extends ThemePickerProps {
  open: boolean;
  authed?: boolean;
  isLocked?: boolean;
  initialTab?: SettingsTab;
  myProfile: AccountProfile | null;
  connStatus: ConnectionStatus;
  initialPhoneSyncStatus?: PhoneSyncStatusDto | null;
  initialPhoneRelinkProgress?: LocalMediaRelinkProgressDto | null;
  onOpenMyProfile: () => void;
  onLogout: () => void;
  fontSize: FontSizeScale;
  onFontSizeChange: (f: FontSizeScale) => void;
  density: DensityMode;
  onDensityChange: (d: DensityMode) => void;
  standaloneMediaViewer?: boolean;
  onStandaloneMediaViewerChange?: (v: boolean) => void;
  showBirthdayReminders?: boolean;
  onShowBirthdayRemindersChange?: (v: boolean) => void;
  sendOnEnter: boolean;
  onSendOnEnterChange: (v: boolean) => void;
  stickerSuggestEnabled: boolean;
  onStickerSuggestEnabledChange: (v: boolean) => void;
  blockedStickersConfig?: BlockedStickersConfig;
  onBlockedStickerModeChange?: (mode: BlockedStickerDisplayMode) => void;
  onUnblockStickerRule?: (ruleId: string) => void;
  onClearBlockedStickers?: () => void;
  recalledDisplayMode?: RecalledMessageDisplayMode;
  onRecalledDisplayModeChange?: (mode: RecalledMessageDisplayMode) => void;
  notifyPrefs: NotificationPrefs;
  onNotifyPrefsChange: (next: NotificationPrefs) => void;
  onTestNotification: () => void;
  onTestInAppNotification?: () => void;
  onTestSound: () => void;
  closeToTray: boolean;
  onCloseToTrayChange: (v: boolean) => void;
  customFoldersCount: number;
  customFolders?: ChatFolderDto[];
  onTtsConfigChange?: (cfg: TtsConfigDto) => void;
  hiddenBuiltInFolders: BuiltInRailFolderId[];
  onToggleBuiltInFolder: (id: BuiltInRailFolderId) => void;
  railDisplayMode: RailDisplayMode;
  onRailDisplayModeChange: (m: RailDisplayMode) => void;
  onOpenFoldersModal: () => void;
  quickMessagesCount?: number;
  onOpenQuickMessages?: () => void;
  webAppsCfg: WebAppsConfig;
  onWebAppsCfgChange: (next: WebAppsConfig) => void;
  onOpenWebApp?: (app: WebAppItem) => void;
  passcodeCfg: PasscodeConfig;
  onUpdatePasscode: (next: PasscodeConfig) => void;
  onLockNow: () => void;
  hasHiddenPin?: boolean;
  hiddenThreadsCount?: number;
  onOpenHiddenChats?: () => void;
  onOpenSetupHiddenPin?: () => void;
  onOpenChangeHiddenPin?: () => void;
  onResetHiddenPin?: () => Promise<void> | void;
  translateCfg: TranslateConfigSummary | null;
  onOpenTranslateModal: () => void;
  threads?: ThreadDto[];
  aiConfig?: AiConfigDto | null;
  onAiConfigChange?: (cfg: AiConfigDto) => void;
  onOpenAiChat?: () => void;
  onProbeAntigravity?: (cliPath?: string) => Promise<AntigravityProbeDto>;
  onInstallAntigravity?: () => Promise<AiInstallAntigravityResponseDto>;
  onAntigravityLogin?: (methodId?: string) => Promise<AntigravityProbeDto>;
  onSubscribeAntigravityInstallProgress?: (
    handler: (ev: AntigravityInstallProgressDto) => void,
  ) => Promise<() => void>;
  emergencyStopping?: boolean;
  onEmergencyStop?: () => Promise<void> | void;
  showTezaAiCard?: boolean;
  onToggleShowTezaAiCard?: (show: boolean) => void;
  relayCfg: RelayConfigSummary | null;
  onRelaySaved: (cfg: RelayConfigSummary) => void;
  focusRelay?: boolean;
  focusPasscode?: boolean;
  callDevices: CallDevicesDto | null;
  callDevicesLoading: boolean;
  onRefreshCallDevices: () => void;
  onSelectCallDevices: (
    input: string | null,
    output: string | null,
  ) => Promise<boolean | void> | boolean | void;
  appVersion: string;
  availableUpdate: AppUpdateInfo | null;
  onOpenUpdateModal: () => void;
  onOpenLocalHistoryBackup?: (tab: "export" | "import") => void;
  onOpenMediaHub?: (threadId?: string | null) => void;
  sendTyping?: boolean;
  showTyping?: boolean;
  onToggleTyping?: (direction: "send" | "show", enabled: boolean) => void;
  shareTezaPresence?: boolean;
  onToggleShareTezaPresence?: (enabled: boolean) => void;
  onClose: () => void;
}

const NAV_GROUPS: {
  id: string;
  labelKey: TranslationKey;
  tabs: { id: CanonicalSettingsTab; labelKey: TranslationKey; icon: typeof Bell }[];
}[] = [
  {
    id: "account-security",
    labelKey: "settingsGroupAccountSecurity",
    tabs: [
      { id: "account", labelKey: "tabAccount", icon: User },
      { id: "security", labelKey: "tabSecurity", icon: Shield },
    ],
  },
  {
    id: "experience",
    labelKey: "settingsGroupExperience",
    tabs: [
      { id: "appearance", labelKey: "tabAppearance", icon: Palette },
      { id: "notifications", labelKey: "tabNotifications", icon: Bell },
      { id: "folders", labelKey: "tabFolders", icon: FolderKanban },
      { id: "shortcuts", labelKey: "tabShortcuts", icon: Keyboard },
    ],
  },
  {
    id: "data-sync",
    labelKey: "settingsGroupDataSync",
    tabs: [
      { id: "storage", labelKey: "settingsTabStorage", icon: HardDrive },
      { id: "sync-backup", labelKey: "tabSyncBackup", icon: Cloud },
    ],
  },
  {
    id: "tools-system",
    labelKey: "settingsGroupToolsSystem",
    tabs: [
      { id: "ai", labelKey: "tabAiAssistant", icon: Bot },
      { id: "calls", labelKey: "tabCalls", icon: Phone },
      { id: "system", labelKey: "tabSystem", icon: SlidersHorizontal },
    ],
  },
];

const NAV_TABS = NAV_GROUPS.flatMap((group) => group.tabs);

const DEFAULT_SUB_TABS: Record<string, string> = {
  notifications: "general",
  appearance: "display",
  security: "passcode",
  storage: "vault",
  "sync-backup": "gdrive",
  ai: "assistant",
  system: "general",
};

const SETTING_SUBTAB_MAP: Record<string, { tab: CanonicalSettingsTab; subTab: string }> = {
  "notify-general": { tab: "notifications", subTab: "general" },
  "notify-rules": { tab: "notifications", subTab: "general" },
  "notify-position": { tab: "notifications", subTab: "display" },
  "notify-privacy": { tab: "notifications", subTab: "display" },
  "notify-badge": { tab: "notifications", subTab: "display" },
  "appearance-language": { tab: "appearance", subTab: "display" },
  "appearance-theme": { tab: "appearance", subTab: "display" },
  "appearance-font-density": { tab: "appearance", subTab: "display" },
  "appearance-media-viewer": { tab: "appearance", subTab: "display" },
  "appearance-birthday-reminders": { tab: "appearance", subTab: "display" },
  "appearance-composer": { tab: "appearance", subTab: "composer" },
  "appearance-quick-messages": { tab: "appearance", subTab: "composer" },
  "appearance-blocked-stickers": { tab: "appearance", subTab: "stickers" },
  "privacy-passcode-shortcut": { tab: "security", subTab: "teza" },
  "typing-send": { tab: "security", subTab: "teza" },
  "typing-show": { tab: "security", subTab: "teza" },
  "teza-presence-share": { tab: "security", subTab: "teza" },
  "zalo-privacy-settings": { tab: "security", subTab: "zalo" },
  "system-passcode": { tab: "security", subTab: "passcode" },
  "system-hidden-chat-pin": { tab: "security", subTab: "hidden-pin" },
  "storage-vault": { tab: "storage", subTab: "vault" },
  "storage-klipy": { tab: "storage", subTab: "vault" },
  "storage-keep-recalled": { tab: "storage", subTab: "vault" },
  "storage-auto-download": { tab: "storage", subTab: "auto-download" },
  "storage-by-thread": { tab: "storage", subTab: "by-thread" },
  "storage-gdrive": { tab: "sync-backup", subTab: "gdrive" },
  "storage-phone-sync": { tab: "sync-backup", subTab: "phone-sync" },
  "storage-local-backup": { tab: "sync-backup", subTab: "local-backup" },
  "ai-assistant": { tab: "ai", subTab: "assistant" },
  "translate-config": { tab: "ai", subTab: "translate" },
  "ai-tts": { tab: "ai", subTab: "tts" },
  "system-tray-update": { tab: "system", subTab: "general" },
  "webapps-hub": { tab: "system", subTab: "webapps" },
  "network-relay": { tab: "system", subTab: "network" },
  "local-api-server": { tab: "system", subTab: "local-api" },
  "system-changelog": { tab: "system", subTab: "history" },
  "system-diagnostics": { tab: "system", subTab: "diagnostics" },
};

interface SubTabItem {
  id: string;
  label: string;
  icon?: typeof Bell;
  badge?: string | number | null;
  dot?: boolean;
}

function SubTabBar({
  items,
  activeId,
  onSelect,
}: {
  items: SubTabItem[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      className="scrollbar-none sticky top-0 z-10 flex items-center gap-1.5 overflow-x-auto px-5 py-2.5"
      style={{
        background: "var(--bg-panel-solid)",
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = activeId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition"
            style={{
              background: active ? "var(--accent-soft)" : "var(--bg-surface)",
              color: active ? "var(--control-active-text)" : "var(--text-secondary)",
              border: active ? "1px solid var(--accent)" : "1px solid var(--border-subtle)",
            }}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== null && item.badge !== "" && (
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums"
                style={{
                  background: active ? "var(--accent)" : "var(--bg-sidebar)",
                  color: active ? "var(--text-on-accent)" : "var(--text-secondary)",
                }}
              >
                {item.badge}
              </span>
            )}
            {item.dot && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />}
          </button>
        );
      })}
    </div>
  );
}

const STORAGE_QUOTA_OPTIONS: { mb: number; label: string | null }[] = [
  { mb: 500, label: "500 MB" },
  { mb: 1024, label: "1 GB" },
  { mb: 2048, label: "2 GB" },
  { mb: 4096, label: "4 GB" },
  { mb: 10240, label: "10 GB" },
  { mb: 0, label: null },
];

function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const POSITION_CORNERS: { id: NotifyPosition; labelKey: TranslationKey }[] = [
  { id: "top-left", labelKey: "posTopLeft" },
  { id: "top-right", labelKey: "posTopRight" },
  { id: "bottom-left", labelKey: "posBottomLeft" },
  { id: "bottom-right", labelKey: "posBottomRight" },
];

function ToggleRow({
  icon,
  label,
  desc,
  checked,
  onChange,
  action,
  disabled = false,
}: {
  icon: React.ReactNode;
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  action?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className="hover-menu flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 transition">
      <label
        className={`flex min-w-0 flex-1 items-center gap-2.5 ${
          disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"
        }`}
      >
        <span className="shrink-0" style={{ color: "var(--accent)" }}>
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-medium">{label}</div>
          {desc && (
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {desc}
            </div>
          )}
        </div>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)] disabled:cursor-not-allowed"
        />
      </label>
      {action}
    </div>
  );
}

export function SettingsModal({
  open,
  authed = true,
  isLocked = false,
  initialTab = "notifications",
  myProfile,
  connStatus,
  initialPhoneSyncStatus = null,
  initialPhoneRelinkProgress = null,
  onOpenMyProfile,
  onLogout,
  theme,
  systemTheme,
  onFollowSystemChange,
  onThemeChange,
  fontSize,
  onFontSizeChange,
  density,
  onDensityChange,
  standaloneMediaViewer = true,
  onStandaloneMediaViewerChange,
  showBirthdayReminders = true,
  onShowBirthdayRemindersChange,
  sendOnEnter,
  onSendOnEnterChange,
  stickerSuggestEnabled,
  onStickerSuggestEnabledChange,
  blockedStickersConfig,
  onBlockedStickerModeChange,
  onUnblockStickerRule,
  onClearBlockedStickers,
  recalledDisplayMode = "show",
  onRecalledDisplayModeChange,
  notifyPrefs,
  onNotifyPrefsChange,
  onTestNotification,
  onTestInAppNotification,
  onTestSound,
  closeToTray,
  onCloseToTrayChange,
  customFoldersCount,
  customFolders = [],
  onTtsConfigChange,
  hiddenBuiltInFolders,
  onToggleBuiltInFolder,
  railDisplayMode,
  onRailDisplayModeChange,
  onOpenFoldersModal,
  quickMessagesCount = 0,
  onOpenQuickMessages,
  webAppsCfg,
  onWebAppsCfgChange,
  onOpenWebApp,
  passcodeCfg,
  onUpdatePasscode,
  onLockNow,
  hasHiddenPin = false,
  hiddenThreadsCount = 0,
  onOpenHiddenChats,
  onOpenSetupHiddenPin,
  onOpenChangeHiddenPin,
  onResetHiddenPin,
  translateCfg,
  onOpenTranslateModal,
  threads = [],
  aiConfig = null,
  onAiConfigChange,
  onOpenAiChat,
  onProbeAntigravity,
  onInstallAntigravity,
  onAntigravityLogin,
  onSubscribeAntigravityInstallProgress,
  emergencyStopping = false,
  onEmergencyStop,
  showTezaAiCard,
  onToggleShowTezaAiCard,
  relayCfg,
  onRelaySaved,
  focusRelay = false,
  focusPasscode = false,
  callDevices,
  callDevicesLoading,
  onRefreshCallDevices,
  onSelectCallDevices,
  appVersion,
  availableUpdate,
  onOpenUpdateModal,
  onOpenLocalHistoryBackup,
  onOpenMediaHub,
  sendTyping = true,
  showTyping = true,
  onToggleTyping,
  shareTezaPresence = true,
  onToggleShareTezaPresence,
  onClose,
}: SettingsModalProps) {
  const { lang, setLang, translateCode, t } = useI18n();
  const { emojiStyle, setEmojiStyle } = useEmojiStyle();
  const [quickReactPref, setQuickReactPref] = useState<QuickReactShortcutPref>(() =>
    loadQuickReactShortcutPref(),
  );
  useEffect(() => subscribeQuickReactShortcutPref(setQuickReactPref), []);
  const [activeTab, setActiveTab] = useState<CanonicalSettingsTab>(
    () => resolveCanonicalSettingsTarget(initialTab).tab,
  );
  const [subTabs, setSubTabs] = useState<Record<string, string>>(DEFAULT_SUB_TABS);
  const getSubTab = (tab: CanonicalSettingsTab): string => subTabs[tab] ?? DEFAULT_SUB_TABS[tab] ?? "";
  const selectSubTab = (tab: CanonicalSettingsTab, subTab: string) => {
    setSubTabs((prev) => (prev[tab] === subTab ? prev : { ...prev, [tab]: subTab }));
    rightPanelRef.current?.scrollTo({ top: 0 });
  };
  const applySubTabForSetting = (settingId?: string) => {
    if (!settingId) return;
    const mapped = SETTING_SUBTAB_MAP[settingId];
    if (!mapped) return;
    setSubTabs((prev) =>
      prev[mapped.tab] === mapped.subTab ? prev : { ...prev, [mapped.tab]: mapped.subTab },
    );
  };
  const [callDevicesSaved, setCallDevicesSaved] = useState(false);
  const [callAudioTesting, setCallAudioTesting] = useState(false);
  const [callAudioTestResult, setCallAudioTestResult] = useState<{
    ok: boolean;
    warn?: boolean;
    text: string;
  } | null>(null);
  const effectiveCallDevices = resolveEffectiveCallDevices(callDevices);
  const [relayEnabled, setRelayEnabled] = useState(false);
  const [relayMode, setRelayMode] = useState<RelayMode>("socks5");
  const [relayHost, setRelayHost] = useState("");
  const [relayPort, setRelayPort] = useState("1088");
  const [relayUser, setRelayUser] = useState("");
  const [relayPassword, setRelayPassword] = useState("");
  const [clearRelayPw, setClearRelayPw] = useState(false);
  const [routeMedia, setRouteMedia] = useState(true);
  const [relayTesting, setRelayTesting] = useState(false);
  const [relaySaving, setRelaySaving] = useState(false);
  const [relayFeedback, setRelayFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const relaySectionRef = useRef<HTMLDivElement | null>(null);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const [pinFeedback, setPinFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmResetHiddenPin, setConfirmResetHiddenPin] = useState(false);
  const [resettingHiddenPin, setResettingHiddenPin] = useState(false);
  const [waEditingId, setWaEditingId] = useState<string | null>(null);
  const [waName, setWaName] = useState("");
  const [waUrl, setWaUrl] = useState("");
  const [waIcon, setWaIcon] = useState("globe");
  const [waMode, setWaMode] = useState<WebAppOpenMode>("embedded");
  const [waError, setWaError] = useState<string | null>(null);
  const [storageConfig, setStorageConfig] = useState<MediaVaultConfigDto | null>(null);
  const [storageStats, setStorageStats] = useState<MediaVaultStatsDto | null>(null);
  const [threadStorageList, setThreadStorageList] = useState<LocalThreadStorageUsageDto[]>([]);
  const [clearingThreadId, setClearingThreadId] = useState<string | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);
  const [storageSaving, setStorageSaving] = useState(false);
  const [storageClearing, setStorageClearing] = useState(false);
  const [storagePickingDir, setStoragePickingDir] = useState(false);
  const [storagePickingAutoDlDir, setStoragePickingAutoDlDir] = useState(false);
  const [autoStartStatus, setAutoStartStatus] = useState<AutoStartStatusDto | null>(null);
  const [autoStartSaving, setAutoStartSaving] = useState(false);
  const [autoStartError, setAutoStartError] = useState<string | null>(null);
  const [captureHotkeys, setCaptureHotkeys] = useState<CaptureHotkeysStatusDto>({
    hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY,
    include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY,
    hide_registered: true,
    include_registered: true,
    hide_conflict: false,
    include_conflict: false,
    default_hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY,
    default_include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY,
  });
  const [recordingCaptureKey, setRecordingCaptureKey] = useState<"hide" | "include" | null>(null);
  const [captureHotkeySaving, setCaptureHotkeySaving] = useState(false);
  const [captureHotkeyError, setCaptureHotkeyError] = useState<string | null>(null);
  const [keepRecalledMessages, setKeepRecalledMessages] = useState<boolean>(true);
  const [keepRecalledSaving, setKeepRecalledSaving] = useState(false);
  const [storageFeedback, setStorageFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [aiLocalConfig, setAiLocalConfig] = useState<AiConfigDto | null>(aiConfig);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiMcpStatus, setAiMcpStatus] = useState<AiMcpStatusDto | null>(null);
  const [aiToolAuditLogs, setAiToolAuditLogs] = useState<AiToolAuditEntry[]>([]);
  const aiMcpReqSeqRef = useRef(0);
  const [localApiConfig, setLocalApiConfig] = useState<LocalApiConfigDto | null>(null);
  const [localApiStatus, setLocalApiStatus] = useState<LocalApiStatusDto | null>(null);
  const [localApiClients, setLocalApiClients] = useState<ApiClientDto[]>([]);
  const [localApiAuditLogs, setLocalApiAuditLogs] = useState<ApiAuditLogDto[]>([]);
  const [localApiAuditLimit, setLocalApiAuditLimit] = useState<number>(DEFAULT_LOCAL_API_AUDIT_LIMIT);
  const [localApiLoading, setLocalApiLoading] = useState(false);
  const localApiAuditLimitRef = useRef<number>(DEFAULT_LOCAL_API_AUDIT_LIMIT);
  localApiAuditLimitRef.current = localApiAuditLimit;
  const localApiHasUnsavedSecretRef = useRef(false);
  const aiDirtyRef = useRef(false);
  const localApiDirtyRef = useRef(false);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<
    | { kind: "close"; reason?: "dirty" | "unsaved_local_api_token" }
    | { kind: "open-ai-chat"; reason?: "dirty" | "unsaved_local_api_token" }
    | { kind: "tab"; tab: CanonicalSettingsTab; settingId?: string; reason?: "dirty" | "unsaved_local_api_token" }
    | { kind: "subtab"; tab: CanonicalSettingsTab; subTab: string; reason?: "dirty" | "unsaved_local_api_token" }
    | null
  >(null);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "clear_media_cache" }
    | { kind: "clear_thread_cache"; threadId: string }
    | { kind: "clear_blocked_stickers" }
    | { kind: "delete_webapp"; id: string }
    | null
  >(null);
  const [settingsQuery, setSettingsQuery] = useState("");
  const [settingsSearchIdx, setSettingsSearchIdx] = useState(0);
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const tabBtnRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});
  const rightPanelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const onAiConfigChangeRef = useRef(onAiConfigChange);
  onAiConfigChangeRef.current = onAiConfigChange;
  const storageReqSeqRef = useRef(0);

  const settingsSearchResults = useMemo(
    () => searchSettingsEntries(settingsQuery, t),
    [settingsQuery, t],
  );

  useEffect(() => {
    setSettingsSearchIdx(0);
  }, [settingsQuery]);

  useEffect(() => {
    if (!open) {
      setSettingsQuery("");
      setHighlightedSettingId(null);
      return;
    }
    tabBtnRefs.current[activeTab]?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [open, activeTab]);

  useEffect(() => {
    if (!open || !highlightedSettingId) return;
    let cancelled = false;
    let clearTimer: number | null = null;
    let retryTimer: number | null = null;
    let attempts = 0;

    const tryFocusTarget = () => {
      if (cancelled) return;
      const container = rightPanelRef.current;
      const target = container?.querySelector<HTMLElement>(
        `[data-setting-id="${highlightedSettingId}"]`,
      );
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.remove("teza-setting-highlight");
        void target.offsetWidth;
        target.classList.add("teza-setting-highlight");
        clearTimer = window.setTimeout(() => {
          target.classList.remove("teza-setting-highlight");
          if (!cancelled) setHighlightedSettingId(null);
        }, 1850);
        return;
      }
      if (attempts < 10) {
        attempts += 1;
        retryTimer = window.setTimeout(tryFocusTarget, 50);
      } else if (!cancelled) {
        setHighlightedSettingId(null);
      }
    };

    const raf = window.requestAnimationFrame(tryFocusTarget);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [open, activeTab, subTabs, highlightedSettingId]);
  const storageConfigRef = useRef<MediaVaultConfigDto | null>(null);
  storageConfigRef.current = storageConfig;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      storageReqSeqRef.current += 1;
      aiMcpReqSeqRef.current += 1;
      localApiHasUnsavedSecretRef.current = false;
      aiDirtyRef.current = false;
      localApiDirtyRef.current = false;
      setPendingLeaveAction(null);
      setConfirmAction(null);
      setStorageLoading(false);
      return;
    }
    setConfirmAction(null);
    const resolved = focusRelay
      ? { tab: "system" as CanonicalSettingsTab, subTab: "network" }
      : focusPasscode
        ? { tab: "security" as CanonicalSettingsTab, subTab: "passcode" }
        : resolveCanonicalSettingsTarget(initialTab);
    setSubTabs(
      resolved.subTab
        ? { ...DEFAULT_SUB_TABS, [resolved.tab]: resolved.subTab }
        : DEFAULT_SUB_TABS,
    );
    setActiveTab(resolved.tab);
    setCallDevicesSaved(false);
    setCallAudioTesting(false);
    setCallAudioTestResult(null);
    setRelayFeedback(null);
    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setPinFeedback(null);
    setWaEditingId(null);
    setWaName("");
    setWaUrl("");
    setWaIcon("globe");
    setWaMode("embedded");
    setWaError(null);
    setStorageFeedback(null);
    setRecordingCaptureKey(null);
    setCaptureHotkeyError(null);
    if (focusRelay) {
      setHighlightedSettingId("network-relay");
      const timer = window.setTimeout(() => {
        relaySectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 40);
      return () => window.clearTimeout(timer);
    }
    if (focusPasscode) {
      applySubTabForSetting("system-passcode");
      setHighlightedSettingId("system-passcode");
    }
  }, [open, focusRelay, focusPasscode, initialTab]);

  useEffect(() => {
    if (!open) return;
    setRelayEnabled(relayCfg?.enabled ?? false);
    setRelayMode(relayCfg?.mode ?? "socks5");
    setRelayHost(relayCfg?.host ?? "");
    setRelayPort(String(relayCfg?.port || 1088));
    setRelayUser(relayCfg?.username ?? "");
    setRelayPassword("");
    setClearRelayPw(false);
    setRouteMedia(relayCfg?.route_webview_media ?? true);
  }, [open, relayCfg]);

  useEffect(() => {
    if (open && activeTab === "calls") {
      onRefreshCallDevices();
    }
  }, [open, activeTab, onRefreshCallDevices]);

  useEffect(() => {
    if (!open || activeTab !== "shortcuts") return;
    let cancelled = false;
    setCaptureHotkeyError(null);
    void bridge
      .captureGetHotkeys()
      .then((st) => {
        if (!cancelled && mountedRef.current) setCaptureHotkeys(st);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, activeTab]);

  useEffect(() => {
    if (!open || activeTab !== "system") return;
    let cancelled = false;
    setAutoStartError(null);
    void bridge
      .getAutoStartConfig()
      .then((status) => {
        if (!cancelled && mountedRef.current) {
          setAutoStartStatus(status);
        }
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current) {
          setAutoStartError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeTab]);

  const saveCaptureHotkeys = async (nextHide: string, nextInclude: string) => {
    if (captureHotkeySaving) return;
    setCaptureHotkeySaving(true);
    setCaptureHotkeyError(null);
    try {
      const updated = await bridge.captureSetHotkeys(nextHide, nextInclude);
      if (mountedRef.current) {
        setCaptureHotkeys(updated);
        setRecordingCaptureKey(null);
      }
    } catch (err) {
      if (mountedRef.current) {
        setCaptureHotkeyError(String(err));
      }
    } finally {
      if (mountedRef.current) {
        setCaptureHotkeySaving(false);
      }
    }
  };

  useEffect(() => {
    if (!open || !recordingCaptureKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingCaptureKey(null);
        setCaptureHotkeyError(null);
        return;
      }
      if (!e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === "Backspace" || e.key === "Delete")) {
        const nextHide = recordingCaptureKey === "hide" ? "" : captureHotkeys.hide_hotkey;
        const nextInclude = recordingCaptureKey === "include" ? "" : captureHotkeys.include_hotkey;
        void saveCaptureHotkeys(nextHide, nextInclude);
        return;
      }
      const res = recordCaptureHotkeyFromEvent(e);
      if (res.ignored) return;
      if (res.error === "meta_unsupported") {
        setCaptureHotkeyError(t("captureHotkeyErrMeta"));
        return;
      }
      if (res.error === "modifier_required") {
        setCaptureHotkeyError(t("captureHotkeyErrModifier"));
        return;
      }
      if (res.error === "unsupported_key" || !res.hotkey) {
        setCaptureHotkeyError(t("captureHotkeyErrKey"));
        return;
      }
      const nextHide = recordingCaptureKey === "hide" ? res.hotkey : captureHotkeys.hide_hotkey;
      const nextInclude =
        recordingCaptureKey === "include" ? res.hotkey : captureHotkeys.include_hotkey;
      if (nextHide && nextInclude && nextHide === nextInclude) {
        setCaptureHotkeyError(t("captureHotkeyErrDuplicate"));
        return;
      }
      void saveCaptureHotkeys(nextHide, nextInclude);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, recordingCaptureKey, captureHotkeys, captureHotkeySaving, t]);

  useEffect(() => {
    if (!open || activeTab !== "storage") return;
    let cancelled = false;
    const seq = ++storageReqSeqRef.current;
    setStorageLoading(true);
    void Promise.all([
      bridge.mediaGetConfig(),
      bridge.mediaGetStats(),
      bridge.getKeepRecalledMessages().catch(() => true),
      bridge.mediaListStorageByThread(30).catch(() => []),
    ])
      .then(([cfg, stats, keepRecalled, byThread]) => {
        if (cancelled || !mountedRef.current || seq !== storageReqSeqRef.current) return;
        setStorageConfig(cfg);
        setStorageStats(stats);
        setKeepRecalledMessages(Boolean(keepRecalled));
        setThreadStorageList(byThread);
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current || seq !== storageReqSeqRef.current) return;
        setStorageFeedback({
          ok: false,
          text: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        if (cancelled || !mountedRef.current || seq !== storageReqSeqRef.current) return;
        setStorageLoading(false);
      });
    return () => {
      cancelled = true;
      setStorageLoading(false);
    };
  }, [open, activeTab]);

  useEffect(() => {
    setAiLocalConfig(aiConfig);
  }, [aiConfig]);

  const refreshAiMcpAndAudit = async () => {
    const seq = ++aiMcpReqSeqRef.current;
    const [statusRes, logsRes] = await Promise.allSettled([
      bridge.aiMcpStatus(),
      bridge.aiListToolAuditLogs(100),
    ]);
    if (!mountedRef.current || seq !== aiMcpReqSeqRef.current) return;
    if (statusRes.status === "fulfilled") {
      setAiMcpStatus(statusRes.value);
    }
    if (logsRes.status === "fulfilled") {
      setAiToolAuditLogs(logsRes.value);
    }
  };

  const aiSubTabActive = activeTab === "ai" && (subTabs.ai ?? DEFAULT_SUB_TABS.ai) === "assistant";
  const localApiSubTabActive = activeTab === "system" && (subTabs.system ?? DEFAULT_SUB_TABS.system) === "local-api";
  const zaloPrivacySubTabActive = activeTab === "security" && (subTabs.security ?? DEFAULT_SUB_TABS.security) === "zalo";

  useEffect(() => {
    if (!open || !aiSubTabActive) return;
    let cancelled = false;
    const seq = ++aiMcpReqSeqRef.current;
    setAiLoading(true);
    void Promise.allSettled([
      bridge.aiGetConfig(),
      bridge.aiMcpStatus(),
      bridge.aiListToolAuditLogs(100),
    ])
      .then(([cfgRes, statusRes, logsRes]) => {
        if (cancelled || !mountedRef.current || seq !== aiMcpReqSeqRef.current) return;
        if (cfgRes.status === "fulfilled") {
          setAiLocalConfig(cfgRes.value);
          onAiConfigChangeRef.current?.(cfgRes.value);
        }
        if (statusRes.status === "fulfilled") {
          setAiMcpStatus(statusRes.value);
        }
        if (logsRes.status === "fulfilled") {
          setAiToolAuditLogs(logsRes.value);
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setAiLoading(false);
      });
    return () => {
      cancelled = true;
      setAiLoading(false);
    };
  }, [open, aiSubTabActive]);

  useEffect(() => {
    if (!open || !localApiSubTabActive) {
      localApiHasUnsavedSecretRef.current = false;
      return;
    }
    let cancelled = false;
    let unlistenAudit: (() => void) | null = null;
    setLocalApiLoading(true);
    void Promise.all([
      bridge.localApiGetConfig(),
      bridge.localApiGetStatus(),
      authed ? bridge.localApiListClients() : Promise.resolve([] as ApiClientDto[]),
      bridge.localApiListAuditLogs(localApiAuditLimitRef.current),
    ])
      .then(([cfg, st, clients, logs]) => {
        if (cancelled || !mountedRef.current) return;
        setLocalApiConfig(cfg);
        setLocalApiStatus(st);
        setLocalApiClients(clients);
        setLocalApiAuditLogs(logs);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled && mountedRef.current) setLocalApiLoading(false);
      });

    void bridge
      .onLocalApiAudit((entry) => {
        if (cancelled || !mountedRef.current) return;
        const limit = localApiAuditLimitRef.current;
        setLocalApiAuditLogs((prev) => {
          if (prev.some((row) => row.id === entry.id)) return prev;
          return [entry, ...prev].slice(0, limit);
        });
        if (authed && entry.client_id && entry.client_id.trim()) {
          void bridge
            .localApiListClients()
            .then((clients) => {
              if (!cancelled && mountedRef.current) setLocalApiClients(clients);
            })
            .catch(() => undefined);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenAudit = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      setLocalApiLoading(false);
      unlistenAudit?.();
    };
  }, [open, localApiSubTabActive, authed]);

  const [zaloPrivacy, setZaloPrivacy] = useState<ZaloPrivacySettingsDto | null>(null);
  const [zaloPrivacyLoading, setZaloPrivacyLoading] = useState(false);
  const [zaloPrivacyError, setZaloPrivacyError] = useState<string | null>(null);
  const [zaloPrivacySavingKeys, setZaloPrivacySavingKeys] = useState<Record<string, boolean>>({});
  const [zaloPrivacySavedKey, setZaloPrivacySavedKey] = useState<string | null>(null);
  const zaloPrivacyReqSeqRef = useRef(0);
  const zaloPrivacySavedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (zaloPrivacySavedTimerRef.current !== null) {
        window.clearTimeout(zaloPrivacySavedTimerRef.current);
        zaloPrivacySavedTimerRef.current = null;
      }
    };
  }, []);

  const loadZaloPrivacy = () => {
    if (!authed) return;
    const seq = ++zaloPrivacyReqSeqRef.current;
    setZaloPrivacyLoading(true);
    setZaloPrivacyError(null);
    void bridge
      .privacySettingsGet()
      .then((res) => {
        if (!mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacy(res);
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyError(
          String(err).replace(/^Error:\s*/i, "").trim() || t("zaloPrivacyLoadError"),
        );
      })
      .finally(() => {
        if (!mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyLoading(false);
      });
  };

  useEffect(() => {
    if (!open || !zaloPrivacySubTabActive || !authed) {
      if (!open) {
        setZaloPrivacyError(null);
        setZaloPrivacySavingKeys({});
        setZaloPrivacySavedKey(null);
      }
      return;
    }
    let cancelled = false;
    let unlistenPrivacy: (() => void) | null = null;
    const seq = ++zaloPrivacyReqSeqRef.current;
    setZaloPrivacyLoading(true);
    setZaloPrivacyError(null);
    void bridge
      .privacySettingsGet()
      .then((res) => {
        if (cancelled || !mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacy(res);
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyError(
          String(err).replace(/^Error:\s*/i, "").trim() || t("zaloPrivacyLoadError"),
        );
      })
      .finally(() => {
        if (cancelled || !mountedRef.current || seq !== zaloPrivacyReqSeqRef.current) return;
        setZaloPrivacyLoading(false);
      });

    void bridge
      .onPrivacySettingsUpdated((updated) => {
        if (cancelled || !mountedRef.current) return;
        setZaloPrivacy(updated);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenPrivacy = fn;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlistenPrivacy?.();
    };
  }, [open, zaloPrivacySubTabActive, authed, t]);

  const handleUpdateZaloPrivacy = async (
    key: Exclude<keyof ZaloPrivacySettingsDto, "raw">,
    value: number,
  ) => {
    if (!authed || !zaloPrivacy || zaloPrivacySavingKeys[key]) return;
    const prevKeyVal = zaloPrivacy[key];
    setZaloPrivacyError(null);
    setZaloPrivacy((cur) =>
      cur
        ? {
            ...cur,
            [key]: value,
            raw: { ...cur.raw, [key]: value },
          }
        : cur,
    );
    setZaloPrivacySavingKeys((prev) => ({ ...prev, [key]: true }));
    try {
      const updated = await bridge.privacySettingsUpdate(key, value);
      if (!mountedRef.current) return;
      setZaloPrivacy((cur) => {
        if (!cur) return updated;
        return {
          ...cur,
          [key]: updated[key] ?? value,
          raw: {
            ...updated.raw,
            ...cur.raw,
            [key]: updated.raw?.[key] ?? value,
          },
        };
      });
      setZaloPrivacySavedKey(key);
      if (zaloPrivacySavedTimerRef.current !== null) {
        window.clearTimeout(zaloPrivacySavedTimerRef.current);
      }
      zaloPrivacySavedTimerRef.current = window.setTimeout(() => {
        zaloPrivacySavedTimerRef.current = null;
        if (mountedRef.current) setZaloPrivacySavedKey(null);
      }, 1800);
    } catch (err) {
      if (!mountedRef.current) return;
      setZaloPrivacy((cur) =>
        cur
          ? {
              ...cur,
              [key]: prevKeyVal,
              raw: { ...cur.raw, [key]: prevKeyVal },
            }
          : cur,
      );
      setZaloPrivacyError(
        String(err).replace(/^Error:\s*/i, "").trim() || t("zaloPrivacyLoadError"),
      );
    } finally {
      if (mountedRef.current) {
        setZaloPrivacySavingKeys((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
  };

  const isRelayDirty = Boolean(
    relayEnabled !== (relayCfg?.enabled ?? false) ||
      relayMode !== (relayCfg?.mode ?? "socks5") ||
      relayHost.trim() !== (relayCfg?.host ?? "").trim() ||
      relayPort.trim() !== String(relayCfg?.port || 1088) ||
      relayUser.trim() !== (relayCfg?.username ?? "").trim() ||
      relayPassword.length > 0 ||
      clearRelayPw ||
      routeMedia !== (relayCfg?.route_webview_media ?? true),
  );

  const isActiveTabDirty = (): boolean => {
    if (activeTab === "ai" && getSubTab("ai") === "assistant") return aiDirtyRef.current;
    if (activeTab === "system" && getSubTab("system") === "local-api") return localApiDirtyRef.current;
    if (activeTab === "system" && getSubTab("system") === "network") return isRelayDirty;
    return false;
  };

  const requestSubTabChange = (tab: CanonicalSettingsTab, nextSubTab: string) => {
    const curSub = getSubTab(tab);
    if (curSub === nextSubTab) return;
    if (tab === "system" && curSub === "local-api" && localApiHasUnsavedSecretRef.current) {
      setPendingLeaveAction({
        kind: "subtab",
        tab,
        subTab: nextSubTab,
        reason: "unsaved_local_api_token",
      });
      return;
    }
    if (isActiveTabDirty()) {
      setPendingLeaveAction({
        kind: "subtab",
        tab,
        subTab: nextSubTab,
        reason: "dirty",
      });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    selectSubTab(tab, nextSubTab);
    rightPanelRef.current?.scrollTo({ top: 0 });
  };

  const requestClose = () => {
    if (localApiHasUnsavedSecretRef.current) {
      setPendingLeaveAction({ kind: "close", reason: "unsaved_local_api_token" });
      return;
    }
    if (isActiveTabDirty()) {
      setPendingLeaveAction({ kind: "close", reason: "dirty" });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    onClose();
  };

  const requestOpenAiChat = () => {
    if (!onOpenAiChat) return;
    if (localApiHasUnsavedSecretRef.current) {
      setPendingLeaveAction({ kind: "open-ai-chat", reason: "unsaved_local_api_token" });
      return;
    }
    if (aiDirtyRef.current || isActiveTabDirty()) {
      setPendingLeaveAction({ kind: "open-ai-chat", reason: "dirty" });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    onClose();
    onOpenAiChat();
  };

  const requestTabChange = (nextTabRaw: SettingsTab, targetSettingId?: string) => {
    const resolved = resolveCanonicalSettingsTarget(nextTabRaw);
    const nextTab = resolved.tab;
    if (nextTab === activeTab) {
      if (targetSettingId) {
        applySubTabForSetting(targetSettingId);
        setHighlightedSettingId(null);
        window.requestAnimationFrame(() => setHighlightedSettingId(targetSettingId));
      } else if (resolved.subTab) {
        requestSubTabChange(nextTab, resolved.subTab);
      } else {
        rightPanelRef.current?.scrollTo({ top: 0 });
      }
      return;
    }
    if (
      activeTab === "system" &&
      getSubTab("system") === "local-api" &&
      localApiHasUnsavedSecretRef.current
    ) {
      setPendingLeaveAction({
        kind: "tab",
        tab: nextTab,
        settingId: targetSettingId,
        reason: "unsaved_local_api_token",
      });
      return;
    }
    if (isActiveTabDirty()) {
      setPendingLeaveAction({
        kind: "tab",
        tab: nextTab,
        settingId: targetSettingId,
        reason: "dirty",
      });
      return;
    }
    setPendingLeaveAction(null);
    setConfirmAction(null);
    setActiveTab(nextTab);
    if (targetSettingId) {
      applySubTabForSetting(targetSettingId);
      setHighlightedSettingId(targetSettingId);
    } else if (resolved.subTab) {
      selectSubTab(nextTab, resolved.subTab);
      rightPanelRef.current?.scrollTo({ top: 0 });
    } else {
      rightPanelRef.current?.scrollTo({ top: 0 });
    }
  };

  const handleSelectSearchEntry = (tab: SettingsTab, settingId: string) => {
    setSettingsQuery("");
    setSettingsSearchIdx(0);
    requestTabChange(tab, settingId);
  };

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (settingsQuery.trim()) {
        setSettingsQuery("");
        return;
      }
      if (confirmAction) {
        setConfirmAction(null);
        return;
      }
      if (pendingLeaveAction) {
        setPendingLeaveAction(null);
        return;
      }
      if (localApiHasUnsavedSecretRef.current) {
        setPendingLeaveAction({ kind: "close", reason: "unsaved_local_api_token" });
        return;
      }
      if (
        (activeTab === "ai" && getSubTab("ai") === "assistant" && aiDirtyRef.current) ||
        (activeTab === "system" && getSubTab("system") === "local-api" && localApiDirtyRef.current) ||
        (activeTab === "system" && getSubTab("system") === "network" && isRelayDirty)
      ) {
        setPendingLeaveAction({ kind: "close", reason: "dirty" });
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    open,
    isLocked,
    activeTab,
    subTabs,
    isRelayDirty,
    confirmAction,
    pendingLeaveAction,
    settingsQuery,
    onClose,
  ]);

  if (!open) return null;

  const patchNotify = (patch: Partial<NotificationPrefs>) => {
    onNotifyPrefsChange({ ...notifyPrefs, ...patch });
  };

  const buildRelayPayload = () => {
    const parsedPort = Number(relayPort.trim());
    const safePort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 0;
    return {
      enabled: relayEnabled,
      mode: relayMode,
      host: relayHost.trim(),
      port: safePort,
      username: relayUser.trim(),
      password: relayPassword || undefined,
      clear_password: clearRelayPw,
      route_webview_media: routeMedia,
    };
  };

  const handleTestRelay = async () => {
    setRelayTesting(true);
    setRelayFeedback(null);
    try {
      const payload = { ...buildRelayPayload(), enabled: true };
      const res = await bridge.testRelayConnection(payload);
      setRelayFeedback({
        ok: true,
        text: t("relayTestSuccess", { host: payload.host, port: payload.port, ms: res.latency_ms }),
      });
    } catch (err) {
      setRelayFeedback({ ok: false, text: String(err) });
    } finally {
      setRelayTesting(false);
    }
  };

  const handleSaveRelay = async () => {
    setRelaySaving(true);
    setRelayFeedback(null);
    try {
      const saved = await bridge.saveRelayConfig(buildRelayPayload());
      onRelaySaved(saved);
      setRelayPassword("");
      setClearRelayPw(false);
      setRelayFeedback({
        ok: true,
        text: saved.enabled
          ? t("relaySaveOnMsg", { mode: saved.mode.toUpperCase(), host: saved.host, port: saved.port })
          : t("relaySaveOffMsg"),
      });
    } catch (err) {
      setRelayFeedback({ ok: false, text: String(err) });
    } finally {
      setRelaySaving(false);
    }
  };

  const handleRefreshStorageStats = async () => {
    const seq = ++storageReqSeqRef.current;
    setStorageLoading(true);
    setStorageFeedback(null);
    try {
      const [cfg, stats, byThread] = await Promise.all([
        bridge.mediaGetConfig(),
        bridge.mediaGetStats(),
        bridge.mediaListStorageByThread(30).catch(() => []),
      ]);
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageConfig(cfg);
      setStorageStats(stats);
      setThreadStorageList(byThread);
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStorageLoading(false);
      }
    }
  };

  const handleSaveStorageConfig = async (patch: Partial<MediaVaultConfigDto>) => {
    const base = storageConfigRef.current;
    if (!base) return;
    const seq = ++storageReqSeqRef.current;
    setStorageSaving(true);
    setStorageFeedback(null);
    try {
      const saved = await bridge.mediaSaveConfig({ ...base, ...patch });
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageConfig(saved);
      const stats = await bridge.mediaGetStats();
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageStats(stats);
      setStorageFeedback({ ok: true, text: t("storageSavedNotice") });
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStorageSaving(false);
      }
    }
  };

  const handlePickVaultDir = async () => {
    if (!storageConfigRef.current) return;
    setStoragePickingDir(true);
    setStorageFeedback(null);
    try {
      const picked = await bridge.mediaPickVaultDir();
      if (!mountedRef.current || !picked) return;
      await handleSaveStorageConfig({ custom_vault_dir: picked });
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStoragePickingDir(false);
      }
    }
  };

  const handleOpenVaultDir = async () => {
    setStorageFeedback(null);
    try {
      await bridge.mediaOpenVaultDir();
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handlePickAutoDownloadDir = async () => {
    if (!storageConfigRef.current) return;
    setStoragePickingAutoDlDir(true);
    setStorageFeedback(null);
    try {
      const picked = await bridge.mediaPickAutoDownloadDir();
      if (!mountedRef.current || !picked) return;
      await handleSaveStorageConfig({ auto_download_dir: picked });
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStoragePickingAutoDlDir(false);
      }
    }
  };

  const handleOpenAutoDownloadDir = async () => {
    setStorageFeedback(null);
    try {
      await bridge.mediaOpenAutoDownloadDir();
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleUpdateAutoStart = async (enabled: boolean, startMinimized: boolean) => {
    setAutoStartSaving(true);
    setAutoStartError(null);
    try {
      const updated = await bridge.setAutoStartConfig(enabled, startMinimized);
      if (mountedRef.current) {
        setAutoStartStatus(updated);
      }
    } catch (err) {
      if (mountedRef.current) {
        setAutoStartError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setAutoStartSaving(false);
      }
    }
  };

  const handleClearMediaCache = async () => {
    const seq = ++storageReqSeqRef.current;
    setStorageClearing(true);
    setStorageFeedback(null);
    try {
      const nextStats = await bridge.mediaClearCache(false);
      const byThread = await bridge.mediaListStorageByThread(30).catch(() => []);
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageStats(nextStats);
      setThreadStorageList(byThread);
      setStorageFeedback({ ok: true, text: t("storageClearedNotice") });
    } catch (err) {
      if (!mountedRef.current || seq !== storageReqSeqRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setStorageClearing(false);
      }
    }
  };

  const handleClearThreadLocalCache = async (row: LocalThreadStorageUsageDto) => {
    if (clearingThreadId) return;
    setClearingThreadId(row.thread_id);
    setStorageFeedback(null);
    try {
      const res = await bridge.mediaClearThreadLocal(row.thread_id, {
        includePinned: false,
        deleteMessages: false,
      });
      const [stats, byThread] = await Promise.all([
        bridge.mediaGetStats(),
        bridge.mediaListStorageByThread(30).catch(() => []),
      ]);
      if (!mountedRef.current) return;
      setStorageStats(stats);
      setThreadStorageList(byThread);
      setStorageFeedback({
        ok: true,
        text: t("threadCleanupDoneToast", {
          count: res.removed_objects,
          size: formatStorageBytes(res.freed_bytes),
        }),
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setStorageFeedback({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current) {
        setClearingThreadId(null);
      }
    }
  };

  const storageBusy = storageLoading || storageSaving || storageClearing || storagePickingDir;
  const storageManagedCacheBytes = storageStats
    ? Math.max(0, storageStats.total_bytes - (storageStats.protected_history_bytes ?? 0))
    : 0;
  const storageQuotaPercent =
    storageConfig && storageConfig.quota_mb > 0 && storageStats
      ? Math.min(
          100,
          Math.round((storageManagedCacheBytes / (storageConfig.quota_mb * 1024 * 1024)) * 100),
        )
      : null;

  const activeTitleKey = NAV_TABS.find((tab) => tab.id === activeTab)?.labelKey;
  const activeTitle = activeTitleKey ? t(activeTitleKey) : t("settingsTeza");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("settingsTeza")}
        className="@container/settings flex h-[min(86vh,100%)] max-h-[780px] w-full max-w-4xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between px-5 py-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SlidersHorizontal className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
            <h3 className="shrink-0 text-[16px] font-semibold">{t("settingsTeza")}</h3>
            <span className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
              · {activeTitle}
            </span>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="hover-menu shrink-0 rounded-lg p-1.5"
            title={`${t("close")} (Esc)`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="relative shrink-0 px-4 py-2"
          style={{
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-stage)",
          }}
        >
          <div
            className="flex items-center gap-2 rounded-xl px-3 py-1.5"
            style={{
              background: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
            <input
              ref={searchInputRef}
              type="text"
              value={settingsQuery}
              onChange={(e) => setSettingsQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e)) return;
                if (e.key === "ArrowDown" && settingsSearchResults.length > 0) {
                  e.preventDefault();
                  setSettingsSearchIdx((prev) => (prev + 1) % settingsSearchResults.length);
                } else if (e.key === "ArrowUp" && settingsSearchResults.length > 0) {
                  e.preventDefault();
                  setSettingsSearchIdx(
                    (prev) =>
                      (prev - 1 + settingsSearchResults.length) % settingsSearchResults.length,
                  );
                } else if (e.key === "Enter" && settingsSearchResults.length > 0) {
                  e.preventDefault();
                  const hit = settingsSearchResults[settingsSearchIdx] ?? settingsSearchResults[0];
                  if (hit) handleSelectSearchEntry(hit.entry.tab, hit.entry.id);
                } else if (e.key === "Escape" && settingsQuery.trim()) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSettingsQuery("");
                }
              }}
              placeholder={t("settingsSearchPlaceholder")}
              aria-label={t("settingsSearchPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none"
              style={{ color: "var(--text-primary)" }}
            />
            {settingsQuery.trim() && (
              <button
                type="button"
                onClick={() => {
                  setSettingsQuery("");
                  searchInputRef.current?.focus();
                }}
                title={t("settingsSearchClear")}
                aria-label={t("settingsSearchClear")}
                className="hover-menu rounded-md p-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {settingsQuery.trim().length > 0 && (
            <div
              className="teza-anim-pop absolute left-4 right-4 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-xl p-1.5 shadow-2xl"
              style={{
                background: "var(--bg-panel-solid)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {settingsSearchResults.length === 0 ? (
                <div
                  className="px-3 py-2.5 text-center text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("settingsSearchEmpty")}
                </div>
              ) : (
                settingsSearchResults.map((hit, idx) => {
                  const selected = idx === settingsSearchIdx;
                  return (
                    <button
                      key={hit.entry.id}
                      type="button"
                      onMouseEnter={() => setSettingsSearchIdx(idx)}
                      onClick={() => handleSelectSearchEntry(hit.entry.tab, hit.entry.id)}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition"
                      style={{
                        background: selected ? "var(--accent-soft)" : "transparent",
                        color: "var(--text-primary)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold">{hit.title}</div>
                        {hit.desc && (
                          <div
                            className="truncate text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {hit.desc}
                          </div>
                        )}
                      </div>
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          color: selected ? "var(--accent)" : "var(--text-secondary)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {hit.tabLabel}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {pendingLeaveAction && (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-2 text-xs"
            style={{
              background: "rgba(245, 158, 11, 0.14)",
              borderBottom: "1px solid rgba(245, 158, 11, 0.35)",
              color: "var(--text-primary)",
            }}
          >
            <span className="font-medium" style={{ color: "var(--status-warn-text)" }}>
              {pendingLeaveAction.reason === "unsaved_local_api_token"
                ? t("localApiUnsavedTokenConfirm")
                : t("settingsUnsavedChangesPrompt")}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPendingLeaveAction(null)}
                className="hover-menu rounded-lg px-2.5 py-1 text-xs font-medium"
                style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
              >
                {t("settingsStayBtn")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingLeaveAction;
                  setPendingLeaveAction(null);
                  setConfirmAction(null);
                  aiDirtyRef.current = false;
                  localApiDirtyRef.current = false;
                  localApiHasUnsavedSecretRef.current = false;
                  setRelayEnabled(relayCfg?.enabled ?? false);
                  setRelayMode(relayCfg?.mode ?? "socks5");
                  setRelayHost(relayCfg?.host ?? "");
                  setRelayPort(String(relayCfg?.port || 1088));
                  setRelayUser(relayCfg?.username ?? "");
                  setRelayPassword("");
                  setClearRelayPw(false);
                  setRouteMedia(relayCfg?.route_webview_media ?? true);
                  if (action.kind === "close") {
                    onClose();
                  } else if (action.kind === "open-ai-chat") {
                    onClose();
                    onOpenAiChat?.();
                  } else if (action.kind === "subtab") {
                    selectSubTab(action.tab, action.subTab);
                    rightPanelRef.current?.scrollTo({ top: 0 });
                  } else {
                    setActiveTab(action.tab);
                    if (action.settingId) {
                      applySubTabForSetting(action.settingId);
                      setHighlightedSettingId(action.settingId);
                    } else {
                      rightPanelRef.current?.scrollTo({ top: 0 });
                    }
                  }
                }}
                className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-rose-500"
              >
                {t("settingsDiscardLeaveBtn")}
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col @min-[734px]/settings:flex-row">
          <nav
            className="scrollbar-none flex shrink-0 gap-1 overflow-x-auto p-2.5 @min-[734px]/settings:w-56 @min-[734px]/settings:flex-col @min-[734px]/settings:gap-2.5 @min-[734px]/settings:overflow-y-auto"
            style={{
              borderBottom: "1px solid var(--border-subtle)",
              borderRight: "1px solid var(--border-subtle)",
              background: "var(--bg-stage)",
            }}
          >
            {NAV_GROUPS.map((group, groupIdx) => (
              <div key={group.id} className="contents @min-[734px]/settings:block @min-[734px]/settings:space-y-0.5">
                <div
                  className={`hidden px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider @min-[734px]/settings:block ${
                    groupIdx === 0 ? "pt-0.5" : "pt-1"
                  }`}
                  style={{ color: "var(--text-secondary)", opacity: 0.78 }}
                >
                  {t(group.labelKey)}
                </div>
                {group.tabs.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => {
                        tabBtnRefs.current[tab.id] = el;
                      }}
                      type="button"
                      onClick={() => requestTabChange(tab.id)}
                      className="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-[13px] font-medium transition @min-[734px]/settings:w-full"
                      style={{
                        background: active ? "var(--accent-soft)" : "transparent",
                        color: active ? "var(--control-active-text)" : "var(--text-secondary)",
                      }}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{t(tab.labelKey)}</span>
                      {tab.id === "system" && availableUpdate && (
                        <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div ref={rightPanelRef} className="@container/panel min-h-0 min-w-0 flex-1 overflow-y-auto">
            {activeTab === "notifications" && (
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
            )}

            {activeTab === "appearance" && (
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
            )}

            {activeTab === "folders" && (
              <section data-setting-id="folders-manage" className="space-y-3 p-5">
                <h4
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("foldersSectionHeading")}
                </h4>
                <div
                  className="flex items-center justify-between gap-3 rounded-xl p-4"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <div className="flex items-center gap-3">
                    <FolderKanban className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
                    <div>
                      <div className="text-[14px] font-semibold">
                        {t("customFoldersCountText", { count: customFoldersCount })}
                      </div>
                      <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        {t("customFoldersCountDesc")}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenFoldersModal();
                    }}
                    className="tf-btn shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold"
                  >
                    {t("manageFoldersBtn")}
                  </button>
                </div>

                <h4
                  data-setting-id="folders-rail-display"
                  className="pt-2 text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("railDisplayHeading")}
                </h4>
                <div
                  className="grid grid-cols-3 gap-2 rounded-xl p-2"
                  style={{ background: "var(--bg-surface)" }}
                >
                  {(
                    [
                      { id: "icon-text", label: t("railModeIconText") },
                      { id: "icon-only", label: t("railModeIconOnly") },
                      { id: "text-only", label: t("railModeTextOnly") },
                    ] as const
                  ).map((opt) => {
                    const active = railDisplayMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onRailDisplayModeChange(opt.id)}
                        className="rounded-lg px-3 py-2 text-xs font-semibold transition"
                        style={{
                          background: active ? "var(--bg-active)" : "var(--bg-sidebar)",
                          color: active ? "var(--text-on-active)" : "var(--text-primary)",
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

                <h4
                  className="pt-2 text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("builtInFoldersHeading")}
                </h4>
                <div className="space-y-1 rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
                  {(
                    [
                      { id: "low_priority", label: t("folderLowPriority"), desc: t("builtInLowPriorityDesc"), icon: <ArrowDownCircle className="h-4 w-4" /> },
                      { id: "all", label: t("folderAll"), desc: t("builtInAllDesc"), icon: <MessagesSquare className="h-4 w-4" /> },
                      { id: "cloud", label: t("folderCloud"), desc: t("builtInCloudDesc"), icon: <Bookmark className="h-4 w-4" /> },
                    ] as const
                  ).map((item) => (
                    <ToggleRow
                      key={item.id}
                      icon={item.icon}
                      label={item.label}
                      desc={item.desc}
                      checked={!hiddenBuiltInFolders.includes(item.id)}
                      onChange={() => onToggleBuiltInFolder(item.id)}
                    />
                  ))}
                </div>
              </section>
            )}

            {activeTab === "calls" && (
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
            )}

            {activeTab === "ai" && (
              <>
                <SubTabBar
                  activeId={getSubTab("ai")}
                  onSelect={(id) => requestSubTabChange("ai", id)}
                  items={[
                    { id: "assistant", label: lang === "en" ? "AI Assistant" : lang === "ko" ? "AI 어시스턴트" : "Trợ lý AI", icon: Bot },
                    { id: "translate", label: t("tabTranslate"), icon: Languages },
                    { id: "tts", label: t("tabTtsVoice"), icon: Volume2 },
                  ]}
                />
                <div className="space-y-5 p-5">
                  {getSubTab("ai") === "assistant" && (

              <div data-setting-id="ai-assistant" className="space-y-4">
                {onToggleShowTezaAiCard && (
                  <div
                    className="rounded-xl px-4 py-1"
                    style={{ background: "var(--bg-surface)" }}
                  >
                    <ToggleRow
                      icon={<Sparkles className="h-4 w-4" />}
                      label={
                        lang === "en"
                          ? "Show Teza AI shortcut on sidebar rail"
                          : lang === "ko"
                            ? "왼쪽 탐색 바에 Teza AI 바로가기 표시"
                            : "Hiển thị lối tắt Teza AI trên thanh điều hướng"
                      }
                      desc={
                        lang === "en"
                          ? "Keep the Teza AI button visible on the left navigation rail for quick access anytime."
                          : lang === "ko"
                            ? "언제든 빠르게 열 수 있도록 왼쪽 탐색 바에 Teza AI 버튼을 표시합니다."
                            : "Ghim nút Trợ lý AI Teza ở thanh bên trái để mở trò chuyện nhanh bất cứ lúc nào."
                      }
                      checked={showTezaAiCard ?? true}
                      onChange={onToggleShowTezaAiCard}
                    />
                  </div>
                )}
                <Suspense
                  fallback={
                    <div
                      className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
                      style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                    >
                      <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                      <span>{t("loadingPanelLabel")}</span>
                    </div>
                  }
                >
                  <AiSettingsSection
                    config={aiLocalConfig}
                    loading={aiLoading}
                    relayEnabled={Boolean(relayCfg?.enabled)}
                    threads={threads}
                    mcpStatus={aiMcpStatus}
                    auditLogs={aiToolAuditLogs}
                    emergencyStopping={emergencyStopping}
                    onSave={async (update) => {
                      const saved = await bridge.aiUpdateConfig(update);
                      try {
                        localStorage.setItem("teza.aiAutoProbeCompleted", "1");
                      } catch {
                      }
                      setAiLocalConfig(saved);
                      onAiConfigChange?.(saved);
                      void refreshAiMcpAndAudit();
                      return saved;
                    }}
                    onProbeCli={(cliPath, gatewayUrl) => bridge.aiProbeCli(cliPath, gatewayUrl)}
                    onListModels={(baseUrl, apiKey) => bridge.aiListModels(baseUrl, apiKey)}
                    onInstallZeroClaw={async () => {
                      const res = await bridge.aiInstallZeroClaw();
                      setAiLocalConfig(res.config);
                      onAiConfigChange?.(res.config);
                      return res;
                    }}
                    onSubscribeInstallProgress={(handler) =>
                      bridge.onZeroClawInstallProgress(handler)
                    }
                    onProbeAntigravity={(cliPath) =>
                      onProbeAntigravity
                        ? onProbeAntigravity(cliPath)
                        : bridge.aiProbeAntigravity(cliPath)
                    }
                    onInstallAntigravity={async () => {
                      const res = await (onInstallAntigravity
                        ? onInstallAntigravity()
                        : bridge.aiInstallAntigravity());
                      setAiLocalConfig(res.config);
                      onAiConfigChange?.(res.config);
                      return res;
                    }}
                    onAntigravityLogin={(methodId) =>
                      onAntigravityLogin
                        ? onAntigravityLogin(methodId)
                        : bridge.aiAntigravityLogin(methodId)
                    }
                    onSubscribeAntigravityInstallProgress={(handler) =>
                      onSubscribeAntigravityInstallProgress
                        ? onSubscribeAntigravityInstallProgress(handler)
                        : bridge.onAntigravityInstallProgress(handler)
                    }
                    onOpenAiChat={onOpenAiChat ? requestOpenAiChat : undefined}
                    onPickAllowedRootDir={(title) => bridge.aiPickAllowedRootDir(title)}
                    onDirtyChange={(dirty) => {
                      aiDirtyRef.current = dirty;
                    }}
                    onRefreshMcpAudit={refreshAiMcpAndAudit}
                    onEmergencyStop={async () => {
                      try {
                        if (onEmergencyStop) {
                          await onEmergencyStop();
                        } else {
                          await bridge.aiEmergencyStop();
                        }
                      } finally {
                        await refreshAiMcpAndAudit();
                      }
                    }}
                  />
                </Suspense>
              </div>
                  )}

                  {getSubTab("ai") === "translate" && (

              <section data-setting-id="translate-config" className="space-y-3">
                <h4
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("translateConfigHeading")}
                </h4>
                <div
                  className="flex items-center justify-between gap-3 rounded-xl p-4"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <div className="flex items-center gap-3">
                    <Languages className="h-5 w-5 shrink-0" style={{ color: "var(--accent)" }} />
                    <div>
                      <div className="text-[14px] font-semibold">{t("translateConfigTitle")}</div>
                      <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        {t("translateConfigSummary", {
                          provider: formatTranslateProviderLabel(translateCfg?.provider, aiConfig),
                          lang: translateCfg?.target_lang || "VI",
                          uiLang: translateCode,
                        })}
                      </div>
                      <div className="mt-1.5 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
                        {translateCfg?.detect_mode === "local_smart_skip"
                          ? t("translateModeBadgeLocal")
                          : t("translateModeBadgeApi")}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenTranslateModal();
                    }}
                    className="tf-btn shrink-0 rounded-xl px-3.5 py-2 text-xs font-semibold"
                  >
                    {t("translateApiBtn")}
                  </button>
                </div>
              </section>
                  )}

                  {getSubTab("ai") === "tts" && (
                    <Suspense
                      fallback={
                        <div
                          className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
                          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                        >
                          <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                          <span>{t("loadingPanelLabel")}</span>
                        </div>
                      }
                    >
                      <TtsSettingsSection
                        customFolders={customFolders}
                        onConfigUpdated={onTtsConfigChange}
                      />
                      <div className="mt-4">
                        <SttSettingsSection />
                      </div>
                    </Suspense>
                  )}
                </div>
              </>
            )}

            {activeTab === "storage" && (
              <>
                <SubTabBar
                  activeId={getSubTab("storage")}
                  onSelect={(id) => selectSubTab("storage", id)}
                  items={[
                    { id: "vault", label: t("subTabStorageVault"), icon: HardDrive },
                    { id: "auto-download", label: t("subTabStorageAutoDownload"), icon: Download },
                    { id: "by-thread", label: t("subTabStorageByThread"), icon: MessageSquare },
                  ]}
                />
                <div className="space-y-4 p-5">
                  <div className="space-y-1">
                    <h4
                      className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <HardDrive className="h-3.5 w-3.5" />
                      {t("storageHeading")}
                    </h4>
                    <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                      {t("storageDesc")}
                    </p>
                  </div>

                  {storageFeedback && (
                    <div
                      className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs"
                      style={{
                        background: storageFeedback.ok ? "rgba(16,185,129,0.12)" : "var(--danger-bg)",
                        color: storageFeedback.ok ? "var(--status-success-text)" : "var(--danger-text)",
                      }}
                    >
                      {storageFeedback.ok ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{storageFeedback.text}</span>
                    </div>
                  )}

                  {storageLoading && !storageConfig && !storageStats ? (
                    <div
                      className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
                      style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                    >
                      <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                      <span>{t("storageLoading")}</span>
                    </div>
                  ) : (
                    <>
                      {getSubTab("storage") === "vault" && (
                        <div data-setting-id="storage-vault" className="space-y-4">
                          <section data-setting-id="storage-keep-recalled" className="space-y-2">
                      <h5
                        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t("storageKeepRecalledHeading")}
                      </h5>
                      <div
                        className="flex items-start justify-between gap-3 rounded-xl p-3.5"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="text-[13px] font-medium">
                            {t("storageKeepRecalledTitle")}
                          </div>
                          <p
                            className="text-xs leading-relaxed"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {t("storageKeepRecalledDesc")}
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={keepRecalledMessages}
                          disabled={keepRecalledSaving}
                          onClick={() => {
                            if (keepRecalledSaving) return;
                            const next = !keepRecalledMessages;
                            setKeepRecalledMessages(next);
                            setKeepRecalledSaving(true);
                            setStorageFeedback(null);
                            void bridge
                              .setKeepRecalledMessages(next)
                              .then((saved) => {
                                if (!mountedRef.current) return;
                                setKeepRecalledMessages(saved);
                                setStorageFeedback({
                                  ok: true,
                                  text: saved
                                    ? t("storageKeepRecalledSavedOn")
                                    : t("storageKeepRecalledSavedOff"),
                                });
                              })
                              .catch((err) => {
                                if (!mountedRef.current) return;
                                setKeepRecalledMessages(!next);
                                setStorageFeedback({
                                  ok: false,
                                  text: err instanceof Error ? err.message : String(err),
                                });
                              })
                              .finally(() => {
                                if (mountedRef.current) setKeepRecalledSaving(false);
                              });
                          }}
                          className="relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-50"
                          style={{
                            background: keepRecalledMessages
                              ? "var(--accent)"
                              : "var(--border-subtle)",
                          }}
                          title={
                            keepRecalledMessages
                              ? t("storageKeepRecalledTitle")
                              : t("storageKeepRecalledTitle")
                          }
                        >
                          <span
                            className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition ${
                              keepRecalledMessages ? "translate-x-5.5" : "translate-x-0.5"
                            }`}
                          />
                        </button>
                      </div>

                      {onRecalledDisplayModeChange && (
                        <div
                          className="space-y-2.5 rounded-xl p-3.5"
                          style={{ background: "var(--bg-surface)" }}
                        >
                          <div className="text-[13px] font-medium">
                            {t("recalledDisplayModeTitle")}
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {RECALLED_DISPLAY_MODES.map((modeOpt) => {
                              const active = recalledDisplayMode === modeOpt;
                              const label =
                                modeOpt === "show"
                                  ? t("recalledDisplayModeShow")
                                  : modeOpt === "mask"
                                    ? t("recalledDisplayModeMask")
                                    : t("recalledDisplayModeHide");
                              return (
                                <button
                                  key={modeOpt}
                                  type="button"
                                  onClick={() => onRecalledDisplayModeChange(modeOpt)}
                                  className="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition"
                                  style={{
                                    background: active ? "var(--accent)" : "var(--bg-panel-solid)",
                                    color: active
                                      ? "var(--text-on-accent)"
                                      : "var(--text-primary)",
                                    border: `1px solid ${active ? "var(--accent)" : "var(--border-subtle)"}`,
                                  }}
                                >
                                  {label}
                                </button>
                              );
                            })}
                          </div>
                          <p
                            className="text-xs leading-relaxed"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {recalledDisplayMode === "show"
                              ? t("recalledDisplayModeShowDesc")
                              : recalledDisplayMode === "mask"
                                ? t("recalledDisplayModeMaskDesc")
                                : t("recalledDisplayModeHideDesc")}
                          </p>
                        </div>
                      )}
                    </section>

                    <section className="space-y-2">
                      <h5
                        className="text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("storageVaultUsage")}
                      </h5>
                      <div
                        className="space-y-3 rounded-xl p-3.5"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div
                              className="text-xs font-medium"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("storageTotalCached")}
                            </div>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="text-xl font-bold tracking-tight">
                                {formatStorageBytes(storageStats?.total_bytes ?? 0)}
                              </span>
                              <span
                                className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                                style={{
                                  background: "var(--accent-soft)",
                                  color: "var(--accent)",
                                }}
                              >
                                {t("storageObjectCount", {
                                  count: storageStats?.object_count ?? 0,
                                })}
                              </span>
                            </div>
                            {(storageStats?.pinned_count ?? 0) > 0 && (
                              <div
                                className="text-[11.5px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("storagePinnedSummary", {
                                  count: storageStats?.pinned_count ?? 0,
                                  size: formatStorageBytes(storageStats?.pinned_bytes ?? 0),
                                })}
                              </div>
                            )}
                            {(storageStats?.protected_history_bytes ?? 0) > 0 && (
                              <div
                                className="text-[11.5px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("storageProtectedHistorySummary", {
                                  size: formatStorageBytes(
                                    storageStats?.protected_history_bytes ?? 0,
                                  ),
                                })}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={storageBusy}
                              onClick={() => void handleRefreshStorageStats()}
                              title={t("storageRefreshStats")}
                              className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-primary)",
                              }}
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${storageLoading ? "animate-spin" : ""}`}
                              />
                              <span className="sr-only">{t("storageRefreshStats")}</span>
                            </button>
                            <button
                              type="button"
                              disabled={storageBusy}
                              onClick={() => setConfirmAction({ kind: "clear_media_cache" })}
                              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-90 disabled:opacity-50"
                              style={{
                                background: "var(--danger-bg)",
                                color: "var(--danger-text)",
                              }}
                            >
                              {storageClearing ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {storageClearing
                                  ? t("storageClearingCache")
                                  : t("storageClearCache")}
                              </span>
                            </button>
                          </div>
                        </div>

                        {confirmAction?.kind === "clear_media_cache" && (() => {
                          const clearableCount = Math.max(
                            0,
                            (storageStats?.object_count ?? 0) - (storageStats?.pinned_count ?? 0),
                          );
                          const clearableBytes = Math.max(
                            0,
                            (storageStats?.total_bytes ?? 0) - (storageStats?.pinned_bytes ?? 0),
                          );
                          return (
                            <div
                              className="space-y-2 rounded-xl px-3 py-2.5 text-xs"
                              style={{
                                background: "var(--danger-bg)",
                                border: "1px solid rgba(239, 68, 68, 0.35)",
                                color: "var(--text-primary)",
                              }}
                            >
                              <div
                                className="flex items-start gap-2 font-semibold"
                                style={{ color: "var(--danger-text)" }}
                              >
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                                <span>{t("storageClearCacheConfirmTitle")}</span>
                              </div>
                              <p
                                className="leading-relaxed"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("storageClearCacheConfirmDesc", {
                                  count: clearableCount,
                                  size: formatStorageBytes(clearableBytes),
                                })}
                              </p>
                              <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  disabled={storageBusy}
                                  onClick={() => setConfirmAction(null)}
                                  className="hover-menu rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                                  style={{
                                    background: "var(--bg-sidebar)",
                                    color: "var(--text-primary)",
                                  }}
                                >
                                  {t("cancel")}
                                </button>
                                <button
                                  type="button"
                                  disabled={storageBusy}
                                  onClick={() => {
                                    setConfirmAction(null);
                                    void handleClearMediaCache();
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>{t("storageClearCacheConfirmBtn")}</span>
                                </button>
                              </div>
                            </div>
                          );
                        })()}

                        {storageQuotaPercent !== null && storageConfig && (
                          <div className="space-y-1">
                            <div
                              className="h-1.5 w-full overflow-hidden rounded-full"
                              style={{ background: "var(--bg-sidebar)" }}
                            >
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${storageQuotaPercent}%`,
                                  background:
                                    storageQuotaPercent >= 90 ? "#f59e0b" : "var(--accent)",
                                }}
                              />
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                          {(
                            [
                              {
                                id: "images",
                                label: t("storageBreakdownImages"),
                                bytes: storageStats?.image_bytes ?? 0,
                                icon: <Image className="h-3.5 w-3.5" />,
                              },
                              {
                                id: "videos",
                                label: t("storageBreakdownVideos"),
                                bytes: storageStats?.video_bytes ?? 0,
                                icon: <Film className="h-3.5 w-3.5" />,
                              },
                              {
                                id: "voice",
                                label: t("storageBreakdownVoice"),
                                bytes: storageStats?.voice_bytes ?? 0,
                                icon: <Mic className="h-3.5 w-3.5" />,
                              },
                              {
                                id: "files",
                                label: t("storageBreakdownFiles"),
                                bytes: storageStats?.file_bytes ?? 0,
                                icon: <FileText className="h-3.5 w-3.5" />,
                              },
                              {
                                id: "thumbs",
                                label: t("storageBreakdownThumbs"),
                                bytes: storageStats?.thumb_bytes ?? 0,
                                icon: <Eye className="h-3.5 w-3.5" />,
                              },
                            ] as const
                          ).map((item) => (
                            <div
                              key={item.id}
                              className="rounded-lg px-2.5 py-2"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                              }}
                            >
                              <div
                                className="flex items-center gap-1 text-[11px]"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                <span style={{ color: "var(--accent)" }}>{item.icon}</span>
                                <span className="truncate">{item.label}</span>
                              </div>
                              <div className="mt-0.5 truncate text-xs font-semibold">
                                {formatStorageBytes(item.bytes)}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </section>
                        </div>
                      )}

                      {getSubTab("storage") === "by-thread" && (
                        <section data-setting-id="storage-by-thread" className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h5
                          className="text-xs font-semibold uppercase tracking-wider"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {t("storageByThreadHeading")}
                        </h5>
                        {onOpenMediaHub && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenMediaHub(null);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition hover:opacity-90"
                            style={{
                              background: "var(--accent)",
                              color: "var(--text-on-accent)",
                            }}
                          >
                            <HardDrive className="h-3.5 w-3.5" />
                            <span>{t("storageOpenMediaHubBtn")}</span>
                          </button>
                        )}
                      </div>
                      <div
                        className="space-y-2 rounded-xl p-3.5"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {t("storageByThreadDesc")}
                        </p>
                        {threadStorageList.length === 0 ? (
                          <div
                            className="rounded-lg py-4 text-center text-xs"
                            style={{
                              background: "var(--bg-sidebar)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {t("storageByThreadEmpty")}
                          </div>
                        ) : (
                          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                            {threadStorageList.map((row) => {
                              const isClearing = clearingThreadId === row.thread_id;
                              const parts: string[] = [];
                              if (row.image_bytes > 0) {
                                parts.push(`${t("storageBreakdownImages")}: ${formatStorageBytes(row.image_bytes)}`);
                              }
                              if (row.video_bytes > 0) {
                                parts.push(`${t("storageBreakdownVideos")}: ${formatStorageBytes(row.video_bytes)}`);
                              }
                              if (row.file_bytes > 0) {
                                parts.push(`${t("storageBreakdownFiles")}: ${formatStorageBytes(row.file_bytes)}`);
                              }
                              if (row.voice_bytes > 0) {
                                parts.push(`${t("storageBreakdownVoice")}: ${formatStorageBytes(row.voice_bytes)}`);
                              }
                              return (
                                <div
                                  key={row.thread_id}
                                  className="flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2"
                                  style={{
                                    background: "var(--bg-sidebar)",
                                    border: "1px solid var(--border-subtle)",
                                  }}
                                >
                                  <button
                                    type="button"
                                    disabled={!onOpenMediaHub}
                                    onClick={() => {
                                      if (!onOpenMediaHub) return;
                                      onClose();
                                      onOpenMediaHub(row.thread_id);
                                    }}
                                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                                  >
                                    <ThreadAvatar
                                      avatar={row.thread_avatar}
                                      title={row.thread_title}
                                      kind={row.thread_kind === "group" ? "group" : "direct"}
                                      size="sm"
                                    />
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-xs font-semibold">
                                        {row.thread_title}
                                      </div>
                                        <div
                                          className="truncate text-[11px]"
                                          style={{ color: "var(--text-secondary)" }}
                                        >
                                          {parts.length > 0
                                            ? parts.join(" • ")
                                            : t("storageThreadFileCount", {
                                                count: row.object_count,
                                              })}
                                        </div>
                                      </div>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-2">
                                      <span className="text-xs font-bold tabular-nums">
                                        {formatStorageBytes(row.total_bytes)}
                                      </span>
                                      {confirmAction?.kind === "clear_thread_cache" &&
                                      confirmAction.threadId === row.thread_id ? (
                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={storageBusy || Boolean(clearingThreadId)}
                                            onClick={() => {
                                              setConfirmAction(null);
                                              void handleClearThreadLocalCache(row);
                                            }}
                                            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500 disabled:opacity-45"
                                          >
                                            <span>
                                              {t("storageThreadClearConfirmPrompt", {
                                                size: formatStorageBytes(row.total_bytes),
                                                count: row.object_count,
                                              })}
                                            </span>
                                          </button>
                                          <button
                                            type="button"
                                            disabled={storageBusy || Boolean(clearingThreadId)}
                                            onClick={() => setConfirmAction(null)}
                                            className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium disabled:opacity-45"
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
                                          disabled={storageBusy || Boolean(clearingThreadId)}
                                          onClick={() =>
                                            setConfirmAction({
                                              kind: "clear_thread_cache",
                                              threadId: row.thread_id,
                                            })
                                          }
                                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition hover:opacity-90 disabled:opacity-45"
                                          style={{
                                            background: "var(--danger-bg)",
                                            color: "var(--danger-text)",
                                          }}
                                        >
                                          {isClearing ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <Trash2 className="h-3 w-3" />
                                          )}
                                          <span>{t("storageByThreadClearBtn")}</span>
                                        </button>
                                      )}
                                    </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </section>
                      )}

                      {getSubTab("storage") === "vault" && (
                        <>
                          <section className="space-y-2">
                            <h5
                              className="text-xs font-semibold uppercase tracking-wider"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {t("storageVaultFolderLabel")}
                            </h5>
                      <div
                        className="space-y-2.5 rounded-xl p-3.5"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {t("storageVaultFolderDesc")}
                        </p>
                        <div
                          className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <span
                            className="min-w-0 flex-1 truncate font-mono text-xs"
                            title={storageConfig?.active_vault_dir || ""}
                          >
                            {storageConfig?.active_vault_dir || t("storageVaultDefaultPath")}
                          </span>
                          {!storageConfig?.custom_vault_dir && storageConfig?.active_vault_dir && (
                            <span
                              className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                              style={{
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                            >
                              {t("storageVaultDefaultPath")}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={storageBusy || !storageConfig}
                            onClick={() => void handlePickVaultDir()}
                            className="tf-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                          >
                            {storagePickingDir ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <FolderOpen className="h-3.5 w-3.5" />
                            )}
                            <span>{t("storagePickFolder")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={storageBusy}
                            onClick={() => void handleOpenVaultDir()}
                            className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            style={{
                              background: "var(--bg-sidebar)",
                              border: "1px solid var(--border-subtle)",
                            }}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>{t("storageOpenFolder")}</span>
                          </button>
                          {storageConfig?.custom_vault_dir && (
                            <button
                              type="button"
                              disabled={storageBusy}
                              onClick={() =>
                                void handleSaveStorageConfig({ custom_vault_dir: null })
                              }
                              className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                              style={{
                                background: "var(--bg-sidebar)",
                                border: "1px solid var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>{t("storageResetFolder")}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </section>

                    <section className="space-y-2">
                      <h5
                        className="text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("storageQuotaLabel")}
                      </h5>
                      <div
                        className="space-y-2.5 rounded-xl p-3.5"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {t("storageQuotaDesc")}
                        </p>
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                          {STORAGE_QUOTA_OPTIONS.map((opt) => {
                            const active = (storageConfig?.quota_mb ?? 4096) === opt.mb;
                            return (
                              <button
                                key={opt.mb}
                                type="button"
                                disabled={storageBusy || !storageConfig}
                                onClick={() => void handleSaveStorageConfig({ quota_mb: opt.mb })}
                                className="rounded-lg px-2 py-2 text-xs font-semibold transition disabled:opacity-50"
                                style={{
                                  background: active ? "var(--accent)" : "var(--bg-sidebar)",
                                  color: active
                                    ? "var(--text-on-accent)"
                                    : "var(--text-secondary)",
                                  border: active
                                    ? "1px solid var(--accent)"
                                    : "1px solid var(--border-subtle)",
                                }}
                              >
                                {opt.label ?? t("storageQuotaUnlimited")}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </section>
                        </>
                      )}

                      {getSubTab("storage") === "auto-download" && (
                        <section data-setting-id="storage-auto-download" className="space-y-2">
                      <h5
                        className="text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("storageAutoDownloadSectionTitle")}
                      </h5>
                      <div
                        className="space-y-2.5 rounded-xl p-2"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <ToggleRow
                          icon={<Download className="h-4 w-4" />}
                          label={t("storageAutoDownloadLabel", {
                            mb: storageConfig?.auto_download_max_mb ?? 20,
                          })}
                          desc={t("storageAutoDownloadDesc")}
                          checked={storageConfig?.auto_download_files ?? true}
                          disabled={storageBusy || !storageConfig}
                          onChange={(auto_download_files) =>
                            void handleSaveStorageConfig({ auto_download_files })
                          }
                        />
                        {(storageConfig?.auto_download_files ?? true) && (
                          <div
                            className="space-y-3 border-t px-3 pt-2.5 pb-1.5"
                            style={{ borderColor: "var(--border-subtle)" }}
                          >
                            <div className="space-y-1.5">
                              <div
                                className="text-xs font-medium"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("storageAutoDownloadLimitLabel")}
                              </div>
                              <div className="grid grid-cols-4 gap-1.5">
                                {[10, 20, 50, 100].map((mb) => {
                                  const active =
                                    (storageConfig?.auto_download_max_mb ?? 20) === mb;
                                  return (
                                    <button
                                      key={mb}
                                      type="button"
                                      data-testid={`storage-autodl-limit-${mb}`}
                                      disabled={storageBusy || !storageConfig}
                                      onClick={() =>
                                        void handleSaveStorageConfig({ auto_download_max_mb: mb })
                                      }
                                      className="rounded-lg px-2 py-1.5 text-xs font-semibold transition disabled:opacity-50"
                                      style={{
                                        background: active
                                          ? "var(--accent)"
                                          : "var(--bg-sidebar)",
                                        color: active
                                          ? "var(--text-on-accent)"
                                          : "var(--text-secondary)",
                                        border: active
                                          ? "1px solid var(--accent)"
                                          : "1px solid var(--border-subtle)",
                                      }}
                                    >
                                      {mb} MB
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <div
                                className="text-xs font-medium"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {t("storageAutoDownloadFolderLabel")}
                              </div>
                              <div
                                className="flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs"
                                style={{
                                  background: "var(--bg-sidebar)",
                                  border: "1px solid var(--border-subtle)",
                                }}
                              >
                                <span
                                  className="selectable-text min-w-0 flex-1 break-all font-mono text-[11.5px]"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {storageConfig?.active_auto_download_dir || "—"}
                                </span>
                                {!storageConfig?.auto_download_dir && (
                                  <span
                                    className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium"
                                    style={{
                                      background: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    {t("storageAutoDownloadDefaultPath")}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={
                                    storageBusy || storagePickingAutoDlDir || !storageConfig
                                  }
                                  onClick={() => void handlePickAutoDownloadDir()}
                                  className="tf-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                                >
                                  {storagePickingAutoDlDir ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <FolderOpen className="h-3.5 w-3.5" />
                                  )}
                                  <span>{t("storagePickFolder")}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={storageBusy}
                                  onClick={() => void handleOpenAutoDownloadDir()}
                                  className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                                  style={{
                                    background: "var(--bg-sidebar)",
                                    border: "1px solid var(--border-subtle)",
                                  }}
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  <span>{t("storageOpenFolder")}</span>
                                </button>
                                {storageConfig?.auto_download_dir && (
                                  <button
                                    type="button"
                                    disabled={storageBusy}
                                    onClick={() =>
                                      void handleSaveStorageConfig({ auto_download_dir: null })
                                    }
                                    className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                                    style={{
                                      background: "var(--bg-sidebar)",
                                      border: "1px solid var(--border-subtle)",
                                      color: "var(--text-secondary)",
                                    }}
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    <span>{t("storageResetFolder")}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                        <div
                          className="mx-2 mb-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                          style={{
                            background: "var(--bg-sidebar)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <Shield
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: "var(--accent)" }}
                          />
                          <span>{t("storageAutoDownloadSecurityNote")}</span>
                        </div>
                      </div>
                    </section>
                      )}

                      {getSubTab("storage") === "vault" && (
                        <section className="space-y-2">
                          <div data-setting-id="storage-klipy">
                            <KlipyMediaLibraryCard />
                          </div>
                          <div
                            className="space-y-1 rounded-xl p-2"
                            style={{ background: "var(--bg-surface)" }}
                          >
                            <ToggleRow
                              icon={<Shield className="h-4 w-4" />}
                              label={t("storageEncryptLabel")}
                          desc={t("storageEncryptDesc")}
                          checked={storageConfig?.encrypt_at_rest ?? true}
                          disabled={storageBusy || !storageConfig}
                          onChange={(encrypt_at_rest) =>
                            void handleSaveStorageConfig({ encrypt_at_rest })
                          }
                        />
                        <div
                          className="border-t px-3 pt-2.5 pb-1 text-xs font-semibold uppercase tracking-wider"
                          style={{
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {t("storageAutoCacheLabel")}
                        </div>
                        <ToggleRow
                          icon={<Image className="h-4 w-4" />}
                          label={t("storageAutoCacheImages")}
                          checked={storageConfig?.auto_cache_images ?? true}
                          disabled={storageBusy || !storageConfig}
                          onChange={(auto_cache_images) =>
                            void handleSaveStorageConfig({ auto_cache_images })
                          }
                        />
                        <ToggleRow
                          icon={<Mic className="h-4 w-4" />}
                          label={t("storageAutoCacheVoice")}
                          checked={storageConfig?.auto_cache_voice ?? true}
                          disabled={storageBusy || !storageConfig}
                          onChange={(auto_cache_voice) =>
                            void handleSaveStorageConfig({ auto_cache_voice })
                          }
                        />
                        <ToggleRow
                          icon={<Film className="h-4 w-4" />}
                          label={t("storageAutoCacheVideoFiles")}
                          checked={storageConfig?.auto_cache_video_files ?? false}
                          disabled={storageBusy || !storageConfig}
                          onChange={(auto_cache_video_files) =>
                            void handleSaveStorageConfig({ auto_cache_video_files })
                          }
                        />
                        <div
                          className="mx-2 mb-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                          style={{
                            background: "var(--bg-sidebar)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <Sparkles
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: "var(--accent)" }}
                          />
                          <span>{t("storageNoFileCapNote")}</span>
                        </div>
                      </div>
                    </section>
                      )}
                    </>
                  )}
                </div>
              </>
            )}

            {activeTab === "sync-backup" && (
              <>
                <SubTabBar
                  activeId={getSubTab("sync-backup")}
                  onSelect={(id) => selectSubTab("sync-backup", id)}
                  items={[
                    { id: "gdrive", label: t("subTabSyncGDrive"), icon: Cloud },
                    { id: "phone-sync", label: t("subTabSyncPhone"), icon: Phone },
                    { id: "local-backup", label: t("subTabSyncLocalBackup"), icon: ArchiveRestore },
                  ]}
                />
                <div className="space-y-5 p-5">
                  {getSubTab("sync-backup") === "gdrive" && (
                    <section data-setting-id="storage-gdrive" className="space-y-2">
                      <h5
                        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Cloud className="h-3.5 w-3.5" />
                        {t("storageCloudSectionTitle")}
                      </h5>
                      <Suspense
                        fallback={
                          <div
                            className="flex items-center justify-center gap-2 rounded-xl p-5 text-xs"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <Loader2
                              className="h-4 w-4 animate-spin"
                              style={{ color: "var(--accent)" }}
                            />
                            <span>{t("storageLoading")}</span>
                          </div>
                        }
                      >
                        <CloudStoragePanel
                          relayEnabled={Boolean(relayCfg?.enabled)}
                          onOpenNetworkTab={() => requestTabChange("network")}
                          onLockVault={async () => {
                            await bridge.gdriveLockVault();
                          }}
                        />
                      </Suspense>
                    </section>
                  )}

                  {getSubTab("sync-backup") === "phone-sync" && (
                    <section data-setting-id="storage-phone-sync" className="space-y-2">
                      <h5
                        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Phone className="h-3.5 w-3.5" />
                        {t("phoneSyncSectionHeading")}
                      </h5>
                      <Suspense
                        fallback={
                          <div
                            className="flex items-center justify-center gap-2 rounded-xl p-5 text-xs"
                            style={{
                              background: "var(--bg-surface)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <Loader2
                              className="h-4 w-4 animate-spin"
                              style={{ color: "var(--accent)" }}
                            />
                            <span>{t("storageLoading")}</span>
                          </div>
                        }
                      >
                        <PhoneHistorySyncPanel
                          connStatus={connStatus}
                          initialSyncStatus={initialPhoneSyncStatus}
                          initialRelinkProgress={initialPhoneRelinkProgress}
                          onStorageStatsChanged={() => void handleRefreshStorageStats()}
                        />
                      </Suspense>
                    </section>
                  )}

                  {getSubTab("sync-backup") === "local-backup" && (
                    <section data-setting-id="storage-local-backup" className="space-y-2">
                      <h5
                        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <ArchiveRestore className="h-3.5 w-3.5" />
                        {t("storageLocalBackupHeading")}
                      </h5>
                      <div
                        className="space-y-3 rounded-xl p-3.5"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-medium">
                              {t("storageLocalBackupTitle")}
                            </span>
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                              style={{
                                background: "var(--accent-soft)",
                                color: "var(--accent)",
                              }}
                            >
                              <Shield className="h-3 w-3" />
                              {t("localBackupSecurityBadge")}
                            </span>
                          </div>
                          <p
                            className="text-xs leading-relaxed"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {t("storageLocalBackupDesc")}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={!onOpenLocalHistoryBackup}
                            onClick={() => onOpenLocalHistoryBackup?.("export")}
                            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium shadow-xs transition hover:opacity-90 disabled:opacity-50"
                            style={{
                              background: "var(--accent)",
                              color: "var(--text-on-accent)",
                            }}
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>{t("storageLocalBackupExportBtn")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={!onOpenLocalHistoryBackup}
                            onClick={() => onOpenLocalHistoryBackup?.("import")}
                            className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition hover:opacity-85 disabled:opacity-50"
                            style={{
                              background: "var(--chip-bg)",
                              color: "var(--text-primary)",
                              border: "1px solid var(--chip-border)",
                            }}
                          >
                            <Upload className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                            <span>{t("storageLocalBackupImportBtn")}</span>
                          </button>
                        </div>
                      </div>
                    </section>
                  )}
                </div>
              </>
            )}

            {activeTab === "account" && (
              <section data-setting-id="account-current" className="space-y-3 p-5">
                <h4
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("accountHeading")}
                </h4>
                <div
                  className="flex items-center justify-between gap-3 rounded-xl p-4"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <ThreadAvatar
                      avatar={myProfile?.avatar || ""}
                      title={myProfile?.display_name || "Teza"}
                      kind="direct"
                      size="lg"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-[15px] font-bold">
                        {myProfile?.display_name ||
                          (myProfile?.uid ? t("accountFallbackName") : t("notSignedIn"))}
                      </div>
                      {myProfile?.uid && (
                        <div className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                          UID: {myProfile.uid}
                        </div>
                      )}
                      <div className="mt-1 text-xs font-medium" style={{
                        color:
                          connStatus === "connected"
                            ? "var(--status-success-text)"
                            : connStatus === "connecting"
                              ? "var(--status-warn-text)"
                              : "var(--danger-text)",
                      }}>
                        {connStatus === "connected"
                          ? t("onlineDot")
                          : connStatus === "connecting"
                            ? t("connectingDot")
                            : t("reconnectingDot")}
                      </div>
                    </div>
                  </div>
                  {myProfile?.uid && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenMyProfile();
                      }}
                      className="hover-menu shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold"
                      style={{
                        border: "1px solid var(--border-subtle)",
                        color: "var(--accent)",
                      }}
                    >
                      {t("viewProfileBtn")}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onLogout();
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[13.5px] font-semibold transition hover:opacity-90"
                  style={{
                    background: "var(--danger-bg)",
                    color: "var(--danger-text)",
                  }}
                >
                  <LogOut className="h-4 w-4" />
                  <span>{t("logoutAccountBtn")}</span>
                </button>
              </section>
            )}

            {activeTab === "security" && (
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
            )}

            {activeTab === "system" && (
              <>
                <SubTabBar
                  activeId={getSubTab("system")}
                  onSelect={(id) => requestSubTabChange("system", id)}
                  items={[
                    {
                      id: "general",
                      label: t("subTabSystemGeneral"),
                      icon: SlidersHorizontal,
                      dot: Boolean(availableUpdate),
                    },
                    { id: "webapps", label: t("tabWebApps"), icon: Globe },
                    { id: "network", label: t("tabNetwork"), icon: Network },
                    { id: "local-api", label: t("tabLocalApi"), icon: Terminal },
                    { id: "history", label: t("subTabSystemHistory"), icon: History },
                    { id: "diagnostics", label: t("subTabSystemDiagnostics"), icon: Bug },
                  ]}
                />
                <div className="space-y-5 p-5">
                  {getSubTab("system") === "general" && (
                    <section data-setting-id="system-tray-update" className="space-y-2">
                  <h4
                    className="text-xs font-semibold uppercase tracking-wider"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("systemTrayHeading")}
                  </h4>
                  <div className="space-y-2 rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
                    {(autoStartStatus?.supported ?? true) && (
                      <>
                        <ToggleRow
                          icon={<Monitor className="h-4 w-4" />}
                          label={t("autoStartLabel")}
                          desc={t("autoStartDesc")}
                          checked={autoStartStatus?.enabled ?? true}
                          disabled={autoStartSaving || !autoStartStatus}
                          onChange={(enabled) =>
                            void handleUpdateAutoStart(
                              enabled,
                              autoStartStatus?.start_minimized ?? false,
                            )
                          }
                        />
                        {(autoStartStatus?.enabled ?? false) && (
                          <div className="pl-4">
                            <ToggleRow
                              icon={<ArrowDownToLine className="h-4 w-4" />}
                              label={t("autoStartMinimizedLabel")}
                              desc={t("autoStartMinimizedDesc")}
                              checked={autoStartStatus?.start_minimized ?? false}
                              disabled={autoStartSaving || !autoStartStatus}
                              onChange={(startMinimized) =>
                                void handleUpdateAutoStart(true, startMinimized)
                              }
                            />
                          </div>
                        )}
                        {autoStartStatus?.disabled_by_os && (
                          <div
                            className="mx-2 flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11.5px]"
                            style={{
                              background: "rgba(245, 158, 11, 0.14)",
                              color: "var(--status-warn-text)",
                            }}
                          >
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{t("autoStartDisabledByOsWarn")}</span>
                          </div>
                        )}
                        {autoStartStatus?.is_dev_build && (
                          <div
                            className="mx-2 rounded-lg px-2.5 py-1.5 text-[11px]"
                            style={{
                              background: "var(--bg-sidebar)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {t("autoStartDevNote")}
                          </div>
                        )}
                        {autoStartError && (
                          <div
                            className="mx-2 rounded-lg px-2.5 py-1.5 text-[11.5px]"
                            style={{
                              background: "var(--danger-bg)",
                              color: "var(--danger-text)",
                            }}
                          >
                            {autoStartError}
                          </div>
                        )}
                        <div
                          className="border-t"
                          style={{ borderColor: "var(--border-subtle)" }}
                        />
                      </>
                    )}
                    <ToggleRow
                      icon={<ArrowDownToLine className="h-4 w-4" />}
                      label={t("closeToTrayLabel")}
                      desc={t("closeToTrayDesc")}
                      checked={closeToTray}
                      onChange={onCloseToTrayChange}
                    />
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5"
                      style={{ borderColor: "var(--border-subtle)" }}
                    >
                      <div>
                        <div className="text-[13.5px] font-medium">
                          {t("appVersionTitle", { version: appVersion || "0.6.1" })}
                        </div>
                        <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {availableUpdate
                            ? t("appUpdateReady", { version: availableUpdate.version })
                            : t("appUpdateCheckDesc")}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => requestSubTabChange("system", "history")}
                          className="hover-menu inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <History className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                          <span>{t("versionHistoryOpenBtn")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenUpdateModal();
                          }}
                          className="tf-btn rounded-lg px-3 py-1.5 text-xs font-semibold"
                        >
                          {availableUpdate ? t("updateNowBtn") : t("checkBtn")}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
                  )}

                  {getSubTab("system") === "history" && (
                    <VersionHistoryPanel currentVersion={appVersion || "0.6.1"} />
                  )}

                  {getSubTab("system") === "diagnostics" && (
                    <ErrorDiagnosticsCard standalone appVersion={appVersion || "0.6.1"} />
                  )}

                  {getSubTab("system") === "webapps" && (

              <section data-setting-id="webapps-hub" className="space-y-3">
                <h4
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("webappSectionHeading")}
                </h4>
                <div className="rounded-xl p-2" style={{ background: "var(--bg-surface)" }}>
                  <ToggleRow
                    icon={<Globe className="h-4 w-4" />}
                    label={t("webappEnableLabel")}
                    desc={t("webappEnableDesc")}
                    checked={webAppsCfg.enabled}
                    onChange={(enabled) => onWebAppsCfgChange({ ...webAppsCfg, enabled })}
                  />
                </div>

                <div
                  className="space-y-2.5 rounded-xl p-3.5"
                  style={{ background: "var(--bg-surface)" }}
                >
                  <div className="text-xs font-semibold">
                    {waEditingId ? t("webappEditTitle") : t("webappAddTitle")}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      value={waName}
                      onChange={(e) => {
                        setWaName(e.target.value);
                        if (waError) setWaError(null);
                      }}
                      placeholder={t("webappNamePlaceholder")}
                      className="rounded-lg px-3 py-1.5 text-xs outline-none"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                    <input
                      value={waUrl}
                      onChange={(e) => {
                        setWaUrl(e.target.value);
                        if (waError) setWaError(null);
                      }}
                      placeholder={t("webappUrlPlaceholder")}
                      className="rounded-lg px-3 py-1.5 text-xs outline-none"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      {WEBAPP_ICON_OPTIONS.map((opt) => {
                        const Icon = opt.icon;
                        const picked = waIcon === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.label}
                            onClick={() => setWaIcon(opt.id)}
                            className="rounded-lg p-1.5 transition"
                            style={{
                              background: picked ? "var(--bg-active)" : "var(--bg-sidebar)",
                              color: picked ? "var(--text-on-active)" : "var(--text-secondary)",
                            }}
                          >
                            <Icon className="h-3.5 w-3.5" />
                          </button>
                        );
                      })}
                    </div>
                    <select
                      value={waMode}
                      onChange={(e) =>
                        setWaMode(e.target.value === "external" ? "external" : "embedded")
                      }
                      className="rounded-lg px-2.5 py-1.5 text-xs outline-none"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <option value="embedded">{t("webappModeEmbedded")}</option>
                      <option value="external">{t("webappModeExternal")}</option>
                    </select>
                  </div>
                  {waError && (
                    <div
                      className="rounded-lg px-3 py-1.5 text-xs"
                      style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                    >
                      {waError}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const cleanName = waName.trim();
                        const normUrl = normalizeWebUrl(waUrl);
                        if (!cleanName) {
                          setWaError(t("webappErrNoName"));
                          return;
                        }
                        if (!normUrl) {
                          setWaError(t("webappErrBadUrl"));
                          return;
                        }
                        if (waEditingId) {
                          onWebAppsCfgChange({
                            ...webAppsCfg,
                            items: webAppsCfg.items.map((it) =>
                              it.id === waEditingId
                                ? { ...it, name: cleanName, url: normUrl, icon: waIcon, openMode: waMode }
                                : it,
                            ),
                          });
                          setWaEditingId(null);
                        } else {
                          const nextItem: WebAppItem = {
                            id: `wa-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                            name: cleanName,
                            url: normUrl,
                            icon: waIcon,
                            openMode: waMode,
                          };
                          onWebAppsCfgChange({
                            ...webAppsCfg,
                            enabled: true,
                            items: [...webAppsCfg.items, nextItem],
                          });
                        }
                        setWaName("");
                        setWaUrl("");
                        setWaIcon("globe");
                        setWaMode("embedded");
                        setWaError(null);
                      }}
                      className="tf-btn inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{waEditingId ? t("webappBtnUpdate") : t("webappBtnAdd")}</span>
                    </button>
                    {waEditingId && (
                      <button
                        type="button"
                        onClick={() => {
                          setWaEditingId(null);
                          setWaName("");
                          setWaUrl("");
                          setWaIcon("globe");
                          setWaMode("embedded");
                          setWaError(null);
                        }}
                        className="rounded-lg px-3 py-1.5 text-xs font-medium opacity-80 hover:opacity-100"
                        style={{ background: "var(--bg-sidebar)" }}
                      >
                        {t("cancel")}
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  {webAppsCfg.items.length === 0 ? (
                    <div
                      className="rounded-xl p-4 text-center text-xs"
                      style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                    >
                      {t("webappEmpty")}
                    </div>
                  ) : (
                    webAppsCfg.items.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl px-3 py-2"
                        style={{ background: "var(--bg-surface)" }}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span style={{ color: "var(--accent)" }}>
                            {renderWebAppIcon(item.icon, "h-4 w-4")}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-semibold">{item.name}</div>
                            <div
                              className="truncate text-[11px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {extractWebAppDomain(item.url)} ·{" "}
                              {item.openMode === "external"
                                ? t("webappModeExternalShort")
                                : t("webappModeEmbeddedShort")}
                            </div>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {confirmAction?.kind === "delete_webapp" &&
                          confirmAction.id === item.id ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmAction(null);
                                  onWebAppsCfgChange({
                                    ...webAppsCfg,
                                    items: webAppsCfg.items.filter((x) => x.id !== item.id),
                                  });
                                  if (waEditingId === item.id) {
                                    setWaEditingId(null);
                                    setWaName("");
                                    setWaUrl("");
                                  }
                                }}
                                className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500"
                              >
                                {t("webappAccountsConfirmDelete")}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmAction(null)}
                                title={t("cancel")}
                                className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                                style={{
                                  background: "var(--bg-sidebar)",
                                  color: "var(--text-primary)",
                                }}
                              >
                                {t("cancel")}
                              </button>
                            </>
                          ) : (
                            <>
                              {onOpenWebApp && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose();
                                    onOpenWebApp(item);
                                  }}
                                  title={t("webappOpenNowTitle")}
                                  className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                                  style={{ background: "var(--bg-sidebar)", color: "var(--accent)" }}
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmAction(null);
                                  setWaEditingId(item.id);
                                  setWaName(item.name);
                                  setWaUrl(item.url);
                                  setWaIcon(item.icon);
                                  setWaMode(item.openMode);
                                  setWaError(null);
                                }}
                                className="hover-menu rounded-lg px-2 py-1 text-[11px] font-medium"
                                style={{ background: "var(--bg-sidebar)" }}
                              >
                                {t("edit")}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({ kind: "delete_webapp", id: item.id })
                                }
                                title={t("delete")}
                                aria-label={t("delete")}
                                className="hover-menu rounded-lg p-1.5"
                                style={{ color: "var(--danger-text)" }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
                  )}

                  {getSubTab("system") === "network" && (

              <div ref={relaySectionRef} data-setting-id="network-relay" className="space-y-2.5">
                <h4
                  className="text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("networkHeading")}
                </h4>
                <div className="space-y-3 rounded-xl p-3" style={{ background: "var(--bg-surface)" }}>
                  <ToggleRow
                    icon={<Network className="h-4 w-4" />}
                    label={t("relayEnableLabel")}
                    desc={t("relayEnableDesc")}
                    checked={relayEnabled}
                    onChange={(v) => {
                      setRelayEnabled(v);
                      setRelayFeedback(null);
                    }}
                  />

                  <div className="space-y-2.5 border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
                    <div>
                      <div className="mb-1 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                        {t("relayProtocolLabel")}
                      </div>
                      <div
                        className="grid grid-cols-2 gap-1 rounded-xl p-1"
                        style={{ background: "var(--bg-sidebar)" }}
                      >
                        {(
                          [
                            { id: "socks5", label: t("relaySocks5Label") },
                            { id: "http", label: t("relayHttpLabel") },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setRelayMode(opt.id)}
                            className="rounded-lg py-1.5 text-xs font-medium transition"
                            style={{
                              background: relayMode === opt.id ? "var(--accent)" : "transparent",
                              color:
                                relayMode === opt.id
                                  ? "var(--text-on-accent)"
                                  : "var(--text-secondary)",
                            }}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2">
                        <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                          {t("relayHostLabel")}
                        </label>
                        <input
                          value={relayHost}
                          onChange={(e) => setRelayHost(e.target.value)}
                          placeholder="10.7.12.233"
                          className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                          {t("relayPortLabel")}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={relayPort}
                          onChange={(e) => setRelayPort(e.target.value)}
                          placeholder="1088"
                          className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                          {t("relayUserLabel")}
                        </label>
                        <input
                          value={relayUser}
                          onChange={(e) => setRelayUser(e.target.value)}
                          placeholder="teza"
                          className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        />
                      </div>
                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                            {t("relayPasswordLabel")}
                          </label>
                          {relayCfg?.has_password && !clearRelayPw && (
                            <button
                              type="button"
                              onClick={() => {
                                setClearRelayPw(true);
                                setRelayPassword("");
                              }}
                              className="text-[11px] underline hover:opacity-80"
                              style={{ color: "var(--danger-text)" }}
                            >
                              {t("relayClearPwBtn")}
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          value={relayPassword}
                          onChange={(e) => {
                            setRelayPassword(e.target.value);
                            if (e.target.value) setClearRelayPw(false);
                          }}
                          placeholder={
                            relayCfg?.has_password && !clearRelayPw
                              ? t("relayPwSavedPlaceholder")
                              : t("relayPwPlaceholder")
                          }
                          className="w-full rounded-lg px-2.5 py-1.5 text-[13.5px] outline-none"
                          style={{
                            background: "var(--bg-sidebar)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        />
                      </div>
                    </div>

                    <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5 text-[13px]">
                      <span style={{ color: "var(--text-secondary)" }}>
                        {t("relayRouteMediaLabel")}
                      </span>
                      <input
                        type="checkbox"
                        checked={routeMedia}
                        onChange={(e) => setRouteMedia(e.target.checked)}
                        className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
                      />
                    </label>

                    {relayFeedback && (
                      <div
                        className="flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
                        style={{
                          background: relayFeedback.ok ? "rgba(16,185,129,0.12)" : "var(--danger-bg)",
                          color: relayFeedback.ok ? "var(--status-success-text)" : "var(--danger-text)",
                        }}
                      >
                        {relayFeedback.ok && <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                        <span>{relayFeedback.text}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={relayTesting || relaySaving || !relayHost.trim()}
                        onClick={() => void handleTestRelay()}
                        className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                        style={{
                          background: "var(--bg-sidebar)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {relayTesting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        <span>{t("relayTestBtn")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={relaySaving || relayTesting}
                        onClick={() => void handleSaveRelay()}
                        className="tf-btn flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                      >
                        {relaySaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>{t("relaySaveBtn")}</span>
                      </button>
                    </div>
                  </div>
                </div>
                <P2pRelaySettingsSection />
              </div>
                  )}

                  {getSubTab("system") === "local-api" && (

              <div data-setting-id="local-api-server">
              <Suspense
                fallback={
                  <div
                    className="flex items-center justify-center gap-2 rounded-xl p-6 text-xs"
                    style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                  >
                    <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
                    <span>{t("loadingPanelLabel")}</span>
                  </div>
                }
              >
                <LocalApiPanel
                  config={localApiConfig}
                  status={localApiStatus}
                  clients={localApiClients}
                  auditLogs={localApiAuditLogs}
                  threads={threads}
                  loading={localApiLoading}
                  unauthenticated={!authed}
                  auditLimit={localApiAuditLimit}
                  onAuditLimitChange={async (nextLimit) => {
                    localApiAuditLimitRef.current = nextLimit;
                    setLocalApiAuditLimit(nextLimit);
                    const logs = await bridge.localApiListAuditLogs(nextLimit);
                    if (mountedRef.current) setLocalApiAuditLogs(logs);
                  }}
                  onHasUnsavedSecretChange={(hasSecret) => {
                    localApiHasUnsavedSecretRef.current = hasSecret;
                  }}
                  onDirtyChange={(dirty) => {
                    localApiDirtyRef.current = dirty;
                  }}
                  onKillSwitch={async () => {
                    const st = await bridge.localApiKillSwitch();
                    if (mountedRef.current) {
                      setLocalApiStatus(st);
                      setLocalApiConfig((prev) => (prev ? { ...prev, enabled: false } : prev));
                    }
                    return st;
                  }}
                  onSaveConfig={async (nextCfg) => {
                    try {
                      const st = await bridge.localApiUpdateConfig(nextCfg);
                      if (mountedRef.current) {
                        setLocalApiConfig(nextCfg);
                        setLocalApiStatus(st);
                      }
                      return st;
                    } catch (err) {
                      void bridge
                        .localApiGetStatus()
                        .then((st) => {
                          if (mountedRef.current) setLocalApiStatus(st);
                        })
                        .catch(() => undefined);
                      throw err;
                    }
                  }}
                  onCreateClient={async (input) => {
                    const created = await bridge.localApiCreateClient(input);
                    setLocalApiClients((prev) => [created.client, ...prev]);
                    void bridge
                      .localApiGetStatus()
                      .then((st) => {
                        if (mountedRef.current) setLocalApiStatus(st);
                      })
                      .catch(() => undefined);
                    return created;
                  }}
                  onUpdateClient={async (id, input) => {
                    const updated = await bridge.localApiUpdateClient(id, input);
                    if (updated) {
                      setLocalApiClients((prev) =>
                        prev.map((c) => (c.id === id ? updated : c)),
                      );
                    }
                    void bridge
                      .localApiGetStatus()
                      .then((st) => {
                        if (mountedRef.current) setLocalApiStatus(st);
                      })
                      .catch(() => undefined);
                    return updated ?? undefined;
                  }}
                  onDeleteClient={async (id) => {
                    await bridge.localApiDeleteClient(id);
                    setLocalApiClients((prev) => prev.filter((c) => c.id !== id));
                    void bridge
                      .localApiGetStatus()
                      .then((st) => {
                        if (mountedRef.current) setLocalApiStatus(st);
                      })
                      .catch(() => undefined);
                  }}
                  onRefreshAudit={async () => {
                    const [logs, st, clients] = await Promise.all([
                      bridge.localApiListAuditLogs(localApiAuditLimitRef.current),
                      bridge.localApiGetStatus(),
                      authed ? bridge.localApiListClients() : Promise.resolve([] as ApiClientDto[]),
                    ]);
                    if (mountedRef.current) {
                      setLocalApiAuditLogs(logs);
                      setLocalApiStatus(st);
                      setLocalApiClients(clients);
                    }
                  }}
                  onClearAudit={async () => {
                    await bridge.localApiClearAuditLogs();
                    setLocalApiAuditLogs([]);
                  }}
                />
              </Suspense>
              </div>
                  )}
                </div>
              </>
            )}

            {activeTab === "shortcuts" && (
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
