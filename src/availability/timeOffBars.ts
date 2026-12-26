import { appendToGroup } from "../lib/grouping";
import type { Assignment } from "../lib/schedules";
import type { Entry, EntryData, PtoEntry } from "../lib/availabilityPto";
import {
  type approvedWindows,
  entryDatesInWindow,
  entryPeriod,
  lastTouchedDate,
  overlappingEntries,
} from "./intervalPreview";

/** How an entry is drawn: approved, waiting for an answer, denied, cannot
 * work, or can work. */
export type BarKind = "off" | "asked" | "denied" | "away" | "can";

/** The order from the top when a person has several on one day. */
const LANE_ORDER: readonly BarKind[] = [
  "off",
  "asked",
  "away",
  "can",
  "denied",
];

/** Null for canceled time off, which has no effect and isn't drawn. */
export function barKind(entry: Entry): BarKind | null {
  if ("status" in entry) {
    switch (entry.status) {
      case "approved":
        return "off";
      case "requested":
        return "asked";
      case "denied":
        return "denied";
      case "canceled":
        return null;
    }
  }
  switch (entry.entry_type) {
    case "unavailable":
    case "hard_block":
      return "away";
    case "available":
    case "preferred":
      return "can";
  }
}

export interface Bar {
  readonly entry: Entry;
  readonly kind: BarKind;
  /** First and last column, counted from the first day on screen. */
  readonly from: number;
  readonly to: number;
  readonly startsBefore: boolean;
  readonly endsAfter: boolean;
  /** Its place from the top when the person has several on one day. */
  readonly lane: number;
}

export interface PersonBars {
  readonly lanes: number;
  readonly bars: readonly Bar[];
}

export function barsByPerson(
  entries: readonly Entry[],
  dates: readonly string[],
): ReadonlyMap<string, PersonBars> {
  const datesFor = entryDatesInWindow(dates);
  const column = new Map(dates.map((date, i) => [date, i]));
  const found = new Map<string, Omit<Bar, "lane">[]>();
  for (const entry of entries) {
    const kind = barKind(entry);
    if (!kind) continue;
    const last = lastTouchedDate(entry);
    const touched = datesFor(entry, last);
    const first = touched[0];
    if (first === undefined) continue;
    const from = column.get(first) ?? 0;
    appendToGroup(found, entry.employee_id, {
      entry,
      kind,
      from,
      to: from + touched.length - 1,
      startsBefore: entry.start_date < first,
      endsAfter: last > touched.at(-1)!,
    });
  }
  const people = new Map<string, PersonBars>();
  for (const [id, bars] of found) {
    bars.sort(
      (a, b) =>
        LANE_ORDER.indexOf(a.kind) - LANE_ORDER.indexOf(b.kind) ||
        a.from - b.from ||
        a.entry.id.localeCompare(b.entry.id),
    );
    // Lanes only fill up. The next bar spanning the same columns can
    // skip every lane already rejected or used for that range.
    const nextLane = new Map<number, number>();
    const lanes: Uint8Array[] = [];
    const placed = bars.map((bar) => {
      const key = bar.from * dates.length + bar.to;
      let lane = nextLane.get(key) ?? 0;
      while (lane < lanes.length) {
        const occupied = lanes[lane]!.indexOf(1, bar.from);
        if (occupied < 0 || occupied > bar.to) break;
        lane++;
      }
      if (lane === lanes.length) lanes.push(new Uint8Array(dates.length));
      lanes[lane]!.fill(1, bar.from, bar.to + 1);
      nextLane.set(key, lane + 1);
      return { ...bar, lane };
    });
    people.set(id, { lanes: lanes.length, bars: placed });
  }
  return people;
}

/** What a bar says when it is wide enough. */
export function barWord({ entry, kind }: Pick<Bar, "entry" | "kind">) {
  switch (kind) {
    case "off":
      return "Off";
    case "asked":
      return "Asked";
    case "denied":
      return "Denied";
    case "away":
      return "entry_type" in entry && entry.entry_type === "hard_block"
        ? "Blocked"
        : "Away";
    case "can":
      return "entry_type" in entry && entry.entry_type === "preferred"
        ? "Prefers"
        : "Can work";
  }
}

/** The kind in a sentence, as in "Ben Okafor, asked for time off, …". */
function kindText(entry: Entry) {
  if ("status" in entry) {
    switch (entry.status) {
      case "approved":
        return "approved time off";
      case "requested":
        return "asked for time off";
      case "denied":
        return "denied time off";
      case "canceled":
        return "canceled time off";
    }
  }
  switch (entry.entry_type) {
    case "unavailable":
      return "unavailable";
    case "hard_block":
      return "hard block";
    case "available":
      return "available";
    case "preferred":
      return "preferred hours";
  }
}

/** Kind, dates and hours. Never the notes: those show only in the opened
 * entry. */
export function entryText(entry: Entry) {
  return `${kindText(entry)}, ${entryPeriod(entry)}`;
}

/** Who is away on one day. Each person counts once: approved time off first,
 * then cannot work, then asked. */
export interface DayPeople {
  readonly off: readonly string[];
  readonly away: readonly string[];
  readonly asked: readonly string[];
}

const NOBODY: DayPeople = { off: [], away: [], asked: [] };
const DAY_RANK = { off: 0, away: 1, asked: 2 } as const;
type DayKind = keyof typeof DAY_RANK;

export function peopleByDay(
  entries: readonly Entry[],
  dates: readonly string[],
  active: (id: string) => boolean,
): readonly DayPeople[] {
  const datesFor = entryDatesInWindow(dates);
  const kinds = new Map<string, Map<string, DayKind>>();
  for (const entry of entries) {
    const kind = barKind(entry);
    if (kind !== "off" && kind !== "away" && kind !== "asked") continue;
    if (!active(entry.employee_id)) continue;
    for (const date of datesFor(entry)) {
      const day = kinds.get(date) ?? new Map<string, DayKind>();
      const known = day.get(entry.employee_id);
      if (!known || DAY_RANK[kind] < DAY_RANK[known])
        day.set(entry.employee_id, kind);
      kinds.set(date, day);
    }
  }
  return dates.map((date) => {
    const day = kinds.get(date);
    if (!day) return NOBODY;
    const people: Record<DayKind, string[]> = { off: [], away: [], asked: [] };
    for (const [id, kind] of day) people[kind].push(id);
    return people;
  });
}

export type NightHours = Map<string, Map<string, Assignment>>;

type Windows = ReturnType<typeof approvedWindows>;

/** Count each employee once per operational night, even if several shifts
 * overlap their time off. The last night can reach into the next morning. */
export function nightStaffAway(
  blocking: Windows,
  dates: readonly string[],
  hours: NightHours,
): readonly ReadonlySet<string>[] {
  return dates.map((date) => nightStaffAwayOn(blocking, date, hours));
}

export function nightStaffAwayOn(
  blocking: Windows,
  date: string,
  hours: NightHours,
): ReadonlySet<string> {
  const away = new Set<string>();
  function include(start: string, from: string, to: string) {
    const night: EntryData = {
      employee_id: "",
      start_date: start,
      end_date: start,
      start_time: from,
      end_time: to,
      is_full_day: false,
      active_status: "active",
      notes: null,
    };
    for (const entry of overlappingEntries(night, blocking))
      away.add(entry.employee_id);
  }
  const scheduled = hours.get(date);
  if (scheduled) {
    for (const shift of scheduled.values())
      include(
        shift.actual_start_datetime.slice(0, 10),
        shift.shift_start_snapshot,
        shift.shift_end_snapshot,
      );
  } else {
    // The calendar also covers dates without a planned night shift.
    include(date, "2200", "0600");
  }
  return away;
}

/** The entries read for the dates, corrected with the answers given on this
 * page since. A denied request leaves the saved list but stays on the page. */
export function withAnswers(
  pto: readonly PtoEntry[],
  answered: readonly PtoEntry[],
  include: (entry: PtoEntry) => boolean = () => true,
): readonly PtoEntry[] {
  if (!answered.length) return pto;
  const own = new Map(answered.map((entry) => [entry.id, entry]));
  const merged: PtoEntry[] = [];
  for (const entry of pto) {
    const answer = own.get(entry.id);
    own.delete(entry.id);
    if (!answer || answer.revision < entry.revision) merged.push(entry);
    else if (include(answer)) merged.push(answer);
  }
  for (const answer of own.values()) if (include(answer)) merged.push(answer);
  return merged.sort((a, b) => a.start_date.localeCompare(b.start_date));
}
