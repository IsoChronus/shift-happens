import type { Employee } from "./employees";
import type { Assignment } from "./schedules";
import { foldSearchText, textSearchKey } from "./text";

type StaffName = Pick<
  Employee,
  "id" | "first_name" | "last_name" | "display_name"
>;
export type NameSnapshot = Pick<
  Assignment,
  "assigned_employee_id" | "employee_display_name_snapshot"
> &
  Partial<
    Pick<
      Assignment,
      | "employee_first_name_snapshot"
      | "employee_last_name_snapshot"
      | "roster_label"
    >
  >;

export function staffNameKey(name: string) {
  // Rust's split_whitespace uses Unicode White_Space, which excludes U+FEFF.
  return textSearchKey(
    name
      .split(/\p{White_Space}+/u)
      .filter(Boolean)
      .join(" "),
  );
}

/** Diacritic-insensitive search key for UI filters across People, Board, and Time Off. */
export function staffSearchKey(name: string) {
  return foldSearchText(
    name
      .split(/\p{White_Space}+/u)
      .filter(Boolean)
      .join(" "),
  );
}

/** Keep the original records for editing. Index both the label shown to
 * managers and the name on file, even when the label is a nickname. */
export function staffSearchIndex<T extends StaffName>(
  staff: readonly T[],
  label: (id: string, display: string) => string = (_, name) => name,
) {
  const indexed = staff.map((employee) => {
    const { id, first_name, last_name, display_name } = employee;
    return {
      employee,
      display: staffSearchKey(label(id, display_name)),
      full: staffSearchKey(first_name + " " + last_name),
    };
  });
  return (search: string) => {
    const query = staffSearchKey(search);
    return query
      ? indexed
          .filter(
            ({ display, full }) =>
              display.includes(query) || full.includes(query),
          )
          .map(({ employee }) => employee)
      : staff;
  };
}

/** Match a list of candidates or shifts without changing its ranking. */
export function staffIdSearchIndex(staff: readonly Employee[]) {
  const find = staffSearchIndex(staff);
  return (search: string) =>
    search.trim() ? new Set(find(search).map((e) => e.id)) : null;
}

/** Resolve names before filtering. A profile and its historical assignments
 * can have different display names. Count each identity once per name. */
export function staffLabels<T extends StaffName>(
  staff: readonly T[],
  ...rosters: (readonly NameSnapshot[])[]
) {
  return resolve(staff, rosters, false);
}

function resolve<T extends StaffName>(
  staff: readonly T[],
  rosters: (readonly NameSnapshot[])[],
  staffCopy: boolean,
) {
  const groups = new Map<string, Map<string, string>>();
  const normalized = new Map<string, string>();
  function add(
    id: string,
    name: string,
    first: string | null,
    last: string | null,
  ) {
    const display = normalized.get(name) ?? staffNameKey(name);
    normalized.set(name, display);
    const people = groups.get(display) ?? new Map<string, string>();
    if (people.has(id)) return;
    const full = staffCopy ? "" : [first, last].filter(Boolean).join(" ");
    const base =
      !full || staffNameKey(full) === display
        ? name
        : staffNameKey(full).startsWith(display + " ")
          ? full
          : name + " · " + full;
    people.set(id, base);
    groups.set(display, people);
  }
  for (const e of staff) add(e.id, e.display_name, e.first_name, e.last_name);
  for (const rows of rosters) {
    for (const a of rows) {
      // A review may merge already labelled board shifts with a second
      // roster. Reserve the names actually shown, including numbered ones.
      // Staff copies always use the captured spelling.
      const name =
        (!staffCopy && a.roster_label) || a.employee_display_name_snapshot;
      if (a.assigned_employee_id && name)
        add(
          a.assigned_employee_id,
          name,
          a.employee_first_name_snapshot ?? null,
          a.employee_last_name_snapshot ?? null,
        );
    }
  }

  // Count how many distinct identities resolve to each expanded base name so
  // a singleton colliding with an expanded duplicate gets numbered (#1 and #2)
  // rather than leaving an orphaned #1 beside an unnumbered name.
  const baseOwners = new Map<string, Set<string>>();
  for (const [display, people] of groups) {
    for (const [id, name] of people) {
      const base = staffNameKey(people.size === 1 ? display : name);
      const owners = baseOwners.get(base) ?? new Set<string>();
      owners.add(id);
      baseOwners.set(base, owners);
    }
  }

  const reserved = new Set(groups.keys());
  const numberedByBase = new Map<string, Map<string, string>>();
  for (const [base, owners] of baseOwners) {
    if (owners.size <= 1) continue;
    const assigned = new Map<string, string>();
    let n = 0;
    for (const id of [...owners].sort()) {
      n += 1;
      while (reserved.has(base + " #" + n)) n++;
      reserved.add(base + " #" + n);
      assigned.set(id, " #" + n);
    }
    numberedByBase.set(base, assigned);
  }

  for (const [display, people] of groups) {
    if (people.size === 1) {
      const [onlyId] = people.keys();
      const suffix = numberedByBase.get(display)?.get(onlyId!);
      if (!suffix) {
        groups.delete(display);
        continue;
      }
      const orig = people.get(onlyId!)!;
      people.set(onlyId!, staffCopy ? suffix : orig + suffix);
      continue;
    }
    for (const id of [...people.keys()].sort()) {
      const name = people.get(id)!;
      const base = staffNameKey(name);
      const suffix = numberedByBase.get(base)?.get(id);
      if (suffix) {
        // A staff copy appends the number to each shift's own spelling,
        // even if the employee changed capitalization during this roster.
        people.set(id, staffCopy ? suffix : name + suffix);
      } else {
        reserved.add(base);
      }
    }
  }
  function label(id: string, display: string) {
    if (!groups.size) return display;
    const value = groups
      .get(normalized.get(display) ?? staffNameKey(display))
      ?.get(id);
    if (value === undefined) return display;
    return staffCopy ? display + value : value;
  }
  function employees() {
    if (!groups.size) return staff;
    return staff.map((e) => {
      const name = label(e.id, e.display_name);
      return name === e.display_name ? e : { ...e, display_name: name };
    });
  }
  function assignments(rows: readonly Assignment[], withCopyNames = false) {
    // The exported roster only includes assigned identities and uses captured
    // display names. Run copy resolution even when groups.size === 0.
    const copy = withCopyNames ? resolve([], [rows], true) : null;
    if (!groups.size && !copy) return rows;
    let changed = false;
    const next = rows.map((a) => {
      const name = a.employee_display_name_snapshot;
      if (!name || !a.assigned_employee_id) return a;
      const shown = a.roster_label ?? name;
      const value = label(a.assigned_employee_id, shown);
      const printed = copy?.label(a.assigned_employee_id, name);
      if (printed && printed !== name) {
        changed = true;
        return { ...a, roster_label: value, staff_copy_label: printed };
      }
      if (shown !== value) {
        changed = true;
        return { ...a, roster_label: value };
      }
      return a;
    });
    return changed ? next : rows;
  }
  return { label, employees, assignments };
}
