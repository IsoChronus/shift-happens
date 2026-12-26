import { useEffect, useMemo } from "react";
import {
  entryDatesInWindow,
  entryHoursOnDate,
} from "../availability/intervalPreview";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { onAppEvent } from "../lib/appEvents";
import {
  listPto,
  loadSchedulingEntries,
  type EntryFilters,
} from "../lib/availabilityPto";
import { readCommandResult } from "../lib/ipc";

export type CellGhost =
  | { kind: "pto-approved"; label: "PTO"; title: string }
  | { kind: "unavailable"; label: "Unavail"; title: string }
  | { kind: "pto-requested"; label: "PTO?"; title: string }
  | { kind: "available"; label: "Pref" | "Avail"; title: string };

function useOverlayEntries<T>(
  dates: readonly string[] | null,
  load: (filters: EntryFilters & { omit_notes: true }) => Promise<T>,
) {
  const first = dates?.[0];
  const last = dates?.at(-1);
  const key = first && last ? first + ":" + last : null;
  const overlay = useAsyncQuery(key, () =>
    load({
      omit_notes: true,
      employee_id: null,
      filter: "active",
      start_date: first ?? null,
      end_date: last ?? null,
    }),
  );
  // Sick leave can be saved together with one or two assignment changes.
  const { reload } = overlay;
  const enabled = key !== null;
  useEffect(() => {
    if (!enabled) return;
    return onAppEvent("operation", ({ changesAvailability, status }) => {
      if (status === "success" && changesAvailability) reload();
    });
  }, [enabled, reload]);
  return overlay;
}

export interface ApprovedTimeOff {
  fullDay: boolean;
  hours: Set<string>;
}

/** Fairness marks full days off and shows the actual approved hours on each date. */
export function useApprovedTimeOff(dates: readonly string[]) {
  const { currentData, error, reload } = useOverlayEntries(dates, (filters) =>
    listPto(filters, "approved").then(readCommandResult),
  );
  const byPerson = useMemo(() => {
    const people = new Map<string, Map<string, ApprovedTimeOff>>();
    if (!currentData?.length) return people;
    const datesFor = entryDatesInWindow(dates);
    for (const entry of currentData) {
      let days = people.get(entry.employee_id);
      if (!days) {
        days = new Map();
        people.set(entry.employee_id, days);
      }
      for (const date of datesFor(entry)) {
        const day = days.get(date) ?? {
          fullDay: false,
          hours: new Set<string>(),
        };
        day.fullDay ||= entry.is_full_day;
        day.hours.add(entryHoursOnDate(entry, date));
        days.set(date, day);
      }
    }
    return people;
  }, [currentData, dates]);
  return { byPerson, error, reload };
}

export function useAvailabilityOverlay(
  enabled: boolean,
  visibleDateStrings: readonly string[],
) {
  const overlay = useOverlayEntries(
    enabled ? visibleDateStrings : null,
    loadSchedulingEntries,
  );
  const overlayData = overlay.currentData;
  // Build lookup map of ghost availability/PTO badges by `${employeeId}|${date}`
  const ghostMap = useMemo(() => {
    const map = new Map<string, CellGhost>();
    if (!overlayData) return map;
    const priority = {
      PTO: 5,
      Unavail: 4,
      "PTO?": 3,
      Pref: 2,
      Avail: 1,
    } as const;
    const put = (empId: string, date: string, next: CellGhost) => {
      const key = `${empId}|${date}`;
      const prev = map.get(key);
      if (!prev) map.set(key, next);
      else {
        const badge = priority[next.label] > priority[prev.label] ? next : prev;
        map.set(key, { ...badge, title: prev.title + "\n" + next.title });
      }
    };
    const datesFor = entryDatesInWindow(visibleDateStrings);
    for (const entry of overlayData.pto) {
      if (entry.status !== "approved" && entry.status !== "requested") continue;
      for (const d of datesFor(entry)) {
        const hours = entryHoursOnDate(entry, d);
        put(
          entry.employee_id,
          d,
          entry.status === "approved"
            ? {
                kind: "pto-approved",
                label: "PTO",
                title: `Approved PTO · ${hours}`,
              }
            : {
                kind: "pto-requested",
                label: "PTO?",
                title: `Requested PTO (pending) · ${hours}`,
              },
        );
      }
    }
    for (const entry of overlayData.availability) {
      const kind = entry.entry_type;
      for (const d of datesFor(entry)) {
        const hours = entryHoursOnDate(entry, d);
        if (kind === "hard_block" || kind === "unavailable") {
          put(entry.employee_id, d, {
            kind: "unavailable",
            label: "Unavail",
            title:
              (kind === "hard_block"
                ? "Hard block (cannot schedule)"
                : "Marked unavailable") +
              " · " +
              hours,
          });
        } else {
          put(entry.employee_id, d, {
            kind: "available",
            label: kind === "preferred" ? "Pref" : "Avail",
            title:
              (kind === "preferred"
                ? "Preferred availability"
                : "Explicitly available") +
              " · " +
              hours,
          });
        }
      }
    }
    return map;
  }, [overlayData, visibleDateStrings]);

  return { ...overlay, ghostMap };
}
