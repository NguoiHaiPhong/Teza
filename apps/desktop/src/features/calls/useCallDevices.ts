import {
    useCallback, useRef,
    useState
} from "react";
import {
    listBrowserCameras,
    type CameraDeviceInfo
} from "../../utils/videoCallMedia";
import type {
    CallDevicesDto
} from "../../types";
import { callsIpc } from "../../infrastructure/ipc/calls";

export function useCallDevices(showError: (err: unknown) => void) {
  const [callDevices, setCallDevices] = useState<CallDevicesDto | null>(null);
  const [callDevicesLoading, setCallDevicesLoading] = useState(false);
  const [cameraDevices, setCameraDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(
    () => localStorage.getItem("teza.callCameraId") || null,
  );
  const selectedCameraIdRef = useRef<string | null>(selectedCameraId);
  selectedCameraIdRef.current = selectedCameraId;

  const refreshCallDevices = useCallback(() => {
    setCallDevicesLoading(true);
    void callsIpc
      .callListDevices()
      .then(setCallDevices)
      .catch(() => undefined)
      .finally(() => setCallDevicesLoading(false));
  }, []);

  const refreshCameraDevices = useCallback(() => {
    void listBrowserCameras()
      .then(setCameraDevices)
      .catch(() => undefined);
  }, []);

  const handleSelectCameraDevice = useCallback((deviceId: string | null) => {
    const clean = deviceId?.trim() || null;
    setSelectedCameraId(clean);
    if (clean) {
      localStorage.setItem("teza.callCameraId", clean);
    } else {
      localStorage.removeItem("teza.callCameraId");
    }
  }, []);

  const handleSelectCallDevices = useCallback(
    async (input: string | null, output: string | null): Promise<boolean> => {
      setCallDevicesLoading(true);
      try {
        const next = await callsIpc.callSetDevices(input, output);
        setCallDevices(next);
        return true;
      } catch (err) {
        showError(err);
        return false;
      } finally {
        setCallDevicesLoading(false);
      }
    },
    [showError],
  );

  return {
    callDevices, setCallDevices, callDevicesLoading, setCallDevicesLoading, cameraDevices,
    setCameraDevices, selectedCameraId, setSelectedCameraId, selectedCameraIdRef,
    refreshCallDevices, refreshCameraDevices, handleSelectCameraDevice, handleSelectCallDevices,
  };
}
