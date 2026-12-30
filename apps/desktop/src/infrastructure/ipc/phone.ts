import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
    AdbEnvStatusDto,
    AdbMediaSyncOptionsDto,
    AdbMediaSyncProgressDto,
    AdbScanOptionsDto,
    AdbScanSummaryDto,
    AdbToolsInstallProgressDto, DetectedZaloMediaDirDto, LocalMediaRelinkProgressDto, PhoneSyncStartOptionsDto,
    PhoneSyncStatusDto, PhotoSyncCoverageDto, RecentMediaCacheStatusDto
} from "../../types";

import { isTauri } from "./runtime.ts";

export function createPhoneIpc(getThreadCount: () => number) {
  return {
    async phoneSyncGetStatus(): Promise<PhoneSyncStatusDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "idle",
          conversations_total: 0,
          conversations_done: 0,
          messages_imported: 0,
          messages_skipped: 0,
          batches_done: 0,
          error_message: null,
          has_temp_key: false,
          last_sync_ts: null,
          started_at_ms: null,
          elapsed_ms: null,
        };
      }
      return invoke<PhoneSyncStatusDto>("phone_sync_get_status");
    },

    async phoneSyncStart(options?: PhoneSyncStartOptionsDto): Promise<PhoneSyncStatusDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "done",
          conversations_total: getThreadCount(),
          conversations_done: getThreadCount(),
          messages_imported: 0,
          messages_skipped: 0,
          batches_done: 1,
          error_message: null,
          has_temp_key: false,
          last_sync_ts: Date.now(),
          started_at_ms: Date.now(),
          elapsed_ms: 120,
        };
      }
      return invoke<PhoneSyncStatusDto>("phone_sync_start", { options: options ?? null });
    },

    async phoneSyncCancel(): Promise<PhoneSyncStatusDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "cancelled",
          conversations_total: 0,
          conversations_done: 0,
          messages_imported: 0,
          messages_skipped: 0,
          batches_done: 0,
          error_message: null,
          has_temp_key: false,
          last_sync_ts: null,
          started_at_ms: null,
          elapsed_ms: null,
        };
      }
      return invoke<PhoneSyncStatusDto>("phone_sync_cancel");
    },

    async onPhoneSyncStatus(cb: (status: PhoneSyncStatusDto) => void): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<PhoneSyncStatusDto>("core://phone-sync-status", (event) => {
        cb(event.payload);
      });
    },

    async phoneSyncDetectMediaDirs(): Promise<DetectedZaloMediaDirDto[]> {
      if (!isTauri()) {
        return [];
      }
      return invoke<DetectedZaloMediaDirDto[]>("phone_sync_detect_media_dirs");
    },

    async phoneSyncPickMediaDir(): Promise<string | null> {
      if (!isTauri()) {
        return null;
      }
      return invoke<string | null>("phone_sync_pick_media_dir");
    },

    async phoneSyncRelinkLocalMedia(dirs: string[]): Promise<LocalMediaRelinkProgressDto> {
      if (!isTauri()) {
        return {
          phase: "done",
          scanned_files: 0,
          checked_messages: 0,
          total_messages: 0,
          already_cached: 0,
          relinked: 0,
          skipped_unmatched: 0,
          errors: 0,
          done: true,
        };
      }
      return invoke<LocalMediaRelinkProgressDto>("phone_sync_relink_local_media", { dirs });
    },

    async onPhoneRelinkProgress(
      cb: (progress: LocalMediaRelinkProgressDto) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<LocalMediaRelinkProgressDto>("core://phone-relink-progress", (event) => {
        cb(event.payload);
      });
    },

    async phoneSyncCancelRelink(): Promise<boolean> {
      if (!isTauri()) {
        return false;
      }
      return invoke<boolean>("phone_sync_cancel_relink");
    },

    async phoneSyncGetPhotoCoverage(): Promise<PhotoSyncCoverageDto> {
      if (!isTauri()) {
        return {
          total_photos: 0,
          cached_local_photos: 0,
          recent_uncached_photos: 0,
          older_uncached_photos: 0,
          cloud_backed_photos: 0,
          vault_used_bytes: 0,
          vault_quota_mb: 4096,
          quota_near_limit: false,
          gdrive_connected: false,
          total_media: 0,
          cached_local_media: 0,
          cached_local_files: 0,
          cached_local_videos: 0,
          cached_local_voices: 0,
          recent_uncached_media: 0,
          recent_uncached_files: 0,
          recent_uncached_videos: 0,
          recent_uncached_voices: 0,
          cloud_alive_uncached_media: 0,
          older_expired_uncached_media: 0,
          cloud_backed_media: 0,
          protected_history_bytes: 0,
          evictable_cache_bytes: 0,
        };
      }
      return invoke<PhotoSyncCoverageDto>("phone_sync_get_photo_coverage");
    },

    async phoneSyncRecentMediaCacheStatus(): Promise<RecentMediaCacheStatusDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "idle",
          total: 0,
          processed: 0,
          cached: 0,
          expired: 0,
          failed: 0,
          skipped_too_large: 0,
          paused_quota: false,
          error_message: null,
        };
      }
      return invoke<RecentMediaCacheStatusDto>("phone_sync_recent_media_cache_status");
    },

    async phoneSyncStartRecentMediaCache(): Promise<RecentMediaCacheStatusDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "done",
          total: 0,
          processed: 0,
          cached: 0,
          expired: 0,
          failed: 0,
          skipped_too_large: 0,
          paused_quota: false,
          error_message: null,
        };
      }
      return invoke<RecentMediaCacheStatusDto>("phone_sync_start_recent_media_cache");
    },

    async phoneSyncCancelRecentMediaCache(): Promise<RecentMediaCacheStatusDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "cancelled",
          total: 0,
          processed: 0,
          cached: 0,
          expired: 0,
          failed: 0,
          skipped_too_large: 0,
          paused_quota: false,
          error_message: null,
        };
      }
      return invoke<RecentMediaCacheStatusDto>("phone_sync_cancel_recent_media_cache");
    },

    async onRecentMediaCacheStatus(
      cb: (status: RecentMediaCacheStatusDto) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<RecentMediaCacheStatusDto>("core://recent-media-cache-status", (event) => {
        cb(event.payload);
      });
    },

    async phoneSyncAdbEnvStatus(): Promise<AdbEnvStatusDto> {
      if (!isTauri()) {
        return {
          adb_available: false,
          adb_path: null,
          server_running: false,
          devices: [],
          error_message: null,
        };
      }
      return invoke<AdbEnvStatusDto>("phone_sync_adb_env_status");
    },

    async phoneSyncAdbInstallTools(): Promise<AdbEnvStatusDto> {
      if (!isTauri()) {
        return {
          adb_available: false,
          adb_path: null,
          server_running: false,
          devices: [],
          error_message: null,
        };
      }
      return invoke<AdbEnvStatusDto>("phone_sync_adb_install_tools");
    },

    async phoneSyncAdbScan(options: AdbScanOptionsDto): Promise<AdbScanSummaryDto> {
      if (!isTauri()) {
        return {
          serial: options.serial,
          remote_total_files: 0,
          remote_photos: 0,
          remote_videos: 0,
          remote_files: 0,
          remote_cache_files: 0,
          matched_photos: 0,
          matched_thumbnails: 0,
          missing_photos: 0,
          matched_videos: 0,
          matched_files: 0,
          matched_total: 0,
          already_cached: 0,
          estimated_vault_mb: 0,
          top_threads: [],
        };
      }
      return invoke<AdbScanSummaryDto>("phone_sync_adb_scan", { options });
    },

    async phoneSyncAdbStatus(): Promise<AdbMediaSyncProgressDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "idle",
          serial: "",
          total_matched: 0,
          processed: 0,
          imported: 0,
          already_cached: 0,
          failed: 0,
          bytes_transferred: 0,
          sync_to_gdrive: false,
          done: false,
          cancelled: false,
          error_message: null,
        };
      }
      return invoke<AdbMediaSyncProgressDto>("phone_sync_adb_status");
    },

    async phoneSyncAdbStart(options: AdbMediaSyncOptionsDto): Promise<AdbMediaSyncProgressDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "done",
          serial: options.serial,
          total_matched: 0,
          processed: 0,
          imported: 0,
          already_cached: 0,
          failed: 0,
          bytes_transferred: 0,
          sync_to_gdrive: Boolean(options.sync_to_gdrive),
          done: true,
          cancelled: false,
          error_message: null,
        };
      }
      return invoke<AdbMediaSyncProgressDto>("phone_sync_adb_start", { options });
    },

    async phoneSyncAdbCancel(): Promise<AdbMediaSyncProgressDto> {
      if (!isTauri()) {
        return {
          active: false,
          phase: "cancelled",
          serial: "",
          total_matched: 0,
          processed: 0,
          imported: 0,
          already_cached: 0,
          failed: 0,
          bytes_transferred: 0,
          sync_to_gdrive: false,
          done: true,
          cancelled: true,
          error_message: null,
        };
      }
      return invoke<AdbMediaSyncProgressDto>("phone_sync_adb_cancel");
    },

    async onPhoneAdbProgress(
      cb: (progress: AdbMediaSyncProgressDto) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<AdbMediaSyncProgressDto>("core://phone-adb-progress", (event) => {
        cb(event.payload);
      });
    },

    async onPhoneAdbToolsProgress(
      cb: (progress: AdbToolsInstallProgressDto) => void,
    ): Promise<() => void> {
      if (!isTauri()) {
        return () => {};
      }
      return listen<AdbToolsInstallProgressDto>("core://phone-adb-tools-progress", (event) => {
        cb(event.payload);
      });
    },
  };
}
