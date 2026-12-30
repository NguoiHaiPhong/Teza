import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
    GDriveCloudItemDto,
    GDriveConfigDto,
    GDriveConfigPatch,
    GDrivePruneResultDto,
    GDriveStatusDto,
    GDriveStorageOverviewDto,
    GDriveThreadUsageDto
} from "../../types";

import { isTauri } from "./runtime.ts";

let DEMO_GDRIVE_CONFIG: GDriveConfigDto = {
  client_id: "",
  has_client_secret: false,
  has_builtin_oauth: true,
  token_broker_url: "",
  has_builtin_token_broker: true,
  oauth_mode: "builtin_broker",
  sync_enabled: true,
  sync_media: true,
  sync_history: true,
  auto_sync_interval_secs: 300,
};

let DEMO_GDRIVE_STATUS: GDriveStatusDto = {
  relay_blocked: false,
  oauth_configured: true,
  connected: false,
  account_email: null,
  account_name: null,
  root_folder_id: null,
  vault_unlocked: false,
  has_remote_manifest: false,
  sync_enabled: true,
  sync_media: true,
  sync_history: true,
  syncing: false,
  phase: "idle",
  progress_done: 0,
  progress_total: 0,
  pending_media_count: 2,
  pending_media_bytes: 18_432_000,
  last_sync_ts: null,
  last_history_sync_ts: null,
  last_error: null,
};

const DEMO_GDRIVE_HISTORY_BYTES = 1_245_184;
const DEMO_GDRIVE_HISTORY_FILE_COUNT = 3;

let DEMO_GDRIVE_CLOUD_ITEMS: GDriveCloudItemDto[] = [
  {
    sha256: "demo-sha256-video-01",
    cloud_file_id: "gd-demo-file-01",
    kind: "video",
    mime: "video/mp4",
    size_bytes: 48_234_496,
    original_name: "sprint-demo-recording.mp4",
    thread_id: "grp-rust-vn",
    thread_name: "Nhóm Kỹ thuật Desktop",
    msg_id: "d-vid-1",
    cloud_synced_ts: Date.now() - 120 * 86_400_000,
    local_state: 0,
  },
  {
    sha256: "demo-sha256-file-02",
    cloud_file_id: "gd-demo-file-02",
    kind: "file",
    mime: "application/pdf",
    size_bytes: 14_680_064,
    original_name: "architecture-spec-v2.pdf",
    thread_id: "grp-rust-vn",
    thread_name: "Nhóm Kỹ thuật Desktop",
    msg_id: "d-file-2",
    cloud_synced_ts: Date.now() - 45 * 86_400_000,
    local_state: 1,
  },
  {
    sha256: "demo-sha256-image-03",
    cloud_file_id: "gd-demo-file-03",
    kind: "image",
    mime: "image/png",
    size_bytes: 4_194_304,
    original_name: "ui-wireframe-final.png",
    thread_id: "dm-minh",
    thread_name: "Trần Minh",
    msg_id: "d-img-3",
    cloud_synced_ts: Date.now() - 10 * 86_400_000,
    local_state: 1,
  },
  {
    sha256: "demo-sha256-voice-04",
    cloud_file_id: "gd-demo-file-04",
    kind: "voice",
    mime: "audio/ogg",
    size_bytes: 1_572_864,
    original_name: "voice-note-01.ogg",
    thread_id: "cloud-me",
    thread_name: "Saved Messages",
    msg_id: "d-voice-4",
    cloud_synced_ts: Date.now() - 200 * 86_400_000,
    local_state: 1,
  },
];

const DEMO_GDRIVE_LISTENERS = new Set<(status: GDriveStatusDto) => void>();

function emitDemoGDriveStatus(): GDriveStatusDto {
  const snapshot: GDriveStatusDto = { ...DEMO_GDRIVE_STATUS };
  for (const listener of DEMO_GDRIVE_LISTENERS) {
    listener(snapshot);
  }
  return snapshot;
}

function buildDemoGDriveOverview(limit = 50): GDriveStorageOverviewDto {
  let imagesBytes = 0;
  let videosBytes = 0;
  let voiceBytes = 0;
  let filesBytes = 0;
  const threadMap = new Map<string, GDriveThreadUsageDto>();

  for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
    if (item.kind === "image" || item.kind === "sticker") {
      imagesBytes += item.size_bytes;
    } else if (item.kind === "video") {
      videosBytes += item.size_bytes;
    } else if (item.kind === "voice" || item.kind === "audio") {
      voiceBytes += item.size_bytes;
    } else {
      filesBytes += item.size_bytes;
    }

    const tid = item.thread_id ?? "unknown";
    const existing = threadMap.get(tid);
    if (existing) {
      existing.total_bytes += item.size_bytes;
      existing.object_count += 1;
    } else {
      threadMap.set(tid, {
        thread_id: tid,
        thread_name: item.thread_name ?? tid,
        total_bytes: item.size_bytes,
        object_count: 1,
      });
    }
  }

  const mediaTotalBytes = imagesBytes + videosBytes + voiceBytes + filesBytes;
  const tezaTotalBytes = mediaTotalBytes + DEMO_GDRIVE_HISTORY_BYTES;
  const byThread = [...threadMap.values()].sort((a, b) => b.total_bytes - a.total_bytes);
  const largestItems = [...DEMO_GDRIVE_CLOUD_ITEMS]
    .sort((a, b) => b.size_bytes - a.size_bytes)
    .slice(0, Math.max(1, limit));

  return {
    quota: {
      drive_limit_bytes: 15 * 1024 * 1024 * 1024,
      drive_usage_bytes: 2_684_354_560 + tezaTotalBytes,
      drive_usage_in_drive_bytes: 2_516_582_400 + tezaTotalBytes,
      drive_usage_in_trash_bytes: 167_772_160,
    },
    teza_cloud_total_bytes: tezaTotalBytes,
    teza_cloud_object_count: DEMO_GDRIVE_CLOUD_ITEMS.length,
    images_bytes: imagesBytes,
    videos_bytes: videosBytes,
    voice_bytes: voiceBytes,
    files_bytes: filesBytes,
    history_bytes: DEMO_GDRIVE_HISTORY_BYTES,
    history_file_count: DEMO_GDRIVE_HISTORY_FILE_COUNT,
    by_thread: byThread,
    largest_items: largestItems,
  };
}

export const driveIpc = {
  async gdriveGetConfig(): Promise<GDriveConfigDto> {
    if (!isTauri()) {
      return { ...DEMO_GDRIVE_CONFIG };
    }
    return invoke<GDriveConfigDto>("gdrive_get_config");
  },
  async gdriveSaveConfig(patch: GDriveConfigPatch): Promise<GDriveConfigDto> {
    if (!isTauri()) {
      if (patch.resetCustomOAuth) {
        DEMO_GDRIVE_CONFIG.client_id = "";
        DEMO_GDRIVE_CONFIG.has_client_secret = false;
        DEMO_GDRIVE_CONFIG.token_broker_url = "";
      } else {
        if (patch.clientId !== undefined && patch.clientId !== null) {
          DEMO_GDRIVE_CONFIG.client_id = patch.clientId.trim();
        }
        if (patch.clientSecret !== undefined && patch.clientSecret !== null) {
          DEMO_GDRIVE_CONFIG.has_client_secret = patch.clientSecret.trim().length > 0;
        }
        if (patch.tokenBrokerUrl !== undefined && patch.tokenBrokerUrl !== null) {
          DEMO_GDRIVE_CONFIG.token_broker_url = patch.tokenBrokerUrl.trim().replace(/\/+$/, "");
        }
      }
      if (typeof patch.syncEnabled === "boolean") {
        DEMO_GDRIVE_CONFIG.sync_enabled = patch.syncEnabled;
      }
      if (typeof patch.syncMedia === "boolean") {
        DEMO_GDRIVE_CONFIG.sync_media = patch.syncMedia;
      }
      if (typeof patch.syncHistory === "boolean") {
        DEMO_GDRIVE_CONFIG.sync_history = patch.syncHistory;
      }
      DEMO_GDRIVE_CONFIG.oauth_mode = DEMO_GDRIVE_CONFIG.client_id
        ? DEMO_GDRIVE_CONFIG.token_broker_url
          ? "custom_broker"
          : "custom_direct"
        : DEMO_GDRIVE_CONFIG.has_builtin_oauth
          ? DEMO_GDRIVE_CONFIG.has_builtin_token_broker
            ? "builtin_broker"
            : "builtin_direct"
          : "unconfigured";
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        oauth_configured:
          DEMO_GDRIVE_CONFIG.has_builtin_oauth || DEMO_GDRIVE_CONFIG.client_id.length > 0,
        sync_enabled: DEMO_GDRIVE_CONFIG.sync_enabled,
        sync_media: DEMO_GDRIVE_CONFIG.sync_media,
        sync_history: DEMO_GDRIVE_CONFIG.sync_history,
      };
      emitDemoGDriveStatus();
      return { ...DEMO_GDRIVE_CONFIG };
    }
    return invoke<GDriveConfigDto>("gdrive_save_config", {
      clientId: patch.clientId ?? null,
      clientSecret: patch.clientSecret ?? null,
      tokenBrokerUrl: patch.tokenBrokerUrl ?? null,
      resetCustomOauth: patch.resetCustomOAuth ?? null,
      syncEnabled: patch.syncEnabled ?? null,
      syncMedia: patch.syncMedia ?? null,
      syncHistory: patch.syncHistory ?? null,
    });
  },
  async gdriveGetStatus(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      return { ...DEMO_GDRIVE_STATUS };
    }
    return invoke<GDriveStatusDto>("gdrive_get_status");
  },
  async gdriveConnectStart(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        connected: true,
        account_email: "demo@teza.app",
        account_name: "Teza Preview",
        root_folder_id: "demo-teza-vault-root",
        phase: "idle",
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_connect_start");
  },
  async gdriveConnectCancel(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        phase: "idle",
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_connect_cancel");
  },
  async gdriveDisconnect(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        connected: false,
        account_email: null,
        account_name: null,
        root_folder_id: null,
        vault_unlocked: false,
        syncing: false,
        phase: "idle",
        progress_done: 0,
        progress_total: 0,
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_disconnect");
  },
  async gdriveUnlockVault(passphrase: string): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      if (passphrase.trim().length < 8) {
        throw new Error("Passphrase must be at least 8 characters long.");
      }
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        vault_unlocked: true,
        has_remote_manifest: true,
        phase: "idle",
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_unlock_vault", { passphrase });
  },
  async gdriveLockVault(): Promise<void> {
    if (!isTauri()) {
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        vault_unlocked: false,
        last_error: null,
      };
      emitDemoGDriveStatus();
      return;
    }
    await invoke<void>("gdrive_lock_vault");
  },
  async gdriveSyncNow(): Promise<GDriveStatusDto> {
    if (!isTauri()) {
      const now = Date.now();
      DEMO_GDRIVE_STATUS = {
        ...DEMO_GDRIVE_STATUS,
        syncing: false,
        phase: "idle",
        progress_done: 0,
        progress_total: 0,
        pending_media_count: 0,
        pending_media_bytes: 0,
        last_sync_ts: now,
        last_history_sync_ts: DEMO_GDRIVE_CONFIG.sync_history
          ? now
          : DEMO_GDRIVE_STATUS.last_history_sync_ts,
        last_error: null,
      };
      return emitDemoGDriveStatus();
    }
    return invoke<GDriveStatusDto>("gdrive_sync_now");
  },
  async gdriveGetStorageOverview(limit?: number): Promise<GDriveStorageOverviewDto> {
    if (!isTauri()) {
      return buildDemoGDriveOverview(limit ?? 50);
    }
    return invoke<GDriveStorageOverviewDto>("gdrive_get_storage_overview", {
      limit: limit ?? 50,
    });
  },
  async gdriveDeleteCloudItems(sha256s: string[]): Promise<GDrivePruneResultDto> {
    if (!isTauri()) {
      const targets = new Set(sha256s);
      let deletedCount = 0;
      let freedBytes = 0;
      const remaining: GDriveCloudItemDto[] = [];
      for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
        if (targets.has(item.sha256)) {
          deletedCount += 1;
          freedBytes += item.size_bytes;
        } else {
          remaining.push(item);
        }
      }
      DEMO_GDRIVE_CLOUD_ITEMS = remaining;
      emitDemoGDriveStatus();
      return {
        deleted_count: deletedCount,
        freed_bytes: freedBytes,
        failed_count: 0,
      };
    }
    return invoke<GDrivePruneResultDto>("gdrive_delete_cloud_items", { sha256s });
  },
  async gdriveDeleteCloudByThread(threadId: string): Promise<GDrivePruneResultDto> {
    if (!isTauri()) {
      let deletedCount = 0;
      let freedBytes = 0;
      const remaining: GDriveCloudItemDto[] = [];
      for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
        if (item.thread_id === threadId) {
          deletedCount += 1;
          freedBytes += item.size_bytes;
        } else {
          remaining.push(item);
        }
      }
      DEMO_GDRIVE_CLOUD_ITEMS = remaining;
      emitDemoGDriveStatus();
      return {
        deleted_count: deletedCount,
        freed_bytes: freedBytes,
        failed_count: 0,
      };
    }
    return invoke<GDrivePruneResultDto>("gdrive_delete_cloud_by_thread", { threadId });
  },
  async gdrivePruneCloudOlderThan(olderThanDays: number): Promise<GDrivePruneResultDto> {
    if (!isTauri()) {
      const cutoff = Date.now() - Math.max(0, olderThanDays) * 86_400_000;
      let deletedCount = 0;
      let freedBytes = 0;
      const remaining: GDriveCloudItemDto[] = [];
      for (const item of DEMO_GDRIVE_CLOUD_ITEMS) {
        if (item.cloud_synced_ts < cutoff) {
          deletedCount += 1;
          freedBytes += item.size_bytes;
        } else {
          remaining.push(item);
        }
      }
      DEMO_GDRIVE_CLOUD_ITEMS = remaining;
      emitDemoGDriveStatus();
      return {
        deleted_count: deletedCount,
        freed_bytes: freedBytes,
        failed_count: 0,
      };
    }
    return invoke<GDrivePruneResultDto>("gdrive_prune_cloud_older_than", { olderThanDays });
  },
  async onGDriveSyncStatus(handler: (status: GDriveStatusDto) => void): Promise<() => void> {
    if (!isTauri()) {
      DEMO_GDRIVE_LISTENERS.add(handler);
      return () => {
        DEMO_GDRIVE_LISTENERS.delete(handler);
      };
    }
    return listen<GDriveStatusDto>("core://gdrive-sync-status", (event) => {
      handler(event.payload);
    });
  },
};
