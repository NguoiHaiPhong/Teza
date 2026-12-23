import { useCallback, useEffect, useRef, useState } from "react";
import { bridge } from "../bridge";
import { MediaLightbox, type LightboxItem } from "./MediaLightbox";

export function MediaViewerWindow() {
  const [items, setItems] = useState<LightboxItem[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const syncSeqRef = useRef(0);
  const hasItemsRef = useRef(false);
  const closingRef = useRef(false);
  hasItemsRef.current = items.length > 0 && activeIndex !== null;

  const applyViewerState = useCallback(
    (
      state: {
        items: LightboxItem[];
        activeIndex: number;
        alwaysOnTop: boolean;
      } | null,
    ) => {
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
    },
    [],
  );

  const syncStateFromBackend = useCallback(async () => {
    const seq = ++syncSeqRef.current;
    try {
      const state = await bridge.mediaViewerGetState();
      if (syncSeqRef.current !== seq) return;
      if (state && state.items.length > 0) {
        applyViewerState(state);
      }
    } catch {
    }
  }, [applyViewerState]);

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

    const reportListenError = (eventName: string, err: unknown) => {
      void bridge.recordFrontendError({
        errorClass: "bug",
        component: "media_viewer",
        errorCode: "EVENT_LISTEN_FAILED",
        message: `${eventName}: ${err instanceof Error ? err.message : String(err)}`,
      });
    };

    const init = async () => {
      const [fnUpdate, fnClear] = await Promise.all([
        bridge
          .onMediaViewerUpdate((state) => {
            if (cancelled) return;
            closingRef.current = false;
            syncSeqRef.current += 1;
            applyViewerState(state);
          })
          .catch((err) => {
            reportListenError("core://media-viewer-update", err);
            return null;
          }),
        bridge
          .onMediaViewerClear(() => {
            if (cancelled) return;
            closingRef.current = false;
            syncSeqRef.current += 1;
            applyViewerState(null);
            setNotice(null);
          })
          .catch((err) => {
            reportListenError("core://media-viewer-clear", err);
            return null;
          }),
      ]);

      if (cancelled) {
        fnUpdate?.();
        fnClear?.();
        return;
      }
      unlistenUpdate = fnUpdate;
      unlistenClear = fnClear;

      await syncStateFromBackend();
    };

    void init();

    const onVisibilityChange = () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") {
        closingRef.current = false;
        return;
      }
      if (!hasItemsRef.current && !closingRef.current) {
        void syncStateFromBackend();
      }
    };
    const onFocusSync = () => {
      if (cancelled || hasItemsRef.current || closingRef.current) return;
      if (document.visibilityState === "visible") {
        void syncStateFromBackend();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocusSync);

    return () => {
      cancelled = true;
      syncSeqRef.current += 1;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocusSync);
      unlistenUpdate?.();
      unlistenClear?.();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, [applyViewerState, syncStateFromBackend]);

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
    closingRef.current = true;
    syncSeqRef.current += 1;
    setItems([]);
    setActiveIndex(null);
    setAlwaysOnTop(false);
    void bridge
      .mediaViewerHide()
      .catch(() => undefined)
      .finally(() => {
        closingRef.current = false;
      });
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
