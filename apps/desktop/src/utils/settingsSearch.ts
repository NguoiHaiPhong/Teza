import type { TranslationKey } from "../i18n/vi.ts";
import { foldVietnameseText } from "./mentions.ts";
import { matchesSearchQuery } from "./searchNormalize.ts";

export type SettingsSearchTabId =
  | "notifications"
  | "appearance"
  | "folders"
  | "shortcuts"
  | "webapps"
  | "calls"
  | "translate"
  | "ai"
  | "local-api"
  | "storage"
  | "sync-backup"
  | "network"
  | "account"
  | "zalo-privacy"
  | "security"
  | "system";

export interface SettingsSearchEntry {
  id: string;
  tab: SettingsSearchTabId;
  tabLabelKey: TranslationKey;
  titleKey: TranslationKey;
  descKey?: TranslationKey;
  keywords: string[];
}

export interface SettingsSearchMatch {
  entry: SettingsSearchEntry;
  title: string;
  tabLabel: string;
  desc: string;
  score: number;
}

export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  {
    id: "notify-general",
    tab: "notifications",
    tabLabelKey: "tabNotifications",
    titleKey: "notifyGeneralHeading",
    descKey: "notifyEnableDesc",
    keywords: [
      "notification",
      "thong bao",
      "popup",
      "toast",
      "sound",
      "am thanh",
      "buzz",
      "rung",
      "shake",
      "알림",
      "소리",
    ],
  },
  {
    id: "notify-rules",
    tab: "notifications",
    tabLabelKey: "tabNotifications",
    titleKey: "notifyRulesHeading",
    descKey: "notifyMentionLabel",
    keywords: [
      "mention",
      "nhac ten",
      "group",
      "nhom",
      "direct",
      "ca nhan",
      "quy tac",
      "rules",
      "멘션",
    ],
  },
  {
    id: "notify-position",
    tab: "notifications",
    tabLabelKey: "tabNotifications",
    titleKey: "notifyPosHeading",
    descKey: "notifyDurationLabel",
    keywords: [
      "position",
      "vi tri",
      "corner",
      "goc man hinh",
      "duration",
      "thoi gian",
      "popup",
      "위치",
    ],
  },
  {
    id: "notify-privacy",
    tab: "notifications",
    tabLabelKey: "tabNotifications",
    titleKey: "notifyPrivacyHeading",
    keywords: [
      "privacy",
      "rieng tu",
      "hide content",
      "an noi dung",
      "preview",
      "xem truoc",
      "개인정보",
    ],
  },
  {
    id: "notify-badge",
    tab: "notifications",
    tabLabelKey: "tabNotifications",
    titleKey: "notifyBadgeHeading",
    keywords: ["badge", "bo dem", "unread", "chua doc", "title", "tieu de", "배지"],
  },

  {
    id: "appearance-language",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "uiLanguageHeading",
    keywords: [
      "language",
      "ngon ngu",
      "tieng viet",
      "english",
      "korean",
      "tieng han",
      "i18n",
      "언어",
      "한국어",
    ],
  },
  {
    id: "appearance-theme",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "themeHeading",
    keywords: [
      "theme",
      "chu de",
      "mau sac",
      "dark",
      "light",
      "sang",
      "toi",
      "obsidian gold",
      "obsidian vang kim",
      "gold",
      "vang kim",
      "night blue",
      "xanh than",
      "blue slate",
      "블루 슬레이트",
      "테마",
      "다크",
      "라이트",
    ],
  },
  {
    id: "appearance-font-density",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "fontSizeHeading",
    descKey: "densityHeading",
    keywords: [
      "font",
      "co chu",
      "size",
      "density",
      "mat do",
      "compact",
      "comfortable",
      "thoang",
      "gon",
      "글꼴",
      "밀도",
    ],
  },
  {
    id: "appearance-media-viewer",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "appearanceMediaViewerLabel",
    descKey: "appearanceMediaViewerDesc",
    keywords: [
      "image",
      "photo",
      "video",
      "media viewer",
      "lightbox",
      "separate window",
      "popout",
      "cua so rieng",
      "xem anh",
      "anh",
      "ghim",
      "always on top",
      "사진",
      "별도 창",
    ],
  },
  {
    id: "appearance-composer",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "effectsComposerHeading",
    descKey: "sendOnEnterLabel",
    keywords: [
      "enter",
      "ctrl+enter",
      "send",
      "gui tin",
      "composer",
      "soan thao",
      "emoji",
      "retro",
      "sticker suggest",
      "goi y nhan dan",
      "fx",
      "hieu ung",
      "엔터",
      "이모지",
    ],
  },
  {
    id: "appearance-blocked-stickers",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "blockedStickersSectionTitle",
    descKey: "blockedStickersSectionDesc",
    keywords: [
      "sticker",
      "nhan dan",
      "block",
      "chan",
      "hide",
      "collapse",
      "스티커",
      "차단",
    ],
  },

  {
    id: "folders-manage",
    tab: "folders",
    tabLabelKey: "tabFolders",
    titleKey: "foldersSectionHeading",
    keywords: ["folder", "thu muc", "phan loai", "tag", "the", "the hoi thoai", "label", "폴더", "태그"],
  },
  {
    id: "folders-rail-display",
    tab: "folders",
    tabLabelKey: "tabFolders",
    titleKey: "railDisplayHeading",
    descKey: "builtInFoldersHeading",
    keywords: [
      "rail",
      "sidebar",
      "thanh ben",
      "icon",
      "text",
      "mac dinh",
      "built-in",
      "사이드바",
    ],
  },

  {
    id: "webapps-hub",
    tab: "webapps",
    tabLabelKey: "tabWebApps",
    titleKey: "webappSectionHeading",
    descKey: "webappEnableLabel",
    keywords: [
      "miniapp",
      "mini app",
      "mini apps",
      "webapp",
      "web app",
      "browser",
      "trinh duyet",
      "autofill",
      "tu dong dien",
      "password",
      "mat khau",
      "gmail",
      "calendar",
      "미니 앱",
      "웹앱",
    ],
  },

  {
    id: "calls-audio",
    tab: "calls",
    tabLabelKey: "tabCalls",
    titleKey: "callAudioSettingsHeading",
    keywords: [
      "call",
      "cuoc goi",
      "voice",
      "video",
      "mic",
      "microphone",
      "speaker",
      "loa",
      "camera",
      "audio",
      "am thanh",
      "통화",
      "마이크",
      "스피커",
    ],
  },

  {
    id: "translate-config",
    tab: "translate",
    tabLabelKey: "tabTranslate",
    titleKey: "translateConfigHeading",
    keywords: [
      "translate",
      "dich",
      "dich thuat",
      "deepl",
      "auto translate",
      "tu dong dich",
      "api key",
      "번역",
    ],
  },

  {
    id: "ai-assistant",
    tab: "ai",
    tabLabelKey: "tabAiAssistant",
    titleKey: "tabAiAssistant",
    keywords: [
      "ai",
      "tro ly",
      "assistant",
      "zeroclaw",
      "groq",
      "openrouter",
      "grok",
      "xai",
      "model",
      "mcp",
      "obsidian",
      "vault",
      "powershell",
      "permission",
      "quyen",
      "allowed root",
      "thu muc cho phep",
      "safe tools",
      "summarize",
      "tom tat",
      "인공지능",
      "비서",
    ],
  },

  {
    id: "local-api-server",
    tab: "local-api",
    tabLabelKey: "tabLocalApi",
    titleKey: "tabLocalApi",
    keywords: [
      "local api",
      "rest",
      "http",
      "token",
      "bearer",
      "automation",
      "tu dong hoa",
      "webhook",
      "bot",
      "port",
      "cong",
      "127.0.0.1",
      "audit",
      "로컬 API",
    ],
  },

  {
    id: "storage-vault",
    tab: "storage",
    tabLabelKey: "settingsTabStorage",
    titleKey: "storageHeading",
    descKey: "storageVaultFolderLabel",
    keywords: [
      "storage",
      "luu tru",
      "media",
      "vault",
      "cache",
      "bo nho dem",
      "quota",
      "lru",
      "encrypt",
      "ma hoa",
      "dpapi",
      "auto cache",
      "저장소",
      "캐시",
    ],
  },
  {
    id: "storage-keep-recalled",
    tab: "storage",
    tabLabelKey: "settingsTabStorage",
    titleKey: "storageKeepRecalledHeading",
    descKey: "storageKeepRecalledTitle",
    keywords: [
      "recall",
      "thu hoi",
      "anti-recall",
      "chong thu hoi",
      "deleted",
      "giu tin",
      "an tin nhan",
      "hide recalled",
      "che noi dung",
      "chia se man hinh",
      "회수",
      "숨기기",
    ],
  },
  {
    id: "storage-by-thread",
    tab: "storage",
    tabLabelKey: "settingsTabStorage",
    titleKey: "storageByThreadHeading",
    descKey: "storageByThreadDesc",
    keywords: [
      "storage by thread",
      "dung luong theo hoi thoai",
      "don cache",
      "clear cache",
      "conversation storage",
      "대화별 용량",
    ],
  },
  {
    id: "storage-gdrive",
    tab: "sync-backup",
    tabLabelKey: "tabSyncBackup",
    titleKey: "storageCloudSectionTitle",
    descKey: "storageCloudReadyHint",
    keywords: [
      "google drive",
      "gdrive",
      "cloud",
      "sync",
      "dong bo",
      "backup",
      "sao luu",
      "e2ee",
      "oauth",
      "passphrase",
      "클라우드",
      "동기화",
    ],
  },
  {
    id: "storage-phone-sync",
    tab: "sync-backup",
    tabLabelKey: "tabSyncBackup",
    titleKey: "phoneSyncSectionHeading",
    descKey: "phoneSyncDesc",
    keywords: [
      "phone sync",
      "sync2",
      "transfer_sync2",
      "adb",
      "android",
      "usb",
      "dong bo anh",
      "dien thoai",
      "dong bo lich su",
      "lich su cu",
      "old history",
      "zalodownloads",
      "zalo received files",
      "relink",
      "khop anh",
      "khop tep",
      "media cu",
      "휴대폰 동기화",
      "이전 기록",
    ],
  },
  {
    id: "storage-local-backup",
    tab: "sync-backup",
    tabLabelKey: "tabSyncBackup",
    titleKey: "storageLocalBackupHeading",
    descKey: "storageLocalBackupDesc",
    keywords: [
      "tezabak",
      ".tezabak",
      "local backup",
      "sao luu cuc bo",
      "khoi phuc",
      "restore",
      "export",
      "import",
      "xuat lich su",
      "nhap lich su",
      "history",
      "lich su",
      "encrypted",
      "ma hoa",
      "aes-256-gcm",
      "pbkdf2",
      "offline",
      "ngoai tuyen",
      "로컬 백업",
      "복원",
      "내보내기",
      "가져오기",
    ],
  },

  {
    id: "network-relay",
    tab: "network",
    tabLabelKey: "tabNetwork",
    titleKey: "networkHeading",
    descKey: "relayEnableLabel",
    keywords: [
      "network",
      "mang",
      "relay",
      "proxy",
      "socks5",
      "http connect",
      "lan",
      "noi bo",
      "port",
      "host",
      "프록시",
      "네트워크",
    ],
  },

  {
    id: "account-current",
    tab: "account",
    tabLabelKey: "tabAccount",
    titleKey: "accountHeading",
    keywords: [
      "account",
      "tai khoan",
      "profile",
      "ho so",
      "logout",
      "dang xuat",
      "uid",
      "계정",
      "로그아웃",
    ],
  },
  {
    id: "appearance-quick-messages",
    tab: "appearance",
    tabLabelKey: "tabAppearance",
    titleKey: "qmSettingsHeading",
    descKey: "qmSettingsDesc",
    keywords: [
      "quick message",
      "quick messages",
      "tin nhan nhanh",
      "shortcut",
      "phim tat",
      "slash",
      "template",
      "mau tin nhan",
      "빠른 메시지",
    ],
  },

  {
    id: "typing-send",
    tab: "zalo-privacy",
    tabLabelKey: "tabZaloPrivacy",
    titleKey: "sendTypingLabel",
    descKey: "sendTypingDesc",
    keywords: ["typing", "send", "đang soạn tin", "dang soan tin", "đang nhập", "입력 중"],
  },
  {
    id: "typing-show",
    tab: "zalo-privacy",
    tabLabelKey: "tabZaloPrivacy",
    titleKey: "showTypingLabel",
    descKey: "showTypingDesc",
    keywords: ["typing", "show", "đang soạn tin", "dang soan tin", "đang nhập", "입력 중"],
  },
  {
    id: "teza-presence-share",
    tab: "zalo-privacy",
    tabLabelKey: "tabZaloPrivacy",
    titleKey: "tezaPresenceShareLabel",
    descKey: "tezaPresenceShareDesc",
    keywords: [
      "teza",
      "presence",
      "lan",
      "detect",
      "badge",
      "ai dang dung teza",
      "hien thi teza",
      "mạng lan",
      "mang lan",
      "client id",
      "감지",
    ],
  },
  {
    id: "zalo-privacy-settings",
    tab: "zalo-privacy",
    tabLabelKey: "tabZaloPrivacy",
    titleKey: "zaloPrivacyHeading",
    descKey: "zaloPrivacySyncBanner",
    keywords: [
      "zalo privacy",
      "quyen rieng tu",
      "birthday",
      "ngay sinh",
      "online status",
      "trang thai truy cap",
      "seen",
      "da xem",
      "stranger",
      "nguoi la",
      "call",
      "cuoc goi",
      "qr",
      "phone",
      "so dien thoai",
      "recommend",
      "goi y ket ban",
      "개인정보",
    ],
  },

  {
    id: "system-passcode",
    tab: "security",
    tabLabelKey: "tabSecurity",
    titleKey: "passcodeHeading",
    keywords: [
      "passcode",
      "pin",
      "lock",
      "khoa ung dung",
      "auto lock",
      "tu dong khoa",
      "ctrl+l",
      "security",
      "bao mat",
      "비밀번호",
      "잠금",
    ],
  },
  {
    id: "system-hidden-chat-pin",
    tab: "security",
    tabLabelKey: "tabSecurity",
    titleKey: "hiddenChatPinHeading",
    descKey: "hiddenChatPinDesc",
    keywords: [
      "hidden",
      "hide chat",
      "an tro chuyen",
      "tro chuyen an",
      "pin",
      "4 so",
      "mat khau",
      "secret",
      "bi mat",
      "숨긴 채팅",
      "비밀번호",
    ],
  },
  {
    id: "storage-auto-download",
    tab: "storage",
    tabLabelKey: "settingsTabStorage",
    titleKey: "storageAutoDownloadSectionTitle",
    descKey: "storageAutoDownloadDesc",
    keywords: [
      "auto download",
      "tu dong tai",
      "tai file",
      "20mb",
      "20 mb",
      "received files",
      "downloads",
      "file",
      "tep dinh kem",
      "자동 다운로드",
    ],
  },
  {
    id: "system-tray-update",
    tab: "system",
    tabLabelKey: "tabSystem",
    titleKey: "systemTrayHeading",
    descKey: "autoStartLabel",
    keywords: [
      "autostart",
      "auto start",
      "startup",
      "windows",
      "khoi dong cung windows",
      "tu dong khoi dong",
      "launch at login",
      "tray",
      "khay he thong",
      "minimize",
      "thu nho",
      "update",
      "cap nhat",
      "version",
      "phien ban",
      "자동 실행",
      "업데이트",
      "트레이",
    ],
  },
  {
    id: "system-changelog",
    tab: "system",
    tabLabelKey: "tabSystem",
    titleKey: "versionHistoryHeading",
    descKey: "versionHistoryDesc",
    keywords: [
      "changelog",
      "release notes",
      "version history",
      "whats new",
      "what's new",
      "lich su phien ban",
      "mo ta phien ban",
      "tinh nang moi",
      "co gi moi",
      "phat hanh",
      "버전 기록",
      "변경 내역",
      "새 기능",
    ],
  },
  {
    id: "system-diagnostics",
    tab: "system",
    tabLabelKey: "tabSystem",
    titleKey: "diagErrorLogTitle",
    descKey: "diagErrorLogEnableLabel",
    keywords: [
      "log",
      "error",
      "bug",
      "crash",
      "diagnostics",
      "tester",
      "github",
      "nhat ky loi",
      "bao loi",
      "ghi log",
      "오류 로그",
      "버그",
      "테스터",
    ],
  },
  {
    id: "system-shortcuts",
    tab: "shortcuts",
    tabLabelKey: "tabShortcuts",
    titleKey: "shortcutsHeading",
    keywords: [
      "shortcut",
      "hotkey",
      "phim tat",
      "keyboard",
      "ban phim",
      "ctrl+k",
      "ctrl+f",
      "ctrl+shift+s",
      "ctrl+alt+d",
      "screenshot",
      "chup man hinh",
      "단축키",
    ],
  },
];

export function searchSettingsEntries(
  query: string,
  t: (key: TranslationKey) => string,
  limit = 10,
): SettingsSearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const foldedQuery = foldVietnameseText(trimmed).toLowerCase();

  const matches: SettingsSearchMatch[] = [];
  for (const entry of SETTINGS_SEARCH_INDEX) {
    const title = t(entry.titleKey);
    const tabLabel = t(entry.tabLabelKey);
    const desc = entry.descKey ? t(entry.descKey) : "";
    const keywordText = entry.keywords.join(" ");

    const titleHit = matchesSearchQuery(title, trimmed);
    const tabHit = matchesSearchQuery(tabLabel, trimmed);
    const descHit = desc ? matchesSearchQuery(desc, trimmed) : false;
    const kwHit = matchesSearchQuery(keywordText, trimmed);

    if (!titleHit && !tabHit && !descHit && !kwHit) continue;

    let score = 0;
    const foldedTitle = foldVietnameseText(title).toLowerCase();
    if (foldedTitle === foldedQuery) {
      score += 120;
    } else if (foldedTitle.startsWith(foldedQuery)) {
      score += 90;
    } else if (titleHit) {
      score += 65;
    }
    if (tabHit) score += 40;
    if (descHit) score += 25;
    if (kwHit) {
      const exactKw = entry.keywords.some(
        (k) => foldVietnameseText(k).toLowerCase() === foldedQuery,
      );
      const prefixKw =
        !exactKw &&
        entry.keywords.some((k) =>
          foldVietnameseText(k).toLowerCase().startsWith(foldedQuery),
        );
      score += exactKw ? 60 : prefixKw ? 45 : 20;
    }

    matches.push({ entry, title, tabLabel, desc, score });
  }

  matches.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return matches.slice(0, limit);
}
