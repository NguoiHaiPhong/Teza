import { useCallback, useRef, useState } from "react";
import type { LightboxItem } from "../../components/MediaLightbox";
import type { FloatingMediaVideoState } from "../../components/MediaVideoPip";
import { loadMediaViewerStandalone, saveMediaViewerStandalone } from "../../utils/mediaViewerPref";

export function useViewer() {
  const [lightboxState, setLightboxState] = useState<{
    items: LightboxItem[];
    index: number;
  } | null>(null);
  const [floatingMediaVideo, setFloatingMediaVideo] = useState<FloatingMediaVideoState | null>(null);

  const [mediaHubOpen, setMediaHubOpen] = useState(false);
  const [mediaHubInitialThreadId, setMediaHubInitialThreadId] = useState<string | null>(null);

  const [standaloneMediaViewer, setStandaloneMediaViewer] = useState<boolean>(() =>
    loadMediaViewerStandalone(),
  );
  const standaloneMediaViewerRef = useRef<boolean>(standaloneMediaViewer);
  standaloneMediaViewerRef.current = standaloneMediaViewer;
  const handleStandaloneMediaViewerChange = useCallback((enabled: boolean) => {
    setStandaloneMediaViewer(enabled);
    saveMediaViewerStandalone(enabled);
  }, []);

  return {
    lightboxState, setLightboxState, floatingMediaVideo, setFloatingMediaVideo, mediaHubOpen,
    setMediaHubOpen, mediaHubInitialThreadId, setMediaHubInitialThreadId, setStandaloneMediaViewer,
    standaloneMediaViewer, standaloneMediaViewerRef, handleStandaloneMediaViewerChange,
  };
}

export type ViewerModel = ReturnType<typeof useViewer>;
