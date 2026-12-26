import { useEffect, useMemo, useRef, useState } from "react";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { listPendingPto, pendingRequests } from "../lib/attentionSignals";
import {
  affectedShifts,
  listAvailability,
  listPto,
  listSchedulingPto,
  type PtoEntry,
} from "../lib/availabilityPto";
import { appendToGroup } from "../lib/grouping";
import { readCommandResult } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import {
  getCurrentSchedule,
  listAssignmentsOn,
  listSchedules,
  type Schedule,
} from "../lib/schedules";
import { touches, type requestBounds } from "./intervalPreview";
import { withAnswers } from "./timeOffBars";
import { findHome } from "./timeOffWeeks";

const EVERYONE = { employee_id: null, filter: "active" as const };
const NO_SCHEDULES: readonly Schedule[] = [];
export const LAST_DAY = "9999-12-31";

/** The saved schedules, and the one the page opens on. */
export function useHome(today: string) {
  const query = useAsyncQuery("schedules", async () => {
    const [current, schedules] = await Promise.all([
      getCurrentSchedule(),
      listSchedules("non_archived"),
    ]);
    return {
      current: readCommandResult(current),
      schedules: readCommandResult(schedules),
    };
  });
  useOtherScreenChanges(query.reload);
  const { data, error, reload } = query;
  const schedules = data?.schedules ?? NO_SCHEDULES;
  // Without the schedules the page still works; it opens on this week.
  // `schedulesKnown` keeps it from saying that no schedule exists.
  // Once open it stays open while they are read again after a failure, or the
  // answers given there and an open form would be lost.
  const [opened, setOpened] = useState(false);
  if (!opened && (data !== null || error !== "")) setOpened(true);
  const current = data?.current ?? null;
  const home = useMemo(
    () => (opened ? findHome(current, schedules, today) : null),
    [opened, current, schedules, today],
  );
  return {
    home,
    schedules,
    schedulesKnown: query.currentData !== null,
    error,
    reload,
  };
}

/** Every request that waits for an answer, whatever dates are on screen and
 * whoever the calendar is filtered to. */
export function useRequests(names: ReadonlyMap<string, string>) {
  const query = useCommandQuery("requests", listPendingPto);
  useOtherScreenChanges(query.reload);
  const pending = useMemo(
    () => pendingRequests(query.data ?? [], names),
    [query.data, names],
  );
  function applyPto(changes: readonly PtoEntry[]) {
    if (!query.currentData) return query.reload();
    query.accept(
      withAnswers(
        query.currentData,
        changes,
        (entry) => isActive(entry) && entry.status === "requested",
      ),
    );
  }
  return { ...query, pending, applyPto };
}

/** The editable calendar includes requests and preferences. Outside it, the
 * request cards only need existing absences. They have the requests already. */
export function useEntriesBetween(
  dates: ReturnType<typeof requestBounds> | null,
  editable: boolean,
) {
  const key =
    dates?.start_date && dates.end_date
      ? JSON.stringify([dates, editable])
      : null;
  const filters = { ...EVERYONE, ...dates! };
  const availability = useCommandQuery(key, () =>
    listAvailability(
      editable
        ? filters
        : { ...filters, omit_notes: true, blocking_only: true },
      null,
    ),
  );
  const pto = useCommandQuery(key, () =>
    editable
      ? listSchedulingPto(filters)
      : listPto({ ...filters, omit_notes: true }, "approved"),
  );
  function applyPto(changes: readonly PtoEntry[]) {
    if (!dates || !key) return;
    if (!pto.currentData) return pto.reload();
    // Remove moved or archived rows from their previous window too.
    pto.accept(
      withAnswers(
        pto.currentData,
        changes,
        (entry) =>
          isActive(entry) &&
          (entry.status === "approved" ||
            (editable && entry.status === "requested")) &&
          touches(entry, dates.start_date, dates.end_date) &&
          (!dates.date_ranges ||
            dates.date_ranges.some(([from, to]) => touches(entry, from, to))),
      ),
    );
  }
  function reload(kind?: "availability" | "pto") {
    if (kind !== "pto") availability.reload();
    if (kind !== "availability") pto.reload();
  }
  useOtherScreenChanges(reload);
  // Never mix ranges. Keep the last displayed entries while refreshing
  // either list, and wait for both before suggesting or approving dates.
  const data = useMemo(() => {
    if (availability.stale || pto.stale || !availability.data || !pto.data)
      return null;
    return { availability: availability.data, pto: pto.data };
  }, [availability.stale, pto.stale, availability.data, pto.data]);
  return {
    data,
    currentData: availability.currentData && pto.currentData && data,
    error: availability.error || pto.error,
    loading: availability.loading || pto.loading,
    applyPto,
    reload,
  };
}

/** Full days end at the following midnight. The last supported date has
 * no following midnight, so read its representable hours separately. */
async function shiftsThrough(entry: PtoEntry, first: string, through: string) {
  const end = through === LAST_DAY ? moveDate(through, -1) : through;
  const shifts =
    first <= end
      ? await affectedShifts({
          ...entry,
          start_date: first,
          end_date: end,
          is_full_day: true,
          start_time: null,
          end_time: null,
        })
      : [];
  if (through !== LAST_DAY) return shifts;
  const finalDay = await affectedShifts({
    ...entry,
    start_date: through,
    end_date: through,
    is_full_day: false,
    start_time: "0000",
    end_time: "2359",
  });
  // The full-day read already includes shifts carrying into the final day.
  return first === through
    ? finalDay
    : [
        ...shifts,
        ...finalDay.filter((s) => s.actual_start_datetime >= through),
      ];
}

/** Keep the last nonempty group while its inputs refresh. A new group
 * retains only the reads it still needs, including pending ones. Drop failed
 * reads so a retry only repeats those requests. */
function useShiftReads<T>(
  scope: string | null,
  parts: readonly { id: string; key: string; read: () => Promise<T> }[],
) {
  const reads = useRef(new Map<string, Promise<T>>());
  useEffect(() => {
    reads.current.clear();
  }, [scope]);
  const key = useMemo(
    () =>
      scope === null || parts.length === 0
        ? null
        : scope + "/" + JSON.stringify(parts.map((p) => p.key)),
    [scope, parts],
  );
  const query = useAsyncQuery(key, async () => {
    const previous = reads.current;
    const active = new Map<string, Promise<T>>();
    reads.current = active;
    const rows = await Promise.all(
      parts.map(async ({ id, key, read }) => {
        const request = previous.get(key) ?? read();
        active.set(key, request);
        try {
          return [id, await request] as const;
        } catch (error) {
          active.delete(key);
          throw error;
        }
      }),
    );
    return new Map(rows);
  });
  function invalidate() {
    reads.current.clear();
    query.reload();
  }
  return { ...query, invalidate };
}

/** Alternative dates use every non-archived plan, not only the one shown.
 * Answering one request leaves the other employees' shifts unchanged. */
export function useStripShifts(
  people: ReadonlyMap<string, PtoEntry>,
  first: string,
  through: string,
  schedules: readonly Schedule[] | null,
) {
  // Moving a request can temporarily empty the candidate list while the
  // absences reload. The shifts still belong to the same dates and plans.
  const plans = first && through ? schedules : null;
  const scope = useMemo(
    () =>
      plans &&
      JSON.stringify([first, through, plans.map((p) => [p.id, p.revision])]),
    [first, through, plans],
  );
  const parts = useMemo(
    () =>
      [...people].map(([id, entry]) => ({
        id,
        key: id,
        read: () => shiftsThrough(entry, first, through),
      })),
    [people, first, through],
  );
  return useShiftReads(scope, parts);
}

/** The calendar and pending requests can need different parts of one schedule. */
export function useShifts(owners: ReadonlyMap<string, Schedule>) {
  const parts = useMemo(() => {
    const found = new Map<Schedule, string[]>();
    for (const [date, plan] of owners) appendToGroup(found, plan, date);
    return [...found].map(([plan, dates]) => ({
      id: plan.id,
      key: JSON.stringify([plan.id, plan.revision, dates]),
      read: () => listAssignmentsOn(plan, dates).then(readCommandResult),
    }));
  }, [owners]);
  return useShiftReads(parts.length ? "assignments" : null, parts);
}
