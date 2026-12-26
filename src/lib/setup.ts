import { mondayFirst as weekdays, shortMonths } from "./calendar";
import { listEmployees } from "./employees";
import { describeError } from "./errors";
import { commandOutcome, getSetupReadiness } from "./generation";
import { holidaysPath, readHolidayCollisions } from "./holidays";
import {
  getSettings,
  readCommandResult,
  type ErrorCode,
  type SettingView,
} from "./ipc";
import {
  calendarMonthRange,
  daysInMonth,
  localToday,
  formatLocalDate,
  parseLocalDate,
} from "./localDate";
import { listCoverageTemplates } from "./positionsCoverage";
import { policyFromSettings } from "./schedulingPolicy";
import { listShiftTemplates } from "./shiftTemplates";

type SetupState = "ok" | "warn" | "blocking";
export interface SetupItem {
  readonly key:
    "settings" | "employees" | "shift_templates" | "coverage" | "holidays";
  readonly title: string;
  readonly path: string;
  readonly detail: string;
  readonly state: SetupState;
  readonly tag: string;
}

/** What to do next: what blocks a draft first, then the rest in order. */
export const nextSetupItem = (items: readonly SetupItem[]) =>
  items.find((item) => item.state === "blocking") ??
  items.find((item) => item.state !== "ok");

interface SetupDetails {
  readonly activeEmployeeCount: number | null;
  readonly settings: readonly SettingView[] | null;
}

/**
 * What a manager still needs before building a useful draft. Readiness is
 * checked for the current calendar month, whatever dates the draft gets;
 * include the entire month in the holiday check, even after it has started.
 */
export async function loadSetupStatus(
  today = localToday(),
  known?: SetupDetails,
): Promise<readonly SetupItem[]> {
  const parsedToday = parseLocalDate(today);
  const yearAhead = parsedToday.ok
    ? {
        ok: true as const,
        value: {
          year: parsedToday.value.year + 1,
          month: parsedToday.value.month,
          day: Math.min(
            parsedToday.value.day,
            daysInMonth(parsedToday.value.year + 1, parsedToday.value.month),
          ),
        },
      }
    : null;
  const month = calendarMonthRange(today.slice(0, 7));
  if (!month.ok || !yearAhead?.ok)
    throw new Error("Today's date could not be read.");
  const [templates, coverage, readiness, collisions] = await Promise.all([
    listShiftTemplates("active"),
    listCoverageTemplates("active"),
    getSetupReadiness(month.value.start_date, month.value.end_date),
    readHolidayCollisions({
      kind: "range",
      start_date: month.value.start_date,
      end_date: formatLocalDate(yearAhead.value),
    }),
  ]);
  const templateCount = readCommandResult(templates).length;
  const defaults = new Set(
    readCommandResult(coverage)
      .filter((template) => template.is_default)
      .map((template) => template.day_type),
  );
  const defaultCount = weekdays.filter((day) => defaults.has(day)).length;
  const { collision_count: collisionCount, collisions: overlaps } =
    readCommandResult(collisions);
  const ready = commandOutcome(readiness);
  const blocker: ErrorCode | null = ready.error?.code ?? null;
  const anchorRequired =
    blocker === "two_week_anchor_required" ||
    (ready.data?.two_week_anchor_required ?? false);
  const coverageBlocked =
    blocker?.startsWith("coverage_") ||
    blocker === "invalid_required_count" ||
    blocker === "duplicate_planned_slot";
  const coverageDate = coverageBlocked && ready.error?.context.key;
  const limit = ready.error?.context.limit_kind;
  const rosterError =
    blocker === "generation_input_limit_exceeded" && limit === "employee_rows"
      ? ready.error?.context
      : undefined;
  const employeeLimit = rosterError?.limit;
  // Shorter drafts can avoid these limits. The active roster applies to every draft.
  const monthTooLarge =
    limit === "candidate_evaluations" || limit === "planned_slots";
  if (
    ready.error &&
    !coverageBlocked &&
    !monthTooLarge &&
    employeeLimit === undefined &&
    blocker !== "holiday_collision" &&
    blocker !== "two_week_anchor_required"
  ) {
    throw new Error(describeError(ready.error));
  }
  // A roster error includes the full active count. Inbox already has both
  // details when another blocker prevents readiness from returning them.
  const { active_employee_count: employeeCount, two_week_anchor_date: anchor } =
    ready.data ??
    (await blockedSetupDetails(known, rosterError?.observed_count));
  const { year, month: lastMonth, day } = yearAhead.value;
  const windowLabel = `from this month through ${shortMonths[lastMonth - 1]} ${day}, ${year}`;
  return [
    {
      key: "settings",
      title: "Rules",
      path: "/rules",
      detail: anchor
        ? "The start of the work week and of the pay period are set."
        : anchorRequired
          ? "Set the first day of a pay period before you build a draft."
          : "Set the day your work week starts and the first day of a pay period.",
      state: anchor ? "ok" : anchorRequired ? "blocking" : "warn",
      tag: anchor
        ? "Ready"
        : anchorRequired
          ? "Required"
          : "Pay period not set",
    },
    {
      key: "employees",
      title: "People",
      path: "/employees",
      detail:
        employeeLimit !== undefined
          ? `${employeeCount.toLocaleString()} people are active. Drafts support up to ${employeeLimit.toLocaleString()}. Mark people you no longer schedule as inactive.`
          : employeeCount > 0
            ? `${employeeCount} active ${employeeCount === 1 ? "person" : "people"}.`
            : "Add your people so a new draft can give them shifts.",
      state:
        employeeLimit !== undefined
          ? "blocking"
          : employeeCount > 0
            ? "ok"
            : "warn",
      tag:
        employeeLimit !== undefined
          ? "Over limit"
          : employeeCount > 0
            ? "Configured"
            : "Add staff",
    },
    {
      key: "shift_templates",
      title: "Shifts",
      path: "/shift-templates",
      detail:
        templateCount > 0
          ? `${templateCount} active ${templateCount === 1 ? "shift" : "shifts"} ready.`
          : "Add the shift times your department schedules.",
      state: templateCount > 0 ? "ok" : "warn",
      tag: templateCount > 0 ? "Configured" : "None active",
    },
    {
      key: "coverage",
      title: "Weekly needs",
      path:
        coverageDate && parseLocalDate(coverageDate).ok
          ? `/positions-coverage?date=${coverageDate}`
          : "/positions-coverage",
      detail: coverageBlocked
        ? (ready.error?.message ?? "Review how many people each day needs.")
        : `${defaultCount} of 7 weekdays say how many people they need.`,
      state: coverageBlocked ? "blocking" : defaultCount < 7 ? "warn" : "ok",
      tag: coverageBlocked ? "Required" : `${defaultCount}/7 days`,
    },
    {
      key: "holidays",
      title: "Holidays",
      path: holidaysPath(
        blocker === "holiday_collision" ? ready.error?.context.key : undefined,
        overlaps[0]?.date,
      ),
      detail:
        collisionCount === 0
          ? `No overlapping holidays ${windowLabel}.`
          : `${collisionCount} ${collisionCount === 1 ? "date has" : "dates have"} overlapping holidays ${windowLabel}.`,
      state:
        blocker === "holiday_collision"
          ? "blocking"
          : collisionCount > 0
            ? "warn"
            : "ok",
      tag:
        blocker === "holiday_collision"
          ? "Required"
          : collisionCount === 0
            ? "Ready"
            : `${collisionCount} ${collisionCount === 1 ? "overlap" : "overlaps"}`,
    },
  ];
}

async function blockedSetupDetails(known?: SetupDetails, rosterCount?: number) {
  const [activeEmployeeCount, settings] = await Promise.all([
    rosterCount ??
      known?.activeEmployeeCount ??
      listEmployees("active", null, "", { omit_notes: true }).then(
        (result) => readCommandResult(result).length,
      ),
    known?.settings ?? getSettings().then(readCommandResult),
  ]);
  return {
    active_employee_count: activeEmployeeCount,
    two_week_anchor_date: policyFromSettings(settings).twoWeekAnchorDate,
  };
}
