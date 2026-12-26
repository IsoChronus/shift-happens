import { useAsyncQuery } from "../hooks/useCommandQuery";
import { readCommandResult } from "../lib/ipc";
import { getShiftCounts, type Schedule } from "../lib/schedules";
import type { ShiftCount } from "./yearPlan";

/** Open and total shifts of each schedule on screen. */
export function useShiftCounts(schedules: readonly Schedule[]) {
  const key = schedules.map((s) => `${s.id}:${s.revision}`).join(" ");
  return useAsyncQuery(key || null, () =>
    getShiftCounts(schedules.map((s) => s.id))
      .then(readCommandResult)
      .then(
        (counts) =>
          new Map<string, ShiftCount>(
            counts.map((count) => [count.schedule_id, count]),
          ),
      ),
  );
}
