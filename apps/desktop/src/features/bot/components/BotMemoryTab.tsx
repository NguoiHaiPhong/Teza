import { useEffect, useMemo, useState } from "react";
import { BookOpen, Check, Database, Download, Loader2, Plus, Search, Trash2, User } from "lucide-react";
import {
  botIpc,
  type BotContactProfile,
  type BotMemoryStore,
  type BotPrimarySeedCandidate,
  type BotProfileThreadOption,
  type BotSeedResult,
  type BotSeedPreview,
  type BotTopicMemory,
} from "../../../infrastructure/ipc/bot";
import { useBotPage } from "./useBotPage";
import { BotMemoryCreateForm } from "./BotMemoryCreateForm";
import { matchedMemory, normalizeFold, filterContactMemories, filterTopicMemories } from "../domain/botHelpers";

export function BotMemoryTab({
  profileKey,
  onMemoryChanged,
}: {
  profileKey: string;
  onMemoryChanged: () => void;
}) {
  const [destinations, setDestinations] = useState<BotProfileThreadOption[]>();
  useEffect(() => {
    let active = true;
    if (profileKey && botIpc.available()) {
      void botIpc
        .listProfileThreads(profileKey)
        .then((rows) => {
          if (active) setDestinations(rows);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [profileKey]);
  const [memory, setMemory] = useState<BotMemoryStore>({ contacts: {}, topics: {} });
  const [search, setSearch] = useState("");
  const [subView, setSubView] = useState<"contacts" | "topics" | "seed">("contacts");
  const [candidates, setCandidates] = useState<BotPrimarySeedCandidate[]>([]);
  const [seedFilter, setSeedFilter] = useState("");
  const [importDir, setImportDir] = useState(false);
  const [preview, setPreview] = useState<BotSeedPreview | null>(null);
  const [memoryError, setMemoryError] = useState("");
  const [seedError, setSeedError] = useState("");
  const [styleIds, setStyleIds] = useState<Set<string>>(new Set());
  const [topicIds, setTopicIds] = useState<Set<string>>(new Set());
  const [seeding, setSeeding] = useState(false);
  const [seedResult, setSeedResult] = useState<BotSeedResult | null>(null);
  const [editingContact, setEditingContact] = useState<BotContactProfile | null>(null);
  const [editingTopic, setEditingTopic] = useState<BotTopicMemory | null>(null);
  const [mutating, setMutating] = useState(false);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [creatingKind, setCreatingKind] = useState<"contacts" | "topics" | null>(null);

  const border = "1px solid var(--border-subtle)";

  async function reloadMemory() {
    if (!botIpc.available()) return;
    try {
      if (profileKey) setMemory(await botIpc.listMemory(profileKey));
    } catch (error) {
      setMemoryError(String(error));
    }
  }

  async function saveEdit(write: () => Promise<unknown>, close?: () => void) {
    if (mutating) return;
    setMemoryError("");
    setMutating(true);
    try {
      await write();
      close?.();
      setConfirmDeleteId(null);
      resetPreview();
      await reloadMemory();
      onMemoryChanged();
    } catch (error) {
      setMemoryError(String(error));
    } finally {
      setMutating(false);
    }
  }

  async function loadPrimaryCandidates() {
    if (!botIpc.available()) return;
    setLoadingCandidates(true);
    setSeedError("");
    try {
      setCandidates(await botIpc.listPrimarySeedSources());
    } catch (error) {
      setCandidates([]);
      setSeedError(String(error));
    } finally {
      setLoadingCandidates(false);
    }
  }

  useEffect(() => {
    void reloadMemory();
  }, []);

  useEffect(() => {
    if (subView === "seed" && candidates.length === 0) {
      void loadPrimaryCandidates();
    }
  }, [subView, candidates.length]);

  const contacts = useMemo(
    () => filterContactMemories(Object.values(memory.contacts), search),
    [memory.contacts, search],
  );
  const topics = useMemo(
    () => filterTopicMemories(Object.values(memory.topics), search),
    [memory.topics, search],
  );
  const filteredCandidates = useMemo(() => {
    const q = normalizeFold(seedFilter);
    if (!q) return candidates;
    return candidates.filter(
      (c) => normalizeFold([c.title, c.alias, c.threadId].join(" ")).includes(q),
    );
  }, [candidates, seedFilter]);

  const match = destinations && matchedMemory(Object.keys(memory.contacts), Object.keys(memory.topics), destinations);
  const contactPage = useBotPage(contacts, search);
  const topicPage = useBotPage(topics, search);
  const sourcePage = useBotPage(filteredCandidates, seedFilter);

  const reviewedRows = useMemo(() => preview ? [...preview.topics, ...preview.contacts] : [], [preview]);
  const previewPage = useBotPage(reviewedRows, preview?.token ?? "");

  function resetPreview() {
    setPreview(null);
    setSeedError("");
    setSeedResult(null);
  }

  async function runSeed() {
    setSeeding(true);
    setSeedResult(null);
    setSeedError("");
    try {
      if (!preview) {
        const proposed = await botIpc.previewSeed(profileKey, {
          importContactDirectory: importDir,
          styleThreadIds: Array.from(styleIds),
          topicThreadIds: Array.from(topicIds),
        });
        if (!proposed.contacts.length && !proposed.topics.length) {
          setSeedError("Không có dữ liệu mới để nạp từ những mục đã chọn.");
          return;
        }
        setPreview(proposed);
        return;
      }
      const res = await botIpc.seedFromPrimary(preview.token);
      setPreview(null);
      setSeedResult(res);
      setImportDir(false);
      setStyleIds(new Set());
      setTopicIds(new Set());
      await reloadMemory();
      onMemoryChanged();
    } catch (error) {
      setPreview(null);
      setSeedError(String(error));
    } finally {
      setSeeding(false);
    }
  }

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    resetPreview();
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      {memoryError && (
        <p role="alert" className="text-xs" style={{ color: "var(--danger-text)" }}>
          {memoryError}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5 text-xs">
          {[
            { id: "contacts", label: `Hồ sơ phong cách (${Object.keys(memory.contacts).length})`, icon: User },
            { id: "topics", label: `Trí nhớ chủ đề (${Object.keys(memory.topics).length})`, icon: BookOpen },
            { id: "seed", label: "Nạp dữ liệu từ nick chính", icon: Download },
          ].map((item) => {
            const Icon = item.icon;
            const active = subView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`bot-memory-sub-${item.id}`}
                onClick={() => setSubView(item.id as "contacts" | "topics" | "seed")}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-semibold transition"
                style={
                  active
                    ? { background: "var(--accent)", color: "var(--text-on-accent)" }
                    : { background: "var(--bg-surface)", color: "var(--text-secondary)", border }
                }
              >
                <Icon size={13} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {subView !== "seed" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 opacity-60" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
                placeholder="Tìm trong trí nhớ Bot..."
                className="w-full rounded-xl py-1.5 pl-8 pr-3 text-xs outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </div>
            <button
              type="button"
              data-testid={`bot-memory-add-${subView}`}
              disabled={!profileKey || mutating}
              onClick={() => setCreatingKind((prev) => (prev === subView ? null : subView))}
              className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold transition disabled:opacity-45"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
            >
              <Plus size={13} />
              <span>{subView === "contacts" ? "Thêm hồ sơ" : "Thêm chủ đề"}</span>
            </button>
          </div>
        )}
      </div>

      {creatingKind && subView === creatingKind && (
        <BotMemoryCreateForm
          kind={creatingKind}
          threads={destinations ?? []}
          busy={mutating}
          onClose={() => setCreatingKind(null)}
          onCreateContact={(profile) =>
            saveEdit(() => botIpc.upsertContactMemory(profileKey, profile, "create"), () => setCreatingKind(null))
          }
          onCreateTopic={(topic) =>
            saveEdit(() => botIpc.upsertTopicMemory(profileKey, topic, "create"), () => setCreatingKind(null))
          }
        />
      )}

      <div className="rounded-xl p-3 text-xs" style={{ background: "var(--bg-sidebar)" }}>
        {match ? (
          <>Khớp theo mã ở tài khoản Bot · {match.contacts}/{Object.keys(memory.contacts).length} hồ sơ có hội thoại riêng · {match.topics}/{Object.keys(memory.topics).length} chủ đề có hội thoại tương ứng.</>
        ) : "Chưa đối chiếu được hội thoại của tài khoản Bot."}
        <p className="mt-1" style={{ color: "var(--text-secondary)" }}>
          Người chỉ xuất hiện trong nhóm có thể chưa có hội thoại riêng. Bot không tự ghép theo tên.
        </p>
      </div>
      {subView === "contacts" && contactPage.controls}
      {subView === "topics" && topicPage.controls}

      {/* Subview 1: Contact Style Profiles */}
      {subView === "contacts" && (
        <div className="space-y-2">
          {contacts.length === 0 ? (
            <div className="rounded-2xl p-8 text-center text-xs" style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}>
              {search.trim() ? (
                "Không tìm thấy hồ sơ phong cách nào khớp với từ khóa tìm kiếm."
              ) : (
                <>Chưa có hồ sơ phong cách nào. Bot sẽ tự học dần khi nhắn tin, hoặc bạn bấm tab <strong>Nạp dữ liệu từ nick chính</strong> để cung cấp ngay danh bạ và phong cách giao tiếp!</>
              )}
            </div>
          ) : (
            contactPage.items.map((c) => {
              const isEditing = editingContact?.senderId === c.senderId;
              const delKey = `c:${c.senderId}`;
              return (
                <div key={c.senderId} className="rounded-xl p-3 text-xs" style={{ background: "var(--bg-surface)", border }}>
                  {isEditing ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          value={editingContact.alias}
                          onChange={(e) => setEditingContact({ ...editingContact, alias: e.currentTarget.value })}
                          placeholder="Tên gợi nhớ..."
                          className="rounded-lg px-2.5 py-1.5 outline-none"
                          style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                        />
                        <input
                          value={editingContact.addressingStyle}
                          onChange={(e) => setEditingContact({ ...editingContact, addressingStyle: e.currentTarget.value })}
                          placeholder="Xưng hô (VD: Anh / Em)"
                          className="rounded-lg px-2.5 py-1.5 outline-none"
                          style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                        />
                      </div>
                      <input
                        value={editingContact.tone}
                        onChange={(e) => setEditingContact({ ...editingContact, tone: e.currentTarget.value })}
                        placeholder="Phong cách giao tiếp..."
                        className="w-full rounded-lg px-2.5 py-1.5 outline-none"
                        style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                      />
                      <input
                        value={editingContact.interests}
                        onChange={(e) => setEditingContact({ ...editingContact, interests: e.currentTarget.value })}
                        placeholder="Mối quan tâm / chủ đề hay trao đổi..."
                        className="w-full rounded-lg px-2.5 py-1.5 outline-none"
                        style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                      />
                      <input
                        value={editingContact.notes}
                        onChange={(e) => setEditingContact({ ...editingContact, notes: e.currentTarget.value })}
                        placeholder="Ghi chú thêm..."
                        className="w-full rounded-lg px-2.5 py-1.5 outline-none"
                        style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                      />
                      <div className="flex justify-end gap-2">
                        <button type="button" disabled={mutating} onClick={() => setEditingContact(null)} className="rounded-lg px-3 py-1 disabled:opacity-45">Hủy</button>
                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => void saveEdit(() => botIpc.upsertContactMemory(profileKey, editingContact, "edit"), () => setEditingContact(null))}
                          className="rounded-lg px-3 py-1 font-semibold disabled:opacity-45"
                          style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                        >
                          Lưu
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                            {c.alias || c.displayName || c.senderId}
                          </span>
                          {c.alias && c.displayName && c.alias !== c.displayName && (
                            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                              ({c.displayName})
                            </span>
                          )}
                          {c.addressingStyle && (
                            <span className="rounded-full px-2 py-0.5 text-[10px]" style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}>
                              {c.addressingStyle}
                            </span>
                          )}
                          <span className="rounded-full px-2 py-0.5 text-[10px]" style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}>
                            {c.source === "seeded_primary" ? "Nạp từ nick chính" : c.source === "learned" ? "Bot tự học" : "Thủ công"}
                          </span>
                        </div>
                        {c.tone && <p style={{ color: "var(--text-secondary)" }}>Phong cách: {c.tone}</p>}
                        {c.interests && <p style={{ color: "var(--text-secondary)" }}>Quan tâm: {c.interests}</p>}
                        {c.notes && <p style={{ color: "var(--text-secondary)" }}>Ghi chú: {c.notes}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button type="button" disabled={mutating} onClick={() => setEditingContact(c)} className="hover-menu rounded-lg px-2 py-1 disabled:opacity-45" style={{ color: "var(--accent)" }}>
                          Sửa
                        </button>
                        {confirmDeleteId === delKey ? (
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void saveEdit(() => botIpc.deleteContactMemory(profileKey, c.senderId))}
                            className="rounded-lg px-2 py-1 font-semibold disabled:opacity-45"
                            style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                          >
                            Xác nhận xóa
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={mutating}
                            aria-label={`Xóa hồ sơ ${c.alias || c.displayName || c.senderId}`}
                            title="Xóa hồ sơ"
                            onClick={() => setConfirmDeleteId(delKey)}
                            className="hover-menu rounded-lg p-1.5 disabled:opacity-45"
                            style={{ color: "var(--danger-text)" }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
          {contactPage.controls}
        </div>
      )}

      {/* Subview 2: Thread-Isolated Topic Memories */}
      {subView === "topics" && (
        <div className="space-y-2">
          {topics.length === 0 ? (
            <div className="rounded-2xl p-8 text-center text-xs" style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}>
              {search.trim()
                ? "Không tìm thấy trí nhớ chủ đề nào khớp với từ khóa tìm kiếm."
                : "Chưa có trí nhớ chủ đề nào. Mỗi chủ đề được khóa chặt theo từng hội thoại (mã hội thoại), không bao giờ rò rỉ chéo nhóm."}
            </div>
          ) : (
            topicPage.items.map((tp) => {
              const isEditing = editingTopic?.threadId === tp.threadId;
              const delKey = `t:${tp.threadId}`;
              return (
                <div key={tp.threadId} className="rounded-xl p-3 text-xs" style={{ background: "var(--bg-surface)", border }}>
                  {isEditing ? (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={editingTopic.summary}
                        onChange={(e) => setEditingTopic({ ...editingTopic, summary: e.currentTarget.value })}
                        placeholder="Bối cảnh & chủ đề chính..."
                        className="w-full rounded-lg px-2.5 py-1.5 outline-none"
                        style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                      />
                      <input
                        value={editingTopic.openItems}
                        onChange={(e) => setEditingTopic({ ...editingTopic, openItems: e.currentTarget.value })}
                        placeholder="Các việc đang theo dõi..."
                        className="w-full rounded-lg px-2.5 py-1.5 outline-none"
                        style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                      />
                      <input
                        value={editingTopic.facts}
                        onChange={(e) => setEditingTopic({ ...editingTopic, facts: e.currentTarget.value })}
                        placeholder="Thông tin cố định của hội thoại..."
                        className="w-full rounded-lg px-2.5 py-1.5 outline-none"
                        style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                      />
                      <div className="flex justify-end gap-2">
                        <button type="button" disabled={mutating} onClick={() => setEditingTopic(null)} className="rounded-lg px-3 py-1 disabled:opacity-45">Hủy</button>
                        <button
                          type="button"
                          disabled={mutating}
                          onClick={() => void saveEdit(() => botIpc.upsertTopicMemory(profileKey, editingTopic, "edit"), () => setEditingTopic(null))}
                          className="rounded-lg px-3 py-1 font-semibold disabled:opacity-45"
                          style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                        >
                          Lưu
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
                          {tp.threadTitle || tp.threadId}
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                          {tp.summary}
                        </p>
                        {tp.openItems && (
                          <p style={{ color: "var(--accent)" }}>Đang theo dõi: {tp.openItems}</p>
                        )}
                        {tp.facts && (
                          <p style={{ color: "var(--text-secondary)" }}>Thông tin lưu ý: {tp.facts}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button type="button" disabled={mutating} onClick={() => setEditingTopic(tp)} className="hover-menu rounded-lg px-2 py-1 disabled:opacity-45" style={{ color: "var(--accent)" }}>
                          Sửa
                        </button>
                        {confirmDeleteId === delKey ? (
                          <button
                            type="button"
                            disabled={mutating}
                            onClick={() => void saveEdit(() => botIpc.deleteTopicMemory(profileKey, tp.threadId))}
                            className="rounded-lg px-2 py-1 font-semibold disabled:opacity-45"
                            style={{ background: "var(--danger-bg)", color: "var(--danger-text)" }}
                          >
                            Xác nhận xóa
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={mutating}
                            aria-label={`Xóa chủ đề ${tp.threadTitle || tp.threadId}`}
                            title="Xóa chủ đề"
                            onClick={() => setConfirmDeleteId(delKey)}
                            className="hover-menu rounded-lg p-1.5 disabled:opacity-45"
                            style={{ color: "var(--danger-text)" }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
          {topicPage.controls}
        </div>
      )}

      {/* Subview 3: Selective Seeding from Primary Account */}
      {subView === "seed" && (
        <div className="rounded-2xl p-4 space-y-4 text-xs" style={{ background: "var(--bg-surface)", border }}>
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              <Database size={15} style={{ color: "var(--accent)" }} />
              Cung cấp dữ liệu chọn lọc từ tài khoản chính cho tài khoản Bot
            </h3>
            <p className="mt-1 leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              Mỗi chủ đề có thể chứa trích đoạn của tối đa 8 tin nhắn gần nhất, gồm cả tên người gửi. Bot có thể đưa thông tin đã nạp vào yêu cầu gửi tới AI. Hãy kiểm tra trước khi xác nhận.
            </p>
          </div>

          <label className="flex items-center gap-2.5 rounded-xl p-3" style={{ background: "var(--bg-sidebar)", border }}>
            <input
              type="checkbox"
              data-testid="bot-seed-directory-chk"
              checked={importDir}
              disabled={seeding}
              onChange={(e) => { resetPreview(); setImportDir(e.currentTarget.checked); }}
            />
            <div>
              <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
                Nạp danh bạ & tên gợi nhớ (chỉ tên + biệt danh, không đọc nội dung tin nhắn riêng)
              </div>
              <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                Chỉ dùng khi mã liên hệ khớp trên tài khoản Bot.
              </div>
            </div>
          </label>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                Chọn hội thoại để học phong cách giao tiếp ({styleIds.size}) hoặc nạp bối cảnh chủ đề ({topicIds.size})
              </span>
              <input
                type="search"
                value={seedFilter}
                onChange={(e) => setSeedFilter(e.currentTarget.value)}
                placeholder="Lọc tên người / nhóm..."
                className="w-56 rounded-xl px-3 py-1.5 outline-none"
                style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
              />
            </div>

            {sourcePage.controls}
            <div key={sourcePage.page} className="max-h-64 space-y-1 overflow-y-auto pr-1">
              {loadingCandidates ? (
                <p className="py-4 text-center" style={{ color: "var(--text-secondary)" }}>
                  Đang tải danh sách hội thoại từ tài khoản chính...
                </p>
              ) : filteredCandidates.length === 0 ? (
                <p className="py-4 text-center" style={{ color: "var(--text-secondary)" }}>
                  Không có hội thoại phù hợp.
                </p>
              ) : (
                sourcePage.items.map((c) => (
                <div
                  key={c.threadId}
                  className="flex items-center justify-between gap-3 rounded-xl px-3 py-2"
                  style={{ background: "var(--bg-sidebar)", border }}
                >
                  <div className="min-w-0 flex-1 truncate">
                    <span className="font-medium" style={{ color: "var(--text-primary)" }}>
                      {c.alias || c.title}
                    </span>
                    <span className="ml-1.5 text-[10px] opacity-65">
                      ({c.kind === "group" ? "Nhóm" : "Cá nhân"})
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-[11px]">
                    <label className="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        disabled={seeding}
                        checked={styleIds.has(c.threadId)}
                        onChange={() => toggleSet(setStyleIds, c.threadId)}
                      />
                      <span>Học phong cách</span>
                    </label>
                    <label className="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        disabled={seeding}
                        checked={topicIds.has(c.threadId)}
                        onChange={() => toggleSet(setTopicIds, c.threadId)}
                      />
                      <span>Nạp chủ đề</span>
                    </label>
                  </div>
                </div>
              )))}
            </div>
          </div>

          {seedError && (
            <p role="alert" style={{ color: "var(--danger-text)" }}>
              {seedError}
            </p>
          )}
          {preview && (
            <div className="space-y-2 rounded-xl p-3" style={{ background: "var(--bg-sidebar)", border }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong>Xem trước thay đổi · {preview.contacts.length} hồ sơ · {preview.topics.length} chủ đề</strong>
                <button type="button" disabled={seeding} onClick={resetPreview} className="hover-menu rounded px-2 py-1">
                  Hủy xem trước
                </button>
              </div>
              {preview.contacts.length === 0 && preview.topics.length === 0 ? (
                <p style={{ color: "var(--text-secondary)" }}>
                  Không có thay đổi mới nào so với trí nhớ hiện có của tài khoản Bot.
                </p>
              ) : (
                <>
                  <p style={{ color: "var(--text-secondary)" }}>
                    Các mục gắn nhãn <strong>Ghi đè</strong> sẽ cập nhật bản ghi trùng mã hiện có. Hãy kiểm tra trước khi xác nhận.
                  </p>
                  {previewPage.controls}
                  <ul key={previewPage.page} className="max-h-56 space-y-2 overflow-y-auto break-words">
                    {previewPage.items.map((row) =>
                      "threadId" in row ? (
                        <li key={"t" + row.threadId}>
                          <span
                            className="mr-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={
                              memory.topics[row.threadId]
                                ? { background: "rgba(245,158,11,0.16)", color: "#fbbf24" }
                                : { background: "rgba(34,197,94,0.16)", color: "#4ade80" }
                            }
                          >
                            {memory.topics[row.threadId] ? "Ghi đè" : "Mới"}
                          </span>
                          <strong>{row.threadTitle || row.threadId}</strong>
                          <p className="whitespace-pre-wrap" style={{ color: "var(--text-secondary)" }}>
                            {row.summary}
                          </p>
                        </li>
                      ) : (
                        <li key={"c" + row.senderId}>
                          <span
                            className="mr-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                            style={
                              memory.contacts[row.senderId]
                                ? { background: "rgba(245,158,11,0.16)", color: "#fbbf24" }
                                : { background: "rgba(34,197,94,0.16)", color: "#4ade80" }
                            }
                          >
                            {memory.contacts[row.senderId] ? "Ghi đè" : "Mới"}
                          </span>
                          <strong>{row.displayName || row.senderId}</strong>{" "}
                          <span style={{ color: "var(--text-secondary)" }}>
                            {[row.alias, row.addressingStyle, row.tone].filter(Boolean).join(" · ")}
                          </span>
                        </li>
                      ),
                    )}
                  </ul>
                </>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {seedResult ? (
              <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "#22c55e" }}>
                <Check size={14} />
                Đã nạp: {seedResult.contactsImported} liên hệ · {seedResult.stylesLearned} phong cách · {seedResult.topicsSeeded} chủ đề!
              </span>
            ) : (
              <span style={{ color: "var(--text-secondary)" }}>
                Mọi mục sau khi nạp đều có thể xem, sửa hoặc xóa bất kỳ lúc nào.
              </span>
            )}
            <button
              type="button"
              data-testid="bot-seed-run-btn"
              disabled={!profileKey || seeding || (!importDir && styleIds.size === 0 && topicIds.size === 0)}
              onClick={() => void runSeed()}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 font-semibold transition disabled:opacity-45"
              style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
            >
              {seeding ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span>{preview ? "Xác nhận nạp" : "Xem trước dữ liệu"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
