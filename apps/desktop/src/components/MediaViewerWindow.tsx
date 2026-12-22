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
    let cancelled = false;
    let unlistenUpdate: (() => void) | null = null;
    let unlistenClear: (() => void) | null = null;

    void bridge
      .mediaViewerGetState()
      .then((state) => {
        if (cancelled) return;
        if (state && state.items.length > 0) {
          setItems(state.items);
          setActiveIndex(
            Math.max(0, Math.min(state.activeIndex, state.items.length - 1)),
          );
          setAlwaysOnTop(Boolean(state.alwaysOnTop));
        }
      })
      .catch(() => undefined);

    void bridge
      .onMediaViewerUpdate((state) => {
        if (cancelled) return;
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
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenUpdate = fn;
        }
      })
      .catch(() => undefined);

    void bridge
      .onMediaViewerClear(() => {
        if (cancelled) return;
        setItems([]);
        setActiveIndex(null);
        setAlwaysOnTop(false);
        setNotice(null);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenClear = fn;
        }
      })
      .catch(() => undefined);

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
      setItems([]);
      setActiveIndex(null);
      setAlwaysOnTop(false);
      void bridge
        .mediaViewerOpenVideoPip({
          url: item.url,
          title: item.title,
          threadId: item.threadId,
          msgId: item.msgId,
          initialTime: currentTime,
          autoPlay,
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
