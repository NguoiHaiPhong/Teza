import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Download, Loader2, Send, Sparkles, X } from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useI18n } from "../i18n";
import type { AiConfigDto } from "../types";
import { readMemeImage } from "../utils/memeImage";
import { generateMemeImage, memeProvider } from "../utils/memeStudio";
import {
  CARD_GIF_FRAME_MS,
  CARD_GIF_FRAMES,
  CARD_TEMPLATES,
  cardIssueMessage,
  cardMessageText,
  coupletDedication,
  coupletWords,
  createCardSpec,
  drawCardFrame,
  getCardDimensions,
  getCardIssue,
  renderCardToAnimatedGifFile,
  renderCardToPngFile,
  type CardIssue,
  type CardRenderSpec,
} from "../utils/cardRenderer";
import { isImeComposingEvent } from "../utils/searchNormalize";

export interface AiCardStudioModalProps {
  open: boolean;
  initialPreset?: string;
  initialRecipientName?: string;
  initialPrompt?: string;
  initialComposedText?: string;
  initialAiBackground?: ImageBitmap | null;
  initialArtOnly?: boolean;
  submitLabel?: string;
  isLocked?: boolean;
  onClose: () => void;
  onDiscard?: () => void;
  onBackToMessage?: (ctx: {
    preset: string;
    recipientName: string;
    instruction: string;
    composedText: string;
  }) => void;
  onSubmitFile: (file: File, caption: string) => Promise<void> | void;
  onOpenAiSetup?: () => void;
}

const presets = [
  { id: "birthday", vi: "Sinh nhật", en: "Birthday", ko: "생일" },
  { id: "couplet", vi: "Câu đối", en: "Couplet", ko: "대련" },
  { id: "celebration", vi: "Chúc mừng", en: "Congrats", ko: "축하" },
  { id: "thanks", vi: "Cảm ơn", en: "Thanks", ko: "감사" },
  { id: "announcement", vi: "Thông báo", en: "Notice", ko: "공지" },
  { id: "custom", vi: "Tùy chỉnh", en: "Custom", ko: "직접 입력" },
];

const field = "min-w-0 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] font-normal text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]";
const label = "grid min-w-0 gap-1.5 text-xs font-medium text-[var(--text-secondary)]";
const button = "hover-menu inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs font-medium disabled:opacity-50";

function selection(active: boolean) {
  return {
    background: active ? "var(--accent)" : "var(--bg-surface)",
    color: active ? "var(--text-on-accent)" : "var(--text-primary)",
    borderColor: active ? "var(--accent)" : "var(--border-subtle)",
  };
}

export function AiCardStudioModal(props: AiCardStudioModalProps) {
  if (!props.open) return null;
  return <CardStudio {...props} />;
}

function CardStudio({
  initialPreset = "birthday",
  initialRecipientName = "",
  initialPrompt = "",
  initialComposedText,
  initialAiBackground = null,
  initialArtOnly = false,
  submitLabel,
  isLocked = false,
  onClose,
  onDiscard = onClose,
  onBackToMessage,
  onSubmitFile,
  onOpenAiSetup,
}: AiCardStudioModalProps) {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => lang === "en" ? en : lang === "ko" ? ko : vi;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const requestId = useRef(0);
  const [preset, setPreset] = useState(initialPreset);
  const [tone, setTone] = useState("warm");
  const [prompt, setPrompt] = useState(initialPrompt);
  const [spec, setSpec] = useState<CardRenderSpec>(() => ({
    ...createCardSpec(initialPreset, initialRecipientName, initialComposedText, lang),
    backgroundImage: initialAiBackground,
    artOnly: initialArtOnly,
  }));
  const [aiConfig, setAiConfig] = useState<AiConfigDto | null>(null);
  const [relayEnabled, setRelayEnabled] = useState(false);
  const [aiStyle, setAiStyle] = useState<string>("card_watercolor");
  const [artBusy, setArtBusy] = useState(false);
  const ownBitmapRef = useRef<ImageBitmap | null>(null);
  const artAbortRef = useRef<AbortController | null>(null);
  const [format, setFormat] = useState<"gif" | "png">("png");
  const [pending, setPending] = useState<"ai" | "download" | "submit" | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [interacted, setInteracted] = useState(false);
  const [issue, setIssue] = useState<CardIssue | null>(() => getCardIssue(spec));
  const busy = pending !== null || artBusy;
  const couplet = spec.templateId === "tet_couplet";
  const recipient = spec.recipientName ?? "";
  const preview = getCardDimensions(spec.templateId, "preview");
  const size = getCardDimensions(spec.templateId, format);
  const body = spec.bodyLines.join("\n");
  const back = onBackToMessage && (() => onBackToMessage({
    preset, recipientName: recipient, instruction: prompt, composedText: cardMessageText(spec),
  }));
  const canUseNanoBanana =
    memeProvider({ aiConfig, relayEnabled, demo: !isTauri() }) === "antigravity";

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
      ownBitmapRef.current?.close();
    };
  }, []);

  const discard = () => {
    if (busy) return;
    artAbortRef.current?.abort();
    onDiscard();
  };

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || isLocked) {
      setPending(null);
      setProgress(0);
      return;
    }
    element.showModal();
    element.querySelector<HTMLElement>("[data-card-focus]")?.focus({ preventScroll: true });
    return () => {
      requestId.current++;
      element.close();
    };
  }, [isLocked]);

  useLayoutEffect(() => {
    if (isLocked) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) {
      setError(tr("Không thể xem trước thiệp.", "Card preview is unavailable.", "미리보기를 사용할 수 없습니다."));
      return;
    }
    const invalid = getCardIssue(spec, ctx);
    setIssue(invalid);
    let timer: number | undefined;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const paint = () => {
      window.clearInterval(timer);
      let frame = 0;
      const draw = () => {
        drawCardFrame(ctx, canvas.width, canvas.height, spec, frame / CARD_GIF_FRAMES);
        frame = (frame + 1) % CARD_GIF_FRAMES;
      };
      draw();
      if (format === "gif" && !invalid && !motion.matches && !document.hidden && !busy) {
        timer = window.setInterval(draw, CARD_GIF_FRAME_MS);
      }
    };
    paint();
    motion.addEventListener("change", paint);
    document.addEventListener("visibilitychange", paint);
    return () => {
      window.clearInterval(timer);
      motion.removeEventListener("change", paint);
      document.removeEventListener("visibilitychange", paint);
    };
  }, [isLocked, spec, format, busy]);

  if (isLocked) return null;

  const change = (patch: Partial<CardRenderSpec>) => {
    setInteracted(true);
    setSpec((previous) => ({ ...previous, ...patch }));
    setError("");
  };

  const choosePreset = (next: string) => {
    if (next === preset) return;
    setSpec((prev) => ({
      ...createCardSpec(next, recipient, cardMessageText(prev) || undefined, lang),
      backgroundImage: prev.backgroundImage,
      artOnly: prev.artOnly,
    }));
    setPreset(next);
    setError("");
  };

  const paintAiBackground = async () => {
    if (busy || !canUseNanoBanana || !aiConfig) return;
    const brief = (prompt.trim() || `${preset} artistic greeting card${recipient ? ` for ${recipient}` : ""}`).slice(0, 580);
    const controller = new AbortController();
    artAbortRef.current = controller;
    setArtBusy(true);
    setError("");
    try {
      const buf = await generateMemeImage(
        {
          aiConfig,
          relayEnabled,
          demo: false,
          mode: "create",
          instruction: brief,
          aspectRatio: couplet ? "3:4" : "4:3",
          stylePreset: aiStyle,
          purpose: spec.artOnly ? "card_full" : "card_bg",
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
      ownBitmapRef.current?.close();
      ownBitmapRef.current = parsed.bitmap;
      change({ backgroundImage: parsed.bitmap });
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!controller.signal.aborted) setArtBusy(false);
    }
  };

  const generate = async () => {
    if (busy) return;
    const token = ++requestId.current;
    setPending("ai");
    setError("");
    try {
      const design = await bridge.aiGenerateCardDesign({
        instruction: prompt.trim() || (couplet ? tr("Viết hai vế câu đối.", "Write a couplet.", "대련을 작성해 주세요.") : spec.headline || body),
        preset, recipientName: recipient, tone, lang,
      });
      if (token !== requestId.current) return;
      if (couplet) {
        change(createCardSpec("couplet", recipient, design.body_lines.join("\n"), lang));
      } else {
        const template = CARD_TEMPLATES.find((t) => t.id === design.template_id && t.id !== "tet_couplet");
        change({
          headline: design.headline, subtitle: design.subtitle, bodyLines: design.body_lines,
          templateId: template?.id ?? spec.templateId,
          footer: spec.footer,
        });
      }
    } catch (err) {
      if (token !== requestId.current) return;
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      if (/đang tắt|login|đăng nhập/iu.test(message)) onOpenAiSetup?.();
    } finally {
      if (token === requestId.current) setPending(null);
    }
  };

  const exportCard = async (action: "download" | "submit") => {
    if (busy || (issue && !spec.artOnly)) return;
    const token = ++requestId.current;
    setPending(action);
    setError("");
    try {
      const file = format === "gif"
        ? await renderCardToAnimatedGifFile(spec, (pct) => { if (token === requestId.current) setProgress(pct); })
        : await renderCardToPngFile(spec);
      if (token !== requestId.current) return;
      if (action === "submit") {
        await onSubmitFile(file, "");
        if (token === requestId.current) onClose();
      } else {
        const a = document.createElement("a");
        const url = URL.createObjectURL(file);
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    } catch (err) {
      if (token === requestId.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (token === requestId.current) {
        setPending(null);
        setProgress(0);
      }
    }
  };

  const closeLabel = tr("Đóng", "Close", "닫기");
  const bodyLabel = couplet
    ? tr("Hai vế · mỗi vế một dòng", "Two verses · one per line", "두 구절 · 한 줄씩")
    : tr("Nội dung", "Message", "내용");
  const recipientLabel = tr("Người nhận", "Recipient", "받는 사람");
  const counts = spec.bodyLines.map((line) => coupletWords(line).length);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className="fixed inset-0 m-auto max-h-[94dvh] w-[calc(100%-1.5rem)] max-w-[940px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel-solid)] text-[var(--text-primary)] shadow-2xl backdrop:bg-black/55 open:flex open:flex-col [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[var(--accent)]"
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (isImeComposingEvent(event) || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        discard();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) discard();
      }}
    >
        <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          {back && (
            <button type="button" disabled={busy} className={button} onClick={back}>
              <ArrowLeft className="h-4 w-4" /> {tr("Về tin nhắn", "Back to message", "메시지로 돌아가기")}
            </button>
          )}
          <h3 id={titleId} className="min-w-0 flex-1 text-[15px] font-semibold">
            {couplet ? tr("Thiệp câu đối dọc", "Vertical couplet", "세로 대련 카드") : tr("Thiết kế thiệp", "Card studio", "카드 만들기")}
          </h3>
          <button type="button" disabled={busy} onClick={discard} aria-label={closeLabel} className="hover-menu rounded-lg p-2">
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="grid min-h-0 gap-4 overflow-y-auto p-4 sm:gap-5 sm:p-5 md:grid-cols-[1fr_1.08fr]">
          <fieldset disabled={busy} className="min-w-0 space-y-3.5">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("Loại thiệp", "Occasion", "카드 종류")}>
              {presets.map((p) => (
                <button key={p.id} type="button" aria-pressed={preset === p.id} onClick={() => choosePreset(p.id)}
                  className="rounded-full border px-2.5 py-1.5 text-xs font-medium" style={selection(preset === p.id)}>
                  {p[lang]}
                </button>
              ))}
            </div>
            {couplet ? (
              <label className={label}>
                {recipientLabel}
                <input className={field} data-card-focus value={recipient} autoComplete="off" onChange={(e) => change({
                  recipientName: e.target.value, headline: coupletDedication(e.target.value, lang),
                })} />
              </label>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className={label}>
                  {tr("Tiêu đề", "Title", "제목")}
                  <input className={field} data-card-focus value={spec.headline} onChange={(e) => change({ headline: e.target.value })} />
                </label>
                <label className={label}>
                  {tr("Lời gọi hoặc phụ đề", "Greeting or subtitle", "인사말 또는 부제")}
                  <input className={field} value={spec.subtitle} onChange={(e) => change({ subtitle: e.target.value })} />
                </label>
              </div>
            )}
            {couplet && counts.length === 2 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <strong>{tr("Lời tặng", "Your verses", "두 구절")}</strong>
                <span className="text-xs text-[var(--text-secondary)]">{counts.join(" / ")} {tr("tiếng", "words", "단어")}</span>
              </div>
            )}
            {couplet && spec.bodyLines.length === 2 ? spec.bodyLines.map((line, i) => (
              <label key={i} className={label}>
                {i === 0 ? tr("Vế trên · bên phải", "First verse · right", "첫 구절 · 오른쪽") : tr("Vế dưới · bên trái", "Second verse · left", "둘째 구절 · 왼쪽")}
                <textarea rows={1} value={line} className={`${field} resize-y`} onChange={(e) => {
                  const lines = [...spec.bodyLines];
                  lines[i] = e.target.value;
                  change({ bodyLines: lines.join("\n").split("\n") });
                }} />
              </label>
            )) : (
              <label className={label}>
                {bodyLabel}
                <textarea className={`${field} resize-y`} rows={4} value={body} onChange={(e) => change({ bodyLines: e.target.value.split("\n") })} />
              </label>
            )}
            {couplet ? (
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {tr("Đọc cột phải trước, từ trên xuống. Mỗi vế tối đa 10 tiếng.", "Read the right scroll first, top to bottom. Up to 10 words per verse.", "오른쪽부터 위에서 아래로 읽습니다. 구절당 최대 10단어입니다.")}
              </p>
            ) : (
              <>
                <label className={label}>
                  {tr("Chữ ký (tùy chọn)", "Signature (optional)", "서명 (선택)")}
                  <input className={field} value={spec.footer} onChange={(e) => change({ footer: e.target.value })} />
                </label>
                <div className={label}>
                  {tr("Nền thiệp AI (Nano Banana) & mẫu có sẵn", "AI Art Background (Nano Banana) & styles", "AI 배경 (Nano Banana) 및 스타일")}
                  <div className="flex flex-wrap gap-1">
                    {[
                      { id: "card_calligraphy", vi: "Thư pháp", en: "Calligraphy", ko: "서예" },
                      { id: "card_watercolor", vi: "Màu nước", en: "Watercolor", ko: "수채화" },
                      { id: "card_luxury", vi: "Ép kim", en: "Luxury foil", ko: "럭셔리" },
                      { id: "card_3d_birthday", vi: "3D sinh nhật", en: "3D party", ko: "3D 생일" },
                      { id: "card_fireworks", vi: "Pháo hoa", en: "Fireworks", ko: "불꽃" },
                    ].map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        aria-pressed={aiStyle === st.id}
                        onClick={() => setAiStyle(st.id)}
                        className="rounded-full border px-2 py-1 text-[11px] font-medium"
                        style={selection(aiStyle === st.id)}
                      >
                        {st[lang]}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={Boolean(spec.artOnly)}
                        onChange={(e) => change({ artOnly: e.target.checked })}
                      />
                      {tr("Chỉ ảnh AI (không phủ chữ)", "AI artwork only", "AI 이미지 전체")}
                    </label>
                    <div className="flex items-center gap-1.5">
                      {spec.backgroundImage && (
                        <button
                          type="button"
                          onClick={() => change({ backgroundImage: null, artOnly: false })}
                          className={button}
                        >
                          {tr("Bỏ nền AI", "Clear AI bg", "배경 제거")}
                        </button>
                      )}
                      {canUseNanoBanana ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void paintAiBackground()}
                          className="tf-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                        >
                          {artBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                          {tr("Vẽ nền AI", "Paint AI bg", "AI 배경 그리기")}
                        </button>
                      ) : onOpenAiSetup ? (
                        <button type="button" onClick={onOpenAiSetup} className="text-xs font-semibold text-[var(--accent)] underline">
                          {tr("Bật Antigravity AI", "Enable Antigravity AI", "Antigravity 설정")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-1 grid grid-cols-3 gap-2">
                    {CARD_TEMPLATES.filter((tpl) => tpl.id !== "tet_couplet").map((tpl) => (
                      <button key={tpl.id} type="button" aria-pressed={!spec.backgroundImage && spec.templateId === tpl.id} onClick={() => change({ templateId: tpl.id, backgroundImage: null, artOnly: false })}
                        className="overflow-hidden rounded-lg border text-left text-[11px]" style={selection(!spec.backgroundImage && spec.templateId === tpl.id)}>
                        <span className="block h-6" style={{ background: tpl.swatch }} />
                        <span className="block px-2 py-1">{tr(tpl.labelVi, tpl.labelEn, tpl.labelKo)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            <details className="border-t border-[var(--border-subtle)] pt-3 text-xs">
              <summary className="cursor-pointer font-medium">{tr("Viết lại bằng AI", "Rewrite with AI", "AI로 다시 쓰기")}</summary>
              <label className={`${label} mt-3`}>
                {tr("Yêu cầu mới", "New instructions", "새 요청")}
                <textarea className={field} rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select className={`${field} flex-1`} value={tone} aria-label={tr("Giọng điệu", "Tone", "어조")} onChange={(e) => setTone(e.target.value)}>
                  <option value="warm">{tr("Ấm áp", "Warm", "따뜻하게")}</option>
                  <option value="formal">{tr("Trang trọng", "Formal", "격식 있게")}</option>
                  <option value="casual">{tr("Thân mật", "Friendly", "친근하게")}</option>
                  <option value="funny">{tr("Hài hước", "Playful", "유쾌하게")}</option>
                </select>
                <button type="button" className={button} onClick={() => void generate()}>
                  {pending === "ai" ? <Loader2 className="h-4 w-4 motion-safe:animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {tr("Viết lại lời", "Rewrite text", "다시 쓰기")}
                </button>
              </div>
            </details>
          </fieldset>
          <div className="row-start-1 mx-auto w-full min-w-0 max-w-[436px] self-start md:col-start-2">
            <div className="mb-2 flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>{tr("Xem trước", "Preview", "미리보기")}</span>
              <span>{size.width} × {size.height} · {format.toUpperCase()}</span>
            </div>
            <canvas ref={canvasRef} width={preview.width} height={preview.height} role="img"
              aria-label={issue ? cardIssueMessage(issue, lang) : [spec.headline, spec.subtitle, body, spec.footer].filter(Boolean).join(". ")}
              className="mx-auto block h-auto w-full rounded-xl shadow-sm"
              style={{ maxWidth: couplet ? "min(100%, 51vh)" : "100%" }} />
          </div>
        </div>
        <footer className="grid gap-2 border-t border-[var(--border-subtle)] px-4 py-3">
          {(error || (issue && (interacted || issue !== "empty"))) && (
            <p role="status" className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]">
              {issue ? cardIssueMessage(issue, lang) : error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1" role="group" aria-label={tr("Định dạng ảnh", "Image format", "이미지 형식")}>
              {(["png", "gif"] as const).map((id) => (
                <button key={id} type="button" className="rounded-lg border px-3 py-2 text-xs font-medium" disabled={busy}
                  aria-pressed={format === id} style={selection(format === id)} onClick={() => setFormat(id)}>
                  {id === "png" ? tr("Ảnh tĩnh PNG", "Still PNG", "정지 PNG") : tr("Ảnh động GIF", "Animated GIF", "움직이는 GIF")}
                </button>
              ))}
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
              <button type="button" className={button} disabled={busy || (!!issue && !spec.artOnly)} onClick={() => void exportCard("download")}>
                <Download className="h-4 w-4" /> {tr("Tải về", "Save", "저장")}
              </button>
              <button type="button" disabled={busy || (!!issue && !spec.artOnly)} onClick={() => void exportCard("submit")}
                className="tf-btn inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50">
                {pending === "submit" ? <Loader2 className="h-4 w-4 motion-safe:animate-spin" /> : <Send className="h-4 w-4" />}
                <span className="break-words">{submitLabel || tr("Gửi thiệp", "Send card", "카드 보내기")}</span>
              </button>
              {progress > 0 && <span role="status" className="self-center text-xs">{progress}%</span>}
            </div>
          </div>
        </footer>
    </dialog>
  );
}
