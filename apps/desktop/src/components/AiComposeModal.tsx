import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Image, Loader2, MessageSquare, RefreshCw, Send, Sparkles, Wand2, X } from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { AiComposedMessageDto } from "../utils/automationHelpers";
import {
  composeActionLabel, composeTextMessage, editComposedText, resolveComposeRequest, restoreCardDraft,
  type ComposeAction, type ComposeDraft, type ComposePreview,
} from "../utils/aiCompose";
import {
  cardIssueMessage, coupletDedication, coupletWords, createCardSpec, getCardDimensions, getCardIssue,
  type CardIssue,
} from "../utils/cardLayout";
import { drawCardFrame } from "../utils/cardRenderer";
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
    { id: "custom", name: tr("Tùy chỉnh", "Custom", "직접 입력"), prompt: "" },
  ];
  const [draft, setDraft] = useState<ComposeDraft>(() => ({
    preset: initialPreset, recipientName: initialRecipientName,
    instruction: initialView === "card" ? "" : presets.find((item) => item.id === initialPreset)?.prompt ?? "",
    message: null,
  }));
  const [tone, setTone] = useState("warm");
  const [preview, setPreview] = useState<ComposePreview>("text");
  const [studio, setStudio] = useState(initialView === "card");
  const [busy, setBusy] = useState<"generate" | "apply" | null>(null);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState<"close" | "regenerate" | null>(null);
  const [layoutIssue, setLayoutIssue] = useState<CardIssue | null>(null);
  const requestId = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const { message, preset, recipientName, instruction } = draft;
  const isCouplet = preset === "couplet";
  const lines = message?.text.split("\n") ?? [];
  const splitVerses = isCouplet && lines.length === 2;
  const card = useMemo(() => createCardSpec(preset, recipientName, message?.text, lang), [preset, recipientName, message, lang]);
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
    setConfirm(null);
    setDirty(true);
  }

  function requestClose() {
    if (busy === "apply") return;
    if (confirm) setConfirm(null);
    else if (dirty || message) setConfirm("close");
    else onClose();
  }

  async function generate(approved = false) {
    if (busy || isLocked || !instruction.trim()) return;
    if (message && dirty && !approved) {
      setConfirm("regenerate");
      return;
    }
    const token = ++requestId.current;
    const request = resolveComposeRequest(preset, instruction);
    setConfirm(null);
    setBusy("generate");
    setError("");
    try {
      const result = await bridge.aiComposeStyledMessage({
        instruction: instruction.trim(), preset: request.preset, recipientName: recipientName.trim(), tone, lang,
      });
      if (token !== requestId.current) return;
      if (!result.text.trim()) throw new Error(tr("AI chưa trả về nội dung. Hãy thử lại.", "No message returned. Try again.", "내용이 없습니다. 다시 시도해 주세요."));
      setDraft({ ...draft, preset: request.preset, message: result });
      setPreview(request.preview);
      setDirty(false);
      requestAnimationFrame(() => {
        if (token === requestId.current) previewHeading.current?.focus();
      });
    } catch (err) {
      if (token === requestId.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (token === requestId.current) setBusy(null);
    }
  }

  const invalidText = !message?.text.trim() || issue === "plain" || issue === "pair";
  async function apply() {
    if (busy || invalidText || !textResult || isLocked || confirm || showingCard) return;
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
        submitLabel={submitLabel}
        onClose={onClose}
        onDiscard={initialView === "card" ? onClose : () => setStudio(false)}
        onBackToMessage={initialView === "card" ? undefined : (ctx) => {
          setDraft(restoreCardDraft(draft, ctx));
          setDirty(true);
          setError("");
          setPreview("text");
          setStudio(false);
        }}
        onSubmitFile={onSubmitFile}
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
    ? tr("Viết lại", "Rewrite", "다시 쓰기") : tr("Tạo lời nhắn", "Generate message", "메시지 생성");
  const generateButton = (
    <button type="button" className={message ? secondary : primary} onClick={() => void generate()} disabled={!!busy || !instruction.trim() || !!confirm}>
      {busy === "generate" ? <Loader2 className="size-4 animate-spin" /> : message ? <RefreshCw className="size-4" /> : <Sparkles className="size-4" />}
      {generateLabel}
    </button>
  );

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-modal="true"
      className={`fixed inset-0 m-auto max-h-[94dvh] w-[calc(100%-1.5rem)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel-solid)] text-[var(--text-primary)] shadow-2xl backdrop:bg-black/55 open:flex open:flex-col [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[var(--accent)] ${message ? "max-w-[860px]" : "max-w-[548px]"}`}
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (isImeComposingEvent(e)) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          requestClose();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target instanceof HTMLTextAreaElement && e.target.name === "instruction") {
          e.preventDefault();
          if (!confirm) void generate();
        }
      }}
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3 sm:px-5">
        <Sparkles className="size-5 shrink-0 text-[var(--accent)]" />
        <h2 id={titleId} className="text-[16px] font-semibold">{tr("Soạn tin với AI", "Write with AI", "AI로 메시지 작성")}</h2>
        <button type="button" onClick={requestClose} aria-label={t("close")} disabled={busy === "apply"} className="hover-menu ml-auto rounded-lg p-2"><X className="size-4" /></button>
      </header>
      <div className={`grid min-h-0 grid-cols-1 overflow-y-auto overscroll-contain ${message ? "md:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)]" : ""}`}>
        <fieldset disabled={!!busy || !!confirm} className="flex min-w-0 flex-col gap-4 p-4 sm:p-5">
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
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(100px,0.65fr)] items-end gap-3">
            <label className={label}>
              {tr("Tên trong lời nhắn", "Name in message", "메시지 속 이름")}
              <input className={`${field} h-[38px]`} autoComplete="off" value={recipientName} placeholder={tr("Tùy chọn", "Optional", "선택")} onChange={(e) => change({ recipientName: e.target.value })} />
            </label>
            <label className={label}>
              {tr("Giọng điệu", "Tone", "어조")}
              <span className="relative block min-w-0">
                <select
                  value={tone}
                  className={`${field} flex! h-[38px] appearance-none items-center truncate pr-8 [&::picker-icon]:hidden`}
                  onChange={(e) => setTone(e.target.value)}
                >
                  <option value="warm">{tr("Ấm áp", "Warm", "따뜻하게")}</option>
                  <option value="formal">{tr("Trang trọng", "Formal", "격식 있게")}</option>
                  <option value="casual">{tr("Thân mật", "Friendly", "친근하게")}</option>
                  <option value="funny">{tr("Hài hước", "Playful", "유쾌하게")}</option>
                </select>
                <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2" />
              </span>
            </label>
          </div>
          <label className={label}>
            {tr("Bạn muốn viết gì?", "What should it say?", "어떤 내용을 쓸까요?")}
            <textarea
              name="instruction" data-compose-focus={!message ? true : undefined}
              className={`${field} max-h-[calc(5lh+1rem+2px)] resize-none [field-sizing:content] ${message ? "min-h-[calc(2lh+1rem+2px)]" : "min-h-[calc(3lh+1rem+2px)]"}`}
              rows={4} value={instruction} onChange={(e) => change({ instruction: e.target.value })}
              placeholder={tr("Ví dụ: Viết câu đối vui về họp đầu tuần, trình bày từ trên xuống…", "Try a playful vertical couplet about Monday meetings…", "예: 월요일 회의에 관한 재미있는 세로 대련을 써 주세요…")}
            />
          </label>
          {message && (
            <div className="grid min-w-0 gap-3">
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
                  {tr("Chỉnh lời nhắn", "Edit message", "메시지 편집")}
                  <textarea data-compose-focus className={`${field} max-h-60 resize-y`} rows={5} value={message.text} onChange={(e) => change({ message: editComposedText(message, e.target.value) })} />
                </label>
              )}
              {warning && <p role="status" className="text-xs leading-relaxed text-[var(--status-warn-text)]">{cardIssueMessage(warning, lang)}</p>}
              {showingCard && isCouplet && !warning && bubble}
            </div>
          )}
        </fieldset>
        {message && (
          <section className="order-first flex min-w-0 flex-col gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-stage)] p-4 sm:p-5 md:order-none md:border-b-0 md:border-l">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 ref={previewHeading} tabIndex={-1} className="text-[13px] font-semibold">{tr("Xem trước", "Preview", "미리보기")}</h3>
              <div role="group" aria-label={tr("Định dạng", "Format", "형식")} className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-1">
                {(["text", "card"] as const).map((mode) => (
                  <button
                    key={mode} type="button" aria-pressed={preview === mode} disabled={!!busy || !!confirm}
                    className="hover-menu inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] aria-pressed:bg-[var(--bg-active)] aria-pressed:text-[var(--text-primary)]"
                    onClick={() => setPreview(mode)}
                  >
                    {mode === "text" ? <MessageSquare className="size-3.5" /> : <Image className="size-3.5" />}
                    {mode === "text" ? tr("Tin nhắn", "Message", "메시지") : isCouplet ? tr("Thiệp dọc", "Vertical card", "세로 카드") : tr("Thiệp", "Card", "카드")}
                  </button>
                ))}
              </div>
            </div>
            {showingCard && (
              <canvas
                ref={canvas} width={size.width} height={size.height} role="img" aria-label={[card.headline, ...card.bodyLines].filter(Boolean).join(". ")}
                className={`mx-auto h-auto max-h-[45dvh] w-auto max-w-full rounded-xl object-contain ${warning ? "hidden" : ""}`}
              />
            )}
            {(!showingCard || warning) && bubble}
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {showingCard && warning ? tr("Đang hiển thị bản chữ. Chỉnh lời để xem thiệp.", "Showing the text until it fits the card.", "카드에 맞게 수정할 때까지 텍스트로 표시됩니다.")
                : showingCard && isCouplet ? tr("Đọc từ trên xuống, cột phải trước.", "Read top to bottom, right column first.", "오른쪽 열부터 위에서 아래로 읽습니다.")
                : showingCard ? tr("Có thể đổi mẫu và lưu ảnh ở bước tiếp theo.", "Choose a design or save the image next.", "다음 단계에서 디자인을 바꾸거나 이미지를 저장할 수 있습니다.")
                : tr("Dòng dài có thể tự ngắt trên màn hình nhỏ.", "Long lines may wrap on smaller screens.", "작은 화면에서는 긴 줄이 나뉠 수 있습니다.")}
            </p>
          </section>
        )}
      </div>
      {error && (
        <div role="alert" className="max-h-24 shrink-0 overflow-y-auto bg-[var(--danger-bg)] px-5 py-2 text-xs text-[var(--danger-text)] [overflow-wrap:anywhere]">
          {error}{" "}
          {onOpenAiSetup && /đang tắt|login|đăng nhập|sign in|로그인/i.test(error) && <button className="underline" type="button" onClick={onOpenAiSetup}>{tr("Cài đặt AI", "AI settings", "AI 설정")}</button>}
        </div>
      )}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-3 sm:px-5">
        {confirm ? (
          <>
            <p role="alert" className="text-[13px]">{confirm === "close" ? tr("Bỏ lời nhắn chưa dùng?", "Discard this message?", "이 메시지를 버릴까요?") : tr("Thay lời đã sửa bằng bản mới?", "Replace your edits with a new version?", "수정한 내용을 새 버전으로 바꿀까요?")}</p>
            <div className="ml-auto flex gap-2">
              <button type="button" autoFocus className={secondary} onClick={() => setConfirm(null)}>{t("cancel")}</button>
              <button type="button" className={primary} onClick={() => confirm === "close" ? onClose() : void generate(true)}>{confirm === "close" ? t("settingsDiscardLeaveBtn") : generateLabel}</button>
            </div>
          </>
        ) : (
          <>
            {!message ? (
              <button type="button" className={secondary} disabled={!!busy} onClick={() => setStudio(true)}><Wand2 className="size-4" />{tr("Tạo thiệp", "Make a card", "카드 만들기")}</button>
            ) : generateButton}
            {!message ? generateButton : showingCard ? (
              <button type="button" className={primary} disabled={!!busy || !!warning} onClick={() => setStudio(true)}>
                <Wand2 className="size-4" />{tr("Chỉnh thiệp", "Edit card", "카드 편집")}
              </button>
            ) : (
              <button type="button" title={applyLabel} disabled={!!busy || invalidText} onClick={(event) => { if (event.detail < 2) void apply(); }} className={primary}>
                {busy === "apply" ? <Loader2 className="size-4 animate-spin" /> : action === "send" && <Send className="size-4 shrink-0" />}
                <span className="truncate">{applyLabel}</span>
              </button>
            )}
          </>
        )}
      </footer>
    </dialog>
  );
}
