import { useEffect, useState } from "react";
import { pageWindow } from "../domain/botHelpers";

export function useBotPage<T>(rows: readonly T[], search: string) {
  const [pageIndex, setPageIndex] = useState(0);
  useEffect(() => {
    setPageIndex(0);
  }, [search]);
  const { items, page, pages } = pageWindow(rows, pageIndex);
  const go = (next: number) => setPageIndex(next);
  const controls = pages > 1 && (
    <div className="flex items-center justify-end gap-2 py-1 text-xs">
      <button
        type="button"
        className="hover-menu rounded px-2 py-1 disabled:opacity-40"
        disabled={page === 0}
        onClick={() => go(page - 1)}
      >
        Trang trước
      </button>
      <span aria-live="polite">
        {page + 1} / {pages} · {rows.length} mục
      </span>
      <button
        type="button"
        className="hover-menu rounded px-2 py-1 disabled:opacity-40"
        disabled={page + 1 >= pages}
        onClick={() => go(page + 1)}
      >
        Trang sau
      </button>
    </div>
  );
  return { items, controls, page };
}
