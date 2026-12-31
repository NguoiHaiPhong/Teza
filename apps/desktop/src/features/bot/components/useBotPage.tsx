import { useState } from "react";
import { pageWindow } from "../domain/botHelpers";

export function useBotPage<T>(rows: readonly T[], search: string) {
  const [cursor, setCursor] = useState({ search, page: 0 });
  const { items, page, pages } = pageWindow(rows, cursor.search === search ? cursor.page : 0);
  const go = (next: number) => setCursor({ search, page: next });
  const controls = pages > 1 && (
    <div className="flex items-center justify-end gap-2 py-1 text-xs">
      <button type="button" className="hover-menu rounded px-2 py-1 disabled:opacity-40"
        disabled={page === 0} onClick={() => go(page - 1)}>Trang trước</button>
      <span aria-live="polite">{page + 1} / {pages} · {rows.length} mục</span>
      <button type="button" className="hover-menu rounded px-2 py-1 disabled:opacity-40"
        disabled={page + 1 >= pages} onClick={() => go(page + 1)}>Trang sau</button>
    </div>
  );
  return { items, controls, page };
}
