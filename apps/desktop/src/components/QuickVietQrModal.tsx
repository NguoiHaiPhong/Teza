import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, Landmark, QrCode, X } from "lucide-react";
import { useI18n } from "../i18n";
import { copyImageReliable, copyTextReliable } from "../utils/clipboard";
import { generateQrSvg } from "../utils/qrSvg";
import {
  buildVietQrPayload,
  formatBankAccountDisplay,
  formatVndNumber,
  parseVndAmountInput,
  renderVietQrCardToFile,
  type DetectedBankTransfer,
} from "../utils/vietQr";

export interface QuickVietQrModalProps {
  transfer: DetectedBankTransfer | null;
  isLocked?: boolean;
  onClose: () => void;
}

export function QuickVietQrModal({
  transfer,
  isLocked = false,
  onClose,
}: QuickVietQrModalProps) {
  const { t } = useI18n();
  const [amountInput, setAmountInput] = useState("");
  const [memoInput, setMemoInput] = useState("");
  const [copiedAcct, setCopiedAcct] = useState(false);
  const [copiedQrImg, setCopiedQrImg] = useState(false);
  const [busyImg, setBusyImg] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!transfer) return;
    setAmountInput(transfer.amountVnd ? formatVndNumber(transfer.amountVnd) : "");
    setMemoInput(transfer.description || "");
    setCopiedAcct(false);
    setCopiedQrImg(false);
  }, [transfer]);

  useEffect(() => {
    if (!transfer || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [transfer, isLocked, onClose]);

  const rawAmountDigits = useMemo(() => amountInput.replace(/\D/g, ""), [amountInput]);
  const amountTooLarge = rawAmountDigits.length > 12;
  const parsedAmount = useMemo(
    () => (amountTooLarge ? undefined : parseVndAmountInput(amountInput)),
    [amountInput, amountTooLarge],
  );

  const qrDataUri = useMemo(() => {
    if (!transfer) return "";
    try {
      const payload = buildVietQrPayload({
        bankBin: transfer.bank.bin,
        accountNumber: transfer.accountNumber,
        amountVnd: parsedAmount,
        description: memoInput.trim() || undefined,
      });
      const svg = generateQrSvg(payload, 224);
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } catch {
      return "";
    }
  }, [transfer, parsedAmount, memoInput]);

  if (!transfer || isLocked) return null;

  const handleCopyAccount = () => {
    void copyTextReliable(transfer.accountNumber)
      .then(() => {
        setCopiedAcct(true);
        window.setTimeout(() => setCopiedAcct(false), 1600);
      })
      .catch(() => undefined);
  };

  const handleCopyQrImage = async () => {
    if (busyImg) return;
    setBusyImg(true);
    setActionError(null);
    try {
      const { file } = await renderVietQrCardToFile({
        bankBin: transfer.bank.bin,
        bankCode: transfer.bank.code,
        bankShortName: transfer.bank.shortName,
        bankFullName: transfer.bank.name,
        accentColor: transfer.bank.accent,
        accountNumber: transfer.accountNumber,
        accountHolder: transfer.accountHolder,
        amountVnd: parsedAmount,
        description: memoInput.trim() || undefined,
      });
      const url = URL.createObjectURL(file);
      try {
        await copyImageReliable(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      setCopiedQrImg(true);
      window.setTimeout(() => setCopiedQrImg(false), 1800);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyImg(false);
    }
  };

  const handleDownloadQrImage = async () => {
    if (busyImg) return;
    setBusyImg(true);
    setActionError(null);
    try {
      const { file } = await renderVietQrCardToFile({
        bankBin: transfer.bank.bin,
        bankCode: transfer.bank.code,
        bankShortName: transfer.bank.shortName,
        bankFullName: transfer.bank.name,
        accentColor: transfer.bank.accent,
        accountNumber: transfer.accountNumber,
        accountHolder: transfer.accountHolder,
        amountVnd: parsedAmount,
        description: memoInput.trim() || undefined,
      });
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyImg(false);
    }
  };

  return (
    <div
      data-testid="quick-vietqr-modal"
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("quickVietQrModalTitle")}
        className="teza-anim-pop flex max-h-[90vh] w-full max-w-[390px] flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex items-center justify-between gap-2 px-4 py-3 text-white"
          style={{
            background: `linear-gradient(135deg, ${transfer.bank.accent || "#0068ff"}, #0f172a)`,
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Landmark className="h-4 w-4 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-sm font-bold">{transfer.bank.shortName}</div>
              <div className="truncate text-[11px] opacity-85">
                {t("quickVietQrModalSubtitle")}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title={t("close")}
            className="rounded-lg p-1.5 transition hover:bg-white/15"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <div className="flex flex-col items-center gap-2">
            <div
              className="flex h-[240px] w-[240px] items-center justify-center rounded-2xl bg-white p-2 shadow-inner"
              style={{ border: "1px solid var(--border-subtle)" }}
            >
              {qrDataUri ? (
                <img
                  src={qrDataUri}
                  alt="VietQR"
                  className="h-[224px] w-[224px] select-none"
                  draggable={false}
                />
              ) : (
                <QrCode className="h-12 w-12 text-slate-400" />
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <span className="font-mono text-base font-bold tracking-wide">
                {formatBankAccountDisplay(transfer.accountNumber)}
              </span>
              <button
                type="button"
                data-testid="quick-vietqr-copy-acct-btn"
                onClick={handleCopyAccount}
                className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold transition"
                style={{
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  color: copiedAcct ? "var(--status-success-text, #16a34a)" : "var(--accent)",
                }}
              >
                {copiedAcct ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedAcct ? t("quickVietQrCopiedBtn") : t("quickVietQrCopyAcctBtn")}</span>
              </button>
            </div>

            {transfer.accountHolder && (
              <div
                className="text-center text-xs font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                {transfer.accountHolder}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 pt-1">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                {t("quickVietQrAmountLabel")}
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={amountInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = parseVndAmountInput(raw);
                  setAmountInput(parsed ? formatVndNumber(parsed) : raw.replace(/[^\d.,\s]/g, ""));
                }}
                placeholder={t("quickVietQrAmountPlaceholder")}
                className="w-full rounded-xl px-3 py-1.5 text-xs outline-none"
                style={{
                  background: "var(--bg-surface)",
                  border: `1px solid ${amountTooLarge ? "var(--danger-text)" : "var(--border-subtle)"}`,
                  color: "var(--text-primary)",
                }}
              />
              {amountTooLarge && (
                <div className="text-[11px]" style={{ color: "var(--danger-text)" }}>
                  VietQR: tối đa 12 chữ số (đang tạo mã QR không kèm số tiền)
                </div>
              )}
              {actionError && (
                <div className="text-[11px]" style={{ color: "var(--danger-text)" }}>
                  {actionError}
                </div>
              )}
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                {t("quickVietQrMemoLabel")}
              </span>
              <input
                type="text"
                maxLength={50}
                value={memoInput}
                onChange={(e) => setMemoInput(e.target.value)}
                placeholder={t("quickVietQrMemoPlaceholder")}
                className="w-full rounded-xl px-3 py-1.5 text-xs outline-none"
                style={{
                  background: "var(--bg-surface)",
                  border: `1px solid ${amountTooLarge ? "var(--danger-text)" : "var(--border-subtle)"}`,
                  color: "var(--text-primary)",
                }}
              />
              {amountTooLarge && (
                <div className="text-[11px]" style={{ color: "var(--danger-text)" }}>
                  VietQR: tối đa 12 chữ số (đang tạo mã QR không kèm số tiền)
                </div>
              )}
              {actionError && (
                <div className="text-[11px]" style={{ color: "var(--danger-text)" }}>
                  {actionError}
                </div>
              )}
            </label>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={busyImg}
              onClick={() => void handleCopyQrImage()}
              className="tf-btn flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {copiedQrImg ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedQrImg ? t("quickVietQrCopiedBtn") : t("quickVietQrCopyImgBtn")}</span>
            </button>
            <button
              type="button"
              disabled={busyImg}
              onClick={() => void handleDownloadQrImage()}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition disabled:opacity-50"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t("quickVietQrSaveImgBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
