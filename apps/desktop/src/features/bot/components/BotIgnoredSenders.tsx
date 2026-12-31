import { useEffect, useState } from "react";
import { botIpc, type BotProfileThreadOption } from "../../../infrastructure/ipc/bot";
import { MAX_IGNORED_SENDERS, senderChoices } from "../domain/botHelpers";

export function BotIgnoredSenders({ profileKey, ids, locked, onChange }: {
  profileKey: string;
  ids: string[];
  locked: boolean;
  onChange: (ids: string[]) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [threads, setThreads] = useState<BotProfileThreadOption[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || !profileKey) return;
    let active = true;
    setState("loading");
    void botIpc.listProfileThreads(profileKey).then(rows => {
      if (!active) return;
      setThreads(rows);
      setState("ready");
    }).catch(() => {
      if (active) setState("error");
    });
    return () => { active = false; };
  }, [profileKey, open, attempt]);

  if (!profileKey) return null;
  const options = state === "ready" ? senderChoices(threads, ids, search) : [];
  const full = ids.length >= MAX_IGNORED_SENDERS;
  const names = new Map(threads.filter(t => t.kind === "direct").map(t => [t.id, t.title]));
  return (
    <section className="space-y-2 border-t pt-3 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
      <button
        type="button" aria-expanded={open} data-testid="bot-ignore-toggle"
        className="flex w-full justify-between gap-2 font-semibold"
        onClick={() => { setOpen(!open); setSearch(""); setState("loading"); }}
      >
        <span>Bỏ qua người gửi ({ids.length})</span>
        <span style={{ color: "var(--accent)" }}>{open ? "Thu gọn" : "Quản lý"}</span>
      </button>
      {open && (
        <>
          <p style={{ color: "var(--text-secondary)" }}>
            Bot không trả lời trực tiếp những người này trong chat riêng và nhóm.
            Tin nhắn và trích dẫn của họ vẫn có thể làm ngữ cảnh khi Bot trả lời người khác.
          </p>
          {state === "loading" && <p role="status">Đang tải danh sách…</p>}
          {state === "error" && (
            <p role="alert">Không tải được danh sách.{" "}
              <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>Thử lại</button>
            </p>
          )}
          {full ? <p>Đã đủ {MAX_IGNORED_SENDERS} người. Hãy gỡ một người để thêm người khác.</p> : (
            <input aria-label="Tìm người để bỏ qua" type="search" value={search}
              autoComplete="off" maxLength={128} placeholder="Tìm theo tên hoặc nhập UID Zalo"
              className="w-full rounded-lg px-3 py-2" style={{ background: "var(--bg-sidebar)" }}
              disabled={locked || state !== "ready"} onChange={e => setSearch(e.currentTarget.value)}
            />
          )}
          {state === "ready" && search.trim() && !full && options.length === 0 && (
            <p role="status">Không có người phù hợp để thêm.</p>
          )}
          {options.length > 0 && <ul className="max-h-40 space-y-1 overflow-y-auto">
            {options.map(row => (
              <li key={row.id}>
                <button type="button" disabled={locked} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 hover-menu"
                  onClick={async () => { if (await onChange([...ids, row.id])) setSearch(""); }}>
                  <span className="truncate">{row.title}</span>
                  <span>{row.id}</span>
                  <span className="ml-auto shrink-0 font-semibold" style={{ color: "var(--accent)" }}>Bỏ qua</span>
                </button>
              </li>
            ))}
          </ul>}
          {ids.length > 0 && <ul aria-label="Người đang được bỏ qua" className="max-h-48 space-y-1 overflow-y-auto">
            {ids.map(id => (
              <li key={id} className="flex items-center gap-2 px-2 py-1.5">
                {names.get(id) && <span className="truncate">{names.get(id)}</span>}
                <span className="truncate">{id}</span>
                <button type="button" disabled={locked} className="ml-auto shrink-0 font-semibold underline"
                  onClick={() => void onChange(ids.filter(value => value !== id))}>Gỡ</button>
              </li>
            ))}
          </ul>}
        </>
      )}
    </section>
  );
}
