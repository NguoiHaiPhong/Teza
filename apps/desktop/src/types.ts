export type { ThemeMode } from "./utils/theme.ts";

export type TranslateProvider = "ai" | "deepl";

export type TranslateDetectMode = "api_cache" | "local_smart_skip";

export interface TranslateConfigSummary {
  provider: TranslateProvider;
  detect_mode: TranslateDetectMode;
  target_lang: string;
  has_deepl_key: boolean;
  deepl_preview: string;
}

export interface TranslateConfigUpdate {
  provider: TranslateProvider;
  target_lang: string;
  detect_mode?: TranslateDetectMode;
  deepl_key?: string;
  clear_deepl_key?: boolean;
}

export interface TranslationResult {
  msg_id: string;
  translated_text: string;
  detected_source_lang: string | null;
  skipped?: boolean;
}

export type FolderFilter = "priority" | "low_priority" | "all" | "cloud";

export type BuiltInRailFolderId = "low_priority" | "all" | "cloud";

export type RailDisplayMode = "icon-text" | "icon-only" | "text-only";

export interface AddGroupMembersResultDto {
  added: string[];
  pending: string[];
  failed: string[];
  message: string;
}

export interface PollOptionDto {
  id: number;
  content: string;
  votes: number;
  voted: boolean;
  voters?: string[];
}

export interface PollDto {
  poll_id: number;
  question: string;
  options: PollOptionDto[];
  allow_multi: boolean;
  allow_add_option: boolean;
  is_anonymous: boolean;
  expired_time: number;
  closed: boolean;
}

export interface ReminderPayload {
  title: string;
  startTime: number;
  repeat: number;
  reminderId: string;
  scheduleText?: string;
}

export type ThreadKind = "direct" | "group" | "cloud";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting";

export interface ThreadDto {
  id: string;
  title: string;
  original_name?: string;
  alias?: string;
  avatar: string;
  kind: ThreadKind;
  last_preview: string;
  last_ts: number;
  unread_count: number;
  is_pinned: boolean;
  is_muted: boolean;
  last_read_in_ts?: number;
  peer_read_ts?: number;
  muted_until_ts?: number;
  is_archived?: boolean;
  is_hidden?: boolean;
  is_low_priority?: boolean;
  ttl_ms?: number;
  birthday_sdob?: string;
}

export interface ContactBirthdayNoteDto {
  thread_id: string;
  birthday_md: string;
  note: string;
  updated_ts: number;
}

export type NotifyPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type NotifyPreviewMode = "full" | "sender_only" | "hidden";
export type NotifyBadgeMode = "unread_messages" | "unread_chats";

export interface NotificationPrefs {
  enabled: boolean;
  sound: boolean;
  buzz: boolean;
  notifyDirect: boolean;
  notifyGroup: boolean;
  mentionOverride: boolean;
  notifyWhenFocused: boolean;
  previewMode: NotifyPreviewMode;
  position: NotifyPosition;
  durationSec: number;
  maxVisible: number;
  badgeMode: NotifyBadgeMode;
  includeMutedInBadge: boolean;
  useCustomPopup: boolean;
}

export interface NotifyToastPayload {
  thread_id: string;
  title: string;
  body: string;
  avatar: string;
  theme: string;
  position: NotifyPosition;
  duration_ms: number;
  is_buzz?: boolean;
  buzz_streak?: number;
  full_screen_buzz?: boolean;
  msg_id?: string;
  max_visible?: number;
}

export interface NotifyPopupItem {
  id: string;
  key: string;
  thread_id: string;
  title: string;
  body: string;
  avatar: string;
  theme: string;
  position: NotifyPosition;
  duration_ms: number;
  count: number;
  is_buzz: boolean;
  buzz_streak: number;
  full_screen_buzz: boolean;
  buzz_pulse: number;
  updated_at_ms: number;
  expires_at_ms: number;
  last_msg_id?: string;
}

export interface NotifyPopupStackState {
  position: NotifyPosition;
  theme: string;
  items: NotifyPopupItem[];
}

export interface LanTezaPeerDto {
  uid: string;
  app_version: string;
  last_seen_ts: number;
}

export interface ThreadMemberDto {
  id: string;
  name: string;
  avatar: string;
  role: string;
}

export interface GroupSettingsDto {
  block_name: boolean;
  sign_admin_msg: boolean;
  set_topic_only: boolean;
  enable_msg_history: boolean;
  join_appr: boolean;
  lock_create_post: boolean;
  lock_create_poll: boolean;
  lock_send_msg: boolean;
  lock_view_member: boolean;
  bann_feature?: number;
  dirty_media?: number;
  ban_duration?: number;
  blocked_members?: string[];
}

export interface ThreadDetailsDto {
  thread_id: string;
  total_members: number | null;
  creator_id?: string;
  admin_ids?: string[];
  settings?: GroupSettingsDto | null;
  members: ThreadMemberDto[];
  media_items: MessageDto[];
  file_items: MessageDto[];
  link_items: MessageDto[];
}

export interface ChatFolderDto {
  id: string;
  name: string;
  icon: string;
  color: string;
  thread_ids: string[];
  excluded_thread_ids: string[];
  include_kinds: ThreadKind[];
  only_unread: boolean;
  exclude_muted: boolean;
  position: number;
  remote_label_id: string | null;
}

export interface PasscodeConfig {
  enabled: boolean;
  salt: string;
  hash: string;
  autoLockMinutes: number;
  failedAttempts?: number;
  lockoutUntilMs?: number;
}

export interface MutualGroupDto {
  id: string;
  title: string;
  avatar: string;
  total_members: number | null;
}

export interface UserProfileDto {
  uid: string;
  display_name: string;
  account_name: string;
  avatar: string;
  cover: string;
  status: string;
  gender: number | null;
  sdob: string;
  phone_number: string;
  is_friend: boolean | null;
  is_blocked?: boolean | null;
  is_self: boolean;
  mutual_groups?: MutualGroupDto[];
  local_message_count?: number;
  local_media_count?: number;
  last_interaction_ts?: number;
}

export interface OutgoingMention {
  pos: number;
  len: number;
  uid: string;
  type: 0 | 1;
}

export interface QuoteRef {
  msg_id: string;
  sender_name: string;
  snippet: string;
  msg_type?: string | null;
  attachment_name?: string | null;
  thumb_url?: string | null;
  cli_msg_id?: string | null;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  me: boolean;
}

export interface MessageMention {
  uid: string;
  pos: number;
  len: number;
  type?: number;
}

export interface TextStyleSpanDto {
  start: number;
  len: number;
  st: string;
}

export interface ReactionActorSummary {
  actor_id: string;
  emoji: string;
  count: number;
  me: boolean;
}

export interface LinkPreviewDto {
  href: string;
  src: string;
  title: string;
  desc: string;
  thumb: string;
  media_json: string;
  link_type: number;
}

export interface TypingEventDto {
  thread_id: string;
  sender_id: string;
  ts: number;
  is_pc: boolean;
  action: string;
}

export interface PhotoAlbumBundle {
  group_layout_id: string;
  total_item_in_group: number;
  id_in_group: number;
  is_group_layout: boolean;
}

export interface MediaStoreItemDto {
  id: string;
  global_msg_id: string;
  client_msg_id: string;
  thread_id: string;
  owner_id: string;
  media_type: string;
  sub_type: number;
  src_url: string;
  thumb_url: string;
  file_name: string;
  title: string;
  file_size: number;
  duration_ms?: number | null;
  width?: number | null;
  height?: number | null;
  ts: number;
}

export interface MediaStorePageDto {
  items: MediaStoreItemDto[];
  has_more: boolean;
  last_id: string | null;
}

export interface MessageDto {
  msg_id: string;
  cli_msg_id?: string | null;
  thread_id: string;
  sender_id: string;
  sender_name: string;
  text: string;
  msg_type: string;
  ts: number;
  is_outgoing: boolean;
  is_recalled: boolean;
  is_pinned: boolean;
  quote: QuoteRef | null;
  reactions: ReactionSummary[];
  attachment_url: string | null;
  attachment_name: string | null;
  mentions?: MessageMention[];
  text_styles?: TextStyleSpanDto[] | null;
  group_layout_id?: string | null;
  urgency?: number;
  duration_ms?: number | null;
  thumb_url?: string | null;
  reaction_actors?: ReactionActorSummary[];
  is_live?: boolean;
  suppress_unread?: boolean;
  thread_kind?: ThreadKind;
  thread_title?: string;
  thread_avatar?: string;
  thread_is_hidden?: boolean;
  thread_is_muted?: boolean;
  thread_muted_until_ts?: number;
  send_status?: "sending" | "failed";
  send_error?: string;
  send_retry_attempt?: number;
  send_retry_max?: number;
  ttl_ms?: number;
  saved_path?: string | null;
}

export type SearchPreview = Pick<
  MessageDto,
  | "thread_id"
  | "msg_id"
  | "ts"
  | "sender_name"
  | "text"
  | "is_recalled"
  | "attachment_name"
  | "attachment_url"
  | "quote"
>;

export interface SavedFileOpenResultDto {
  status: "opened" | "revealed_unsafe" | "revealed" | "missing";
  path: string | null;
}

export interface MessagesAroundResult {
  messages: MessageDto[];
  has_more?: boolean;
  has_newer: boolean;
}

export interface AccountProfile {
  uid: string;
  display_name: string;
  avatar: string;
  send2me_id?: string;
}

export interface StickerItem {
  id: number;
  cate_id: number;
  sticker_type: number;
  url: string;
  category?: string;
  sticker_sprite_url?: string;
  sticker_webp_url?: string;
  total_frames?: number;
  duration?: number;
  fkey?: number;
  ext?: number;
}

export interface StickerCategoryDto {
  id: number;
  name: string;
  desc: string;
  icon_url: string;
  icon_preview: string;
  total_stickers: number;
  status: number;
  is_installed: boolean;
}

export interface StickerPackDetailDto {
  category: StickerCategoryDto;
  stickers: StickerItem[];
}

export interface StickerPersonalizedStateDto {
  version: number;
  sticker_cates: number[];
  installed_packs: StickerPackDetailDto[];
}

export interface StickerSuggestResult {
  items: StickerItem[];
  gifs?: GifItem[];
  matched_keyword?: string | null;
  source: "remote" | "local_fallback" | "remote_error";
  degraded: boolean;
}

export interface GifItem {
  id: string;
  url: string;
  preview_url: string;
  title?: string;
  width?: number;
  height?: number;
  category?: string;
  source?: string;
}

export interface SavedMediaItemDto {
  id: string;
  kind: "gif" | "meme" | "sticker" | "clip" | string;
  title: string;
  tags: string;
  mime: string;
  ext: string;
  file_name: string;
  byte_size: number;
  width: number;
  height: number;
  source: string;
  source_url: string;
  pinned: boolean;
  use_count: number;
  created_at: number;
  last_used_at: number;
}

export interface MediaLibraryStatsDto {
  total_count: number;
  pinned_count: number;
  total_bytes: number;
  quota_bytes: number;
  quota_items: number;
  folder_path: string;
}

export interface KlipyMediaItem {
  id: string;
  slug: string;
  title: string;
  kind: "gif" | "meme" | "sticker" | "clip" | string;
  url: string;
  preview_url: string;
  video_url?: string;
  width: number;
  height: number;
  byte_size: number;
  tags?: string[];
}

export interface KlipyBrowsePage {
  items: KlipyMediaItem[];
  page: number;
  per_page: number;
  has_next: boolean;
}

export interface KlipyStatusDto {
  configured: boolean;
  has_custom_key: boolean;
  source: "custom" | "env" | "builtin" | "none" | string;
}

export type RelayMode = "socks5" | "http";

export type NetworkSpeedTier = "normal" | "slow";

export interface NetworkHealthDto {
  tier: NetworkSpeedTier;
  is_slow: boolean;
  ewma_bytes_per_sec: number | null;
  recent_timeouts: number;
  reason: string | null;
  updated_at_ms: number;
}

export interface RelayConfigSummary {
  enabled: boolean;
  mode: RelayMode;
  host: string;
  port: number;
  username: string;
  has_password: boolean;
  password_preview: string;
  route_webview_media: boolean;
}

export interface RelayConfigUpdate {
  enabled: boolean;
  mode: RelayMode;
  host: string;
  port: number;
  username: string;
  password?: string;
  clear_password?: boolean;
  route_webview_media?: boolean;
}

export interface RelayTestResult {
  latency_ms: number;
}

export interface AppUpdateInfo {
  version: string;
  current_version: string;
  body: string | null;
  date: string | null;
}

export interface AttachmentMeta {
  path: string;
  file_name: string;
  size_bytes: number;
  is_image: boolean;
  preview_data_url?: string;
}

export interface FolderAttachmentResultDto {
  status: "ready" | "too_large";
  folder_path: string;
  folder_name: string;
  file_count: number;
  attachment?: AttachmentMeta | null;
  limit_bytes: number;
  actual_bytes: number;
}

export type PendingAttachment =
  | {
      id?: string;
      kind: "path";
      captureAccountEpoch?: number;
      path: string;
      fileName: string;
      sizeBytes: number;
      isImage: boolean;
      previewUrl?: string | null;
      skipNormalize?: boolean;
    }
  | {
      id?: string;
      kind: "raw";
      file: File;
      fileName: string;
      sizeBytes: number;
      isImage: boolean;
      previewUrl: string | null;
      skipNormalize?: boolean;
    };

export interface MonitorInfoDto {
  index: number;
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
  is_primary: boolean;
}

export interface ScreenCaptureDto {
  data_url: string;
  width: number;
  height: number;
  monitors: MonitorInfoDto[];
  active_monitor_index: number | null;
}

export interface RegionOverlayLabelsDto {
  hint: string;
  attach: string;
  edit: string;
  copy: string;
  cancel: string;
  monitor_prefix: string;
}

export interface RegionCaptureDto {
  cancelled: boolean;
  action: "attach" | "edit" | "copy" | "cancel";
  data_url: string | null;
  width: number;
  height: number;
  monitors: MonitorInfoDto[];
  active_monitor_index: number | null;
  file_path?: string | null;
  file_name?: string | null;
  size_bytes?: number | null;
}

export interface WindowSnapRectDto {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
}

export interface CaptureChatContext {
  accountUid: string | null;
  threadId: string | null;
  rootMsgId: string | null;
  threadTitle: string;
  theme: string;
}

export interface DesktopCaptureSessionDto {
  session_id: string;
  origin_window_label: string;
  target_thread_id: string | null;
  target_thread_title: string;
  can_send_to_chat: boolean;
  can_forward_to_chat: boolean;
  vx: number;
  vy: number;
  vw: number;
  vh: number;
  image_path: string;
  monitors: MonitorInfoDto[];
  window_rects: WindowSnapRectDto[];
  initial_cursor_x: number;
  initial_cursor_y: number;
  theme: string;
}

export type CaptureOverlayAction =
  | "cancel"
  | "attach"
  | "send"
  | "forward"
  | "copy"
  | "save"
  | "pin"
  | "ocr_insert";

export interface CaptureOverlayCompletePayload {
  session_id: string;
  action: CaptureOverlayAction;
  file_path?: string | null;
  file_name?: string | null;
  size_bytes?: number | null;
  width?: number | null;
  height?: number | null;
  caption?: string | null;
  ocr_text?: string | null;
  saved_path?: string | null;
}

export interface CaptureOverlayResultEvent {
  session_id: string;
  action: CaptureOverlayAction;
  target_window_label: string;
  account_epoch: number;
  account_uid: string | null;
  target_thread_id: string | null;
  root_msg_id: string | null;
  file_path: string | null;
  file_name: string | null;
  size_bytes: number | null;
  width: number | null;
  height: number | null;
  caption: string | null;
  ocr_text: string | null;
  saved_path: string | null;
}

export interface CaptureSavedFileDto {
  file_path: string;
  file_name: string;
  size_bytes: number;
  width: number;
  height: number;
}

export interface OcrLanguageDto {
  tag: string;
  display_name: string;
}

export type CaptureOcrMode = "auto" | "local_vi" | "ai" | "windows";

export interface OcrBoxDto {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrResultDto {
  text: string;
  lines: string[];
  boxes?: OcrBoxDto[];
  language_tag: string;
  available_languages: OcrLanguageDto[];
  engine: "local_vi_onnx" | "ai_vision" | "windows_ocr" | string;
  engine_label: string;
  ai_available: boolean;
  local_vi_installed?: boolean;
  warning: string | null;
}

export interface LocalOcrStatusDto {
  installed: boolean;
  downloading: boolean;
  total_bytes: number;
  installed_bytes: number;
  model_dir: string;
  version: string;
}

export interface LocalOcrDownloadProgressDto {
  stage: string;
  file_name: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
}

export interface PinnedCaptureDto {
  pin_id: string;
  image_path: string;
  width: number;
  height: number;
  theme: string;
}

export interface CaptureHotkeysStatusDto {
  hide_hotkey: string;
  include_hotkey: string;
  hide_registered: boolean;
  include_registered: boolean;
  hide_conflict: boolean;
  include_conflict: boolean;
  default_hide_hotkey: string;
  default_include_hotkey: string;
}

export type DownloadStage = "downloading" | "saving" | "done" | "cancelled" | "error";

export interface DownloadProgressDto {
  id: string;
  file_name: string;
  stage: DownloadStage;
  downloaded_bytes: number;
  total_bytes: number | null;
  saved_path: string | null;
  can_open_directly: boolean;
  error: string | null;
}

export interface SavedFileResultDto {
  path: string;
  file_name: string;
  can_open_directly: boolean;
}

export type CallPhase =
  | "idle"
  | "dialing"
  | "ringing_outgoing"
  | "incoming_ringing"
  | "connecting"
  | "connected";

export type CallType = "DirectVoice" | "DirectVideo";

export type CallEndReason =
  | "local_hangup"
  | "local_declined"
  | "local_cancelled"
  | "remote_ended"
  | "remote_cancelled"
  | "answered_on_other_device"
  | "ended_on_other_device"
  | "ring_timeout"
  | { remote_rejected: { code: number; message: string } }
  | { error: string };

export interface CallSnapshotDto {
  call_id: number;
  partner_id: string;
  partner_name: string;
  partner_avatar: string;
  call_type: CallType;
  is_caller: boolean;
  phase: CallPhase;
  mic_muted: boolean;
  peer_mic_muted: boolean;
  cam_enabled: boolean;
  peer_cam_enabled: boolean;
  duration_secs: number;
}

export interface CallStateDto {
  available: boolean;
  unavailable_reason: string | null;
  phase: CallPhase;
  active: CallSnapshotDto | null;
}

export type CallEvent =
  | { type: "state_changed"; phase: CallPhase; call_id: number | null }
  | {
      type: "incoming_call";
      call_id: number;
      caller_id: string;
      caller_name: string;
      call_type: CallType;
    }
  | { type: "remote_ringing"; call_id: number }
  | { type: "connected"; call_id: number; partner_id: string; rtp_ip: string }
  | { type: "dismissed_by_other_device"; call_id: number; answered_elsewhere: boolean }
  | {
      type: "call_ended";
      call_id: number;
      partner_id: string;
      duration_secs: number;
      reason: CallEndReason;
    }
  | { type: "media_state_changed"; call_id: number; mic_muted: boolean }
  | { type: "peer_media_changed"; call_id: number; mic_muted: boolean }
  | { type: "camera_state_changed"; call_id: number; cam_enabled: boolean }
  | { type: "peer_camera_changed"; call_id: number; cam_enabled: boolean }
  | { type: "media_warning"; call_id: number; message: string }
  | {
      type: "signaling_warning";
      call_id: number;
      command: number;
      code: number | null;
      message: string;
    };

export interface CallEventEnvelopeDto {
  event: CallEvent;
  state: CallStateDto;
  partner_name: string | null;
  partner_avatar: string | null;
}

export interface CallTelemetryDto {
  call_id: number;
  duration_secs: number;
  mic_muted: boolean;
  has_input_device: boolean;
  mic_level_permille: number;
  remote_level_permille: number;
  remote_speaking: boolean;
  tx_packets: number;
  rx_packets: number;
  active_input_device: string | null;
  active_output_device: string | null;
  input_is_virtual: boolean;
  output_is_virtual: boolean;
  tx_errors: number;
  video_cam_enabled?: boolean;
  video_peer_active?: boolean;
  video_synced?: boolean;
  video_tx_frames?: number;
  video_rx_frames?: number;
  video_rx_dropped_incomplete?: number;
  recording_active?: boolean;
  recording_elapsed_ms?: number;
}

export interface CallVideoFrameDto {
  call_id: number;
  ssrc: number;
  sequence_number: number;
  timestamp: number;
  is_keyframe: boolean;
  just_synced: boolean;
  data_b64: string;
}

export interface CallVideoKeyframeRequestDto {
  call_id: number;
}

export interface AudioDeviceInfoDto {
  name: string;
  is_default: boolean;
  is_virtual?: boolean;
}

export interface CallDevicesDto {
  inputs: AudioDeviceInfoDto[];
  outputs: AudioDeviceInfoDto[];
  selected_input: string | null;
  selected_output: string | null;
}

export interface CallAudioTestResultDto {
  output_device: string | null;
  output_is_virtual: boolean;
  input_device: string | null;
  input_is_virtual: boolean;
  has_input_device: boolean;
  tx_packets: number;
  rx_packets: number;
}

export interface CallCardPayload {
  callType: "voice" | "video";
  outcome: "completed" | "missed" | "cancelled" | "declined";
  durationSecs: number;
}

export interface ContactCardPayload {
  userId: string;
  displayName: string;
  avatar: string;
  phone: string;
  qrCodeUrl: string;
}

export interface WebAppAccountDto {
  id: string;
  app_id: string;
  origin: string;
  label: string;
  username: string;
  has_password: boolean;
  auto_fill: boolean;
  updated_at_ms: number;
}

export interface WebAppAccountInput {
  id?: string | null;
  app_id: string;
  url: string;
  label: string;
  username: string;
  password?: string | null;
  clear_password?: boolean;
  auto_fill: boolean;
}

export interface MediaVaultConfigDto {
  custom_vault_dir: string | null;
  active_vault_dir: string;
  quota_mb: number;
  encrypt_at_rest: boolean;
  auto_cache_images: boolean;
  auto_cache_voice: boolean;
  auto_cache_video_files: boolean;
  auto_download_files: boolean;
  auto_download_max_mb: number;
  auto_download_dir: string | null;
  active_auto_download_dir: string;
}

export interface AutoStartStatusDto {
  enabled: boolean;
  start_minimized: boolean;
  supported: boolean;
  disabled_by_os: boolean;
  is_dev_build: boolean;
}

export interface MessageSavedPathEventDto {
  thread_id: string;
  msg_id: string;
  saved_path: string;
}

export interface MediaVaultStatsDto {
  total_bytes: number;
  object_count: number;
  pinned_bytes: number;
  pinned_count: number;
  image_bytes: number;
  video_bytes: number;
  voice_bytes: number;
  file_bytes: number;
  thumb_bytes: number;
  cloud_synced_count: number;
  cloud_total_bytes: number;
  protected_history_bytes?: number;
  evictable_bytes?: number;
}

export interface LocalThreadStorageUsageDto {
  thread_id: string;
  thread_title: string;
  thread_avatar: string;
  thread_kind: string;
  total_bytes: number;
  object_count: number;
  image_bytes: number;
  video_bytes: number;
  voice_bytes: number;
  file_bytes: number;
  pinned_bytes: number;
}

export interface ThreadMediaCleanupResultDto {
  thread_id: string;
  freed_bytes: number;
  removed_objects: number;
  removed_messages: number;
  skipped_shared: number;
  skipped_pinned: number;
}

export interface MediaMessagesEvictResultDto {
  freed_bytes: number;
  removed_objects: number;
  skipped_shared: number;
  skipped_pinned: number;
}

export type MediaHubCategory =
  | "all"
  | "photo"
  | "video"
  | "media"
  | "file"
  | "doc"
  | "archive"
  | "voice"
  | "link";

export interface MediaHubQueryDto {
  thread_id?: string | null;
  category?: MediaHubCategory | string | null;
  sender_id?: string | null;
  query?: string | null;
  local_only?: boolean | null;
  min_size_bytes?: number | null;
  before_ts?: number | null;
  before_msg_id?: string | null;
  limit?: number | null;
}

export interface MediaHubSenderOptionDto {
  sender_id: string;
  sender_name: string;
  count: number;
}

export interface MediaHubItemDto {
  thread_id: string;
  thread_title: string;
  thread_kind: string;
  msg_id: string;
  sender_id: string;
  sender_name: string;
  ts: number;
  category: string;
  msg_type: string;
  text: string;
  attachment_url: string | null;
  attachment_name: string | null;
  thumb_url: string | null;
  duration_ms: number | null;
  local_cached: boolean;
  cloud_synced: boolean;
  is_pinned_media: boolean;
  size_bytes: number;
  sha256: string | null;
  mime: string | null;
}

export interface MediaHubPageDto {
  items: MediaHubItemDto[];
  has_more: boolean;
  next_before_ts: number | null;
  next_before_msg_id: string | null;
  total_local_bytes_in_page: number;
}

export interface GDriveConfigDto {
  client_id: string;
  has_client_secret: boolean;
  has_builtin_oauth: boolean;
  token_broker_url: string;
  has_builtin_token_broker: boolean;
  oauth_mode: string;
  sync_enabled: boolean;
  sync_media: boolean;
  sync_history: boolean;
  auto_sync_interval_secs: number;
}

export interface GDriveConfigPatch {
  clientId?: string | null;
  clientSecret?: string | null;
  tokenBrokerUrl?: string | null;
  resetCustomOAuth?: boolean | null;
  syncEnabled?: boolean | null;
  syncMedia?: boolean | null;
  syncHistory?: boolean | null;
}

export interface GDriveStatusDto {
  relay_blocked: boolean;
  oauth_configured: boolean;
  connected: boolean;
  account_email: string | null;
  account_name: string | null;
  root_folder_id?: string | null;
  vault_unlocked: boolean;
  has_remote_manifest: boolean;
  sync_enabled: boolean;
  sync_media: boolean;
  sync_history: boolean;
  syncing: boolean;
  phase: string;
  progress_done: number;
  progress_total: number;
  pending_media_count: number;
  pending_media_bytes: number;
  last_sync_ts: number | null;
  last_history_sync_ts: number | null;
  last_error: string | null;
}

export interface GDriveQuotaDto {
  drive_limit_bytes: number | null;
  drive_usage_bytes: number;
  drive_usage_in_drive_bytes: number;
  drive_usage_in_trash_bytes: number;
}

export interface GDriveThreadUsageDto {
  thread_id: string;
  thread_name: string;
  total_bytes: number;
  object_count: number;
}

export interface GDriveCloudItemDto {
  sha256: string;
  cloud_file_id: string;
  kind: string;
  mime: string;
  size_bytes: number;
  original_name: string | null;
  thread_id: string | null;
  thread_name: string | null;
  msg_id: string | null;
  cloud_synced_ts: number;
  local_state: number;
}

export interface GDriveStorageOverviewDto {
  quota: GDriveQuotaDto | null;
  teza_cloud_total_bytes: number;
  teza_cloud_object_count: number;
  images_bytes: number;
  videos_bytes: number;
  voice_bytes: number;
  files_bytes: number;
  history_bytes: number;
  history_file_count: number;
  by_thread: GDriveThreadUsageDto[];
  largest_items: GDriveCloudItemDto[];
}

export interface GDrivePruneResultDto {
  deleted_count: number;
  freed_bytes: number;
  failed_count: number;
}

export interface FriendRequestItemDto {
  user_id: string;
  display_name: string;
  account_name: string;
  avatar: string;
  message: string;
  created_ts: number;
  direction: "received" | "sent" | string;
  is_seen: boolean;
}

export interface FriendRequestsListDto {
  received: FriendRequestItemDto[];
  sent: FriendRequestItemDto[];
}

export interface FriendActionResultDto {
  ok: boolean;
  user_id: string;
  action: string;
  already_friends: boolean;
  auto_accepted: boolean;
  message: string;
}

export interface LeaveGroupResultDto {
  group_id: string;
  left: boolean;
  member_error: string[];
  message: string;
}

export interface KickGroupMembersResultDto {
  group_id: string;
  removed: string[];
  failed: string[];
  message: string;
}

export interface CreateGroupResultDto {
  group_id: string;
  group_type: number;
  success_members: string[];
  error_members: string[];
  avatar_updated: boolean;
  avatar_warning?: string | null;
  message: string;
}

export interface GroupActionResultDto {
  ok: boolean;
  group_id: string;
  message: string;
}

export interface GroupDeputyResultDto {
  ok: boolean;
  group_id: string;
  member_ids: string[];
  message: string;
}

export interface PendingGroupMemberDto {
  uid: string;
  display_name: string;
  avatar: string;
}

export interface PendingGroupMembersResultDto {
  group_id: string;
  time: number;
  users: PendingGroupMemberDto[];
}

export interface PendingReviewItemResultDto {
  uid: string;
  status: number;
  ok: boolean;
  message: string;
}

export interface ReviewPendingMembersResultDto {
  group_id: string;
  approved: boolean;
  items: PendingReviewItemResultDto[];
  message: string;
}

export interface GroupLinkDetailDto {
  group_id: string;
  enabled: boolean;
  link: string;
  expiration_date: number;
}

export interface SocialWsEventDto {
  kind: string;
  thread_id: string | null;
  user_id: string | null;
  self_removed: boolean;
}

export interface ContactFriendDto {
  uid: string;
  display_name: string;
  zalo_name: string;
  alias: string;
  avatar: string;
  phone: string;
  is_close_friend: boolean;
  is_blocked: boolean;
  is_online: boolean;
  last_online_ts: number;
  last_action_ts: number;
}

export interface FriendOnlineStatusDto {
  uid: string;
  is_online: boolean;
  last_online_ts: number;
  status: string;
}

export interface GroupInvitationItemDto {
  group_id: string;
  name: string;
  avatar: string;
  creator_id: string;
  total_members: number;
  inviter_id: string;
  inviter_name: string;
  inviter_avatar: string;
  expired_ts: number;
  invite_type: number;
  is_pending_review: boolean;
}

export interface GroupInvitesListDto {
  invitations: GroupInvitationItemDto[];
  has_more: boolean;
  total: number;
  last_group_id: string | null;
}

export interface BlockedUserDto {
  uid: string;
  display_name: string;
  avatar: string;
}

export interface PresenceUpdatedEvent {
  uid: string;
  is_online: boolean;
  last_online_ts: number;
}

export interface GroupBlockedMemberDto {
  uid: string;
  display_name: string;
  avatar: string;
}

export interface GroupBlockedMembersListDto {
  members: GroupBlockedMemberDto[];
  has_more: boolean;
}

export interface GroupLinkPreviewDto {
  group_id: string;
  name: string;
  avatar: string;
  desc: string;
  creator_id: string;
  total_members: number;
  has_more_members: boolean;
  is_member: boolean;
  link: string;
}

export interface BoardTopicItemDto {
  id: string;
  group_id: string;
  kind: "note" | "reminder" | "pin" | "poll" | string;
  topic_type: number;
  title: string;
  extra: string;
  emoji: string;
  color: number;
  start_time: number;
  duration: number;
  repeat: number;
  repeat_rule: string;
  is_pinned: boolean;
  creator_id: string;
  editor_id: string;
  create_time: number;
  edit_time: number;
  accept_members: string[];
  reject_members: string[];
  my_response: number;
  is_one_on_one: boolean;
}

export interface BoardListDto {
  items: BoardTopicItemDto[];
  has_more: boolean;
  last_id: string;
  last_type: number;
}

export interface ReminderRsvpListDto {
  event_id: string;
  accept_members: string[];
  reject_members: string[];
}

export interface BoardUpdatedEvent {
  thread_id: string;
  kind: string;
  action: string;
  topic_id?: string | null;
}

import type {
  AiConfigDto as AutomationAiConfigDto,
  AiConfigUpdateDto as AutomationAiConfigUpdateDto,
  ZeroClawInstallResultDto as AutomationZeroClawInstallResultDto,
} from "./utils/automationHelpers";

export type AiBackendKind = "zeroclaw" | "cloud_api" | "antigravity";

export interface AiConfigDto extends Omit<AutomationAiConfigDto, "backend"> {
  backend: AiBackendKind;
  antigravity_path?: string;
  antigravity_effort?: string;
  allow_miniapp_builder?: boolean;
  allow_auto_file_write?: boolean;
}

export interface AiConfigUpdateDto extends Omit<AutomationAiConfigUpdateDto, "backend"> {
  backend?: AiBackendKind;
  antigravity_path?: string;
  antigravity_effort?: string;
  allow_miniapp_builder?: boolean;
  allow_auto_file_write?: boolean;
}

export interface AiInstallZeroClawResponseDto {
  install: AutomationZeroClawInstallResultDto;
  config: AiConfigDto;
}

export interface AntigravityModelOptionDto {
  value: string;
  name: string;
}

export interface AntigravityAuthMethodDto {
  id: string;
  name: string;
  description: string;
}

export interface AntigravityProbeDto {
  available: boolean;
  supports_acp: boolean;
  needs_update: boolean;
  authenticated: boolean;
  version?: string | null;
  resolved_path?: string | null;
  tier_name?: string | null;
  auth_methods: AntigravityAuthMethodDto[];
  models: AntigravityModelOptionDto[];
  effort_levels: AntigravityModelOptionDto[];
  current_model?: string | null;
  current_effort?: string | null;
  error?: string | null;
}

export interface AntigravityInstallProgressDto {
  stage: "checking" | "downloading" | "verifying" | "installing" | "ready" | string;
  downloaded_bytes: number;
  total_bytes?: number | null;
  version?: string | null;
}

export interface AntigravityInstallResultDto {
  installed_path: string;
  version: string;
  sha512_verified: boolean;
}

export interface AiInstallAntigravityResponseDto {
  install: AntigravityInstallResultDto;
  config: AiConfigDto;
}

export type {
  AiCliProbeDto,
  AiStoredMessageDto,
  AiSummaryDto,
  ApiAuditLogDto,
  ApiClientDto,
  ApiClientScope,
  CreateApiClientInput,
  CreateScheduledMessageInput,
  CreatedApiClientDto,
  LocalApiConfigDto,
  LocalApiStatusDto,
  ScheduleMisfirePolicy,
  ScheduleRecurrence,
  ScheduleStatus,
  ScheduledMessageDto,
  UpdateApiClientInput,
  UpdateScheduledMessageInput,
  ZeroClawInstallProgressDto,
  ZeroClawInstallResultDto,
} from "./utils/automationHelpers";

export type {
  AiApprovalDecision,
  AiMcpStatusDto,
  AiToolActivityEvent,
  AiToolApprovalRequest,
  AiToolAuditEntry,
  SystemAccessLevel,
  TezaAccessLevel,
} from "./utils/aiPermissions";

export interface AiStreamDeltaEvent {
  session_id: string;
  delta: string;
}

export interface AiSummaryDeltaEvent {
  thread_id: string;
  delta: string;
}

export interface AiToolApprovalResolvedEvent {
  approval_id: string;
  session_id?: string;
  decision?: "allow_once" | "allow_session" | "deny" | "timeout" | "cancelled" | "blocked" | string;
}

export interface AiComposeDraftEvent {
  thread_id: string;
  text: string;
  open_thread?: boolean;
}

export interface AiOpenThreadEvent {
  thread_id: string;
}

export interface AiEmergencyStopResult {
  cancelled_approvals: number;
  killed_processes: number;
}

export type {
  ShareFileLimitsDto,
  UploadProgressEntry,
  UploadProgressEntry as UploadProgressPayload,
  UploadProgressStage,
} from "./utils/uploadLimits";

export type {
  DraftTranslateEngine,
  DraftTranslateTone,
  DraftTranslationResultDto,
  DraftTranslationResultDto as DraftTranslationResult,
} from "./utils/draftTranslate";

export type MiniAppScope = "personal" | "group" | "both";
export type MiniAppPlacement = "side-panel" | "full";
export type MiniAppPermissionDecision = "allow" | "deny" | "prompt" | "ask";
export type MiniAppGroupBindingStatus = "pending" | "approved" | "rejected" | "revoked";
export type MiniAppGroupDriverKind = "zalo_native" | "shared_folder" | "hub" | "teza_hub";

export interface MiniAppManifestDto {
  schemaVersion: number;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  scope: MiniAppScope;
  placements: MiniAppPlacement[];
  entry: string;
  icon?: string;
  permissions: string[];
  networkAllowlist: string[];
}

export interface MiniAppInstallDto {
  app_id: string;
  version: string;
  sha256: string;
  scope: MiniAppScope;
  source: "builtin" | "local" | "store" | "ai_draft" | string;
  manifest: MiniAppManifestDto;
  enabled: boolean;
  installed_at: number;
  updated_at: number;
  is_builtin?: boolean;
}

export interface MiniAppPermissionDto {
  app_id: string;
  thread_id: string;
  permission: string;
  decision: MiniAppPermissionDecision;
  updated_at: number;
}

export interface MiniAppSessionDto {
  session_id: string;
  app_id: string;
  entry_url: string;
  channel_token: string;
  is_sandbox_preview: boolean;
  draft_id?: string | null;
  thread_id?: string | null;
  group_id?: string | null;
  manifest: MiniAppManifestDto;
}

export interface MiniAppOpenSessionInput {
  appId: string;
  threadId?: string | null;
  groupId?: string | null;
  draftId?: string | null;
  sandboxPreview?: boolean;
}

export interface MiniAppGroupDriverConfigDto {
  group_id: string;
  driver_kind: MiniAppGroupDriverKind;
  shared_folder_path: string;
  hub_url: string;
  updated_at: number;
}

export interface MiniAppGroupBindingDto {
  group_id: string;
  app_id: string;
  version: string;
  sha256: string;
  status: MiniAppGroupBindingStatus;
  submitted_by: string;
  submitted_by_name?: string;
  approved_by: string;
  reject_reason: string;
  manifest: MiniAppManifestDto;
  package_path?: string;
  created_at: number;
  updated_at: number;
}

export interface MiniAppGroupOverviewDto {
  group_id: string;
  driver: MiniAppGroupDriverConfigDto;
  bindings: MiniAppGroupBindingDto[];
}

export interface MiniAppRpcErrorDto {
  code: string;
  message: string;
  permission?: string;
}

export interface MiniAppRpcResponseDto {
  ok: boolean;
  result?: unknown;
  error?: MiniAppRpcErrorDto;
}

export interface MiniAppPreviewDraftEvent {
  draft_id: string;
  app_id?: string;
  name?: string;
  thread_id?: string | null;
  group_id?: string | null;
}

export interface MiniAppComposerInsertEvent {
  app_id: string;
  thread_id?: string | null;
  text: string;
  mode?: "append" | "replace";
}

export interface MiniAppJumpToMessageEvent {
  app_id: string;
  thread_id?: string | null;
  msg_id: string;
}

export interface MiniAppChatPostSummaryEvent {
  request_id: string;
  app_id: string;
  app_name: string;
  thread_id: string;
  text: string;
  image_data_url?: string | null;
  image_filename?: string | null;
  image_width?: number | null;
  image_height?: number | null;
}

export interface MiniAppToastEvent {
  app_id?: string;
  message: string;
  tone?: "info" | "success" | "warn" | "error";
}

export interface MiniAppForwardedMessagePayload {
  msg_id: string;
  thread_id: string;
  sender_id: string;
  sender_name: string;
  text: string;
  ts: number;
  msg_type?: string;
  attachment_name?: string | null;
}

export type MiniAppStoreCategory = "personal" | "group" | "hr" | "business" | "utility";

export interface MiniAppStoreSourceDto {
  id: string;
  name: string;
  url: string;
  public_key: string;
  official: boolean;
  enabled: boolean;
}

export interface MiniAppStoreSourceInput {
  id?: string;
  name: string;
  url: string;
  public_key?: string;
  official?: boolean;
  enabled?: boolean;
}

export interface MiniAppStoreCatalogItemDto {
  source_id: string;
  source_name: string;
  official: boolean;
  app_id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  category: MiniAppStoreCategory | string;
  scope: MiniAppScope;
  placements: MiniAppPlacement[];
  permissions: string[];
  network_allowlist: string[];
  sha256: string;
  download_url: string;
  minisign_sig?: string | null;
  signed: boolean;
  published_at: number;
  installed_version?: string | null;
  update_available: boolean;
  requires_permission_reapproval: boolean;
  added_permissions: string[];
  added_network_allowlist: string[];
  is_builtin: boolean;
  manifest: MiniAppManifestDto;
}

export interface MiniAppStoreCatalogDto {
  sources: MiniAppStoreSourceDto[];
  items: MiniAppStoreCatalogItemDto[];
  fetched_at: number;
  errors: string[];
}

export interface MiniAppStoreInstallInput {
  sourceId: string;
  appId: string;
  version: string;
  targetGroupId?: string | null;
  approvePermissionEscalation?: boolean;
}

export interface MiniAppStoreInstallResultDto {
  app_id: string;
  version: string;
  sha256: string;
  scope: MiniAppScope;
  installed_personal: MiniAppInstallDto | boolean | null;
  group_binding: MiniAppGroupBindingDto | null;
}

export interface MiniAppHubTokenStatusDto {
  hub_url: string;
  has_token: boolean;
}

export interface MiniAppHubStatusDto {
  hub_url: string;
  has_token: boolean;
  reachable: boolean;
  auth_mode: string;
  e2ee_required: boolean;
  error?: string | null;
}

export interface MiniAppHubChallengeDto {
  group_id: string;
  challenge_code: string;
  expires_at: number;
}

export interface MiniAppHubVerifyResultDto {
  group_id: string;
  verified: boolean;
  verified_owner_uid?: string | null;
}

export interface MiniAppCreateFromFilesInput {
  files: Record<string, string>;
  targetGroupId?: string | null;
}

export interface MiniAppForkToDraftInput {
  source_app_id: string;
  group_id?: string | null;
  version?: string | null;
  draft_id?: string | null;
  new_app_id?: string | null;
  new_name?: string | null;
  new_version?: string | null;
  overwrite?: boolean;
}

export interface MiniAppForkDraftResultDto {
  draftId: string;
  sourceAppId: string;
  sourceVersion: string;
  sourceKind: string;
  manifestId: string;
  manifestName: string;
  manifestVersion: string;
  manifestIdRewritten: boolean;
  fileCount: number;
  totalBytes: number;
  files: string[];
}

export interface MiniAppGroupUpdatedEvent {
  group_id: string;
  event: string;
  app_id: string;
  collection?: string | null;
  record_id?: string | null;
  op?: string | null;
  status?: string | null;
  updated_at: number;
}

export interface QuickMessageMediaItemDto {
  type: number;
  photo_id?: number | null;
  title?: string;
  width?: number;
  height?: number;
  preview_thumb?: string;
  raw_url?: string;
  thumb_url?: string;
  normal_url?: string;
  hd_url?: string;
}

export interface QuickMessageItemDto {
  id: number;
  keyword: string;
  title: string;
  msg_type: number;
  created_time: number;
  last_modified: number;
  media_items: QuickMessageMediaItemDto[];
}

export interface QuickMessageListDto {
  version: number;
  items: QuickMessageItemDto[];
}

export interface ZaloPrivacySettingsDto {
  view_birthday: number;
  show_online_status: number;
  display_seen_status: number;
  receive_message: number;
  accept_stranger_call: number;
  add_friend_via_phone: number;
  add_friend_via_qr: number;
  add_friend_via_group: number;
  add_friend_via_contact: number;
  display_on_recommend_friend: number;
  setting_show_stranger_msg_directly: number;
  raw: Record<string, number>;
}

export interface OaListActionItemPayload {
  item_type: string;
  title: string;
  description: string;
  thumb: string;
  href: string;
  action: string;
}

export interface OaListActionPayload {
  items: OaListActionItemPayload[];
}

export interface ZInstantButtonPayload {
  title: string;
  href: string;
  action?: string;
}

export interface ZInstantRowPayload {
  label: string;
  value: string;
}

export interface ZInstantPayload {
  title: string;
  message: string;
  cta: string;
  href: string;
  icon: string;
  thumb: string;
  buttons: ZInstantButtonPayload[];
  data_url?: string;
  checksum?: string;
  template_id?: string;
  blocks?: string[];
  rows?: ZInstantRowPayload[];
  bundle_data?: Record<string, unknown> | null;
}

export interface ZInstantHydratedContentDto {
  title: string;
  blocks: string[];
  rows: ZInstantRowPayload[];
  images: string[];
  buttons: ZInstantButtonPayload[];
  full_text: string;
}

export interface LocationCardPayload {
  latitude: number;
  longitude: number;
  place_id: string;
  title: string;
  description: string;
  thumb: string;
  maps_url: string;
}

export interface BatchSaveFileItemInput {
  url: string;
  file_name: string;
  msg_id?: string | null;
}

export interface BatchSaveFilesResultDto {
  cancelled: boolean;
  directory: string | null;
  saved_count: number;
  failed_count: number;
  saved_paths: string[];
  errors: string[];
}

export interface PreloadConversResultDto {
  updated_threads: number;
  inserted_messages: number;
  updated_seen_threads: number;
}

export interface LocalHistoryExportResultDto {
  cancelled: boolean;
  path: string | null;
  thread_count: number;
  message_count: number;
  bytes_written: number;
}

export interface LocalHistoryImportResultDto {
  cancelled: boolean;
  path: string | null;
  imported_threads: number;
  imported_messages: number;
  skipped_messages: number;
}

export type PhoneSyncPhase =
  | "idle"
  | "requesting"
  | "waiting_confirm"
  | "syncing_conversations"
  | "syncing_messages"
  | "paused_mobile_idle"
  | "reconnecting"
  | "done"
  | "cancelled"
  | "error";

export interface PhoneSyncStatusDto {
  active: boolean;
  phase: PhoneSyncPhase | string;
  conversations_total: number;
  conversations_done: number;
  messages_imported: number;
  messages_skipped: number;
  batches_done: number;
  error_message: string | null;
  has_temp_key: boolean;
  last_sync_ts: number | null;
  started_at_ms?: number | null;
  elapsed_ms?: number | null;
  resume_available_done?: number;
  resume_available_total?: number;
  resume_saved_ts?: number | null;
}

export interface PhoneSyncStartOptionsDto {
  max_conversations?: number | null;
  max_messages_per_conv?: number | null;
  resume?: boolean;
}

export interface DetectedZaloMediaDirDto {
  path: string;
  kind: "zalo_downloads" | "zalo_received_files" | string;
  label: string;
  estimated_files: number;
}

export interface LocalMediaRelinkProgressDto {
  phase: "scanning" | "matching" | "relinking" | "done" | "cancelled" | string;
  scanned_files: number;
  checked_messages: number;
  total_messages: number;
  already_cached: number;
  relinked: number;
  skipped_unmatched: number;
  errors: number;
  done: boolean;
  cancelled?: boolean;
}

export interface PhotoSyncCoverageDto {
  total_photos: number;
  cached_local_photos: number;
  recent_uncached_photos: number;
  older_uncached_photos: number;
  cloud_backed_photos: number;
  vault_used_bytes: number;
  vault_quota_mb: number;
  quota_near_limit: boolean;
  gdrive_connected: boolean;
  total_media?: number;
  cached_local_media?: number;
  cached_local_files?: number;
  cached_local_videos?: number;
  cached_local_voices?: number;
  recent_uncached_media?: number;
  recent_uncached_files?: number;
  recent_uncached_videos?: number;
  recent_uncached_voices?: number;
  cloud_alive_uncached_media?: number;
  older_expired_uncached_media?: number;
  cloud_backed_media?: number;
  protected_history_bytes?: number;
  evictable_cache_bytes?: number;
}

export interface RecentMediaCacheStatusDto {
  active: boolean;
  phase: "idle" | "running" | "done" | "paused_quota" | "cancelled" | "error" | string;
  total: number;
  processed: number;
  cached: number;
  expired: number;
  failed: number;
  skipped_too_large?: number;
  paused_quota: boolean;
  error_message: string | null;
}

export interface AdbDeviceDto {
  serial: string;
  state: string;
  brand: string;
  model: string;
  product: string;
  android_version: string;
  sdk_int: number;
  is_wireless: boolean;
  zalo_accessible: boolean;
}

export interface AdbEnvStatusDto {
  adb_available: boolean;
  adb_path: string | null;
  server_running: boolean;
  devices: AdbDeviceDto[];
  error_message: string | null;
}

export interface AdbThreadMatchCountDto {
  thread_id: string;
  thread_title: string;
  photo_count: number;
  video_count: number;
  file_count: number;
  total_count: number;
}

export interface AdbScanSummaryDto {
  serial: string;
  remote_total_files: number;
  remote_photos: number;
  remote_videos: number;
  remote_files: number;
  remote_cache_files: number;
  matched_photos: number;
  matched_thumbnails: number;
  missing_photos: number;
  matched_videos: number;
  matched_files: number;
  matched_total: number;
  already_cached: number;
  estimated_vault_mb: number;
  top_threads: AdbThreadMatchCountDto[];
}

export interface AdbScanOptionsDto {
  serial: string;
  scope_days?: number | null;
  thread_id?: string | null;
  include_photos?: boolean;
  include_videos?: boolean;
  include_files?: boolean;
  force_rescan?: boolean;
}

export interface AdbMediaSyncOptionsDto {
  serial: string;
  scope_days?: number | null;
  thread_id?: string | null;
  include_photos?: boolean;
  include_videos?: boolean;
  include_files?: boolean;
  sync_to_gdrive?: boolean;
  stage_to_temp?: boolean;
  max_items?: number | null;
}

export interface AdbMediaSyncProgressDto {
  active: boolean;
  phase: "idle" | "staging" | "importing" | "syncing" | "done" | "cancelled" | "error" | string;
  serial: string;
  total_matched: number;
  processed: number;
  imported: number;
  already_cached: number;
  failed: number;
  bytes_transferred: number;
  sync_to_gdrive: boolean;
  done: boolean;
  cancelled: boolean;
  error_message: string | null;
}

export interface AdbToolsInstallProgressDto {
  stage: "downloading" | "extracting" | "done" | string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
}

export interface ErrorLogConfigDto {
  enabled: boolean;
}

export interface ErrorLogEntryDto {
  fingerprint: string;
  error_class: "bug" | "protocol_drift" | "environment" | "storage_full" | "user_cancelled" | string;
  component: string;
  error_code: string;
  message: string;
  location: string | null;
  count: number;
  first_ts_ms: number;
  last_ts_ms: number;
  app_version: string;
  os: string;
}

export interface BankAccountItemDto {
  id: string;
  bank_bin: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  label: string;
  default_memo: string;
  is_default: boolean;
  updated_at: number;
}

export interface LanInterfaceDto {
  ip: string;
  label: string;
  is_default: boolean;
}

export interface LanSharedFileDto {
  id: string;
  name: string;
  rel_path: string;
  size_bytes: number;
}

export interface LanReceivedFileDto {
  name: string;
  saved_path: string;
  size_bytes: number;
  received_at_ms: number;
  can_open_directly: boolean;
}

export interface LanShareSessionDto {
  id: string;
  mode: "send" | "receive" | string;
  token: string;
  title: string;
  url: string;
  ip: string;
  port: number;
  has_pin: boolean;
  pin_preview: string | null;
  total_files: number;
  total_bytes: number;
  files: LanSharedFileDto[];
  save_dir: string | null;
  received_files: LanReceivedFileDto[];
  downloads_count: number;
  max_downloads: number | null;
  active_transfers: number;
  bytes_transferred: number;
  last_client_ip: string | null;
  created_at_ms: number;
  expires_at_ms: number;
}

export interface LanShareStatusDto {
  running: boolean;
  port: number | null;
  interfaces: LanInterfaceDto[];
  sessions: LanShareSessionDto[];
}

export interface LanCreateSendSessionInput {
  paths: string[];
  pin?: string | null;
  ttl_secs?: number | null;
  max_downloads?: number | null;
  selected_ip?: string | null;
}

export interface LanCreateReceiveSessionInput {
  save_dir?: string | null;
  pin?: string | null;
  ttl_secs?: number | null;
  selected_ip?: string | null;
}

export interface LanDownloadProgressDto {
  download_id: string;
  phase: "downloading" | "done" | "cancelled" | "error" | string;
  file_name: string;
  files_done: number;
  files_total: number;
  bytes_downloaded: number;
  total_bytes: number;
  speed_bps: number;
  saved_paths: string[];
  primary_path: string | null;
  can_open_directly: boolean;
  sha256: string | null;
  done: boolean;
  cancelled: boolean;
  error_message: string | null;
}

export interface P2pRelayConfigDto {
  relay_url: string;
  pipe_host: string;
  pipe_port: number;
  prefer_pipe_relay: boolean;
  has_pipe_token: boolean;
  pipe_token_source: "custom" | "env" | "builtin" | "none" | string;
}

export interface P2pSaveRelayConfigInput {
  relay_url: string;
  pipe_host: string;
  pipe_port: number;
  pipe_auth_token?: string | null;
  prefer_pipe_relay: boolean;
}

export interface P2pCreateSendInput {
  paths: string[];
  pin?: string | null;
  ttl_secs?: number | null;
  title?: string | null;
  force_relay_pipe?: boolean;
}

export interface P2pShareSessionDto {
  id: string;
  title: string;
  ticket: string;
  endpoint_id: string;
  has_pin: boolean;
  pin_preview: string | null;
  total_files: number;
  total_bytes: number;
  files: LanSharedFileDto[];
  active_transfers: number;
  completed_files: number;
  bytes_sent: number;
  failed_pin_attempts: number;
  pin_locked: boolean;
  relay_url: string;
  pipe_enabled: boolean;
  created_at_ms: number;
  expires_at_ms: number;
}

export interface P2pStatusDto {
  relay: P2pRelayConfigDto;
  sessions: P2pShareSessionDto[];
}

export interface P2pDownloadProgressDto {
  download_id: string;
  phase: "connecting" | "downloading" | "done" | "cancelled" | "error" | string;
  file_name: string;
  files_done: number;
  files_total: number;
  bytes_downloaded: number;
  total_bytes: number;
  speed_bps: number;
  transport: "direct" | "pipe_relay" | "relay" | "mixed" | "unknown" | string;
  remote_addr: string;
  saved_paths: string[];
  primary_path: string | null;
  can_open_directly: boolean;
  sha256: string | null;
  done: boolean;
  cancelled: boolean;
  error_message: string | null;
}

export type TtsSource = "vieneu_auto" | "vieneu_local" | "openai_server" | "system";
export type TtsNotifyScope = "all" | "direct_only" | "mentions_and_urgent" | "selected_folders";
export type TtsProsody = "auto" | "expressive" | "off";

export interface TtsConfigDto {
  source: TtsSource;
  auto_prefetch: boolean;
  prefetch_opted_out: boolean;
  local_dir: string;
  server_url: string;
  has_server_api_key: boolean;
  voice: string;
  speed: number;
  prosody: TtsProsody;
  volume: number;
  fallback_to_system: boolean;
  notify_read_enabled: boolean;
  notify_read_scope: TtsNotifyScope;
  notify_read_folder_ids: string[];
  notify_read_max_chars: number;
  ai_auto_read_replies: boolean;
  ai_allow_speak_tool: boolean;
}

export interface TtsConfigUpdateDto {
  source?: TtsSource;
  auto_prefetch?: boolean;
  prefetch_opted_out?: boolean;
  local_dir?: string;
  server_url?: string;
  server_api_key?: string;
  clear_server_api_key?: boolean;
  voice?: string;
  speed?: number;
  prosody?: TtsProsody;
  volume?: number;
  fallback_to_system?: boolean;
  notify_read_enabled?: boolean;
  notify_read_scope?: TtsNotifyScope;
  notify_read_folder_ids?: string[];
  notify_read_max_chars?: number;
  ai_auto_read_replies?: boolean;
  ai_allow_speak_tool?: boolean;
}

export interface TtsVoiceInfoDto {
  id: string;
  name: string;
  gender: string;
  region: string;
  style: string;
  featured: number | null;
  description: string;
}

export interface TtsStatusDto {
  managed_installed: boolean;
  managed_dir: string;
  managed_bytes: number;
  total_pack_bytes: number;
  partial_bytes: number;
  downloading: boolean;
  download_throttled: boolean;
  local_dir_ready: boolean;
  local_dir_error: string | null;
  effective_engine: "vieneu_managed" | "vieneu_local" | "openai_server" | "system" | "unavailable" | string;
  worker_running: boolean;
  metered_network: boolean;
  disk_free_bytes: number | null;
  last_error: string | null;
}

export interface TtsDownloadProgressDto {
  stage: "downloading" | "verifying" | "extracting" | "ready" | "paused" | "error" | string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  bytes_per_sec: number;
  throttled: boolean;
  error: string | null;
}

export interface TtsStreamEventDto {
  request_id: string;
  kind: "loading" | "audio" | "done" | "error" | string;
  sample_rate: number;
  pcm_b64: string | null;
  engine: string;
  error: string | null;
}

export interface TtsServerTestResultDto {
  ok: boolean;
  message: string;
  voices_count: number | null;
  latency_ms: number;
}

export interface CallRecordingPrefsDto {
  auto_record: boolean;
}

export interface CallRecordingSegmentDto {
  speaker?: string | null;
  start: number;
  end: number;
  text: string;
}

export interface CallRecordingEntryDto {
  id: string;
  call_id: number;
  partner_id: string;
  partner_name: string;
  call_type: string;
  is_caller: boolean;
  started_at_ms: number;
  ended_at_ms: number;
  duration_ms: number;
  size_bytes: number;
  sample_rate: number;
  channels: number;
  file_name: string;
  file_path: string;
  transcript?: string | null;
  segments: CallRecordingSegmentDto[];
  ai_summary?: string | null;
}

export interface CallRecordingStateDto {
  active: boolean;
  call_id: number | null;
  started_at_ms: number;
  elapsed_ms: number;
  auto_record: boolean;
}

export type CallCaptionMode = "both" | "remote_only";

export interface CallCaptionUpdateDto {
  mode?: CallCaptionMode;
  language?: string;
  translate_enabled?: boolean;
  translate_target?: string;
}

export interface CallCaptionStateDto {
  active: boolean;
  call_id: number | null;
  mode: CallCaptionMode;
  language: string;
  translate_enabled: boolean;
  translate_target: string;
  error?: string | null;
}

export interface CallCaptionLineDto {
  id: string;
  call_id: number;
  speaker_role: "self" | "peer" | string;
  speaker_name: string;
  text: string;
  translated_text?: string | null;
  is_final: boolean;
  ts_ms: number;
}

export interface CallCaptionTranslatedDto {
  call_id: number;
  id: string;
  translated_text: string;
}

export interface SttConfigDto {
  language: string;
  local_dir: string;
  low_cpu: boolean;
  beam: number;
  auto_prefetch: boolean;
  prefetch_opted_out: boolean;
}

export interface SttConfigUpdateDto {
  language?: string;
  local_dir?: string;
  low_cpu?: boolean;
  beam?: number;
  auto_prefetch?: boolean;
}

export interface SttLanguagePackDto {
  id: string;
  label: string;
  model_file: string;
  est_bytes: number;
  installed: boolean;
  disk_bytes: number;
}

export interface SttStatusDto {
  ready: boolean;
  worker_installed: boolean;
  worker_path: string | null;
  vad_installed: boolean;
  para_installed: boolean;
  managed_dir: string;
  managed_bytes: number;
  downloading: boolean;
  worker_running: boolean;
  loaded_language: string | null;
  active_language: string;
  languages: SttLanguagePackDto[];
  last_error: string | null;
}

export interface SttDownloadProgressDto {
  stage: "downloading" | "extracting" | "done" | "error" | string;
  item: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  bytes_per_sec: number;
  error: string | null;
}

export interface SttSegmentDto {
  speaker?: string | null;
  start: number;
  end: number;
  text: string;
}

export interface SttStreamUpdateDto {
  session_id: string;
  committed: string;
  partial: string;
  full_text: string;
  changed: boolean;
}

export interface SttStreamDoneDto {
  session_id: string;
  text: string;
}

export interface SttTranscribeResultDto {
  text: string;
  duration_secs: number;
  segments: SttSegmentDto[];
  language: string;
  cached: boolean;
}

export interface CachedVoiceTranscriptDto {
  key: string;
  text: string;
  language: string;
  duration_secs: number;
  updated_at_ms: number;
}
