import { useEffect, useState } from "react";
import { Film, ImageOff, Loader2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type { Route, ThreadKindName } from "../../domain/parallel";
import { parallelIpc } from "../../infrastructure/ipc/parallel";
import { ThreadAvatar as BaseThreadAvatar } from "../ThreadAvatar";

const mediaCache = new Map<string, string>();
const MAX_MEDIA_CACHE = 240;

function rememberMedia(key: string, dataUrl: string) {
  if (mediaCache.size >= MAX_MEDIA_CACHE) {
    const oldest = mediaCache.keys().next().value;
    if (oldest) mediaCache.delete(oldest);
  }
  mediaCache.set(key, dataUrl);
}

export function ThreadAvatar({
  title,
  avatar,
  kind,
  size = 40,
  accountColor,
  accountAvatar,
  accountName,
}: {
  title: string;
  avatar?: string;
  kind?: ThreadKindName;
  size?: number;
  accountColor?: string;
  accountAvatar?: string;
  accountName?: string;
}) {
  const baseSize = size <= 38 ? "sm" : "md";
  const [miniBroken, setMiniBroken] = useState(false);
  useEffect(() => {
    setMiniBroken(false);
  }, [accountAvatar]);
  const miniInitial = Array.from((accountName || "?").trim())[0]?.toUpperCase() || "?";

  return (
    <span className="relative inline-flex shrink-0">
      <BaseThreadAvatar
        avatar={avatar ?? ""}
        title={title}
        kind={kind ?? "direct"}
        size={baseSize}
        tezaStatus={null}
      />
      {(accountColor || accountName) && (
        <span
          title={accountName}
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 grid h-[18px] w-[18px] place-items-center overflow-hidden rounded-full text-[9px] font-bold select-none"
          style={{
            background: accountColor || "var(--accent)",
            color: "#ffffff",
            boxShadow: `0 0 0 2px var(--bg-sidebar), 0 0 0 3px ${accountColor || "var(--accent)"}`,
          }}
        >
          {accountAvatar && !miniBroken ? (
            <img
              src={accountAvatar}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
              onError={() => setMiniBroken(true)}
            />
          ) : (
            <span>{miniInitial}</span>
          )}
        </span>
      )}
    </span>
  );
}

export function QuickMediaImage({
  route,
  msgId,
  url,
  thumb,
  archived = false,
  sticker = false,
  video = false,
  onPreview,
}: {
  route: Route;
  msgId: string;
  url?: string | null;
  thumb?: string | null;
  archived?: boolean;
  sticker?: boolean;
  video?: boolean;
  onPreview?: (previewSrc: string) => void;
}) {
  const { t } = useI18n();
  const direct = archived ? "" : (thumb || url || "").trim();
  const cacheKey = `${route.key}:${route.epoch}:${route.thread}:${msgId}:thumb`;
  const [src, setSrc] = useState<string>(() => mediaCache.get(cacheKey) || direct);
  const [fetching, setFetching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [triedRpc, setTriedRpc] = useState(() => mediaCache.has(cacheKey));

  useEffect(() => {
    const cached = mediaCache.get(cacheKey);
    if (cached) {
      setSrc(cached);
      setFailed(false);
      setTriedRpc(true);
      return;
    }
    setSrc(direct);
    setFailed(false);
    setTriedRpc(false);
    if (!direct && (!sticker || archived)) {
      setFetching(true);
      let alive = true;
      void parallelIpc
        .media(route, msgId, true)
        .then((dataUrl) => {
          if (!alive) return;
          setTriedRpc(true);
          if (dataUrl) {
            rememberMedia(cacheKey, dataUrl);
            setSrc(dataUrl);
            setFailed(false);
          } else {
            setFailed(true);
          }
        })
        .catch(() => {
          if (alive) {
            setTriedRpc(true);
            setFailed(true);
          }
        })
        .finally(() => {
          if (alive) setFetching(false);
        });
      return () => {
        alive = false;
      };
    }
  }, [cacheKey, direct, msgId, route, sticker, archived]);

  function handleImgError() {
    if (triedRpc || fetching) {
      setFailed(true);
      return;
    }
    setTriedRpc(true);
    setFetching(true);
    void parallelIpc
      .media(route, msgId, true)
      .then((dataUrl) => {
        if (dataUrl) {
          rememberMedia(cacheKey, dataUrl);
          setSrc(dataUrl);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => setFailed(true))
      .finally(() => setFetching(false));
  }

  if (fetching) {
    return (
      <div
        className="flex h-32 w-48 items-center justify-center gap-2 rounded-xl text-xs"
        style={{ background: "rgba(128,128,128,0.12)", color: "var(--text-secondary)" }}
      >
        <Loader2 size={15} className="animate-spin" />
        <span>{t("parallelLoadingImage")}</span>
      </div>
    );
  }

  if (failed || !src) {
    return (
      <div
        className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs"
        style={{ background: "rgba(128,128,128,0.12)", color: "var(--text-secondary)" }}
      >
        {video ? <Film size={15} /> : <ImageOff size={15} />}
        <span>{video ? t("parallelVideo") : t("parallelImageUnavailable")}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => !sticker && onPreview?.(src)}
      className={`group relative block overflow-hidden rounded-xl ${sticker ? "cursor-default" : "cursor-zoom-in"}`}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={handleImgError}
        className={
          sticker
            ? "max-h-32 max-w-32 object-contain"
            : "max-h-64 max-w-[280px] rounded-xl object-cover transition duration-150 group-hover:brightness-95"
        }
      />
      {video && (
        <span
          className="absolute inset-0 flex items-center justify-center bg-black/30 text-white"
          aria-hidden="true"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60">
            <Film size={18} />
          </span>
        </span>
      )}
    </button>
  );
}

export function QuickLightbox({
  route,
  msgId,
  initialSrc,
  caption,
  onClose,
}: {
  route: Route;
  msgId: string;
  initialSrc: string;
  caption?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fullKey = `${route.key}:${route.epoch}:${route.thread}:${msgId}:full`;
  const [src, setSrc] = useState<string>(() => mediaCache.get(fullKey) || initialSrc);
  const [loadingFull, setLoadingFull] = useState(() => !mediaCache.has(fullKey));

  useEffect(() => {
    let alive = true;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    if (!mediaCache.has(fullKey)) {
      void parallelIpc
        .media(route, msgId, false)
        .then((dataUrl) => {
          if (!alive) return;
          if (dataUrl) {
            rememberMedia(fullKey, dataUrl);
            setSrc(dataUrl);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (alive) setLoadingFull(false);
        });
    }
    return () => {
      alive = false;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [fullKey, msgId, onClose, route]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("parallelPhoto")}
      className="fixed inset-x-0 top-9 bottom-0 z-[70] flex flex-col items-center justify-center bg-black/82 p-6 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] max-w-[90vw] flex-col items-center gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex w-full items-center justify-between gap-4 text-white">
          <span className="truncate text-sm font-medium opacity-90">{caption || t("parallelPhoto")}</span>
          <div className="flex items-center gap-2">
            {loadingFull && <Loader2 size={16} className="animate-spin opacity-80" />}
            <button
              type="button"
              onClick={onClose}
              aria-label={t("close")}
              className="rounded-lg bg-white/10 p-2 text-white transition hover:bg-white/20"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <img
          src={src}
          alt={caption || ""}
          referrerPolicy="no-referrer"
          className="max-h-[82vh] max-w-[88vw] rounded-xl object-contain shadow-2xl"
        />
      </div>
    </div>
  );
}
