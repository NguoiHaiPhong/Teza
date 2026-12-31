import { useCallback, useEffect, useRef, useState } from "react";
import { FolderOpen, Globe, Image, Plus, RefreshCw, Save, Smile, Trash2 } from "lucide-react";
import {
  botIpc,
  type BotConfig,
  type BotGroupTrigger,
  type BotProfileThreadOption,
  type BotReplyMode,
  type BotRolePreset,
} from "../../../infrastructure/ipc/bot";
import { useBotPage } from "./useBotPage";
import {
  filterBotThreadAssignments,
  roleBadgeAccent,
  type BotThreadFilterKind,
} from "../domain/botHelpers";

export function BotRolesTab({
  config,
  saving,
  onSaveConfig,
}: {
  config: BotConfig;
  saving: boolean;
  onSaveConfig: (next: BotConfig) => Promise<boolean>;
}) {
  const [selectedRoleId, setSelectedRoleId] = useState(config.roles[0]?.id || "sales_cskh");
  const [draftRole, setDraftRole] = useState<BotRolePreset>(
    () => config.roles.find((r) => r.id === selectedRoleId) ?? config.roles[0],
  );
  const [keywordsText, setKeywordsText] = useState(
    () => (draftRole?.handoffKeywords ?? []).join(", "),
  );
  const [threads, setThreads] = useState<BotProfileThreadOption[]>([]);
  const [query, setQuery] = useState("");
  const [threadFilter, setThreadFilter] = useState<BotThreadFilterKind>("all");
  const matches = filterBotThreadAssignments(
    threads,
    config.threadRules,
    {
      defaultDmEnabled: config.defaultDmEnabled,
      defaultGroupTrigger: config.defaultGroupTrigger,
    },
    query,
    threadFilter,
  );
  const results = useBotPage(matches, `${threadFilter}:${query}`);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const threadReqRef = useRef(0);

  const border = "1px solid var(--border-subtle)";

  const savedRole = JSON.stringify(config.roles.find((r) => r.id === selectedRoleId) ?? config.roles[0]);
  useEffect(() => {
    const found = config.roles.find((r) => r.id === selectedRoleId) ?? config.roles[0];
    if (found) {
      setDraftRole(found);
      setKeywordsText(found.handoffKeywords.join(", "));
    }
  }, [selectedRoleId, savedRole, config.profileKey]);

  const reloadThreads = useCallback(async () => {
    const reqId = ++threadReqRef.current;
    if (!config.profileKey || !botIpc.available()) {
      setThreads([]);
      setLoadingThreads(false);
      return;
    }
    setLoadingThreads(true);
    try {
      const rows = await botIpc.listProfileThreads(config.profileKey);
      if (threadReqRef.current === reqId) setThreads(rows);
    } catch {
      if (threadReqRef.current === reqId) setThreads([]);
    } finally {
      if (threadReqRef.current === reqId) setLoadingThreads(false);
    }
  }, [config.profileKey]);

  useEffect(() => {
    void reloadThreads();
    return () => {
      ++threadReqRef.current;
    };
  }, [reloadThreads]);

  async function saveRoleEdits() {
    if (!draftRole) return;
    const updated: BotRolePreset = {
      ...draftRole,
      handoffKeywords: keywordsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const nextRoles = config.roles.map((r) => (r.id === updated.id ? updated : r));
    await onSaveConfig({ ...config, roles: nextRoles });
  }

  async function addCustomRole() {
    const id = `custom_${Date.now().toString(36)}`;
    const nextRole: BotRolePreset = {
      id,
      name: "Vai trò tùy chỉnh mới",
      kind: "custom",
      instructions: "Trả lời ngắn gọn, thân thiện theo yêu cầu riêng của hội thoại.",
      allowWebSearch: true,
      allowImageOcr: true,
      allowReactions: true,
      knowledgeDir: "",
      handoffKeywords: [],
    };
    if (await onSaveConfig({ ...config, roles: [...config.roles, nextRole] })) {
      setSelectedRoleId(id);
    }
  }

  async function deleteCustomRole(id: string) {
    if (config.roles.length <= 1) return;
    const nextRoles = config.roles.filter((r) => r.id !== id);
    if (await onSaveConfig({ ...config, roles: nextRoles })) {
      setSelectedRoleId(nextRoles[0].id);
    }
  }

  async function pickFolder() {
    if (!botIpc.available()) return;
    const dir = await botIpc.pickKnowledgeDir();
    if (dir && draftRole) {
      setDraftRole({ ...draftRole, knowledgeDir: dir });
    }
  }

  function updateThreadRule(
    th: BotProfileThreadOption,
    patch: Partial<{ enabled: boolean; roleId: string; replyMode: BotReplyMode; groupTrigger: BotGroupTrigger }>,
  ) {
    const existing = config.threadRules[th.id] ?? {
      threadId: th.id,
      threadTitle: th.title,
      enabled: th.kind === "group" ? config.defaultGroupTrigger !== "off" : config.defaultDmEnabled,
      roleId: th.kind === "group" ? config.defaultGroupRoleId : config.defaultDmRoleId,
      replyMode: th.kind === "group" ? config.defaultGroupMode : config.defaultDmMode,
      groupTrigger: th.kind === "group" ? config.defaultGroupTrigger : "all_messages",
      customNote: "",
    };
    const nextRules = {
      ...config.threadRules,
      [th.id]: { ...existing, threadTitle: th.title, ...patch },
    };
    void onSaveConfig({ ...config, threadRules: nextRules });
  }

  return (
    <div className="space-y-5">
      {/* Role presets editor */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
              Gói vai trò ({config.roles.length})
            </h3>
            <button
              type="button"
              onClick={() => void addCustomRole()}
              className="hover-menu inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold"
              style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
            >
              <Plus size={12} /> Thêm vai trò
            </button>
          </div>

          <div className="space-y-1.5">
            {config.roles.map((r) => {
              const badge = roleBadgeAccent(r.kind);
              const active = r.id === selectedRoleId;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedRoleId(r.id)}
                  className="hover-menu flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-xs transition"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--bg-surface)",
                    border: active ? "1px solid var(--accent)" : border,
                    color: "var(--text-primary)",
                  }}
                >
                  <span className="min-w-0 flex-1 truncate font-semibold">{r.name}</span>
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                    style={{ background: badge.bg, color: badge.fg }}
                  >
                    {badge.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {draftRole && (
          <div
            className="space-y-3 rounded-2xl p-4 text-xs lg:col-span-8"
            style={{ background: "var(--bg-surface)", border }}
          >
            <div className="flex items-center justify-between gap-2">
              <input
                type="text"
                value={draftRole.name}
                onChange={(e) => setDraftRole({ ...draftRole, name: e.currentTarget.value })}
                className="min-w-0 flex-1 rounded-xl px-3 py-1.5 text-sm font-semibold outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveRoleEdits()}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 font-semibold transition disabled:opacity-45"
                style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                <Save size={13} /> Lưu vai trò
              </button>
              {draftRole.kind === "custom" && config.roles.length > 1 && (
                <button
                  type="button"
                  onClick={() => void deleteCustomRole(draftRole.id)}
                  className="hover-menu rounded-xl p-2"
                  style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                  title="Xóa vai trò tùy chỉnh"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            <label className="block space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>Hướng dẫn cách trả lời & ranh giới nghiệp vụ</span>
              <textarea
                rows={4}
                value={draftRole.instructions}
                onChange={(e) => setDraftRole({ ...draftRole, instructions: e.currentTarget.value })}
                className="w-full rounded-xl px-3 py-2 text-xs leading-relaxed outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>

            <div className="flex flex-wrap gap-3">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={draftRole.allowWebSearch}
                  onChange={(e) => setDraftRole({ ...draftRole, allowWebSearch: e.currentTarget.checked })}
                />
                <Globe size={13} style={{ color: "#10b981" }} />
                <span>Tra cứu chủ đề công khai khi được bật ở Tổng quan</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={draftRole.allowImageOcr}
                  onChange={(e) => setDraftRole({ ...draftRole, allowImageOcr: e.currentTarget.checked })}
                />
                <Image size={13} style={{ color: "#38bdf8" }} />
                <span>Đọc chữ trong ảnh (OCR)</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={draftRole.allowReactions}
                  onChange={(e) => setDraftRole({ ...draftRole, allowReactions: e.currentTarget.checked })}
                />
                <Smile size={13} style={{ color: "#f59e0b" }} />
                <span>Cho phép thả cảm xúc</span>
              </label>
            </div>

            <div className="space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>
                Kho tài liệu riêng của vai trò (.md, .txt, .csv, .json — cô lập hoàn toàn)
              </span>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={draftRole.knowledgeDir}
                  onChange={(e) => setDraftRole({ ...draftRole, knowledgeDir: e.currentTarget.value })}
                  placeholder="Chưa gắn thư mục tài liệu..."
                  className="min-w-0 flex-1 rounded-xl px-3 py-2 outline-none"
                  style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                />
                <button
                  type="button"
                  onClick={() => void pickFolder()}
                  className="hover-menu inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 font-medium"
                  style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)", border }}
                >
                  <FolderOpen size={13} /> Chọn thư mục
                </button>
              </div>
            </div>

            <label className="block space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>
                Từ khóa tự chuyển về người thật (cách nhau bằng dấu phẩy)
              </span>
              <input
                type="text"
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.currentTarget.value)}
                placeholder="hoàn tiền, khiếu nại, gặp quản lý..."
                className="w-full rounded-xl px-3 py-2 outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </label>
          </div>
        )}
      </div>

      {/* Per-thread assignment table */}
      <div className="rounded-2xl p-4 space-y-3" style={{ background: "var(--bg-surface)", border }}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
              Gán vai trò riêng cho từng Nhóm & Hội thoại của tài khoản Bot
            </h3>
            <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              Mỗi nhóm có thể mang 1 vai trò, chế độ Tự động / Chờ duyệt và điều kiện kích hoạt độc lập.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void reloadThreads()}
            className="hover-menu inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
            style={{ background: "var(--bg-sidebar)", color: "var(--text-primary)", border }}
          >
            <RefreshCw size={12} className={loadingThreads ? "animate-spin" : ""} /> Làm mới
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder="Tìm hội thoại theo tên hoặc mã"
            aria-label="Tìm hội thoại theo tên hoặc mã"
            className="min-w-[200px] flex-1 rounded-xl px-3 py-2 text-xs outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
          <div className="flex flex-wrap gap-1 text-[11px]">
            {(
              [
                { id: "all", label: "Tất cả" },
                { id: "group", label: "Nhóm" },
                { id: "direct", label: "Cá nhân" },
                { id: "enabled", label: "Đang bật" },
              ] as const
            ).map((f) => {
              const active = threadFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  data-testid={`bot-roles-filter-${f.id}`}
                  onClick={() => setThreadFilter(f.id)}
                  className="rounded-lg px-2.5 py-1.5 font-medium transition"
                  style={
                    active
                      ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                      : { background: "var(--bg-sidebar)", color: "var(--text-secondary)", border }
                  }
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        </div>
        {results.controls}
        {!config.profileKey ? (
          <p className="py-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
            Hãy chọn tài khoản chạy Bot ở tab Tổng quan trước.
          </p>
        ) : threads.length === 0 ? (
          <p className="py-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
            Chưa tải được danh sách hội thoại của tài khoản Bot (đảm bảo tài khoản đã bật kết nối nền).
          </p>
        ) : (
          <div key={results.page} className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
            {!matches.length && (
              <p className="py-4 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
                Không có hội thoại phù hợp.
              </p>
            )}
            {results.items.map((th) => {
              const rule = config.threadRules[th.id];
              const enabled = rule
                ? rule.enabled
                : th.kind === "group"
                  ? config.defaultGroupTrigger !== "off"
                  : config.defaultDmEnabled;
              const roleId =
                rule?.roleId ??
                (th.kind === "group" ? config.defaultGroupRoleId : config.defaultDmRoleId);
              const mode =
                rule?.replyMode ??
                (th.kind === "group" ? config.defaultGroupMode : config.defaultDmMode);
              const trigger =
                rule?.groupTrigger ??
                (th.kind === "group" ? config.defaultGroupTrigger : "all_messages");

              return (
                <div
                  key={th.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs"
                  style={{ background: "var(--bg-sidebar)", border }}
                >
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => updateThreadRule(th, { enabled: e.currentTarget.checked })}
                    aria-label={`Bật Bot cho ${th.title}`}
                  />
                  <div className="min-w-[140px] flex-1 truncate font-medium" style={{ color: "var(--text-primary)" }}>
                    {th.title}{" "}
                    <span className="text-[10px] opacity-65">({th.kind === "group" ? "Nhóm" : "Riêng"})</span>
                  </div>
                  <select
                    value={roleId}
                    onChange={(e) => updateThreadRule(th, { roleId: e.currentTarget.value })}
                    className="rounded-lg px-2 py-1 text-[11px] outline-none"
                    style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                  >
                    {config.roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                  <select
                    value={mode}
                    onChange={(e) => updateThreadRule(th, { replyMode: e.currentTarget.value as BotReplyMode })}
                    className="rounded-lg px-2 py-1 text-[11px] outline-none"
                    style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                  >
                    <option value="copilot">Chờ duyệt</option>
                    <option value="auto">Tự động</option>
                  </select>
                  {th.kind === "group" && (
                    <select
                      value={trigger}
                      onChange={(e) =>
                        updateThreadRule(th, { groupTrigger: e.currentTarget.value as BotGroupTrigger })
                      }
                      className="rounded-lg px-2 py-1 text-[11px] outline-none"
                      style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                    >
                      <option value="mention_or_reply">@Mention / Reply</option>
                      <option value="smart_question">Hỏi đáp thông minh</option>
                      <option value="all_messages">Mọi tin</option>
                      <option value="off">Tắt</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
