import { useEffect, useState } from "react";
import { resolveEffectiveCallDevices } from "../../utils/callState";

import type { SettingsModalProps, CanonicalSettingsTab } from "./types";

interface Options {
  callDevices: SettingsModalProps["callDevices"];
  open: SettingsModalProps["open"];
  activeTab: CanonicalSettingsTab;
  onRefreshCallDevices: SettingsModalProps["onRefreshCallDevices"];
}

export function useCallsSettings({
  callDevices, open, activeTab, onRefreshCallDevices,
}: Options) {
  const [callDevicesSaved, setCallDevicesSaved] = useState(false);
  const [callAudioTesting, setCallAudioTesting] = useState(false);
  const [callAudioTestResult, setCallAudioTestResult] = useState<{
    ok: boolean;
    warn?: boolean;
    text: string;
  } | null>(null);
  const effectiveCallDevices = resolveEffectiveCallDevices(callDevices);

  useEffect(() => {
    if (open && activeTab === "calls") {
      onRefreshCallDevices();
    }
  }, [open, activeTab, onRefreshCallDevices]);

  return {
    setCallDevicesSaved, setCallAudioTesting, setCallAudioTestResult, callAudioTesting,
    effectiveCallDevices, callAudioTestResult, callDevicesSaved,
  };
}
