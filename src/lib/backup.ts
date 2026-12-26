import { open, save } from "@tauri-apps/plugin-dialog";
import { useSyncExternalStore } from "react";
import { createSubscribers } from "./appEvents";
import { desktopInvoke, type AppError } from "./ipc";
import { daysBetween, localToday } from "./localDate";
import { localMinutes, minutesClock } from "./localTime";

// BackupRuntime accepts one operation at a time. A copy or inspection can
// outlive its page. Restarts keep the lock until this process exits.
type BackupTask = "backup" | "checking" | "restoring" | "restarting";
let task: BackupTask | null = null;
const { subscribe, notify } = createSubscribers();

export function useBackupTask(enabled = true) {
  return useSyncExternalStore(subscribe, () => (enabled ? task : null));
}

export function beginBackupTask(next: BackupTask) {
  if (task) return;
  task = next;
  notify();
  return () => {
    task = null;
    notify();
  };
}

interface ForeignKeyResult {
  readonly violation_count: number;
  readonly details: readonly {
    readonly table: string;
    readonly parent: string;
    readonly foreign_key_index: number;
    readonly violation_count: number;
  }[];
  readonly omitted_violation_count: number;
}
export interface BackupFile {
  readonly destination_path: string;
  readonly file_size_bytes: number;
  readonly started_at: string;
  readonly completed_at: string;
  readonly integrity: "ok";
  readonly foreign_keys: ForeignKeyResult;
  readonly validation_policy: "manual_preserve" | "pre_migration_strict";
  readonly destination_policy: "manual" | "app_owned_no_overwrite";
  readonly engine: { readonly version: string; readonly source_id: string };
}
export interface BackupRun {
  readonly id: string;
  readonly backup_type: "manual" | "pre_migration";
  readonly destination_path: string;
  readonly status: "success" | "failed";
  readonly started_at: string;
  readonly completed_at: string;
  readonly file_size_bytes: number | null;
  readonly error_message: string | null;
  readonly created_at: string;
}
export interface BackupScreen {
  /** The latest manual attempt, which may have failed. */
  readonly last_manual_backup: BackupRun | null;
  /** The latest manual backup that saved a file; backup age counts from it. */
  readonly last_successful_backup: BackupRun | null;
  readonly restore_size_warning: AppError | null;
  readonly history_available: boolean;
}
/** A successful backup older than this many days is due for a fresh one. */
export const BACKUP_STALE_DAYS = 14;
// A restored copy only knows the history captured before it was saved.
export const BACKUP_FAILED = "Last recorded backup failed";
export const BACKUP_TOO_LARGE = "Backup too large to restore";
export const NO_BACKUP = "No backup on record";
/** A newly saved copy has its own warnings before the history refreshes. */
export const hasRestoreSizeWarning = (warnings: readonly AppError[]) =>
  warnings.some((warning) => warning.code === "restore_source_invalid");
/** Local calendar days since a backup, so one from last evening is a day old. */
export function backupAgeDays(
  completedAt: string,
  today = localToday(),
): number | null {
  const day = new Date(completedAt);
  if (Number.isNaN(day.getTime())) return null;
  return Math.max(0, daysBetween(localToday(day), today));
}
export const getBackupScreen = () =>
  desktopInvoke<BackupScreen>("get_backup_screen");
export const createManualBackup = (
  destinationPath: string | null,
  overwriteToken: string | null = null,
) =>
  desktopInvoke<BackupFile>("create_manual_backup", {
    request: {
      destination_path: destinationPath,
      overwrite_token: overwriteToken,
    },
  });
export function chooseBackupDestination(preservationFilename?: string) {
  // Suggest the time the picker opens without rereading backup history.
  const now = new Date();
  const date = localToday(now).replaceAll("-", "");
  const time = minutesClock(localMinutes(now)).replace(":", "");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  return save({
    title: "Save backup",
    defaultPath:
      preservationFilename ??
      `shift-happens-backup-${date}${time}${seconds}.sqlite`,
    filters: [{ name: "Shift Happens backup", extensions: ["sqlite"] }],
  });
}

export interface BackupScheduleSummary {
  readonly name: string;
  readonly status: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly total_shifts: number;
  readonly open_shifts: number;
}
export interface WorkspaceSummary {
  readonly employee_count: number | null;
  readonly schedule_count: number | null;
  readonly latest_schedule_end_date: string | null;
}
export interface RestorePreview extends WorkspaceSummary {
  readonly staged_id: string;
  readonly file_name: string;
  readonly source_path: string;
  readonly file_size_bytes: number;
  /** Highest database migration applied in the backup. */
  readonly schema_version: number;
  readonly current_schema_version: number;
  readonly will_migrate: boolean;
  readonly current: WorkspaceSummary | null;
  readonly schedules: readonly BackupScheduleSummary[];
  readonly employee_names: readonly string[];
  /** True when the current data is copied first; false during blocked startup,
   * when the current files are moved aside instead. */
  readonly safety_backup: boolean;
  readonly restore_backups_path: string;
}
export interface RestoreScheduled {
  readonly safety_backup: string | null;
  readonly replaced_files_folder: string;
}
export const chooseRestoreSource = () =>
  open({
    title: "Choose a Shift Happens backup",
    multiple: false,
    directory: false,
    filters: [{ name: "SQLite database", extensions: ["sqlite", "db"] }],
  });
/** Copies and checks the backup; success is `requires_confirmation`. */
export const stageDatabaseRestore = (sourcePath: string) =>
  desktopInvoke<RestorePreview>("stage_database_restore", {
    request: { source_path: sourcePath },
  });
/** A lost response is safe. Startup also removes abandoned staging files. */
export function discardRestorePreview(stagedId: string) {
  void desktopInvoke<RestorePreview>("stage_database_restore", {
    request: { source_path: null, discard_staged_id: stagedId },
  }).catch(() => undefined);
}
/** The app restarts on success, and on a failure after the data was closed,
 * whose error has the `restarting` stage. */
export const applyDatabaseRestore = (stagedId: string) =>
  desktopInvoke<RestoreScheduled>("apply_database_restore", {
    request: { staged_id: stagedId },
  });
