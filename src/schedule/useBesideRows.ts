import { appendToGroup } from "../lib/grouping";
import { useMemo } from "react";
import {
  assignmentsInRange,
  employeeLabel,
  isOpen,
  positionCode,
} from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { staffNameKey } from "../lib/staffLabels";
import { textSearchKey } from "../lib/text";
import type { BoardView } from "./useBoardPreferences";

export interface NeighborWindow {
  readonly assignments: readonly Assignment[];
  readonly first: string | undefined;
  readonly last: string | undefined;
}

/** Include every captured spelling, even when a shared short code has
 * been expanded on the board. */
export function addPositionAliases(aliases: Set<string>, a: Assignment) {
  aliases.add(a.position_name_snapshot);
  aliases.add(positionCode(a));
  if (a.roster_position_label) aliases.add(a.roster_position_label);
}

/**
 * Group visible neighboring cards separately from editable shifts. The same
 * row can have older names or position codes on either side of this schedule.
 */
export function useBesideRows(
  view: BoardView,
  { assignments, first, last }: NeighborWindow,
) {
  return useMemo(() => {
    const beside = new Map<string, Map<string, Assignment[]>>();
    const search = new Map<string, string>();
    if (view === "handoff") return { beside, search };
    const positions = view === "positions";
    const names = new Map<string, Set<string>>();
    for (const a of assignmentsInRange(assignments, first, last)) {
      const key = positions
        ? a.shift_position_id
        : isOpen(a)
          ? "open"
          : a.assigned_employee_id;
      if (!key) continue;
      // Fairness uses the same staff search and groups its own cards.
      if (view !== "fairness") {
        const byDate = beside.get(key) ?? new Map<string, Assignment[]>();
        beside.set(key, byDate);
        appendToGroup(byDate, a.schedule_date, a);
      }
      if (key === "open") continue;
      const aliases = names.get(key) ?? new Set<string>();
      names.set(key, aliases);
      if (positions) addPositionAliases(aliases, a);
      else {
        aliases.add(employeeLabel(a));
        const firstName = a.employee_first_name_snapshot;
        const lastName = a.employee_last_name_snapshot;
        const full =
          firstName && lastName
            ? firstName + " " + lastName
            : firstName || lastName;
        if (full) aliases.add(full);
      }
    }
    const normalize = positions ? textSearchKey : staffNameKey;
    for (const [key, aliases] of names)
      search.set(key, Array.from(aliases, normalize).join("\n"));
    return { beside, search };
  }, [assignments, view, first, last]);
}
