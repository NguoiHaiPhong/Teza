import { invoke } from "@tauri-apps/api/core";
import type {
    DraftTranslationResult, TranslateConfigSummary,
    TranslateConfigUpdate,
    TranslateProvider,
    TranslationResult
} from "../../types";

import { isTauri } from "./runtime.ts";

let DEMO_TRANSLATE_CONFIG: TranslateConfigSummary = {
  provider: "ai",
  detect_mode: "api_cache",
  target_lang: "VI",
  has_deepl_key: false,
  deepl_preview: "",
};

export const translationIpc = {
  async getTranslateConfig(): Promise<TranslateConfigSummary> {
    if (!isTauri()) {
      return { ...DEMO_TRANSLATE_CONFIG };
    }
    return invoke<TranslateConfigSummary>("translate_get_config");
  },
  async saveTranslateConfig(update: TranslateConfigUpdate): Promise<TranslateConfigSummary> {
    if (!isTauri()) {
      const clearKey = update.clear_deepl_key === true;
      const newKey = (update.deepl_key ?? "").trim();
      const hasKey = clearKey ? false : newKey ? true : DEMO_TRANSLATE_CONFIG.has_deepl_key;
      const preview = clearKey
        ? ""
        : newKey
          ? `${newKey.slice(0, 4)}****`
          : DEMO_TRANSLATE_CONFIG.deepl_preview;
      DEMO_TRANSLATE_CONFIG = {
        provider: update.provider ?? "ai",
        detect_mode: update.detect_mode ?? DEMO_TRANSLATE_CONFIG.detect_mode,
        target_lang: update.target_lang,
        has_deepl_key: hasKey,
        deepl_preview: preview,
      };
      return { ...DEMO_TRANSLATE_CONFIG };
    }
    return invoke<TranslateConfigSummary>("translate_save_config", { update });
  },
  async translateMessages(
    items: { msg_id: string; text: string }[],
    targetLang?: string,
    provider?: TranslateProvider,
    forceRefresh = false,
  ): Promise<TranslationResult[]> {
    if (!isTauri()) {
      return items.map((it) => ({
        msg_id: it.msg_id,
        translated_text: `[Bản dịch mẫu -> ${targetLang || "VI"}] ${it.text}`,
        detected_source_lang: "AUTO",
      }));
    }
    return invoke<TranslationResult[]>("translate_messages", {
      items,
      targetLang: targetLang ?? null,
      provider: provider ?? null,
      forceRefresh,
    });
  },
  async translateDraftText(
    text: string,
    targetLang: string,
    provider?: TranslateProvider,
  ): Promise<DraftTranslationResult> {
    if (!isTauri()) {
      const lang = (targetLang || DEMO_TRANSLATE_CONFIG.target_lang || "EN").trim().toUpperCase();
      return {
        translated_text: `[Demo -> ${lang}] ${text}`,
        detected_source_lang: "AUTO",
        provider: provider ?? DEMO_TRANSLATE_CONFIG.provider,
      };
    }
    return invoke<DraftTranslationResult>("translate_draft_text", {
      text,
      targetLang,
      provider: provider ?? null,
    });
  },
  async clearTranslateCache(msgIds?: string[], targetLang?: string): Promise<number> {
    if (!isTauri()) return 0;
    return invoke<number>("translate_clear_cache", {
      msgIds: msgIds ?? null,
      targetLang: targetLang ?? null,
    });
  },
};
