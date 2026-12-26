import type { Employee } from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import { draftWorkload, type SchedulingPolicy } from "../lib/schedulingPolicy";

export interface DraftSnapshot {
  readonly id: string;
  readonly label: string;
  readonly openCount: number;
  readonly overtimeMinutes: number;
  readonly nightSpread: number;
  readonly assignmentsById: ReadonlyMap<string, string | null>;
}

export function computeDraftMetrics(
  rows: readonly Assignment[],
  policy: SchedulingPolicy | undefined,
  employeesById?: ReadonlyMap<string, Employee>,
): Omit<DraftSnapshot, "id" | "label" | "assignmentsById"> {
  const { openSlots: openCount, totalOvertimeMinutes: overtimeMinutes } =
    draftWorkload(rows, policy);
  const nightCounts = new Map<string, number>();
  // Include night-eligible active staff with 0 nights so nightSpread catches 0-vs-4 disparities.
  if (employeesById) {
    for (const emp of employeesById.values()) {
      if (emp.can_work_night_shift) nightCounts.set(emp.id, 0);
    }
  }
  for (const row of rows) {
    if (
      !row.open_shift &&
      row.assigned_employee_id &&
      row.shift_night_snapshot
    ) {
      nightCounts.set(
        row.assigned_employee_id,
        (nightCounts.get(row.assigned_employee_id) ?? 0) + 1,
      );
    }
  }

  const nights = [...nightCounts.values()];
  const nightSpread =
    nights.length >= 2 ? Math.max(...nights) - Math.min(...nights) : 0;

  return { openCount, overtimeMinutes, nightSpread };
}
