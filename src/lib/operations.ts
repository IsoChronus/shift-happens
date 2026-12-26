import { emitAppEvent } from "./appEvents";
import { describeError, describeWarnings } from "./errors";
import type { CommandResult } from "./ipc";

function objectFields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

/** These edits affect eligibility without changing shifts or staff. */
export function changesOnlyAvailability(command: string) {
  return (
    command.endsWith("_pto_entry") ||
    command.endsWith("_availability_entry") ||
    command === "create_availability_series"
  );
}

/** Cache decisions made from a successful write and its original record. */
export type UnchangedData<T> = (saved: T) => {
  findings?: boolean | ((scheduleId: string) => boolean);
  staffNames?: boolean;
  weeklyLines?: boolean;
};

export function reportOperation<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  result: CommandResult<T>,
  origin: string,
  started: number,
  unchanged?: UnchangedData<T>,
) {
  const record = objectFields(args?.request);
  const outcome = objectFields("data" in result ? result.data : null);
  const schedule = objectFields(outcome.schedule);
  const keep = result.status === "success" ? unchanged?.(result.data) : null;
  // Still report these operations to the app shell, but leave active
  // editors and their validation results alone. A restore only schedules
  // the swap for the restart it triggers, so nothing here needs reloading.
  const changesRecords =
    !command.startsWith("export_") &&
    command !== "create_manual_backup" &&
    command !== "stage_database_restore" &&
    command !== "apply_database_restore" &&
    !(
      command === "update_manager_setting" &&
      (record.key === "theme_preference" || record.key === "welcome_completed")
    );
  emitAppEvent("operation", {
    command,
    changesRecords,
    keepStaffNames: keep?.staffNames ?? false,
    keepWeeklyLines: keep?.weeklyLines ?? false,
    changesBackupHistory:
      command === "create_manual_backup" &&
      result.status !== "canceled" &&
      result.status !== "requires_overwrite",
    changesAvailability:
      changesOnlyAvailability(command) ||
      command === "create_schedule_import" ||
      command === "delete_employee" ||
      record.call_off != null,
    origin,
    started,
    status: result.status,
    id:
      [
        record.schedule_id,
        record.id,
        record.employee_id,
        record.key,
        outcome.schedule_id,
        schedule.id,
        outcome.id,
        command === "create_manual_backup" && "error" in result
          ? result.error.context.id
          : undefined,
        record.destination_path,
      ].find((id): id is string => typeof id === "string") ?? null,
    message:
      "error" in result
        ? describeError(result.error)
        : result.status === "success"
          ? describeWarnings(result.warnings) || null
          : null,
  });
  // Switching the current schedule only updates a pointer. Keep the
  // displayed schedule's findings, especially on manually checked schedules.
  const preference =
    command === "set_current_schedule" ||
    command === "clear_current_schedule" ||
    command === "update_roster_publication" ||
    command === "save_accepted_findings" ||
    command === "remove_accepted_findings" ||
    (command === "update_manager_setting" &&
      record.key === "publication_lead_days");
  if (result.status === "success" && changesRecords && !preference) {
    const findings = keep?.findings;
    emitAppEvent("data-changed", {
      command,
      keepFindings:
        typeof findings === "function" ? findings : () => findings === true,
    });
  }
}
