import type {
    AccountProfile,
    AiConfigDto,
    AiInstallAntigravityResponseDto, AntigravityInstallProgressDto,
    AntigravityProbeDto, AppUpdateInfo, BuiltInRailFolderId, CallDevicesDto, ChatFolderDto,
    ConnectionStatus, LocalMediaRelinkProgressDto, NotificationPrefs, PasscodeConfig,
    PhoneSyncStatusDto,
    RailDisplayMode,
    RelayConfigSummary, ThreadDto,
    TranslateConfigSummary,
    TtsConfigDto
} from "../../types";
import { type ThemePickerProps } from "../../components/ThemePicker";
import type {
    BlockedStickerDisplayMode,
    BlockedStickersConfig,
} from "../../utils/blockedStickers";
import {
    type RecalledMessageDisplayMode
} from "../../utils/recalledDisplay";
import {
    type WebAppItem, type WebAppsConfig
} from "../../utils/webApps";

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

export type ConfirmAction =
  | { kind: "clear_media_cache" }
  | { kind: "clear_thread_cache"; threadId: string }
  | { kind: "clear_blocked_stickers" }
  | { kind: "delete_webapp"; id: string }
  | null;
