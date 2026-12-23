import type { AiConfigDto, TranslateProvider } from "../types";

export const AI_TRANSLATE_WAVE_MAX_ITEMS = 80;
export const AI_TRANSLATE_WAVE_MAX_CHARS = 16_000;
export const DEEPL_TRANSLATE_WAVE_MAX_ITEMS = 100;
export const DEEPL_TRANSLATE_WAVE_MAX_BYTES = 160 * 1024;
export const GOOGLE_TRANSLATE_WAVE_MAX_ITEMS = 40;
export const GOOGLE_TRANSLATE_WAVE_MAX_BYTES = 12 * 1024;

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function splitNewestFirstTranslateWaves<T extends { text: string }>(
  items: T[],
  provider: TranslateProvider,
): T[][] {
  if (items.length === 0) return [];
  const isAi = provider === "ai";
  const isGoogle = provider === "google";
  const maxItems = isAi
    ? AI_TRANSLATE_WAVE_MAX_ITEMS
    : isGoogle
      ? GOOGLE_TRANSLATE_WAVE_MAX_ITEMS
      : DEEPL_TRANSLATE_WAVE_MAX_ITEMS;
  const maxBudget = isAi
    ? AI_TRANSLATE_WAVE_MAX_CHARS
    : isGoogle
      ? GOOGLE_TRANSLATE_WAVE_MAX_BYTES
      : DEEPL_TRANSLATE_WAVE_MAX_BYTES;

  const waves: T[][] = [];
  let end = items.length;

  while (end > 0) {
    let start = end;
    let count = 0;
    let budget = 0;

    while (start > 0) {
      const candidate = items[start - 1];
      const cost = isAi
        ? candidate.text.length + 24
        : utf8ByteLength(candidate.text) + 16;
      if (count > 0 && (count >= maxItems || budget + cost > maxBudget)) {
        break;
      }
      start -= 1;
      count += 1;
      budget += cost;
    }

    waves.push(items.slice(start, end));
    end = start;
  }

  return waves;
}

export function formatTranslateProviderLabel(
  provider: TranslateProvider | undefined,
  aiConfig?: AiConfigDto | null,
): string {
  if (!provider || provider === "google") {
    return "Google Translate";
  }
  if (provider === "deepl") {
    return "DeepL";
  }
  switch (aiConfig?.backend) {
    case "antigravity":
      return "AI · Antigravity CLI";
    case "zeroclaw":
      return "AI · ZeroClaw";
    case "cloud_api":
      return "AI · Cloud API";
    default:
      return "AI";
  }
}
