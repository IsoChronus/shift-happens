import { describeError } from "./errors";
import { desktopInvoke, type AppError } from "./ipc";
import type { BackupFile } from "./backup";

export type StartupClassification =
  | "new_database"
  | "uninitialized_empty_database"
  | "current"
  | "pending"
  | "database_file_set_inconsistent"
  | "database_access_error"
  | "migration_metadata_missing"
  | "failed_or_dirty_migration"
  | "checksum_mismatch"
  | "newer_or_unknown_migration"
  | "database_integrity_error";

export interface StartupReport {
  readonly version: string;
  readonly database_path: string | null;
  readonly classification: StartupClassification;
  readonly reasons: readonly StartupClassification[];
  readonly ready: boolean;
  readonly error: AppError | null;
  readonly pre_migration_backup: {
    readonly status: "not_attempted" | "success" | "failed";
    readonly path: string | null;
    readonly error: AppError | null;
  };
  readonly preservation_available: boolean;
  readonly preservation_unavailable_reason: string | null;
  readonly preservation_filename: string | null;
  readonly warnings: readonly AppError[];
  /** Outcome of a restore that this startup handled, if one was pending. */
  readonly restore: RestoreOutcome | null;
  /** First launch: no database yet, and none is made until the manager
   * chooses to create it. */
  readonly needs_creation: boolean;
}

export interface RestoreOutcome {
  readonly status: "applied" | "abandoned";
  readonly source_name: string | null;
  /** Copy of the previous data saved before restoring (running app only). */
  readonly safety_backup: string | null;
  /** Folder holding the previous database files after they were moved aside. */
  readonly replaced_dir: string | null;
  /** The backup was upgraded to this version's database layout. */
  readonly migrated: boolean;
  readonly completed_at: string | null;
}

/** restore::abandon puts a generic failure first. The named restore notice
 * covers that warning only when it is shown and there are no extra details. */
export function startupWarnings(
  warnings: readonly AppError[],
  shownRestore: RestoreOutcome | null,
) {
  return warnings.flatMap((warning, index) => {
    const message = describeError(warning);
    if (
      index === 0 &&
      shownRestore?.status === "abandoned" &&
      warning.code === "restore_failed" &&
      message === warning.message
    )
      return [];
    return [message];
  });
}

export const classificationLabels: Record<StartupClassification, string> = {
  new_database: "New database",
  uninitialized_empty_database: "Empty database file",
  current: "Up to date",
  pending: "Ready to upgrade",
  database_file_set_inconsistent: "Unexpected or changed database files",
  database_access_error: "Database couldn't be read",
  migration_metadata_missing: "Database version history is missing",
  failed_or_dirty_migration: "Previous database upgrade didn't finish",
  checksum_mismatch: "Database doesn't match this version of Shift Happens",
  newer_or_unknown_migration: "Database was created by a newer version",
  database_integrity_error: "Database failed its integrity check",
};

export const getStartupStatus = () =>
  desktopInvoke<StartupReport>("get_startup_status");
export const retryStartup = () => desktopInvoke<null>("retry_startup");
/** Returns the new startup report: ready, or blocked if creation failed. */
export const createDatabase = () =>
  desktopInvoke<StartupReport>("create_database");
export const savePreservationBackup = (
  destinationPath: string | null,
  overwriteToken: string | null = null,
) =>
  desktopInvoke<BackupFile>("save_preservation_backup", {
    request: {
      destination_path: destinationPath,
      overwrite_token: overwriteToken,
    },
  });
