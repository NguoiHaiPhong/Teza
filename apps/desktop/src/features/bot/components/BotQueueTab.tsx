import { useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Loader2, MessageSquare, SendHorizontal, X } from "lucide-react";
import type {
  BotActivityEntry,
  BotHandoffAlert,
  BotPendingDraft,
} from "../../../infrastructure/ipc/bot";
import { botActionMeta } from "../domain/botHelpers";

export function BotQueueTab({
  owner,
  profileKey,
  canApprove,
  drafts,
  handoffs,
  activity,
  onOpenThread,
  onApproveDraft,
  onDismissDraft,
  onResolveHandoff,
}: {
  owner: string;
  profileKey: string;
  canApprove: boolean;
  drafts: BotPendingDraft[];
  handoffs: BotHandoffAlert[];
  activity: BotActivityEntry[];
  onOpenThread?: (profileKey: string, threadId: string) => void;
  onApproveDraft: (draftId: string, editedText: string) => Promise<void>;
  onDismissDraft: (draftId: string) => Promise<void>;
  onResolveHandoff: (handoffId: string) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const border = "1px solid var(--border-subtle)";
  const openHandoffs = handoffs.filter((h) => !h.resolved);

  async function runAction(id: string, task: () => Promise<void>) {
    setError("");
    setBusyId(id);
    try {
      await task();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      {error && (
        <div
          role="alert"
          className="rounded-xl px-4 py-2.5 text-xs"
          style={{
            background: "var(--danger-bg)",
            color: "var(--danger-text)",
            border: "1px solid rgba(239,68,68,0.3)",
          }}
        >
          {error}
        </div>
      )}

      {!canApprove && drafts.length > 0 && (
        <div
          className="rounded-xl px-4 py-2.5 text-xs"
          style={{
            background: "rgba(245,158,11,0.12)",
            color: "#fbbf24",
            border: "1px solid rgba(245,158,11,0.3)",
          }}
        >
          Đã khóa gửi. Hãy kiểm tra trạng thái bật Bot và kết nối của tài khoản trước khi duyệt.
        </div>
      )}

      {/* Handoff alerts (Human Escalation) */}
      {openHandoffs.length > 0 && (
        <div className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "#fb923c" }}>
            <AlertTriangle size={14} />
            Cần chủ nhân xử lý trực tiếp ({openHandoffs.length})
          </h3>
          {openHandoffs.map((h) => (
            <div
              key={h.id}
              className="flex items-start justify-between gap-3 rounded-2xl p-3.5 text-xs"
              style={{
                background: "rgba(249,115,22,0.1)",
                border: "1px solid rgba(249,115,22,0.35)",
              }}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold" style={{ color: "var(--text-primary)" }}>
                  {h.threadTitle} · {h.senderName}
                </div>
                <div className="font-medium" style={{ color: "#fb923c" }}>{h.reason}</div>
                <p style={{ color: "var(--text-secondary)" }}>{h.summary}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenThread && profileKey && (
                  <button
                    type="button"
                    onClick={() => onOpenThread(profileKey, h.threadId)}
                    className="hover-menu inline-flex items-center gap-1 rounded-xl px-3 py-1.5 font-semibold"
                    style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}
                  >
                    <MessageSquare size={13} /> Mở hội thoại
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyId === h.id}
                  onClick={() => void runAction(h.id, () => onResolveHandoff(h.id))}
                  className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 font-semibold disabled:opacity-45"
                  style={{ background: "var(--bg-surface)", color: "var(--text-primary)", border }}
                >
                  <CheckCircle2 size={13} /> Đã xử lý
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Co-pilot pending approval queue */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
          Nháp chờ duyệt gửi ({drafts.length})
        </h3>
        {drafts.length === 0 ? (
          <div className="rounded-2xl p-6 text-center text-xs" style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}>
            Chưa có bản nháp nào đang chờ duyệt. Khi hội thoại ở chế độ <strong>Chờ duyệt</strong>, Bot sẽ soạn sẵn tại đây để bạn sửa hoặc bấm Gửi 1 chạm.
          </div>
        ) : (
          drafts.map((d) => {
            const text = edits[d.id] ?? d.replyText;
            const isSending = sendingId === d.id;
            const isDismissing = busyId === d.id;
            return (
              <div key={d.id} className="space-y-2.5 rounded-2xl p-4 text-xs" style={{ background: "var(--bg-surface)", border }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                      {owner} → {d.threadTitle}
                    </span>
                    <span className="mx-1.5 opacity-60">·</span>
                    <span style={{ color: "var(--text-secondary)" }}>{d.senderName}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10.5px]">
                    <span className="rounded-full px-2 py-0.5 font-medium" style={{ background: "var(--accent-soft)", color: "var(--control-active-text)" }}>
                      {d.roleName}
                    </span>
                    {d.usedWebSearch && <span className="rounded-full px-2 py-0.5 bg-emerald-500/15 text-emerald-400">Web</span>}
                    {d.usedKnowledge && <span className="rounded-full px-2 py-0.5 bg-purple-500/15 text-purple-400">Tài liệu</span>}
                    {d.usedOcr && <span className="rounded-full px-2 py-0.5 bg-sky-500/15 text-sky-400">OCR ảnh</span>}
                  </div>
                </div>
                <div className="rounded-xl px-3 py-2 text-[11px]" style={{ background: "var(--bg-sidebar)", color: "var(--text-secondary)" }}>
                  Tin đến: "{d.triggerPreview}"
                </div>
                {d.deliveryNote && (
                  <p role="status" className="font-medium" style={{ color: "var(--text-primary)" }}>
                    {d.deliveryNote} Hãy kiểm tra hội thoại trước khi gửi phần còn lại.
                  </p>
                )}
                {d.action === "react" ? (
                  <div>Thả cảm xúc {d.emoji}</div>
                ) : (
                  <textarea
                    rows={3}
                    value={text}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      setEdits((prev) => ({ ...prev, [d.id]: value }));
                    }}
                    className="w-full rounded-xl px-3 py-2 text-xs leading-relaxed outline-none"
                    style={{ background: "var(--bg-input)", color: "var(--text-primary)", border }}
                  />
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {onOpenThread ? (
                    <button
                      type="button"
                      onClick={() => onOpenThread(d.profileKey, d.threadId)}
                      className="hover-menu inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      <MessageSquare size={12} /> Mở hội thoại
                    </button>
                  ) : <span />}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isSending || isDismissing}
                      onClick={() => void runAction(d.id, () => onDismissDraft(d.id))}
                      className="hover-menu inline-flex items-center gap-1 rounded-xl px-3 py-1.5 disabled:opacity-45"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X size={13} /> Bỏ qua
                    </button>
                    <button
                      type="button"
                      disabled={!canApprove || sendingId !== null || isDismissing || (d.action !== "react" && !text.trim())}
                      onClick={async () => {
                        setError("");
                        setSendingId(d.id);
                        try {
                          await onApproveDraft(d.id, text);
                        } catch (err) {
                          setError("Chưa xác nhận gửi. Kiểm tra hội thoại trước khi thử lại. " + String(err));
                        } finally {
                          setSendingId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 font-semibold transition disabled:opacity-45"
                      style={{ background: "var(--accent)", color: "var(--text-on-accent)" }}
                    >
                      {isSending ? <Loader2 size={13} className="animate-spin" /> : <SendHorizontal size={13} />}
                      <span>Duyệt & Gửi ngay</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Recent Bot Activity Log */}
      <div className="space-y-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
          <Clock size={13} />
          Nhật ký hoạt động gần đây ({activity.length})
        </h3>
        {activity.length === 0 ? (
          <div className="rounded-2xl p-6 text-center text-xs" style={{ background: "var(--bg-surface)", color: "var(--text-secondary)", border }}>
            Chưa có hoạt động Bot nào được ghi nhận.
          </div>
        ) : (
          <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
            {activity.slice(0, 40).map((a) => {
              const meta = botActionMeta(a.action, a.status);
              const time = new Date(a.ts).toLocaleTimeString("vi-VN", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              });
              return (
                <div key={a.id} className="flex items-start justify-between gap-3 rounded-xl px-3 py-2 text-xs" style={{ background: "var(--bg-surface)", border }}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold" style={{ color: "var(--text-primary)" }}>{a.threadTitle}</span>
                      <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: "var(--bg-sidebar)", color: meta.color }}>
                        {meta.label}
                      </span>
                      <span className="text-[10.5px]" style={{ color: "var(--text-secondary)" }}>{a.roleName}</span>
                    </div>
                    {a.preview && <p className="truncate" style={{ color: "var(--text-secondary)" }}>{a.preview}</p>}
                    {a.detail && <p className="text-[11px]" style={{ color: "var(--danger-text)" }}>{a.detail}</p>}
                  </div>
                  <div className="shrink-0 text-right text-[10.5px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
                    <div>{time}</div>
                    {a.latencyMs > 0 && <div>{a.latencyMs} ms</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
