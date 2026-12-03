import type { UiLanguage } from "../i18n/types.ts";
import type { MiniAppManifestDto, MiniAppScope } from "../types.ts";

export type MiniAppTemplateId =
  | "overtime"
  | "attendance"
  | "lunch_order"
  | "daily_report"
  | "expense_request";

export const MINIAPP_TEMPLATE_IDS: readonly MiniAppTemplateId[] = [
  "overtime",
  "attendance",
  "lunch_order",
  "daily_report",
  "expense_request",
];

export type MiniAppTemplateFieldType =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "time"
  | "select";

export interface MiniAppTemplateField {
  id: string;
  label: string;
  type: MiniAppTemplateFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface MiniAppTemplateConfig {
  templateId: MiniAppTemplateId;
  appId?: string;
  title: string;
  description: string;
  author?: string;
  version?: string;
  scope: "group" | "personal";
  fields: MiniAppTemplateField[];
  enableApproval: boolean;
  enableCsvExport: boolean;
  enableChatSummary: boolean;
  accentColor?: string;
  locale?: UiLanguage;
}

export interface MiniAppTemplatePreset {
  templateId: MiniAppTemplateId;
  title: string;
  description: string;
  accentColor: string;
  defaultScope: "group" | "personal";
  enableApproval: boolean;
  enableCsvExport: boolean;
  enableChatSummary: boolean;
  fields: MiniAppTemplateField[];
}

export interface BuiltMiniAppTemplateResult {
  manifest: MiniAppManifestDto;
  permissions: string[];
  files: Record<string, string>;
}

const RESERVED_APP_IDS = new Set(["builtin", "app", "sdk", "draft", "localhost"]);
const VALID_APP_ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/;
const VALID_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const TEMPLATE_ACCENT_COLORS: Record<MiniAppTemplateId, string> = {
  overtime: "#D97706",
  attendance: "#2563EB",
  lunch_order: "#16A34A",
  daily_report: "#7C3AED",
  expense_request: "#DC2626",
};

interface GeneratedAppStrings {
  submitBtn: string;
  newEntryHeading: string;
  entriesHeading: string;
  emptyEntries: string;
  memberCol: string;
  statusCol: string;
  actionsCol: string;
  statusAll: string;
  statusPending: string;
  statusApproved: string;
  statusRejected: string;
  approveBtn: string;
  rejectBtn: string;
  deleteBtn: string;
  exportCsvBtn: string;
  postSummaryBtn: string;
  roleOwner: string;
  roleAdmin: string;
  roleMember: string;
  personalBadge: string;
  statTotal: string;
  statPending: string;
  statApproved: string;
  toastSaved: string;
  toastDeleted: string;
  toastApproved: string;
  toastRejected: string;
  toastExported: string;
  toastRequiredPrefix: string;
  summaryHeaderPrefix: string;
  summaryTotalLabel: string;
  summaryEmptyToast: string;
  selectPlaceholder: string;
}

const GENERATED_STRINGS: Record<UiLanguage, GeneratedAppStrings> = {
  vi: {
    submitBtn: "Gửi đăng ký",
    newEntryHeading: "Nhập thông tin mới",
    entriesHeading: "Danh sách đã ghi nhận",
    emptyEntries: "Chưa có dữ liệu nào được ghi nhận.",
    memberCol: "Người gửi",
    statusCol: "Trạng thái",
    actionsCol: "Thao tác",
    statusAll: "Mọi trạng thái",
    statusPending: "Chờ duyệt",
    statusApproved: "Đã duyệt",
    statusRejected: "Từ chối",
    approveBtn: "Duyệt",
    rejectBtn: "Từ chối",
    deleteBtn: "Xóa",
    exportCsvBtn: "Xuất Excel (CSV)",
    postSummaryBtn: "Gửi tổng hợp vào chat",
    roleOwner: "Trưởng nhóm",
    roleAdmin: "Phó nhóm",
    roleMember: "Thành viên",
    personalBadge: "Cá nhân",
    statTotal: "Tổng số",
    statPending: "Chờ duyệt",
    statApproved: "Đã duyệt",
    toastSaved: "Đã lưu bản ghi thành công",
    toastDeleted: "Đã xóa bản ghi",
    toastApproved: "Đã duyệt bản ghi",
    toastRejected: "Đã từ chối bản ghi",
    toastExported: "Đã tạo tệp CSV UTF-8 BOM",
    toastRequiredPrefix: "Vui lòng nhập: ",
    summaryHeaderPrefix: "Tổng hợp: ",
    summaryTotalLabel: "Tổng cộng",
    summaryEmptyToast: "Chưa có dữ liệu để tổng hợp",
    selectPlaceholder: "-- Chọn --",
  },
  en: {
    submitBtn: "Submit Entry",
    newEntryHeading: "New Entry",
    entriesHeading: "Submitted Entries",
    emptyEntries: "No entries recorded yet.",
    memberCol: "Submitted By",
    statusCol: "Status",
    actionsCol: "Actions",
    statusAll: "All statuses",
    statusPending: "Pending",
    statusApproved: "Approved",
    statusRejected: "Rejected",
    approveBtn: "Approve",
    rejectBtn: "Reject",
    deleteBtn: "Delete",
    exportCsvBtn: "Export CSV",
    postSummaryBtn: "Post Summary to Chat",
    roleOwner: "Owner",
    roleAdmin: "Admin",
    roleMember: "Member",
    personalBadge: "Personal",
    statTotal: "Total",
    statPending: "Pending",
    statApproved: "Approved",
    toastSaved: "Entry saved successfully",
    toastDeleted: "Entry deleted",
    toastApproved: "Entry approved",
    toastRejected: "Entry rejected",
    toastExported: "Exported UTF-8 BOM CSV",
    toastRequiredPrefix: "Please fill in: ",
    summaryHeaderPrefix: "Summary: ",
    summaryTotalLabel: "Total",
    summaryEmptyToast: "No entries to summarize",
    selectPlaceholder: "-- Select --",
  },
  ko: {
    submitBtn: "등록하기",
    newEntryHeading: "새 항목 입력",
    entriesHeading: "등록된 목록",
    emptyEntries: "아직 등록된 항목이 없습니다.",
    memberCol: "작성자",
    statusCol: "상태",
    actionsCol: "작업",
    statusAll: "전체 상태",
    statusPending: "대기 중",
    statusApproved: "승인됨",
    statusRejected: "거부됨",
    approveBtn: "승인",
    rejectBtn: "거부",
    deleteBtn: "삭제",
    exportCsvBtn: "CSV 내보내기",
    postSummaryBtn: "채팅에 요약 보내기",
    roleOwner: "방장",
    roleAdmin: "관리자",
    roleMember: "멤버",
    personalBadge: "개인",
    statTotal: "전체",
    statPending: "대기",
    statApproved: "승인",
    toastSaved: "항목이 저장되었습니다",
    toastDeleted: "항목이 삭제되었습니다",
    toastApproved: "항목을 승인했습니다",
    toastRejected: "항목을 거부했습니다",
    toastExported: "UTF-8 BOM CSV를 내보냈습니다",
    toastRequiredPrefix: "필수 항목을 입력하세요: ",
    summaryHeaderPrefix: "요약: ",
    summaryTotalLabel: "총계",
    summaryEmptyToast: "요약할 항목이 없습니다",
    selectPlaceholder: "-- 선택 --",
  },
};

export function getMiniAppTemplatePresets(locale: UiLanguage = "vi"): MiniAppTemplatePreset[] {
  if (locale === "en") {
    return [
      {
        templateId: "overtime",
        title: "Overtime Registration",
        description:
          "Team members submit overtime shifts and hours; admins review, export CSV, and post summaries.",
        accentColor: TEMPLATE_ACCENT_COLORS.overtime,
        defaultScope: "group",
        enableApproval: true,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "Work Date", type: "date", required: true },
          {
            id: "shift",
            label: "Shift",
            type: "select",
            required: true,
            options: ["Evening (18:00-20:00)", "Late Evening (18:00-21:00)", "Saturday", "Sunday"],
          },
          { id: "hours", label: "Hours", type: "number", required: true, placeholder: "2" },
          {
            id: "reason",
            label: "Reason / Task",
            type: "textarea",
            required: true,
            placeholder: "Describe deliverable or urgent incident...",
          },
        ],
      },
      {
        templateId: "attendance",
        title: "Daily / Shift Attendance",
        description:
          "Fast shift check-in form with arrival time, work mode, and daily team attendance export.",
        accentColor: TEMPLATE_ACCENT_COLORS.attendance,
        defaultScope: "group",
        enableApproval: false,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "Date", type: "date", required: true },
          { id: "checkin_time", label: "Check-in Time", type: "time", required: true },
          {
            id: "shift",
            label: "Shift / Mode",
            type: "select",
            required: true,
            options: ["Morning Shift", "Afternoon Shift", "Night Shift", "Remote / WFH"],
          },
          {
            id: "status_note",
            label: "Status",
            type: "select",
            required: true,
            options: ["On Time", "Late", "Remote", "Leave"],
          },
          { id: "note", label: "Notes", type: "text", required: false, placeholder: "Optional note" },
        ],
      },
      {
        templateId: "lunch_order",
        title: "Team Lunch Order",
        description:
          "Collect lunch choices and meal notes from group members and post the final order breakdown.",
        accentColor: TEMPLATE_ACCENT_COLORS.lunch_order,
        defaultScope: "group",
        enableApproval: false,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "Order Date", type: "date", required: true },
          {
            id: "dish",
            label: "Menu Choice",
            type: "select",
            required: true,
            options: ["Crispy Chicken Rice", "Grilled Pork Rice", "Beef Noodle Soup", "Vegetarian Set", "Other"],
          },
          { id: "quantity", label: "Portions", type: "number", required: true, placeholder: "1" },
          {
            id: "note",
            label: "Dietary Note",
            type: "text",
            required: false,
            placeholder: "Less rice, no scallions...",
          },
        ],
      },
      {
        templateId: "daily_report",
        title: "End-of-Day Report",
        description:
          "Structured daily standup / end-of-day progress log with completed work, blockers, and next plan.",
        accentColor: TEMPLATE_ACCENT_COLORS.daily_report,
        defaultScope: "group",
        enableApproval: false,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "Report Date", type: "date", required: true },
          {
            id: "completed",
            label: "Completed Today",
            type: "textarea",
            required: true,
            placeholder: "Key tasks completed...",
          },
          {
            id: "blockers",
            label: "Blockers / Needs Help",
            type: "textarea",
            required: false,
            placeholder: "None or list blockers...",
          },
          {
            id: "tomorrow",
            label: "Plan for Tomorrow",
            type: "textarea",
            required: true,
            placeholder: "Top priorities for next shift...",
          },
        ],
      },
      {
        templateId: "expense_request",
        title: "Purchase / Expense Request",
        description:
          "Submit purchase or reimbursement proposals with category, amount, admin approval, and CSV export.",
        accentColor: TEMPLATE_ACCENT_COLORS.expense_request,
        defaultScope: "group",
        enableApproval: true,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "Request Date", type: "date", required: true },
          {
            id: "category",
            label: "Category",
            type: "select",
            required: true,
            options: ["Office Supplies", "IT Equipment", "Client Hosting", "Travel", "Other"],
          },
          { id: "amount", label: "Estimated Amount", type: "number", required: true, placeholder: "500000" },
          {
            id: "details",
            label: "Item Details & Vendor",
            type: "textarea",
            required: true,
            placeholder: "Item specs, quantity, vendor quote...",
          },
        ],
      },
    ];
  }

  if (locale === "ko") {
    return [
      {
        templateId: "overtime",
        title: "연장근무 신청",
        description:
          "팀원이 연장근무 날짜와 시간을 신청하고 관리자가 승인/거부 및 CSV 내보내기를 처리합니다.",
        accentColor: TEMPLATE_ACCENT_COLORS.overtime,
        defaultScope: "group",
        enableApproval: true,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "근무 날짜", type: "date", required: true },
          {
            id: "shift",
            label: "근무 시간대",
            type: "select",
            required: true,
            options: ["저녁 (18:00-20:00)", "야간 (18:00-21:00)", "토요일", "일요일"],
          },
          { id: "hours", label: "시간", type: "number", required: true, placeholder: "2" },
          {
            id: "reason",
            label: "사유 / 업무 내용",
            type: "textarea",
            required: true,
            placeholder: "업무 내용을 입력하세요...",
          },
        ],
      },
      {
        templateId: "attendance",
        title: "일일 / 교대 출석 체크",
        description: "출근 시간, 근무 형태, 상태를 빠르게 기록하고 일일 출석 현황을 정리합니다.",
        accentColor: TEMPLATE_ACCENT_COLORS.attendance,
        defaultScope: "group",
        enableApproval: false,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "날짜", type: "date", required: true },
          { id: "checkin_time", label: "체크인 시간", type: "time", required: true },
          {
            id: "shift",
            label: "근무 조",
            type: "select",
            required: true,
            options: ["오전 조", "오후 조", "야간 조", "재택근무"],
          },
          {
            id: "status_note",
            label: "출근 상태",
            type: "select",
            required: true,
            options: ["정상 출근", "지각", "재택", "휴가"],
          },
          { id: "note", label: "비고", type: "text", required: false, placeholder: "선택 메모" },
        ],
      },
      {
        templateId: "lunch_order",
        title: "팀 점심 주문",
        description: "팀원별 점심 메뉴와 요청사항을 모아 한 번에 취합하고 채팅에 공유합니다.",
        accentColor: TEMPLATE_ACCENT_COLORS.lunch_order,
        defaultScope: "group",
        enableApproval: false,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "주문 날짜", type: "date", required: true },
          {
            id: "dish",
            label: "메뉴 선택",
            type: "select",
            required: true,
            options: ["치킨 덮밥", "제육볶음", "쌀국수", "채식 도시락", "기타"],
          },
          { id: "quantity", label: "수량", type: "number", required: true, placeholder: "1" },
          { id: "note", label: "요청사항", type: "text", required: false, placeholder: "밥 적게, 파 빼고..." },
        ],
      },
      {
        templateId: "daily_report",
        title: "일일 마감 보고",
        description: "오늘 완료한 업무, 이슈/지원 필요 사항, 내일 계획을 구조화해 기록합니다.",
        accentColor: TEMPLATE_ACCENT_COLORS.daily_report,
        defaultScope: "group",
        enableApproval: false,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "보고 날짜", type: "date", required: true },
          {
            id: "completed",
            label: "오늘 완료한 업무",
            type: "textarea",
            required: true,
            placeholder: "주요 완료 항목...",
          },
          {
            id: "blockers",
            label: "이슈 / 지원 필요",
            type: "textarea",
            required: false,
            placeholder: "특이사항 없음 또는 이슈 기재...",
          },
          {
            id: "tomorrow",
            label: "내일 계획",
            type: "textarea",
            required: true,
            placeholder: "내일 우선순위 업무...",
          },
        ],
      },
      {
        templateId: "expense_request",
        title: "구매 / 지출 품의",
        description: "항목, 금액, 상세 내역을 제출하고 관리자 승인 및 정산 CSV 내보내기를 지원합니다.",
        accentColor: TEMPLATE_ACCENT_COLORS.expense_request,
        defaultScope: "group",
        enableApproval: true,
        enableCsvExport: true,
        enableChatSummary: true,
        fields: [
          { id: "date", label: "요청 날짜", type: "date", required: true },
          {
            id: "category",
            label: "지출 항목",
            type: "select",
            required: true,
            options: ["사무용품", "IT 장비", "접대비", "출장비", "기타"],
          },
          { id: "amount", label: "예상 금액", type: "number", required: true, placeholder: "100000" },
          {
            id: "details",
            label: "상세 내역 및 업체",
            type: "textarea",
            required: true,
            placeholder: "품목, 수량, 견적 내용...",
          },
        ],
      },
    ];
  }

  // Default: Vietnamese ("vi")
  return [
    {
      templateId: "overtime",
      title: "Đăng ký tăng ca",
      description:
        "Nhân viên đăng ký ngày, ca và số giờ tăng ca; trưởng nhóm duyệt đơn, xuất Excel CSV và gửi tổng hợp vào nhóm.",
      accentColor: TEMPLATE_ACCENT_COLORS.overtime,
      defaultScope: "group",
      enableApproval: true,
      enableCsvExport: true,
      enableChatSummary: true,
      fields: [
        { id: "date", label: "Ngày tăng ca", type: "date", required: true },
        {
          id: "shift",
          label: "Ca làm việc",
          type: "select",
          required: true,
          options: ["Ca tối (18:00-20:00)", "Ca tối (18:00-21:00)", "Thứ 7", "Chủ nhật"],
        },
        { id: "hours", label: "Số giờ", type: "number", required: true, placeholder: "2" },
        {
          id: "reason",
          label: "Lý do / Công việc",
          type: "textarea",
          required: true,
          placeholder: "Mô tả hạng mục cần hoàn thành...",
        },
      ],
    },
    {
      templateId: "attendance",
      title: "Điểm danh ca / ngày",
      description:
        "Điểm danh nhanh theo ngày, giờ vào ca và hình thức làm việc; tổng hợp chuyên cần và xuất bảng Excel.",
      accentColor: TEMPLATE_ACCENT_COLORS.attendance,
      defaultScope: "group",
      enableApproval: false,
      enableCsvExport: true,
      enableChatSummary: true,
      fields: [
        { id: "date", label: "Ngày", type: "date", required: true },
        { id: "checkin_time", label: "Giờ điểm danh", type: "time", required: true },
        {
          id: "shift",
          label: "Ca làm việc",
          type: "select",
          required: true,
          options: ["Ca sáng", "Ca chiều", "Ca tối", "Làm việc từ xa"],
        },
        {
          id: "status_note",
          label: "Trạng thái",
          type: "select",
          required: true,
          options: ["Đúng giờ", "Đi muộn", "Làm từ xa", "Nghỉ phép"],
        },
        { id: "note", label: "Ghi chú", type: "text", required: false, placeholder: "Ghi chú thêm (nếu có)" },
      ],
    },
    {
      templateId: "lunch_order",
      title: "Đặt cơm trưa nhóm",
      description:
        "Thu thập nhanh món ăn, số phần và lưu ý riêng của từng thành viên, chốt đơn gọn và gửi tổng hợp vào nhóm.",
      accentColor: TEMPLATE_ACCENT_COLORS.lunch_order,
      defaultScope: "group",
      enableApproval: false,
      enableCsvExport: true,
      enableChatSummary: true,
      fields: [
        { id: "date", label: "Ngày đặt", type: "date", required: true },
        {
          id: "dish",
          label: "Chọn món",
          type: "select",
          required: true,
          options: ["Cơm gà xối mỡ", "Cơm sườn bì chả", "Bún bò Huế", "Cơm chay", "Món khác"],
        },
        { id: "quantity", label: "Số phần", type: "number", required: true, placeholder: "1" },
        {
          id: "note",
          label: "Ghi chú món",
          type: "text",
          required: false,
          placeholder: "VD: Ít cơm, không hành, thêm canh...",
        },
      ],
    },
    {
      templateId: "daily_report",
      title: "Báo cáo cuối ngày",
      description:
        "Ghi nhận đầu việc đã hoàn thành, vướng mắc cần hỗ trợ và kế hoạch ngày mai cho cả nhóm.",
      accentColor: TEMPLATE_ACCENT_COLORS.daily_report,
      defaultScope: "group",
      enableApproval: false,
      enableCsvExport: true,
      enableChatSummary: true,
      fields: [
        { id: "date", label: "Ngày báo cáo", type: "date", required: true },
        {
          id: "completed",
          label: "Việc đã hoàn thành",
          type: "textarea",
          required: true,
          placeholder: "Liệt kê các đầu việc đã xong trong ngày...",
        },
        {
          id: "blockers",
          label: "Vướng mắc / Cần hỗ trợ",
          type: "textarea",
          required: false,
          placeholder: "Không có hoặc nêu rõ vấn đề cần phối hợp...",
        },
        {
          id: "tomorrow",
          label: "Kế hoạch ngày mai",
          type: "textarea",
          required: true,
          placeholder: "Các ưu tiên chính cho ngày tiếp theo...",
        },
      ],
    },
    {
      templateId: "expense_request",
      title: "Đề xuất mua sắm / chi phí",
      description:
        "Gửi đề xuất mua sắm hoặc thanh toán chi phí theo hạng mục, hỗ trợ duyệt của quản lý và xuất CSV kế toán.",
      accentColor: TEMPLATE_ACCENT_COLORS.expense_request,
      defaultScope: "group",
      enableApproval: true,
      enableCsvExport: true,
      enableChatSummary: true,
      fields: [
        { id: "date", label: "Ngày đề xuất", type: "date", required: true },
        {
          id: "category",
          label: "Hạng mục chi phí",
          type: "select",
          required: true,
          options: ["Văn phòng phẩm", "Thiết bị IT", "Tiếp khách", "Công tác phí", "Khác"],
        },
        { id: "amount", label: "Số tiền dự kiến (VNĐ)", type: "number", required: true, placeholder: "500000" },
        {
          id: "details",
          label: "Mô tả chi tiết & nhà cung cấp",
          type: "textarea",
          required: true,
          placeholder: "Ghi rõ tên hàng, số lượng, đơn giá hoặc link báo giá nội bộ...",
        },
      ],
    },
  ];
}

export function createDefaultTemplateConfig(
  templateId: MiniAppTemplateId,
  opts?: { scope?: "group" | "personal"; locale?: UiLanguage },
): MiniAppTemplateConfig {
  const locale = opts?.locale ?? "vi";
  const presets = getMiniAppTemplatePresets(locale);
  const preset = presets.find((p) => p.templateId === templateId) ?? presets[0];
  return {
    templateId: preset.templateId,
    title: preset.title,
    description: preset.description,
    author: "Teza Quick Builder",
    version: "1.0.0",
    scope: opts?.scope ?? preset.defaultScope,
    fields: preset.fields.map((f) => ({
      ...f,
      options: f.options ? [...f.options] : undefined,
    })),
    enableApproval: preset.enableApproval,
    enableCsvExport: preset.enableCsvExport,
    enableChatSummary: preset.enableChatSummary,
    accentColor: preset.accentColor,
    locale,
  };
}

function stripDiacriticsAscii(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function sanitizeControlChars(raw: string, allowMultiline = false): string {
  return allowMultiline
    ? raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    : raw.replace(/[\x00-\x1f\x7f]/g, " ");
}

function sanitizeFieldId(raw: string, fallbackIndex: number): string {
  const base = stripDiacriticsAscii(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return base || `field_${fallbackIndex + 1}`;
}

export function deriveValidMiniAppId(title: string, templateId: MiniAppTemplateId): string {
  const slug = stripDiacriticsAscii(title || templateId)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/, "");
  const fallbackSlug = templateId.replace(/_/g, "-");
  const core = slug.length >= 2 ? slug : fallbackSlug;
  let candidate = `local.form.${core}`;
  candidate = candidate
    .replace(/\.{2,}/g, ".")
    .replace(/[.-]+$/, "")
    .slice(0, 63)
    .replace(/[.-]+$/, "");
  if (!VALID_APP_ID_RE.test(candidate) || RESERVED_APP_IDS.has(candidate)) {
    return `local.form.${fallbackSlug}`;
  }
  return candidate;
}

export function sanitizeMiniAppId(
  explicitId: string | undefined,
  title: string,
  templateId: MiniAppTemplateId,
): string {
  const cleaned = (explicitId || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64)
    .replace(/[.-]+$/, "");
  if (cleaned && VALID_APP_ID_RE.test(cleaned) && !RESERVED_APP_IDS.has(cleaned)) {
    return cleaned;
  }
  return deriveValidMiniAppId(title, templateId);
}

export function computeTemplatePermissions(
  config: Pick<MiniAppTemplateConfig, "scope" | "enableCsvExport" | "enableChatSummary">,
): string[] {
  const perms: string[] = ["theme:read"];
  if (config.scope === "personal") {
    perms.push("storage:local");
  } else {
    perms.push("group:info", "group:db");
  }
  if (config.enableChatSummary) {
    perms.push("chat:post_summary");
  }
  if (config.enableCsvExport) {
    perms.push("ui:export_csv");
  }
  perms.push("ui:toast");
  return perms;
}

export function validateTemplateConfig(config: MiniAppTemplateConfig): string[] {
  const errors: string[] = [];
  const title = sanitizeControlChars(config.title || "").trim();
  if (!title) {
    errors.push("TITLE_REQUIRED");
  } else if (title.length > 80) {
    errors.push("TITLE_TOO_LONG");
  }
  if (!Array.isArray(config.fields) || config.fields.length === 0) {
    errors.push("FIELDS_REQUIRED");
  } else {
    const hasValidField = config.fields.some((f) => sanitizeControlChars(f.label || "").trim().length > 0);
    if (!hasValidField) {
      errors.push("FIELD_LABEL_REQUIRED");
    }
    for (const f of config.fields) {
      if (f.type === "select") {
        const opts = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
        if (opts.length === 0) {
          errors.push("SELECT_OPTIONS_REQUIRED");
          break;
        }
      }
    }
  }
  if (config.version && !VALID_SEMVER_RE.test(config.version.trim())) {
    errors.push("INVALID_VERSION");
  }
  return errors;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildTemplateIconSvg(templateId: MiniAppTemplateId, accentColor: string): string {
  const color = SAFE_HEX_COLOR_RE.test(accentColor)
    ? accentColor
    : TEMPLATE_ACCENT_COLORS[templateId] ?? "#CFA13A";

  const glyphByTemplate: Record<MiniAppTemplateId, string> = {
    overtime:
      '<circle cx="32" cy="32" r="16" stroke="#FFFFFF" stroke-width="3"/><path d="M32 22v10l7 4" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
    attendance:
      '<rect x="16" y="14" width="32" height="36" rx="5" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="2.5"/><path d="M24 33l5 5 11-12" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
    lunch_order:
      '<circle cx="32" cy="34" r="14" fill="#FFFFFF" fill-opacity="0.18" stroke="#FFFFFF" stroke-width="2.8"/><path d="M22 20c0-3 2-5 5-5h10c3 0 5 2 5 5" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round"/>',
    daily_report:
      '<rect x="15" y="13" width="34" height="38" rx="6" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="2.5"/><line x1="22" y1="24" x2="42" y2="24" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round"/><line x1="22" y1="33" x2="42" y2="33" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round"/><line x1="22" y1="42" x2="34" y2="42" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round"/>',
    expense_request:
      '<rect x="14" y="18" width="36" height="28" rx="6" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFFFFF" stroke-width="2.5"/><line x1="14" y1="27" x2="50" y2="27" stroke="#FFFFFF" stroke-width="2.5"/><circle cx="24" cy="37" r="3" fill="#FFFFFF"/><line x1="32" y1="37" x2="43" y2="37" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round"/>',
  };

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">',
    `  <rect width="64" height="64" rx="16" fill="${color}"/>`,
    `  ${glyphByTemplate[templateId]}`,
    "</svg>",
    "",
  ].join("\n");
}

function buildTemplateIndexHtml(title: string, description: string, strings: GeneratedAppStrings, opts: {
  enableApproval: boolean;
  enableCsvExport: boolean;
  enableChatSummary: boolean;
  locale: UiLanguage;
}): string {
  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);

  const filterSelectHtml = opts.enableApproval
    ? [
        '          <select id="filterStatus" class="tz-select" style="width:auto">',
        `            <option value="all">${escapeHtml(strings.statusAll)}</option>`,
        `            <option value="pending">${escapeHtml(strings.statusPending)}</option>`,
        `            <option value="approved">${escapeHtml(strings.statusApproved)}</option>`,
        `            <option value="rejected">${escapeHtml(strings.statusRejected)}</option>`,
        "          </select>",
      ].join("\n")
    : "";

  const statsHtml = opts.enableApproval
    ? [
        '      <div class="tz-grid-2">',
        '        <div class="tz-card" style="padding:8px 10px">',
        `          <div class="tz-label">${escapeHtml(strings.statTotal)}</div>`,
        '          <div id="statTotal" style="font-size:18px;font-weight:700">0</div>',
        "        </div>",
        '        <div class="tz-card" style="padding:8px 10px">',
        `          <div class="tz-label">${escapeHtml(strings.statPending)} / ${escapeHtml(strings.statApproved)}</div>`,
        '          <div style="font-size:18px;font-weight:700"><span id="statPending">0</span> / <span id="statApproved">0</span></div>',
        "        </div>",
        "      </div>",
      ].join("\n")
    : [
        '      <div class="tz-row-between">',
        `        <span class="tz-label">${escapeHtml(strings.statTotal)}: <strong id="statTotal">0</strong></span>`,
        "      </div>",
      ].join("\n");

  const actionButtons: string[] = [];
  if (opts.enableCsvExport) {
    actionButtons.push(
      `        <button id="exportCsvBtn" class="tz-btn" type="button">${escapeHtml(strings.exportCsvBtn)}</button>`,
    );
  }
  if (opts.enableChatSummary) {
    actionButtons.push(
      `        <button id="postSummaryBtn" class="tz-btn tz-btn-primary tz-grow" type="button">${escapeHtml(strings.postSummaryBtn)}</button>`,
    );
  }
  const footerActionsHtml =
    actionButtons.length > 0
      ? ['      <div class="tz-row">', ...actionButtons, "      </div>"].join("\n")
      : "";

  return [
    "<!doctype html>",
    `<html lang="${opts.locale}">`,
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${safeTitle}</title>`,
    '  <link rel="stylesheet" href="teza-app://_sdk/teza-ui.css" />',
    "</head>",
    "<body>",
    '  <main class="tz-app">',
    '    <header class="tz-header">',
    "      <div>",
    `        <h1 class="tz-title">${safeTitle}</h1>`,
    `        <p id="headerMeta" class="tz-subtitle">${safeDesc}</p>`,
    "      </div>",
    '      <span id="roleBadge" class="tz-badge"></span>',
    "    </header>",
    "",
    '    <section class="tz-card tz-stack">',
    `      <div class="tz-label">${escapeHtml(strings.newEntryHeading)}</div>`,
    '      <form id="entryForm" class="tz-stack">',
    '        <div id="formFields" class="tz-stack"></div>',
    '        <div class="tz-row">',
    `          <button id="submitBtn" class="tz-btn tz-btn-primary tz-grow" type="submit">${escapeHtml(strings.submitBtn)}</button>`,
    "        </div>",
    "      </form>",
    "    </section>",
    "",
    '    <section class="tz-card tz-stack">',
    '      <div class="tz-row-between">',
    `        <span class="tz-label">${escapeHtml(strings.entriesHeading)}</span>`,
    filterSelectHtml,
    "      </div>",
    statsHtml,
    '      <div class="tz-table-wrap">',
    '        <table class="tz-table">',
    '          <thead id="tableHead"></thead>',
    '          <tbody id="tableBody"></tbody>',
    "        </table>",
    "      </div>",
    `      <div id="emptyState" class="tz-empty" hidden>${escapeHtml(strings.emptyEntries)}</div>`,
    footerActionsHtml,
    "    </section>",
    "  </main>",
    '  <script src="app.js" defer></script>',
    "</body>",
    "</html>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function buildTemplateAppJs(params: {
  appId: string;
  title: string;
  scope: "group" | "personal";
  fields: MiniAppTemplateField[];
  enableApproval: boolean;
  enableCsvExport: boolean;
  enableChatSummary: boolean;
  strings: GeneratedAppStrings;
}): string {
  const isGroup = params.scope === "group";
  const embeddedConfig = JSON.stringify({
    appId: params.appId,
    title: params.title,
    scope: params.scope,
    enableApproval: params.enableApproval,
    fields: params.fields.map((f) => ({
      id: f.id,
      label: f.label,
      type: f.type,
      required: Boolean(f.required),
      placeholder: f.placeholder || "",
      options: f.type === "select" ? (f.options || []).filter(Boolean) : [],
    })),
    strings: params.strings,
  })
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  const storageReadWriteCode = isGroup
    ? `
  async function loadIdentity() {
    try {
      var info = await Teza.group.getInfo();
      if (info && typeof info === 'object') {
        state.actorUid = String(info.myUid || 'me');
        state.actorName = String(info.myName || info.myUid || 'Member');
        state.actorRole = String(info.myRole || 'member');
        state.groupName = String(info.name || '');
      }
    } catch (_) {
      state.actorRole = 'member';
    }
    renderHeader();
  }

  async function loadEntries() {
    try {
      var raw = await Teza.groupDb.list('entries');
      state.entries = normalizeList(raw);
    } catch (_) {
      state.entries = [];
    }
    renderTable();
  }

  async function saveRecord(recordId, payload) {
    await Teza.groupDb.put('entries', recordId, payload);
    await loadEntries();
  }

  async function removeRecord(recordId) {
    await Teza.groupDb.delete('entries', recordId);
    await loadEntries();
  }

  function subscribeLiveUpdates() {
    if (Teza.groupDb && typeof Teza.groupDb.onChange === 'function') {
      Teza.groupDb.onChange(function () {
        loadEntries();
      });
    }
  }
`
    : `
  async function loadIdentity() {
    state.actorUid = 'me';
    state.actorName = CONFIG.strings.personalBadge;
    state.actorRole = 'owner';
    state.groupName = '';
    renderHeader();
  }

  async function loadEntries() {
    try {
      var saved = await Teza.local.get('entries');
      state.entries = normalizeList(saved);
    } catch (_) {
      state.entries = [];
    }
    renderTable();
  }

  async function saveRecord(recordId, payload) {
    var next = state.entries.filter(function (item) {
      return item.recordId !== recordId;
    });
    next.unshift({
      recordId: recordId,
      payload: payload,
      updatedByName: state.actorName,
      updatedAtMs: Date.now()
    });
    await Teza.local.set('entries', next);
    state.entries = next;
    renderTable();
  }

  async function removeRecord(recordId) {
    var next = state.entries.filter(function (item) {
      return item.recordId !== recordId;
    });
    await Teza.local.set('entries', next);
    state.entries = next;
    renderTable();
  }

  function subscribeLiveUpdates() {}
`;

  const csvExportCode = params.enableCsvExport
    ? `
  if (el.exportCsvBtn) {
    el.exportCsvBtn.addEventListener('click', async function () {
      var list = getFilteredEntries();
      var headers = [];
      if (CONFIG.scope === 'group') {
        headers.push(CONFIG.strings.memberCol);
      }
      for (var i = 0; i < CONFIG.fields.length; i++) {
        headers.push(CONFIG.fields[i].label);
      }
      if (CONFIG.enableApproval) {
        headers.push(CONFIG.strings.statusCol);
      }
      var rows = list.map(function (rec) {
        var p = rec.payload || {};
        var row = [];
        if (CONFIG.scope === 'group') {
          row.push(p.submittedByName || rec.updatedByName || p.submittedByUid || '');
        }
        for (var j = 0; j < CONFIG.fields.length; j++) {
          var fid = CONFIG.fields[j].id;
          row.push(p.values && p.values[fid] !== undefined ? String(p.values[fid]) : '');
        }
        if (CONFIG.enableApproval) {
          row.push(statusLabel(p.status));
        }
        return row;
      });
      var filename = CONFIG.appId.replace(/[^a-z0-9.-]+/gi, '-') + '-' + todayIso() + '.csv';
      await Teza.ui.exportCsv(filename, headers, rows);
      await Teza.ui.toast(CONFIG.strings.toastExported, 'success');
    });
  }
`
    : "";

  const chatSummaryCode = params.enableChatSummary
    ? `
  if (el.postSummaryBtn) {
    el.postSummaryBtn.addEventListener('click', async function () {
      var list = getFilteredEntries();
      if (list.length === 0) {
        await Teza.ui.toast(CONFIG.strings.summaryEmptyToast, 'warn');
        return;
      }
      var lines = [];
      lines.push('[' + CONFIG.strings.summaryHeaderPrefix + CONFIG.title + '] (' + list.length + ')');
      for (var i = 0; i < list.length; i++) {
        var rec = list[i];
        var p = rec.payload || {};
        var parts = [];
        if (CONFIG.scope === 'group') {
          parts.push(p.submittedByName || rec.updatedByName || p.submittedByUid || '-');
        }
        for (var j = 0; j < CONFIG.fields.length; j++) {
          var f = CONFIG.fields[j];
          var val = p.values && p.values[f.id] !== undefined ? String(p.values[f.id]).trim() : '';
          if (val) {
            parts.push(f.label + ': ' + val);
          }
        }
        if (CONFIG.enableApproval) {
          parts.push('[' + statusLabel(p.status) + ']');
        }
        lines.push((i + 1) + '. ' + parts.join(' | '));
      }
      lines.push(CONFIG.strings.summaryTotalLabel + ': ' + list.length);
      await Teza.chat.postSummary(lines.join('\\n'));
    });
  }
`
    : "";

  return `(function () {
  'use strict';

  var CONFIG = ${embeddedConfig};

  function todayIso() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function nowTimeHm() {
    var d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  var state = {
    actorUid: 'me',
    actorName: '',
    actorRole: 'member',
    groupName: '',
    entries: []
  };

  var el = {
    headerMeta: document.getElementById('headerMeta'),
    roleBadge: document.getElementById('roleBadge'),
    entryForm: document.getElementById('entryForm'),
    formFields: document.getElementById('formFields'),
    filterStatus: document.getElementById('filterStatus'),
    statTotal: document.getElementById('statTotal'),
    statPending: document.getElementById('statPending'),
    statApproved: document.getElementById('statApproved'),
    tableHead: document.getElementById('tableHead'),
    tableBody: document.getElementById('tableBody'),
    emptyState: document.getElementById('emptyState'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    postSummaryBtn: document.getElementById('postSummaryBtn')
  };

  var fieldInputs = {};

  function isAdmin() {
    return CONFIG.scope === 'personal' || state.actorRole === 'owner' || state.actorRole === 'admin';
  }

  function statusLabel(status) {
    if (status === 'approved') return CONFIG.strings.statusApproved;
    if (status === 'rejected') return CONFIG.strings.statusRejected;
    return CONFIG.strings.statusPending;
  }

  function statusBadgeClass(status) {
    if (status === 'approved') return 'tz-badge tz-badge-success';
    if (status === 'rejected') return 'tz-badge tz-badge-danger';
    return 'tz-badge tz-badge-warn';
  }

  function normalizeList(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (!item || typeof item !== 'object') continue;
      if (item.recordId && item.payload && typeof item.payload === 'object') {
        out.push({
          recordId: String(item.recordId),
          payload: item.payload,
          updatedByName: String(item.updatedByName || ''),
          updatedAtMs: Number(item.updatedAtMs || item.payload.createdAt || 0)
        });
      } else {
        var rid = String(item._id || item.recordId || ('rec_' + i));
        out.push({
          recordId: rid,
          payload: item.payload && typeof item.payload === 'object' ? item.payload : item,
          updatedByName: String(item.submittedByName || ''),
          updatedAtMs: Number(item._updatedAt || item.createdAt || 0)
        });
      }
    }
    out.sort(function (a, b) {
      return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
    });
    return out;
  }

  function renderHeader() {
    if (CONFIG.scope === 'group') {
      if (state.groupName) {
        el.headerMeta.textContent = state.groupName + ' • ' + state.actorName;
      }
      if (state.actorRole === 'owner') {
        el.roleBadge.textContent = CONFIG.strings.roleOwner;
        el.roleBadge.className = 'tz-badge tz-badge-info';
      } else if (state.actorRole === 'admin') {
        el.roleBadge.textContent = CONFIG.strings.roleAdmin;
        el.roleBadge.className = 'tz-badge tz-badge-info';
      } else {
        el.roleBadge.textContent = CONFIG.strings.roleMember;
        el.roleBadge.className = 'tz-badge';
      }
    } else {
      el.roleBadge.textContent = CONFIG.strings.personalBadge;
      el.roleBadge.className = 'tz-badge tz-badge-info';
    }
  }

  function buildForm() {
    el.formFields.textContent = '';
    fieldInputs = {};
    for (var i = 0; i < CONFIG.fields.length; i++) {
      var field = CONFIG.fields[i];
      var wrap = document.createElement('div');
      wrap.className = 'tz-field';

      var label = document.createElement('label');
      label.className = 'tz-label';
      label.setAttribute('for', 'f_' + field.id);
      label.textContent = field.label + (field.required ? ' *' : '');
      wrap.appendChild(label);

      var input;
      if (field.type === 'textarea') {
        input = document.createElement('textarea');
        input.className = 'tz-textarea';
        if (field.placeholder) input.placeholder = field.placeholder;
      } else if (field.type === 'select') {
        input = document.createElement('select');
        input.className = 'tz-select';
        if (!field.required) {
          var emptyOpt = document.createElement('option');
          emptyOpt.value = '';
          emptyOpt.textContent = CONFIG.strings.selectPlaceholder;
          input.appendChild(emptyOpt);
        }
        var opts = Array.isArray(field.options) ? field.options : [];
        for (var j = 0; j < opts.length; j++) {
          var opt = document.createElement('option');
          opt.value = opts[j];
          opt.textContent = opts[j];
          input.appendChild(opt);
        }
      } else {
        input = document.createElement('input');
        input.className = 'tz-input';
        input.type = field.type === 'number' || field.type === 'date' || field.type === 'time' ? field.type : 'text';
        if (field.type === 'number') {
          input.step = 'any';
        }
        if (field.type === 'date') {
          input.value = todayIso();
        }
        if (field.type === 'time') {
          input.value = nowTimeHm();
        }
        if (field.placeholder) {
          input.placeholder = field.placeholder;
        }
      }
      input.id = 'f_' + field.id;
      if (field.required) {
        input.required = true;
      }
      wrap.appendChild(input);
      el.formFields.appendChild(wrap);
      fieldInputs[field.id] = input;
    }
  }

  function buildTableHead() {
    el.tableHead.textContent = '';
    var tr = document.createElement('tr');
    if (CONFIG.scope === 'group') {
      var thMember = document.createElement('th');
      thMember.textContent = CONFIG.strings.memberCol;
      tr.appendChild(thMember);
    }
    for (var i = 0; i < CONFIG.fields.length; i++) {
      var th = document.createElement('th');
      th.textContent = CONFIG.fields[i].label;
      tr.appendChild(th);
    }
    if (CONFIG.enableApproval) {
      var thStatus = document.createElement('th');
      thStatus.textContent = CONFIG.strings.statusCol;
      tr.appendChild(thStatus);
    }
    var thActions = document.createElement('th');
    thActions.textContent = CONFIG.strings.actionsCol;
    tr.appendChild(thActions);
    el.tableHead.appendChild(tr);
  }

  function getFilteredEntries() {
    var statusFilter = el.filterStatus ? el.filterStatus.value : 'all';
    return state.entries.filter(function (rec) {
      if (!CONFIG.enableApproval || statusFilter === 'all') return true;
      var st = (rec.payload && rec.payload.status) || 'pending';
      return st === statusFilter;
    });
  }

  function renderTable() {
    var list = getFilteredEntries();
    el.tableBody.textContent = '';

    var pendingCount = 0;
    var approvedCount = 0;
    for (var k = 0; k < state.entries.length; k++) {
      var stAll = (state.entries[k].payload && state.entries[k].payload.status) || 'pending';
      if (stAll === 'pending') pendingCount += 1;
      if (stAll === 'approved') approvedCount += 1;
    }
    if (el.statTotal) el.statTotal.textContent = String(list.length);
    if (el.statPending) el.statPending.textContent = String(pendingCount);
    if (el.statApproved) el.statApproved.textContent = String(approvedCount);
    if (el.emptyState) el.emptyState.hidden = list.length > 0;

    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      var p = rec.payload || {};
      var vals = p.values && typeof p.values === 'object' ? p.values : {};
      var tr = document.createElement('tr');

      if (CONFIG.scope === 'group') {
        var tdMember = document.createElement('td');
        tdMember.textContent = String(p.submittedByName || rec.updatedByName || p.submittedByUid || '');
        tr.appendChild(tdMember);
      }

      for (var j = 0; j < CONFIG.fields.length; j++) {
        var f = CONFIG.fields[j];
        var td = document.createElement('td');
        td.textContent = vals[f.id] !== undefined && vals[f.id] !== null ? String(vals[f.id]) : '';
        tr.appendChild(td);
      }

      if (CONFIG.enableApproval) {
        var tdStatus = document.createElement('td');
        var badge = document.createElement('span');
        badge.className = statusBadgeClass(p.status);
        badge.textContent = statusLabel(p.status);
        tdStatus.appendChild(badge);
        tr.appendChild(tdStatus);
      }

      var tdAct = document.createElement('td');
      var actWrap = document.createElement('div');
      actWrap.className = 'tz-row';

      if (CONFIG.enableApproval && isAdmin()) {
        if (p.status !== 'approved') {
          (function (targetRec) {
            var appBtn = document.createElement('button');
            appBtn.type = 'button';
            appBtn.className = 'tz-btn tz-btn-sm tz-btn-primary';
            appBtn.textContent = CONFIG.strings.approveBtn;
            appBtn.addEventListener('click', function () {
              reviewEntry(targetRec, 'approved');
            });
            actWrap.appendChild(appBtn);
          })(rec);
        }
        if (p.status !== 'rejected') {
          (function (targetRec) {
            var rejBtn = document.createElement('button');
            rejBtn.type = 'button';
            rejBtn.className = 'tz-btn tz-btn-sm tz-btn-danger';
            rejBtn.textContent = CONFIG.strings.rejectBtn;
            rejBtn.addEventListener('click', function () {
              reviewEntry(targetRec, 'rejected');
            });
            actWrap.appendChild(rejBtn);
          })(rec);
        }
      }

      var canDelete = isAdmin() || p.submittedByUid === state.actorUid;
      if (canDelete) {
        (function (targetRec) {
          var delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'tz-btn tz-btn-sm tz-btn-ghost';
          delBtn.textContent = CONFIG.strings.deleteBtn;
          delBtn.addEventListener('click', async function () {
            await removeRecord(targetRec.recordId);
            await Teza.ui.toast(CONFIG.strings.toastDeleted, 'info');
          });
          actWrap.appendChild(delBtn);
        })(rec);
      }

      tdAct.appendChild(actWrap);
      tr.appendChild(tdAct);
      el.tableBody.appendChild(tr);
    }
  }

  async function reviewEntry(rec, nextStatus) {
    var payload = Object.assign({}, rec.payload || {}, {
      status: nextStatus,
      reviewedBy: state.actorName || state.actorUid,
      reviewedAt: Date.now()
    });
    await saveRecord(rec.recordId, payload);
    await Teza.ui.toast(
      nextStatus === 'approved' ? CONFIG.strings.toastApproved : CONFIG.strings.toastRejected,
      nextStatus === 'approved' ? 'success' : 'warn'
    );
  }
${storageReadWriteCode}
  el.entryForm.addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var values = {};
    for (var i = 0; i < CONFIG.fields.length; i++) {
      var f = CONFIG.fields[i];
      var input = fieldInputs[f.id];
      var val = input ? String(input.value || '').trim() : '';
      if (f.required && !val) {
        await Teza.ui.toast(CONFIG.strings.toastRequiredPrefix + f.label, 'warn');
        if (input && typeof input.focus === 'function') input.focus();
        return;
      }
      values[f.id] = val;
    }

    var recordId = 'rec_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    var payload = {
      values: values,
      status: CONFIG.enableApproval ? 'pending' : 'approved',
      submittedByUid: state.actorUid,
      submittedByName: state.actorName || state.actorUid,
      createdAt: Date.now()
    };
    await saveRecord(recordId, payload);
    await Teza.ui.toast(CONFIG.strings.toastSaved, 'success');

    for (var j = 0; j < CONFIG.fields.length; j++) {
      var field = CONFIG.fields[j];
      var ctrl = fieldInputs[field.id];
      if (!ctrl) continue;
      if (field.type === 'text' || field.type === 'textarea' || field.type === 'number') {
        ctrl.value = '';
      }
    }
  });

  if (el.filterStatus) {
    el.filterStatus.addEventListener('change', function () {
      renderTable();
    });
  }
${csvExportCode}${chatSummaryCode}
  async function init() {
    buildForm();
    buildTableHead();
    await loadIdentity();
    await loadEntries();
    subscribeLiveUpdates();
  }

  init();
})();
`;
}

export function buildMiniAppFromTemplate(
  config: MiniAppTemplateConfig,
): BuiltMiniAppTemplateResult {
  const locale: UiLanguage = config.locale ?? "vi";
  const strings = GENERATED_STRINGS[locale] ?? GENERATED_STRINGS.vi;

  const cleanTitle =
    sanitizeControlChars(config.title || "").trim().slice(0, 80) ||
    createDefaultTemplateConfig(config.templateId, { locale }).title;
  const cleanDescription = sanitizeControlChars(config.description || "", true)
    .trim()
    .slice(0, 400);
  const cleanAuthor =
    sanitizeControlChars(config.author || "Teza Quick Builder")
      .trim()
      .slice(0, 80) || "Teza Quick Builder";
  const rawVersion = (config.version || "1.0.0").trim();
  const cleanVersion = VALID_SEMVER_RE.test(rawVersion) ? rawVersion : "1.0.0";
  const scope: MiniAppScope = config.scope === "personal" ? "personal" : "group";
  const appId = sanitizeMiniAppId(config.appId, cleanTitle, config.templateId);

  // Deduplicate & sanitize fields
  const seenFieldIds = new Set<string>();
  const normalizedFields: MiniAppTemplateField[] = (
    Array.isArray(config.fields) && config.fields.length > 0
      ? config.fields
      : createDefaultTemplateConfig(config.templateId, { locale }).fields
  ).map((raw, idx) => {
    let fid = sanitizeFieldId(raw.id || raw.label, idx);
    while (seenFieldIds.has(fid)) {
      fid = `${fid}_${idx + 1}`;
    }
    seenFieldIds.add(fid);
    const label = sanitizeControlChars(raw.label || "").trim().slice(0, 60) || `Field ${idx + 1}`;
    const type: MiniAppTemplateFieldType =
      raw.type === "textarea" ||
      raw.type === "number" ||
      raw.type === "date" ||
      raw.type === "time" ||
      raw.type === "select"
        ? raw.type
        : "text";
    const options =
      type === "select"
        ? (raw.options ?? [])
            .map((o) => sanitizeControlChars(o).trim())
            .filter(Boolean)
        : undefined;
    return {
      id: fid,
      label,
      type,
      required: Boolean(raw.required),
      placeholder: raw.placeholder ? sanitizeControlChars(raw.placeholder).trim().slice(0, 100) : undefined,
      options: type === "select" && (!options || options.length === 0) ? ["Option 1"] : options,
    };
  });

  const permissions = computeTemplatePermissions({
    scope,
    enableCsvExport: Boolean(config.enableCsvExport),
    enableChatSummary: Boolean(config.enableChatSummary),
  });

  const manifest: MiniAppManifestDto = {
    schemaVersion: 1,
    id: appId,
    name: cleanTitle,
    version: cleanVersion,
    author: cleanAuthor,
    description: cleanDescription,
    scope,
    placements: ["side-panel", "full"],
    entry: "index.html",
    icon: "icon.svg",
    permissions,
    networkAllowlist: [],
  };

  const accentColor =
    config.accentColor && SAFE_HEX_COLOR_RE.test(config.accentColor)
      ? config.accentColor
      : TEMPLATE_ACCENT_COLORS[config.templateId] ?? "#CFA13A";

  const files: Record<string, string> = {
    "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "index.html": buildTemplateIndexHtml(cleanTitle, cleanDescription, strings, {
      enableApproval: Boolean(config.enableApproval),
      enableCsvExport: Boolean(config.enableCsvExport),
      enableChatSummary: Boolean(config.enableChatSummary),
      locale,
    }),
    "app.js": buildTemplateAppJs({
      appId,
      title: cleanTitle,
      scope,
      fields: normalizedFields,
      enableApproval: Boolean(config.enableApproval),
      enableCsvExport: Boolean(config.enableCsvExport),
      enableChatSummary: Boolean(config.enableChatSummary),
      strings,
    }),
    "icon.svg": buildTemplateIconSvg(config.templateId, accentColor),
  };

  return {
    manifest,
    permissions,
    files,
  };
}
