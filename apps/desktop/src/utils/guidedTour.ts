import type { UiLanguage } from "../i18n/types.ts";
import { foldVietnameseText } from "./mentions.ts";

export const GUIDED_TOUR_SEEN_KEY = "teza.guidedTour.v1.seen";
export const GUIDED_TOUR_COMPLETED_SCENES_KEY = "teza.guidedTour.v2.completedScenes";

export type TourSceneId =
  | "workspace"
  | "composer-bar"
  | "plus-menu"
  | "gif-klipy"
  | "msg-context"
  | "nav-drawer";

export type TourStage =
  | "none"
  | "nav-drawer"
  | "composer-actions"
  | "composer-gif"
  | "composer-screenshot"
  | "composer-attach"
  | "message-context";

export interface SimpleStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface LocalizedText {
  vi: string;
  en: string;
  ko: string;
}

export interface TourSpotDef {
  id: string;
  anchor: string;
  fallbackAnchors?: string[];
  label: LocalizedText;
  summary: LocalizedText;
  badgeTag?: string;
}

export interface TourSceneDef {
  id: TourSceneId;
  stage?: TourStage;
  title: LocalizedText;
  shortTitle: LocalizedText;
  subtitle: LocalizedText;
  spots: readonly TourSpotDef[];
  footerTip?: LocalizedText;
}

export type FeatureGuideCategoryId =
  | "messaging-ai"
  | "media-files"
  | "organize-privacy"
  | "shortcuts";

export type FeatureGuideActionId =
  | "open-ai-compose"
  | "open-meme-studio"
  | "open-scheduled"
  | "open-lan-share"
  | "open-phone-sync"
  | "open-media-hub"
  | "open-folders"
  | "open-ai-chat"
  | "open-quick-search"
  | "open-settings-shortcuts"
  | "open-settings-security"
  | "open-settings-ai"
  | "open-settings-sync"
  | "open-settings-appearance";

export interface FeatureGuideItem {
  id: string;
  category: FeatureGuideCategoryId;
  title: LocalizedText;
  desc: LocalizedText;
  shortcut?: string;
  spotlightAnchor?: string;
  spotlightStage?: TourStage;
  spotlightTip?: LocalizedText;
  actionId?: FeatureGuideActionId;
  actionLabel?: LocalizedText;
  keywords: string[];
}

export interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PopoverPlacement {
  left: number;
  top: number;
  placement: "right" | "left" | "bottom" | "top" | "center";
}

export function tourStepRequiresChatPane(anchor?: string, stage?: TourStage): boolean {
  if (stage && (stage.startsWith("composer-") || stage === "message-context")) {
    return true;
  }
  if (!anchor) return false;
  return (
    anchor.startsWith("composer-") ||
    anchor.startsWith("gif-") ||
    anchor === "chat-header-actions" ||
    anchor === "chat-timeline" ||
    anchor === "photo-bubble" ||
    anchor === "msg-context-menu" ||
    anchor === "msg-context-meme" ||
    anchor === "msg-context-reply" ||
    anchor === "msg-context-save-lib"
  );
}

export function tourSceneRequiresChatPane(scene: TourSceneDef): boolean {
  if (tourStepRequiresChatPane(undefined, scene.stage)) return true;
  return scene.spots.some((s) => tourStepRequiresChatPane(s.anchor, scene.stage));
}

function getDefaultStorage(): SimpleStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function hasSeenGuidedTour(storage?: SimpleStorage | null): boolean {
  const s = storage === undefined ? getDefaultStorage() : storage;
  if (!s) return true;
  try {
    return s.getItem(GUIDED_TOUR_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markGuidedTourSeen(storage?: SimpleStorage | null): void {
  const s = storage === undefined ? getDefaultStorage() : storage;
  if (!s) return;
  try {
    s.setItem(GUIDED_TOUR_SEEN_KEY, "1");
  } catch {
  }
}

export function resetGuidedTourSeen(storage?: SimpleStorage | null): void {
  const s = storage === undefined ? getDefaultStorage() : storage;
  if (!s) return;
  try {
    if (s.removeItem) s.removeItem(GUIDED_TOUR_SEEN_KEY);
    else s.setItem(GUIDED_TOUR_SEEN_KEY, "0");
  } catch {
  }
}

export function shouldAutoStartGuidedTour(opts: {
  authed: boolean;
  locked: boolean;
  isPopout?: boolean;
  hasBlockingOverlay: boolean;
  storage?: SimpleStorage | null;
}): boolean {
  if (!opts.authed || opts.locked || opts.isPopout || opts.hasBlockingOverlay) {
    return false;
  }
  return !hasSeenGuidedTour(opts.storage);
}

export const TOUR_SCENES: readonly TourSceneDef[] = [
  {
    id: "workspace",
    stage: "none",
    title: {
      vi: "Toàn cảnh không gian làm việc",
      en: "Workspace Overview",
      ko: "작업 공간 한눈에 보기",
    },
    shortTitle: {
      vi: "Tổng quan",
      en: "Overview",
      ko: "개요",
    },
    subtitle: {
      vi: "4 khu vực chính để chuyển hội thoại, tìm kiếm và điều khiển nhanh",
      en: "4 core areas for navigation, search, chat tools, and settings",
      ko: "탐색, 검색, 채팅 도구, 설정을 위한 4개 핵심 영역",
    },
    spots: [
      {
        id: "rail-main",
        anchor: "rail-main-nav",
        fallbackAnchors: ["app-rail"],
        label: { vi: "Thanh điều hướng trái", en: "Left rail", ko: "왼쪽 탐색 바" },
        summary: {
          vi: "Chuyển nhanh Ưu tiên, Cloud, Danh bạ, Teza AI và Mini Apps chia đôi màn hình.",
          en: "Switch Priority, Cloud, Contacts, Teza AI, and side-by-side Mini Apps.",
          ko: "우선, 클라우드, 연락처, Teza AI 및 분할 화면 미니 앱으로 빠르게 전환합니다.",
        },
        badgeTag: "Ctrl+1..9",
      },
      {
        id: "sidebar-tools",
        anchor: "sidebar-tools",
        label: { vi: "Tìm kiếm, Lưu trữ & Ẩn", en: "Search, Archive & Hidden", ko: "검색·보관·숨김" },
        summary: {
          vi: "Tìm tin/người tức thì, mở ngăn Lưu trữ & Trò chuyện ẩn PIN; chuột phải hội thoại để đặt Alias/thẻ.",
          en: "Instant search, Archived & PIN-hidden chats; right-click any thread for Alias, tags, or mute.",
          ko: "즉시 검색, 보관함·PIN 숨김 대화; 대화 우클릭으로 별명·태그·알림 음소거 설정.",
        },
        badgeTag: "Ctrl+K",
      },
      {
        id: "chat-header",
        anchor: "chat-header-actions",
        label: { vi: "Thanh công cụ đầu chat", en: "Chat header actions", ko: "채팅 상단 도구" },
        summary: {
          vi: "Gọi thoại/Video, Tóm tắt AI, Dịch hội thoại, mở cửa sổ rời (Pop-out ghim nổi) và xem Thông tin.",
          en: "Voice/Video calls, AI unread summary, chat translate, Pop-out always-on-top window, and Info.",
          ko: "음성/영상 통화, AI 요약, 대화 번역, 항상 위 팝아웃 창 및 채팅 정보를 엽니다.",
        },
        badgeTag: "Ctrl+F",
      },
      {
        id: "rail-bottom",
        anchor: "rail-bottom-tools",
        fallbackAnchors: ["rail-settings"],
        label: { vi: "Khóa, Hướng dẫn & Cài đặt", en: "Lock, Guide & Settings", ko: "잠금·가이드·설정" },
        summary: {
          vi: "Khóa ứng dụng bằng PIN, bấm biểu tượng la bàn mở lại Hướng dẫn và Cài đặt 11 mục có tìm không dấu.",
          en: "PIN-lock the app, reopen this Guide via the compass icon, or search 11 streamlined Settings tabs.",
          ko: "PIN 앱 잠금, 나침반 아이콘으로 가이드 다시 열기, 11개 설정 탭 즉시 검색.",
        },
        badgeTag: "Ctrl+L · F1",
      },
    ],
    footerTip: {
      vi: "Mẹo: Rê chuột vào từng dòng ①②③④ để soi sáng đúng khu vực trên màn hình.",
      en: "Tip: Hover any numbered line ①②③④ to highlight its exact area.",
      ko: "팁: 번호 항목 ①②③④에 마우스를 올리면 해당 영역이 강조됩니다.",
    },
  },
  {
    id: "composer-bar",
    stage: "none",
    title: {
      vi: "Thanh công cụ soạn tin",
      en: "Smart Composer Bar",
      ko: "스마트 입력 도구 모음",
    },
    shortTitle: {
      vi: "Soạn tin",
      en: "Composer",
      ko: "입력창",
    },
    subtitle: {
      vi: "Truyền tệp lớn, chụp màn hình ẩn Teza, dịch nháp và soạn văn bản đẹp",
      en: "Fast large-file transfer, hidden capture, draft translation, and rich editing",
      ko: "대용량 파일 전송, 숨김 캡처, 초안 번역, 서식 입력을 한 곳에서",
    },
    spots: [
      {
        id: "attach-lan",
        anchor: "composer-attach",
        label: { vi: "Đính kèm, Thư mục & LAN / P2P", en: "Files, Folders & LAN / P2P", ko: "파일·폴더 및 LAN / P2P" },
        summary: {
          vi: "Gửi tệp, gửi cả thư mục (tự nén .zip) hoặc truyền tệp/thư mục lớn qua LAN/Internet có mã PIN, tự nối tiếp khi đứt mạng.",
          en: "Send files, whole folders (auto-zipped), or PIN-protected LAN/P2P transfers for huge folders with auto-resume.",
          ko: "파일·폴더(.zip 자동 압축) 전송은 물론 PIN 보호 LAN/P2P로 대용량 폴더도 이어서 전송합니다.",
        },
      },
      {
        id: "screenshot",
        anchor: "composer-power",
        label: { vi: "Chụp màn hình ẩn Teza", en: "Hide-Teza screenshot", ko: "Teza 숨김 캡처" },
        summary: {
          vi: "Tự ẩn toàn bộ cửa sổ Teza khi chụp, hỗ trợ vẽ chú thích, làm mờ và ghim ảnh nổi trên màn hình.",
          en: "Cleanly hides all Teza windows, with annotations, blur mosaic, and floating pinned captures.",
          ko: "Teza 창을 완전히 숨긴 채 캡처하며 주석, 모자이크, 화면 고정을 지원합니다.",
        },
        badgeTag: "Ctrl+Shift+S",
      },
      {
        id: "draft-translate",
        anchor: "composer-translate",
        label: { vi: "Dịch nhanh trước khi gửi", en: "Draft translator", ko: "전송 전 빠른 번역" },
        summary: {
          vi: "Dịch bản nháp qua AI/DeepL theo giọng tự nhiên hoặc lịch sự, gửi song ngữ hoặc thay trực tiếp.",
          en: "Translate drafts via AI/DeepL in casual or polite tone, then send bilingual or replace text.",
          ko: "AI/DeepL로 초안을 자연스럽게/정중하게 번역해 이중 언어나 번역본으로 보냅니다.",
        },
        badgeTag: "Ctrl+Shift+T",
      },
      {
        id: "input-bar",
        anchor: "composer-input-bar",
        fallbackAnchors: ["composer-editor"],
        label: { vi: "Soạn thảo, GIF & BUZZ", en: "Editor, GIFs & BUZZ", ko: "입력창·GIF·BUZZ" },
        summary: {
          vi: "Hỗ trợ Markdown trực tiếp, dán bảng Excel giữ bố cục, gõ / gọi tin nhanh, mở Emoji/GIF & BUZZ 1 chạm.",
          en: "Live Markdown, clean Excel table paste, / quick replies, Emoji/GIF picker, and 1-tap BUZZ.",
          ko: "실시간 마크다운, Excel 표 붙여넣기, / 빠른 메시지, 이모지/GIF, 원클릭 BUZZ 지원.",
        },
      },
    ],
  },
  {
    id: "plus-menu",
    stage: "composer-actions",
    title: {
      vi: "Bên trong Menu + (Tiện ích nâng cao)",
      en: "Inside the + Power Menu",
      ko: "+ 확장 메뉴 내부 기능",
    },
    shortTitle: {
      vi: "Menu +",
      en: "+ Menu",
      ko: "+ 메뉴",
    },
    subtitle: {
      vi: "AI soạn tin & thiệp, hẹn giờ hàng loạt, VietQR, làm việc nhóm và ưu tiên",
      en: "AI composer & cards, batch schedules, VietQR, group tools, and priority",
      ko: "AI 작성·카드, 예약 발송, VietQR, 그룹 도구 및 우선순위",
    },
    spots: [
      {
        id: "plus-ai",
        anchor: "composer-menu-ai-compose",
        fallbackAnchors: ["composer-actions-menu"],
        label: { vi: "Soạn & Tạo thiệp AI", en: "AI Compose & Cards", ko: "AI 작성 및 카드" },
        summary: {
          vi: "Mô tả ngắn để AI viết câu đối, lời chúc sinh nhật, thông báo đẹp hoặc vẽ thiệp/GIF 5 phong cách.",
          en: "Describe your idea so AI writes styled messages, couplets, or animated cards in 5 art styles.",
          ko: "간단한 설명으로 서식 메시지나 5가지 스타일의 축하 카드/GIF를 바로 생성합니다.",
        },
      },
      {
        id: "plus-schedule",
        anchor: "composer-menu-schedule",
        fallbackAnchors: ["composer-actions-menu"],
        label: { vi: "Hẹn giờ, Bình chọn & Nhắc hẹn", en: "Schedules, Polls & Voice", ko: "예약·투표·일정" },
        summary: {
          vi: "Hẹn gửi đồng loạt theo thẻ (có định dạng & tệp), tạo Bình chọn, Nhắc hẹn, Tin thoại & Soạn RTF mở rộng.",
          en: "Batch-schedule formatted messages with files by tag, create Polls, Reminders, Voice, or full RTF.",
          ko: "태그별 서식·파일 예약 발송, 투표, 일정 알림, 음성 메시지 및 전체 서식 편집을 지원합니다.",
        },
      },
      {
        id: "plus-bank",
        anchor: "composer-menu-bank",
        fallbackAnchors: ["composer-actions-menu"],
        label: { vi: "VietQR & Danh thiếp", en: "VietQR & Contact Card", ko: "VietQR 및 연락처" },
        summary: {
          vi: "Gửi nhanh tài khoản ngân hàng kèm mã VietQR quét chuyển khoản và chia sẻ danh thiếp trong 1 chạm.",
          en: "Share saved bank accounts with instant VietQR transfer cards and contact cards in one click.",
          ko: "저장된 계좌 VietQR 송금 카드와 연락처 카드를 한 번의 클릭으로 공유합니다.",
        },
      },
      {
        id: "plus-urgency",
        anchor: "composer-menu-urgency",
        fallbackAnchors: ["composer-actions-menu"],
        label: { vi: "Mức độ ưu tiên (1 hàng)", en: "Message priority row", ko: "메시지 우선순위" },
        summary: {
          vi: "Chọn nhanh Bình thường / Quan trọng / Khẩn cấp ngay trên 1 hàng gọn để nổi bật tin quan trọng.",
          en: "Pick Normal, Important, or Urgent in a single compact row so key messages stand out.",
          ko: "일반·중요·긴급 우선순위를 한 줄에서 바로 선택해 중요한 메시지를 강조하세요.",
        },
      },
    ],
  },
  {
    id: "gif-klipy",
    stage: "composer-gif",
    title: {
      vi: "Kho GIF, Meme KLIPY & Ngoại tuyến",
      en: "KLIPY GIFs, Memes & Offline Library",
      ko: "KLIPY GIF·밈 및 오프라인 보관함",
    },
    shortTitle: {
      vi: "GIF & Meme",
      en: "GIFs",
      ko: "GIF·밈",
    },
    subtitle: {
      vi: "Tìm GIF/Sticker/Clip trực tuyến và tự lưu chống trùng để dùng lại không cần mạng",
      en: "Browse online GIFs/Memes/Clips and auto-save deduplicated items offline",
      ko: "온라인 GIF/밈/클립 검색 및 오프라인 중복 방지 자동 저장",
    },
    spots: [
      {
        id: "gif-klipy-tab",
        anchor: "gif-section-klipy",
        fallbackAnchors: ["composer-gif-panel"],
        label: { vi: "Kho KLIPY trực tuyến", en: "KLIPY online catalog", ko: "KLIPY 온라인 카탈로그" },
        summary: {
          vi: "Tìm nhanh GIF, Meme, Sticker và Clip động; hỗ trợ tải thêm GIF từ máy tính.",
          en: "Search GIFs, Memes, Stickers, and Clips; also supports uploading local GIF files.",
          ko: "GIF, 밈, 스티커, 클립을 빠르게 검색하고 PC의 로컬 GIF도 바로 보낼 수 있습니다.",
        },
      },
      {
        id: "gif-local-lib",
        anchor: "gif-section-library",
        fallbackAnchors: ["composer-gif-panel"],
        label: { vi: "Kho của tôi (ngoại tuyến)", en: "My Library (offline)", ko: "내 보관함 (오프라인)" },
        summary: {
          vi: "Mọi GIF/Meme gửi hoặc nhận đều tự lưu chống trùng vào ổ đĩa để mở tức thì kể cả khi mạng yếu.",
          en: "Sent/received GIFs & Memes auto-save deduplicated to disk for instant offline reuse.",
          ko: "주고받은 GIF·밈을 디스크에 중복 없이 자동 저장해 네트워크가 느려도 즉시 불러옵니다.",
        },
      },
      {
        id: "gif-meme-btn",
        anchor: "gif-open-meme-studio",
        fallbackAnchors: ["composer-gif-panel"],
        label: { vi: "Mở nhanh Meme Studio", en: "Quick Meme Studio", ko: "밈 스튜디오 바로 열기" },
        summary: {
          vi: "Tự chế meme PNG/GIF mới từ mẫu trống, từ ảnh hoặc nhờ AI gợi ý lời hài hước.",
          en: "Craft PNG/GIF memes from scratch or templates with AI caption suggestions.",
          ko: "빈 캔버스나 템플릿에서 AI 문구 추천과 함께 PNG/GIF 밈을 제작하세요.",
        },
      },
    ],
  },
  {
    id: "msg-context",
    stage: "message-context",
    title: {
      vi: "Chuột phải trên tin nhắn & Ảnh / OCR",
      en: "Right-Click Menu, Photos & OCR",
      ko: "메시지 우클릭·사진·OCR",
    },
    shortTitle: {
      vi: "Chuột phải & Ảnh",
      en: "Actions & OCR",
      ko: "우클릭·OCR",
    },
    subtitle: {
      vi: "Chế Meme, trả lời theo luồng, lưu kho và đọc/dịch chữ trong ảnh ngoại tuyến",
      en: "Meme Studio, reply threads, offline saving, and image OCR translation",
      ko: "밈 제작, 스레드 답장, 오프라인 저장 및 이미지 OCR 번역",
    },
    spots: [
      {
        id: "ctx-meme",
        anchor: "msg-context-meme",
        fallbackAnchors: ["msg-context-menu"],
        label: { vi: "Chế Meme Studio", en: "Meme Studio", ko: "밈 스튜디오" },
        summary: {
          vi: "Nhấp chuột phải vào bất kỳ tin nhắn hay ảnh nào để chế thành ảnh/GIF meme có chữ chuẩn đẹp.",
          en: "Right-click any message or photo to turn it into a styled PNG/GIF meme.",
          ko: "메시지나 사진을 우클릭해 바로 PNG/GIF 밈으로 만들 수 있습니다.",
        },
      },
      {
        id: "ctx-reply-actions",
        anchor: "msg-context-reply",
        fallbackAnchors: ["msg-context-save-lib", "msg-context-menu"],
        label: { vi: "Trả lời, Luồng, Dịch & Ghim", en: "Reply, Thread, Translate & Save", ko: "답장·스레드·번역·저장" },
        summary: {
          vi: "Trả lời riêng theo luồng (Thread), dịch tin lẻ, ghim vào Kho GIF/Meme, hoặc thu hồi nhanh.",
          en: "Reply in threads, translate individual messages, pin GIFs to library, or recall fast.",
          ko: "스레드 답장, 개별 번역, 보관함 고정 및 빠른 회수를 한 메뉴에서 실행합니다.",
        },
      },
      {
        id: "ctx-photo-ocr",
        anchor: "photo-bubble",
        label: { vi: "Xem ảnh, OCR & Video PiP", en: "Lightbox, OCR & Video PiP", ko: "이미지 뷰어·OCR·PiP" },
        summary: {
          vi: "Bấm vào ảnh để phóng to (click ra ngoài để đóng ngay), đọc & dịch chữ OCR ngoại tuyến; video hỗ trợ PiP nổi.",
          en: "Click photos to zoom (click outside to close), run offline OCR + translate; videos support floating PiP.",
          ko: "사진 클릭 확대(바깥 클릭 시 닫힘), 오프라인 OCR·번역 및 동영상 플로팅 PiP를 지원합니다.",
        },
      },
    ],
  },
  {
    id: "nav-drawer",
    stage: "nav-drawer",
    title: {
      vi: "Menu ≡, Dữ liệu & Tối ưu mạng",
      en: "≡ Menu, Backup & Network Smarts",
      ko: "≡ 메뉴·백업·네트워크 최적화",
    },
    shortTitle: {
      vi: "Menu ≡ & Bảo mật",
      en: "≡ & Backup",
      ko: "≡·백업",
    },
    subtitle: {
      vi: "3 nhóm rõ ràng cùng sao lưu mã hóa, giao diện tối Zalo và tự tối ưu mạng chậm",
      en: "3 clean groups plus encrypted backups, Zalo dark theme, and slow-network protection",
      ko: "3개 그룹 메뉴와 암호화 백업, 다크 테마, 느린 네트워크 자동 최적화",
    },
    spots: [
      {
        id: "drawer-quick",
        anchor: "nav-group-quick",
        fallbackAnchors: ["nav-drawer-panel"],
        label: { vi: "Tiện ích nhanh", en: "Quick tools", ko: "빠른 도구" },
        summary: {
          vi: "Mở Tin nhắn hẹn giờ, Gửi tệp nhanh LAN/P2P, Kho Media (dọn dung lượng) và Đồng bộ lịch sử điện thoại.",
          en: "Open Schedules, LAN/P2P share, Media Hub cleanup, and Phone/Zalo PC history sync.",
          ko: "예약 메시지, LAN/P2P 전송, 미디어 허브 정리, 휴대폰 기록 동기화를 바로 엽니다.",
        },
      },
      {
        id: "drawer-chats",
        anchor: "nav-group-chats",
        fallbackAnchors: ["nav-drawer-panel"],
        label: { vi: "Quản lý hội thoại", en: "Conversations", ko: "대화 관리" },
        summary: {
          vi: "Tạo Thẻ phân loại, xem lại Hội thoại đã lưu trữ (bỏ lưu trữ 1 chạm), tìm bạn qua SĐT & duyệt lời mời.",
          en: "Manage Tags, Archived chats (1-click restore), find friends by phone, and friend requests.",
          ko: "대화 태그 관리, 보관된 대화 원클릭 복원, 전화번호 검색 및 친구 요청을 관리합니다.",
        },
      },
      {
        id: "drawer-system",
        anchor: "nav-group-system",
        fallbackAnchors: ["nav-drawer-panel"],
        label: { vi: "Hệ thống, Sao lưu & Mạng chậm", en: "System, Backup & Speed", ko: "시스템·백업·속도" },
        summary: {
          vi: "Theme tối Zalo, giữ tin thu hồi, sao lưu .tezabak & Google Drive E2EE; tự hoãn tải nền khi mạng chậm.",
          en: "Zalo dark theme, anti-recall, .tezabak & Google Drive E2EE backups; auto-pauses background downloads on slow links.",
          ko: "다크 테마, 회수 보존, .tezabak·Google Drive E2EE 백업 및 느린 네트워크 자동 보호.",
        },
        badgeTag: "F1",
      },
    ],
    footerTip: {
      vi: "Cần mở lại hoặc thử ngay bất kỳ tính năng nào? Nhấn F1 hoặc bấm biểu tượng la bàn cạnh bánh răng Cài đặt.",
      en: "Need a refresher anytime? Press F1 or click the compass icon right above Settings.",
      ko: "언제든 다시 보려면 F1을 누르거나 설정 위 나침반 아이콘을 클릭하세요.",
    },
  },
];

const VALID_SCENE_IDS = new Set<TourSceneId>(TOUR_SCENES.map((s) => s.id));

export function getTourSceneById(id: TourSceneId): TourSceneDef {
  return TOUR_SCENES.find((s) => s.id === id) ?? TOUR_SCENES[0];
}

export function getTourSceneIndex(id: TourSceneId): number {
  const idx = TOUR_SCENES.findIndex((s) => s.id === id);
  return idx >= 0 ? idx : 0;
}

export function getNextTourScene(id: TourSceneId): TourSceneDef | null {
  const idx = TOUR_SCENES.findIndex((s) => s.id === id);
  if (idx < 0 || idx + 1 >= TOUR_SCENES.length) return null;
  return TOUR_SCENES[idx + 1];
}

export function getPrevTourScene(id: TourSceneId): TourSceneDef | null {
  const idx = TOUR_SCENES.findIndex((s) => s.id === id);
  if (idx <= 0) return null;
  return TOUR_SCENES[idx - 1];
}

export function loadCompletedTourScenes(storage?: SimpleStorage | null): TourSceneId[] {
  const s = storage === undefined ? getDefaultStorage() : storage;
  if (!s) return [];
  try {
    const raw = s.getItem(GUIDED_TOUR_COMPLETED_SCENES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<TourSceneId>();
    const out: TourSceneId[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && VALID_SCENE_IDS.has(item as TourSceneId)) {
        const id = item as TourSceneId;
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function markTourSceneCompleted(
  sceneId: TourSceneId,
  storage?: SimpleStorage | null,
): TourSceneId[] {
  const current = loadCompletedTourScenes(storage);
  if (!VALID_SCENE_IDS.has(sceneId)) return current;
  const next = current.includes(sceneId) ? current : [...current, sceneId];
  const s = storage === undefined ? getDefaultStorage() : storage;
  if (s) {
    try {
      s.setItem(GUIDED_TOUR_COMPLETED_SCENES_KEY, JSON.stringify(next));
    } catch {
    }
  }
  return next;
}

export function clearCompletedTourScenes(storage?: SimpleStorage | null): void {
  const s = storage === undefined ? getDefaultStorage() : storage;
  if (!s) return;
  try {
    if (s.removeItem) s.removeItem(GUIDED_TOUR_COMPLETED_SCENES_KEY);
    else s.setItem(GUIDED_TOUR_COMPLETED_SCENES_KEY, "[]");
  } catch {
  }
}

export const FEATURE_GUIDE_CATEGORIES: {
  id: FeatureGuideCategoryId;
  label: LocalizedText;
}[] = [
  {
    id: "messaging-ai",
    label: { vi: "Nhắn tin & AI", en: "Messaging & AI", ko: "메시지 및 AI" },
  },
  {
    id: "media-files",
    label: { vi: "Ảnh, Video & Tệp", en: "Photos, Video & Files", ko: "사진·동영상·파일" },
  },
  {
    id: "organize-privacy",
    label: { vi: "Sắp xếp, Bảo mật & Sao lưu", en: "Organize, Privacy & Backup", ko: "정리·보안·백업" },
  },
  {
    id: "shortcuts",
    label: { vi: "Phím tắt hay dùng", en: "Shortcuts", ko: "단축키" },
  },
];

export const FEATURE_GUIDE_ITEMS: readonly FeatureGuideItem[] = [
  {
    id: "ai-compose-card",
    category: "messaging-ai",
    title: {
      vi: "Soạn tin đẹp & Thiệp AI",
      en: "AI Composer & Greeting Cards",
      ko: "AI 메시지 작성 및 카드",
    },
    desc: {
      vi: "Mô tả ngắn bằng tiếng Việt để AI viết câu đối, lời chúc sinh nhật hoặc vẽ thiệp/GIF theo 5 phong cách.",
      en: "Describe your idea and let AI craft formatted messages or greeting cards/GIFs in 5 art styles.",
      ko: "원하는 내용을 입력하면 AI가 멋진 메시지나 5가지 스타일의 카드/GIF를 만들어 줍니다.",
    },
    spotlightAnchor: "composer-menu-ai-compose",
    spotlightStage: "composer-actions",
    actionId: "open-ai-compose",
    actionLabel: { vi: "Mở thử", en: "Try it", ko: "열기" },
    keywords: ["ai", "soan tin", "thiep", "cau doi", "chuc mung", "sinh nhat", "card", "gif", "nano banana"],
  },
  {
    id: "meme-studio",
    category: "messaging-ai",
    title: {
      vi: "Meme Studio",
      en: "Meme Studio",
      ko: "밈 스튜디오",
    },
    desc: {
      vi: "Tự chế meme PNG/GIF từ chuột phải trên ảnh/tin nhắn, mẫu KLIPY hoặc tạo trống kèm AI gợi ý caption.",
      en: "Create PNG/GIF memes via right-click on photos/messages, KLIPY templates, or a blank canvas with AI captions.",
      ko: "사진/메시지 우클릭, KLIPY 템플릿 또는 빈 캔버스에서 AI 문구와 함께 PNG/GIF 밈을 제작하세요.",
    },
    spotlightAnchor: "msg-context-meme",
    spotlightStage: "message-context",
    actionId: "open-meme-studio",
    actionLabel: { vi: "Tạo Meme", en: "Open Studio", ko: "밈 만들기" },
    keywords: ["meme", "studio", "che anh", "gif", "klipy", "ai", "chuot phai"],
  },
  {
    id: "draft-translate",
    category: "messaging-ai",
    title: {
      vi: "Dịch nhanh trước khi gửi",
      en: "Translate Before Sending",
      ko: "전송 전 빠른 번역",
    },
    desc: {
      vi: "Dịch nháp bằng AI hoặc DeepL, chọn giọng tự nhiên/lịch sự rồi gửi song ngữ hoặc thay bản nháp.",
      en: "Translate drafts via AI or DeepL with casual/polite tone and send bilingual or translated text.",
      ko: "AI 또는 DeepL로 초안을 자연스럽게/정중하게 번역해 이중 언어나 번역본으로 보냅니다.",
    },
    shortcut: "Ctrl+Shift+T",
    spotlightAnchor: "composer-translate",
    actionId: "open-settings-ai",
    actionLabel: { vi: "Cài đặt AI/Dịch", en: "AI/Translate", ko: "설정" },
    keywords: ["dich", "translate", "deepl", "song ngu", "tieng anh", "tieng han", "ai"],
  },
  {
    id: "scheduled-by-tag",
    category: "messaging-ai",
    title: {
      vi: "Tin nhắn hẹn giờ theo thẻ",
      en: "Tag-Based Scheduled Sends",
      ko: "태그별 예약 메시지",
    },
    desc: {
      vi: "Hẹn gửi đồng loạt cho cả danh sách hội thoại theo thẻ, soạn sẵn định dạng và đính kèm tệp.",
      en: "Schedule formatted messages with attachments for an entire tagged conversation list.",
      ko: "태그로 묶인 여러 대화방에 서식 및 첨부 파일이 포함된 예약 메시지를 일괄 발송합니다.",
    },
    spotlightAnchor: "composer-menu-schedule",
    spotlightStage: "composer-actions",
    actionId: "open-scheduled",
    actionLabel: { vi: "Mở Hẹn giờ", en: "Open Schedules", ko: "예약 열기" },
    keywords: ["hen gio", "schedule", "the", "tag", "hang loat", "batch", "sinh nhat"],
  },
  {
    id: "teza-ai-assistant",
    category: "messaging-ai",
    title: {
      vi: "Trợ lý Teza AI",
      en: "Teza AI Assistant",
      ko: "Teza AI 어시스턴트",
    },
    desc: {
      vi: "Hỏi đáp, tóm tắt tin chưa đọc, kết nối Antigravity / Gemini / Obsidian ngay trong thanh trái.",
      en: "Ask questions, summarize unread chats, and connect Antigravity / Gemini / Obsidian from the left rail.",
      ko: "왼쪽 바에서 질문, 읽지 않은 대화 요약 및 Antigravity·Gemini·Obsidian 연동을 실행하세요.",
    },
    spotlightAnchor: "rail-ai",
    actionId: "open-ai-chat",
    actionLabel: { vi: "Mở Teza AI", en: "Open AI", ko: "AI 열기" },
    keywords: ["teza ai", "tro ly", "tom tat", "summary", "antigravity", "assistant", "obsidian"],
  },
  {
    id: "polls-vietqr-rich",
    category: "messaging-ai",
    title: {
      vi: "Bình chọn, Nhắc hẹn, VietQR & Dán Excel",
      en: "Polls, Reminders, VietQR & Excel Paste",
      ko: "투표·일정·VietQR·Excel 붙여넣기",
    },
    desc: {
      vi: "Tạo bình chọn nhóm, đặt nhắc hẹn, gửi mã chuyển khoản VietQR nhanh, dán bảng Excel giữ gọn định dạng.",
      en: "Create group polls, reminders, instant VietQR bank cards, and paste clean formatted Excel tables.",
      ko: "그룹 투표, 일정 알림, 빠른 VietQR 계좌 카드, Excel 표 서식 유지를 지원합니다.",
    },
    spotlightAnchor: "composer-menu-bank",
    spotlightStage: "composer-actions",
    keywords: ["binh chon", "poll", "nhac hen", "reminder", "vietqr", "ngan hang", "excel", "markdown", "rtf", "buzz"],
  },
  {
    id: "smart-screenshot",
    category: "media-files",
    title: {
      vi: "Chụp màn hình ẩn Teza & Ghim ảnh",
      en: "Hide-Teza Capture & Pin",
      ko: "Teza 숨김 캡처 및 화면 고정",
    },
    desc: {
      vi: "Tự ẩn toàn bộ cửa sổ Teza khi chụp, hỗ trợ vẽ chú thích, mờ vùng nhạy cảm và ghim nổi lên màn hình.",
      en: "Hides all Teza windows cleanly, with annotations, blur mosaic, and floating pinned screenshots.",
      ko: "Teza 창을 완전히 숨긴 채 캡처하고, 주석, 모자이크, 화면 고정을 지원합니다.",
    },
    shortcut: "Ctrl+Shift+S",
    spotlightAnchor: "composer-screenshot-menu",
    spotlightStage: "composer-screenshot",
    keywords: ["chup man hinh", "screenshot", "ghim", "pin", "mo", "mosaic", "an teza"],
  },
  {
    id: "ocr-translate",
    category: "media-files",
    title: {
      vi: "Đọc & Dịch chữ trong ảnh (OCR) · Video PiP",
      en: "Image OCR Translation & Video PiP",
      ko: "이미지 OCR 번역 및 동영상 PiP",
    },
    desc: {
      vi: "Click ngoài để đóng ảnh tức thì, trích xuất & dịch chữ OCR ngoại tuyến; video hỗ trợ phát nổi PiP.",
      en: "Click outside to close lightbox, extract & translate text offline via OCR, and float videos with PiP.",
      ko: "바깥 클릭으로 빠르게 닫고 오프라인 OCR·번역 및 동영상 플로팅 PiP를 사용하세요.",
    },
    spotlightAnchor: "photo-bubble",
    keywords: ["ocr", "doc chu", "trich xuat", "dich anh", "translate image", "copy text", "pip", "video"],
  },
  {
    id: "klipy-offline-library",
    category: "media-files",
    title: {
      vi: "Kho GIF/Meme KLIPY & Ngoại tuyến",
      en: "KLIPY & Offline GIF/Meme Library",
      ko: "KLIPY 및 오프라인 GIF/밈 보관함",
    },
    desc: {
      vi: "Tìm GIF, Meme, Sticker, Clip từ KLIPY; mọi mục gửi/nhận tự lưu chống trùng để tái sử dụng không cần mạng.",
      en: "Browse KLIPY GIFs, Memes, Stickers & Clips; sent/received items auto-save deduplicated offline.",
      ko: "KLIPY GIF/밈/스티커/클립을 검색하고 주고받은 항목을 오프라인에 중복 없이 자동 저장합니다.",
    },
    spotlightAnchor: "gif-section-library",
    spotlightStage: "composer-gif",
    keywords: ["klipy", "gif", "meme", "sticker", "clip", "kho cuc bo", "ngoai tuyen", "offline"],
  },
  {
    id: "fast-file-share",
    category: "media-files",
    title: {
      vi: "Gửi tệp nhanh (LAN / P2P)",
      en: "Fast File Share (LAN / P2P)",
      ko: "빠른 파일 전송 (LAN / P2P)",
    },
    desc: {
      vi: "Truyền tệp lớn trực tiếp qua mạng nội bộ hoặc Internet có mã PIN, không lo giới hạn dung lượng.",
      en: "Send large files directly over LAN or Internet with PIN protection and resumable transfers.",
      ko: "대용량 파일을 LAN이나 인터넷으로 PIN 보호와 함께 직접 이어서 전송합니다.",
    },
    spotlightAnchor: "composer-attach-menu",
    spotlightStage: "composer-attach",
    actionId: "open-lan-share",
    actionLabel: { vi: "Mở ngay", en: "Open", ko: "열기" },
    keywords: ["gui tep", "file", "lan", "p2p", "wifi", "pin", "file lon"],
  },
  {
    id: "phone-sync-media-hub",
    category: "media-files",
    title: {
      vi: "Đồng bộ lịch sử điện thoại & Kho Media",
      en: "Phone History Sync & Media Hub",
      ko: "휴대폰 기록 동기화 및 미디어 허브",
    },
    desc: {
      vi: "Kéo lịch sử tin nhắn cũ từ điện thoại/Zalo PC và dọn dung lượng ảnh, tệp theo từng hội thoại.",
      en: "Import older chat history from phone/Zalo PC and inspect or clean media per conversation.",
      ko: "휴대폰/Zalo PC의 이전 기록을 가져오고 대화별 미디어 용량을 확인·정리하세요.",
    },
    spotlightAnchor: "nav-drawer-media-sync",
    spotlightStage: "nav-drawer",
    actionId: "open-phone-sync",
    actionLabel: { vi: "Đồng bộ", en: "Sync", ko: "동기화" },
    keywords: ["dong bo", "phone sync", "adb", "lich su cu", "media hub", "dung luong"],
  },
  {
    id: "popout-calls",
    category: "media-files",
    title: {
      vi: "Cửa sổ chat rời (Pop-out) & Gọi thoại/Video",
      en: "Pop-out Chat Window & Calls",
      ko: "팝아웃 채팅 창 및 통화",
    },
    desc: {
      vi: "Tách riêng cuộc trò chuyện quan trọng và ghim luôn trên cùng để vừa làm việc vừa chat; hỗ trợ gọi thoại/video.",
      en: "Pop out key chats and pin them always-on-top while working; place voice and video calls from the header.",
      ko: "중요한 대화를 별도 창으로 띄워 항상 위에 고정하고 상단에서 음성·영상 통화를 시작하세요.",
    },
    spotlightAnchor: "chat-header-actions",
    keywords: ["popout", "cua so roi", "ghim noi", "always on top", "goi", "call", "video call"],
  },
  {
    id: "folders-tags",
    category: "organize-privacy",
    title: {
      vi: "Thẻ hội thoại, Alias & Mức ưu tiên",
      en: "Tags, Alias & Message Priority",
      ko: "대화 태그·별명 및 우선순위",
    },
    desc: {
      vi: "Phân loại nhóm bằng thẻ, chuột phải hội thoại để đặt tên gợi nhớ (Alias) và gắn mức ưu tiên tin nhắn trên 1 hàng.",
      en: "Organize chats with tags, right-click threads to set custom aliases, and pick message priority in one row.",
      ko: "태그 분류, 대화 우클릭 별명 지정 및 한 줄 우선순위 선택을 지원합니다.",
    },
    spotlightAnchor: "sidebar-tools",
    actionId: "open-folders",
    actionLabel: { vi: "Quản lý thẻ", en: "Manage Tags", ko: "태그 관리" },
    keywords: ["the", "tag", "folder", "phan loai", "uu tien", "khan cap", "priority", "alias", "ten goi nho"],
  },
  {
    id: "hidden-lock-pin",
    category: "organize-privacy",
    title: {
      vi: "Khóa ứng dụng, Trò chuyện ẩn & Chống thu hồi",
      en: "App Lock, Hidden Chats & Anti-Recall",
      ko: "앱 잠금·숨긴 채팅·회수 보존",
    },
    desc: {
      vi: "Khóa nhanh Teza bằng mã PIN (Ctrl+L), giấu hội thoại nhạy cảm sau PIN riêng và giữ tin nhắn bị thu hồi.",
      en: "Lock Teza fast with a PIN (Ctrl+L), hide sensitive threads behind a separate PIN, and keep recalled messages.",
      ko: "Ctrl+L PIN 잠금, 별도 PIN 숨김 대화 및 회수된 메시지 보존 기능을 제공합니다.",
    },
    shortcut: "Ctrl+L",
    spotlightAnchor: "rail-lock",
    actionId: "open-settings-security",
    actionLabel: { vi: "Thiết lập", en: "Configure", ko: "설정" },
    keywords: ["khoa", "lock", "pin", "an tro chuyen", "hidden", "rieng tu", "bao mat", "privacy", "thu hoi", "recall"],
  },
  {
    id: "backup-drive-slownet",
    category: "organize-privacy",
    title: {
      vi: "Sao lưu .tezabak, Google Drive E2EE & Mạng chậm",
      en: ".tezabak Backup, Drive E2EE & Slow-Network Mode",
      ko: ".tezabak·Google Drive E2EE 백업 및 느린 네트워크 보호",
    },
    desc: {
      vi: "Xuất/nhập lịch sử mã hóa .tezabak, đồng bộ Google Drive E2EE; tự tạm hoãn tải tệp nền & ưu tiên chat đang mở khi mạng chậm.",
      en: "Export/import encrypted .tezabak archives, sync via Google Drive E2EE, and auto-throttle background downloads on slow links.",
      ko: "암호화된 .tezabak 백업, Google Drive E2EE 동기화 및 느린 네트워크 자동 보호를 지원합니다.",
    },
    actionId: "open-settings-sync",
    actionLabel: { vi: "Sao lưu", en: "Backup", ko: "백업" },
    keywords: ["sao luu", "backup", "tezabak", "google drive", "e2ee", "mang cham", "slow network", "toi uu"],
  },
  {
    id: "theme-zalo-notify",
    category: "organize-privacy",
    title: {
      vi: "Theme tối Zalo, Thông báo trả lời nhanh & Lưu trữ",
      en: "Zalo Dark Theme, Quick-Reply Popups & Archive",
      ko: "다크 테마·빠른 답장 알림·보관함",
    },
    desc: {
      vi: "Đổi giao diện tối tông Zalo, trả lời nhanh ngay trên thông báo góc màn hình và bỏ lưu trữ hội thoại trong 1 chạm.",
      en: "Switch to Zalo-style dark mode, reply right from toast popups, and restore archived chats in 1 click.",
      ko: "Zalo 스타일 다크 테마, 알림 팝업 바로 답장, 보관된 대화 원클릭 복원을 지원합니다.",
    },
    spotlightAnchor: "nav-group-system",
    spotlightStage: "nav-drawer",
    actionId: "open-settings-appearance",
    actionLabel: { vi: "Giao diện", en: "Appearance", ko: "화면 설정" },
    keywords: ["theme", "toi", "dark", "zalo", "thong bao", "quick reply", "luu tru", "archive", "bo luu tru"],
  },
  {
    id: "shortcut-search",
    category: "shortcuts",
    title: {
      vi: "Tìm kiếm toàn cục & Trong chat",
      en: "Global & In-Chat Search",
      ko: "전체 및 대화 내 검색",
    },
    desc: {
      vi: "Tìm nhanh người, nhóm hoặc mọi tin nhắn đã lưu; hỗ trợ tìm nhiều từ không liền kề.",
      en: "Jump to any contact, group, or stored message with multi-word matching.",
      ko: "연락처, 그룹 및 저장된 모든 메시지를 여러 키워드로 빠르게 찾습니다.",
    },
    shortcut: "Ctrl+K / Ctrl+F",
    actionId: "open-quick-search",
    actionLabel: { vi: "Tìm ngay", en: "Search", ko: "검색" },
    keywords: ["tim kiem", "search", "ctrl+k", "ctrl+f", "phim tat"],
  },
  {
    id: "shortcut-capture",
    category: "shortcuts",
    title: {
      vi: "Phím tắt chụp ảnh toàn hệ thống",
      en: "Global Capture Hotkeys",
      ko: "전역 화면 캡처 단축키",
    },
    desc: {
      vi: "Ctrl+Shift+S ẩn Teza rồi chụp; Ctrl+Alt+D chụp cả cửa sổ Teza đang mở. Đổi được trong Cài đặt.",
      en: "Ctrl+Shift+S hides Teza while capturing; Ctrl+Alt+D includes Teza. Customizable in Settings.",
      ko: "Ctrl+Shift+S는 Teza를 숨기고 캡처, Ctrl+Alt+D는 Teza를 포함해 캡처합니다. 설정에서 변경 가능.",
    },
    shortcut: "Ctrl+Shift+S / Ctrl+Alt+D",
    actionId: "open-settings-shortcuts",
    actionLabel: { vi: "Tùy chỉnh", en: "Customize", ko: "사용자 지정" },
    keywords: ["chup anh", "hotkey", "ctrl+shift+s", "ctrl+alt+d", "phim tat"],
  },
  {
    id: "shortcut-guide",
    category: "shortcuts",
    title: {
      vi: "Mở lại Bản đồ hướng dẫn & Phím tắt",
      en: "Reopen Interactive Guide & Shortcuts",
      ko: "대화형 가이드 및 단축키 다시 열기",
    },
    desc: {
      vi: "Bấm F1 hoặc biểu tượng la bàn ngay trên nút Cài đặt để mở lại 6 bước bản đồ hướng dẫn & tra cứu.",
      en: "Press F1 or click the compass icon right above Settings to reopen the 6-screen interactive guide.",
      ko: "F1 또는 설정 위 나침반 아이콘을 눌러 6단계 대화형 가이드를 언제든 다시 열 수 있습니다.",
    },
    shortcut: "F1",
    spotlightAnchor: "rail-guide",
    actionId: "open-settings-shortcuts",
    actionLabel: { vi: "Tất cả phím tắt", en: "All Shortcuts", ko: "전체 단축키" },
    keywords: ["f1", "huong dan", "guide", "tour", "tro giup", "help", "phim tat", "la ban"],
  },
];

export function filterFeatureGuideItems(
  items: readonly FeatureGuideItem[],
  query: string,
  lang: UiLanguage,
): FeatureGuideItem[] {
  const trimmed = query.trim();
  if (!trimmed) return [...items];
  const tokens = foldVietnameseText(trimmed)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [...items];

  return items.filter((item) => {
    const haystack = foldVietnameseText(
      [
        item.title[lang],
        item.title.vi,
        item.title.en,
        item.desc[lang],
        item.shortcut ?? "",
        ...item.keywords,
      ].join(" "),
    ).toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function clipRectToBounds(
  rect: RectBox,
  bounds: RectBox,
  minVisibleRatio = 0.55,
): RectBox | null {
  if (rect.width <= 0 || rect.height <= 0 || bounds.width <= 0 || bounds.height <= 0) {
    return null;
  }
  const left = Math.max(rect.left, bounds.left);
  const top = Math.max(rect.top, bounds.top);
  const right = Math.min(rect.left + rect.width, bounds.left + bounds.width);
  const bottom = Math.min(rect.top + rect.height, bounds.top + bounds.height);
  const visW = right - left;
  const visH = bottom - top;
  if (visW < 12 || visH < 12) {
    return null;
  }
  const origArea = rect.width * rect.height;
  const visArea = visW * visH;
  if (origArea > 0 && visArea / origArea < minVisibleRatio) {
    return null;
  }
  return { left, top, width: visW, height: visH };
}

export function rectIntersectionArea(a: RectBox, b: RectBox): number {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);
  const w = right - left;
  const h = bottom - top;
  return w > 0 && h > 0 ? w * h : 0;
}

export function computeTourPopoverPosition(
  targetRect: RectBox | null,
  viewport: { width: number; height: number },
  popover: { width: number; height: number },
  margin = 16,
  gap = 14,
): PopoverPlacement {
  const clampX = (x: number) =>
    Math.max(margin, Math.min(x, Math.max(margin, viewport.width - popover.width - margin)));
  const clampY = (y: number) =>
    Math.max(margin, Math.min(y, Math.max(margin, viewport.height - popover.height - margin)));

  if (!targetRect || targetRect.width <= 0 || targetRect.height <= 0) {
    return {
      left: clampX((viewport.width - popover.width) / 2),
      top: clampY((viewport.height - popover.height) / 2),
      placement: "center",
    };
  }

  const spaceRight = viewport.width - (targetRect.left + targetRect.width) - margin;
  const spaceLeft = targetRect.left - margin;
  const spaceBottom = viewport.height - (targetRect.top + targetRect.height) - margin;
  const spaceTop = targetRect.top - margin;

  if (spaceRight >= popover.width + gap) {
    return {
      left: clampX(targetRect.left + targetRect.width + gap),
      top: clampY(targetRect.top + (targetRect.height - popover.height) / 2),
      placement: "right",
    };
  }
  if (spaceLeft >= popover.width + gap) {
    return {
      left: clampX(targetRect.left - popover.width - gap),
      top: clampY(targetRect.top + (targetRect.height - popover.height) / 2),
      placement: "left",
    };
  }
  if (spaceBottom >= popover.height + gap) {
    return {
      left: clampX(targetRect.left + (targetRect.width - popover.width) / 2),
      top: clampY(targetRect.top + targetRect.height + gap),
      placement: "bottom",
    };
  }
  if (spaceTop >= popover.height + gap) {
    return {
      left: clampX(targetRect.left + (targetRect.width - popover.width) / 2),
      top: clampY(targetRect.top - popover.height - gap),
      placement: "top",
    };
  }

  return {
    left: clampX((viewport.width - popover.width) / 2),
    top: clampY((viewport.height - popover.height) / 2),
    placement: "center",
  };
}

/**
 * Picks a non-overlapping position for the legend card when 1..4 spotlight rects
 * are highlighted simultaneously on screen.
 */
export function computeMultiSpotCardPosition(
  spotRects: readonly RectBox[],
  viewport: { width: number; height: number },
  card: { width: number; height: number },
  margin = 18,
  gap = 16,
): { left: number; top: number } {
  const clampX = (x: number) =>
    Math.max(margin, Math.min(x, Math.max(margin, viewport.width - card.width - margin)));
  const clampY = (y: number) =>
    Math.max(margin, Math.min(y, Math.max(margin, viewport.height - card.height - margin)));

  if (spotRects.length === 0) {
    return {
      left: clampX((viewport.width - card.width) / 2),
      top: clampY((viewport.height - card.height) / 2),
    };
  }
  if (spotRects.length === 1) {
    const single = computeTourPopoverPosition(spotRects[0], viewport, card, margin, gap);
    return { left: single.left, top: single.top };
  }

  let unionLeft = Infinity;
  let unionTop = Infinity;
  let unionRight = -Infinity;
  let unionBottom = -Infinity;
  for (const r of spotRects) {
    unionLeft = Math.min(unionLeft, r.left);
    unionTop = Math.min(unionTop, r.top);
    unionRight = Math.max(unionRight, r.left + r.width);
    unionBottom = Math.max(unionBottom, r.top + r.height);
  }
  const cx = (viewport.width - card.width) / 2;
  const cy = (viewport.height - card.height) / 2;

  const candidates: Array<{ left: number; top: number; bias: number }> = [
    // Right of union (ideal for NavDrawer & left-anchored + menu)
    { left: clampX(unionRight + gap), top: clampY(cy), bias: 1 },
    // Center of viewport (ideal for Workspace 4-corner overview)
    { left: clampX(cx), top: clampY(cy), bias: 0 },
    // Upper-center (ideal for Composer bar at bottom)
    { left: clampX(cx), top: clampY(Math.min(unionTop - card.height - gap, cy)), bias: 2 },
    // Left of union (ideal for right-anchored GIF picker / context menu)
    { left: clampX(unionLeft - card.width - gap), top: clampY(cy), bias: 3 },
    // Lower-center (ideal for top-anchored elements)
    { left: clampX(cx), top: clampY(unionBottom + gap), bias: 4 },
    // Four quadrants
    { left: clampX(viewport.width - card.width - margin), top: clampY(margin + 56), bias: 5 },
    { left: clampX(viewport.width - card.width - margin), top: clampY(viewport.height - card.height - margin - 56), bias: 6 },
    { left: clampX(margin + 88), top: clampY(margin + 56), bias: 7 },
  ];

  let best = candidates[0];
  let bestScore = Infinity;
  const paddedSpots: RectBox[] = spotRects.map((r) => ({
    left: r.left - 8,
    top: r.top - 8,
    width: r.width + 16,
    height: r.height + 16,
  }));

  for (const c of candidates) {
    const box: RectBox = { left: c.left, top: c.top, width: card.width, height: card.height };
    let overlap = 0;
    for (const s of paddedSpots) {
      overlap += rectIntersectionArea(box, s);
    }
    const score = overlap * 100 + c.bias;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }

  return { left: best.left, top: best.top };
}
