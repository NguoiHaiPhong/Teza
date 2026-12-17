import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Pencil,
  Plus,
  Search,
  Send,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { BankAccountItemDto } from "../types";
import { copyTextReliable } from "../utils/clipboard";
import { generateQrSvg } from "../utils/qrSvg";
import {
  buildVietQrPayload,
  findBankByBin,
  formatBankAccountDisplay,
  formatBankTransferText,
  formatVndNumber,
  parseVndAmountInput,
  renderVietQrCardToFile,
  sanitizeBankAccountNumber,
  searchVietnamBanks,
  VIETNAM_BANKS,
  type BankDirectoryItem,
} from "../utils/vietQr";

export interface SendBankAccountModalProps {
  open: boolean;
  threadTitle: string;
  onClose: () => void;
  onSendQrCard: (file: File, caption: string) => Promise<void>;
  onSendText: (text: string) => Promise<void>;
}

const QUICK_AMOUNT_PRESETS = [50_000, 100_000, 200_000, 500_000, 1_000_000];

export function SendBankAccountModal({
  open,
  threadTitle,
  onClose,
  onSendQrCard,
  onSendText,
}: SendBankAccountModalProps) {
  const { lang, t } = useI18n();
  const [accounts, setAccounts] = useState<BankAccountItemDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [amountInput, setAmountInput] = useState("");
  const [memoInput, setMemoInput] = useState("");
  const [includeCaption, setIncludeCaption] = useState(true);
  const [sendingKind, setSendingKind] = useState<"qr" | "text" | null>(null);
  const [copiedAcct, setCopiedAcct] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [bankSearch, setBankSearch] = useState("");
  const [formBankBin, setFormBankBin] = useState(VIETNAM_BANKS[0].bin);
  const [formAccountNumber, setFormAccountNumber] = useState("");
  const [formAccountHolder, setFormAccountHolder] = useState("");
  const [formLabel, setFormLabel] = useState("");
  const [formDefaultMemo, setFormDefaultMemo] = useState("");
  const [formIsDefault, setFormIsDefault] = useState(true);
  const [savingAccount, setSavingAccount] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSendingKind(null);
    setCopiedAcct(false);
    setAmountInput("");
    void bridge
      .listBankAccounts()
      .then((list) => {
        if (cancelled) return;
        setAccounts(list);
        if (list.length === 0) {
          setSelectedId(null);
          setFormOpen(true);
          setEditingId(null);
          setFormIsDefault(true);
        } else {
          const def = list.find((a) => a.is_default) ?? list[0];
          setSelectedId(def.id);
          setMemoInput(def.default_memo || "");
          setFormOpen(false);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sendingKind && !savingAccount) {
        e.preventDefault();
        e.stopPropagation();
        if (formOpen && accounts.length > 0) {
          setFormOpen(false);
          setEditingId(null);
          setError(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, sendingKind, savingAccount, formOpen, accounts.length, onClose]);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedId) ?? accounts[0] ?? null,
    [accounts, selectedId],
  );

  const selectedBank = useMemo<BankDirectoryItem | undefined>(
    () => (selectedAccount ? findBankByBin(selectedAccount.bank_bin) : undefined),
    [selectedAccount],
  );

  const parsedAmount = useMemo(() => parseVndAmountInput(amountInput), [amountInput]);

  const previewQrSvg = useMemo(() => {
    if (!selectedAccount) return "";
    try {
      const payload = buildVietQrPayload({
        bankBin: selectedAccount.bank_bin,
        accountNumber: selectedAccount.account_number,
        amountVnd: parsedAmount,
        description: memoInput,
      });
      return generateQrSvg(payload, 184);
    } catch {
      return "";
    }
  }, [selectedAccount, parsedAmount, memoInput]);

  const filteredBanks = useMemo(() => searchVietnamBanks(bankSearch), [bankSearch]);
  const selectedFormBank = useMemo(
    () => findBankByBin(formBankBin) ?? VIETNAM_BANKS[0],
    [formBankBin],
  );

  if (!open) return null;

  const openAddForm = () => {
    setEditingId(null);
    setBankSearch("");
    setFormBankBin(VIETNAM_BANKS[0].bin);
    setFormAccountNumber("");
    setFormAccountHolder("");
    setFormLabel("");
    setFormDefaultMemo("");
    setFormIsDefault(accounts.length === 0);
    setError(null);
    setFormOpen(true);
  };

  const openEditForm = (item: BankAccountItemDto) => {
    setEditingId(item.id);
    setBankSearch("");
    setFormBankBin(item.bank_bin);
    setFormAccountNumber(item.account_number);
    setFormAccountHolder(item.account_holder);
    setFormLabel(item.label);
    setFormDefaultMemo(item.default_memo);
    setFormIsDefault(item.is_default);
    setError(null);
    setFormOpen(true);
  };

  const handleSelectAccount = (item: BankAccountItemDto) => {
    setSelectedId(item.id);
    setMemoInput(item.default_memo || "");
    setCopiedAcct(false);
    setError(null);
    setFormOpen(false);
  };

  const handleSaveAccountForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingAccount) return;
    const cleanAcct = sanitizeBankAccountNumber(formAccountNumber);
    if (!cleanAcct) {
      setError(t("bankErrAccountRequired"));
      return;
    }
    const bank = selectedFormBank;
    const nextId = editingId ?? `bank_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nextItem: BankAccountItemDto = {
      id: nextId,
      bank_bin: bank.bin,
      bank_code: bank.code,
      bank_name: bank.shortName,
      account_number: cleanAcct,
      account_holder: formAccountHolder.trim().toUpperCase(),
      label: formLabel.trim(),
      default_memo: formDefaultMemo.trim(),
      is_default: formIsDefault,
      updated_at: Date.now(),
    };

    const nextList = editingId
      ? accounts.map((a) =>
          a.id === editingId
            ? nextItem
            : { ...a, is_default: formIsDefault ? false : a.is_default },
        )
      : [
          ...(formIsDefault ? [nextItem] : []),
          ...accounts.map((a) => ({
            ...a,
            is_default: formIsDefault ? false : a.is_default,
          })),
          ...(!formIsDefault ? [nextItem] : []),
        ];

    setSavingAccount(true);
    setError(null);
    try {
      const saved = await bridge.saveBankAccounts(nextList);
      setAccounts(saved);
      const active = saved.find((a) => a.id === nextId) ?? saved[0] ?? null;
      setSelectedId(active?.id ?? null);
      setMemoInput(active?.default_memo || "");
      setFormOpen(false);
      setEditingId(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingAccount(false);
    }
  };

  const handleDeleteAccount = async (targetId: string) => {
    if (savingAccount) return;
    const remaining = accounts.filter((a) => a.id !== targetId);
    setSavingAccount(true);
    setError(null);
    try {
      const saved = await bridge.saveBankAccounts(remaining);
      setAccounts(saved);
      if (selectedId === targetId) {
        const next = saved.find((a) => a.is_default) ?? saved[0] ?? null;
        setSelectedId(next?.id ?? null);
        setMemoInput(next?.default_memo || "");
      }
      if (saved.length === 0) {
        openAddForm();
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingAccount(false);
    }
  };

  const handleSetDefault = async (targetId: string) => {
    if (savingAccount) return;
    const nextList = accounts.map((a) => ({ ...a, is_default: a.id === targetId }));
    setSavingAccount(true);
    try {
      const saved = await bridge.saveBankAccounts(nextList);
      setAccounts(saved);
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingAccount(false);
    }
  };

  const buildCurrentText = () => {
    if (!selectedAccount) return "";
    return formatBankTransferText({
      bankShortName: selectedBank?.shortName || selectedAccount.bank_name,
      bankCode: selectedAccount.bank_code,
      accountNumber: selectedAccount.account_number,
      accountHolder: selectedAccount.account_holder,
      amountVnd: parsedAmount,
      description: memoInput,
      lang,
    });
  };

  const handleSendQr = async () => {
    if (!selectedAccount || sendingKind) return;
    setSendingKind("qr");
    setError(null);
    try {
      const { file } = await renderVietQrCardToFile({
        bankBin: selectedAccount.bank_bin,
        bankCode: selectedAccount.bank_code,
        bankShortName: selectedBank?.shortName || selectedAccount.bank_name,
        bankFullName: selectedBank?.name || selectedAccount.bank_name,
        accentColor: selectedBank?.accent || "#0068ff",
        accountNumber: selectedAccount.account_number,
        accountHolder: selectedAccount.account_holder,
        amountVnd: parsedAmount,
        description: memoInput,
      });
      const caption = includeCaption ? buildCurrentText() : "";
      await onSendQrCard(file, caption);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSendingKind(null);
    }
  };

  const handleSendPlainText = async () => {
    if (!selectedAccount || sendingKind) return;
    setSendingKind("text");
    setError(null);
    try {
      await onSendText(buildCurrentText());
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSendingKind(null);
    }
  };

  const handleCopyAccountNumber = async () => {
    if (!selectedAccount) return;
    try {
      await copyTextReliable(selectedAccount.account_number);
      setCopiedAcct(true);
      window.setTimeout(() => setCopiedAcct(false), 1800);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("bankModalTitle")}
      data-testid="send-bank-account-modal"
      className="fixed inset-0 z-[72] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!sendingKind && !savingAccount) onClose();
      }}
    >
      <div
        className="teza-anim-pop flex max-h-[min(90vh,720px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Landmark className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-semibold">{t("bankModalTitle")}</h3>
              <p className="truncate text-[11.5px]" style={{ color: "var(--text-secondary)" }}>
                {t("bankModalSubtitle", { title: threadTitle })}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {!formOpen && (
              <button
                type="button"
                data-testid="bank-add-btn"
                onClick={openAddForm}
                className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t("bankAddAccountBtn")}</span>
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(sendingKind) || savingAccount}
              onClick={onClose}
              title={t("close")}
              className="hover-menu rounded-lg p-1.5 transition disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mx-5 mt-3 rounded-xl px-3 py-2 text-xs"
            style={{
              background: "var(--danger-bg)",
              color: "var(--danger-text)",
              border: "1px solid rgba(244, 63, 94, 0.35)",
            }}
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex flex-1 items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--accent)" }} />
          </div>
        ) : formOpen ? (
          <form onSubmit={(e) => void handleSaveAccountForm(e)} className="flex-1 overflow-y-auto p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-[13.5px] font-semibold">
                {editingId ? t("bankEditFormTitle") : t("bankAddFormTitle")}
              </div>
              {accounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingId(null);
                    setError(null);
                  }}
                  className="hover-menu rounded-lg px-2.5 py-1 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("cancel")}
                </button>
              )}
            </div>

            <div className="grid gap-3.5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("bankSelectLabel")}
                </label>
                <div className="relative mb-2">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
                    style={{ color: "var(--text-secondary)" }}
                  />
                  <input
                    type="text"
                    value={bankSearch}
                    onChange={(e) => setBankSearch(e.target.value)}
                    placeholder={t("bankSearchPlaceholder")}
                    className="w-full rounded-xl py-2 pl-8.5 pr-3 text-xs outline-none"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div
                  className="grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto rounded-xl p-1.5 sm:grid-cols-3"
                  style={{ background: "var(--bg-surface)", border: "1px solid var(--border-subtle)" }}
                >
                  {filteredBanks.map((bank) => {
                    const active = bank.bin === formBankBin;
                    return (
                      <button
                        key={bank.bin}
                        type="button"
                        onClick={() => setFormBankBin(bank.bin)}
                        className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition"
                        style={{
                          background: active ? "var(--accent-soft)" : "var(--bg-panel-solid)",
                          border: active
                            ? "1px solid var(--accent)"
                            : "1px solid var(--border-subtle)",
                        }}
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: bank.accent }}
                        />
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {bank.shortName}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("bankAccountNumberLabel")} *
                </label>
                <input
                  type="text"
                  required
                  maxLength={36}
                  value={formAccountNumber}
                  onChange={(e) => setFormAccountNumber(e.target.value)}
                  placeholder="0987654321"
                  data-testid="bank-form-account-number"
                  className="w-full rounded-xl px-3 py-2 font-mono text-[13.5px] outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("bankAccountHolderLabel")}
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={formAccountHolder}
                  onChange={(e) => setFormAccountHolder(e.target.value)}
                  placeholder="NGUYEN VAN A"
                  data-testid="bank-form-account-holder"
                  className="w-full rounded-xl px-3 py-2 text-[13.5px] uppercase outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("bankLabelOptional")}
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={formLabel}
                  onChange={(e) => setFormLabel(e.target.value)}
                  placeholder={t("bankLabelPlaceholder")}
                  className="w-full rounded-xl px-3 py-2 text-[13px] outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                  {t("bankDefaultMemoLabel")}
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={formDefaultMemo}
                  onChange={(e) => setFormDefaultMemo(e.target.value)}
                  placeholder={t("bankDefaultMemoPlaceholder")}
                  className="w-full rounded-xl px-3 py-2 text-[13px] outline-none"
                  style={{
                    background: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs sm:col-span-2">
                <input
                  type="checkbox"
                  checked={formIsDefault}
                  onChange={(e) => setFormIsDefault(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                />
                <span>{t("bankSetDefaultCheckbox")}</span>
              </label>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              {accounts.length > 0 && (
                <button
                  type="button"
                  disabled={savingAccount}
                  onClick={() => {
                    setFormOpen(false);
                    setEditingId(null);
                  }}
                  className="hover-menu rounded-xl px-4 py-2 text-xs font-medium"
                  style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
                >
                  {t("cancel")}
                </button>
              )}
              <button
                type="submit"
                disabled={savingAccount}
                data-testid="bank-form-save-btn"
                className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {savingAccount && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t("save")}</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[260px_1fr]">
            <div
              className="flex flex-col gap-1.5 overflow-y-auto p-3.5"
              style={{ borderRight: "1px solid var(--border-subtle)" }}
            >
              <div
                className="px-1 text-[11px] font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("bankSavedListHeading", { count: accounts.length })}
              </div>
              {accounts.map((item) => {
                const bank = findBankByBin(item.bank_bin);
                const active = selectedAccount?.id === item.id;
                return (
                  <div
                    key={item.id}
                    onClick={() => handleSelectAccount(item)}
                    className="group cursor-pointer rounded-xl p-2.5 transition"
                    style={{
                      background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                      border: active
                        ? "1px solid var(--accent)"
                        : "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: bank?.accent || "var(--accent)" }}
                        />
                        <span className="truncate text-xs font-bold">
                          {bank?.shortName || item.bank_name}
                        </span>
                        {item.is_default && (
                          <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                        {!item.is_default && (
                          <button
                            type="button"
                            title={t("bankSetDefaultCheckbox")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleSetDefault(item.id);
                            }}
                            className="hover-menu rounded p-1"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Star className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          title={t("bankEditFormTitle")}
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditForm(item);
                          }}
                          className="hover-menu rounded p-1"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          title={t("delete")}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteAccount(item.id);
                          }}
                          className="hover-menu rounded p-1"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-1 font-mono text-[12.5px] font-semibold">
                      {formatBankAccountDisplay(item.account_number)}
                    </div>
                    {(item.account_holder || item.label) && (
                      <div
                        className="mt-0.5 truncate text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {[item.account_holder, item.label].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </div>
                );
              })}
              <div
                className="mt-auto pt-2 text-[10.5px] leading-snug"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("bankOfflinePrivacyHint")}
              </div>
            </div>

            {selectedAccount && (
              <div className="flex flex-col gap-3.5 overflow-y-auto p-4">
                <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                  <div
                    className="flex shrink-0 flex-col items-center rounded-2xl p-3"
                    style={{
                      background: "#ffffff",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="mb-1.5 flex w-full items-center justify-between gap-2 text-[10.5px] font-bold text-slate-700">
                      <span
                        className="rounded-full px-2 py-0.5 text-white"
                        style={{ background: selectedBank?.accent || "#0068ff" }}
                      >
                        {selectedBank?.shortName || selectedAccount.bank_name}
                      </span>
                      <span className="text-slate-400">VietQR</span>
                    </div>
                    {previewQrSvg && (
                      <div
                        className="h-[172px] w-[172px]"
                        dangerouslySetInnerHTML={{ __html: previewQrSvg }}
                      />
                    )}
                    <div className="mt-1.5 text-center font-mono text-xs font-bold text-slate-900">
                      {formatBankAccountDisplay(selectedAccount.account_number)}
                    </div>
                    {selectedAccount.account_holder && (
                      <div className="max-w-[180px] truncate text-[10.5px] font-semibold text-slate-600">
                        {selectedAccount.account_holder}
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <label
                        className="mb-1 block text-xs font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("bankAmountOptionalLabel")}
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={amountInput}
                        onChange={(e) => {
                          const parsed = parseVndAmountInput(e.target.value);
                          setAmountInput(parsed ? formatVndNumber(parsed) : "");
                        }}
                        placeholder="0"
                        data-testid="bank-send-amount-input"
                        className="w-full rounded-xl px-3 py-2 font-mono text-[14px] font-semibold outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      />
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {QUICK_AMOUNT_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setAmountInput(formatVndNumber(preset))}
                            className="hover-menu rounded-lg px-2 py-0.5 text-[11px] font-medium"
                            style={{
                              background: "var(--bg-surface)",
                              border: "1px solid var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {preset >= 1_000_000 ? `${preset / 1_000_000}tr` : `${preset / 1_000}k`}
                          </button>
                        ))}
                        {amountInput && (
                          <button
                            type="button"
                            onClick={() => setAmountInput("")}
                            className="hover-menu rounded-lg px-2 py-0.5 text-[11px]"
                            style={{ color: "var(--danger-text)" }}
                          >
                            {t("clearBtn")}
                          </button>
                        )}
                      </div>
                    </div>

                    <div>
                      <label
                        className="mb-1 block text-xs font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("bankMemoOptionalLabel")}
                      </label>
                      <input
                        type="text"
                        maxLength={80}
                        value={memoInput}
                        onChange={(e) => setMemoInput(e.target.value)}
                        placeholder={t("bankDefaultMemoPlaceholder")}
                        data-testid="bank-send-memo-input"
                        className="w-full rounded-xl px-3 py-2 text-[13px] outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      />
                    </div>

                    <label className="flex cursor-pointer items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={includeCaption}
                        onChange={(e) => setIncludeCaption(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                      <span style={{ color: "var(--text-secondary)" }}>
                        {t("bankIncludeTextCaption")}
                      </span>
                    </label>
                  </div>
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyAccountNumber()}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {copiedAcct ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedAcct ? t("aiCopiedBtn") : t("bankCopyAccountBtn")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(sendingKind)}
                    onClick={() => void handleSendPlainText()}
                    data-testid="bank-send-text-btn"
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {sendingKind === "text" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    <span>{t("bankSendTextBtn")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(sendingKind)}
                    onClick={() => void handleSendQr()}
                    data-testid="bank-send-qr-btn"
                    className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    {sendingKind === "qr" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5" />
                    )}
                    <span>{t("bankSendQrCardBtn")}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
