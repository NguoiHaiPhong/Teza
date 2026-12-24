import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { bridge, isTauri } from "../bridge";
import { useI18n } from "../i18n";
import { ocrTranslationLabels } from "../i18n/ocrTranslation";
import { copyTextReliable } from "../utils/clipboard";
import { DRAFT_TRANSLATE_LANG_OPTIONS } from "../utils/draftTranslate";
import {
  MAX_OCR_TRANSLATE_CHARS,
  OcrTranslationCache,
  ocrProvider,
  selectedOcrText,
  splitOcrText,
  translateOcrParts,
} from "../utils/ocrTranslation";

type Scope = "selection" | "all";

async function readSettings() {
  const config = await bridge.getTranslateConfig();
  const [relay, ai] = await Promise.all([
    bridge.getRelayConfig(),
    config.provider === "ai" ? bridge.aiGetConfig() : null,
  ]);
  return {
    ...ocrProvider(config, relay.enabled, ai, !isTauri()),
    target: config.target_lang.trim().toUpperCase(),
  };
}

interface TranslationState {
  kind: Scope;
  source: string;
  parts: ReturnType<typeof splitOcrText>;
  settings?: Awaited<ReturnType<typeof readSettings>>;
  result?: string;
  busy?: "loading" | "translating" | "copying" | "inserting";
  progress?: number;
  error?: string;
  copied?: boolean;
}

export function useOcrTranslation(scopeKey: string, disabled: boolean) {
  const { lang, translateCode } = useI18n();
  const labels = ocrTranslationLabels[lang];
  const [state, setState] = useState<TranslationState | null>(null);
  const cache = useRef(new OcrTranslationCache());
  const current = useRef<AbortController | null>(null);
  const activeScope = useRef("");

  const close = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setState(null);
  }, []);

  const reset = useCallback(() => {
    close();
    cache.current.clear();
  }, [close]);

  useLayoutEffect(() => {
    activeScope.current = disabled ? "" : scopeKey;
    reset();
    return () => {
      activeScope.current = "";
      current.current?.abort();
      cache.current.clear();
    };
  }, [scopeKey, disabled, reset]);

  useEffect(() => {
    if (!scopeKey || disabled) return;
    window.addEventListener("teza:passcode-locked", reset);
    const listeners = isTauri()
      ? ["teza://passcode-locked", "teza://signing-out", "core://auth-expired", "core://auth-authenticated"].map(
          (event) => listen(event, reset).catch(() => null),
        )
      : [];
    return () => {
      window.removeEventListener("teza:passcode-locked", reset);
      for (const pending of listeners) void pending.then((stop) => stop?.());
    };
  }, [scopeKey, disabled, reset]);

  const open = useCallback((kind: Scope, raw: string) => {
    const source = raw.trim();
    if (!source || !scopeKey || disabled || activeScope.current !== scopeKey) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const empty = { kind, source: "", parts: [] };
    setState({ ...empty, busy: "loading" });
    void (async () => {
      const [locked, settings] = await Promise.all([bridge.appGetPasscodeLocked(), readSettings()]);
      if (controller.signal.aborted) return;
      if (locked) {
        cache.current.clear();
        setState({ ...empty, error: labels.locked });
        return;
      }
      const parts = splitOcrText(source);
      if (!parts.length) {
        setState({ ...empty, error: `${labels.tooLong} ${MAX_OCR_TRANSLATE_CHARS}` });
        return;
      }
      if (!DRAFT_TRANSLATE_LANG_OPTIONS.some((opt) => opt.code === settings.target)) {
        settings.target = translateCode;
      }
      const result = cache.current.get(settings.identity, settings.target, source);
      setState({ kind, source, parts, settings, result });
    })().catch(() => {
      if (!controller.signal.aborted) setState({ ...empty, error: labels.failure });
    });
  }, [disabled, scopeKey, labels, translateCode]);

  const setTarget = (target: string) => {
    if (!state?.settings || state.busy) return;
    const settings = { ...state.settings, target };
    const result = cache.current.get(settings.identity, target, state.source);
    setState({ ...state, settings, result, copied: false, error: undefined });
  };

  const act = async (action: "translate" | "copy" | ((text: string) => Promise<void>)) => {
    if (!state?.settings || state.busy || disabled || !current.current || activeScope.current !== scopeKey) return;
    const { settings, source, parts, result } = state;
    const translating = action === "translate";
    if (translating ? settings.blocked || result : !result) return;
    const { signal } = current.current;
    const busy = translating ? "translating" : action === "copy" ? "copying" : "inserting";
    const next = { ...state, error: undefined, copied: false };
    setState({ ...next, busy });
    const check = async () => {
      const [locked, latest] = await Promise.all([bridge.appGetPasscodeLocked(), translating ? readSettings() : null]);
      signal.throwIfAborted();
      if (locked) {
        reset();
      } else if (latest && (latest.blocked || latest.identity !== settings.identity)) {
        current.current?.abort();
        setState({ kind: state.kind, source: "", parts: [], error: labels.changed });
      }
      signal.throwIfAborted();
    };
    try {
      if (translating) {
        const translated = await translateOcrParts(parts, signal, check, async (text, index) => {
          setState({ ...next, busy, progress: index + 1 });
          const response = await bridge.translateDraftText(text, settings.target, settings.provider);
          return response.translated_text;
        });
        if (signal.aborted) return;
        cache.current.put(settings.identity, settings.target, source, translated);
        setState({ ...next, result: translated });
      } else if (result) {
        await check();
        if (signal.aborted) return;
        if (action === "copy") await copyTextReliable(result);
        else await action(result);
        if (!signal.aborted) setState({ ...next, copied: action === "copy" });
      }
    } catch {
      if (!signal.aborted) setState({ ...next, error: translating ? labels.failure : labels.actionFailed });
    }
  };

  return { labels, isOpen: Boolean(state) && !disabled, state, open, close, setTarget, act };
}

export function useCaptureTranslation(scopeKey: string, text: string, disabled: boolean) {
  const translation = useOcrTranslation(scopeKey, disabled);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const syncSelection = () => setHasSelection(Boolean(selectedOcrText(inputRef.current)));
  useLayoutEffect(syncSelection, [scopeKey, text, disabled]);
  return {
    ...translation,
    textarea: { ref: inputRef, onSelect: syncSelection },
    hasSelection,
    canTranslate: Boolean(text.trim()) && !disabled,
    openSelection: () => translation.open("selection", selectedOcrText(inputRef.current)),
    openAll: () => translation.open("all", text),
  };
}
