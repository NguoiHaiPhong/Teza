import { useRef, useState } from "react";
import { type BurstTrackerEntry } from "../../utils/ttsText";
import { loadBlockedStickersConfig, type BlockedStickersConfig } from "../../utils/blockedStickers";
import {
  loadRecalledDisplayMode, type RecalledMessageDisplayMode,
} from "../../utils/recalledDisplay";
import type { DensityMode, FontSizeScale, SettingsTab } from "../../features/settings";
import type { TtsConfigDto } from "../../types";

export function usePreferences() {
  const [fontSize, setFontSize] = useState<FontSizeScale>(() => {
    const raw = localStorage.getItem("litechat.fontSize");
    return raw === "sm" || raw === "lg" || raw === "xl" ? raw : "md";
  });
  const [density, setDensity] = useState<DensityMode>(() =>
    localStorage.getItem("litechat.density") === "compact" ? "compact" : "comfortable",
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("notifications");

  const [blockedStickersCfg, setBlockedStickersCfg] = useState<BlockedStickersConfig>(() =>
    loadBlockedStickersConfig(),
  );
  const [recalledDisplayMode, setRecalledDisplayMode] = useState<RecalledMessageDisplayMode>(() =>
    loadRecalledDisplayMode(),
  );
  const [sendOnEnter, setSendOnEnter] = useState<boolean>(
    () => localStorage.getItem("teza.sendOnEnter") !== "0",
  );
  const [stickerSuggestEnabled, setStickerSuggestEnabled] = useState<boolean>(
    () => localStorage.getItem("teza.stickerSuggestEnabled") !== "0",
  );

  const [closeToTray, setCloseToTray] = useState<boolean>(
    () => localStorage.getItem("litechat.closeToTray") !== "0",
  );

  const blockedStickersCfgRef = useRef<BlockedStickersConfig>(blockedStickersCfg);
  const recalledDisplayModeRef = useRef<RecalledMessageDisplayMode>(recalledDisplayMode);

  const ttsConfigRef = useRef<TtsConfigDto | null>(null);
  const ttsBurstTrackerRef = useRef<Map<string, BurstTrackerEntry>>(new Map());

  blockedStickersCfgRef.current = blockedStickersCfg;
  recalledDisplayModeRef.current = recalledDisplayMode;

  return {
    fontSize, setFontSize, density, setDensity, setSettingsOpen, settingsOpen, setSettingsInitialTab,
    settingsInitialTab, blockedStickersCfg, setBlockedStickersCfg, recalledDisplayMode,
    setRecalledDisplayMode, sendOnEnter, setSendOnEnter, setStickerSuggestEnabled,
    stickerSuggestEnabled, closeToTray, setCloseToTray, blockedStickersCfgRef,
    recalledDisplayModeRef, ttsConfigRef, ttsBurstTrackerRef,
  };
}

export type PreferencesModel = ReturnType<typeof usePreferences>;
