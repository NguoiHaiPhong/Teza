import { useCallback, useEffect, useRef, useState } from "react";
import { bridge } from "../bridge";
import { MediaLightbox, type LightboxItem } from "./MediaLightbox";

export function MediaViewerWindow() {
  const [items, setItems] = useState<LightboxItem[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    const syncAppearance = () => {
      try {
        const theme = window.localStorage.getItem("litechat.theme");
        if (theme) {
          document.documentElement.setAttribute("data-theme", theme);
        }
        const fontSize = window.localStorage.getItem("litechat.fontSize");
        if (fontSize) {
          document.documentElement.setAttribute("data-font-size", fontSize);
        }
      } catch {
      }
    };
    syncAppearance();
    const onStorage = (e: StorageEvent) => {
      if (e.key === "litechat.theme" || e.key === "litechat.fontSize") {
        syncAppearance();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlistenUpdate: (() => void) | null = null;
    let unlistenClear: (() => void) | null = null;
    let receivedLiveEvent = false;

    const init = async () => {
      const [fnUpdate, fnClear] = await Promise.all([
        bridge
          .onMediaViewerUpdate((state) => {
            if (cancelled) return;
            receivedLiveEvent = true;
            if (state && state.items.length > 0) {
              setItems(state.items);
              setActiveIndex(
                Math.max(0, Math.min(state.activeIndex, state.items.length - 1)),
              );
              setAlwaysOnTop(Boolean(state.alwaysOnTop));
            } else {
              setItems([]);
              setActiveIndex(null);
              setAlwaysOnTop(false);
            }
          })
          .catch(() => null),
        bridge
          .onMediaViewerClear(() => {
            if (cancelled) return;
            receivedLiveEvent = true;
            setItems([]);
            setActiveIndex(null);
            setAlwaysOnTop(false);
            setNotice(null);
          })
          .catch(() => null),
      ]);

      if (cancelled) {
        fnUpdate?.();
        fnClear?.();
        return;
      }
      unlistenUpdate = fnUpdate;
      unlistenClear = fnClear;

      try {
        const state = await bridge.mediaViewerGetState();
        if (cancelled || receivedLiveEvent) return;
        if (state && state.items.length > 0) {
          setItems(state.items);
          setActiveIndex(
            Math.max(0, Math.min(state.activeIndex, state.items.length - 1)),
          );
          setAlwaysOnTop(Boolean(state.alwaysOnTop));
        }
      } catch {
      }
    };

    void init();

    return () => {
      cancelled = true;
      unlistenUpdate?.();
      unlistenClear?.();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (activeIndex === null || !items[activeIndex]) return;
    const current = items[activeIndex];
    void bridge
      .mediaViewerSetTitle(current.title || "", activeIndex, items.length)
      .catch(() => undefined);
  }, [items, activeIndex]);

  const handleToggleAlwaysOnTop = useCallback(() => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    void bridge
      .mediaViewerSetAlwaysOnTop(next)
      .then((saved) => setAlwaysOnTop(Boolean(saved)))
      .catch((err) => {
        setAlwaysOnTop(!next);
        showNotice(String(err));
      });
  }, [alwaysOnTop, showNotice]);

  const handleClose = useCallback(() => {
    setItems([]);
    setActiveIndex(null);
    setAlwaysOnTop(false);
    void bridge.mediaViewerHide().catch(() => undefined);
  }, []);

  const handleJumpToMessage = useCallback(
    (item: LightboxItem) => {
      if (!item.msgId) return;
      void bridge
        .mediaViewerJumpToMessage(item.threadId || "", item.msgId)
        .catch((err) => showNotice(String(err)));
    },
    [showNotice],
  );

  const handleOpenVideoPip = useCallback(
    (item: LightboxItem, currentTime: number, autoPlay: boolean) => {
      void bridge
        .mediaViewerOpenVideoPip({
          url: item.url,
          title: item.title,
          threadId: item.threadId,
          msgId: item.msgId,
          initialTime: currentTime,
          autoPlay,
        })
        .then(() => {
          setItems([]);
          setActiveIndex(null);
          setAlwaysOnTop(false);
        })
        .catch((err) => showNotice(String(err)));
    },
    [showNotice],
  );

  if (items.length === 0 || activeIndex === null) {
    return <div className="h-screen w-screen bg-[#0b0e14]" />;
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#0b0e14]">
      <MediaLightbox
        items={items}
        activeIndex={activeIndex}
        standaloneWindow
        alwaysOnTop={alwaysOnTop}
        onToggleAlwaysOnTop={handleToggleAlwaysOnTop}
        onIndexChange={setActiveIndex}
        onClose={handleClose}
        onNotify={showNotice}
        onJumpToMessage={handleJumpToMessage}
        onOpenVideoPip={handleOpenVideoPip}
      />
      {notice && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-[80] max-w-md -translate-x-1/2 rounded-xl border border-white/15 bg-black/85 px-4 py-2 text-center text-xs text-white shadow-2xl">
          {notice}
        </div>
      )}
    </div>
  );
}
