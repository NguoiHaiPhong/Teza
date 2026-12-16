import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Globe,
  Image as ImageIcon,
  MessageSquarePlus,
  Send,
  Shield,
  ShieldAlert,
  X,
} from "lucide-react";
import { useI18n, type TranslationKey } from "../i18n";
import type { MiniAppChatPostSummaryEvent, MiniAppManifestDto } from "../types";
import {
  categorizeMiniAppPermission,
  hasNetworkAccess,
  shortSha256,
} from "../utils/miniAppBridge";

export function getMiniAppPermissionMeta(
  permission: string,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): { label: string; desc: string; category: "basic" | "sensitive" | "network" } {
  const category = categorizeMiniAppPermission(permission);
  switch (permission) {
    case "theme:read":
      return {
        label: t("miniAppPermThemeRead"),
        desc: t("miniAppPermThemeReadDesc"),
        category,
      };
    case "storage:local":
      return {
        label: t("miniAppPermStorageLocal"),
        desc: t("miniAppPermStorageLocalDesc"),
        category,
      };
    case "composer:insert":
      return {
        label: t("miniAppPermComposerInsert"),
        desc: t("miniAppPermComposerInsertDesc"),
        category,
      };
    case "ui:toast":
      return {
        label: t("miniAppPermUiToast"),
        desc: t("miniAppPermUiToastDesc"),
        category,
      };
    case "ui:export_csv":
      return {
        label: t("miniAppPermUiExportCsv"),
        desc: t("miniAppPermUiExportCsvDesc"),
        category,
      };
    case "thread:context":
      return {
        label: t("miniAppPermThreadContext"),
        desc: t("miniAppPermThreadContextDesc"),
        category,
      };
    case "group:info":
      return {
        label: t("miniAppPermGroupInfo"),
        desc: t("miniAppPermGroupInfoDesc"),
        category,
      };
    case "group:db":
      return {
        label: t("miniAppPermGroupDb"),
        desc: t("miniAppPermGroupDbDesc"),
        category,
      };
    case "messages:selection":
      return {
        label: t("miniAppPermMessagesSelection"),
        desc: t("miniAppPermMessagesSelectionDesc"),
        category,
      };
    case "messages:read_recent":
      return {
        label: t("miniAppPermMessagesReadRecent"),
        desc: t("miniAppPermMessagesReadRecentDesc"),
        category,
      };
    case "chat:post_summary":
      return {
        label: t("miniAppPermChatPostSummary"),
        desc: t("miniAppPermChatPostSummaryDesc"),
        category,
      };
    case "net:fetch":
      return {
        label: t("miniAppPermNetFetch"),
        desc: t("miniAppPermNetFetchDesc"),
        category,
      };
    default:
      return {
        label: permission,
        desc: t("miniAppPermUnknownDesc"),
        category,
      };
  }
}

export interface MiniAppPermissionModalProps {
  open: boolean;
  manifest: MiniAppManifestDto | null;
  requestedPermissions: string[];
  sha256?: string;
  threadTitle?: string | null;
  busy?: boolean;
  onAllowGlobal: () => void;
  onAllowForThread?: () => void;
  onDeny: () => void;
}

export function MiniAppPermissionModal({
  open,
  manifest,
  requestedPermissions,
  sha256,
  threadTitle,
  busy = false,
  onAllowGlobal,
  onAllowForThread,
  onDeny,
}: MiniAppPermissionModalProps) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onDeny();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onDeny]);

  if (!open || !manifest) return null;

  const networkEnabled = hasNetworkAccess(manifest);
  const domains = manifest.networkAllowlist.filter((d) => d.trim().length > 0);
  const permList =
    requestedPermissions.length > 0 ? requestedPermissions : manifest.permissions;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={() => !busy && onDeny()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("miniAppPermModalTitle")}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-5 py-4"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{
                background: networkEnabled ? "var(--danger-bg)" : "var(--accent-soft)",
                color: networkEnabled ? "var(--danger-text)" : "var(--accent)",
              }}
            >
              {networkEnabled ? (
                <ShieldAlert className="h-5 w-5" />
              ) : (
                <Shield className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-bold">{t("miniAppPermModalTitle")}</h3>
              <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                {manifest.name} · v{manifest.version} · {manifest.author}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onDeny}
            className="hover-menu rounded-lg p-1.5"
            style={{ color: "var(--text-secondary)" }}
            title={t("close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="max-h-[65vh] space-y-3 overflow-y-auto px-5 py-4 text-xs">
          <div
            className="flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[11.5px]"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <span className="font-mono font-semibold">{manifest.id}</span>
            {sha256 && (
              <span
                className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px]"
                style={{ background: "var(--chip-bg)", color: "var(--text-secondary)" }}
                title={sha256}
              >
                SHA-256: {shortSha256(sha256)}
              </span>
            )}
          </div>

          {networkEnabled && (
            <div
              data-testid="miniapp-network-warning-banner"
              className="space-y-1.5 rounded-xl p-3"
              style={{
                background: "var(--danger-bg)",
                border: "1px solid rgba(239, 68, 68, 0.5)",
                color: "var(--danger-text)",
              }}
            >
              <div className="flex items-center gap-1.5 text-xs font-bold">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{t("miniAppPermNetworkWarningTitle")}</span>
              </div>
              <p className="text-[11.5px] leading-relaxed opacity-95">
                {t("miniAppPermNetworkWarningBody")}
              </p>
              {domains.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {domains.map((domain) => (
                    <span
                      key={domain}
                      className="inline-flex items-center gap-1 rounded-md bg-black/20 px-2 py-0.5 font-mono text-[11px] font-semibold"
                    >
                      <Globe className="h-3 w-3 shrink-0" />
                      <span className="break-all">{domain}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <div
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("miniAppPermRequestedHeading")}
            </div>
            <div className="space-y-1.5">
              {permList.map((perm) => {
                const meta = getMiniAppPermissionMeta(perm, t);
                const isNet = meta.category === "network";
                const isSens = meta.category === "sensitive";
                return (
                  <div
                    key={perm}
                    className="rounded-xl px-3 py-2"
                    style={{
                      background: "var(--bg-surface)",
                      border: isNet
                        ? "1px solid rgba(239, 68, 68, 0.4)"
                        : isSens
                          ? "1px solid rgba(245, 158, 11, 0.35)"
                          : "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{meta.label}</span>
                      <span
                        className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={
                          isNet
                            ? { background: "var(--danger-bg)", color: "var(--danger-text)" }
                            : isSens
                              ? {
                                  background: "rgba(245, 158, 11, 0.16)",
                                  color: "var(--status-warn-text)",
                                }
                              : {
                                  background: "var(--chip-bg)",
                                  color: "var(--text-secondary)",
                                }
                        }
                      >
                        {isNet
                          ? t("miniAppPermBadgeNetwork")
                          : isSens
                            ? t("miniAppPermBadgeSensitive")
                            : t("miniAppPermBadgeBasic")}
                      </span>
                    </div>
                    <p
                      className="mt-0.5 text-[11.5px] leading-snug"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {meta.desc}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>

          <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t("miniAppPermSandboxNote")}
          </p>
        </div>

        {/* Footer */}
        <div
          className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={onDeny}
            className="hover-menu rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
          >
            {t("miniAppPermDenyBtn")}
          </button>
          {onAllowForThread && threadTitle && (
            <button
              type="button"
              disabled={busy}
              onClick={onAllowForThread}
              className="hover-menu rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
                border: "1px solid var(--accent)",
              }}
            >
              {t("miniAppPermAllowThreadBtn", { title: threadTitle })}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onAllowGlobal}
            className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{t("miniAppPermAllowBtn")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface MiniAppPostSummaryModalProps {
  request: MiniAppChatPostSummaryEvent | null;
  targetThreadTitle: string;
  sending?: boolean;
  onConfirmSend: (finalText: string) => void;
  onInsertToComposer: (finalText: string) => void;
  onCancel: () => void;
}

export function MiniAppPostSummaryModal({
  request,
  targetThreadTitle,
  sending = false,
  onConfirmSend,
  onInsertToComposer,
  onCancel,
}: MiniAppPostSummaryModalProps) {
  const { t } = useI18n();
  const [draftText, setDraftText] = useState("");
  const sendBtnRef = useRef<HTMLButtonElement | null>(null);
  const isImagePost = Boolean(
    request?.image_data_url && /^data:image\/png;base64,/i.test(request.image_data_url),
  );

  useEffect(() => {
    setDraftText(request?.text ?? "");
  }, [request?.request_id, request?.text]);

  useEffect(() => {
    if (!request || !isImagePost) return;
    const id = window.requestAnimationFrame(() => {
      sendBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [request?.request_id, isImagePost, request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sending) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [request, sending, onCancel]);

  if (!request) return null;

  const trimmed = draftText.trim();
  const canSend = isImagePost || Boolean(trimmed);
  const modalTitle = isImagePost ? t("miniAppPostImageTitle") : t("miniAppPostSummaryTitle");
  const modalSubtitle = isImagePost
    ? t("miniAppPostImageSubtitle", {
        app: request.app_name || request.app_id,
        thread: targetThreadTitle,
      })
    : t("miniAppPostSummarySubtitle", {
        app: request.app_name || request.app_id,
        thread: targetThreadTitle,
      });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={() => !sending && onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={modalTitle}
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${isImagePost ? "max-w-2xl" : "max-w-lg"} overflow-hidden rounded-2xl shadow-2xl`}
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <div
          className="flex items-start justify-between gap-3 px-5 py-4"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              {isImagePost ? <ImageIcon className="h-5 w-5" /> : <Send className="h-5 w-5" />}
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-bold">{modalTitle}</h3>
              <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                {modalSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={sending}
            onClick={onCancel}
            className="hover-menu rounded-lg p-1.5"
            style={{ color: "var(--text-secondary)" }}
            title={t("close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2.5 px-5 py-4">
          {isImagePost && request.image_data_url ? (
            <>
              <div
                className="flex max-h-[50vh] flex-col items-center overflow-auto rounded-xl p-2.5"
                style={{
                  background: "#ffffff",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <img
                  src={request.image_data_url}
                  alt={request.image_filename || "report.png"}
                  className="h-auto max-w-full rounded object-contain"
                />
              </div>
              <div
                className="flex items-center justify-between gap-2 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span className="truncate font-medium">
                  {request.image_filename || "report.png"}
                </span>
                {request.image_width && request.image_height ? (
                  <span className="shrink-0 tabular-nums">
                    {request.image_width} × {request.image_height} px
                  </span>
                ) : null}
              </div>
            </>
          ) : null}

          <div className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
            {isImagePost ? t("miniAppPostImageCaptionLabel") : t("miniAppPostSummaryPreviewLabel")}
          </div>
          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            rows={isImagePost ? 2 : 7}
            disabled={sending}
            placeholder={isImagePost ? t("miniAppPostImageCaptionPlaceholder") : undefined}
            className="w-full resize-y rounded-xl p-3 text-xs leading-relaxed outline-none"
            style={{
              background: "var(--bg-surface)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
          <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            {t("miniAppPostSummaryConfirmNote")}
          </p>
        </div>

        <div
          className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <button
            type="button"
            disabled={sending}
            onClick={onCancel}
            className="hover-menu rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
          >
            {t("cancel")}
          </button>
          {!isImagePost ? (
            <button
              type="button"
              disabled={sending || !trimmed}
              onClick={() => onInsertToComposer(trimmed)}
              className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>{t("miniAppPostSummaryInsertDraftBtn")}</span>
            </button>
          ) : null}
          <button
            ref={sendBtnRef}
            type="button"
            disabled={sending || !canSend}
            onClick={() => onConfirmSend(trimmed)}
            className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{isImagePost ? t("miniAppPostImageSendBtn") : t("miniAppPostSummarySendBtn")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
