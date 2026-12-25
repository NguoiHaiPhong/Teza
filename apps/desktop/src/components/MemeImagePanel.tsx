import { useLayoutEffect, useRef, useState } from "react";
import { ImagePlus, Sparkles } from "lucide-react";
import { useI18n } from "../i18n";
import {
  MEME_PROMPT_LIMIT,
  paintMemePreview,
  validImageBrief,
  type StudioAspectRatio,
} from "../utils/memeStudio";

export type ImageIntent = { mode: "create"; instruction: string; aspectRatio: StudioAspectRatio; stylePreset: string }
  | { mode: "edit"; instruction: string; preview: HTMLCanvasElement; aspectRatio: StudioAspectRatio; stylePreset: string }
  | { mode: "import"; file: File };

interface Props {
  model: string;
  photo: ImageBitmap | null;
  sourceLabel: string;
  captions: string;
  pickRequired: boolean;
  onRequest: (intent: ImageIntent) => void;
  onBack: () => void;
}

const ASPECT_OPTIONS: StudioAspectRatio[] = ["1:1", "4:3", "16:9", "9:16"];
const STYLE_OPTIONS = [
  { id: "natural", vi: "Tự nhiên", en: "Natural", ko: "자연스럽게" },
  { id: "chibi", vi: "Chibi", en: "Chibi", ko: "치비" },
  { id: "3d_pixar", vi: "3D Pixar", en: "3D Pixar", ko: "3D 픽사" },
  { id: "comic", vi: "Truyện tranh", en: "Comic", ko: "만화" },
  { id: "classic_meme", vi: "Meme cổ điển", en: "Classic meme", ko: "클래식 밈" },
  { id: "sticker", vi: "Sticker", en: "Sticker", ko: "스티커" },
] as const;

const button = "hover-menu inline-flex min-w-0 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold disabled:opacity-50";
const muted = "text-xs leading-relaxed text-[var(--text-secondary)]";

export function MemeImagePanel({ model, photo, sourceLabel, captions, pickRequired, onRequest, onBack }: Props) {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [aspectRatio, setAspectRatio] = useState<StudioAspectRatio>("1:1");
  const [stylePreset, setStylePreset] = useState<string>("natural");
  const [consent, setConsent] = useState(false);
  const [ready, setReady] = useState(false);
  const preview = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    setReady(false);
    if (!editing || !photo || !preview.current) return;
    try {
      paintMemePreview(preview.current, photo);
      setReady(true);
    } catch {
      preview.current.width = 0;
    }
  }, [editing, photo, pickRequired]);
  // Only reset consent when the underlying image or mode changes (NOT on every keystroke!).
  useLayoutEffect(() => {
    setConsent(false);
  }, [editing, photo, model, pickRequired]);
  if (pickRequired) return <>
    <p className="text-sm" role="status">{tr(
      "Antigravity đã hoàn tất tác vụ nhưng Teza không nhận được ảnh trực tiếp. Nếu có ảnh kết quả trong Antigravity, hãy chọn để xem trước.",
      "Antigravity finished, but Teza didn't receive an image directly. If an image is available in Antigravity's artifacts, choose it to preview.",
      "Antigravity 작업이 끝났지만 Teza가 이미지를 직접 받지 못했습니다. Antigravity 결과물에 이미지가 있으면 선택해 미리 보세요.",
    )}</p>
    <p className={muted}>{tr("Chỉ mở tại máy. JPEG hoặc PNG tĩnh, tối đa 20 MB và 4096 px mỗi cạnh.", "Opened locally only. JPEG or still PNG up to 20 MB, 4096 px per side.", "기기에서만 엽니다. JPEG 또는 정적 PNG, 최대 20MB, 각 변 4096px.")}</p>
    <input ref={picker} type="file" hidden accept="image/jpeg,image/png,.jpg,.jpeg,.png" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) onRequest({ mode: "import", file });
    }} />
    <div className="flex flex-wrap gap-2">
      <button data-meme-pick type="button" className={`${button} bg-[var(--accent-soft)]`} onClick={() => picker.current?.click()}>
        <ImagePlus className="size-4" />{tr("Chọn ảnh…", "Choose image…", "이미지 선택…")}
      </button>
      <button type="button" className={button} onClick={onBack}>{tr("Quay lại", "Back", "돌아가기")}</button>
    </div>
  </>;
  const invalid = instruction.length > MEME_PROMPT_LIMIT || !!instruction.trim() && !validImageBrief(instruction);
  const canRequest = !invalid && !!instruction.trim() && (!editing || !!photo && consent && ready);
  return <>
    <div className="grid grid-cols-2 gap-2" role="group" aria-label={tr("Thao tác ảnh", "Image action", "이미지 작업")}>
      {[false, true].map(edit => <button type="button" key={String(edit)} aria-pressed={editing === edit}
        className={`${button} border border-[var(--border-subtle)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]`}
        onClick={() => setEditing(edit)}>{edit ? tr("Chỉnh tiếp ảnh này", "Edit image", "이미지 편집") : tr("Tạo ảnh mới", "Create new", "새로 만들기")}</button>)}
    </div>
    {!editing && (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-semibold">
          <span>{tr("Tỷ lệ", "Aspect ratio", "비율")}</span>
          <div className="flex gap-1">
            {ASPECT_OPTIONS.map(r => (
              <button
                key={r}
                type="button"
                aria-pressed={aspectRatio === r}
                onClick={() => setAspectRatio(r)}
                className="rounded-lg border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-semibold aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)]"
              >
                {r}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {STYLE_OPTIONS.map(s => (
            <button
              key={s.id}
              type="button"
              aria-pressed={stylePreset === s.id}
              onClick={() => setStylePreset(s.id)}
              className="rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] font-medium aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--accent)]"
            >
              {s[lang]}
            </button>
          ))}
        </div>
      </div>
    )}
    <label className="block text-xs font-semibold">
      <span className="mb-1.5 flex items-center justify-between gap-2">
        {editing ? tr("Bạn muốn thay đổi gì?", "What should change?", "무엇을 바꿀까요?") : tr("Mô tả ảnh mới", "Describe the new image", "새 이미지 설명")}
        <span className={muted}>{instruction.length}/{MEME_PROMPT_LIMIT}</span>
      </span>
      <textarea className="block w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-normal"
        rows={3} spellCheck={false} autoComplete="off" value={instruction} onChange={event => setInstruction(event.target.value)}
        placeholder={editing ? tr("Đổi nền thành bãi biển lúc hoàng hôn…", "Change the background to a beach at sunset…", "배경을 노을 지는 해변으로…")
          : tr("Một chú mèo ngái ngủ bên tách cà phê…", "A sleepy cat next to a cup of coffee…", "커피잔 옆의 졸린 고양이…")} />
    </label>
    {invalid && <p role="alert" className="text-xs text-[var(--danger-text)]">{instruction.length > MEME_PROMPT_LIMIT
      ? tr("Mô tả quá dài. Hãy viết ngắn hơn.", "Shorten the brief.", "설명을 줄이세요.")
      : tr("Mô tả bằng lời, không dùng liên kết, tên tệp, ký tự ẩn hay ký hiệu lệnh.", "Use plain words without links, filenames, hidden characters or command symbols.", "링크, 파일 이름, 숨은 문자나 명령 기호 없이 일반 텍스트로 설명하세요.")}</p>}
    {!instruction && validImageBrief(captions) && <button type="button" className="text-xs font-medium text-[var(--accent)] hover:underline"
      onClick={() => setInstruction(captions)}>{tr("Dùng lời hiện tại làm mô tả", "Use captions as the brief", "현재 문구를 설명으로 사용")}</button>}
    {editing && (photo ? <label className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border-subtle)] p-2 text-xs">
      <canvas ref={preview} role="img" aria-label={sourceLabel} className="max-h-28 max-w-28 rounded-lg" />
      <span className="min-w-[112px] flex-1 space-y-1">
        <strong className="block">{sourceLabel} · ≤512 px</strong>
        <span className="flex items-start gap-2">
          <input type="checkbox" checked={consent && ready} disabled={!ready} onChange={event => setConsent(event.target.checked)} />
          {ready ? tr("Gửi ảnh xem trước này một lần", "Share this preview once", "이번만 이 미리보기 전송") : tr("Không xem trước được ảnh.", "Preview unavailable.", "미리보기가 불가능합니다.")}
        </span>
      </span>
    </label> : <p className={muted}>{tr("Hãy chọn ảnh gốc, ảnh từ máy hoặc nền AI trước khi chỉnh.", "Select a photo or AI background to edit.", "편집할 사진이나 AI 배경을 선택하세요.")}</p>)}
    <div className={muted}>
      <strong className="block break-all text-[var(--text-primary)]">Antigravity CLI (Nano Banana) · <bdi>{model}</bdi></strong>
      {editing ? tr("Gửi mô tả và ảnh xem trước một lần, không gửi lịch sử chat.", "Shares the brief and preview once, not chat history.", "설명과 미리보기만 보내며 대화 기록은 보내지 않습니다.")
        : tr("Chỉ gửi mô tả, không gửi lịch sử chat.", "Only the brief is shared, not chat history.", "설명만 보냅니다.")}
    </div>
    <div className="flex flex-wrap items-center justify-end gap-2">
      <button type="button" className={`${button} bg-[var(--accent-soft)]`} disabled={!canRequest} onClick={() => {
        if (!canRequest) return;
        setConsent(false);
        if (!editing) onRequest({ mode: "create", instruction, aspectRatio, stylePreset });
        else if (preview.current) onRequest({ mode: "edit", instruction, preview: preview.current, aspectRatio, stylePreset });
      }}><Sparkles className="size-4 shrink-0" />{editing ? tr("Chỉnh ảnh với AI", "Edit with AI", "AI로 편집")
        : tr("Tạo ảnh với AI", "Create with AI", "AI로 만들기")}</button>
    </div>
  </>;
}
