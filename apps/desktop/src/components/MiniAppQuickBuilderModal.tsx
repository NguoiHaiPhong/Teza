import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  Loader2,
  Plus,
  Receipt,
  Shield,
  Trash2,
  User,
  Users,
  UtensilsCrossed,
  Wand2,
  X,
} from "lucide-react";
import { bridge } from "../bridge";
import { useI18n } from "../i18n";
import type { MiniAppStoreInstallResultDto } from "../types";
import {
  buildMiniAppFromTemplate,
  computeTemplatePermissions,
  createDefaultTemplateConfig,
  deriveValidMiniAppId,
  getMiniAppTemplatePresets,
  validateTemplateConfig,
  type MiniAppTemplateConfig,
  type MiniAppTemplateField,
  type MiniAppTemplateFieldType,
  type MiniAppTemplateId,
} from "../utils/miniAppTemplateBuilder";
import { getMiniAppPermissionMeta } from "./MiniAppPermissionModal";

export interface MiniAppBuilderGroupOption {
  id: string;
  title: string;
  isAdmin?: boolean | null;
}

export interface MiniAppQuickBuilderModalProps {
  open: boolean;
  initialGroupId?: string | null;
  initialGroupTitle?: string | null;
  groupOptions?: MiniAppBuilderGroupOption[];
  onClose: () => void;
  onCreated?: (
    result: MiniAppStoreInstallResultDto,
    meta: { title: string; targetGroupId: string | null },
  ) => Promise<void> | void;
}

const TEMPLATE_ICONS: Record<MiniAppTemplateId, typeof Clock> = {
  overtime: Clock,
  attendance: ClipboardCheck,
  lunch_order: UtensilsCrossed,
  daily_report: FileText,
  expense_request: Receipt,
};

const FIELD_TYPES: readonly MiniAppTemplateFieldType[] = [
  "text",
  "textarea",
  "number",
  "date",
  "time",
  "select",
];

export function MiniAppQuickBuilderModal({
  open,
  initialGroupId = null,
  initialGroupTitle = null,
  groupOptions = [],
  onClose,
  onCreated,
}: MiniAppQuickBuilderModalProps) {
  const { t, lang } = useI18n();

  const presets = useMemo(() => getMiniAppTemplatePresets(lang), [lang]);
  const [config, setConfig] = useState<MiniAppTemplateConfig>(() =>
    createDefaultTemplateConfig("overtime", {
      scope: initialGroupId ? "group" : "personal",
      locale: lang,
    }),
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string>(initialGroupId ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const groupOptionsRef = useRef(groupOptions);
  groupOptionsRef.current = groupOptions;

  // Reset cleanly ONLY on false -> true open transition so live chat updates never clobber edits
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const opts = groupOptionsRef.current;
    const defaultScope = initialGroupId ? "group" : opts.length > 0 ? "group" : "personal";
    setConfig(
      createDefaultTemplateConfig("overtime", {
        scope: defaultScope,
        locale: lang,
      }),
    );
    setSelectedGroupId(initialGroupId || opts[0]?.id || "");
    setErrorText(null);
    setSubmitting(false);
  }, [open, initialGroupId, lang]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  const effectiveGroupOptions = useMemo<MiniAppBuilderGroupOption[]>(() => {
    const map = new Map<string, MiniAppBuilderGroupOption>();
    if (initialGroupId) {
      map.set(initialGroupId, {
        id: initialGroupId,
        title: initialGroupTitle || initialGroupId,
        isAdmin: true,
      });
    }
    for (const opt of groupOptions) {
      if (!map.has(opt.id)) {
        map.set(opt.id, opt);
      }
    }
    return Array.from(map.values());
  }, [groupOptions, initialGroupId, initialGroupTitle]);

  const derivedAppId = useMemo(
    () => deriveValidMiniAppId(config.title, config.templateId),
    [config.title, config.templateId],
  );

  const previewPermissions = useMemo(
    () =>
      computeTemplatePermissions({
        scope: config.scope,
        enableCsvExport: config.enableCsvExport,
        enableChatSummary: config.enableChatSummary,
      }),
    [config.scope, config.enableCsvExport, config.enableChatSummary],
  );

  const validationErrors = useMemo(() => validateTemplateConfig(config), [config]);

  if (!open) return null;

  const handleSelectTemplate = (templateId: MiniAppTemplateId) => {
    const next = createDefaultTemplateConfig(templateId, {
      scope: config.scope,
      locale: lang,
    });
    setConfig(next);
    setErrorText(null);
  };

  const handleFieldChange = (index: number, patch: Partial<MiniAppTemplateField>) => {
    setConfig((prev) => ({
      ...prev,
      fields: prev.fields.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    }));
    setErrorText(null);
  };

  const handleMoveField = (index: number, delta: -1 | 1) => {
    setConfig((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.fields.length) return prev;
      const copy = [...prev.fields];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return { ...prev, fields: copy };
    });
  };

  const handleRemoveField = (index: number) => {
    setConfig((prev) => {
      if (prev.fields.length <= 1) return prev;
      return {
        ...prev,
        fields: prev.fields.filter((_, i) => i !== index),
      };
    });
  };

  const handleAddField = () => {
    setConfig((prev) => ({
      ...prev,
      fields: [
        ...prev.fields,
        {
          id: `field_${prev.fields.length + 1}`,
          label: t("miniAppBuilderNewFieldDefaultLabel", { index: prev.fields.length + 1 }),
          type: "text",
          required: false,
          placeholder: "",
        },
      ],
    }));
  };

  const fieldTypeLabel = (type: MiniAppTemplateFieldType): string => {
    switch (type) {
      case "textarea":
        return t("miniAppBuilderFieldTypeTextarea");
      case "number":
        return t("miniAppBuilderFieldTypeNumber");
      case "date":
        return t("miniAppBuilderFieldTypeDate");
      case "time":
        return t("miniAppBuilderFieldTypeTime");
      case "select":
        return t("miniAppBuilderFieldTypeSelect");
      default:
        return t("miniAppBuilderFieldTypeText");
    }
  };

  const handleCreateAndInstall = async () => {
    if (submitting) return;
    if (validationErrors.length > 0) {
      setErrorText(t("miniAppBuilderValidationError"));
      return;
    }
    const targetGroupId = config.scope === "group" ? selectedGroupId.trim() : "";
    if (config.scope === "group" && !targetGroupId) {
      setErrorText(t("miniAppBuilderSelectGroupError"));
      return;
    }

    setSubmitting(true);
    setErrorText(null);
    try {
      const built = buildMiniAppFromTemplate({
        ...config,
        appId: derivedAppId,
        locale: lang,
      });
      const result = await bridge.miniappCreateFromFiles({
        files: built.files,
        targetGroupId: targetGroupId || null,
      });
      await onCreated?.(result, {
        title: built.manifest.name,
        targetGroupId: targetGroupId || null,
      });
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={() => !submitting && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("miniAppBuilderModalTitle")}
        data-testid="miniapp-quick-builder-modal"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        style={{
          background: "var(--bg-panel-solid)",
          border: "1px solid var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        {/* Header */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-5 py-3.5"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <Wand2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-[15.5px] font-bold">{t("miniAppBuilderModalTitle")}</h2>
              <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                {t("miniAppBuilderModalSubtitle")}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="hover-menu rounded-lg p-1.5"
            style={{ color: "var(--text-secondary)" }}
            title={t("close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-12">
          {/* Left 7 cols: Template picker + config + field editor */}
          <div className="space-y-4 lg:col-span-7">
            {/* Step 1: 5 Workplace Templates */}
            <div className="space-y-2">
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("miniAppBuilderStepTemplate")}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {presets.map((preset) => {
                  const Icon = TEMPLATE_ICONS[preset.templateId];
                  const active = config.templateId === preset.templateId;
                  return (
                    <button
                      key={preset.templateId}
                      type="button"
                      data-testid={`miniapp-builder-template-${preset.templateId}`}
                      onClick={() => handleSelectTemplate(preset.templateId)}
                      className="flex items-center gap-2 rounded-xl p-2.5 text-left transition"
                      style={{
                        background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                        border: active
                          ? "1px solid var(--accent)"
                          : "1px solid var(--border-subtle)",
                      }}
                    >
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white"
                        style={{ background: preset.accentColor }}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="line-clamp-2 text-[11.5px] font-semibold leading-snug">
                        {preset.title}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2: App Title, Description & Scope */}
            <div
              className="space-y-3 rounded-2xl p-3.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                    {t("miniAppBuilderAppTitleLabel")}
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={config.title}
                    onChange={(e) => {
                      setConfig((prev) => ({ ...prev, title: e.target.value }));
                      setErrorText(null);
                    }}
                    placeholder={t("miniAppBuilderAppTitlePlaceholder")}
                    className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                    {t("miniAppBuilderScopeLabel")}
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfig((prev) => ({ ...prev, scope: "personal" }))}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition"
                      style={{
                        background:
                          config.scope === "personal" ? "var(--accent)" : "var(--bg-sidebar)",
                        color:
                          config.scope === "personal"
                            ? "var(--text-on-accent)"
                            : "var(--text-secondary)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <User className="h-3.5 w-3.5" />
                      <span>{t("miniAppScopePersonal")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfig((prev) => ({ ...prev, scope: "group" }));
                        if (!selectedGroupId && effectiveGroupOptions[0]) {
                          setSelectedGroupId(effectiveGroupOptions[0].id);
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition"
                      style={{
                        background:
                          config.scope === "group" ? "var(--accent)" : "var(--bg-sidebar)",
                        color:
                          config.scope === "group"
                            ? "var(--text-on-accent)"
                            : "var(--text-secondary)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <Users className="h-3.5 w-3.5" />
                      <span>{t("miniAppScopeGroup")}</span>
                    </button>
                  </div>
                </div>
              </div>

              {config.scope === "group" && (
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                    {t("miniAppBuilderTargetGroupLabel")}
                  </label>
                  {effectiveGroupOptions.length === 0 ? (
                    <div
                      className="rounded-xl px-3 py-2 text-xs"
                      style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                    >
                      {t("miniAppBuilderNoGroupsAvailable")}
                    </div>
                  ) : (
                    <select
                      value={selectedGroupId}
                      onChange={(e) => {
                        setSelectedGroupId(e.target.value);
                        setErrorText(null);
                      }}
                      className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                      style={{
                        background: "var(--bg-sidebar)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      {effectiveGroupOptions.map((grp) => (
                        <option key={grp.id} value={grp.id}>
                          {grp.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <div className="space-y-1">
                <label className="text-[11px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {t("miniAppBuilderAppDescLabel")}
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={config.description}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, description: e.target.value }))
                  }
                  placeholder={t("miniAppBuilderAppDescPlaceholder")}
                  className="w-full rounded-xl px-3 py-2 text-xs outline-none"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                />
              </div>

              <div
                className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span>
                  ID: <code className="font-mono font-semibold">{derivedAppId}</code>
                </span>
                <span>v1.0.0 · 100% Offline</span>
              </div>
            </div>

            {/* Step 3: Customizable Form Fields */}
            <div
              className="space-y-2.5 rounded-2xl p-3.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div
                  className="text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("miniAppBuilderFieldsHeading", { count: config.fields.length })}
                </div>
                <button
                  type="button"
                  data-testid="miniapp-builder-add-field-btn"
                  onClick={handleAddField}
                  className="hover-menu inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t("miniAppBuilderAddFieldBtn")}</span>
                </button>
              </div>

              <div className="space-y-2">
                {config.fields.map((field, index) => (
                  <div
                    key={`${field.id}-${index}`}
                    className="space-y-2 rounded-xl p-2.5"
                    style={{
                      background: "var(--bg-sidebar)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={field.label}
                        onChange={(e) => handleFieldChange(index, { label: e.target.value })}
                        placeholder={t("miniAppBuilderFieldLabelPlaceholder")}
                        className="min-w-[140px] flex-1 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      />
                      <select
                        value={field.type}
                        onChange={(e) => {
                          const nextType = e.target.value as MiniAppTemplateFieldType;
                          handleFieldChange(index, {
                            type: nextType,
                            options:
                              nextType === "select"
                                ? field.options && field.options.length > 0
                                  ? field.options
                                  : ["Option 1", "Option 2"]
                                : undefined,
                          });
                        }}
                        className="rounded-lg px-2 py-1.5 text-xs outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {FIELD_TYPES.map((ft) => (
                          <option key={ft} value={ft}>
                            {fieldTypeLabel(ft)}
                          </option>
                        ))}
                      </select>

                      <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium">
                        <input
                          type="checkbox"
                          checked={field.required}
                          onChange={(e) =>
                            handleFieldChange(index, { required: e.target.checked })
                          }
                        />
                        <span>{t("miniAppBuilderFieldRequired")}</span>
                      </label>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => handleMoveField(index, -1)}
                          title={t("miniAppBuilderMoveUpBtn")}
                          className="hover-menu rounded p-1 disabled:opacity-30"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={index === config.fields.length - 1}
                          onClick={() => handleMoveField(index, 1)}
                          title={t("miniAppBuilderMoveDownBtn")}
                          className="hover-menu rounded p-1 disabled:opacity-30"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={config.fields.length <= 1}
                          onClick={() => handleRemoveField(index)}
                          title={t("delete")}
                          className="hover-menu rounded p-1 disabled:opacity-30"
                          style={{ color: "var(--danger-text)" }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {field.type === "select" ? (
                      <input
                        type="text"
                        value={(field.options ?? []).join(", ")}
                        onChange={(e) =>
                          handleFieldChange(index, {
                            options: e.target.value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        placeholder={t("miniAppBuilderSelectOptionsPlaceholder")}
                        className="w-full rounded-lg px-2.5 py-1 text-[11.5px] outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      />
                    ) : (
                      <input
                        type="text"
                        value={field.placeholder ?? ""}
                        onChange={(e) =>
                          handleFieldChange(index, { placeholder: e.target.value })
                        }
                        placeholder={t("miniAppBuilderFieldHintPlaceholder")}
                        className="w-full rounded-lg px-2.5 py-1 text-[11.5px] outline-none"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Step 4: Feature Toggles */}
            <div
              className="space-y-2 rounded-2xl p-3.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("miniAppBuilderFeaturesHeading")}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label
                  className="flex cursor-pointer items-start gap-2 rounded-xl p-2.5 text-xs"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={config.enableApproval}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, enableApproval: e.target.checked }))
                    }
                    className="mt-0.5"
                  />
                  <span className="font-medium leading-snug">
                    {t("miniAppBuilderToggleApproval")}
                  </span>
                </label>

                <label
                  className="flex cursor-pointer items-start gap-2 rounded-xl p-2.5 text-xs"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={config.enableCsvExport}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, enableCsvExport: e.target.checked }))
                    }
                    className="mt-0.5"
                  />
                  <span className="font-medium leading-snug">
                    {t("miniAppBuilderToggleCsv")}
                  </span>
                </label>

                <label
                  className="flex cursor-pointer items-start gap-2 rounded-xl p-2.5 text-xs"
                  style={{
                    background: "var(--bg-sidebar)",
                    border: "1px solid var(--border-subtle)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={config.enableChatSummary}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, enableChatSummary: e.target.checked }))
                    }
                    className="mt-0.5"
                  />
                  <span className="font-medium leading-snug">
                    {t("miniAppBuilderToggleChatSummary")}
                  </span>
                </label>
              </div>
            </div>
          </div>

          {/* Right 5 cols: Live Form Preview + Generated Permissions */}
          <div className="space-y-4 lg:col-span-5">
            {/* Live Form Mockup */}
            <div
              className="space-y-3 rounded-2xl p-3.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("miniAppBuilderLivePreviewTitle")}
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  {config.scope === "group"
                    ? t("miniAppScopeGroup")
                    : t("miniAppScopePersonal")}
                </span>
              </div>

              <div
                className="space-y-2.5 rounded-xl p-3"
                style={{
                  background: "var(--bg-sidebar)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div>
                  <div className="truncate text-sm font-bold">
                    {config.title.trim() || t("miniAppBuilderAppTitlePlaceholder")}
                  </div>
                  {config.description.trim() && (
                    <div
                      className="mt-0.5 line-clamp-2 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {config.description}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  {config.fields.slice(0, 6).map((f, idx) => (
                    <div key={`prev-${f.id}-${idx}`} className="space-y-0.5">
                      <div className="text-[10.5px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                        {f.label || `Field ${idx + 1}`}
                        {f.required && <span style={{ color: "var(--danger-text)" }}> *</span>}
                      </div>
                      <div
                        className="truncate rounded-lg px-2 py-1 text-[11px]"
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {f.type === "select"
                          ? (f.options ?? []).join(" / ") || "—"
                          : f.placeholder || fieldTypeLabel(f.type)}
                      </div>
                    </div>
                  ))}
                  {config.fields.length > 6 && (
                    <div className="text-[10.5px]" style={{ color: "var(--text-secondary)" }}>
                      +{config.fields.length - 6} ...
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[10.5px] font-semibold">
                  {config.enableApproval && (
                    <span
                      className="rounded-full px-2 py-0.5"
                      style={{
                        background: "rgba(245, 158, 11, 0.16)",
                        color: "var(--status-warn-text)",
                      }}
                    >
                      {t("miniAppBuilderToggleApproval")}
                    </span>
                  )}
                  {config.enableCsvExport && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                      style={{
                        background: "rgba(34, 197, 94, 0.15)",
                        color: "var(--status-success-text)",
                      }}
                    >
                      <FileSpreadsheet className="h-3 w-3" />
                      CSV
                    </span>
                  )}
                  {config.enableChatSummary && (
                    <span
                      className="rounded-full px-2 py-0.5"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                      }}
                    >
                      Chat Summary
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Generated Permissions Breakdown */}
            <div
              className="space-y-2.5 rounded-2xl p-3.5"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Shield className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <span>{t("miniAppBuilderPermsPreviewTitle")}</span>
                </div>
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-bold"
                  style={{
                    background: "rgba(34, 197, 94, 0.15)",
                    color: "var(--status-success-text)",
                  }}
                >
                  {t("miniAppBuilderOfflineZeroNetBadge")}
                </span>
              </div>

              <div className="space-y-1.5">
                {previewPermissions.map((perm) => {
                  const meta = getMiniAppPermissionMeta(perm, t);
                  const isSens = meta.category !== "basic";
                  return (
                    <div
                      key={perm}
                      className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px]"
                      style={{ background: "var(--bg-sidebar)" }}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{meta.label}</div>
                        <div
                          className="truncate font-mono text-[10px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {perm}
                        </div>
                      </div>
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                        style={
                          isSens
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
                        {isSens ? t("miniAppPermBadgeSensitive") : t("miniAppPermBadgeBasic")}
                      </span>
                    </div>
                  );
                })}
              </div>

              <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                {t("miniAppBuilderSecurityNote")}
              </p>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-3.5"
          style={{ borderTop: "1px solid var(--border-subtle)" }}
        >
          <div className="min-w-0 flex-1">
            {errorText && (
              <div
                role="alert"
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
                style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{errorText}</span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="hover-menu rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
              style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              data-testid="miniapp-builder-create-install-btn"
              disabled={
                submitting ||
                validationErrors.length > 0 ||
                (config.scope === "group" && !selectedGroupId.trim())
              }
              onClick={() => void handleCreateAndInstall()}
              className="tf-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>{t("miniAppBuilderCreateInstallBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default MiniAppQuickBuilderModal;
