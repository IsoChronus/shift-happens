import { useSyncExternalStore } from "react";
import { onLocalMinute } from "../hooks/useLocalToday";
import { onAppEvent } from "../lib/appEvents";
import { formatHours } from "../lib/duration";
import {
  followingHolidayYears,
  holidaysPath,
  listHolidays,
} from "../lib/holidays";
import { getSettings, readCommandResult } from "../lib/ipc";
import { localToday } from "../lib/localDate";
import { isActive } from "../lib/records";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { setShellSetupAlert } from "../lib/shellStatus";
import { listShiftTemplates } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { loadWeeklySummary } from "../shift-templates/shiftUsage";

/** The line under one entry of the Setup list. */
export interface SetupLine {
  readonly text?: string;
  /** Compact inline count shown in the horizontal sub-nav tab. */
  readonly short?: string;
  /** Actionable issue that warrants a sub-nav badge. */
  readonly alert?: string;
  /** Severity tier: only "error" and "warn" raise shell/tab badges. */
  readonly severity?: "error" | "warn" | "info";
  /** Non-alarming informational detail (e.g., standby templates not in weekly needs). */
  readonly note?: string;
}

const loaders = {
  shifts: async (
    weekly: ReturnType<typeof loadWeeklySummary>,
  ): Promise<SetupLine> => {
    const [shifts, usage] = await Promise.all([
      listShiftTemplates("active").then(readCommandResult),
      weekly.catch(() => null),
    ]);
    if (shifts.length === 0)
      return { alert: "No active shifts", severity: "error" };
    const unused = usage
      ? shifts.filter((row) => !usage.shifts.has(row.id)).length
      : 0;
    return {
      text: plural(shifts.length, "shift time"),
      short: String(shifts.length),
      ...(unused > 0 && {
        note: `${unused} not in weekly needs`,
        severity: "info" as const,
      }),
    };
  },
  needs: async (
    weekly: ReturnType<typeof loadWeeklySummary>,
  ): Promise<SetupLine> => {
    const usage = await weekly;
    return usage.total === 0
      ? { alert: "No shifts set", severity: "error" }
      : {
          text: `${plural(usage.total, "shift")} a week`,
          short: `${usage.total}/wk`,
        };
  },
  rules: async (): Promise<SetupLine> => {
    const policy = policyFromSettings(readCommandResult(await getSettings()));
    const rest =
      policy.minimumRestMinutes === 0
        ? "No minimum rest"
        : `${formatHours(policy.minimumRestMinutes)} rest${policy.quickTurnaroundRuleEnabled ? "" : " after marked shifts"}`;
    return {
      text: `${rest}, ${plural(policy.maxConsecutiveWorkdays, "day")} in a row`,
      short:
        policy.minimumRestMinutes === 0
          ? `${policy.maxConsecutiveWorkdays}d max`
          : `${formatHours(policy.minimumRestMinutes)} · ${policy.maxConsecutiveWorkdays}d`,
      ...(policy.twoWeekAnchorDate === null && {
        alert: "Pay-period start not set",
        severity: "warn" as const,
      }),
    };
  },
  holidays: async (): Promise<SetupLine> => {
    const year = Number(localToday().slice(0, 4));
    // Share the calendar's in-flight read on Holidays. Other Setup pages
    // need only the dates for the current year.
    const onCalendar =
      window.location.hash.split("?")[0] === `#${holidaysPath()}`;
    const rows = readCommandResult(
      await listHolidays(year, onCalendar ? followingHolidayYears(year) : 0),
    ).filter((row) => isActive(row) && row.resolved_date !== null);
    const groups = new Set(
      rows.map((row) => row.holiday_set).filter((set) => set !== "none"),
    ).size;
    const byDate = new Map<string, number>();
    for (const row of rows) {
      if (!row.resolved_date) continue;
      byDate.set(row.resolved_date, (byDate.get(row.resolved_date) ?? 0) + 1);
    }
    const collisions = [...byDate.values()].filter((n) => n > 1).length;
    return {
      text: `${rows.length} in ${year}${groups === 2 ? ", two groups" : ""}`,
      short: String(rows.length),
      ...(collisions > 0 && {
        alert: plural(collisions, "date collision"),
        severity: "error" as const,
      }),
    };
  },
};
type LoadedKey = keyof typeof loaders;
export type SetupKey = LoadedKey;
type SetupLines = Readonly<Partial<Record<SetupKey, SetupLine>>>;

let lines: SetupLines = {};
const listeners = new Set<() => void>();
// A token covers an in-flight or successful read across Setup page changes.
const newest = new Map<LoadedKey, symbol>();

function show(next: SetupLines) {
  lines = next;
  // Only actionable errors or warnings light up the rail Setup indicator.
  setShellSetupAlert(
    Object.values(lines).some(
      (line) => line?.severity === "error" || line?.severity === "warn",
    ),
  );
  for (const listener of listeners) listener();
}

function load(key: LoadedKey, result: Promise<SetupLine>) {
  const request = Symbol();
  newest.set(key, request);
  const write = (line: SetupLine) => {
    if (newest.get(key) !== request) return;
    // Retry failures on the next visit.
    if (!line.text && !line.alert) newest.delete(key);
    show({ ...lines, [key]: line });
  };
  result.then(write, () => write({}));
}
// The needs token covers this read too. Failure or a change to usage clears
// the token, even when a shift save resets the same refresh timer.
let weeklySummary: ReturnType<typeof loadWeeklySummary> | undefined;
function loadWeeklyLines() {
  if (!weeklySummary || !newest.has("needs")) {
    weeklySummary = loadWeeklySummary();
    load("needs", loaders.needs(weeklySummary));
  }
  load("shifts", loaders.shifts(weeklySummary));
}

let watching = false;
let today = localToday();
let weeklyTimer: number | undefined;
let rulesTimer: number | undefined;

function checkDay() {
  const next = localToday();
  if (next === today) return;
  if (next.slice(0, 4) !== today.slice(0, 4))
    load("holidays", loaders.holidays());
  today = next;
}

function watch() {
  if (watching) return;
  watching = true;
  onLocalMinute(checkDay);
  onAppEvent(
    "operation",
    ({ command, id, status, origin, keepWeeklyLines }) => {
      if (status !== "success" && status !== "stale_revision") return;
      if (command === "update_manager_setting") {
        if (
          id === "minimum_rest_minutes_between_shifts" ||
          id === "quick_turnaround_rule_enabled" ||
          id === "max_consecutive_workdays" ||
          id === "two_week_period_anchor_date"
        ) {
          // Several rules can be saved together.
          newest.delete("rules");
          window.clearTimeout(rulesTimer);
          rulesTimer = window.setTimeout(
            () => load("rules", loaders.rules()),
            220,
          );
        }
      } else if (command.endsWith("_holiday")) {
        load("holidays", loaders.holidays());
      } else if (
        command.endsWith("_coverage_item") ||
        command.endsWith("_coverage_template") ||
        command.endsWith("_shift_template")
      ) {
        const localSave =
          status === "success" && origin === window.location.hash;
        if (localSave && keepWeeklyLines) return;
        // A weekly save can write dozens of cells in succession.
        newest.delete("shifts");
        // A local shift edit can change the active list, but not its usage.
        if (!localSave || !command.endsWith("_shift_template"))
          newest.delete("needs");
        window.clearTimeout(weeklyTimer);
        weeklyTimer = window.setTimeout(loadWeeklyLines, 220);
      }
    },
  );
}

function subscribe(listener: () => void) {
  watch();
  listeners.add(listener);
  if (listeners.size === 1) {
    checkDay();
    if (!newest.has("shifts") || !newest.has("needs")) {
      window.clearTimeout(weeklyTimer);
      loadWeeklyLines();
    }
    if (!newest.has("rules")) {
      window.clearTimeout(rulesTimer);
      load("rules", loaders.rules());
    }
    if (!newest.has("holidays")) load("holidays", loaders.holidays());
  }
  return () => {
    listeners.delete(listener);
  };
}

export const useSetupLines = () => useSyncExternalStore(subscribe, () => lines);
