import { useState } from "react";
import type { ActiveGuidedTour } from "../../components/GuidedTourOverlay";
import { loadCompletedTourScenes, type TourSceneId } from "../../utils/guidedTour";

export function useTourState() {
  const [featureGuideOpen, setFeatureGuideOpen] = useState(false);
  const [activeTour, setActiveTour] = useState<ActiveGuidedTour | null>(null);
  const [completedTourScenes, setCompletedTourScenes] = useState<TourSceneId[]>(() =>
    loadCompletedTourScenes(),
  );

  return {
    featureGuideOpen, setFeatureGuideOpen, activeTour, setActiveTour, completedTourScenes,
    setCompletedTourScenes,
  };
}

export type TourStateModel = ReturnType<typeof useTourState>;
