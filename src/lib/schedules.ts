import { groupBy } from "./grouping";
import { compareMetadataInstants, type RecordMetadata } from "./records";
import { daysBetween, moveDate, windowDate } from "./localDate";
import { formatLocalTimestamp } from "./fileDetails";
import {
  desktopInvoke,
  type AppError,
  type ErrorCode,
  type SettingView,
} from "./ipc";
import { ownName, planLabel } from "../year/yearPlan";
import type { DayType } from "./positionsCoverage";
import type { TimeOfDay } from "./employees";
import type { CoverageBehavior, HolidaySet } from "./holidays";
import { forgetScheduleChanges } from "./recentChanges";

type ScheduleStatus = "draft" | "final";

/** Retrying with the same schedule revision or shift cannot recover these. */
export function needsScheduleReload(code: ErrorCode | undefined) {
  return (
    code === "stale_revision" ||
    code === "history_stale" ||
    code === "schedule_read_only" ||
    code === "record_archived" ||
    code === "not_found"
  );
}

export type ScheduleFilter =
  | "non_archived"
  | "draft"
  | "final"
  | "all_finals"
  | "archived"
  | "current"
  | "all";
export interface Schedule extends RecordMetadata {
  readonly name: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly status: ScheduleStatus;
  readonly notes: string | null;
  /** Set by finalization and kept after reopening. */
  readonly finalized_once: boolean;
  readonly published_on: string | null;
  readonly has_published_roster: boolean;
}

export function canCopyWeek(schedule: Schedule) {
  return moveDate(schedule.end_date, -6) >= schedule.start_date;
}

/** Null turns reminders off. A lead of zero means the start date itself. */
export function publicationLead(settings: readonly SettingView[]) {
  const lead = settings.find((s) => s.key === "publication_lead_days")?.value;
  return lead?.kind === "integer" ? lead.value : null;
}

/** Both the Inbox and Due soon include late drafts until their last day. */
export function draftDeadlines(
  schedules: readonly Schedule[],
  lead: number,
  today: string,
) {
  const through = windowDate(today, 7);
  const deadlines = new Map<string, string>();
  for (const plan of schedules) {
    if (plan.archived_at || plan.status !== "draft" || plan.end_date < today)
      continue;
    const deadline = moveDate(plan.start_date, -lead);
    if (deadline && deadline <= through) deadlines.set(plan.id, deadline);
  }
  return deadlines;
}

/** Opens one schedule in the Schedule workspace. */
export const scheduleHref = (id: string) => `/?id=${encodeURIComponent(id)}`;

export type PlanChoice = Pick<
  Schedule,
  | "id"
  | "name"
  | "status"
  | "start_date"
  | "end_date"
  | "created_at"
  | "revision"
> & { readonly archived_at?: string | null };

/** Same-name drafts and finals may cover identical dates. Keep ordinary
 * choices short, and distinguish copies even if created in the same second. */
export function planChoiceDetails(plans: readonly PlanChoice[]) {
  const groups = groupBy(
    plans,
    ({ name, status, start_date, end_date, archived_at }) =>
      JSON.stringify([
        ownName({
          name: name.normalize("NFC").replace(/\s+/gu, " "),
          start_date,
          end_date,
        }),
        status,
        start_date,
        end_date,
        Boolean(archived_at),
      ]),
  );
  const details = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort(
      (a, b) =>
        compareMetadataInstants(a.created_at, b.created_at) ||
        a.id.localeCompare(b.id),
    );
    group.forEach((plan, i) => {
      details.set(
        plan.id,
        `#${i + 1} · Created ${formatLocalTimestamp(plan.created_at)}`,
      );
    });
  }
  return details;
}

/** A destination in a list that can contain both drafts and finals. */
export function planChoiceLabel(plan: Schedule, detail: string | undefined) {
  return [planLabel(plan), plan.status === "draft" ? "Draft" : "Final", detail]
    .filter(Boolean)
    .join(" · ");
}

export type CurrentSchedule =
  | { readonly kind: "none"; readonly setting_revision: number }
  | {
      readonly kind: "current";
      readonly setting_revision: number;
      readonly schedule: Schedule;
    }
  | {
      readonly kind: "stale_setting";
      readonly setting_revision: number;
      readonly schedule_id: string;
    };
export interface Assignment {
  readonly id: string;
  readonly schedule_id: string;
  readonly schedule_date: string;
  readonly operational_day_label: string;
  readonly actual_start_datetime: string;
  readonly actual_end_datetime: string;
  readonly coverage_template_id: string;
  readonly coverage_template_seed_key_snapshot: string | null;
  readonly coverage_template_name_snapshot: string;
  readonly coverage_day_type_snapshot: DayType;
  /** Null for a shift added to a draft outside its coverage. */
  readonly coverage_item_id: string | null;
  readonly coverage_item_seed_key_snapshot: string | null;
  readonly coverage_item_display_snapshot: string | null;
  readonly coverage_sort_order_snapshot: number;
  readonly coverage_required_count_snapshot: number;
  readonly coverage_slot_index_snapshot: number;
  readonly coverage_start_offset_snapshot: number;
  readonly coverage_end_offset_snapshot: number;
  readonly shift_position_id: string;
  readonly position_seed_key_snapshot: string | null;
  readonly position_name_snapshot: string;
  readonly position_display_snapshot: string | null;
  readonly shift_template_id: string;
  readonly shift_seed_key_snapshot: string | null;
  readonly shift_name_snapshot: string;
  readonly shift_display_snapshot: string | null;
  readonly shift_start_snapshot: string;
  readonly shift_end_snapshot: string;
  readonly shift_category_snapshot: TimeOfDay;
  readonly shift_color_snapshot: string | null;
  readonly shift_lunch_minutes_snapshot: number;
  readonly shift_paid_minutes_snapshot: number;
  readonly shift_recovery_snapshot: boolean;
  readonly shift_night_snapshot: boolean;
  readonly holiday_id: string | null;
  readonly holiday_seed_key_snapshot: string | null;
  readonly holiday_name_snapshot: string | null;
  readonly holiday_set_snapshot: HolidaySet | null;
  readonly holiday_coverage_behavior_snapshot: CoverageBehavior | null;
  readonly assigned_employee_id: string | null;
  readonly employee_first_name_snapshot: string | null;
  readonly employee_last_name_snapshot: string | null;
  readonly employee_display_name_snapshot: string | null;
  /** Manager-facing disambiguation only. Never saved as a snapshot. */
  readonly roster_label?: string;
  readonly staff_copy_label?: string;
  /** Only present when another position shares the same short code. */
  readonly roster_position_label?: string;
  readonly locked: boolean;
  readonly open_shift: boolean;
  readonly manually_edited: boolean;
  readonly assignment_source: "generated" | "manual";
  readonly notes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly revision: number;
}
export const listSchedules = (filter: ScheduleFilter = "non_archived") =>
  desktopInvoke<readonly Schedule[]>("list_schedules", { request: { filter } });
export const getSchedule = (id: string) =>
  desktopInvoke<Schedule>("get_schedule", { request: { id } });
export const listAssignments = (
  id: string,
  carry_in_date?: string,
  expected_revision?: number,
) =>
  desktopInvoke<readonly Assignment[]>("list_schedule_assignments", {
    request: { id, carry_in_date, expected_revision },
  });
/** Only the operational dates needed by a partial view, at the listed revision. */
export const listAssignmentsBetween = (
  plan: Schedule,
  first: string,
  last: string,
) =>
  desktopInvoke<readonly Assignment[]>("list_schedule_assignments", {
    request: {
      id: plan.id,
      date_range: [first, last],
      expected_revision: plan.revision,
    },
  });
/** Read a schedule's distinct operational dates in one request, in board order. */
export function listAssignmentsOn(plan: Schedule, dates: readonly string[]) {
  const first = dates[0];
  const last = dates.at(-1);
  if (
    first &&
    last &&
    daysBetween(first, last) + 1 === dates.length &&
    dates.every((date, i) => !i || dates[i - 1]! < date)
  )
    return listAssignmentsBetween(plan, first, last);
  return desktopInvoke<readonly Assignment[]>("list_schedule_assignments", {
    request: { id: plan.id, dates, expected_revision: plan.revision },
  });
}
export const listEmployeeAssignments = (plan: Schedule, employeeId: string) =>
  desktopInvoke<readonly Assignment[]>("list_schedule_assignments", {
    request: {
      id: plan.id,
      employee_id: employeeId,
      expected_revision: plan.revision,
    },
  });
export interface SavedShiftCount {
  readonly schedule_id: string;
  readonly open: number;
  readonly total: number;
}
/** Counts the shifts without loading them. A deleted schedule has no count. */
export const getShiftCounts = (ids: readonly string[]) =>
  desktopInvoke<readonly SavedShiftCount[]>("get_shift_counts", {
    request: { schedule_ids: ids },
  });
export const getCurrentSchedule = () =>
  desktopInvoke<CurrentSchedule>("get_current_schedule");
export const setCurrentSchedule = (
  scheduleId: string,
  expectedSettingRevision: number,
) =>
  desktopInvoke<CurrentSchedule>("set_current_schedule", {
    request: {
      schedule_id: scheduleId,
      expected_setting_revision: expectedSettingRevision,
    },
  });
export const clearCurrentSchedule = (expectedSettingRevision: number) =>
  desktopInvoke<CurrentSchedule>("clear_current_schedule", {
    request: { expected_setting_revision: expectedSettingRevision },
  });
export function historyUnavailable(warnings?: readonly AppError[]) {
  return (
    warnings?.some((warning) => warning.code === "history_unavailable") ?? false
  );
}

export const updateSchedule = (
  id: string,
  expectedRevision: number,
  name: string,
  notes: string | null,
) =>
  desktopInvoke<Schedule>(
    "update_schedule",
    { request: { id, expected_revision: expectedRevision, name, notes } },
    // Only the name and notes can change. Neither is a validation input.
    () => ({ findings: true }),
  );
/** Publication dates can change without a new schedule revision. Check both. */
export const updateRosterPublication = (
  schedule: Schedule,
  expectedDate: string | null,
  publishedOn: string | null,
) =>
  desktopInvoke<string | null>("update_roster_publication", {
    request: {
      schedule_id: schedule.id,
      expected_revision: schedule.revision,
      expected_date: expectedDate,
      published_on: publishedOn,
    },
  });
export const reopenSchedule = (id: string, expectedRevision: number) =>
  desktopInvoke<Schedule>("reopen_schedule", {
    request: { id, expected_revision: expectedRevision, confirmed: true },
  });
export const archiveSchedule = (
  id: string,
  expectedRevision: number,
  keep?: { readonly id: string; readonly expectedRevision: number },
) =>
  desktopInvoke<Schedule>("archive_schedule", {
    request: keep
      ? {
          id,
          expected_revision: expectedRevision,
          keep_schedule_id: keep.id,
          keep_expected_revision: keep.expectedRevision,
        }
      : { id, expected_revision: expectedRevision },
  });

/** Only a draft that was never finalized can be deleted. Final schedules, and
 * drafts reopened after finalizing, are kept as records; archive those. */
export const canDeleteSchedule = (schedule: Schedule) =>
  schedule.status === "draft" && !schedule.finalized_once;
/** The preview (`requires_confirmation`, nothing changed) and the committed
 * deletion (`success`) share this shape. */
export interface ScheduleDeletion {
  readonly id: string;
  readonly name: string;
  readonly assignment_count: number;
  readonly is_current: boolean;
  /** True only after a committed deletion that cleared the current selection. */
  readonly cleared_current: boolean;
}
// Back and Forward can revisit a draft from before it was discarded or
// replaced. Remember only successful deletions in this window's lifetime.
const deletedSchedules = new Set<string>();
export const wasScheduleDeleted = (id: string) => deletedSchedules.has(id);

/** Call with `confirmed: false` first for the preview, then `true` to delete.
 * A blocked result carries "Schedules that were finalized are kept as records.
 * Archive it instead." */
export const deleteSchedule = async (
  id: string,
  expectedRevision: number,
  confirmed: boolean,
) => {
  const result = await desktopInvoke<ScheduleDeletion>("delete_schedule", {
    request: { id, expected_revision: expectedRevision, confirmed },
  });
  if (confirmed && result.status === "success") {
    deletedSchedules.add(id);
    forgetScheduleChanges(id);
  }
  return result;
};

interface ScheduleSummary {
  readonly schedule: Schedule;
  readonly open_shift_count: number | null;
}
export interface DashboardData {
  readonly archived_count: number | null;
  readonly employee_minutes: Readonly<Record<string, number>> | null;
  /** Occupied operational dates, with time shared between shifts paid once. */
  readonly employee_days?: Readonly<
    Record<
      string,
      Readonly<Record<string, readonly [minutes: number, shifts: number]>>
    >
  >;
  readonly current: CurrentSchedule;
  readonly shown: ScheduleSummary | null;
  readonly recent: readonly ScheduleSummary[];
  readonly older: readonly Schedule[];
}
export const getScheduleDashboard = (view: "workspace" | "staff") =>
  desktopInvoke<DashboardData>("get_schedule_dashboard", {
    includeOlder: view === "workspace",
    includeEmployeeMinutes: view === "staff",
    includeOpenCounts: view === "workspace",
  });
