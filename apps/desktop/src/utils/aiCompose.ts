import type { UiLanguage } from "../i18n/types.ts";
import type { AiComposedMessageDto } from "./automationHelpers.ts";
import { adjustStyleSpansForEdit } from "./richText.ts";

export type ComposeAction = "draft" | "schedule" | "send";
export type ComposePreview = "text" | "card";

export interface ComposeDraft {
  preset: string;
  recipientName: string;
  instruction: string;
  message: AiComposedMessageDto | null;
}

export interface CardHandoff {
  preset: string;
  recipientName: string;
  instruction: string;
  composedText: string;
}

export function resolveComposeRequest(preset: string, instruction: string) {
  const folded = instruction.toLowerCase().normalize("NFC").replace(/đọc/gu, "read")
    .normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").normalize("NFC").replace(/\s+/gu, " ");
  const explicitCouplet = /\b(?:cau doi|couplets?)\b|대련|대구시|대구법|춘련/u.test(folded);
  const vertical = /\b(?:doc|(?:tu )?tren (?:xuong|den duoi)|vertical(?:ly)?|top[ -]to[ -]bottom)\b|세로|위에서\s*아래/u.test(folded);
  const textOnly = /\b(?:chi (?:gui |dung )?(?:tin )?chu|khong (?:viet |xep )?doc|text[ -]only|not vertical)\b|텍스트만|세로가 아닌/u.test(folded);
  const couplet = preset === "couplet" || (explicitCouplet && (preset === "custom" || vertical));
  const preview: ComposePreview = couplet && vertical && !textOnly ? "card" : "text";
  return { preset: couplet ? "couplet" : preset, preview };
}

export function editComposedText(previous: AiComposedMessageDto | null, text: string): AiComposedMessageDto {
  if (previous?.text === text) return previous;
  return {
    text,
    text_styles: previous ? adjustStyleSpansForEdit(previous.text, text, previous.text_styles) : [],
  };
}

export function restoreCardDraft(previous: ComposeDraft, card: CardHandoff): ComposeDraft {
  return {
    preset: card.preset,
    recipientName: card.recipientName,
    instruction: card.instruction,
    message: editComposedText(previous.message, card.composedText),
  };
}

export function composeTextMessage(draft: ComposeDraft, dedication: string): AiComposedMessageDto | null {
  const { message } = draft;
  if (!message || draft.preset !== "couplet" || !draft.recipientName.trim() || !dedication) return message;
  return {
    text: `${dedication}\n${message.text}`,
    text_styles: [
      { start: 0, len: dedication.length, st: "b" },
      ...message.text_styles.map((span) => ({ ...span, start: span.start + dedication.length + 1 })),
    ],
  };
}

export function composeActionLabel(action: ComposeAction, destination: string, lang: UiLanguage): string {
  if (action === "schedule") return { vi: "Đưa vào lịch", en: "Add to schedule", ko: "예약에 추가" }[lang];
  if (action === "draft") return { vi: "Thay bản nháp", en: "Replace draft", ko: "초안 바꾸기" }[lang];
  return { vi: `Gửi cho ${destination}`, en: `Send to ${destination}`, ko: `${destination}님에게 보내기` }[lang];
}
