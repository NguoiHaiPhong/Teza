import type { TranslationKey } from "../i18n/vi";
import type { AiConfigDto, TranslateConfigSummary } from "../types";
import { MAX_DRAFT_TRANSLATE_CHARS } from "./draftTranslate.ts";
import { formatTranslateProviderLabel } from "./translateBatch.ts";

export const MAX_OCR_TRANSLATE_CHARS = MAX_DRAFT_TRANSLATE_CHARS * 4;
const MAX_PARTS = 6;
const MAX_CACHED_RESULTS = 8;

export interface OcrTextPart {
  text: string;
  separator: string;
}

export function selectedOcrText(input: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd"> | null): string {
  if (!input) return "";
  const { value, selectionStart: start, selectionEnd: end } = input;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > value.length) return "";
  return value.slice(start, end).trim();
}

export function splitOcrText(text: string): OcrTextPart[] {
  let rest = text.trim();
  if (!rest || rest.length > MAX_OCR_TRANSLATE_CHARS * 2 || [...rest].length > MAX_OCR_TRANSLATE_CHARS) return [];
  const parts: OcrTextPart[] = [];
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  while (rest) {
    if (parts.length >= MAX_PARTS) return [];
    if ([...rest].length <= MAX_DRAFT_TRANSLATE_CHARS) {
      parts.push({ text: rest, separator: "" });
      break;
    }
    let size = 0;
    let end = 0;
    let line = 0;
    let space = 0;
    for (const { segment, index } of graphemes.segment(rest)) {
      size += [...segment].length;
      if (size > MAX_DRAFT_TRANSLATE_CHARS) break;
      end = index + segment.length;
      if (size >= MAX_DRAFT_TRANSLATE_CHARS * 0.75) {
        if (segment.includes("\n")) line = end;
        else if (/^\s+$/u.test(segment)) space = end;
      }
    }
    end = line || space || end;
    if (!end) return [];
    const part = rest.slice(0, end).trimEnd();
    const next = rest.slice(end).trimStart();
    parts.push({ text: part, separator: rest.slice(part.length, rest.length - next.length) });
    rest = next;
  }
  return parts;
}

export function ocrProvider(
  config: TranslateConfigSummary,
  relayEnabled: boolean,
  ai: AiConfigDto | null,
  demo = false,
) {
  const { provider } = config;
  let blocked: TranslationKey | null = null;
  if (!demo) {
    if (provider === "deepl") {
      if (!config.has_deepl_key) blocked = "draftTranslateDeeplNotConfigured";
    } else if (relayEnabled) {
      blocked = "translateAiRelayBlocked";
    } else if (!ai?.enabled || (ai.backend === "cloud_api" && !ai.has_api_key)) {
      blocked = "translateAiStatusDisabled";
    }
  }
  let label = formatTranslateProviderLabel(provider, ai);
  if (provider === "ai" && ai?.enabled && ai.backend === "cloud_api" && ai.api_base_url) {
    try {
      const url = new URL(ai.api_base_url);
      if (url.protocol === "https:" || url.protocol === "http:") label = `AI · ${url.host}`;
    } catch {
      if (!demo) blocked = "translateAiStatusDisabled";
    }
  }
  const identity = JSON.stringify([provider, relayEnabled, ai?.backend, ai?.model, ai?.api_base_url, ai?.zeroclaw_gateway_url]);
  return { provider, identity, label, blocked };
}

export class OcrTranslationCache {
  private readonly results = new Map<string, string>();

  get(identity: string, target: string, source: string): string | undefined {
    return this.results.get(JSON.stringify([identity, target, source]));
  }

  put(identity: string, target: string, source: string, result: string) {
    const key = JSON.stringify([identity, target, source]);
    this.results.delete(key);
    if (this.results.size >= MAX_CACHED_RESULTS) {
      const oldest = this.results.keys().next();
      if (!oldest.done) this.results.delete(oldest.value);
    }
    this.results.set(key, result);
  }

  clear() {
    this.results.clear();
  }
}

export async function translateOcrParts(
  parts: readonly OcrTextPart[],
  signal: AbortSignal,
  check: () => Promise<void>,
  translate: (text: string, index: number) => Promise<string>,
): Promise<string> {
  if (!parts.length || parts.length > MAX_PARTS) throw new RangeError();
  let result = "";
  for (const [index, part] of parts.entries()) {
    signal.throwIfAborted();
    await check();
    signal.throwIfAborted();
    const translated = (await translate(part.text, index)).trim();
    signal.throwIfAborted();
    if (!translated) throw new Error("Empty translation");
    result += translated + part.separator;
  }
  await check();
  signal.throwIfAborted();
  return result;
}
