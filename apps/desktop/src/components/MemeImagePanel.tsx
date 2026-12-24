import { useLayoutEffect, useRef, useState } from "react";
import { ImagePlus, Sparkles } from "lucide-react";
import { useI18n } from "../i18n";
import { MEME_PROMPT_LIMIT, paintMemePreview, validImageBrief, visibleMemeText } from "../utils/memeStudio";

export type ImageIntent = { mode: "create"; instruction: string }
  | { mode: "edit"; instruction: string; preview: HTMLCanvasElement }
  | { mode: "import"; file: File };

interface Props {
  model: string;
  remaining: number;
  photo: ImageBitmap | null;
  sourceLabel: string;
  captions: string;
  pickRequired: boolean;
  onRequest: (intent: ImageIntent) => void;
  onBack: () => void;
}

const button = "hover-menu inline-flex min-w-0 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-semibold disabled:opacity-50";
const muted = "text-xs leading-relaxed text-[var(--text-secondary)]";

export function MemeImagePanel({ model, remaining, photo, sourceLabel, captions, pickRequired, onRequest, onBack }: Props) {
  const { lang } = useI18n();
  const tr = (vi: string, en: string, ko: string) => ({ vi, en, ko })[lang];
  const [editing, setEditing] = useState(false);
  const [instruction, setInstruction] = useState("");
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
  useLayoutEffect(() => {
    setConsent(false);
  }, [editing, photo, instruction, model, lang, pickRequired]);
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
  const canRequest = remaining > 0 && !invalid && !!instruction.trim() && (!editing || !!photo && consent && ready);
  return <>
    <div className="grid grid-cols-2 gap-2" role="group" aria-label={tr("Thao tác ảnh", "Image action", "이미지 작업")}>
      {[false, true].map(edit => <button type="button" key={String(edit)} aria-pressed={editing === edit}
        className={`${button} border border-[var(--border-subtle)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]`}
        onClick={() => setEditing(edit)}>{edit ? tr("Chỉnh ảnh", "Edit image", "이미지 편집") : tr("Tạo mới", "Create new", "새로 만들기")}</button>)}
    </div>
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
    {!instruction && visibleMemeText(captions) && <button type="button" className="text-xs font-medium text-[var(--accent)] hover:underline"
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
    </label> : <p className={muted}>{tr("Hãy chọn ảnh gốc hoặc nền AI trước khi chỉnh.", "Select the original photo or an AI background to edit.", "편집할 원본 사진 또는 AI 배경을 선택하세요.")}</p>)}
    <div className={muted}>
      <strong className="block break-all text-[var(--text-primary)]">Antigravity CLI · <bdi>{model}</bdi></strong>
      {editing ? tr("Gửi mô tả, ảnh xem trước và đường dẫn tệp tạm của ảnh, không gửi lịch sử chat.", "Shares the brief, preview and its temporary file path, not chat history.", "설명, 미리보기 및 임시 파일 경로를 보내며 대화 기록은 보내지 않습니다.")
        : tr("Chỉ gửi mô tả, không gửi ảnh hay lịch sử chat.", "Only the brief is shared, not the photo or chat history.", "설명만 보내고 사진이나 대화 기록은 보내지 않습니다.")}
      {" "}{tr("CLI dùng tài khoản, cài đặt và quyền hiện có. Có thể lưu tệp và tốn nhiều lượt dù hủy.", "Uses your CLI account, settings and permissions. It may save files and use multiple credits even if cancelled.", "기존 CLI 계정, 설정, 권한을 사용합니다. 취소해도 파일이 저장되고 크레딧이 여러 번 차감될 수 있습니다.")}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className={muted}>{tr(`Còn ${remaining} yêu cầu ảnh`, `${remaining} image requests left`, `이미지 요청 ${remaining}회 남음`)}</span>
      <button type="button" className={`${button} bg-[var(--accent-soft)]`} disabled={!canRequest} onClick={() => {
        if (!canRequest) return;
        setConsent(false);
        if (!editing) onRequest({ mode: "create", instruction });
        else if (preview.current) onRequest({ mode: "edit", instruction, preview: preview.current });
      }}><Sparkles className="size-4 shrink-0" />{editing ? tr("Chỉnh ảnh với Antigravity", "Edit with Antigravity", "Antigravity로 편집")
        : tr("Tạo ảnh với Antigravity", "Create with Antigravity", "Antigravity로 만들기")}</button>
    </div>
  </>;
}
