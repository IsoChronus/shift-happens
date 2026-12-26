import { groupBy } from "../lib/grouping";
import { useCallback, useMemo, useState } from "react";
import {
  assignmentsInRange,
  type AssignmentIndex,
  employeeLabel,
  isOpen,
  positionLabel,
} from "../lib/board";
import type { Assignment } from "../lib/schedules";
import { staffSearchKey } from "../lib/staffLabels";
import { foldSearchText } from "../lib/text";
import {
  addPositionAliases,
  useBesideRows,
  type NeighborWindow,
} from "./useBesideRows";
import type { BoardQuickFilter, BoardView } from "./useBoardPreferences";

type StaffFilter = string | { employeeId: string; displayName: string };

interface Row {
  key: string;
  label: string;
  positionSearch?: string;
  copyNames?: ReadonlySet<string> | undefined;
  open: boolean;
  items: readonly Assignment[];
}

function compareLabels(x: Row, y: Row) {
  const cmp = x.label.localeCompare(y.label, undefined, {
    sensitivity: "base",
    numeric: true,
  });
  return cmp !== 0 ? cmp : x.key < y.key ? -1 : x.key > y.key ? 1 : 0;
}

function staffRows(roster: AssignmentIndex): Row[] {
  // Zero-shift staff must remain available as drop targets.
  const rows = Array.from(roster.employeeNames, ([key, label]) => ({
    key,
    label,
    copyNames: roster.copyNames.get(key),
    open: false,
    items: roster.byPerson.get(key) ?? [],
  }));
  return [
    { key: "open", label: "Open shifts", open: true, items: roster.openRows },
    ...rows.sort(compareLabels),
  ];
}

interface PositionRow extends Row {
  order: number;
  items: Assignment[];
  aliases: Set<string>;
}

function positionRows(
  assignments: readonly Assignment[],
  positionRank: (id: string) => number,
): Row[] {
  const positions = new Map<string, PositionRow>();
  for (const a of assignments) {
    const key = a.shift_position_id;
    let row = positions.get(key);
    if (!row) {
      row = {
        key,
        label: positionLabel(a),
        open: false,
        order: a.coverage_sort_order_snapshot,
        items: [],
        aliases: new Set(),
      };
      positions.set(key, row);
    }
    row.order = Math.min(row.order, a.coverage_sort_order_snapshot);
    row.items.push(a);
    // Extra shifts can capture a new name or code after a position is renamed.
    addPositionAliases(row.aliases, a);
  }
  return [...positions.values()]
    .map(({ aliases, ...row }) => ({
      ...row,
      positionSearch: foldSearchText([...aliases].join("\n")),
    }))
    .sort(
      (a, b) =>
        positionRank(a.key) - positionRank(b.key) ||
        a.order - b.order ||
        compareLabels(a, b),
    );
}

type RowOrder =
  | { view: "employees"; positionRank?: never }
  | { view: BoardView; positionRank: (id: string) => number };

export function useBoardRows({
  view,
  positionRank,
  roster,
  neighbors,
  firstVisible,
  lastVisible,
  selectedId,
  sourceKey,
  targetKey,
  issueDetails,
  showDropTargets,
  canOpen,
  quickFilter: selectedFilter,
  hideEmpty,
  keepOrder,
  keepOpenRow,
  keepRows,
}: RowOrder & {
  roster: AssignmentIndex;
  neighbors: NeighborWindow;
  firstVisible: string | undefined;
  lastVisible: string | undefined;
  selectedId: string;
  sourceKey: string | null;
  targetKey: string | undefined;
  issueDetails: ReadonlyMap<string, unknown> | undefined;
  showDropTargets: boolean;
  canOpen: boolean;
  quickFilter: BoardQuickFilter;
  hideEmpty: boolean;
  /** Everyone fits, so a proposal need not pull its two rows to the top. */
  keepOrder: boolean;
  /** Show the open row even when this schedule has no open shift. */
  keepOpenRow: boolean;
  /** Keys of rows that no filter hides, or takes a shift out of. */
  keepRows?: ReadonlySet<string> | null | undefined;
}) {
  // An invalidated check has no findings to filter yet. Keep the board
  // usable even when a large schedule requires a manual recheck.
  const quickFilter =
    selectedFilter === "issues" && !issueDetails ? "all" : selectedFilter;
  const [staffFilter, setStaffFilter] = useState<StaffFilter>("");
  const [positionFilter, setPositionFilter] = useState("");
  const positions = view === "positions";
  const filter = positions ? positionFilter : staffFilter;
  const setFilter = useCallback(
    (next: StaffFilter) => {
      // Focus staff can be chosen from Positions before the view switches.
      if (positions && typeof next === "string") setPositionFilter(next);
      else setStaffFilter(next);
    },
    [positions],
  );
  const filterText = typeof filter === "string" ? filter : filter.displayName;
  const exactStaffId = typeof filter === "string" ? null : filter.employeeId;
  const { beside, search: neighborNames } = useBesideRows(view, neighbors);

  const boardRows = useMemo(() => {
    if (view === "employees") return staffRows(roster);
    if (view === "positions") return positionRows(roster.rows, positionRank);
    return [];
  }, [roster, view, positionRank]);

  // Keyboard selection, filtering and replacement previews only need the
  // visible window. Rebuild it when the page or assignments change.
  const windowRows = useMemo(() => {
    return boardRows.map((row) => {
      const weekItems = assignmentsInRange(
        row.items,
        firstVisible,
        lastVisible,
      );
      const byDate = groupBy(weekItems, (item) => item.schedule_date);
      for (const group of byDate.values())
        group.sort((a, b) =>
          a.actual_start_datetime !== b.actual_start_datetime
            ? a.actual_start_datetime < b.actual_start_datetime
              ? -1
              : 1
            : a.coverage_sort_order_snapshot !== b.coverage_sort_order_snapshot
              ? a.coverage_sort_order_snapshot - b.coverage_sort_order_snapshot
              : a.coverage_slot_index_snapshot - b.coverage_slot_index_snapshot,
        );
      // A filter can hide a shift without freeing the employee's day.
      // Keep the original map for availability badges on empty cells.
      return { ...row, weekItems, byDate, allByDate: byDate };
    });
  }, [boardRows, firstVisible, lastVisible]);

  // An archived employee or position can appear only in a neighboring week.
  // Open and Flagged apply to this schedule alone, including during a drag.
  const visibleRows = useMemo(() => {
    if (!beside.size || quickFilter !== "all") return windowRows;
    const known = new Set(windowRows.map((row) => row.key));
    const rows = [...windowRows];
    const empty = new Map<string, Assignment[]>();
    for (const [key, byDate] of beside) {
      if (known.has(key)) continue;
      const shift = byDate.values().next().value?.[0];
      if (!shift) continue;
      rows.push({
        key,
        label: positions ? positionLabel(shift) : employeeLabel(shift),
        open: false,
        items: [],
        weekItems: [],
        byDate: empty,
        allByDate: empty,
      });
    }
    return rows;
  }, [windowRows, beside, positions, quickFilter]);

  // Open-only hides every employee. During a drag reveal the matching staff
  // and their actual shifts so occupied cells don't look like free time.
  const quickRows = useMemo(() => {
    const matchesQuick = (a: Assignment) => {
      if (quickFilter === "open") return isOpen(a);
      if (quickFilter === "issues") return Boolean(issueDetails?.has(a.id));
      return true;
    };
    if (showDropTargets || quickFilter === "all") return visibleRows;
    const include = (a: Assignment) => a.id === selectedId || matchesQuick(a);
    return visibleRows.map((row) => {
      if (keepRows?.has(row.key) || row.weekItems.every(include)) return row;
      const byDate = new Map<string, Assignment[]>();
      const weekItems: Assignment[] = [];
      for (const [date, group] of row.byDate) {
        const shown = group.filter(include);
        if (shown.length) {
          byDate.set(date, shown);
          for (const item of shown) weekItems.push(item);
        }
      }
      return { ...row, weekItems, byDate };
    });
  }, [
    visibleRows,
    showDropTargets,
    selectedId,
    quickFilter,
    issueDetails,
    keepRows,
  ]);

  const matchingStaff = useMemo(() => {
    if (view !== "employees" && view !== "fairness") return null;
    if (exactStaffId) return new Set([exactStaffId]);
    const matches = roster.findRosterIds(filterText);
    if (!matches || !neighborNames.size) return matches;
    const ids = new Set(matches);
    const query = staffSearchKey(filterText);
    for (const [id, names] of neighborNames)
      if (foldSearchText(names).includes(query)) ids.add(id);
    return ids;
  }, [view, exactStaffId, filterText, roster, neighborNames]);
  const filteredRows = useMemo(() => {
    const query = foldSearchText(filterText.trim());
    return quickRows.filter((row) => {
      const hasNeighbor = quickFilter === "all" && beside.has(row.key);
      // A full schedule still needs a target for reopening its first shift.
      if (row.open && !row.items.length && !hasNeighbor)
        return keepOpenRow || (showDropTargets && canOpen);
      if (keepRows?.has(row.key)) return true;
      if (selectedId && row.weekItems.some((a) => a.id === selectedId))
        return true;
      if (
        !showDropTargets &&
        (hideEmpty || quickFilter !== "all") &&
        row.weekItems.length === 0 &&
        !hasNeighbor
      )
        return false;
      if (exactStaffId) return row.open || row.key === exactStaffId;
      if (!query || row.open) return true;
      if (!positions) return matchingStaff?.has(row.key);
      return (
        row.positionSearch?.includes(query) ||
        foldSearchText(neighborNames.get(row.key) ?? "").includes(query)
      );
    });
  }, [
    quickRows,
    beside,
    positions,
    neighborNames,
    showDropTargets,
    canOpen,
    filterText,
    exactStaffId,
    matchingStaff,
    hideEmpty,
    selectedId,
    quickFilter,
    keepOpenRow,
    keepRows,
  ]);

  // Candidate hover changes only the two pinned rows. Keep existing order
  // whenever both rows are already visible, and keep Open shifts pinned first.
  const rows = useMemo(() => {
    if (!sourceKey && !targetKey) return filteredRows;
    if (
      keepOrder &&
      [sourceKey, targetKey].every(
        (key) => !key || filteredRows.some((row) => row.key === key),
      )
    )
      return filteredRows;
    const pinned: typeof filteredRows = [];
    const openRow =
      filteredRows.find((row) => row.open) ??
      (sourceKey === "open" || targetKey === "open"
        ? windowRows.find((row) => row.open)
        : undefined);
    const source = windowRows.find((row) => row.key === sourceKey);
    const target = windowRows.find((row) => row.key === targetKey);
    if (openRow) pinned.push(openRow);
    if (source && !source.open) pinned.push(source);
    if (target && !target.open && target !== source) pinned.push(target);
    const seen = new Set(pinned.map((row) => row.key));
    for (const row of filteredRows) {
      if (!seen.has(row.key)) pinned.push(row);
    }
    return pinned;
  }, [windowRows, filteredRows, sourceKey, targetKey, keepOrder]);

  return {
    rows,
    beside,
    matchingStaff,
    filterText,
    /** Set while the filter is one person, not a text. */
    exactStaffId,
    setFilter,
  };
}
