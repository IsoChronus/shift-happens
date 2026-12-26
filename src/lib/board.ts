import { timeOfDayCode, timeOfDayCodeTitle, timeOfDayOf } from "./timeOfDay";
import { appendToGroup } from "./grouping";
import { dateBoundary } from "./localDate";
import { shortMonths } from "./calendar";
import type { Employee } from "./employees";
import type { Position } from "./positionsCoverage";
import type { Assignment } from "./schedules";
import {
  staffIdSearchIndex,
  staffLabels,
  staffNameKey,
  type NameSnapshot,
} from "./staffLabels";

type PositionSnapshot = Pick<
  Assignment,
  | "position_seed_key_snapshot"
  | "position_display_snapshot"
  | "position_name_snapshot"
  | "roster_position_label"
>;
const ORTHO_OR_POSITION_SEED = "position_ortho_or";

/** The ORTHO & OR training requirement follows the position even if renamed. */
export function hasPositionTraining(
  employee: Pick<Employee, "can_work_ortho_or">,
  seed: string | null,
) {
  return seed !== ORTHO_OR_POSITION_SEED || employee.can_work_ortho_or;
}

/** The department schedule's codes for the built-in long position names
 * (migration 0018). Shifts made before a position had its code stored none. */
const builtInCodes = new Map<
  string,
  { names: readonly [string, ...string[]]; code: string }
>([
  ["position_buyer", { names: ["Buyer"], code: "B" }],
  [
    "position_midnight_night_shift",
    {
      names: [timeOfDayCodeTitle.night, "Midnight / Night Shift"],
      code: timeOfDayCode.night,
    },
  ],
  ["position_project", { names: ["Project"], code: "P" }],
  [ORTHO_OR_POSITION_SEED, { names: ["ORTHO & OR"], code: "OR" }],
]);
function builtInPosition(seed: string | null, name: string) {
  const builtIn = seed && builtInCodes.get(seed);
  return builtIn && builtIn.names.includes(name) ? builtIn : undefined;
}

export function defaultPositionLabel(seed: string | null, name: string) {
  return builtInPosition(seed, name)?.code ?? name;
}

/** Show the same full name for a built-in position across saved schedules. */
export function positionName(row: PositionSnapshot | Position) {
  const live = !("position_name_snapshot" in row);
  const name = live ? row.name : row.position_name_snapshot;
  const seed = live ? row.seed_key : row.position_seed_key_snapshot;
  return builtInPosition(seed, name)?.names[0] ?? name;
}

/** Use the same short name when choosing a live position and reading the
 * shift it created. Historical shifts use only their own saved values. */
export function positionCode(row: PositionSnapshot | Position) {
  if (!("position_name_snapshot" in row))
    return row.display_label ?? defaultPositionLabel(row.seed_key, row.name);
  return (
    row.position_display_snapshot ??
    defaultPositionLabel(
      row.position_seed_key_snapshot,
      row.position_name_snapshot,
    )
  );
}

/** Prefer an unambiguous name when different positions share a code. */
export function positionLabel(row: PositionSnapshot | Position) {
  return (
    ("roster_position_label" in row && row.roster_position_label) ||
    positionCode(row)
  );
}

/** The same owner can use a label across several captured spellings. */
function labelReservations() {
  const owners = new Map<string, string>();
  const keys = new Map<string, string>();
  return (label: string, id: string) => {
    let key = keys.get(label);
    if (key === undefined) {
      key = staffNameKey(label);
      keys.set(label, key);
    }
    const owner = owners.get(key);
    if (owner !== undefined) return owner === id;
    owners.set(key, id);
    return true;
  };
}

/** Each partial read resolves codes independently. Keep the current labels
 * and expand conflicting position names when combining reads. */
export function labelPositionsBeside(
  current: readonly Assignment[],
  adjacent: readonly Assignment[],
) {
  if (!adjacent.length) return adjacent;
  const reserve = labelReservations();
  for (const row of current) reserve(positionLabel(row), row.shift_position_id);
  // Reserve literal names such as "Relief #1" before numbering any copies.
  let shared = false;
  for (const row of adjacent)
    if (!reserve(positionLabel(row), row.shift_position_id)) shared = true;
  if (!shared) return adjacent;
  return adjacent.map((row) => {
    const id = row.shift_position_id;
    if (reserve(positionLabel(row), id)) return row;
    const name = positionName(row);
    let label = name;
    for (let n = 1; !reserve(label, id); n++) label = `${name} #${n}`;
    return { ...row, roster_position_label: label };
  });
}

/** Spell out built-in codes in tooltips, including the original Midnight name. */
export function positionTitle(row: PositionSnapshot | Position) {
  if ("roster_position_label" in row && row.roster_position_label)
    return row.roster_position_label;
  const live = !("position_name_snapshot" in row);
  const name = live ? row.name : row.position_name_snapshot;
  const builtIn = builtInPosition(
    live ? row.seed_key : row.position_seed_key_snapshot,
    name,
  );
  const saved = live ? row.display_label : row.position_display_snapshot;
  return builtIn && (saved === null || saved === builtIn.code)
    ? builtIn.names[0]
    : (saved ?? name);
}

/** In sentences and beside a position code, name the shift when the
 * code has an expansion (M means Midnight), otherwise use its period. */
export function shiftKind(row: Assignment) {
  const title = positionTitle(row);
  return title === positionLabel(row) ? timeOfDayOf(row) : title;
}

export const slotLabel = (position: string, index: number, count: number) =>
  count > 1 ? `${position} · Slot ${index} of ${count}` : position;
type PositionSlot = PositionSnapshot &
  Pick<
    Assignment,
    "coverage_required_count_snapshot" | "coverage_slot_index_snapshot"
  >;
const withSlot = (a: PositionSlot, label: string) =>
  slotLabel(
    label,
    a.coverage_slot_index_snapshot,
    a.coverage_required_count_snapshot,
  );
export const positionWithSlot = (a: PositionSlot) =>
  withSlot(a, positionLabel(a));
export const positionTitleWithSlot = (a: PositionSlot) =>
  withSlot(a, positionTitle(a));
/** Include the visible code in a control's name. Another position may
 * display the expansion itself as its code. */
export const positionDescription = (code: string, title: string) =>
  code === title ? code : `${code} (${title})`;
export const positionDescriptionWithSlot = (a: PositionSlot) =>
  withSlot(a, positionDescription(positionLabel(a), positionTitle(a)));
/** Staff documents use the display labels saved with the shift. */
export function printedShift(row: Assignment) {
  return row.shift_display_snapshot ?? row.shift_name_snapshot;
}
export function printedEmployee(row: Assignment) {
  return row.staff_copy_label ?? row.employee_display_name_snapshot;
}
export const employeeLabel = (a: Assignment) =>
  a.roster_label ??
  a.employee_display_name_snapshot ??
  ([a.employee_first_name_snapshot, a.employee_last_name_snapshot]
    .filter(Boolean)
    .join(" ") ||
    "Assigned employee");
/** HHMM–HHMM, the clock span printed on a shift magnet. */
export const shiftClock = (
  a: Pick<Assignment, "shift_start_snapshot" | "shift_end_snapshot">,
) => `${a.shift_start_snapshot}–${a.shift_end_snapshot}`;
export const isOpen = (
  a: Pick<Assignment, "open_shift" | "assigned_employee_id">,
) => a.open_shift || !a.assigned_employee_id;
/** Whether a batch lock, unlock, or mark-open would change this shift. */
export function batchEditApplies(
  kind: "lock" | "unlock" | "open",
  a: Pick<Assignment, "locked" | "open_shift">,
) {
  if (kind === "lock") return !a.locked;
  if (kind === "unlock") return a.locked;
  return !a.locked && !a.open_shift;
}
function spanLabel(first: string, last: string, separator: string) {
  const month = (date: string) =>
    shortMonths[Number(date.slice(5, 7)) - 1] ?? "";
  const start = `${month(first)} ${Number(first.slice(8, 10))}`;
  if (first === last) return start;
  const end = Number(last.slice(8, 10));
  return first.slice(0, 7) === last.slice(0, 7)
    ? `${start}${separator}${end}`
    : `${start}${separator}${month(last)} ${end}`;
}
/** "Jul 6–12" or "Jun 29–Jul 5" for compact labels. */
export function weekSpanLabel(first: string, last: string) {
  return spanLabel(first, last, "–");
}
/** "Jul 6 – 12" or "Jul 27 – Aug 2" for headings. */
export function dateSpanLabel(first: string, last: string) {
  return spanLabel(first, last, " – ");
}
/** "Wk 3 · Jul 6–12". A week outside the schedule has no number. */
export function weekLabel(week: number | null, first: string, last: string) {
  const span = weekSpanLabel(first, last);
  return week === null ? span : `Wk ${week} · ${span}`;
}

// list_schedule_assignments orders by schedule_date. Grouping into rows and
// replacing edited slots preserve that order, including all slots on a date.
export function assignmentsInRange(
  items: readonly Assignment[],
  first: string | undefined,
  last: string | undefined,
) {
  if (!first || !last || !items.length) return [];
  const start = items[0]!.schedule_date;
  const end = items[items.length - 1]!.schedule_date;
  if (end < first || start > last) return [];
  if (start >= first && end <= last) return items;
  const dateOf = (item: Assignment) => item.schedule_date;
  return items.slice(
    dateBoundary(items, dateOf, first),
    dateBoundary(items, dateOf, last, true),
  );
}

export interface AssignmentWindow {
  readonly revision: number;
  readonly first: string;
  readonly last: string;
  readonly rows: readonly Assignment[];
}

export interface NeighborIndex {
  /** Staffed shifts used to count rest and runs across schedule boundaries. */
  readonly beside: ReadonlyMap<string, readonly Assignment[]>;
  /** All slots already read, including open ones for the read-only board. */
  readonly neighborWindows: ReadonlyMap<string, AssignmentWindow>;
}

export interface AssignmentIndex extends NeighborIndex {
  readonly rows: readonly Assignment[];
  readonly openRows: readonly Assignment[];
  readonly byPerson: ReadonlyMap<string, readonly Assignment[]>;
  readonly employeesById: ReadonlyMap<string, Employee>;
  /** Active staff (including those with no shifts), then former staff with shifts. */
  readonly employeeNames: ReadonlyMap<string, string>;
  /** Printed names for staff whose documents differ from the board label. */
  readonly copyNames: ReadonlyMap<string, ReadonlySet<string>>;
  readonly label: (id: string, display: string) => string;
  readonly findStaffIds: (search: string) => ReadonlySet<string> | null;
  readonly findRosterIds: (search: string) => ReadonlySet<string> | null;
  readonly indexOf: (id: string) => number;
  readonly get: (id: string) => Assignment | undefined;
}

export function shiftsByPerson(rows: readonly Assignment[]) {
  const byPerson = new Map<string, Assignment[]>();
  for (const row of rows) {
    const id = isOpen(row) ? null : row.assigned_employee_id;
    if (id) appendToGroup(byPerson, id, row);
  }
  return byPerson;
}

/** Everything that decides how much rest a person has: their shifts in the
 * plan and right next to it. */
export const shiftsForRest = (
  { byPerson, beside }: Pick<AssignmentIndex, "byPerson" | "beside">,
  employeeId: string,
): readonly Assignment[] => [
  ...(byPerson.get(employeeId) ?? []),
  ...(beside.get(employeeId) ?? []),
];

/** Resolve names across the whole plan before grouping or filtering shifts.
 * Keep the original slot order in each group for assignmentsInRange. */
export function indexAssignments(
  assignments: readonly Assignment[],
  activeEmployees: readonly Employee[],
  neighbors: NeighborIndex,
  historyNames: readonly NameSnapshot[],
): AssignmentIndex {
  const labels = staffLabels(activeEmployees, assignments, historyNames);
  const rows = labels.assignments(assignments, true);
  const employees = labels.employees();
  const employeesById = new Map<string, Employee>();
  const employeeNames = new Map<string, string>();
  for (const employee of employees) {
    employeesById.set(employee.id, employee);
    employeeNames.set(employee.id, employee.display_name);
  }
  const copyNames = new Map<string, Set<string>>();
  const capturedNames = new Map<string, Set<string>>();
  const index = new Map<string, number>();
  const byPerson = new Map<string, Assignment[]>();
  const openRows: Assignment[] = [];
  rows.forEach((assignment, i) => {
    index.set(assignment.id, i);
    const id = assignment.assigned_employee_id;
    if (assignment.open_shift || !id) {
      openRows.push(assignment);
      return;
    }
    // Retain captured names for staff no longer on the active list.
    if (!employeeNames.has(id))
      employeeNames.set(id, employeeLabel(assignment));
    // A staff copy uses the captured name, even after a profile was renamed.
    const printed = printedEmployee(assignment);
    // The active directory can lack former staff or a name used on an
    // earlier shift. Keep these aliases out of the candidate picker.
    const employee = employeesById.get(id);
    const shown = employeeLabel(assignment);
    if (
      !employee ||
      employee.display_name !== shown ||
      employee.first_name !== assignment.employee_first_name_snapshot ||
      employee.last_name !== assignment.employee_last_name_snapshot
    ) {
      const fullName = [
        assignment.employee_first_name_snapshot,
        assignment.employee_last_name_snapshot,
      ]
        .filter(Boolean)
        .join(" ");
      const names = capturedNames.get(id) ?? new Set<string>();
      if (fullName) names.add(fullName);
      // A renamed employee's magnet can differ from both the directory
      // entry and the numbered name on the staff copy.
      names.add(shown);
      capturedNames.set(id, names);
    }
    if (printed) {
      const names = copyNames.get(id);
      if (names) names.add(printed);
      else copyNames.set(id, new Set([printed]));
    }
    appendToGroup(byPerson, id, assignment);
  });
  for (const [id, names] of copyNames) {
    const label = employeeNames.get(id);
    if (label && names.size === 1 && names.has(label)) copyNames.delete(id);
  }
  const indexOf = (id: string) => index.get(id) ?? -1;
  const findStaffIds = staffIdSearchIndex(employees);
  for (const [id, names] of copyNames) {
    const captured = capturedNames.get(id) ?? new Set<string>();
    for (const name of names) captured.add(name);
    capturedNames.set(id, captured);
  }
  const aliases = Array.from(capturedNames, ([id, names]) => ({
    id,
    names: Array.from(names, staffNameKey),
  }));
  return {
    rows,
    openRows,
    byPerson,
    ...neighbors,
    employeesById,
    employeeNames,
    copyNames,
    label: labels.label,
    findStaffIds,
    findRosterIds(search) {
      const matches = findStaffIds(search);
      if (matches && aliases.length) {
        const query = staffNameKey(search);
        for (const { id, names } of aliases)
          if (names.some((name) => name.includes(query))) matches.add(id);
      }
      return matches;
    },
    indexOf,
    get: (id: string) => rows[indexOf(id)],
  };
}

function initials(label: string) {
  const words = label.normalize("NFC").match(/[\p{L}\d]+/gu) ?? [];
  const [first = "", second = ""] = words[0] ?? "";
  const [last = ""] = words.at(-1) ?? "";
  return (first + (words.length > 1 ? last : second)).toUpperCase();
}

function surnameVariants(label: string, limit: number): string[] {
  const words = label.normalize("NFC").match(/[\p{L}\d]+/gu) ?? [];
  if (words.length < 2) return [];
  const first = Array.from(words[0]!)[0] ?? "";
  const lastChars = Array.from(words.at(-1)!);
  const out: string[] = [];
  for (let len = 2; len <= Math.min(lastChars.length, limit - 1); len++) {
    out.push((first + lastChars.slice(0, len).join("")).toUpperCase());
  }
  return out;
}

function shortPositionCode(name: string, limit: 3 | 5) {
  const label = name.trim().normalize("NFC");
  const parts = label.match(/[\p{L}\d]+/gu) ?? [];
  const [first = "", second = ""] = label;
  if (parts.length <= 1)
    return (/^\w\d\d$/.test(label) ? label : first + second).toUpperCase();
  const number = parts.at(-1);
  if (number && /^\d+$/.test(number)) {
    const prefix = first.toUpperCase();
    // Preserve trailing digits within limit so "ICU Pod 100" never collides with "ICU Pod 10".
    const digits =
      prefix.length + number.length <= limit
        ? number
        : number.slice(-(limit - prefix.length));
    return prefix + digits;
  }
  return initials(parts.join(" "));
}

/** Compact each qualified spelling once across the unfiltered board.
 * An open card shows the position even in the Positions view. */
export function compactBoardLabels(
  current: readonly Assignment[],
  adjacent: readonly Assignment[],
  byPosition: boolean,
  limit: 3 | 5,
) {
  const roles = new Map<string, string>();
  const people = new Map<string, string>();
  for (const rows of [current, adjacent]) {
    for (const row of rows) {
      // Keep open shifts on the same codes when switching views.
      roles.set(positionLabel(row), row.shift_position_id);
      if (byPosition && !row.open_shift && row.assigned_employee_id)
        people.set(employeeLabel(row), row.assigned_employee_id);
    }
  }

  // Reserve literal codes and short names before initials, including codes such as BR2.
  const reserve = labelReservations();
  for (const [name, id] of roles) if (name.length <= limit) reserve(name, id);
  for (const [name, id] of people) {
    const base = name.replace(/ #\d+$/u, "");
    if (base.length <= limit) reserve(base, id);
  }
  const next = new Map<string, number>();
  function allocate(
    short: string,
    id: string,
    number = "",
    fallbacks: readonly string[] = [],
  ) {
    const letters = Array.from(short).slice(0, limit);
    const withSuffix = (suffix: string) =>
      letters.slice(0, Math.max(0, limit - suffix.length)).join("") + suffix;
    const base =
      number && number.length <= limit ? withSuffix(number) : letters.join("");
    if (base && reserve(base, id)) return base;
    if (!number) {
      for (const candidate of fallbacks) {
        if (candidate && reserve(candidate, id)) return candidate;
      }
    }
    // Keep base initials intact where room allows before appending digits/letters.
    const key = staffNameKey(base);
    for (let n = next.get(key) ?? 2; ; n++) {
      const code = withSuffix(n.toString(36).toUpperCase());
      if (reserve(code, id)) {
        next.set(key, n + 1);
        return code;
      }
    }
  }

  // Replace the owner IDs with the labels used by the cards.
  for (const [name, id] of roles)
    roles.set(
      name,
      name.length <= limit
        ? name
        : allocate(shortPositionCode(name, limit), id),
    );
  for (const [name, id] of people) {
    // Keep the roster's own number even if #2 works before #1.
    const number = / #(\d+)$/u.exec(name);
    const raw = number ? name.slice(0, number.index) : name;
    if (!number && raw.length <= limit) {
      people.set(name, raw);
      continue;
    }
    const short = initials(raw);
    people.set(
      name,
      allocate(short, id, number?.[1], surnameVariants(raw, limit)),
    );
  }
  return (row: Assignment) =>
    byPosition && !isOpen(row)
      ? people.get(employeeLabel(row))
      : roles.get(positionLabel(row));
}

/** Include both a next-day start and an overnight end where applicable. */
export function boardShiftClock(a: Assignment) {
  return (
    (a.coverage_start_offset_snapshot === 1 ? "+1d " : "") +
    shiftClock(a) +
    (a.coverage_end_offset_snapshot > a.coverage_start_offset_snapshot
      ? "⁺¹"
      : "")
  );
}
