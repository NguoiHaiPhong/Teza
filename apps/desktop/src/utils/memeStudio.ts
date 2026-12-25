import type { UiLanguage } from "../i18n/types.ts";
import type { AiConfigDto } from "../types.ts";
import { isValidHttpsApiBaseUrl, type AiComposedMessageDto } from "./automationHelpers.ts";
import { MEME_CAPTION_LIMIT } from "./memeRenderer.ts";

export const MEME_TONES = ["funny", "dry", "cute", "office"] as const;
export type MemeTone = typeof MEME_TONES[number];
export type MemePair = { top: string; bottom: string };
export const MEME_PROMPT_LIMIT = 600;
export const MEME_REQUEST_LIMIT = 3;

const hidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/u;

export function visibleMemeText(value: string): boolean {
  return !hidden.test(value) && /[^\s\p{C}\p{M}\u2800\u3164]/u.test(value);
}

function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  let prefix = "";
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (prefix.length + segment.length >= limit) break;
    prefix += segment;
  }
  return prefix.trimEnd() + "…";
}

export function seedMemeStudio(text: string) {
  const original = text.trim().replace(/\r\n?/g, "\n");
  const instruction = excerpt(original, MEME_PROMPT_LIMIT);
  const lines = original.split("\n").map(line => line.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  const rest = lines.slice(1).join(" ");
  const top = excerpt(first, MEME_CAPTION_LIMIT);
  const bottom = excerpt(rest, MEME_CAPTION_LIMIT);
  return { top, bottom, instruction, promptShortened: instruction !== original, shortened: first !== top || rest !== bottom };
}

export function parseMemeSuggestions(reply: AiComposedMessageDto): MemePair[] {
  if (typeof reply?.text !== "string" || !Array.isArray(reply.text_styles) || reply.text_styles.length !== 0 ||
    reply.text.length > 6 * MEME_CAPTION_LIMIT + 5) throw new Error("meme-format");
  const lines = reply.text.split("\n");
  const unsupported = /[\r\t`<>{}]|:\/\/|www\.|data:|javascript:|\]\(|\*\*|__|^(?:top|bottom|trên|dưới|상단|하단):/iu;
  if (lines.length !== 6 || lines.some(line => !visibleMemeText(line) || unsupported.test(line) ||
    line !== line.trim() || line.length > MEME_CAPTION_LIMIT)) throw new Error("meme-format");
  const pairs = [0, 2, 4].map(i => ({ top: lines[i], bottom: lines[i + 1] }));
  const keys = pairs.map(({ top, bottom }) => [top, bottom].map(text => text.normalize().toLowerCase().replace(/\s+/gu, " ")).join("\n"));
  if (new Set(keys).size !== 3) throw new Error("meme-format");
  return pairs;
}

export type MemeConfig = Pick<AiConfigDto, "enabled" | "backend" | "has_api_key" | "api_base_url" | "model">;
export interface MemeAccess {
  aiConfig: MemeConfig | null;
  relayEnabled: boolean;
  demo: boolean;
}

export function memeProvider({ aiConfig, relayEnabled, demo }: MemeAccess) {
  if (relayEnabled) return "relay";
  if (demo) return "demo";
  if (!aiConfig?.enabled) return "disabled";
  if (aiConfig.backend === "antigravity") return "antigravity";
  if (aiConfig.backend !== "cloud_api") return "unsupported";
  return aiConfig.has_api_key && !!aiConfig.model.trim() && isValidHttpsApiBaseUrl(aiConfig.api_base_url) ? "cloud" : "incomplete";
}

export interface MemeRequest {
  instruction: string;
  tone: MemeTone;
  lang: UiLanguage;
}

const samples: Record<UiLanguage, Record<MemeTone, [string, string][]>> = {
  vi: {
    funny: [["Vừa bước vào phòng", "Não tôi đang tải… 1%"], ["Từ mai mình tập thể dục", "Mai nào chưa biết"], ["Bấm gửi rồi mới đọc lại", "Cười trước, xử lý sau 🤣"]],
    dry: [["Trời mưa đúng lúc phơi đồ", "Ổn. Rất ổn."], ["Lập kế hoạch cho cả ngày", "Quên xếp giờ làm."], ["Đi ngủ sớm từ 10 giờ", "Giờ là 2 giờ sáng."]],
    cute: [["Hết pin rồi", "Sạc bằng một cái ôm nhé"], ["Hôm nay hơi khó ở", "Có trà sữa là được 🍵"], ["Mới mở mắt đã thấy thứ Hai", "Bé đang cố lắm rồi 😅"]],
    office: [["Tin nhắn lúc 17:59", "Mình họp nhanh 5 phút nhé 😅"], ["File chốt cuối cùng", "Bản cuối thật sự v12"], ["Đợi mọi người bật mic", "Hóa ra mình tắt loa"]],
  },
  en: {
    funny: [["Walked into a room", "Brain buffering… 1%"], ["Working out tomorrow", "Tomorrow is a flexible concept"], ["Proofreading after hitting send", "Laugh first, panic later 🤣"]],
    dry: [["Laundry out. Rain starts.", "Fine. Perfectly fine."], ["Planned my whole day", "Forgot to schedule the work."], ["Went to bed at ten", "It's now 2 a.m."]],
    cute: [["Low battery", "One hug should do it"], ["Feeling a little grumpy", "Just add bubble tea 🍵"], ["Woke up to Monday", "Trying my very best 😅"]],
    office: [["Message at 5:59 p.m.", "Got five minutes for a quick call? 😅"], ["Final version attached", "FINAL_for_real_v12"], ["Waiting for someone to unmute", "My speakers were off"]],
  },
  ko: {
    funny: [["방에 들어온 이유는?", "뇌 로딩 중… 1%"], ["운동은 내일부터", "언제의 내일인지는 비밀"], ["보내고 나서 오타 발견", "일단 웃고 보자 🤣"]],
    dry: [["빨래 널자마자 비가 온다", "괜찮아. 아주 괜찮아."], ["하루 계획은 완벽했다", "일할 시간이 없네."], ["열 시에 누웠는데", "어느새 새벽 두 시."]],
    cute: [["배터리 1%", "한 번만 안아 주면 충전 완료"], ["오늘은 좀 예민해", "버블티만 있으면 돼 🍵"], ["눈 뜨자마자 월요일", "나 진짜 열심히 하고 있어 😅"]],
    office: [["오후 5시 59분 메시지", "5분만 회의할까요? 😅"], ["최종본 보냅니다", "진짜_최종_최종_v12"], ["다들 음소거인 줄 알았는데", "내 스피커가 꺼져 있었다"]],
  },
};

export function memeCaptionSamples(lang: UiLanguage, tone: MemeTone): MemePair[] {
  return samples[lang][tone].map(([top, bottom]) => ({ top, bottom }));
}

function demoSuggestions({ instruction, tone, lang }: MemeRequest) {
  const top = excerpt(instruction.replace(/\s+/gu, " "), 46);
  return memeCaptionSamples(lang, tone).map(({ bottom }) => ({ top, bottom }));
}

const cliErrors = [
  "MEME_CLI_MISSING", "MEME_CLI_LOGIN", "MEME_CLI_IMAGE", "MEME_CLI_MODEL", "MEME_CLI_TIMEOUT",
  "MEME_CLI_PERMISSION", "MEME_CLI_REPLY", "MEME_CLI_CANCELLED",
] as const;

export function memeCliIssue(error: unknown) {
  const code = error instanceof Error ? error.message : error;
  return cliErrors.find(value => value === code) ?? "MEME_CLI_REPLY";
}

const MAX_PREVIEW_SIDE = 512;

export function paintMemePreview(canvas: HTMLCanvasElement, photo: ImageBitmap) {
  const scale = Math.min(1, MAX_PREVIEW_SIDE / Math.max(photo.width, photo.height));
  canvas.width = Math.max(1, Math.round(photo.width * scale));
  canvas.height = Math.max(1, Math.round(photo.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("meme-preview");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
}

export type ApprovedPhoto = { width: number; height: number; rgbaBase64: string; consent: true };

export function approveMemePhoto(canvas: HTMLCanvasElement, encode: (bytes: Uint8Array) => string): ApprovedPhoto {
  const { width, height } = canvas;
  if (width <= 0 || height <= 0 || width > MAX_PREVIEW_SIDE || height > MAX_PREVIEW_SIDE) throw new Error("meme-preview");
  const pixels = canvas.getContext("2d")?.getImageData(0, 0, width, height).data;
  if (!pixels || pixels.byteLength !== width * height * 4) throw new Error("meme-preview");
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) throw new Error("meme-preview");
  return { width, height, rgbaBase64: encode(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)), consent: true };
}

type MemeCommand = MemeRequest & {
  preset: "meme";
  memeRequestId: string;
  expectedModel: string;
  memePhoto?: ApprovedPhoto;
} & ({ expectedBackend: "cloud_api"; expectedApiBaseUrl: string } | { expectedBackend: "antigravity" });

export async function suggestMemeCaptions(
  request: MemeRequest & MemeAccess & { cancelRequest: (id: string) => Promise<void> },
  signal: AbortSignal,
  compose: (input: MemeCommand) => Promise<AiComposedMessageDto>,
  approved?: ApprovedPhoto,
) {
  signal.throwIfAborted();
  const { tone, lang, aiConfig } = request;
  const instruction = request.instruction.trim();
  const provider = memeProvider(request);
  if (request.instruction.length > MEME_PROMPT_LIMIT || (instruction ? !visibleMemeText(instruction) : !approved) ||
    (approved && (provider === "demo" || approved.consent !== true))) throw new Error("meme-unavailable");
  if (provider === "demo") return demoSuggestions({ instruction, tone, lang });
  if (!aiConfig || (provider !== "cloud" && provider !== "antigravity")) throw new Error("meme-unavailable");
  const memeRequestId = crypto.randomUUID();
  const input: MemeCommand = {
    instruction, tone, lang, preset: "meme", memeRequestId, expectedModel: aiConfig.model,
    ...(provider === "cloud"
      ? { expectedBackend: "cloud_api", expectedApiBaseUrl: aiConfig.api_base_url }
      : { expectedBackend: "antigravity" }),
  };
  if (approved) {
    const { width, height, rgbaBase64 } = approved;
    input.memePhoto = { width, height, rgbaBase64, consent: true };
  }
  return parseMemeSuggestions(await runMemeRequest(input, signal, compose, request.cancelRequest));
}

async function runMemeRequest<Input extends { memeRequestId: string }, Output>(
  input: Input, signal: AbortSignal, send: (input: Input) => Promise<Output>, cancelRequest: (id: string) => Promise<void>,
) {
  signal.throwIfAborted();
  const cancel = () => { void cancelRequest(input.memeRequestId).catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await send(input);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export type StudioAspectRatio = "1:1" | "4:3" | "16:9" | "9:16" | "3:4";
export type StudioPurpose = "meme" | "card_bg" | "card_full";

export type MemeImageCommand = {
  instruction: string;
  memeRequestId: string;
  expectedBackend: "antigravity";
  expectedModel: string;
  aspectRatio?: StudioAspectRatio;
  stylePreset?: string;
  purpose?: StudioPurpose;
} & ({ mode: "create"; memePhoto?: never } | { mode: "edit"; memePhoto: ApprovedPhoto });

export function memeImageIssue(error: unknown) {
  const code = error instanceof Error ? error.message : error;
  const known = [...cliErrors, "MEME_IMAGE_INPUT", "MEME_IMAGE_OUTPUT", "MEME_IMAGE_UNAVAILABLE", "MEME_IMAGE_PICK_REQUIRED"] as const;
  return known.find(value => value === code) ?? "MEME_IMAGE_OUTPUT";
}

export function validImageBrief(text: string) {
  if (text.length > MEME_PROMPT_LIMIT || !visibleMemeText(text)) return false;
  if (/[\\@`]|(?:file|data|https?):|www\.|\.(?:jpe?g|png|webp)/iu.test(text)) return false;
  if (/(?<![\p{L}\p{N}])[a-z]:\S/iu.test(text)) return false;
  if (/(?:^|[\s(["'])\/(?=\S)|\.\.\/|\.\/|~\/|\S+\/\S+\/\S+/u.test(text)) return false;
  if (/\$(?:\(|\{|[a-z_])/iu.test(text)) return false;
  return true;
}

export async function generateMemeImage(
  request: MemeAccess & {
    mode: MemeImageCommand["mode"];
    instruction: string;
    aspectRatio?: StudioAspectRatio;
    stylePreset?: string;
    purpose?: StudioPurpose;
    cancelRequest: (id: string) => Promise<void>;
  },
  signal: AbortSignal,
  generate: (input: MemeImageCommand) => Promise<ArrayBuffer>,
  approved?: ApprovedPhoto,
) {
  signal.throwIfAborted();
  if (!request.aiConfig || memeProvider(request) !== "antigravity") throw new Error("MEME_IMAGE_UNAVAILABLE");
  if (!validImageBrief(request.instruction)) throw new Error("MEME_IMAGE_INPUT");
  const base = {
    instruction: request.instruction.trim(),
    memeRequestId: crypto.randomUUID(),
    expectedBackend: "antigravity" as const,
    expectedModel: request.aiConfig.model,
    ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}),
    ...(request.stylePreset ? { stylePreset: request.stylePreset } : {}),
    ...(request.purpose ? { purpose: request.purpose } : {}),
  };
  if (request.mode === "create" && approved === undefined) {
    return runMemeRequest<MemeImageCommand, ArrayBuffer>({ ...base, mode: "create" }, signal, generate, request.cancelRequest);
  }
  if (request.mode !== "edit" || approved?.consent !== true) throw new Error("MEME_IMAGE_INPUT");
  const { width, height, rgbaBase64 } = approved;
  if (![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= MAX_PREVIEW_SIDE) ||
      typeof rgbaBase64 !== "string" || rgbaBase64.length !== 4 * Math.ceil(width * height * 4 / 3)) throw new Error("MEME_IMAGE_INPUT");
  return runMemeRequest<MemeImageCommand, ArrayBuffer>({
    ...base, mode: "edit", memePhoto: { width, height, rgbaBase64, consent: true },
  }, signal, generate, request.cancelRequest);
}
