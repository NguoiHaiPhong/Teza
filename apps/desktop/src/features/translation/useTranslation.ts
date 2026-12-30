import {
    useCallback,
    useEffect, useRef,
    useState
} from "react";
import {
    MAX_TRANSLATION_CACHE_ENTRIES,
    setBoundedMapEntry, TRAY_TRIM_TRANSLATION_MAX,
    trimBoundedMap
} from "../../utils/memoryCaps";
import {
    isAntigravityAuthRequiredError,
    stripAntigravityAuthMarker,
} from "../../utils/antigravity";
import {
    splitNewestFirstTranslateWaves
} from "../../utils/translateBatch";
import {
    getDisplayBodyText
} from "../../utils/threadState";
import {
    classifySkipTranslation,
    isEffectivelySameText,
    isSameLangCode,
    normalizeLangBase,
} from "../../utils/translateFilter";
import { type MessageTranslationState } from "../../components/MessageBubble";
import { useI18n } from "../../i18n";
import type {
    AiConfigDto, MessageDto, RelayConfigSummary, TranslateConfigSummary
} from "../../types";
import { translationIpc } from "../../infrastructure/ipc/translation";

interface Options {
  selectedId: string | null;
  selectedIdRef: React.RefObject<string | null>;
  messages: MessageDto[];
  authed: boolean;
  relayCfgRef: React.RefObject<RelayConfigSummary | null>;
  aiConfigRef: React.RefObject<AiConfigDto | null>;
  showError: (err: unknown) => void;
}

export function useTranslation({ selectedId, selectedIdRef, messages, authed, relayCfgRef, aiConfigRef, showError }: Options) {
  const { t, translateCode } = useI18n();
  const [translateCfg, setTranslateCfg] = useState<TranslateConfigSummary | null>(null);
  const [translateModalOpen, setTranslateModalOpen] = useState(false);
  const [aiTranslateSetupOpen, setAiTranslateSetupOpen] = useState(false);
  const [draftTranslateResumeSeq, setDraftTranslateResumeSeq] = useState(0);
  const pendingTranslateActionRef = useRef<
    | { kind: "thread"; threadId: string; targetLang: string }
    | { kind: "single"; msg: MessageDto; targetLang: string }
    | { kind: "draft" }
    | null
  >(null);
  const [translationsByMsg, setTranslationsByMsg] = useState<
    Record<string, MessageTranslationState>
  >({});
  const [threadAutoTranslate, setThreadAutoTranslate] = useState<Record<string, string>>({});
  const [threadTranslating, setThreadTranslating] = useState(false);
  const translationsRef = useRef(translationsByMsg);
  const translateCfgRef = useRef<TranslateConfigSummary | null>(translateCfg);
  const threadAutoTranslateRef = useRef<Record<string, string>>(threadAutoTranslate);
  const translationCacheRef = useRef<Map<string, MessageTranslationState>>(new Map());
  const inFlightTranslateRef = useRef<Set<string>>(new Set());
  const translateGenRef = useRef(0);
  const activeThreadBatchesRef = useRef(0);
  const authedRef = useRef(authed);
  authedRef.current = authed;
  translationsRef.current = translationsByMsg;
  translateCfgRef.current = translateCfg;
  threadAutoTranslateRef.current = threadAutoTranslate;

  const isTranslatableText = useCallback((m: MessageDto) => {
    if (m.is_recalled) return false;
    return getDisplayBodyText(m).trim().length > 0;
  }, []);

  const translateBatchMessages = useCallback(
    async (
      targetMsgs: MessageDto[],
      targetLang: string,
      singleMode = false,
      forceRefresh = false,
    ) => {
      const candidates = targetMsgs.filter((m) => {
        if (!isTranslatableText(m)) return false;
        if (!forceRefresh) {
          const cur = translationsRef.current[m.msg_id];
          if (
            !singleMode &&
            cur &&
            cur.targetLang === targetLang &&
            (cur.text || cur.loading || cur.skipped)
          ) {
            return false;
          }
        }
        return !inFlightTranslateRef.current.has(`${m.msg_id}:${targetLang}`);
      });
      if (candidates.length === 0) return;

      const detectMode = translateCfgRef.current?.detect_mode ?? "api_cache";
      const immediateUpdates: Record<string, MessageTranslationState> = {};
      const toFetch: { msg: MessageDto; text: string }[] = [];

      for (const m of candidates) {
        const text = getDisplayBodyText(m);
        const cacheKey = `${m.msg_id}:${targetLang}`;
        if (!forceRefresh) {
          const cached = translationCacheRef.current.get(cacheKey);
          if (cached) {
            immediateUpdates[m.msg_id] =
              singleMode && cached.skipped && cached.src
                ? { ...cached, note: t("alreadyInTargetLang", { lang: targetLang }) }
                : cached;
            continue;
          }
        }

        const skipReason = classifySkipTranslation(text, targetLang);
        if (!forceRefresh && skipReason === "non_linguistic") {
          const baseEntry: MessageTranslationState = {
            targetLang,
            loading: false,
            skipped: true,
          };
          setBoundedMapEntry(
            translationCacheRef.current,
            cacheKey,
            baseEntry,
            MAX_TRANSLATION_CACHE_ENTRIES,
          );
          immediateUpdates[m.msg_id] = baseEntry;
          continue;
        }
        if (
          !forceRefresh &&
          skipReason === "same_language" &&
          detectMode === "local_smart_skip"
        ) {
          const baseEntry: MessageTranslationState = {
            targetLang,
            loading: false,
            skipped: true,
            src: normalizeLangBase(targetLang),
          };
          setBoundedMapEntry(
            translationCacheRef.current,
            cacheKey,
            baseEntry,
            MAX_TRANSLATION_CACHE_ENTRIES,
          );
          immediateUpdates[m.msg_id] = singleMode
            ? { ...baseEntry, note: t("alreadyInTargetLang", { lang: targetLang }) }
            : baseEntry;
          continue;
        }

        toFetch.push({ msg: m, text });
      }

      if (Object.keys(immediateUpdates).length > 0) {
        setTranslationsByMsg((prev) => ({ ...prev, ...immediateUpdates }));
      }
      if (toFetch.length === 0) return;

      const activeProvider = translateCfgRef.current?.provider ?? "ai";
      const waves = splitNewestFirstTranslateWaves(toFetch, activeProvider);
      const originThreadId = selectedIdRef.current;
      const batchGen = translateGenRef.current;
      const pendingSet = new Set(toFetch.map(({ msg: m }) => m.msg_id));
      const isBatchStillValid = () => {
        if (!authedRef.current || batchGen !== translateGenRef.current) return false;
        if (
          !singleMode &&
          originThreadId &&
          (selectedIdRef.current !== originThreadId ||
            threadAutoTranslateRef.current[originThreadId] !== targetLang)
        ) {
          return false;
        }
        return true;
      };

      for (const { msg: m } of toFetch) {
        inFlightTranslateRef.current.add(`${m.msg_id}:${targetLang}`);
      }
      setTranslationsByMsg((prev) => {
        const next = { ...prev };
        for (const { msg: m } of toFetch) {
          next[m.msg_id] = { targetLang, loading: true };
        }
        return next;
      });
      if (!singleMode) {
        activeThreadBatchesRef.current += 1;
        setThreadTranslating(true);
      }

      try {
        for (let waveIdx = 0; waveIdx < waves.length; waveIdx += 1) {
          const wave = waves[waveIdx];
          if (!isBatchStillValid()) {
            break;
          }
          const results = await translationIpc.translateMessages(
            wave.map(({ msg: m, text }) => ({ msg_id: m.msg_id, text })),
            targetLang,
            undefined,
            forceRefresh,
          );
          if (!isBatchStillValid()) {
            break;
          }
          const byId = new Map(results.map((r) => [r.msg_id, r]));
          const fetchedEntries: Record<string, MessageTranslationState> = {};
          const missingIds: string[] = [];
          for (const { msg: m, text } of wave) {
            pendingSet.delete(m.msg_id);
            inFlightTranslateRef.current.delete(`${m.msg_id}:${targetLang}`);
            const hit = byId.get(m.msg_id);
            const cacheKey = `${m.msg_id}:${targetLang}`;
            if (!hit) {
              missingIds.push(m.msg_id);
              continue;
            }
            const isSkipped =
              Boolean(hit.skipped) ||
              isSameLangCode(hit.detected_source_lang, targetLang) ||
              isEffectivelySameText(text, hit.translated_text);
            if (isSkipped) {
              const baseEntry: MessageTranslationState = {
                targetLang,
                loading: false,
                skipped: true,
                src: hit.detected_source_lang,
              };
              setBoundedMapEntry(
                translationCacheRef.current,
                cacheKey,
                baseEntry,
                MAX_TRANSLATION_CACHE_ENTRIES,
              );
              fetchedEntries[m.msg_id] = singleMode
                ? { ...baseEntry, note: t("alreadyInTargetLang", { lang: targetLang }) }
                : baseEntry;
            } else {
              const entry: MessageTranslationState = {
                text: hit.translated_text,
                src: hit.detected_source_lang,
                targetLang,
                loading: false,
              };
              setBoundedMapEntry(
                translationCacheRef.current,
                cacheKey,
                entry,
                MAX_TRANSLATION_CACHE_ENTRIES,
              );
              fetchedEntries[m.msg_id] = entry;
            }
          }
          setTranslationsByMsg((prev) => {
            const next = { ...prev, ...fetchedEntries };
            for (const mid of missingIds) {
              delete next[mid];
            }
            return next;
          });
        }
      } catch (err) {
        if (!isBatchStillValid()) return;
        const msg = String(err);
        if (
          activeProvider === "ai" &&
          !relayCfgRef.current?.enabled &&
          isAntigravityAuthRequiredError(msg)
        ) {
          setTranslationsByMsg((prev) => {
            const next = { ...prev };
            for (const mid of pendingSet) {
              delete next[mid];
            }
            return next;
          });
          if (!singleMode && originThreadId) {
            setThreadAutoTranslate((prev) => {
              if (!(originThreadId in prev)) return prev;
              const next = { ...prev };
              delete next[originThreadId];
              return next;
            });
            pendingTranslateActionRef.current = {
              kind: "thread",
              threadId: originThreadId,
              targetLang,
            };
          } else if (singleMode && toFetch[0]) {
            pendingTranslateActionRef.current = {
              kind: "single",
              msg: toFetch[0].msg,
              targetLang,
            };
          }
          setAiTranslateSetupOpen(true);
          return;
        }
        const cleanMsg = stripAntigravityAuthMarker(msg) || msg;
        setTranslationsByMsg((prev) => {
          const next = { ...prev };
          for (const mid of pendingSet) {
            if (singleMode) {
              next[mid] = { targetLang, loading: false, error: cleanMsg };
            } else {
              delete next[mid];
            }
          }
          return next;
        });
        showError(cleanMsg);
      } finally {
        if (pendingSet.size > 0 && batchGen === translateGenRef.current) {
          setTranslationsByMsg((prev) => {
            const next = { ...prev };
            for (const mid of pendingSet) {
              if (next[mid]?.loading) {
                delete next[mid];
              }
            }
            return next;
          });
        }
        if (batchGen === translateGenRef.current) {
          for (const { msg: m } of toFetch) {
            inFlightTranslateRef.current.delete(`${m.msg_id}:${targetLang}`);
          }
        }
        if (!singleMode && batchGen === translateGenRef.current) {
          activeThreadBatchesRef.current = Math.max(0, activeThreadBatchesRef.current - 1);
          if (activeThreadBatchesRef.current === 0) {
            setThreadTranslating(false);
          }
        }
      }
    },
    [isTranslatableText, showError, t],
  );

  const handleTranslateSingle = useCallback(
    (msg: MessageDto) => {
      const targetLang =
        (selectedIdRef.current && threadAutoTranslate[selectedIdRef.current]) ||
        translateCode;
      const effProvider = translateCfgRef.current?.provider ?? "ai";
      if (effProvider === "ai") {
        if (relayCfgRef.current?.enabled) {
          showError(t("translateAiRelayBlocked"));
          setTranslateModalOpen(true);
          return;
        }
        if (!aiConfigRef.current?.enabled) {
          pendingTranslateActionRef.current = { kind: "single", msg, targetLang };
          setAiTranslateSetupOpen(true);
          return;
        }
      }
      void translateBatchMessages([msg], targetLang, true);
    },
    [threadAutoTranslate, translateCode, translateBatchMessages, showError, t],
  );

  const handleToggleThreadTranslate = useCallback(() => {
    if (!selectedId) return;
    const current = threadAutoTranslate[selectedId];
    if (current) {
      translateGenRef.current += 1;
      inFlightTranslateRef.current.clear();
      activeThreadBatchesRef.current = 0;
      setThreadTranslating(false);
      setThreadAutoTranslate((prev) => {
        const next = { ...prev };
        delete next[selectedId];
        return next;
      });
      setTranslationsByMsg((prev) => {
        const next = { ...prev };
        for (const m of messages) {
          delete next[m.msg_id];
        }
        return next;
      });
    } else {
      const effProvider = translateCfgRef.current?.provider ?? "ai";
      if (effProvider === "ai") {
        if (relayCfgRef.current?.enabled) {
          showError(t("translateAiRelayBlocked"));
          setTranslateModalOpen(true);
          return;
        }
        if (!aiConfigRef.current?.enabled) {
          pendingTranslateActionRef.current = {
            kind: "thread",
            threadId: selectedId,
            targetLang: translateCode,
          };
          setAiTranslateSetupOpen(true);
          return;
        }
      }
      setThreadAutoTranslate((prev) => ({ ...prev, [selectedId]: translateCode }));
    }
  }, [selectedId, threadAutoTranslate, translateCode, messages, showError, t]);

  const handleOpenDraftAiTranslateSetup = useCallback(() => {
    pendingTranslateActionRef.current = { kind: "draft" };
    setAiTranslateSetupOpen(true);
  }, []);

  const handleAiTranslateSetupReady = useCallback(() => {
    setAiTranslateSetupOpen(false);
    const curTranslate = translateCfgRef.current;
    if (curTranslate && curTranslate.provider !== "ai") {
      void translationIpc
        .saveTranslateConfig({
          provider: "ai",
          target_lang: curTranslate.target_lang || translateCode,
          detect_mode: curTranslate.detect_mode,
        })
        .then((saved) => {
          translateCfgRef.current = saved;
          setTranslateCfg(saved);
        })
        .catch(() => undefined);
    }
    const pending = pendingTranslateActionRef.current;
    pendingTranslateActionRef.current = null;
    if (!pending) return;
    if (pending.kind === "thread") {
      setThreadAutoTranslate((prev) => ({ ...prev, [pending.threadId]: pending.targetLang }));
    } else if (pending.kind === "single") {
      void translateBatchMessages([pending.msg], pending.targetLang, true);
    } else if (pending.kind === "draft") {
      setDraftTranslateResumeSeq((n) => n + 1);
    }
  }, [translateCode, translateBatchMessages]);

  const activeThreadLang = selectedId ? threadAutoTranslate[selectedId] : undefined;
  const prevTranslateCodeRef = useRef(translateCode);
  useEffect(() => {
    const prevCode = prevTranslateCodeRef.current;
    if (prevCode === translateCode) return;
    prevTranslateCodeRef.current = translateCode;
    setThreadAutoTranslate((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [tid, target] of Object.entries(prev)) {
        if (target === prevCode) {
          next[tid] = translateCode;
          changed = true;
        } else {
          next[tid] = target;
        }
      }
      return changed ? next : prev;
    });
    setTranslationsByMsg((prev) => {
      if (Object.keys(prev).length === 0) return prev;
      const next: typeof prev = {};
      for (const [mid, item] of Object.entries(prev)) {
        if (item.targetLang !== prevCode) {
          next[mid] = item;
        }
      }
      return next;
    });
  }, [translateCode]);
  useEffect(() => {
    if (!authed || !selectedId || !activeThreadLang || messages.length === 0) return;
    void translateBatchMessages(messages, activeThreadLang);
  }, [authed, selectedId, activeThreadLang, messages, translateBatchMessages]);

  const applyTranslationConfig = (cfg: TranslateConfigSummary) => {
    const prevCfg = translateCfgRef.current;
    setTranslateCfg(cfg);
    translateCfgRef.current = cfg;
    const providerChanged = Boolean(prevCfg && prevCfg.provider !== cfg.provider);
    const modeChanged = Boolean(prevCfg && prevCfg.detect_mode !== cfg.detect_mode);
    const langChanged = Boolean(prevCfg && prevCfg.target_lang !== cfg.target_lang);
    if (providerChanged || modeChanged || langChanged) {
      translateGenRef.current += 1;
      inFlightTranslateRef.current.clear();
      activeThreadBatchesRef.current = 0;
      setThreadTranslating(false);
      translationCacheRef.current.clear();
      translationsRef.current = {};
      setTranslationsByMsg({});
    }
    if (selectedId && threadAutoTranslate[selectedId]) {
      const nextLang = cfg.target_lang || translateCode;
      setThreadAutoTranslate((prev) => ({
        ...prev,
        [selectedId]: nextLang,
      }));
      if ((providerChanged || modeChanged) && !langChanged) {
        void translateBatchMessages(messages, nextLang, false, providerChanged);
      }
    }
  };

  const clearTranslationCache = () => {
    translateGenRef.current += 1;
    inFlightTranslateRef.current.clear();
    activeThreadBatchesRef.current = 0;
    setThreadTranslating(false);
    translationCacheRef.current.clear();
    translationsRef.current = {};
    setTranslationsByMsg({});
    if (selectedId && threadAutoTranslate[selectedId]) {
      void translateBatchMessages(messages, threadAutoTranslate[selectedId], false, false);
    }
  };

  const resetTranslations = useCallback(() => {
    translateGenRef.current += 1;
    inFlightTranslateRef.current.clear();
    activeThreadBatchesRef.current = 0;
    pendingTranslateActionRef.current = null;
    setThreadTranslating(false);
    setTranslateModalOpen(false);
    setAiTranslateSetupOpen(false);
    translationsRef.current = {};
    setTranslationsByMsg({});
    translationCacheRef.current.clear();
    setThreadAutoTranslate({});
  }, []);

  const trimTranslationCache = useCallback(() => {
    trimBoundedMap(translationCacheRef.current, TRAY_TRIM_TRANSLATION_MAX);
  }, []);

  return {
    translateCfg, setTranslateCfg, translateModalOpen, setTranslateModalOpen,
    aiTranslateSetupOpen, setAiTranslateSetupOpen, draftTranslateResumeSeq,
    pendingTranslateActionRef, translationsByMsg, setTranslationsByMsg,
    setThreadAutoTranslate, threadTranslating, activeThreadLang, translateBatchMessages,
    handleTranslateSingle, handleToggleThreadTranslate, handleOpenDraftAiTranslateSetup,
    handleAiTranslateSetupReady, applyTranslationConfig, clearTranslationCache,
    resetTranslations, trimTranslationCache,
  };
}
