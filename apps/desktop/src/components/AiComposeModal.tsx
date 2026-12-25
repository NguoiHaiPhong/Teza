import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Image as ImageIcon, Loader2, MessageSquare, RefreshCw, Send, Sparkles, Wand2, X } from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useI18n } from "../i18n";
import type { AiConfigDto } from "../types";
import type { AiComposedMessageDto } from "../utils/automationHelpers";
import {
  composeActionLabel, composeTextMessage, editComposedText, resolveComposeRequest, restoreCardDraft,
  type ComposeAction, type ComposeDraft, type ComposePreview,
} from "../utils/aiCompose";
import {
  cardIssueMessage, coupletDedication, coupletWords, createCardSpec, getCardDimensions, getCardIssue,
  type CardIssue,
} from "../utils/cardLayout";
import { drawCardFrame, fileToBase64 } from "../utils/cardRenderer";
import { readMemeImage } from "../utils/memeImage";
import { generateMemeImage, memeProvider } from "../utils/memeStudio";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { renderRichTextToHtml } from "../utils/wysiwygModel";
import { AiCardStudioModal } from "./AiCardStudioModal";

export interface AiComposeModalProps {
  initialView: ComposePreview;
  initialPreset: string;
  initialRecipientName?: string;
  action: ComposeAction;
  destination?: string;
  isLocked?: boolean;
  onClose: () => void;
  onApply: (result: AiComposedMessageDto) => Promise<void> | void;
  onSubmitFile: (file: File, caption: string) => Promise<void> | void;
  onOpenAiSetup?: () => void;
}

const field = "block w-full min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-normal text-[var(--text-primary)]";
const label = "grid min-w-0 gap-1.5 text-xs font-medium text-[var(--text-secondary)]";
const button = "inline-flex min-h-9 max-w-full items-center justify-center gap-2 rounded-xl px-3.5 py-2 text-[13px] font-semibold disabled:opacity-50";
const secondary = `${button} hover-menu border border-[var(--border-subtle)] bg-[var(--bg-surface)]`;
const primary = `${button} bg-[var(--accent)] text-[var(--text-on-accent)] enabled:hover:brightness-110`;

const AI_CARD_STYLES = [
  { id: "card_calligraphy", vi: "Thư pháp giấy dó", en: "Calligraphy", ko: "서예 한지" },
  { id: "card_watercolor", vi: "Màu nước hoa cỏ", en: "Watercolor", ko: "수채화" },
  { id: "card_luxury", vi: "Sang trọng ép kim", en: "Luxury foil", ko: "럭셔리 골드" },
  { id: "card_3d_birthday", vi: "3D sinh nhật", en: "3D party", ko: "3D 생일" },
  { id: "card_fireworks", vi: "Pháo hoa lễ hội", en: "Fireworks", ko: "불꽃 축제" },
] as const;

export function AiComposeModal({
  initialView, initialPreset, initialRecipientName = "", action, destination = "", isLocked = false,
  onClose, onApply, onSubmitFile, onOpenAiSetup,
}: AiComposeModalProps) {
  const { lang, t } = useI18n();
  const tr = (vi: string, en: string, ko: string) => lang === "en" ? en : lang === "ko" ? ko : vi;
  const presets = [
    { id: "birthday", name: tr("Sinh nhật", "Birthday", "생일"), prompt: tr("Viết lời chúc sinh nhật ngắn gọn, ấm áp.", "Write a short, warm birthday wish.", "짧고 따뜻한 생일 축하 메시지를 써 주세요.") },
    { id: "couplet", name: tr("Câu đối", "Couplet", "대련"), prompt: tr("Viết một câu đối vui, mỗi vế bảy tiếng.", "Write a playful couplet with seven words per line.", "각 구절이 일곱 단어인 재치 있는 대련을 써 주세요.") },
    { id: "celebration", name: tr("Chúc mừng", "Congrats", "축하"), prompt: tr("Viết lời chúc mừng một thành công mới.", "Congratulate someone on a new achievement.", "새로운 성취를 축하하는 글을 써 주세요.") },
    { id: "announcement", name: tr("Thông báo", "Notice", "공지"), prompt: tr("Viết thông báo với tiêu đề và các ý chính.", "Write a notice with a title and key points.", "제목과 핵심 내용이 있는 공지를 써 주세요.") },
    { id: "thanks", name: tr("Cảm ơn", "Thanks", "감사"), prompt: tr("Viết lời cảm ơn chân thành.", "Write a sincere thank-you note.", "진심이 담긴 감사 메시지를 써 주세요.") },
    { id: "custom", name: tr("Tự do", "Custom", "직접 입력"), prompt: "" },
  ];
  const [draft, setDraft] = useState<ComposeDraft>(() => ({
    preset: initialPreset, recipientName: initialRecipientName,
    instruction: initialView === "card" ? "" : presets.find((item) => item.id === initialPreset)?.prompt ?? "",
    message: null,
  }));
  const [tone, setTone] = useState("warm");
  const [preview, setPreview] = useState<ComposePreview>(initialView);
  const [studio, setStudio] = useState(initialView === "card");
  const [busy, setBusy] = useState<"generate" | "apply" | "art" | null>(null);
  const [error, setError] = useState("");
  const [layoutIssue, setLayoutIssue] = useState<CardIssue | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfigDto | null>(null);
  const [relayEnabled, setRelayEnabled] = useState(false);
  const [cardStyle, setCardStyle] = useState<string>("card_watercolor");
  const [artOnly, setArtOnly] = useState(false);
  const [aiBgBitmap, setAiBgBitmap] = useState<ImageBitmap | null>(null);
  const requestId = useRef(0);
  const artAbortRef = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!isTauri()) return;
    void Promise.all([bridge.aiGetConfig(), bridge.getRelayConfig()])
      .then(([cfg, relay]) => {
        setAiConfig(cfg);
        setRelayEnabled(Boolean(relay.enabled));
      })
      .catch(() => {});
    return () => {
      artAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      aiBgBitmap?.close();
    };
  }, [aiBgBitmap]);

  const canUseNanoBanana =
    memeProvider({ aiConfig, relayEnabled, demo: !isTauri() }) === "antigravity";

  const { message, preset, recipientName, instruction } = draft;
  const isCouplet = preset === "couplet";
  const lines = message?.text.split("\n") ?? [];
  const splitVerses = isCouplet && lines.length === 2;
  const card = useMemo(() => {
    const base = createCardSpec(preset, recipientName, message?.text, lang);
    // Preserve a tasteful occasion headline when switching from a formatted message to a card!
    if (message?.text && preset !== "couplet" && !base.headline.trim()) {
      const defaults: Record<string, string> = {
        birthday: tr("Chúc mừng sinh nhật", "Happy birthday", "생일 축하해요"),
        celebration: tr("Chúc mừng!", "Congratulations!", "축하합니다!"),
        thanks: tr("Lời cảm ơn", "Thank you", "감사합니다"),
        announcement: tr("Thông báo", "Notice", "공지사항"),
      };
      if (defaults[preset]) base.headline = defaults[preset];
    }
    return { ...base, backgroundImage: aiBgBitmap, artOnly };
  }, [preset, recipientName, message, lang, aiBgBitmap, artOnly]);
  const size = getCardDimensions(card.templateId, "preview");
  const issue = message && getCardIssue(card);
  const showingCard = preview === "card" && !!message;
  const warning = issue || (showingCard && layoutIssue);
  const textResult = useMemo(() => composeTextMessage(draft, coupletDedication(recipientName, lang)), [draft, recipientName, lang]);
  const html = useMemo(() => textResult ? renderRichTextToHtml(textResult.text, textResult.text_styles) : "", [textResult]);
  const applyLabel = composeActionLabel(action, destination, lang);
  const submitLabel = action === "schedule" ? tr("Đính kèm vào lịch", "Attach to schedule", "예약에 첨부") : composeActionLabel("send", destination, lang);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || studio || isLocked) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-compose-focus]")?.focus();
    return () => {
      requestId.current++;
      element.close();
    };
  }, [isLocked, studio]);

  useLayoutEffect(() => {
    if (isLocked) setBusy(null);
    const surface = canvas.current;
    const ctx = surface?.getContext("2d");
    if (!showingCard || !surface || studio || isLocked) return;
    if (!ctx) {
      setPreview("text");
      setError(tr("Không thể xem trước thiệp.", "Card preview is unavailable.", "카드 미리보기를 사용할 수 없습니다."));
      return;
    }
    setLayoutIssue(getCardIssue(card, ctx));
    drawCardFrame(ctx, surface.width, surface.height, card, 0);
  }, [card, showingCard, isLocked, studio]);

  function change(patch: Partial<ComposeDraft>) {
    setDraft({ ...draft, ...patch });
    setError("");
  }

  function requestClose() {
    if (busy === "apply") return;
    artAbortRef.current?.abort();
    onClose();
  }

  async function generate(overrideInstruction?: string) {
    const promptText = (overrideInstruction ?? instruction).trim();
    if (busy || isLocked || !promptText) return;
    const token = ++requestId.current;
    const request = resolveComposeRequest(preset, promptText);
    setBusy("generate");
    setError("");
    try {
      const result = await bridge.aiComposeStyledMessage({
        instruction: promptText, preset: request.preset, recipientName: recipientName.trim(), tone, lang,
      });
      if (token !== requestId.current) return;
      if (!result.text.trim()) throw new Error(tr("AI chưa trả về nội dung. Hãy thử lại.", "No message returned. Try again.", "내용이 없습니다. 다시 시도해 주세요."));
      setDraft({ ...draft, preset: request.preset, message: result });
      setPreview(request.preview);
      requestAnimationFrame(() => {
        if (token === requestId.current) previewHeading.current?.focus();
      });
    } catch (err) {
      if (token === requestId.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (token === requestId.current) setBusy(null);
    }
  }

  async function generateAiCardArt() {
    if (busy || isLocked || !canUseNanoBanana || !aiConfig) return;
    const brief = (instruction.trim() || `${preset} greeting card${recipientName ? ` for ${recipientName}` : ""}`).slice(0, 580);
    const controller = new AbortController();
    artAbortRef.current = controller;
    setBusy("art");
    setError("");
    try {
      const buf = await generateMemeImage(
        {
          aiConfig,
          relayEnabled,
          demo: false,
          mode: "create",
          instruction: brief,
          aspectRatio: preset === "couplet" ? "3:4" : "4:3",
          stylePreset: cardStyle,
          purpose: artOnly ? "card_full" : "card_bg",
          cancelRequest: bridge.cancelMemeRequest,
        },
        controller.signal,
        bridge.aiGenerateMemeImage,
      );
      const parsed = await readMemeImage(buf, controller.signal);
      if (controller.signal.aborted) {
        parsed.bitmap.close();
        return;
      }
      setAiBgBitmap(parsed.bitmap);
      setPreview("card");
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  // Never hard-block non-empty text (soft warning only for unbalanced couplets).
  const invalidText = !message?.text.trim();
  async function apply() {
    if (busy || invalidText || !textResult || isLocked || showingCard) return;
    const token = ++requestId.current;
    setBusy("apply");
    setError("");
    try {
      await onApply(textResult);
      if (token === requestId.current) onClose();
    } catch (err) {
      if (token === requestId.current) {
        setBusy(null);
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }

  if (studio) {
    return (
      <AiCardStudioModal
        open
        isLocked={isLocked}
        initialPreset={message ? preset : resolveComposeRequest(preset, instruction).preset}
        initialRecipientName={recipientName}
        initialPrompt={instruction}
        initialComposedText={message?.text}
        initialAiBackground={aiBgBitmap}
        initialArtOnly={artOnly}
        submitLabel={submitLabel}
        onClose={onClose}
        onDiscard={initialView === "card" ? onClose : () => setStudio(false)}
        onBackToMessage={initialView === "card" ? undefined : (ctx) => {
          setDraft(restoreCardDraft(draft, ctx));
          setError("");
          setPreview("text");
          setStudio(false);
        }}
        onSubmitFile={async (file, caption) => {
          // Best-effort auto-save created AI card to local GIF/Meme library
          try {
            const b64 = await fileToBase64(file);
            void bridge.mediaLibrarySaveFromBytes({
              base64Data: b64,
              kind: "meme",
              title: `${preset} ${recipientName}`.trim() || "AI Card",
              source: "ai_card",
              pinned: false,
            }).catch(() => {});
          } catch {
            // ignore
          }
          await onSubmitFile(file, caption);
        }}
        onOpenAiSetup={onOpenAiSetup}
      />
    );
  }
  if (isLocked) return null;

  const bubble = (
    <div
      className="selectable-text msg-body-text ml-auto w-fit max-w-full rounded-2xl rounded-br-sm border border-[var(--bubble-out-border)] bg-[var(--bg-bubble-out)] px-4 py-3 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
  const generateLabel = busy === "generate" ? tr("Đang viết…", "Writing…", "작성 중…") : message
    ? tr("Tạo lại", "Regenerate", "다시 쓰기") : tr("Tạo lời nhắn", "Generate", "메시지 생성");
  const generateButton = (
    <button type="button" className={message ? secondary : primary} onClick={() => void generate()} disabled={!!busy || !instruction.trim()}>
      {busy === "generate" ? <Loader2 className="size-4 animate-spin" /> : message ? <RefreshCw className="size-4" /> : <Sparkles className="size-4" />}
      {generateLabel}
    </button>
  );

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-modal="true"
      className={`fixed inset-0 m-auto max-h-[94dvh] w-[calc(100%-1.5rem)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel-solid)] text-[var(--text-primary)] shadow-2xl backdrop:bg-black/55 open:flex open:flex-col [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[var(--accent)] ${message ? "max-w-[880px]" : "max-w-[560px]"}`}
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (isImeComposingEvent(e)) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          requestClose();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target instanceof HTMLTextAreaElement && e.target.name === "instruction") {
          e.preventDefault();
          void generate();
        }
      }}
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5">
        <Sparkles className="size-5 shrink-0 text-[var(--accent)]" />
        <h2 id={titleId} className="text-[16px] font-semibold">{tr("Soạn & Tạo thiệp AI", "AI Compose & Card", "AI 작성 및 카드")}</h2>
        <div role="group" aria-label={tr("Chế độ", "Mode", "모드")} className="ml-2 inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-0.5 text-xs">
          <button
            type="button"
            aria-pressed={!studio && preview === "text"}
            onClick={() => setPreview("text")}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold text-[var(--text-secondary)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)]"
          >
            <MessageSquare className="size-3.5" />
            {tr("Tin nhắn đẹp", "Message", "메시지")}
          </button>
          <button
            type="button"
            aria-pressed={preview === "card"}
            onClick={() => {
              if (message) setPreview("card");
              else setStudio(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold text-[var(--text-secondary)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)]"
          >
            <ImageIcon className="size-3.5" />
            {tr("Thiệp / GIF AI", "Card / GIF", "카드 / GIF")}
          </button>
        </div>
        <button type="button" onClick={requestClose} aria-label={t("close")} disabled={busy === "apply"} className="hover-menu ml-auto rounded-lg p-2"><X className="size-4" /></button>
      </header>
      <div className={`grid min-h-0 grid-cols-1 overflow-y-auto overscroll-contain ${message ? "md:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)]" : ""}`}>
        <fieldset disabled={!!busy} className="flex min-w-0 flex-col gap-3.5 p-4 sm:p-5">
          <div role="group" aria-label={tr("Mẫu tin", "Message type", "메시지 유형")} className="flex flex-wrap gap-1.5">
            {presets.map((item) => (
              <button
                key={item.id} type="button" aria-pressed={preset === item.id}
                className="hover-menu min-h-8 rounded-full border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)]"
                onClick={() => {
                  if (preset === item.id) return;
                  const usePreset = !instruction.trim() || presets.some((p) => p.prompt === instruction);
                  change({ preset: item.id, instruction: usePreset ? item.prompt : instruction });
                }}
              >{item.name}</button>
            ))}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(110px,0.65fr)] items-end gap-3">
            <label className={label}>
              {tr("Người nhận", "Recipient", "받는 사람")}
              <input className={`${field} h-[38px]`} autoComplete="off" value={recipientName} placeholder={tr("Tùy chọn", "Optional", "선택")} onChange={(e) => change({ recipientName: e.target.value })} />
            </label>
            <label className={label}>
              {tr("Giọng điệu", "Tone", "어조")}
              <select value={tone} className={`${field} h-[38px]`} onChange={(e) => setTone(e.target.value)}>
                <option value="warm">{tr("Ấm áp", "Warm", "따뜻하게")}</option>
                <option value="formal">{tr("Trang trọng", "Formal", "격식 있게")}</option>
                <option value="casual">{tr("Thân mật", "Friendly", "친근하게")}</option>
                <option value="funny">{tr("Hài hước", "Playful", "유쾌하게")}</option>
              </select>
            </label>
          </div>
          <label className={label}>
            {tr("Mô tả ngắn ý muốn (Ctrl+Enter để tạo)", "Describe what you want (Ctrl+Enter)", "원하는 내용을 설명하세요 (Ctrl+Enter)")}
            <textarea
              name="instruction" data-compose-focus={!message ? true : undefined}
              className={`${field} max-h-[calc(5lh+1rem+2px)] resize-none [field-sizing:content] ${message ? "min-h-[calc(2lh+1rem+2px)]" : "min-h-[calc(3lh+1rem+2px)]"}`}
              rows={3} value={instruction} onChange={(e) => change({ instruction: e.target.value })}
              placeholder={tr("Ví dụ: Chúc sinh nhật anh Minh vui vẻ, thăng tiến...", "Try: Warm birthday wish for Minh...", "예: 민수님 생일 축하 메시지...")}
            />
          </label>
          {message && (
            <div className="grid min-w-0 gap-2.5">
              {splitVerses ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[13px]">
                    <strong>{tr("Lời tặng", "Your verses", "두 구절")}</strong>
                    <span className="text-xs text-[var(--text-secondary)]">{lines.map((line) => coupletWords(line).length).join(" / ")} {tr("tiếng", "words", "단어")}</span>
                  </div>
                  {lines.map((line, index) => (
                    <label className={label} key={index}>
                      {index === 0 ? tr("Vế trên · bên phải", "First verse · right", "첫 구절 · 오른쪽") : tr("Vế dưới · bên trái", "Second verse · left", "둘째 구절 · 왼쪽")}
                      <input
                        className={field} data-compose-focus={index === 0 ? true : undefined} value={line}
                        onChange={(e) => {
                          const updated = [...lines];
                          updated[index] = e.target.value;
                          change({ message: editComposedText(message, updated.join("\n")) });
                        }}
                      />
                    </label>
                  ))}
                </>
              ) : (
                <label className={label}>
                  {tr("Chỉnh lời nhắn trực tiếp", "Edit message", "메시지 편집")}
                  <textarea data-compose-focus className={`${field} max-h-56 resize-y`} rows={4} value={message.text} onChange={(e) => change({ message: editComposedText(message, e.target.value) })} />
                </label>
              )}
              {warning && <p role="status" className="text-xs leading-relaxed text-[var(--status-warn-text)]">{cardIssueMessage(warning, lang)}</p>}
              {showingCard && preset !== "couplet" && (
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                  <div className="flex flex-wrap gap-1">
                    {AI_CARD_STYLES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        aria-pressed={cardStyle === st.id}
                        onClick={() => setCardStyle(st.id)}
                        className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)]"
                      >
                        {st[lang]}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={artOnly} onChange={(e) => setArtOnly(e.target.checked)} />
                      {tr("Để AI vẽ toàn bộ tranh", "Full AI illustration", "전체 AI 일러스트")}
                    </label>
                    {canUseNanoBanana ? (
                      <button
                        type="button"
                        disabled={busy === "art"}
                        onClick={() => void generateAiCardArt()}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent)] hover:brightness-105 disabled:opacity-50"
                      >
                        {busy === "art" ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                        {tr("Vẽ nền AI (Nano Banana)", "Paint AI art (Nano Banana)", "AI 배경 생성")}
                      </button>
                    ) : onOpenAiSetup ? (
                      <button type="button" onClick={onOpenAiSetup} className="text-xs font-semibold text-[var(--accent)] underline">
                        {tr("Bật Antigravity AI để vẽ nền", "Enable Antigravity AI", "Antigravity AI 설정")}
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          )}
        </fieldset>
        {message && (
          <section className="order-first flex min-w-0 flex-col gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-stage)] p-4 sm:p-5 md:order-none md:border-b-0 md:border-l">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 ref={previewHeading} tabIndex={-1} className="text-[13px] font-semibold">{tr("Xem trước", "Preview", "미리보기")}</h3>
            </div>
            {showingCard && (
              <canvas
                ref={canvas} width={size.width} height={size.height} role="img" aria-label={[card.headline, ...card.bodyLines].filter(Boolean).join(". ")}
                className={`mx-auto h-auto max-h-[45dvh] w-auto max-w-full rounded-xl object-contain ${warning && !artOnly ? "hidden" : ""}`}
              />
            )}
            {(!showingCard || (warning && !artOnly)) && bubble}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={!!busy}
                onClick={() => void generate(`${instruction.trim()}\n(Viết gọn gàng, súc tích hơn)`)}
                className="hover-menu rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
              >
                {tr("Viết gọn hơn", "Shorter", "더 짧게")}
              </button>
              <button
                type="button"
                disabled={!!busy}
                onClick={() => void generate(`${instruction.trim()}\n(Giọng điệu trang trọng, chuyên nghiệp hơn)`)}
                className="hover-menu rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
              >
                {tr("Trang trọng hơn", "More formal", "더 격식 있게")}
              </button>
              {!showingCard && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => setPreview("card")}
                  className="hover-menu inline-flex items-center gap-1 rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent)] disabled:opacity-50"
                >
                  <Wand2 className="size-3" />
                  {tr("Đổi sang Thiệp AI", "Make AI Card", "AI 카드로 전환")}
                </button>
              )}
            </div>
          </section>
        )}
      </div>
      {error && (
        <div role="alert" className="max-h-24 shrink-0 overflow-y-auto bg-[var(--danger-bg)] px-5 py-2 text-xs text-[var(--danger-text)] [overflow-wrap:anywhere]">
          {error}{" "}
          {onOpenAiSetup && /đang tắt|login|đăng nhập|sign in|로그인|MEME_IMAGE|MEME_CLI/i.test(error) && (
            <button className="underline" type="button" onClick={onOpenAiSetup}>{tr("Cài đặt AI", "AI settings", "AI 설정")}</button>
          )}
        </div>
      )}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:px-5">
        {!message ? (
          <button type="button" className={secondary} disabled={!!busy} onClick={() => setStudio(true)}>
            <Wand2 className="size-4" />{tr("Mở xưởng thiệp / GIF", "Card / GIF studio", "카드 / GIF 스튜디오")}
          </button>
        ) : generateButton}
        {!message ? generateButton : showingCard ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} disabled={!!busy} onClick={() => setStudio(true)}>
              <Download className="size-4" />{tr("Tùy chỉnh & xuất GIF", "Customize & export GIF", "편집 및 GIF 내보내기")}
            </button>
          </div>
        ) : (
          <button type="button" title={applyLabel} disabled={!!busy || invalidText} onClick={() => void apply()} className={primary}>
            {busy === "apply" ? <Loader2 className="size-4 animate-spin" /> : action === "send" && <Send className="size-4 shrink-0" />}
            <span className="truncate">{applyLabel}</span>
          </button>
        )}
      </footer>
    </dialog>
  );
}
