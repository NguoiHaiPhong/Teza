import { useEffect, useState } from "react";
import { Eye, EyeOff, Lock, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { ThreadDto } from "../types";
import { isValidHiddenPin } from "../utils/threadState";

export type HiddenChatPinModalMode = "setup" | "change" | "unlock";

interface Props {
  open: boolean;
  mode: HiddenChatPinModalMode;
  targetThread?: ThreadDto | null;
  onClose: () => void;
  onSubmitSetup: (pin: string) => Promise<void>;
  onSubmitChange: (currentPin: string, newPin: string) => Promise<boolean>;
  onSubmitUnlock?: (pin: string) => Promise<boolean>;
}

function sanitizeFourDigits(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 4);
}

export function HiddenChatPinModal({
  open,
  mode,
  targetThread,
  onClose,
  onSubmitSetup,
  onSubmitChange,
  onSubmitUnlock,
}: Props) {
  const { lang, t } = useI18n();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [showDigits, setShowDigits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setShowDigits(false);
    setBusy(false);
    setError(null);
  }, [open, mode, targetThread?.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, busy, onClose]);

  if (!open) return null;

  const isUnlock = mode === "unlock";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);

    if (isUnlock) {
      if (!isValidHiddenPin(newPin)) {
        setError(t("hiddenPinErrFourDigits"));
        return;
      }
      setBusy(true);
      try {
        const ok = onSubmitUnlock ? await onSubmitUnlock(newPin) : false;
        if (!ok) {
          setError(
            lang === "en"
              ? "Incorrect 4-digit PIN."
              : lang === "ko"
                ? "4자리 PIN이 올바르지 않습니다."
                : "Mã PIN 4 số không đúng.",
          );
          return;
        }
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (mode === "change" && !isValidHiddenPin(currentPin)) {
      setError(t("hiddenPinErrFourDigits"));
      return;
    }
    if (!isValidHiddenPin(newPin)) {
      setError(t("hiddenPinErrFourDigits"));
      return;
    }
    if (newPin !== confirmPin) {
      setError(t("hiddenPinErrMismatch"));
      return;
    }

    setBusy(true);
    try {
      if (mode === "setup") {
        await onSubmitSetup(newPin);
        onClose();
      } else {
        const ok = await onSubmitChange(currentPin, newPin);
        if (!ok) {
          setError(t("hiddenPinErrWrongCurrent"));
          return;
        }
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const modalTitle = isUnlock
    ? lang === "en"
      ? "Unlock hidden conversations"
      : lang === "ko"
        ? "숨긴 대화 잠금 해제"
        : "Mở khóa trò chuyện ẩn"
    : mode === "setup"
      ? t("hiddenPinSetupTitle")
      : t("hiddenPinChangeTitle");

  const modalDesc = isUnlock
    ? targetThread
      ? lang === "en"
        ? `Enter your 4-digit PIN to open "${targetThread.title}".`
        : lang === "ko"
          ? `"${targetThread.title}" 대화를 열려면 4자리 PIN을 입력하세요.`
          : `Nhập mã PIN 4 số để mở cuộc trò chuyện "${targetThread.title}".`
      : lang === "en"
        ? "Enter your 4-digit Zalo hidden-chat PIN to view hidden conversations."
        : lang === "ko"
          ? "숨긴 대화를 보려면 4자리 Zalo PIN을 입력하세요."
          : "Nhập mã PIN 4 số để xem danh sách trò chuyện ẩn."
    : mode === "setup" && targetThread
      ? t("hiddenPinSetupForThreadDesc", { name: targetThread.title })
      : mode === "setup"
        ? t("hiddenPinSetupDesc")
        : t("hiddenPinChangeDesc");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="hidden-pin-modal-title"
        className="teza-anim-pop w-full max-w-sm rounded-2xl p-5 shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h3 id="hidden-pin-modal-title" className="text-[15px] font-semibold leading-tight">
                {modalTitle}
              </h3>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                {modalDesc}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="hover-menu rounded-lg p-1 transition"
            style={{ color: "var(--text-secondary)" }}
            title={t("close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form className="space-y-3" onSubmit={(e) => void handleSubmit(e)}>
          {mode === "change" && (
            <div>
              <label
                htmlFor="hidden-pin-current"
                className="mb-1 block text-xs font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("hiddenPinCurrentLabel")}
              </label>
              <input
                id="hidden-pin-current"
                type={showDigits ? "text" : "password"}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                autoFocus
                value={currentPin}
                onChange={(e) => {
                  setCurrentPin(sanitizeFourDigits(e.target.value));
                  setError(null);
                }}
                placeholder="••••"
                className="w-full rounded-xl px-3 py-2 text-center text-lg font-semibold tracking-[0.45em] outline-none"
                style={{
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          )}

          <div>
            <label
              htmlFor="hidden-pin-new"
              className="mb-1 block text-xs font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {mode === "change" ? t("hiddenPinNewLabel") : t("hiddenPinEnterLabel")}
            </label>
            <input
              id="hidden-pin-new"
              type={showDigits ? "text" : "password"}
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              autoFocus={mode !== "change"}
              value={newPin}
              onChange={(e) => {
                setNewPin(sanitizeFourDigits(e.target.value));
                setError(null);
              }}
              placeholder="••••"
              className="w-full rounded-xl px-3 py-2 text-center text-lg font-semibold tracking-[0.45em] outline-none"
              style={{
                background: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {!isUnlock && (
            <div>
              <label
                htmlFor="hidden-pin-confirm"
                className="mb-1 block text-xs font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("hiddenPinConfirmLabel")}
              </label>
              <input
                id="hidden-pin-confirm"
                type={showDigits ? "text" : "password"}
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                value={confirmPin}
                onChange={(e) => {
                  setConfirmPin(sanitizeFourDigits(e.target.value));
                  setError(null);
                }}
                placeholder="••••"
                className="w-full rounded-xl px-3 py-2 text-center text-lg font-semibold tracking-[0.45em] outline-none"
                style={{
                  background: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowDigits((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs transition hover:opacity-85"
              style={{ color: "var(--text-secondary)" }}
            >
              {showDigits ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              <span>{showDigits ? t("hiddenPinHideDigits") : t("hiddenPinShowDigits")}</span>
            </button>
            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              {t("hiddenPinHintFourDigits")}
            </span>
          </div>

          {error && (
            <div
              className="rounded-xl px-3 py-2 text-xs font-medium"
              style={{ background: "rgba(239, 68, 68, 0.14)", color: "var(--danger-text)" }}
            >
              {error}
            </div>
          )}

          <div
            className="rounded-xl px-3 py-2 text-[11.5px] leading-relaxed"
            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
          >
            {isUnlock
              ? lang === "en"
                ? "Tip: You can also type your 4-digit PIN or the conversation's name directly into the search bar."
                : lang === "ko"
                  ? "팁: 검색창에 4자리 PIN이나 대화 이름을 직접 입력해서도 열 수 있습니다."
                  : "Mẹo: Bạn cũng có thể nhập trực tiếp mã PIN 4 số hoặc tên cuộc trò chuyện vào ô tìm kiếm."
              : t("hiddenPinSearchTip")}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium transition"
              style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
            >
              {t("cancel")}
            </button>
            <button
              type="submit"
              disabled={
                busy ||
                !isValidHiddenPin(newPin) ||
                (!isUnlock && !isValidHiddenPin(confirmPin)) ||
                (mode === "change" && !isValidHiddenPin(currentPin))
              }
              className="tf-btn rounded-xl px-4 py-2 text-xs font-semibold transition disabled:opacity-50"
            >
              {isUnlock
                ? lang === "en"
                  ? "Unlock"
                  : lang === "ko"
                    ? "잠금 해제"
                    : "Mở khóa"
                : mode === "setup"
                  ? targetThread
                    ? t("hiddenPinSaveAndHideAction")
                    : t("hiddenPinSaveAction")
                  : t("hiddenPinUpdateAction")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
