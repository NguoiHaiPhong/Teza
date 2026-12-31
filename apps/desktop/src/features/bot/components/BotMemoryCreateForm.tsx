import { useState } from "react";
import { Plus, X } from "lucide-react";
import type {
  BotContactProfile,
  BotProfileThreadOption,
  BotTopicMemory,
} from "../../../infrastructure/ipc/bot";

export function BotMemoryCreateForm({
  kind,
  threads,
  busy,
  onCreateContact,
  onCreateTopic,
  onClose,
}: {
  kind: "contacts" | "topics";
  threads: readonly BotProfileThreadOption[];
  busy: boolean;
  onCreateContact: (profile: BotContactProfile) => Promise<void>;
  onCreateTopic: (topic: BotTopicMemory) => Promise<void>;
  onClose: () => void;
}) {
  const [targetId, setTargetId] = useState("");
  const [name, setName] = useState("");
  const [alias, setAlias] = useState("");
  const [addressing, setAddressing] = useState("");
  const [tone, setTone] = useState("");
  const [interests, setInterests] = useState("");
  const [notes, setNotes] = useState("");
  const [summary, setSummary] = useState("");
  const [openItems, setOpenItems] = useState("");
  const [facts, setFacts] = useState("");

  const border = "1px solid var(--border-subtle)";
  const pickOptions = kind === "contacts" ? threads.filter((t) => t.kind === "direct") : threads;

  async function handleSubmit() {
    const cleanId = targetId.trim();
    if (!cleanId) return;
    if (kind === "contacts") {
      await onCreateContact({
        senderId: cleanId,
        displayName: name.trim() || alias.trim() || cleanId,
        alias: alias.trim(),
        addressingStyle: addressing.trim(),
        tone: tone.trim(),
        interests: interests.trim(),
        notes: notes.trim(),
        source: "manual",
        messageCount: 0,
        updatedTs: Date.now(),
      });
    } else {
      await onCreateTopic({
        threadId: cleanId,
        threadTitle: name.trim() || cleanId,
        summary: summary.trim(),
        openItems: openItems.trim(),
        facts: facts.trim(),
        source: "manual",
        messageCount: 0,
        updatedTs: Date.now(),
      });
    }
  }

  return (
    <div
      data-testid={`bot-memory-create-${kind}`}
      className="space-y-2.5 rounded-2xl p-3.5 text-xs"
      style={{ background: "var(--bg-surface)", border: "1px solid var(--accent)" }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
          {kind === "contacts"
            ? "Thêm hồ sơ khách / liên hệ thủ công"
            : "Thêm trí nhớ chủ đề hội thoại thủ công"}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="hover-menu rounded-lg p-1"
          style={{ color: "var(--text-secondary)" }}
          aria-label="Đóng biểu mẫu thêm mới"
        >
          <X size={14} />
        </button>
      </div>

      {pickOptions.length > 0 && (
        <select
          value={pickOptions.some((t) => t.id === targetId) ? targetId : ""}
          onChange={(e) => {
            const id = e.currentTarget.value;
            const found = pickOptions.find((t) => t.id === id);
            if (found) {
              setTargetId(found.id);
              setName(found.title);
            }
          }}
          className="w-full rounded-lg px-2.5 py-1.5 outline-none"
          style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
        >
          <option value="">— Chọn nhanh từ hội thoại của tài khoản Bot (tùy chọn) —</option>
          {pickOptions.slice(0, 120).map((th) => (
            <option key={th.id} value={th.id}>
              {th.title} ({th.kind === "group" ? "Nhóm" : "Cá nhân"})
            </option>
          ))}
        </select>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <input
          type="text"
          value={targetId}
          onChange={(e) => setTargetId(e.currentTarget.value)}
          placeholder={kind === "contacts" ? "Mã người dùng (UID / senderId) *" : "Mã hội thoại (threadId) *"}
          className="rounded-lg px-2.5 py-1.5 outline-none"
          style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
        />
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          placeholder={kind === "contacts" ? "Tên hiển thị (VD: Anh Hùng)" : "Tên nhóm / hội thoại"}
          className="rounded-lg px-2.5 py-1.5 outline-none"
          style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
        />
      </div>

      {kind === "contacts" ? (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={alias}
              onChange={(e) => setAlias(e.currentTarget.value)}
              placeholder="Tên gợi nhớ / chức danh (VD: Khách VIP)"
              className="rounded-lg px-2.5 py-1.5 outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
            <input
              type="text"
              value={addressing}
              onChange={(e) => setAddressing(e.currentTarget.value)}
              placeholder="Cách xưng hô (VD: Anh / Em)"
              className="rounded-lg px-2.5 py-1.5 outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={tone}
              onChange={(e) => setTone(e.currentTarget.value)}
              placeholder="Phong cách giao tiếp (VD: Thân thiện, ngắn gọn)"
              className="rounded-lg px-2.5 py-1.5 outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
            <input
              type="text"
              value={interests}
              onChange={(e) => setInterests(e.currentTarget.value)}
              placeholder="Mối quan tâm / sản phẩm hay hỏi..."
              className="rounded-lg px-2.5 py-1.5 outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </div>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.currentTarget.value)}
            placeholder="Ghi chú dặn trước cho Bot về người này..."
            className="w-full rounded-lg px-2.5 py-1.5 outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
        </>
      ) : (
        <>
          <textarea
            rows={2}
            value={summary}
            onChange={(e) => setSummary(e.currentTarget.value)}
            placeholder="Bối cảnh & chủ đề chính của hội thoại này *"
            className="w-full rounded-lg px-2.5 py-1.5 outline-none"
            style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={openItems}
              onChange={(e) => setOpenItems(e.currentTarget.value)}
              placeholder="Việc đang theo dõi (nếu có)..."
              className="rounded-lg px-2.5 py-1.5 outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
            <input
              type="text"
              value={facts}
              onChange={(e) => setFacts(e.currentTarget.value)}
              placeholder="Quy định / thông tin cố định của nhóm..."
              className="rounded-lg px-2.5 py-1.5 outline-none"
              style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
            />
          </div>
        </>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className="rounded-lg px-3 py-1.5 disabled:opacity-45"
        >
          Hủy
        </button>
        <button
          type="button"
          data-testid={`bot-memory-create-submit-${kind}`}
          disabled={busy || !targetId.trim() || (kind === "topics" && !summary.trim())}
          onClick={() => void handleSubmit()}
          className="inline-flex items-center gap-1 rounded-lg px-3.5 py-1.5 font-semibold disabled:opacity-45"
          style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
        >
          <Plus size={13} /> Lưu vào trí nhớ
        </button>
      </div>
    </div>
  );
}
