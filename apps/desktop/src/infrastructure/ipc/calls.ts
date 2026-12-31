import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
    CallAudioTestResultDto,
    CallCaptionLineDto,
    CallCaptionStateDto,
    CallCaptionTranslatedDto,
    CallCaptionUpdateDto,
    CallDevicesDto,
    CallRecordingEntryDto,
    CallRecordingPrefsDto,
    CallRecordingStateDto,
    CallStateDto
} from "../../types";

import { isTauri } from "./runtime.ts";

export const callsIpc = {
  async callGetState(): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_get_state");
  },
  async callListDevices(): Promise<CallDevicesDto> {
    if (!isTauri()) {
      return {
        inputs: [{ name: "Default Microphone", is_default: true, is_virtual: false }],
        outputs: [{ name: "Default Speakers", is_default: true, is_virtual: false }],
        selected_input: null,
        selected_output: null,
      };
    }
    return invoke<CallDevicesDto>("call_list_devices");
  },
  async callSetDevices(
    inputDevice: string | null,
    outputDevice: string | null,
  ): Promise<CallDevicesDto> {
    if (!isTauri()) {
      return {
        inputs: [{ name: "Default Microphone", is_default: true, is_virtual: false }],
        outputs: [{ name: "Default Speakers", is_default: true, is_virtual: false }],
        selected_input: inputDevice?.trim() || null,
        selected_output: outputDevice?.trim() || null,
      };
    }
    return invoke<CallDevicesDto>("call_set_devices", {
      inputDevice: inputDevice ?? null,
      outputDevice: outputDevice ?? null,
    });
  },
  async callReconnectAudio(): Promise<CallDevicesDto> {
    if (!isTauri()) {
      return {
        inputs: [{ name: "Default Microphone", is_default: true, is_virtual: false }],
        outputs: [{ name: "Default Speakers", is_default: true, is_virtual: false }],
        selected_input: null,
        selected_output: null,
      };
    }
    return invoke<CallDevicesDto>("call_reconnect_audio");
  },
  async callTestAudio(): Promise<CallAudioTestResultDto> {
    if (!isTauri()) {
      throw new Error("Kiểm tra âm thanh chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallAudioTestResultDto>("call_test_audio");
  },
  async callStartVoice(partnerId: string, partnerName?: string): Promise<CallStateDto> {
    if (!isTauri()) {
      throw new Error("Tính năng gọi thoại chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallStateDto>("call_start_voice", {
      partnerId,
      partnerName: partnerName ?? null,
    });
  },
  async callStartVideo(partnerId: string, partnerName?: string): Promise<CallStateDto> {
    if (!isTauri()) {
      throw new Error("Tính năng gọi video chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallStateDto>("call_start_video", {
      partnerId,
      partnerName: partnerName ?? null,
    });
  },
  async callAnswer(callId?: number): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_answer", { callId: callId ?? null });
  },
  async callDecline(callId?: number): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_decline", { callId: callId ?? null });
  },
  async callHangup(): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_hangup");
  },
  async callSetMute(muted: boolean): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_set_mute", { muted });
  },
  async callSetCamera(enabled: boolean): Promise<CallStateDto> {
    if (!isTauri()) {
      return {
        available: false,
        unavailable_reason: "desktop_only",
        phase: "idle",
        active: null,
      };
    }
    return invoke<CallStateDto>("call_set_camera", { enabled });
  },
  async callPushVideoFrame(callId: number, dataB64: string): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("call_push_video_frame", { callId, dataB64 });
  },
  async callRequestVideoKeyframe(callId?: number): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    return invoke<boolean>("call_request_video_keyframe", {
      callId: callId ?? null,
    });
  },
  async callRecordingGetState(): Promise<CallRecordingStateDto> {
    if (!isTauri()) {
      return {
        active: false,
        call_id: null,
        started_at_ms: 0,
        elapsed_ms: 0,
        auto_record: false,
      };
    }
    return invoke<CallRecordingStateDto>("call_recording_get_state");
  },
  async callRecordingStart(): Promise<CallRecordingStateDto> {
    if (!isTauri()) {
      throw new Error("Tính năng ghi âm cuộc gọi chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallRecordingStateDto>("call_recording_start");
  },
  async callRecordingStop(): Promise<CallRecordingEntryDto | null> {
    if (!isTauri()) return null;
    return invoke<CallRecordingEntryDto | null>("call_recording_stop");
  },
  async callRecordingGetPrefs(): Promise<CallRecordingPrefsDto> {
    if (!isTauri()) return { auto_record: false };
    return invoke<CallRecordingPrefsDto>("call_recording_get_prefs");
  },
  async callRecordingSetPrefs(autoRecord: boolean): Promise<CallRecordingPrefsDto> {
    if (!isTauri()) return { auto_record: autoRecord };
    return invoke<CallRecordingPrefsDto>("call_recording_set_prefs", { autoRecord });
  },
  async callRecordingsList(): Promise<CallRecordingEntryDto[]> {
    if (!isTauri()) return [];
    return invoke<CallRecordingEntryDto[]>("call_recordings_list");
  },
  async callRecordingDelete(id: string): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>("call_recording_delete", { id });
  },
  async callRecordingReadAudio(id: string): Promise<string> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<string>("call_recording_read_audio", { id });
  },
  async callRecordingOpenFolder(id?: string): Promise<void> {
    if (!isTauri()) return;
    await invoke<void>("call_recording_open_folder", { id: id ?? null });
  },
  async callRecordingTranscribe(id: string, language?: string): Promise<CallRecordingEntryDto> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<CallRecordingEntryDto>("call_recording_transcribe", {
      id,
      language: language ?? null,
    });
  },
  async callRecordingSummarize(id: string): Promise<CallRecordingEntryDto> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<CallRecordingEntryDto>("call_recording_summarize", { id });
  },
  async onCallRecordingState(cb: (ev: CallRecordingStateDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallRecordingStateDto>("core://call-recording-state", (e) => cb(e.payload));
  },
  async onCallRecordingSaved(cb: (ev: CallRecordingEntryDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallRecordingEntryDto>("core://call-recording-saved", (e) => cb(e.payload));
  },
  async callCaptionGetState(): Promise<CallCaptionStateDto> {
    if (!isTauri()) {
      return {
        active: false,
        call_id: null,
        mode: "both",
        language: "vi",
        translate_enabled: false,
        translate_target: "vi",
        error: null,
      };
    }
    return invoke<CallCaptionStateDto>("call_caption_get_state");
  },
  async callCaptionStart(update?: CallCaptionUpdateDto): Promise<CallCaptionStateDto> {
    if (!isTauri()) {
      throw new Error("Phụ đề trực tiếp chỉ khả dụng trên ứng dụng desktop");
    }
    return invoke<CallCaptionStateDto>("call_caption_start", { update: update ?? null });
  },
  async callCaptionStop(): Promise<CallCaptionStateDto> {
    if (!isTauri()) return this.callCaptionGetState();
    return invoke<CallCaptionStateDto>("call_caption_stop");
  },
  async callCaptionUpdate(update: CallCaptionUpdateDto): Promise<CallCaptionStateDto> {
    if (!isTauri()) return this.callCaptionGetState();
    return invoke<CallCaptionStateDto>("call_caption_update", { update });
  },
  async callCaptionSummarize(partnerName: string, transcript: string): Promise<string> {
    if (!isTauri()) throw new Error("Chỉ hỗ trợ trên ứng dụng desktop");
    return invoke<string>("call_caption_summarize", { partnerName, transcript });
  },
  async onCallCaptionState(cb: (ev: CallCaptionStateDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallCaptionStateDto>("core://call-caption-state", (e) => cb(e.payload));
  },
  async onCallCaptionLine(cb: (ev: CallCaptionLineDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallCaptionLineDto>("core://call-caption-line", (e) => cb(e.payload));
  },
  async onCallCaptionTranslated(cb: (ev: CallCaptionTranslatedDto) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    return listen<CallCaptionTranslatedDto>("core://call-caption-translated", (e) =>
      cb(e.payload),
    );
  },
};
