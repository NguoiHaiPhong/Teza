import { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import type { Route } from "../../domain/parallel";
import type { GifItem, StickerItem } from "../../types";
import { useI18n } from "../../i18n";
import { parallelIpc } from "../../infrastructure/ipc/parallel";

const QUICK_EMOJIS = [
  "😀", "😂", "🤣", "😊", "😍", "😘", "😎", "🤔",
  "😅", "😢", "😭", "😡", "🙏", "👍", "👏", "❤️",
  "🔥", "🎉", "💯", "👌", "🤝", "☕", "🍻", "✅",
  "🥳", "🤩", "🙌", "💪", "👀", "🤫", "🫡", "🫶",
] as const;

type Tab = "emoji" | "sticker" | "gif";

export function QuickPickerPopover({
  route,
  busy,
  onSelectEmoji,
  onSendSticker,
  onSendGif,
}: {
  route: Route;
  busy: boolean;
  onSelectEmoji: (emoji: string) => void;
  onSendSticker: (item: StickerItem) => Promise<void>;
  onSendGif: (item: GifItem) => Promise<void>;
}) {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<Tab>("emoji");
  const [query, setQuery] = useState("");
  const [stickers, setStickers] = useState<StickerItem[]>([]);
  const [gifs, setGifs] = useState<GifItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [klipy, setKlipy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [failure, setFailure] = useState<"timeout" | "config" | "load" | null>(null);

  useEffect(() => {
    if (tab === "emoji") return;
    let alive = true;
    setLoading(true);
    setFailure(null);
    const timer = window.setTimeout(() => {
      const load = async () => {
        try {
          if (tab === "sticker") {
            const items = await parallelIpc.stickers(route.key, query);
            if (alive) setStickers(items);
          } else {
            const items = klipy
              ? await parallelIpc.klipyGifs(route, query, lang === "ko" ? "kr" : lang === "en" ? "us" : "vn")
              : await parallelIpc.gifs(route.key, query);
            if (alive) setGifs(items);
          }
        } catch (err) {
          if (!alive) return;
          const code = String(err);
          setFailure(code.includes("TIMEOUT") ? "timeout" : code.includes("KLIPY_NOT_CONFIGURED") ? "config" : "load");
        } finally {
          if (alive) setLoading(false);
        }
      };
      void load();
    }, query.trim() ? 240 : 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [tab, query, route.key, route.epoch, lang, klipy, retry]);

  return (
    <div
      className="absolute bottom-11 left-0 z-30 flex w-[312px] flex-col overflow-hidden rounded-2xl shadow-2xl"
      style={{
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      <div
        className="flex items-center gap-1 p-1.5"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        {(
          [
            ["emoji", "Emoji"],
            ["sticker", "Nhãn dán"],
            ["gif", "GIF"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setKlipy(false);
              setTab(key);
              setQuery("");
            }}
            className="flex-1 rounded-xl py-1.5 text-xs font-semibold transition"
            style={
              tab === key
                ? { background: "var(--accent-soft)", color: "var(--control-active-text)" }
                : { color: "var(--text-secondary)" }
            }
          >
            {label}
          </button>
        ))}
      </div>

      {tab !== "emoji" && (
        <div className="px-2.5 pt-2">
          <div
            className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs"
            style={{
              background: "var(--bg-sidebar)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <Search size={13} style={{ color: "var(--text-secondary)" }} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder={tab === "sticker" ? "Tìm nhãn dán..." : t("searchGifPlaceholder")}
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ color: "var(--text-primary)" }}
            />
          </div>
        </div>
      )}

      {tab === "gif" && (
        <div className="flex gap-2 px-3 pt-2 text-xs">
          {(["Zalo", "KLIPY"] as const).map(source => {
            const selected = (source === "KLIPY") === klipy;
            return (
              <button
                key={source}
                type="button"
                aria-pressed={selected}
                onClick={() => setKlipy(source === "KLIPY")}
                className="rounded-lg px-2 py-1 font-semibold"
                style={selected
                  ? { background: "var(--accent-soft)", color: "var(--control-active-text)" }
                  : { color: "var(--text-secondary)" }}
              >{source}</button>
            );
          })}
        </div>
      )}

      <div className="h-[212px] overflow-y-auto p-2">
        {tab === "emoji" ? (
          <div className="grid grid-cols-8 gap-1">
            {QUICK_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => onSelectEmoji(em)}
                className="hover-menu grid h-8 w-8 place-items-center rounded-lg text-lg transition hover:scale-110"
              >
                {em}
              </button>
            ))}
          </div>
        ) : loading ? (
          <div className="grid h-full place-items-center" style={{ color: "var(--text-secondary)" }}>
            <Loader2 size={18} className="animate-spin" style={{ color: "var(--accent)" }} />
          </div>
        ) : failure ? (
          <div role="alert" className="grid h-full place-content-center gap-2 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
            <span>{failure === "timeout" ? t("parallelPickerTimeout")
              : failure === "config" ? t("parallelKlipyConfig") : t("parallelPickerFailed")}</span>
            <button type="button" className="font-semibold underline" onClick={() => setRetry(n => n + 1)}>
              {t("parallelRetry")}
            </button>
          </div>
        ) : tab === "sticker" ? (
          stickers.length === 0 ? (
            <div className="grid h-full place-items-center text-xs" style={{ color: "var(--text-secondary)" }}>
              Chưa có nhãn dán phù hợp
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-1.5">
              {stickers.map((item) => (
                <button
                  key={`${item.cate_id}-${item.id}`}
                  type="button"
                  disabled={busy}
                  onClick={() => void onSendSticker(item)}
                  className="hover-menu grid aspect-square place-items-center rounded-xl p-1 transition hover:scale-105 disabled:opacity-45"
                >
                  <img
                    src={item.sticker_webp_url || item.url}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain"
                  />
                </button>
              ))}
            </div>
          )
        ) : gifs.length === 0 ? (
          <div className="grid h-full place-items-center text-xs" style={{ color: "var(--text-secondary)" }}>
            {query.trim() ? t("noGifFound") : t("noGifsAvailable")}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5">
            {gifs.map((item) => (
              <button
                key={item.id || item.url}
                type="button"
                disabled={busy}
                onClick={() => void onSendGif(item)}
                className="hover-menu relative aspect-[4/3] overflow-hidden rounded-xl transition hover:scale-[1.03] disabled:opacity-45"
                style={{ background: "var(--bg-sidebar)" }}
              >
                <img
                  src={item.preview_url || item.url}
                  alt={item.title || "GIF"}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
