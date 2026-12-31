import { listen, type EventCallback } from "@tauri-apps/api/event";
import type {
  AccountProfile, CallCaptionLineDto, CallCaptionStateDto, CallCaptionTranslatedDto,
  CallEventEnvelopeDto, CallRecordingEntryDto, CallRecordingStateDto, CallStateDto, CallTelemetryDto,
  CallVideoFrameDto, CallVideoKeyframeRequestDto, ConnectionStatus, DownloadProgressDto,
  MessageSavedPathEventDto, MessageDto, NotifyToastPayload, LanTezaPeerDto, RelayConfigSummary,
  NetworkHealthDto,
} from "../../types";

interface DesktopEvents {
  "core://qr-scanned": string | null;
  "core://auth-stage": string;
  "core://notify-handoff": NotifyToastPayload[];
  "teza://signing-out": unknown;
  "teza://passcode-locked": unknown;
  "core://auth-authenticated": AccountProfile;
  "core://auth-error": string;
  "core://auth-expired": string;
  "core://connection-status": ConnectionStatus;
  "core://server-clock-offset": number;
  "core://message-new": MessageDto;
  "core://message-updated": MessageDto;
  "core://poll-updated": { thread_id?: string; poll_id?: number | null };
  "core://message-recalled": MessageDto | { thread_id?: string; msg_id?: string };
  "core://message-deleted": { thread_id: string; msg_id: string };
  "core://threads-updated": unknown;
  "core://thread-deleted": { thread_id: string };
  "core://thread-read-synced": { thread_id: string; is_unread: boolean };
  "core://thread-receipt": { thread_id: string; peer_read_ts: number };
  "core://thread-messages-synced": { thread_id: string; messages: MessageDto[]; has_more?: boolean };
  "core://relay-updated": RelayConfigSummary;
  "core://network-health": NetworkHealthDto;
  "core://call-availability": CallStateDto;
  "core://call-event": CallEventEnvelopeDto;
  "core://call-telemetry": CallTelemetryDto;
  "core://call-recording-state": CallRecordingStateDto;
  "core://call-recording-saved": CallRecordingEntryDto;
  "core://call-caption-state": CallCaptionStateDto;
  "core://call-caption-line": CallCaptionLineDto;
  "core://call-caption-translated": CallCaptionTranslatedDto;
  "core://call-video-frame": CallVideoFrameDto;
  "core://call-video-keyframe-request": CallVideoKeyframeRequestDto;
  "core://open-thread": string;
  "core://media-viewer-jump": { threadId: string; msgId: string };
  "core://media-viewer-pip": {
    url: string;
    title: string;
    threadId?: string;
    msgId?: string;
    initialTime?: number;
    autoPlay?: boolean;
  };
  "teza://memory-trim": unknown;
  "core://download-progress": DownloadProgressDto;
  "core://teza-lan-peers": LanTezaPeerDto[];
  "core://message-saved-path": MessageSavedPathEventDto;
}

export function onDesktopEvent<K extends keyof DesktopEvents>(
  event: K,
  handler: EventCallback<DesktopEvents[K]>,
) {
  return listen<DesktopEvents[K]>(event, handler);
}
