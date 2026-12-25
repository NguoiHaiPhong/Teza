import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Download, ImagePlus, Laugh, Loader2, Paperclip, Pause, Play, RefreshCw, Sparkles, X } from "lucide-react";
import { bridge, isTauri } from "../bridge";
import { useI18n } from "../i18n";
import type { KlipyMediaItem, SavedMediaItemDto } from "../types";
import { uint8ArrayToBase64 } from "../utils/clipboard";
import { getCachedMediaProtocolToken, getMediaProtocolToken } from "../utils/mediaCache";
import { decodeMemePhoto } from "../utils/memePhoto";
import { readMemeImage, type MemeImage } from "../utils/memeImage";
import { MemeImagePanel, type ImageIntent } from "./MemeImagePanel";
import {
  drawMemeFrame, getMemeCanvasSize, MEME_CAPTION_LIMIT, MEME_DURATION_MS, MemeRenderError, renderMeme,
  type MemeEffect, type MemePlacement, type MemeSettings, type MemeStyle, type MemeTemplate,
} from "../utils/memeRenderer";
import {
  MEME_PROMPT_LIMIT, MEME_TONES, approveMemePhoto, memeCaptionSamples, memeCliIssue,
  generateMemeImage, memeImageIssue, memeProvider, paintMemePreview, seedMemeStudio, suggestMemeCaptions, visibleMemeText,
  type MemeConfig, type MemePair, type MemeTone,
} from "../utils/memeStudio";
import { isImeComposingEvent } from "../utils/searchNormalize";

export type MemeSource =
  | { kind: "blank" }
  | { kind: "text"; text: string }
  | { kind: "photo"; loadImage: (signal: AbortSignal) => Promise<Blob> };

export interface MemeStudioModalProps {
  source: MemeSource;
  destination: string;
  aiConfig: MemeConfig | null;
  relayEnabled: boolean;
  canAttach?: boolean;
  onOpenAiSettings?: () => void;
  onAttach: (file: File, signal: AbortSignal) => Promise<void> | void;
  onClose: () => void;
}

type Action = "ai" | "attach" | "save";
type View = "edit" | "templates" | "ai" | "image";
type Background = MemeTemplate | "generated";
type Issue = MemeRenderError["code"] | Exclude<ReturnType<typeof memeImageIssue>, "MEME_IMAGE_PICK_REQUIRED">
  | "attach" | "ai" | "aiPhoto" | "photoSize" | "import";

const MAX_IMAGE_HISTORY = 8;
const button = "inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold disabled:opacity-50";
const choice = "hover-menu inline-flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-1.5 py-2 text-xs font-medium aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] disabled:opacity-50";
const field = "block w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-normal text-[var(--text-primary)]";
const label = "mb-1.5 flex items-center justify-between gap-2 text-xs font-semibold";
const muted = "text-xs font-normal leading-relaxed text-[var(--text-secondary)]";
const emoji = ["😂", "😅", "💀", "🤡", "👀", "🙃", "😭", "🔥", "🤝", "💯"];

function Thumbnail({ template, photo }: Pick<MemeSettings, "template" | "photo">) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!ref.current || (template === "photo" && !photo)) return;
    try {
      drawMemeFrame(ref.current, { template, photo, effect: "none", top: "", bottom: "" });
    } catch {
      ref.current.width = 0;
    }
  }, [template, photo]);
  return <canvas ref={ref} aria-hidden="true" width={96} height={96} className="size-10 shrink-0 rounded-lg object-cover" />;
}

function renderIssue(error: unknown): Issue {
  return error instanceof MemeRenderError ? error.code : "render";
}

function download(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}

async function autosaveMemeToLibrary(file: File, title: string) {
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const b64 = uint8ArrayToBase64(buf);
    await bridge.mediaLibrarySaveFromBytes({
      base64Data: b64,
      kind: file.type === "image/gif" ? "gif" : "meme",
      title: title.slice(0, 80) || "Meme",
      source: "meme_studio",
      pinned: false,
    });
  } catch {
    // best-effort only
  }
}

export function MemeStudioModal({
  source, destination, aiConfig, relayEnabled, canAttach = true, onOpenAiSettings, onAttach, onClose,
}: MemeStudioModalProps) {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const localPhotoPicker = useRef<HTMLInputElement>(null);
  const inputs = useRef<Record<keyof MemePair, HTMLTextAreaElement | null>>({ top: null, bottom: null });
  const activeField = useRef<keyof MemePair>("top");
  const operation = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<Action | "image" | "import" | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<Issue | null>(null);
  const [drawError, setDrawError] = useState<Issue | null>(null);
  const [photoError, setPhotoError] = useState<Issue | null>(null);
  const [photo, setPhoto] = useState<ImageBitmap | null>(null);
  const [retry, setRetry] = useState(0);
  const [seed] = useState(() => seedMemeStudio(source.kind === "text" ? source.text : ""));
  const [pair, setPair] = useState<MemePair>({ top: seed.top, bottom: seed.bottom });
  const [template, setTemplate] = useState<Background>(source.kind === "photo" ? "photo" : "panic");
  const [generated, setGenerated] = useState<MemeImage | null>(null);
  const [history, setHistory] = useState<MemeImage[]>([]);
  const [candidate, setCandidate] = useState<MemeImage | null>(null);
  const [pickRequired, setPickRequired] = useState(false);
  const imageResources = useRef(new Set<ImageBitmap>());
  const activeImageMode = useRef<ImageIntent["mode"] | null>(null);
  const comparison = useRef<HTMLCanvasElement>(null);
  const [style, setStyle] = useState<MemeStyle>("classic");
  const [fontScale, setFontScale] = useState<number>(1);
  const [placement, setPlacement] = useState<MemePlacement>("both");
  const [effect, setEffect] = useState<MemeEffect>("none");
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [view, setView] = useState<View>("edit");
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const [photoConsent, setPhotoConsent] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [instruction, setInstruction] = useState(seed.instruction);
  const [tone, setTone] = useState<MemeTone>("funny");
  const [suggestions, setSuggestions] = useState<MemePair[]>([]);
  const [klipyMemes, setKlipyMemes] = useState<KlipyMediaItem[]>([]);
  const [localMemes, setLocalMemes] = useState<SavedMediaItemDto[]>([]);
  const [tplLoading, setTplLoading] = useState(false);
  const [tplQuery, setTplQuery] = useState("");
  const [mediaToken, setMediaToken] = useState<string>(() => getCachedMediaProtocolToken() ?? "");

  const settings = useMemo<MemeSettings>(() => ({
    ...pair,
    template: template === "generated" ? "photo" : template,
    effect,
    style,
    fontScale,
    placement,
    photo: template === "generated" ? generated?.bitmap : template === "photo" ? photo : null,
  }), [pair, template, effect, style, fontScale, placement, photo, generated]);
  const outSize = getMemeCanvasSize(settings, effect === "none" ? 960 : 480);

  const access = { aiConfig, relayEnabled, demo: !isTauri() };
  const provider = memeProvider(access);
  const cloud = provider === "cloud";
  const cli = provider === "antigravity";
  const remote = cloud || cli;
  const model = aiConfig?.model || tr("Mặc định của CLI", "CLI default", "CLI 기본값");
  const shareablePhoto = view === "ai" && remote && settings.photo;
  const withPhoto = !!shareablePhoto && previewReady && photoConsent;
  const overLimit = instruction.length > MEME_PROMPT_LIMIT;
  const canRequest = (remote || provider === "demo") && !overLimit &&
    (instruction.trim() ? visibleMemeText(instruction) : withPhoto);
  const busy = !!pending;
  const format = effect === "none" ? "png" : "gif";
  const needsPhoto = settings.template === "photo" && !settings.photo;
  const issue = error || (needsPhoto && photoError) || drawError;
  const captions = pair.top + pair.bottom;
  const rawImage = template === "generated" && !captions.trim() && format === "png" ? generated : null;
  const reviewing = !!candidate || pickRequired;
  const canExport = !busy && !reviewing && !needsPhoto && !drawError && (!!rawImage || visibleMemeText(captions));
  const invalidPrompt = !!instruction.trim() && !visibleMemeText(instruction);
  const hiddenNotice = tr("Hãy xóa ký tự ẩn hoặc nhập lại nội dung.", "Remove invisible characters or retype the text.", "보이지 않는 문자를 삭제하거나 다시 입력하세요.");
  const loadImage = source.kind === "photo" ? source.loadImage : null;

  useLayoutEffect(() => {
    const element = dialog.current!;
    const resources = imageResources.current;
    element.showModal();
    return () => {
      operation.current?.abort();
      for (const bitmap of resources) bitmap.close();
      resources.clear();
      element.close();
    };
  }, []);

  useEffect(() => {
    if (view !== "templates" || !isTauri()) return;
    let cancelled = false;
    setTplLoading(true);
    void Promise.allSettled([
      bridge.mediaLibraryList({ kind: "meme", query: tplQuery, limit: 24 }),
      bridge.klipyBrowse({ kind: "meme", query: tplQuery, locale: lang === "ko" ? "kr" : lang === "en" ? "us" : "vn", perPage: 16 }),
      getMediaProtocolToken(),
    ]).then(([libRes, klipyRes, tokenRes]) => {
      if (cancelled) return;
      if (tokenRes.status === "fulfilled" && tokenRes.value) {
        setMediaToken(tokenRes.value);
      }
      setLocalMemes(libRes.status === "fulfilled" ? libRes.value : []);
      setKlipyMemes(klipyRes.status === "fulfilled" ? klipyRes.value : []);
      setTplLoading(false);
    });
    return () => { cancelled = true; };
  }, [view, tplQuery, lang]);

  useLayoutEffect(() => {
    const focus = busy ? stopButton.current : dialog.current?.querySelector<HTMLElement>(candidate ? "[data-meme-review]" : pickRequired ? "[data-meme-pick]" : "textarea");
    focus?.focus({ preventScroll: !reviewing && view !== "image" });
  }, [busy, view, reviewing, candidate, pickRequired]);

  useLayoutEffect(() => {
    const keep = new Set<ImageBitmap>();
    if (generated?.bitmap) keep.add(generated.bitmap);
    if (candidate?.bitmap) keep.add(candidate.bitmap);
    for (const h of history) keep.add(h.bitmap);
    for (const bitmap of imageResources.current) {
      if (!keep.has(bitmap)) {
        imageResources.current.delete(bitmap);
        bitmap.close();
      }
    }
    if (!comparison.current || !candidate) return;
    try {
      paintMemePreview(comparison.current, candidate.bitmap);
    } catch {
      setCandidate(null);
      setError("MEME_IMAGE_OUTPUT");
    }
  }, [candidate, generated, history]);

  useLayoutEffect(() => {
    const target = previewCanvas.current;
    setPreviewReady(false);
    if (!target || !shareablePhoto) return;
    try {
      paintMemePreview(target, shareablePhoto);
      setPreviewReady(true);
    } catch {
      target.width = 0;
    }
  }, [shareablePhoto]);

  useLayoutEffect(() => {
    if (!loadImage) return;
    const controller = new AbortController();
    const { signal } = controller;
    let bitmap: ImageBitmap | undefined;
    setPhoto(null);
    setPhotoError(null);
    void (async () => {
      try {
        bitmap = await decodeMemePhoto(await loadImage(signal), signal);
        if (signal.aborted) bitmap.close();
        else setPhoto(bitmap);
      } catch (err) {
        if (!signal.aborted) setPhotoError(err instanceof Error && err.message === "meme-photo-size" ? "photoSize" : "photo");
      }
    })();
    return () => { controller.abort(); bitmap?.close(); };
  }, [loadImage, retry]);

  useLayoutEffect(() => {
    const target = canvas.current;
    setDrawError(null);
    if (!target || needsPhoto) return;
    if (rawImage) {
      try { paintMemePreview(target, rawImage.bitmap); } catch { setDrawError("render"); }
      return;
    }
    let timer: number | undefined;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const reduce = () => { if (motion.matches) setPaused(true); };
    const paint = () => {
      window.clearInterval(timer);
      const animate = format === "gif" && !paused && !busy && !reviewing && !document.hidden;
      let frame = 0;
      const draw = () => {
        try {
          drawMemeFrame(target, settings, animate ? frame / MEME_DURATION_MS : undefined);
          frame = (frame + 100) % MEME_DURATION_MS;
        } catch (err) {
          window.clearInterval(timer);
          setDrawError(renderIssue(err));
        }
      };
      if (animate) timer = window.setInterval(draw, 100);
      draw();
    };
    paint();
    document.addEventListener("visibilitychange", paint);
    motion.addEventListener("change", reduce);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", paint);
      motion.removeEventListener("change", reduce);
    };
  }, [settings, busy, needsPhoto, format, paused, rawImage, reviewing]);

  const cancel = () => {
    operation.current?.abort();
    operation.current = null;
    activeImageMode.current = null;
    setPending(null);
  };
  const leaveReview = () => {
    setPickRequired(false);
    setCandidate(null);
    setError(null);
  };
  const escape = () => {
    if (busy) cancel();
    else if (reviewing) leaveReview();
    else if (view !== "edit") { setView("edit"); setError(null); }
    else onClose();
  };
  useLayoutEffect(() => {
    if (pending === "attach" && !canAttach) cancel();
  }, [canAttach, pending]);
  useLayoutEffect(() => {
    if (pending === "ai") cancel();
    setSuggestions([]);
    setError(null);
  }, [provider, aiConfig?.api_base_url, aiConfig?.model, lang, tone, instruction]);
  // Only reset photoConsent when the photo/provider changes (NOT while typing!).
  useLayoutEffect(() => {
    setPhotoConsent(false);
  }, [shareablePhoto, provider, aiConfig?.api_base_url, aiConfig?.model]);

  useLayoutEffect(() => {
    if (pending === "image" || pending === "import") cancel();
    leaveReview();
  }, [provider, aiConfig?.model, lang, source, view]);
  useLayoutEffect(() => {
    if (pending === "image" && activeImageMode.current === "edit") {
      cancel();
      leaveReview();
    }
  }, [settings.photo]);

  const handleImportLocalPhoto = async (file: File) => {
    const controller = new AbortController();
    try {
      const bitmap = await decodeMemePhoto(file, controller.signal);
      imageResources.current.add(bitmap);
      setPhoto(bitmap);
      setTemplate("photo");
      setError(null);
    } catch {
      setError("import");
    }
  };

  const handleUseRemoteTemplate = async (url: string) => {
    try {
      const resp = await fetch(url);
      const blob = await resp.blob();
      const bitmap = await decodeMemePhoto(blob, new AbortController().signal);
      imageResources.current.add(bitmap);
      setPhoto(bitmap);
      setTemplate("photo");
      setView("edit");
      setError(null);
    } catch {
      setError("photo");
    }
  };

  const runImage = async (intent: ImageIntent) => {
    const importing = intent.mode === "import";
    if (operation.current || !cli || view !== "image" || candidate || importing !== pickRequired ||
        (intent.mode === "edit" && !settings.photo)) return;
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    activeImageMode.current = intent.mode;
    setPending(importing ? "import" : "image");
    setError(null);
    try {
      let input: ArrayBuffer | File;
      if (importing) input = intent.file;
      else {
        const approved = intent.mode === "edit" ? approveMemePhoto(intent.preview, uint8ArrayToBase64) : undefined;
        input = await generateMemeImage({
          ...access,
          mode: intent.mode,
          instruction: intent.instruction,
          aspectRatio: intent.aspectRatio,
          stylePreset: intent.stylePreset,
          purpose: "meme",
          cancelRequest: bridge.cancelMemeRequest,
        }, signal, bridge.aiGenerateMemeImage, approved);
      }
      const result = await readMemeImage(input, signal);
      if (signal.aborted) { result.bitmap.close(); return; }
      imageResources.current.add(result.bitmap);
      setPickRequired(false);
      setCandidate(result);
    } catch (err) {
      if (signal.aborted) return;
      const code = memeImageIssue(err);
      if (importing) setError("import");
      else if (code === "MEME_IMAGE_PICK_REQUIRED") setPickRequired(true);
      else setError(code);
    } finally {
      if (!signal.aborted) {
        operation.current = null;
        activeImageMode.current = null;
        setPending(null);
      }
    }
  };

  const run = async (action: Action) => {
    if (operation.current || (action === "attach" && !canAttach)) return;
    if (action === "ai" ? !canRequest : !canExport) return;
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setPending(action);
    setError(null);
    setProgress(0);
    let attaching = false;
    setPhotoConsent(false);
    try {
      if (action === "ai") {
        const approved = withPhoto ? approveMemePhoto(previewCanvas.current!, uint8ArrayToBase64) : undefined;
        setSuggestions([]);
        const pairs = await suggestMemeCaptions(
          { instruction, tone, lang, ...access, cancelRequest: bridge.cancelMemeRequest },
          signal, bridge.aiComposeStyledMessage, approved,
        );
        if (!signal.aborted) setSuggestions(pairs);
      } else {
        const file = rawImage ? new File([rawImage.png], `teza-meme-${Date.now()}.png`, { type: "image/png" })
          : await renderMeme(settings, format, signal, pct => { if (!signal.aborted) setProgress(pct); });
        if (signal.aborted) return;
        void autosaveMemeToLibrary(file, [pair.top, pair.bottom].filter(Boolean).join(" "));
        if (action === "save") download(file);
        else {
          attaching = true;
          await onAttach(file, signal);
          if (!signal.aborted) onClose();
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      if (action === "ai") setError(cli ? memeCliIssue(err) : withPhoto ? "aiPhoto" : "ai");
      else setError(attaching ? "attach" : renderIssue(err));
    } finally {
      if (!signal.aborted) {
        operation.current = null;
        setPending(null);
      }
    }
  };

  const insert = (symbol: string) => {
    const key = activeField.current;
    const input = inputs.current[key];
    if (!input) return;
    const { selectionStart: start, selectionEnd: end, value } = input;
    const next = value.slice(0, start) + symbol + value.slice(end);
    if (next.length > MEME_CAPTION_LIMIT) { setError("overflow"); return; }
    input.setRangeText(symbol, start, end, "end");
    input.focus();
    setPair({ ...pair, [key]: next });
  };

  const messages: Record<Issue, string> = {
    photo: tr("Không mở được ảnh. Thử lại hoặc chọn một mẫu khác.", "Can't open the photo. Retry or choose a template.", "사진을 열 수 없습니다. 다시 시도하거나 다른 배경을 선택하세요."),
    photoSize: tr("Ảnh quá lớn. Tối đa 20 MB, 24 MP và 8192 px mỗi cạnh.", "Photo too large. Max. 20 MB, 24 MP, 8192 px per side.", "사진이 너무 큽니다. 최대 20MB, 24MP, 각 변 8192px입니다."),
    overflow: tr("Chữ không vừa ảnh. Hãy viết ngắn hơn.", "Text doesn't fit. Shorten a caption.", "문구가 너무 깁니다. 더 짧게 입력하세요."),
    size: tr("Tệp lớn hơn 5 MB. Hãy thử PNG hoặc mẫu khác.", "File exceeds 5 MB. Try PNG or another template.", "5MB를 초과했습니다. PNG 또는 다른 배경을 사용하세요."),
    render: tr("Không tạo được ảnh. Thử mẫu hoặc hiệu ứng khác.", "Can't create the image. Try another effect or template.", "이미지를 만들 수 없습니다. 다른 효과나 배경을 사용하세요."),
    attach: tr("Không thể đính kèm. Kiểm tra lại bản nháp và hội thoại.", "Couldn't attach. Check the draft and conversation.", "첨부할 수 없습니다. 초안과 대화를 확인하세요."),
    ai: tr("Chưa lấy được gợi ý. Thử đổi chủ đề hoặc chọn Mẫu lời.", "No ideas available. Try a different topic or choose Examples.", "추천을 받지 못했습니다. 주제를 바꾸거나 예시를 선택하세요."),
    aiPhoto: tr("Chưa lấy được gợi ý từ ảnh. Hãy mô tả bằng chữ hoặc chọn Mẫu lời.", "Couldn't get ideas from this image. Describe it in words or choose Examples.", "사진에서 추천을 받지 못했습니다. 글로 설명하거나 예시를 선택하세요."),
    MEME_CLI_MISSING: tr("Không mở được Antigravity CLI. Kiểm tra cài đặt và đường dẫn trong Cài đặt AI.", "Can't open Antigravity CLI. Check its installation and path in AI settings.", "Antigravity CLI를 열 수 없습니다. 설치와 AI 설정의 경로를 확인하세요."),
    MEME_CLI_LOGIN: tr("Hãy đăng nhập Antigravity CLI trong Cài đặt AI rồi thử lại.", "Sign in to Antigravity CLI in AI settings, then try again.", "AI 설정에서 Antigravity CLI에 로그인한 뒤 다시 시도하세요."),
    import: tr("Không thể mở tệp. Chọn ảnh JPEG hoặc PNG tĩnh khác.", "Can't open this file. Choose a different JPEG or still PNG.", "파일을 열 수 없습니다. 다른 JPEG 또는 정적 PNG를 선택하세요."),
    MEME_IMAGE_INPUT: tr("Kiểm tra mô tả và ảnh được chọn.", "Check the brief and selected image.", "설명과 선택한 이미지를 확인하세요."),
    MEME_IMAGE_OUTPUT: tr("Không nhận được ảnh hợp lệ từ Antigravity.", "Antigravity didn't return a valid image.", "Antigravity에서 유효한 이미지를 받지 못했습니다."),
    MEME_IMAGE_UNAVAILABLE: tr("Antigravity chưa tạo được ảnh. Bạn vẫn có thể dùng nền có sẵn.", "Antigravity couldn't generate an image. You can still use a local background.", "Antigravity에서 이미지를 만들지 못했습니다. 기본 배경은 계속 사용할 수 있습니다."),
    MEME_CLI_IMAGE: tr("Antigravity không đọc được ảnh này.", "Antigravity couldn't read this image.", "Antigravity에서 이 이미지를 읽지 못했습니다."),
    MEME_CLI_MODEL: tr("Không dùng được mô hình đã chọn. Kiểm tra mô hình Antigravity trong Cài đặt AI.", "Selected model unavailable. Check the Antigravity model in AI settings.", "선택한 모델을 사용할 수 없습니다. AI 설정에서 Antigravity 모델을 확인하세요."),
    MEME_CLI_TIMEOUT: tr("Antigravity phản hồi quá lâu. Hãy thử lại.", "Antigravity timed out. Try again.", "Antigravity 응답 시간이 초과되었습니다."),
    MEME_CLI_PERMISSION: tr("Đã dừng vì yêu cầu công cụ hoặc quyền ngoài phạm vi.", "Stopped because an extra tool or permission was requested.", "추가 도구나 권한이 요청되어 중지했습니다."),
    MEME_CLI_REPLY: tr("Không nhận được phản hồi hợp lệ từ Antigravity.", "No valid response received from Antigravity.", "유효한 응답이 없습니다."),
    MEME_CLI_CANCELLED: tr("Đã hủy yêu cầu Antigravity.", "Antigravity request cancelled.", "Antigravity 요청이 취소되었습니다."),
  };
  const templates: Record<Background, string> = {
    generated: tr("Nền AI", "AI image", "AI 배경"),
    photo: tr("Ảnh", "Photo", "사진"), panic: tr("Hoảng hốt", "Panic", "멘붕"),
    chill: tr("Thảnh thơi", "Chill", "여유"), wow: tr("Bất ngờ", "Wow", "깜짝"),
  };
  const styles: Record<MemeStyle, string> = {
    classic: tr("Cổ điển", "Classic", "기본"), pop: tr("Nổi bật", "Pop", "강조"), label: tr("Nhãn", "Label", "라벨"),
  };
  const effects: Record<MemeEffect, string> = {
    none: tr("Tĩnh", "Still", "정지"), zoom: tr("Phóng to", "Zoom", "확대"),
    shake: tr("Rung", "Shake", "흔들기"), reveal: tr("Hiện chữ", "Reveal", "글자 등장"),
  };
  const views = {
    edit: tr("Chỉnh chữ", "Captions", "문구 편집"),
    templates: tr("Mẫu Meme", "Templates", "템플릿"),
    ai: tr("Gợi ý AI", "AI ideas", "AI 추천"),
    image: tr("Ảnh AI", "AI image", "AI 이미지"),
  };
  const tones: Record<MemeTone, string> = {
    funny: tr("Hài hước", "Funny", "유쾌하게"), dry: tr("Tỉnh bơ", "Deadpan", "덤덤하게"),
    cute: tr("Dễ thương", "Cute", "귀엽게"), office: tr("Công sở", "Office", "직장 유머"),
  };
  const blocked = {
    relay: tr("Đang dùng relay. Bạn có thể chỉnh chữ hoặc chọn mẫu ngay trên máy.", "Relay mode: edit locally or choose an example.", "릴레이 모드에서는 직접 편집하거나 예시를 사용하세요."),
    disabled: tr("AI chưa bật. Dùng mẫu lời ngay trên máy hoặc bật AI trong Cài đặt.", "AI isn't enabled. Use local examples or enable AI in Settings.", "AI가 꺼져 있습니다. 예시를 사용하거나 설정에서 AI를 켜세요."),
    unsupported: tr("Chưa hỗ trợ ZeroClaw cho meme. Không tự đổi nhà cung cấp.", "Meme ideas don't support ZeroClaw.", "밈 추천은 ZeroClaw를 지원하지 않습니다."),
    incomplete: tr("Kiểm tra địa chỉ HTTPS, khóa và mô hình Cloud API trong Cài đặt AI.", "Check Cloud API settings.", "Cloud API 설정을 확인하세요."),
  };
  const close = tr("Đóng", "Close", "닫기");
  const tooLong = tr("Nội dung quá dài. Hãy rút ngắn rồi thử lại.", "Text too long. Shorten it and try again.", "내용이 너무 깁니다. 줄여서 다시 시도하세요.");
  const animationLabel = paused ? tr("Phát", "Play", "재생") : tr("Tạm dừng", "Pause", "일시 정지");
  return (
    <dialog ref={dialog} aria-labelledby={titleId}
      className="fixed inset-0 m-auto max-h-[94dvh] w-[calc(100%-1.5rem)] max-w-[960px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel-solid)] text-[var(--text-primary)] shadow-2xl backdrop:bg-black/55 open:flex open:flex-col [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-[var(--accent)]"
      onCancel={event => { event.preventDefault(); escape(); }} onPaste={event => event.stopPropagation()}
      onKeyDown={event => {
        if ((event.ctrlKey || event.metaKey) && (event.code === "KeyL" || event.key.toLowerCase() === "l")) return;
        event.stopPropagation();
        if (event.key !== "Escape" || isImeComposingEvent(event)) return;
        event.preventDefault();
        escape();
      }}>
      <input
        ref={localPhotoPicker}
        type="file"
        hidden
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        onChange={e => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleImportLocalPhoto(f);
        }}
      />
      <header className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
        <span className="rounded-xl bg-[var(--accent-soft)] p-2 text-[var(--accent)]"><Laugh className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-base font-semibold">{tr("Meme Studio", "Meme studio", "밈 스튜디오")}</h2>
          <p className={`truncate ${muted}`}>{tr("Bản nháp", "Draft", "초안")} · <bdi>{destination}</bdi></p>
        </div>
        <button type="button" aria-label={close} onClick={onClose} className="hover-menu rounded-lg p-2"><X className="size-5" /></button>
      </header>
      <div className="grid min-h-0 overflow-y-auto md:grid-cols-[1fr_1.08fr]" onChange={() => setError(null)}>
        <fieldset disabled={busy || reviewing} className="min-w-0 space-y-3 bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <strong className="text-xs font-semibold">{candidate ? tr("Trước", "Before", "이전") : tr("Xem trước", "Preview", "미리보기")}</strong>
            <span className={muted}>{rawImage ? `PNG · ${rawImage.bitmap.width} × ${rawImage.bitmap.height}`
              : `${format.toUpperCase()} · ${outSize.width} × ${outSize.height}`}</span>
          </div>
          <div className="relative mx-auto flex min-h-[200px] max-h-[42dvh] w-full items-center justify-center overflow-hidden rounded-2xl bg-[var(--accent-soft)] shadow-sm">
            <canvas ref={canvas} role="img" aria-label={[templates[template], pair.top, pair.bottom].join(". ")}
              width={480} height={480} className={`max-h-[42dvh] w-auto max-w-full object-contain ${needsPhoto || drawError ? "invisible" : ""}`} />
            {(needsPhoto || drawError) && <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-5 text-center text-sm">
              {needsPhoto && photoError ? messages[photoError] : drawError ? messages[drawError] : <Loader2 className="size-6 motion-safe:animate-spin" />}
              {needsPhoto && photoError === "photo" && <button type="button" className={`${button} bg-[var(--bg-panel-solid)]`} onClick={() => setRetry(n => n + 1)}>
                <RefreshCw className="size-4" />{tr("Thử lại", "Retry", "다시 시도")}
              </button>}
            </div>}
            {format === "gif" && !needsPhoto && !drawError && <button type="button" aria-label={animationLabel} title={animationLabel}
              className="absolute right-2 bottom-2 rounded-full bg-black/65 p-2 text-white hover:bg-black/85" onClick={() => setPaused(!paused)}>
              {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            </button>}
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={tr("Chọn nền", "Background", "배경")}>
            {(Object.keys(templates) as Background[]).filter(id => id === "generated" ? generated : id !== "photo" || !!photo || !!loadImage).map(id => (
              <button key={id} type="button" aria-pressed={id === template} className={`${choice} !min-w-[60px] flex-col !py-1.5`}
                onClick={() => { setTemplate(id); setError(null); }}>
                <Thumbnail template={id === "generated" ? "photo" : id} photo={id === "generated" ? generated?.bitmap : id === "photo" ? photo : null} />{templates[id]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => localPhotoPicker.current?.click()}
              className={`${choice} !min-w-[64px] flex-col !py-1.5`}
              title={tr("Chọn ảnh từ máy", "Upload photo", "사진 업로드")}
            >
              <ImagePlus className="size-5 text-[var(--accent)]" />
              <span>{tr("Từ máy", "Upload", "업로드")}</span>
            </button>
          </div>
          {history.length > 1 && (
            <div className="space-y-1">
              <span className={muted}>{tr("Lịch sử ảnh AI phiên này", "AI image history", "AI 이미지 기록")}</span>
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {history.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => { setGenerated(item); setTemplate("generated"); }}
                    className={`size-12 shrink-0 overflow-hidden rounded-lg border-2 ${generated === item ? "border-[var(--accent)]" : "border-transparent"}`}
                  >
                    <Thumbnail template="photo" photo={item.bitmap} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </fieldset>
        <fieldset disabled={busy} className="min-w-0 space-y-4 p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-input)] p-1 lg:grid-cols-4">
            {(Object.keys(views) as View[]).map(id => (
              <button key={id} type="button" aria-pressed={id === view} disabled={reviewing}
                className={`${choice} !border-transparent aria-pressed:!bg-[var(--bg-elevated)] aria-pressed:shadow-sm`}
                onClick={() => { setView(id); setError(null); }}>
                {(id === "ai" || id === "image") && <Sparkles className="size-3.5 shrink-0 text-[var(--accent)]" />}{views[id]}
              </button>
            ))}
          </div>
          {view === "image" ? !cli ? (
            <div className="space-y-2">
              <p className={muted}>
                {tr("Ảnh AI (Nano Banana) cần ứng dụng máy tính và Antigravity CLI đã đăng nhập trong Cài đặt AI.", "AI images (Nano Banana) require the desktop app and a signed-in Antigravity CLI.", "AI 이미지는 Antigravity CLI 로그인이 필요합니다.")}
              </p>
              {onOpenAiSettings && (
                <button type="button" onClick={onOpenAiSettings} className={`${button} bg-[var(--accent-soft)] text-[var(--accent)]`}>
                  {tr("Mở Cài đặt AI", "Open AI Settings", "AI 설정 열기")}
                </button>
              )}
            </div>
          ) : <>
            <div hidden={!!candidate} className="space-y-3">
              <MemeImagePanel model={model} photo={settings.photo ?? null}
                sourceLabel={templates[template]} captions={[pair.top, pair.bottom].filter(Boolean).join("\n")}
                pickRequired={pickRequired} onBack={leaveReview} onRequest={intent => void runImage(intent)} />
            </div>
            {candidate && <div className="space-y-3">
              <p data-meme-review tabIndex={-1} className="text-sm font-semibold">{tr("Ảnh mới · Chưa áp dụng", "New image · Not applied", "새 이미지 · 적용 전")}</p>
              <canvas ref={comparison} role="img" aria-label={views.image} className="mx-auto max-h-[42dvh] max-w-full rounded-2xl" />
              <p className={muted}>{tr("Ảnh cũ vẫn được giữ trong Lịch sử ảnh AI.", "Previous versions remain in AI image history.", "이전 버전은 기록에 유지됩니다.")}</p>
            </div>}
          </> : view === "edit" ? <>
            {(["top", "bottom"] as const).filter(key => placement === "both" || placement === key).map(key => (
              <label className="block" key={key}>
                <span className={label}>
                  {key === "top" ? tr("Chữ trên", "Top caption", "위 문구") : tr("Chữ dưới", "Bottom caption", "아래 문구")}
                  <span className={muted}>{pair[key].length}/{MEME_CAPTION_LIMIT}</span>
                </span>
                <textarea className={field} rows={2} maxLength={MEME_CAPTION_LIMIT} autoComplete="off" spellCheck={false}
                  ref={node => { inputs.current[key] = node; }} onFocus={() => { activeField.current = key; }}
                  placeholder={key === "top" ? tr("Khi bạn…", "When you…", "내가 …할 때") : tr("Nhưng thực tế…", "But in reality…", "하지만 현실은…")}
                  value={pair[key]} onChange={event => setPair({ ...pair, [key]: event.target.value })} />
              </label>
            ))}
            <div className="flex flex-wrap justify-between gap-1">
              {emoji.map(symbol => <button key={symbol} type="button" className="hover-menu rounded-lg p-1 text-lg leading-none"
                onMouseDown={event => event.preventDefault()} onClick={() => { setError(null); insert(symbol); }}>{symbol}</button>)}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className={label}>{tr("Vị trí chữ", "Placement", "위치")}</div>
                <div className="flex gap-1">
                  {(
                    [
                      { id: "both", label: tr("Trên+Dưới", "Both", "위+아래") },
                      { id: "bottom", label: tr("Dưới", "Bottom", "아래") },
                      { id: "top", label: tr("Trên", "Top", "위") },
                    ] as const
                  ).map(p => (
                    <button key={p.id} type="button" aria-pressed={placement === p.id} className={choice} onClick={() => setPlacement(p.id)}>
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className={label}>{tr("Cỡ chữ", "Size", "크기")}</div>
                <div className="flex gap-1">
                  {(
                    [
                      { scale: 0.8, label: tr("Nhỏ", "S", "작게") },
                      { scale: 1, label: tr("Vừa", "M", "보통") },
                      { scale: 1.2, label: tr("Lớn", "L", "크게") },
                    ] as const
                  ).map(s => (
                    <button key={s.scale} type="button" aria-pressed={fontScale === s.scale} className={choice} onClick={() => setFontScale(s.scale)}>
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div>
              <div className={label}>{tr("Kiểu chữ", "Text style", "글자 스타일")}</div>
              <div className="flex gap-1.5">
                {(Object.keys(styles) as MemeStyle[]).map(id => <button type="button" key={id} aria-pressed={id === style}
                  className={choice} onClick={() => { setStyle(id); setError(null); }}>
                  <span aria-hidden="true" className={`rounded px-1 font-black ${id === "pop" ? "bg-purple-950 text-yellow-300" : id === "label" ? "bg-slate-950 text-white" : ""}`}>Aa</span>
                  {styles[id]}
                </button>)}
              </div>
            </div>
            <div>
              <div className={label}>{tr("Hiệu ứng", "Motion", "효과")}</div>
              <div className="flex gap-1.5">
                {(Object.keys(effects) as MemeEffect[]).map(id => <button type="button" key={id} className={`${choice} flex-col`}
                  aria-pressed={id === effect} onClick={() => { setEffect(id); setError(null); }}>
                  {effects[id]}<span className="text-[10px] opacity-75">{id === "none" ? "PNG" : "GIF"}</span>
                </button>)}
              </div>
            </div>
          </> : view === "templates" ? (
            <div className="space-y-3">
              <input
                type="text"
                className={field}
                value={tplQuery}
                onChange={e => setTplQuery(e.target.value)}
                placeholder="Search KLIPY"
              />
              {tplLoading ? (
                <div className="flex h-36 items-center justify-center"><Loader2 className="size-5 animate-spin" /></div>
              ) : (
                <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
                  {localMemes.length > 0 && (
                    <div className="space-y-1">
                      <div className={muted}>{tr("Kho của tôi", "My library", "내 보관함")}</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {localMemes.map(item => {
                          const url = mediaToken ? bridge.buildMediaLibraryUrl(item.id, mediaToken) : "";
                          return (
                            <button
                              key={item.id}
                              type="button"
                              disabled={!url}
                              onClick={() => { if (url) void handleUseRemoteTemplate(url); }}
                              className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)] disabled:opacity-60"
                            >
                              {url ? (
                                <img src={url} alt={item.title} className="size-full object-cover" />
                              ) : (
                                <Loader2 className="size-4 animate-spin text-[var(--text-secondary)]" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {klipyMemes.length > 0 && (
                    <div className="space-y-1">
                      <div className={muted}>KLIPY Memes</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {klipyMemes.map(item => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => void handleUseRemoteTemplate(item.url)}
                            className="aspect-square overflow-hidden rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)]"
                          >
                            <img src={item.preview_url || item.url} alt={item.title} referrerPolicy="no-referrer" className="size-full object-cover" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className={muted}>{tr("Mẫu lời nhanh", "Caption examples", "문구 예시")}</div>
                    <div className="grid gap-1.5">
                      {memeCaptionSamples(lang, tone).map((s, i) => (
                        <button key={i} type="button" className="hover-menu flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] p-2 text-left text-xs"
                          onClick={() => { setPair(s); setView("edit"); }}>
                          <span className="min-w-0 flex-1"><strong>{s.top}</strong> · {s.bottom}</span>
                          <Check className="size-3.5 shrink-0 text-[var(--accent)]" />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : view === "ai" && provider in blocked ? <>
            <p className={muted}>{blocked[provider as keyof typeof blocked]}</p>
            <button type="button" className={`${button} bg-[var(--accent-soft)]`} onClick={() => setView("templates")}>{views.templates}</button>
          </> : <>
            <div className="flex gap-1.5" role="group" aria-label={tr("Giọng điệu", "Tone", "말투")}>
              {MEME_TONES.map(id => <button key={id} type="button" className={choice} aria-pressed={tone === id}
                onClick={() => { setTone(id); setError(null); }}>{tones[id]}</button>)}
            </div>
            <label className="block">
              <span className={label}>{tr("Chủ đề", "Topic", "주제")}<span className={muted}>{instruction.length}/{MEME_PROMPT_LIMIT}</span></span>
              <textarea rows={2} className={field} autoComplete="off" spellCheck={false}
                placeholder={tr("Tả tình huống bằng lời của bạn…", "Describe the situation…", "상황을 설명하세요…")}
                value={instruction} onChange={event => setInstruction(event.target.value)} />
            </label>
            {(invalidPrompt || overLimit) && <p role="alert" className="text-xs text-[var(--danger-text)]">{overLimit ? tooLong : hiddenNotice}</p>}
            {shareablePhoto && <label className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] p-2 text-xs">
              <canvas ref={previewCanvas} aria-label={tr("Ảnh sẽ chia sẻ nếu chọn", "Photo to share if selected", "선택 시 공유할 사진")} className="max-h-24 max-w-24 rounded-lg" />
              <span className="flex-1 space-y-1">
                <span className="flex items-start gap-2 font-semibold">
                  <input type="checkbox" checked={withPhoto} disabled={!previewReady} onChange={event => setPhotoConsent(event.target.checked)} />
                  {tr("Gửi thêm ảnh này một lần", "Include this image once", "이번만 이 사진도 전송")}
                </span>
                <span className={muted}>{tr("Ảnh thu nhỏ ≤512 px.", "Resized to ≤512 px.", "최대 512px.")}</span>
              </span>
            </label>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" className={`${button} bg-[var(--accent-soft)]`} disabled={!canRequest} onClick={() => void run("ai")}>
                <Sparkles className="size-4" />{tr("Gợi ý 3 cặp lời", "Suggest 3 pairs", "3쌍 추천")}
              </button>
            </div>
            {!!suggestions.length && <div className="grid gap-1.5">
              {suggestions.map((suggestion, i) => <button type="button" key={i} className="hover-menu flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] p-2.5 text-left text-[13px]"
                onClick={() => { setPair(suggestion); setView("edit"); setError(null); }}>
                <span className="min-w-0 flex-1 break-words"><strong className="block">{suggestion.top}</strong>{suggestion.bottom}</span>
                <Check className="size-4 shrink-0 text-[var(--accent)]" />
              </button>)}
            </div>}
          </>}
        </fieldset>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-3">
        {busy ? <>
          <span className="inline-flex items-center gap-2 text-xs" role="status"><Loader2 className="size-4 motion-safe:animate-spin" />
            {pending === "image" ? tr("Antigravity đang tạo ảnh…", "Antigravity is making your image…", "Antigravity에서 이미지 생성 중…")
              : pending === "import" ? tr("Đang mở ảnh…", "Opening image…", "이미지 여는 중…")
              : pending === "ai" ? tr("Đang lấy gợi ý…", "Getting suggestions…", "추천을 받는 중…") : `${format.toUpperCase()} · ${progress}%`}
          </span>
          <button ref={stopButton} type="button" className={`${button} hover-menu`} onClick={cancel}>{tr("Hủy", "Cancel", "취소")}</button>
        </> : candidate ? <>
          <button type="button" className={`${button} hover-menu`} onClick={leaveReview}>{tr("Bỏ ảnh mới", "Discard", "버리기")}</button>
          <button type="button" className={`${button} tf-btn`} onClick={() => {
            setGenerated(candidate);
            setHistory(prev => [candidate, ...prev.filter(h => h !== candidate)].slice(0, MAX_IMAGE_HISTORY));
            setTemplate("generated");
            setView("edit");
            leaveReview();
          }}><Check className="size-4" />{tr("Dùng làm nền", "Use as background", "배경으로 사용")}</button>
        </> : pickRequired ? <span role="status" className={issue ? "text-xs text-[var(--danger-text)]" : muted}>
          {issue ? messages[issue] : tr("Chọn ảnh không gọi AI thêm.", "Selecting a file makes no further AI requests.", "파일을 선택해도 AI를 다시 호출하지 않습니다.")}
        </span> : <>
          <span role="status" className={`min-w-[160px] flex-1 text-xs ${issue ? "text-[var(--danger-text)]" : "text-[var(--text-secondary)]"}`}>
            {issue ? messages[issue] : !canAttach ? tr("Hội thoại chỉ đọc. Bạn có thể lưu meme.", "Read-only conversation. You can still save your meme.", "읽기 전용 대화입니다.")
              : canExport ? tr("Tự động lưu vào Kho cục bộ khi xuất.", "Auto-saved to local library on export.", "내보낼 때 로컬 보관함에 자동 저장됩니다.")
              : needsPhoto ? tr("Đang mở ảnh…", "Loading photo…", "사진 여는 중…") : captions.trim() ? hiddenNotice
              : tr("Thêm chữ hoặc emoji để tạo meme.", "Add a caption or emoji to continue.", "문구나 이모지를 추가하세요.")}
          </span>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${button} hover-menu border border-[var(--border-subtle)]`} disabled={!canExport} onClick={() => void run("save")}>
              <Download className="size-4" />{tr("Lưu", "Save", "저장")} {format.toUpperCase()}
            </button>
            <button type="button" className={`${button} tf-btn`} disabled={!canExport || !canAttach} onClick={() => void run("attach")}>
              <Paperclip className="size-4" />{tr("Đưa vào nháp", "Add to draft", "초안에 추가")}
            </button>
          </div>
        </>}
      </footer>
    </dialog>
  );
}
