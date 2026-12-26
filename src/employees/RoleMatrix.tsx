import { groupBy } from "../lib/grouping";
import { memo, useMemo, useRef, useState } from "react";
import { useMatrixKeys } from "../hooks/useMatrixKeys";
import {
  positionRestrictions,
  restrictionConflict,
  targetBlockChange,
} from "../components/restrictionTargets";
import { useAsyncQuery, type useCommandQuery } from "../hooks/useCommandQuery";
import { useColumnHover } from "../hooks/useColumnHover";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useWriteGuard } from "../hooks/useWindowDraft";
import {
  employeeData,
  updateEmployee,
  type Employee,
  type EmployeeData,
} from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";
import { isActive } from "../lib/records";
import { positionHeadings } from "../lib/shiftTemplates";
import { staffNameKey } from "../lib/staffLabels";
import { plural } from "../lib/text";
import type { Position, PositionRestriction } from "../lib/positionsCoverage";
import { LoadingLine } from "../components/LoadingLine";
import { LoadError, RecordFeedback, SaveStatusPill } from "../RecordControls";
import { useStableHandler } from "../schedule/useStableHandler";
import { typeWords } from "./sentences";

type CapKey =
  | "can_work_day_shift"
  | "can_work_evening_shift"
  | "can_work_night_shift"
  | "can_work_weekends"
  | "can_work_holidays"
  | "can_work_ortho_or";

const CAP_COLS: readonly { key: CapKey; short: string; label: string }[] = [
  { key: "can_work_day_shift", short: "Day", label: "Day shifts" },
  { key: "can_work_evening_shift", short: "Evening", label: "Evening shifts" },
  { key: "can_work_night_shift", short: "Night", label: "Night shifts" },
  { key: "can_work_weekends", short: "Weekends", label: "Weekends" },
  { key: "can_work_holidays", short: "Holidays", label: "Holidays" },
  { key: "can_work_ortho_or", short: "ORTHO", label: "ORTHO & OR" },
];

/** Active and paused restrictions for one employee, by position. */
type RestrictionRows = ReadonlyMap<string, readonly PositionRestriction[]>;
type EmployeeRestrictions = ReadonlyMap<string, RestrictionRows>;
type PositionColumn = Position & {
  columnLabel: string;
  title: string;
  searchKey: string;
};

/** "Day shifts" in the middle of a sentence. */
const inSentence = (label: string) =>
  label.startsWith("ORTHO") ? label : label.toLowerCase();

export function RoleMatrix({
  employees,
  allEmployees,
  label,
  narrowed = false,
  onClearFilters,
  onAddPerson,
  onSelectEmployee,
  positions,
  onEmployeeSaved,
  onReload,
  staffReady,
}: {
  employees: readonly Employee[];
  allEmployees: readonly Employee[];
  label: (id: string, fallback: string) => string;
  narrowed?: boolean;
  onClearFilters?: () => void;
  onAddPerson?: () => void;
  onSelectEmployee: (employee: Employee) => void;
  positions: ReturnType<typeof useCommandQuery<readonly Position[]>>;
  onEmployeeSaved: (employee: Employee) => void;
  onReload: () => void;
  staffReady: boolean;
}) {
  const [pendingCapabilities, setPendingCapabilities] = useState<
    ReadonlyMap<string, CapKey>
  >(() => new Map());
  const [pendingPositions, setPendingPositions] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingCapRef = useRef(new Set<string>());
  const pendingPosRef = useRef(new Set<string>());
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [spofOnly, setSpofOnly] = useState(false);
  const [thinFirst, setThinFirst] = useState(false);
  const [posQuery, setPosQuery] = useState("");
  const columnHover = useColumnHover(".rm-group-row");
  const [localPatch, setLocalPatch] = useState<{
    base: EmployeeRestrictions | null;
    entries: EmployeeRestrictions;
  }>({ base: null, entries: new Map() });

  const editableEmployees = useMemo(
    () => employees.filter(isActive),
    [employees],
  );
  const activeStaff = useMemo(
    () => allEmployees.filter(isActive),
    [allEmployees],
  );

  const restrictions = useAsyncQuery(
    "role-matrix-restrictions",
    async (): Promise<EmployeeRestrictions> => {
      const byEmployee = groupBy(
        readCommandResult(await positionRestrictions.list(null, "current")),
        (row) => row.employee_id,
      );
      const grouped = new Map<string, RestrictionRows>();
      for (const [id, rows] of byEmployee)
        grouped.set(id, groupBy(rows, positionRestrictions.targetOf));
      return grouped;
    },
  );

  // A new restriction list replaces local changes. Wait until every pending
  // position is saved so a refresh cannot race their responses.
  const [refresh, setRefresh] = useState(false);
  useOtherScreenChanges(() => setRefresh(true));
  if (refresh && !pendingPositions.size) {
    setRefresh(false);
    restrictions.reload();
  }

  const ready = positions.data !== null && restrictions.data !== null;
  const positionsLocked =
    !staffReady ||
    refresh ||
    !positions.currentData ||
    !restrictions.currentData;
  const activePositions = useMemo(() => {
    if (!ready || !positions.data) return [];
    const { labels, titles } = positionHeadings(positions.data);
    return positions.data.filter(isActive).map((pos): PositionColumn => {
      const columnLabel = labels.get(pos.id)!;
      return {
        ...pos,
        columnLabel,
        title: titles.get(pos.id)!,
        searchKey: staffNameKey(pos.name) + "\n" + staffNameKey(columnLabel),
      };
    });
  }, [ready, positions.data]);
  const restrictionRows = useMemo((): EmployeeRestrictions => {
    const base: EmployeeRestrictions = restrictions.data ?? new Map();
    if (localPatch.base !== restrictions.data || localPatch.entries.size === 0)
      return base;
    return new Map([...base, ...localPatch.entries]);
  }, [restrictions.data, localPatch]);

  const capabilityCounts = useMemo(
    () =>
      new Map(
        CAP_COLS.map((cap) => [
          cap.key,
          activeStaff.filter((e) => e[cap.key]).length,
        ]),
      ),
    [activeStaff],
  );
  const shownCapabilityCounts = useMemo(
    () =>
      new Map(
        CAP_COLS.map((cap) => [
          cap.key,
          editableEmployees.filter((e) => e[cap.key]).length,
        ]),
      ),
    [editableEmployees],
  );
  const positionBenchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pos of activePositions) {
      let eligible = 0;
      for (const emp of activeStaff) {
        if (
          positionRestrictions.profileAllows(emp, pos) &&
          !restrictionRows.get(emp.id)?.get(pos.id)?.some(isActive)
        )
          eligible++;
      }
      counts.set(pos.id, eligible);
    }
    return counts;
  }, [activePositions, activeStaff, restrictionRows]);
  const shownPositionBenchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pos of activePositions) {
      let eligible = 0;
      for (const emp of editableEmployees) {
        if (
          positionRestrictions.profileAllows(emp, pos) &&
          !restrictionRows.get(emp.id)?.get(pos.id)?.some(isActive)
        )
          eligible++;
      }
      counts.set(pos.id, eligible);
    }
    return counts;
  }, [activePositions, editableEmployees, restrictionRows]);
  const isStaffFiltered = editableEmployees.length < activeStaff.length;

  const spofPositions = useMemo(
    () =>
      activePositions.filter(
        (pos) => (positionBenchCounts.get(pos.id) ?? 0) <= 1,
      ),
    [activePositions, positionBenchCounts],
  );
  // Once the last thin position is covered, the filter button disappears.
  // Later edits should not reactivate a filter the manager can no longer see.
  if (spofOnly && !spofPositions.length && !positionsLocked) setSpofOnly(false);
  const positionList =
    spofOnly && spofPositions.length > 0 ? spofPositions : activePositions;
  const sortCounts = thinFirst ? positionBenchCounts : null;
  const visiblePositions = useMemo(() => {
    const needle = staffNameKey(posQuery);
    let list = positionList;
    if (needle) list = list.filter((pos) => pos.searchKey.includes(needle));
    if (sortCounts) {
      list = [...list].sort(
        (a, b) =>
          (sortCounts.get(a.id) ?? 0) - (sortCounts.get(b.id) ?? 0) ||
          a.name.localeCompare(b.name),
      );
    }
    return list;
  }, [positionList, posQuery, sortCounts]);
  const error = positions.error || restrictions.error;
  let savingCount = pendingCapabilities.size;
  for (const cells of pendingPositions.values()) savingCount += cells.size;
  const saving = savingCount > 0;
  useWriteGuard(saving, "staff roles", feedback?.failed);

  const rowKeys = [...editableEmployees.map((e) => `emp:${e.id}`), "totals"];
  const colKeys = [
    "staff",
    ...CAP_COLS.map((cap) => `cap:${cap.key}`),
    ...visiblePositions.map((pos) => `pos:${pos.id}`),
  ];
  const totalsRow = editableEmployees.length;
  const emptyHeading = useRef<HTMLHeadingElement>(null);
  const { stop, tabStop, tableProps } = useMatrixKeys(
    rowKeys,
    colKeys,
    emptyHeading,
  );

  const selectEmployee = useStableHandler(onSelectEmployee);

  // Keep every failure in a group of overlapping saves, even if the last
  // response is a success. A new group starts with a clean status.
  function startChange(name: string, item: string) {
    if (!saving) setFeedback(null);
    return (next: Feedback) =>
      setFeedback((previous) => {
        if (!next.failed) return previous?.failed ? previous : next;
        const message = `${name} · ${item}. ${next.message}`;
        if (!previous?.failed) return { ...next, message };
        return {
          failed: true,
          stale: previous.stale || next.stale,
          message: `${previous.message} ${message}`,
        };
      });
  }

  // Capabilities share an employee revision, so only one can save per person.
  const toggleCapability = useStableHandler(
    async (emp: Employee, name: string, capKey: CapKey, capLabel: string) => {
      if (pendingCapRef.current.has(emp.id) || !staffReady) return;
      pendingCapRef.current.add(emp.id);
      const nextVal = !emp[capKey];
      const data: EmployeeData = { ...employeeData(emp), [capKey]: nextVal };
      const report = startChange(name, capLabel);
      setPendingCapabilities((prev) => new Map(prev).set(emp.id, capKey));
      try {
        const result = await updateEmployee(emp, data);
        mutationFeedback(
          result,
          onEmployeeSaved,
          report,
          `${name} ${nextVal ? "can now work" : "no longer works"} ${inSentence(capLabel)}.`,
        );
      } catch (err) {
        report({ message: errorText(err), stale: false, failed: true });
      } finally {
        pendingCapRef.current.delete(emp.id);
        setPendingCapabilities((prev) => {
          const next = new Map(prev);
          next.delete(emp.id);
          return next;
        });
      }
    },
  );

  // Positions save independently, even within one row.
  function markPosition(
    employeeId: string,
    positionId: string,
    saving: boolean,
  ) {
    setPendingPositions((prev) => {
      const next = new Map(prev);
      const cells = new Set(next.get(employeeId));
      if (saving) cells.add(positionId);
      else cells.delete(positionId);
      if (cells.size) next.set(employeeId, cells);
      else next.delete(employeeId);
      return next;
    });
  }

  const togglePosition = useStableHandler(
    async (
      emp: Employee,
      name: string,
      positionId: string,
      positionName: string,
    ) => {
      const cellKey = `${emp.id}:${positionId}`;
      if (pendingPosRef.current.has(cellKey) || positionsLocked) return;
      pendingPosRef.current.add(cellKey);
      const rows = restrictionRows.get(emp.id)?.get(positionId) ?? [];
      const report = startChange(name, positionName);
      markPosition(emp.id, positionId, true);
      try {
        const change = targetBlockChange(
          positionRestrictions,
          emp.id,
          positionId,
          rows,
        );
        const result = await change.save();
        const conflict = restrictionConflict(result, emp.id);
        if (conflict === "blocks") setRefresh(true);
        else if (conflict === "target") positions.reload();
        else if (conflict === "employee") onReload();
        if (result.status === "success" || result.status === "no_change") {
          const saved = result.data;
          const others = rows.filter((r) => r.id !== saved.id);
          setLocalPatch((prev) => {
            const base = restrictions.data;
            const entries = new Map(prev.base === base ? prev.entries : null);
            // Another position in this row may have finished in the meantime.
            const cells = new Map(entries.get(emp.id) ?? base?.get(emp.id));
            cells.set(
              positionId,
              saved.archived_at ? others : [saved, ...others],
            );
            entries.set(emp.id, cells);
            return { base, entries };
          });
        }
        mutationFeedback(
          result,
          undefined,
          report,
          change.message(name, positionName),
        );
      } catch (err) {
        report({ message: errorText(err), stale: false, failed: true });
      } finally {
        pendingPosRef.current.delete(cellKey);
        markPosition(emp.id, positionId, false);
      }
    },
  );

  return (
    <div className="role-matrix-section">
      <div className="role-matrix-bar">
        <div className="cluster" style={{ gap: 8 }}>
          {activePositions.length > 0 && (
            <input
              type="search"
              className="rm-pos-search"
              aria-label="Filter position columns"
              placeholder="Filter positions…"
              value={posQuery}
              onChange={(e) => setPosQuery(e.target.value)}
            />
          )}
          {activePositions.length > 1 && (
            <button
              type="button"
              className="pill"
              aria-pressed={thinFirst}
              onClick={() => setThinFirst((v) => !v)}
            >
              Thinnest bench first
            </button>
          )}
          {spofPositions.length > 0 && (
            <button
              type="button"
              className={`pill${spofOnly ? "" : " is-warn"}`}
              aria-pressed={spofOnly}
              onClick={() => setSpofOnly((v) => !v)}
            >
              {plural(spofPositions.length, "position")} with one or no eligible
              staff
            </button>
          )}
        </div>
        <div className="role-matrix-legend">
          {saving ? (
            <span className="tag tag-muted" role="status" aria-live="polite">
              Saving {savingCount}…
            </span>
          ) : (
            <SaveStatusPill dirty={false} feedback={feedback} />
          )}
          <span>
            <span className="rm-dot" aria-hidden="true">
              ✓
            </span>{" "}
            Works this
          </span>
          <span>
            <span className="rm-dot hatch-off" aria-hidden="true" /> Does not
            work this
          </span>
        </div>
      </div>

      <RecordFeedback
        errorsOnly
        feedback={feedback}
        busy={saving}
        onReload={() => {
          setFeedback(null);
          positions.reload();
          restrictions.reload();
          onReload();
        }}
        reloadLabel="Read again"
      />

      {error && (
        <LoadError
          message={`Who can work which position could not be ${ready ? "refreshed" : "loaded"}. ${error}`}
          onRetry={() => {
            positions.reload();
            restrictions.reload();
          }}
        />
      )}

      {!ready && !error && <LoadingLine text="Loading who can work what…" />}

      {activePositions.length > 0 && visiblePositions.length === 0 && (
        <div className="notice notice-info">
          <p>No positions match “{posQuery}”.</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setPosQuery("");
              setSpofOnly(false);
            }}
          >
            Clear position filter
          </button>
        </div>
      )}

      {editableEmployees.length === 0 ? (
        <div className="empty">
          <h2 ref={emptyHeading} tabIndex={-1}>
            Nobody to show
          </h2>
          <p>
            {narrowed
              ? "No active people match the current search and filters."
              : "Add an active person to say who can work what."}
          </p>
          <div className="cluster" style={{ justifyContent: "center" }}>
            {narrowed && onClearFilters && (
              <button type="button" className="btn" onClick={onClearFilters}>
                Clear filters
              </button>
            )}
            {onAddPerson && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onAddPerson}
              >
                Add person
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          className="role-matrix-wrap"
          role="region"
          aria-label="Who can work what"
        >
          <table
            {...tableProps}
            className="role-matrix-table"
            {...columnHover}
            role="grid"
            aria-label="Shifts and positions each person can work"
          >
            <thead>
              <tr className="rm-group-row">
                <th scope="col" className="rm-staff-col rm-group-head">
                  <span className="visually-hidden">Name</span>
                </th>
                <th
                  scope="colgroup"
                  colSpan={CAP_COLS.length}
                  className="rm-group-head rm-group-end"
                >
                  Shifts and days
                </th>
                {visiblePositions.length > 0 && (
                  <th
                    scope="colgroup"
                    colSpan={visiblePositions.length}
                    className="rm-group-head"
                  >
                    Positions
                  </th>
                )}
              </tr>
              <tr>
                <th scope="col" className="rm-staff-col">
                  Name
                </th>
                {CAP_COLS.map((cap, idx) => {
                  const capCount = capabilityCounts.get(cap.key) ?? 0;
                  return (
                    <th
                      key={cap.key}
                      scope="col"
                      title={`${cap.label}: ${plural(capCount, "person", "people")}`}
                      className={
                        idx === CAP_COLS.length - 1 ? "rm-group-end" : undefined
                      }
                    >
                      <div>{cap.short}</div>
                    </th>
                  );
                })}
                {visiblePositions.map((pos) => {
                  const bench = positionBenchCounts.get(pos.id) ?? 0;
                  const thin = bench <= 1;
                  return (
                    <th
                      key={pos.id}
                      scope="col"
                      title={`${pos.title}: ${plural(bench, "person", "people")}`}
                      className={`rm-pos-col${thin ? " is-spof-col" : ""}`}
                    >
                      <div className="rm-pos-label">{pos.columnLabel}</div>
                      {thin && (
                        <small className="rm-thin">
                          {bench === 0 ? "Nobody" : "1 eligible"}
                        </small>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {editableEmployees.map((emp, r) => (
                <MatrixRow
                  key={emp.id}
                  employee={emp}
                  label={label(emp.id, emp.display_name)}
                  positions={visiblePositions}
                  restrictions={restrictionRows.get(emp.id)}
                  stopCol={r === stop.r ? stop.c : -1}
                  pendingCapability={pendingCapabilities.get(emp.id)}
                  pendingPositions={pendingPositions.get(emp.id)}
                  capabilitiesLocked={!staffReady}
                  positionsLocked={positionsLocked}
                  onSelect={selectEmployee}
                  onToggleCapability={toggleCapability}
                  onTogglePosition={togglePosition}
                />
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th
                  scope="row"
                  className="rm-staff-head"
                  tabIndex={tabStop(totalsRow, 0)}
                >
                  {isStaffFiltered ? "Bench (shown / all)" : "Bench count"}
                </th>
                {CAP_COLS.map((cap, idx) => {
                  const count = capabilityCounts.get(cap.key) ?? 0;
                  const shown = shownCapabilityCounts.get(cap.key) ?? 0;
                  const colIdx = 1 + idx;
                  return (
                    <td
                      key={cap.key}
                      className={[
                        "rm-foot-count",
                        idx === CAP_COLS.length - 1 ? "rm-group-end" : "",
                        count <= 1 ? "is-low" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      title={
                        isStaffFiltered
                          ? `${shown} shown of ${count} eligible active staff`
                          : `${count} eligible active staff`
                      }
                      tabIndex={tabStop(totalsRow, colIdx)}
                    >
                      {count <= 1 && <span aria-hidden="true">! </span>}
                      {isStaffFiltered ? `${shown}/${count}` : count}
                      {count <= 1 && (
                        <span className="visually-hidden"> (low)</span>
                      )}
                    </td>
                  );
                })}
                {visiblePositions.map((pos, idx) => {
                  const count = positionBenchCounts.get(pos.id) ?? 0;
                  const shown = shownPositionBenchCounts.get(pos.id) ?? 0;
                  const colIdx = 1 + CAP_COLS.length + idx;
                  return (
                    <td
                      key={pos.id}
                      className={`rm-foot-count${count <= 1 ? " is-low" : ""}`}
                      title={
                        isStaffFiltered
                          ? `${shown} shown of ${count} eligible active staff`
                          : `${count} eligible active staff`
                      }
                      tabIndex={tabStop(totalsRow, colIdx)}
                    >
                      {count <= 1 && <span aria-hidden="true">! </span>}
                      {isStaffFiltered ? `${shown}/${count}` : count}
                      {count <= 1 && (
                        <span className="visually-hidden"> (low)</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

const MatrixRow = memo(function MatrixRow({
  employee: emp,
  label,
  positions,
  restrictions,
  stopCol,
  pendingCapability,
  pendingPositions,
  capabilitiesLocked,
  positionsLocked,
  onSelect,
  onToggleCapability,
  onTogglePosition,
}: {
  employee: Employee;
  label: string;
  positions: readonly PositionColumn[];
  restrictions: RestrictionRows | undefined;
  stopCol: number;
  pendingCapability: CapKey | undefined;
  pendingPositions: ReadonlySet<string> | undefined;
  capabilitiesLocked: boolean;
  positionsLocked: boolean;
  onSelect: (employee: Employee) => void;
  onToggleCapability: (
    employee: Employee,
    name: string,
    capKey: CapKey,
    capLabel: string,
  ) => Promise<void>;
  onTogglePosition: (
    employee: Employee,
    name: string,
    positionId: string,
    positionName: string,
  ) => Promise<void>;
}) {
  const tabStop = (c: number) => (c === stopCol ? 0 : -1);
  return (
    <tr>
      <th scope="row" className="rm-staff-head">
        <button
          type="button"
          className="rm-staff-link"
          tabIndex={tabStop(0)}
          onClick={() => onSelect(emp)}
        >
          <span className="rm-staff-name">{label}</span>
          <span className="rm-staff-type">
            {typeWords[emp.employment_type]}
          </span>
        </button>
      </th>
      {CAP_COLS.map((cap, idx) => {
        const allowed = emp[cap.key];
        const isBusy = pendingCapability === cap.key;
        const colIdx = 1 + idx;
        return (
          <td
            key={cap.key}
            className={idx === CAP_COLS.length - 1 ? "rm-group-end" : undefined}
          >
            <button
              type="button"
              className={`rm-cell-btn${allowed ? "" : " hatch-off"}`}
              tabIndex={tabStop(colIdx)}
              role="checkbox"
              aria-checked={allowed}
              aria-disabled={
                capabilitiesLocked || pendingCapability !== undefined
              }
              aria-label={`${label} · ${cap.label}`}
              title={`${label} ${allowed ? "works" : "does not work"} ${inSentence(cap.label)}`}
              onClick={() =>
                void onToggleCapability(emp, label, cap.key, cap.label)
              }
            >
              {isBusy ? "…" : allowed ? "✓" : ""}
            </button>
          </td>
        );
      })}
      {positions.map((pos, idx) => {
        const restriction = restrictions?.get(pos.id)?.find(isActive);
        const trained = positionRestrictions.profileAllows(emp, pos);
        const allowed = trained && !restriction;
        const isBusy = pendingPositions?.has(pos.id) ?? false;
        const posName = pos.title;
        const colIdx = 1 + CAP_COLS.length + idx;
        return (
          <td key={pos.id}>
            <button
              type="button"
              className={`rm-cell-btn${allowed ? "" : " hatch-off"}`}
              tabIndex={tabStop(colIdx)}
              role="checkbox"
              aria-checked={allowed}
              aria-disabled={!trained || positionsLocked || isBusy}
              aria-label={`${label} · ${posName}${trained ? "" : " · Requires ORTHO & OR training"}`}
              title={
                !trained
                  ? `${label} needs ORTHO & OR training. Enable ORTHO before editing ${posName}.`
                  : restriction
                    ? `${label} does not work ${posName}${restriction.notes ? `: ${restriction.notes}` : ""}`
                    : `${label} works ${posName}`
              }
              onClick={() => {
                if (trained) void onTogglePosition(emp, label, pos.id, posName);
              }}
            >
              {isBusy ? "…" : allowed ? "✓" : trained ? "" : "—"}
            </button>
          </td>
        );
      })}
    </tr>
  );
});
