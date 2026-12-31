import { useCallDevices } from "../../features/calls";
import type { FeedbackModel } from "../shell/useFeedback";

interface Inputs {
  feedback: Pick<FeedbackModel, "showError">;
}

export function useDevices({
  feedback: { showError },
}: Inputs) {
  const {
    callDevices, setCallDevices, callDevicesLoading, setCallDevicesLoading, cameraDevices,
    setCameraDevices, selectedCameraId, setSelectedCameraId, selectedCameraIdRef,
    refreshCallDevices, refreshCameraDevices, handleSelectCameraDevice, handleSelectCallDevices,
  } = useCallDevices(showError);

  return {
    callDevices, callDevicesLoading, cameraDevices, handleSelectCallDevices,
    handleSelectCameraDevice, refreshCallDevices, refreshCameraDevices, selectedCameraId,
    selectedCameraIdRef, setCallDevices, setCallDevicesLoading, setCameraDevices,
    setSelectedCameraId,
  };
}

export type DevicesModel = ReturnType<typeof useDevices>;
