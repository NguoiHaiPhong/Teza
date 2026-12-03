import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { QuickMessageItemDto } from "../types";
import { buildTezaLocalAttachmentUrl, isDataUrl, isRemoteMediaUrl } from "../utils/mediaCache";
import {
  filterQuickMessages,
  getQuickMessageThumbUrl,
  MAX_QUICK_MESSAGE_KEYWORD_LEN,
  MAX_QUICK_MESSAGE_TITLE_LEN,
  MAX_QUICK_MESSAGES,
  normalizeQuickMessageKeyword,
  validateQuickMessageInput,
} from "../utils/quickMessages";
import { isImeComposingEvent } from "../utils/searchNormalize";
import { RelayImage } from "./RelayImage";

export interface QuickMessagesModalProps {
  open: boolean;
  isLocked?: boolean;
  items: QuickMessageItemDto[];
  loading?: boolean;
  onRefresh?: (force?: boolean) => Promise<void> | void;
  onItemsChange: (items: QuickMessageItemDto[]) => void;
  onSelectInsert?: (item: QuickMessageItemDto) => void;
  onClose: () => void;
}

function cleanErrorMessage(err: unknown): string {
  return String(err).replace(/^Error:\s*/i, "").trim() || String(err);
}

export function QuickMessagesModal({
  open,
  isLocked = false,
  items,
  loading = false,
  onRefresh,
  onItemsChange,
  onSelectInsert,
  onClose,
}: QuickMessagesModalProps) {
  const { t } = useI18n();
  const [searchQuery, setSearchQuery] = useState("");
  const [formMode, setFormMode] = useState<"closed" | "create" | "edit">("closed");
  const [editingItem, setEditingItem] = useState<QuickMessageItemDto | null>(null);
  const [keyword, setKeyword] = useState("");
  const [body, setBody] = useState("");
  const [pickedImagePath, setPickedImagePath] = useState<string | null>(null);
  const [pickedImagePreviewUrl, setPickedImagePreviewUrl] = useState<string | null>(null);
  const [keepExistingMedia, setKeepExistingMedia] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pickingImage, setPickingImage] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const keywordInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      setFormMode("closed");
      setEditingItem(null);
      setKeyword("");
      setBody("");
      setPickedImagePath(null);
      setPickedImagePreviewUrl(null);
      setKeepExistingMedia(false);
      setConfirmDeleteId(null);
      setErrorBanner(null);
      setNoticeText(null);
      return;
    }
    void onRefresh?.(false);
  }, [open, onRefresh]);

  useEffect(() => {
    let cancelled = false;
    if (!pickedImagePath) {
      setPickedImagePreviewUrl(null);
      return;
    }
    if (isDataUrl(pickedImagePath) || isRemoteMediaUrl(pickedImagePath)) {
      setPickedImagePreviewUrl(pickedImagePath);
      return;
    }
    void buildTezaLocalAttachmentUrl(pickedImagePath)
      .then((url) => {
        if (!cancelled) setPickedImagePreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPickedImagePreviewUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pickedImagePath]);

  useEffect(() => {
    if (!open || isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (saving || deletingId !== null) return;
        if (confirmDeleteId !== null) {
          setConfirmDeleteId(null);
        } else if (formMode !== "closed") {
          setFormMode("closed");
          setEditingItem(null);
          setErrorBanner(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLocked, saving, deletingId, confirmDeleteId, formMode, onClose]);

  const filteredItems = useMemo(
    () => filterQuickMessages(items, searchQuery),
    [items, searchQuery],
  );

  if (!open) return null;

  const limitReached = items.length >= MAX_QUICK_MESSAGES;
  const existingMediaUrl = editingItem ? getQuickMessageThumbUrl(editingItem) : null;
  const hasEffectiveMedia = Boolean(pickedImagePath || (keepExistingMedia && existingMediaUrl));

  const openCreateForm = () => {
    if (limitReached) {
      setErrorBanner(t("qmLimitReachedBanner", { max: MAX_QUICK_MESSAGES }));
      return;
    }
    setFormMode("create");
    setEditingItem(null);
    setKeyword("");
    setBody("");
    setPickedImagePath(null);
    setPickedImagePreviewUrl(null);
    setKeepExistingMedia(false);
    setConfirmDeleteId(null);
    setErrorBanner(null);
    setNoticeText(null);
    window.requestAnimationFrame(() => keywordInputRef.current?.focus());
  };

  const openEditForm = (item: QuickMessageItemDto) => {
    setFormMode("edit");
    setEditingItem(item);
    setKeyword(item.keyword);
    setBody(item.title);
    setPickedImagePath(null);
    setPickedImagePreviewUrl(null);
    setKeepExistingMedia(Boolean(getQuickMessageThumbUrl(item)));
    setConfirmDeleteId(null);
    setErrorBanner(null);
    setNoticeText(null);
    window.requestAnimationFrame(() => keywordInputRef.current?.focus());
  };

  const closeForm = () => {
    if (saving) return;
    setFormMode("closed");
    setEditingItem(null);
    setKeyword("");
    setBody("");
    setPickedImagePath(null);
    setPickedImagePreviewUrl(null);
    setKeepExistingMedia(false);
    setErrorBanner(null);
  };

  const handlePickImage = async () => {
    if (pickingImage || saving) return;
    setPickingImage(true);
    setErrorBanner(null);
    try {
      const path = await bridge.pickImageFile(t("qmPickImageBtn"));
      if (!mountedRef.current) return;
      if (path) {
        setPickedImagePath(path);
        setKeepExistingMedia(false);
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorBanner(cleanErrorMessage(err));
      }
    } finally {
      if (mountedRef.current) {
        setPickingImage(false);
      }
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setErrorBanner(null);
    setNoticeText(null);

    if (formMode === "create" && limitReached) {
      setErrorBanner(t("qmLimitReachedBanner", { max: MAX_QUICK_MESSAGES }));
      return;
    }

    const validation = validateQuickMessageInput(keyword, body, hasEffectiveMedia);
    if (!validation.ok) {
      switch (validation.reason) {
        case "empty_keyword":
          setErrorBanner(t("qmErrEmptyKeyword"));
          break;
        case "keyword_has_space":
          setErrorBanner(t("qmErrKeywordHasSpace"));
          break;
        case "keyword_too_long":
          setErrorBanner(t("qmErrKeywordTooLong", { max: MAX_QUICK_MESSAGE_KEYWORD_LEN }));
          break;
        case "empty_body":
          setErrorBanner(t("qmErrEmptyBody"));
          break;
        case "body_too_long":
          setErrorBanner(t("qmErrBodyTooLong", { max: MAX_QUICK_MESSAGE_TITLE_LEN }));
          break;
      }
      return;
    }

    const normalizedKw = validation.keyword;
    const duplicateLocal = items.find(
      (it) =>
        it.keyword.toLowerCase() === normalizedKw.toLowerCase() &&
        (formMode === "create" || it.id !== editingItem?.id),
    );
    if (duplicateLocal) {
      setErrorBanner(t("qmErrDuplicateKeyword", { keyword: normalizedKw }));
      return;
    }

    setSaving(true);
    try {
      if (formMode === "edit" && editingItem) {
        const updated = await bridge.quickMessageUpdate(
          editingItem.id,
          normalizedKw,
          validation.title,
          pickedImagePath,
          pickedImagePath ? false : keepExistingMedia,
        );
        if (!mountedRef.current) return;
        const nextItems = items.map((it) => (it.id === updated.id ? updated : it));
        onItemsChange(nextItems);
        setNoticeText(t("qmSavedToast", { keyword: updated.keyword }));
        setFormMode("closed");
        setEditingItem(null);
      } else {
        const created = await bridge.quickMessageCreate(
          normalizedKw,
          validation.title,
          pickedImagePath,
        );
        if (!mountedRef.current) return;
        const nextItems = [created, ...items.filter((it) => it.id !== created.id)];
        onItemsChange(nextItems);
        setNoticeText(t("qmSavedToast", { keyword: created.keyword }));
        setFormMode("closed");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = cleanErrorMessage(err);
      if (/\b820\b|duplicate|tồn tại/i.test(msg)) {
        setErrorBanner(t("qmErrDuplicateKeyword", { keyword: normalizedKw }));
      } else if (/\b50\b|limit|tối đa/i.test(msg)) {
        setErrorBanner(t("qmLimitReachedBanner", { max: MAX_QUICK_MESSAGES }));
      } else {
        setErrorBanner(msg);
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleConfirmDelete = async (item: QuickMessageItemDto) => {
    if (deletingId !== null) return;
    setDeletingId(item.id);
    setErrorBanner(null);
    setNoticeText(null);
    try {
      const updatedList = await bridge.quickMessageDelete([item.id]);
      if (!mountedRef.current) return;
      onItemsChange(updatedList.items);
      setConfirmDeleteId(null);
      if (editingItem?.id === item.id) {
        setFormMode("closed");
        setEditingItem(null);
      }
      setNoticeText(t("qmDeletedToast"));
    } catch (err) {
      if (mountedRef.current) {
        setErrorBanner(cleanErrorMessage(err));
      }
    } finally {
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const normalizedKwPreview = normalizeQuickMessageKeyword(keyword);

  return (
    <div
      data-testid="quick-messages-modal-backdrop"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!saving && deletingId === null) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("qmModalTitle")}
        data-testid="quick-messages-modal"
        className="teza-anim-pop flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-5 py-3.5"
          style={{
            background: "var(--bg-sidebar)",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <MessageSquareText className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-[15px] font-bold">{t("qmModalTitle")}</h3>
                <span
                  data-testid="qm-count-badge"
                  className="rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                  style={{
                    background: limitReached ? "var(--danger-bg)" : "var(--accent-soft)",
                    color: limitReached ? "var(--danger-text)" : "var(--accent)",
                  }}
                >
                  {t("qmCountBadge", { count: items.length, max: MAX_QUICK_MESSAGES })}
                </span>
              </div>
              <p className="truncate text-[12px]" style={{ color: "var(--text-secondary)" }}>
                {t("qmModalSubtitle")}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {onRefresh && (
              <button
                type="button"
                disabled={loading || saving}
                onClick={() => void onRefresh(true)}
                title={t("zaloPrivacyRefreshBtn")}
                className="hover-surface rounded-lg p-1.5 transition disabled:opacity-45"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              </button>
            )}
            <button
              type="button"
              disabled={saving || deletingId !== null}
              onClick={onClose}
              title={t("close")}
              aria-label={t("close")}
              className="hover-surface rounded-lg p-1.5 transition disabled:opacity-45"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {errorBanner && (
            <div
              role="alert"
              data-testid="qm-error-banner"
              className="mb-3 flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs"
              style={{
                background: "var(--danger-bg)",
                color: "var(--danger-text)",
                border: "1px solid rgba(244, 63, 94, 0.35)",
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">{errorBanner}</span>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {noticeText && (
            <div
              className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-emerald-500/15 px-3.5 py-2 text-xs"
              style={{ color: "var(--status-success-text)" }}
            >
              <span className="flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 shrink-0" />
                <span>{noticeText}</span>
              </span>
              <button
                type="button"
                onClick={() => setNoticeText(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {limitReached && formMode === "closed" && (
            <div
              className="mb-3 rounded-xl px-3.5 py-2 text-xs"
              style={{
                background: "rgba(245, 158, 11, 0.14)",
                color: "var(--status-warn-text)",
                border: "1px solid rgba(245, 158, 11, 0.35)",
              }}
            >
              {t("qmLimitReachedBanner", { max: MAX_QUICK_MESSAGES })}
            </div>
          )}

          {/* Create / Edit Form */}
          {formMode !== "closed" && (
            <form
              data-testid="qm-editor-form"
              onSubmit={(e) => void handleSubmitForm(e)}
              className="mb-4 space-y-3 rounded-2xl p-4"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[13.5px] font-semibold">
                  {formMode === "edit" ? t("qmEditTitle") : t("qmCreateTitle")}
                </h4>
                <button
                  type="button"
                  disabled={saving}
                  onClick={closeForm}
                  className="hover-menu rounded-lg p-1 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    {t("qmKeywordLabel")}
                  </label>
                  <span
                    className="tabular-nums text-[11px]"
                    style={{
                      color:
                        [...normalizedKwPreview].length > MAX_QUICK_MESSAGE_KEYWORD_LEN
                          ? "var(--danger-text)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {[...normalizedKwPreview].length}/{MAX_QUICK_MESSAGE_KEYWORD_LEN}
                  </span>
                </div>
                <div
                  className="flex items-center overflow-hidden rounded-xl"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <span
                    className="select-none px-3 py-2 font-mono text-sm font-bold"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    /
                  </span>
                  <input
                    ref={keywordInputRef}
                    type="text"
                    data-testid="qm-keyword-input"
                    value={keyword}
                    maxLength={MAX_QUICK_MESSAGE_KEYWORD_LEN + 2}
                    disabled={saving}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder={t("qmKeywordPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent px-3 py-2 text-[13.5px] outline-none"
                    style={{ color: "var(--text-primary)" }}
                  />
                </div>
                <div className="mt-1 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {t("qmKeywordHint")}
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    {t("qmBodyLabel")}
                  </label>
                  <span
                    className="tabular-nums text-[11px]"
                    style={{
                      color:
                        body.length > MAX_QUICK_MESSAGE_TITLE_LEN
                          ? "var(--danger-text)"
                          : "var(--text-secondary)",
                    }}
                  >
                    {t("qmBodyCharCount", {
                      count: body.length,
                      max: MAX_QUICK_MESSAGE_TITLE_LEN,
                    })}
                  </span>
                </div>
                <textarea
                  rows={4}
                  data-testid="qm-body-input"
                  value={body}
                  maxLength={MAX_QUICK_MESSAGE_TITLE_LEN + 50}
                  disabled={saving}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t("qmBodyPlaceholder")}
                  className="w-full resize-y rounded-xl px-3 py-2 text-[13.5px] leading-relaxed outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div>
                <div
                  className="mb-1.5 text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("qmImageLabel")}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {pickedImagePath ? (
                    <div
                      className="relative flex items-center gap-2.5 rounded-xl p-2"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      {pickedImagePreviewUrl ? (
                        <img
                          src={pickedImagePreviewUrl}
                          alt={t("qmImageLabel")}
                          className="h-14 w-14 rounded-lg object-cover"
                        />
                      ) : (
                        <div
                          className="flex h-14 w-14 items-center justify-center rounded-lg"
                          style={{ background: "var(--bg-surface)", color: "var(--accent)" }}
                        >
                          <ImageIcon className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0 max-w-[200px] text-xs">
                        <div className="truncate font-medium">
                          {pickedImagePath.startsWith("data:")
                            ? t("qmPopoverHasImageBadge")
                            : pickedImagePath.split(/[\\/]/).pop() || pickedImagePath}
                        </div>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => {
                            setPickedImagePath(null);
                            setPickedImagePreviewUrl(null);
                          }}
                          className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <X className="h-3 w-3" />
                          <span>{t("qmRemoveImageBtn")}</span>
                        </button>
                      </div>
                    </div>
                  ) : keepExistingMedia && existingMediaUrl ? (
                    <div
                      className="relative flex items-center gap-2.5 rounded-xl p-2"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <RelayImage
                        src={existingMediaUrl}
                        alt={editingItem?.keyword || "Quick message media"}
                        referrerPolicy="no-referrer"
                        className="h-14 w-14 rounded-lg object-cover"
                      />
                      <div className="text-xs">
                        <div className="font-medium">{t("qmPopoverHasImageBadge")}</div>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => setKeepExistingMedia(false)}
                          className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <X className="h-3 w-3" />
                          <span>{t("qmRemoveImageBtn")}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <button
                    type="button"
                    data-testid="qm-pick-image-btn"
                    disabled={saving || pickingImage}
                    onClick={() => void handlePickImage()}
                    className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--accent)",
                    }}
                  >
                    {pickingImage ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {hasEffectiveMedia ? t("qmChangeImageBtn") : t("qmPickImageBtn")}
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={closeForm}
                  className="hover-menu rounded-xl px-3.5 py-2 text-xs font-medium transition disabled:opacity-50"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  {t("cancel")}
                </button>
                <button
                  type="submit"
                  data-testid="qm-save-btn"
                  disabled={saving}
                  className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>{formMode === "edit" ? t("qmUpdateBtn") : t("qmSaveBtn")}</span>
                </button>
              </div>
            </form>
          )}

          {/* Toolbar: Search + Add Button */}
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div
              className="flex min-w-[180px] flex-1 items-center gap-2 rounded-xl px-3 py-2"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <input
                type="text"
                data-testid="qm-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("qmSearchPlaceholder")}
                className="min-w-0 flex-1 bg-transparent text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="rounded p-0.5 opacity-70 hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            {formMode === "closed" && (
              <button
                type="button"
                data-testid="qm-add-btn"
                disabled={limitReached}
                onClick={openCreateForm}
                className="tf-btn inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t("qmAddBtn")}</span>
              </button>
            )}
          </div>

          {/* List */}
          {loading && items.length === 0 ? (
            <div
              className="flex items-center justify-center gap-2 py-12 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--accent)" }} />
              <span>{t("loading")}</span>
            </div>
          ) : items.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center rounded-2xl px-6 py-10 text-center"
              style={{ background: "var(--bg-surface)" }}
            >
              <Zap className="mb-2 h-8 w-8 opacity-55" style={{ color: "var(--accent)" }} />
              <div className="text-[14px] font-semibold">{t("qmEmptyTitle")}</div>
              <p
                className="mt-1 max-w-sm text-xs leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("qmEmptyDesc")}
              </p>
              {formMode === "closed" && (
                <button
                  type="button"
                  onClick={openCreateForm}
                  className="tf-btn mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("qmAddBtn")}</span>
                </button>
              )}
            </div>
          ) : filteredItems.length === 0 ? (
            <div
              className="rounded-2xl py-8 text-center text-xs"
              style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
            >
              {t("qmNoSearchResults")}
            </div>
          ) : (
            <div className="space-y-2">
              {filteredItems.map((item) => {
                const thumbUrl = getQuickMessageThumbUrl(item);
                const isConfirmingDelete = confirmDeleteId === item.id;
                const isDeletingThis = deletingId === item.id;
                return (
                  <div
                    key={item.id}
                    data-testid={`qm-row-${item.id}`}
                    className="rounded-xl p-3 transition"
                    style={{
                      background: "var(--bg-surface)",
                      border:
                        editingItem?.id === item.id
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-start gap-3">
                      {thumbUrl && (
                        <RelayImage
                          src={thumbUrl}
                          alt={item.keyword}
                          referrerPolicy="no-referrer"
                          className="h-12 w-12 shrink-0 rounded-lg object-cover"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="rounded-md px-2 py-0.5 font-mono text-xs font-bold"
                            style={{
                              background: "var(--accent-soft)",
                              color: "var(--accent)",
                            }}
                          >
                            /{item.keyword}
                          </span>
                          {item.media_items.length > 0 && (
                            <span
                              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                              style={{
                                background: "var(--bg-sidebar)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              <ImageIcon className="h-3 w-3" />
                              <span>{t("qmPopoverHasImageBadge")}</span>
                            </span>
                          )}
                        </div>
                        {item.title && (
                          <p
                            className="mt-1.5 line-clamp-2 whitespace-pre-wrap break-words text-[13px] leading-snug"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {item.title}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {onSelectInsert && (
                          <button
                            type="button"
                            onClick={() => {
                              onSelectInsert(item);
                              onClose();
                            }}
                            title={`/${item.keyword}`}
                            className="hover-menu rounded-lg px-2 py-1 text-[11.5px] font-semibold transition"
                            style={{
                              background: "var(--accent-soft)",
                              color: "var(--accent)",
                            }}
                          >
                            <Zap className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving || deletingId !== null}
                          onClick={() => openEditForm(item)}
                          title={t("qmEditTitle")}
                          className="hover-menu rounded-lg p-1.5 transition disabled:opacity-45"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={saving || deletingId !== null}
                          onClick={() =>
                            setConfirmDeleteId((prev) => (prev === item.id ? null : item.id))
                          }
                          title={t("qmDeleteBtn")}
                          className="hover-menu rounded-lg p-1.5 transition disabled:opacity-45"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {isConfirmingDelete && (
                      <div
                        className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
                        style={{
                          background: "var(--danger-bg)",
                          border: "1px solid rgba(244, 63, 94, 0.35)",
                        }}
                      >
                        <span className="font-medium" style={{ color: "var(--danger-text)" }}>
                          {t("qmDeleteConfirm", { keyword: item.keyword })}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isDeletingThis}
                            onClick={() => setConfirmDeleteId(null)}
                            className="hover-menu rounded-lg px-2.5 py-1 text-[11.5px] font-medium"
                            style={{
                              background: "var(--bg-sidebar)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {t("cancel")}
                          </button>
                          <button
                            type="button"
                            data-testid={`qm-confirm-delete-${item.id}`}
                            disabled={isDeletingThis}
                            onClick={() => void handleConfirmDelete(item)}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                          >
                            {isDeletingThis && <Loader2 className="h-3 w-3 animate-spin" />}
                            <span>{t("qmDeleteBtn")}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
