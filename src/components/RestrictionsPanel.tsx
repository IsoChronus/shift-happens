import { groupBy } from "../lib/grouping";
import {
  type ActiveStatus,
  type RecordFilter,
  isActive,
  statusSuffix,
} from "../lib/records";
import { capitalize, textSearchKey } from "../lib/text";
import { StatusAndNotesFields } from "./RecordFields";
import {
  useGuardedDraft,
  useSourceSaving,
  type DraftSwitch,
} from "../hooks/useDraftSwitch";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { useMatrixKeys } from "../hooks/useMatrixKeys";
import { StaffMatrixToggleCell, StaffTargetMatrix } from "./StaffTargetMatrix";
import { useStableHandler } from "../schedule/useStableHandler";
import {
  memo,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { Link, useSearchParams } from "react-router";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { RecordStatusTag } from "./RecordStatusTag";
import { useAsyncQuery, useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { listEmployees, type Employee } from "../lib/employees";
import { readCommandResult, type CommandResult } from "../lib/ipc";
import type { Position } from "../lib/positionsCoverage";
import {
  restrictionTargetLabels,
  type ShiftTemplate,
} from "../lib/shiftTemplates";
import { useAnnouncement } from "../lib/announce";
import { useRevealOnMount } from "../lib/reveal";
import { restrictionConflict, targetBlockChange } from "./restrictionTargets";

export type RestrictionTargetRecord = ShiftTemplate | Position;

/** Display copies only. Each restriction command uses the original target id. */
function useNamedTargets<T extends RestrictionTargetRecord>(
  rows: readonly T[] | null,
): readonly T[] {
  return useMemo(() => {
    if (!rows) return [];
    const labels = restrictionTargetLabels(rows);
    return rows.map((row) => {
      const name = labels.get(row.id)!;
      return name === row.name ? row : { ...row, name };
    });
  }, [rows]);
}

export interface RestrictionRecord {
  readonly id: string;
  readonly employee_id: string;
  readonly active_status: ActiveStatus;
  readonly archived_at: string | null;
  readonly notes: string | null;
}
/** The editable part of a cannot-work restriction. */
export interface RestrictionValues {
  readonly targetId: string;
  readonly active_status: ActiveStatus;
  readonly notes: string | null;
}
/** What a restrictions panel manages and the commands it uses. Define it at
 * module level so its functions keep one identity. */
export interface RestrictionTarget<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
> {
  /** What the employee is kept off, in lower case: "shift". */
  readonly noun: string;
  /** The section's id, so other screens can link to it. */
  readonly sectionId: string;
  readonly profileAllows: (employee: Employee, item: T) => boolean;
  /** Null lists every employee's restrictions. */
  readonly list: (
    employeeId: string | null,
    filter: RecordFilter,
  ) => Promise<CommandResult<readonly R[]>>;
  readonly create: (
    employeeId: string,
    values: RestrictionValues,
  ) => Promise<CommandResult<R>>;
  readonly update: (
    row: R,
    values: RestrictionValues,
  ) => Promise<CommandResult<R>>;
  readonly archive: (row: R) => Promise<CommandResult<R>>;
  readonly targetOf: (row: R) => string;
}

type Mutation = ReturnType<typeof useRecordMutation>;
type RestrictionList<R> = ReturnType<typeof useCommandQuery<readonly R[]>>;
export type PersonRestrictionList<R> = RestrictionList<R> & {
  currentCount: number | null;
  onFilterChange: (filter: RecordFilter) => void;
};

/**
 * Cannot-work restrictions for a target category (shifts or positions).
 * Offers both a quick-toggle Staff × Target matrix and a focused single-employee
 * detail view (synced with `?employee=` when linked from other screens).
 */
export function RestrictionsPanel<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  edits,
  targets,
}: {
  target: RestrictionTarget<T, R>;
  edits: DraftSwitch;
  targets: Pick<
    RestrictionList<T>,
    "data" | "currentData" | "error" | "reload"
  >;
}) {
  const [params, setParams] = useSearchParams();
  const linkedId = params.get("employee") ?? "";
  const [mode, setMode] = useState<"matrix" | "employee">(
    linkedId ? "employee" : "matrix",
  );
  // A discarded form counts as unsaved until it has left the screen. Changing
  // the URL before that makes the page ask about the same edits again, so a
  // choice shows here first and goes into the URL after.
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [seenLinkedId, setSeenLinkedId] = useState(linkedId);
  const panelSourceId = useId();
  const setPanelSaving = useSourceSaving(edits, panelSourceId);
  const mutation = useRecordMutation(setPanelSaving);
  if (linkedId !== seenLinkedId) {
    setSeenLinkedId(linkedId);
    setChosenId(null);
    // The last message was about the person shown before.
    mutation.setFeedback(null);
    if (linkedId) setMode("employee");
    // Back leads from a person to the table. Choosing nobody in the picker
    // sets chosenId to "" first, and stays on "One person".
    else if (chosenId === null) setMode("matrix");
  }
  const employeeId = chosenId ?? linkedId;
  const linkTo = useEffectEvent((id: string) => {
    if (id === linkedId) return;
    const next = new URLSearchParams(params);
    if (id) next.set("employee", id);
    else next.delete("employee");
    setParams(next);
  });
  useEffect(() => {
    if (chosenId !== null && !edits.dirty) linkTo(chosenId);
  }, [chosenId, edits.dirty]);

  const employees = useCommandQuery("employees", () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  // The surrounding setup page also refreshes its targets on outside edits.
  useOtherScreenChanges(employees.reload);
  const error = employees.error || targets.error;
  const sourcesReady = !!employees.currentData && !!targets.currentData;
  function reload() {
    if (employees.error) employees.reload();
    if (targets.error) targets.reload();
  }
  const staff = useMemo(
    () => staffLabels(employees.data ?? []).employees(),
    [employees.data],
  );
  const activeStaff = useMemo(() => staff.filter(isActive), [staff]);
  const namedTargets = useNamedTargets(targets.data);
  const activeTargets = useMemo(
    () => namedTargets.filter(isActive),
    [namedTargets],
  );
  const employee = staff.find((e) => e.id === employeeId);
  const titleId = `${target.sectionId}-title`;
  const loaded = !!employees.data && !!targets.data;
  useAnnouncement(
    !loaded && !error ? `Loading people and ${target.noun}s…` : null,
  );
  useAnnouncement(
    loaded &&
      !!employees.data?.length &&
      mode === "employee" &&
      employeeId &&
      !employee
      ? "That person wasn’t found. Choose another person."
      : null,
    "assertive",
  );

  // Back and Forward can remove the focused row, picker or open editor.
  // Leave focus alone when the control stays visible.
  const employeeSelect = useRef<HTMLSelectElement>(null);
  const everyoneButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  useLayoutEffect(() => {
    focusAfterRender(
      () =>
        mode === "employee" ? employeeSelect.current : everyoneButton.current,
      true,
    );
  }, [employeeId, mode, focusAfterRender]);
  const openEmployee = useStableHandler((id: string) => {
    if (edits.saving) return;
    setChosenId(id);
    setMode("employee");
  });

  function switchMode(next: "matrix" | "employee") {
    if (mode === next) return;
    edits.change(() => {
      mutation.setFeedback(null);
      setMode(next);
      if (next === "matrix") setChosenId("");
    });
  }

  return (
    <section
      id={target.sectionId}
      tabIndex={-1}
      className="section"
      aria-labelledby={titleId}
    >
      <header className="section-header">
        <div>
          <h2 id={titleId}>Who can work each {target.noun}</h2>
          <p className="section-lede">
            Press a cell to add or remove a {target.noun} block. Counts include
            staff whose profiles allow the {target.noun} and who have no block
            here. A dash means the staff profile rules it out. Choose one person
            to add notes and see older entries.
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Who to show">
          <button
            ref={everyoneButton}
            type="button"
            disabled={edits.saving}
            aria-pressed={mode === "matrix"}
            onClick={() => switchMode("matrix")}
          >
            Everyone
          </button>
          <button
            type="button"
            disabled={edits.saving}
            aria-pressed={mode === "employee"}
            onClick={() => switchMode("employee")}
          >
            One person
          </button>
        </div>
      </header>

      {error && <LoadError message={error} onRetry={reload} />}
      {!employees.data || !targets.data ? (
        !error && (
          <p className="status-line">Loading people and {target.noun}s…</p>
        )
      ) : employees.data.length === 0 ? (
        <div className="empty">
          <p>
            Nobody is on the staff list yet. Add them on the{" "}
            <Link to="/employees">People</Link> page first.
          </p>
        </div>
      ) : mode === "matrix" ? (
        <RestrictionsMatrix
          target={target}
          onSavingChange={setPanelSaving}
          employees={activeStaff}
          targets={activeTargets}
          sourcesReady={sourcesReady}
          reloadEmployee={employees.reload}
          reloadTargets={targets.reload}
          onOpenEmployee={openEmployee}
        />
      ) : (
        <>
          <div className="toolbar">
            <label className="toolbar-grow">
              Person
              <select
                ref={employeeSelect}
                value={employeeId}
                disabled={!employees.data || mutation.busy}
                onChange={(e) => {
                  const nextId = e.target.value;
                  edits.change(() => {
                    mutation.setFeedback(null);
                    setChosenId(nextId);
                  });
                }}
              >
                <option value="">Choose a person</option>
                {employeeId && employees.data && !employee && (
                  <option value={employeeId}>Person not found</option>
                )}
                {staff.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.display_name}
                    {statusSuffix(e)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {employeeId && !employee ? (
            <div className="notice notice-error">
              <p>That person wasn&rsquo;t found. Choose another person.</p>
            </div>
          ) : !employee ? (
            <div className="empty">
              <p>
                Choose a person to see which {target.noun}s they never work.
              </p>
            </div>
          ) : (
            <RestrictionManager
              key={employee.id}
              target={target}
              employee={employee}
              targets={namedTargets}
              sourcesReady={sourcesReady}
              reloadEmployee={employees.reload}
              reloadTargets={targets.reload}
              edits={edits}
              sourceId={panelSourceId}
              mutation={mutation}
            />
          )}
        </>
      )}
    </section>
  );
}

/** Shared by every employee without restrictions, so memo(MatrixRow) can skip
 * their rows. */
const NO_ROWS: readonly never[] = [];

function activeRestrictions<R extends RestrictionRecord>(
  rows: readonly R[],
  targetOf: (row: R) => string,
) {
  const active = new Map<string, R>();
  for (const row of rows) if (isActive(row)) active.set(targetOf(row), row);
  return active;
}

function RestrictionsMatrix<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  onSavingChange,
  employees,
  targets,
  sourcesReady,
  reloadEmployee,
  reloadTargets,
  onOpenEmployee,
}: {
  target: RestrictionTarget<T, R>;
  onSavingChange: (saving: boolean) => void;
  employees: readonly Employee[];
  targets: readonly T[];
  sourcesReady: boolean;
  reloadEmployee: () => void;
  reloadTargets: () => void;
  onOpenEmployee: (employeeId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [targetSearch, setTargetSearch] = useState("");
  // Only one target can be saving per employee.
  const [pending, setPending] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const pendingRef = useRef<Set<string>>(new Set());
  const [statusNote, setStatusNote] = useState("");
  // An object, so the same error after another failed click is read again.
  const [actionError, setActionError] = useState<{ message: string } | null>(
    null,
  );
  const saving = pending.size > 0;
  useWriteGuard(saving, "these restrictions", !!actionError);
  // Independent writes share one switch guard until the last one finishes.
  useLayoutEffect(() => {
    if (!saving) return;
    onSavingChange(true);
    return () => onSavingChange(false);
  }, [saving, onSavingChange]);
  useAnnouncement(actionError?.message, "assertive", actionError);

  // One read for every employee. Rows of employees not shown are ignored, so
  // an employee list reload needs no matrix reload of its own.
  const matrixQuery = useAsyncQuery(
    `${target.sectionId}:matrix`,
    async (): Promise<ReadonlyMap<string, readonly R[]>> => {
      return groupBy(
        readCommandResult(await target.list(null, "current")),
        (row) => row.employee_id,
      );
    },
  );
  // A refresh replaces every local row. Wait for the other employees'
  // writes before reading the matrix back after a failed change.
  const [refresh, setRefresh] = useState(false);
  useOtherScreenChanges(() => setRefresh(true));
  if (refresh && !saving) {
    setRefresh(false);
    matrixQuery.reload();
  }
  useAnnouncement(
    targets.length > 0 &&
      employees.length > 0 &&
      !matrixQuery.data &&
      !matrixQuery.error
      ? "Loading who works what…"
      : null,
  );

  const [overrides, setOverrides] = useState<Map<string, readonly R[]>>(
    () => new Map(),
  );
  const [seenData, setSeenData] = useState(matrixQuery.data);
  if (matrixQuery.data !== seenData) {
    setSeenData(matrixQuery.data);
    setOverrides(new Map());
  }

  const rowsByEmployee = useMemo(
    () => new Map([...(matrixQuery.data ?? []), ...overrides]),
    [matrixQuery.data, overrides],
  );
  const rowsFor = (empId: string) => rowsByEmployee.get(empId) ?? NO_ROWS;
  const availableByTarget = useMemo(() => {
    const counts = new Map<string, number>();
    for (const emp of employees) {
      const blocked = activeRestrictions(
        rowsByEmployee.get(emp.id) ?? NO_ROWS,
        target.targetOf,
      );
      for (const item of targets) {
        if (!blocked.has(item.id) && target.profileAllows(emp, item))
          counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
      }
    }
    return counts;
  }, [employees, targets, rowsByEmployee, target]);

  // Typing stays quick in a long staff list; the rows catch up after it.
  const find = useMemo(() => staffSearchIndex(employees), [employees]);
  const needle = useDeferredValue(search);
  const filteredEmployees = useMemo(() => find(needle), [find, needle]);

  const targetNeedle = textSearchKey(useDeferredValue(targetSearch));
  const visibleTargets = useMemo(
    () =>
      targetNeedle
        ? targets.filter((t) => textSearchKey(t.name).includes(targetNeedle))
        : targets,
    [targets, targetNeedle],
  );

  const empty = useRef<HTMLParagraphElement>(null);
  const { stop, tableProps } = useMatrixKeys(
    filteredEmployees.map((employee) => employee.id),
    ["staff", ...visibleTargets.map((t) => t.id)],
    empty,
  );

  const ready = sourcesReady && !!matrixQuery.currentData && !refresh;
  async function toggleCell(emp: Employee, t: T) {
    if (pendingRef.current.has(emp.id) || pending.has(emp.id) || !ready) return;
    pendingRef.current.add(emp.id);
    setPending((prev) => new Map(prev).set(emp.id, t.id));
    if (!saving) setActionError(null);
    const current = rowsFor(emp.id);
    try {
      const change = targetBlockChange(target, emp.id, t.id, current);
      const result = await change.save();
      const conflict = restrictionConflict(result, emp.id);
      if (conflict === "target") reloadTargets();
      if (conflict === "employee") reloadEmployee();
      const saved = readCommandResult(result);
      const others = current.filter((r) => r.id !== saved.id);
      const nextRows = saved.archived_at ? others : [saved, ...others];
      setStatusNote(change.message(emp.display_name, t.name));
      setOverrides((prev) => new Map(prev).set(emp.id, nextRows));
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "Couldn’t save the change.";
      const message = `${emp.display_name} · ${t.name}. ${reason}`;
      setActionError((previous) => ({
        message: previous ? previous.message + " " + message : message,
      }));
      setRefresh(true);
    } finally {
      pendingRef.current.delete(emp.id);
      setPending((prev) => {
        const next = new Map(prev);
        next.delete(emp.id);
        return next;
      });
    }
  }
  // A stable handler lets memo(MatrixRow) skip the rows a save doesn't change.
  const onToggle = useStableHandler(
    (emp: Employee, t: T) => void toggleCell(emp, t),
  );

  if (targets.length === 0) {
    return (
      <div className="empty">
        <p ref={empty} tabIndex={-1}>
          No {target.noun} is in use yet. Add one or make one active first.
        </p>
      </div>
    );
  }
  if (employees.length === 0) {
    return (
      <div className="empty">
        <p ref={empty} tabIndex={-1}>
          Nobody on the staff list is active.
        </p>
      </div>
    );
  }
  const loadError = matrixQuery.error && (
    <LoadError message={matrixQuery.error} onRetry={matrixQuery.reload} />
  );
  if (!matrixQuery.data) {
    return loadError || <p className="status-line">Loading who works what…</p>;
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <label className="toolbar-grow">
          Find a person
          <input
            type="search"
            placeholder="Name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {(targets.length >= 6 || targetSearch !== "") && (
          <label>
            Filter {target.noun}s
            <input
              type="search"
              placeholder={`${capitalize(target.noun)} name`}
              value={targetSearch}
              onChange={(e) => setTargetSearch(e.target.value)}
            />
          </label>
        )}
        <div className="toolbar-end">
          <span className="fine-print" role="status" aria-live="polite">
            {saving
              ? `Saving ${pending.size}…`
              : actionError
                ? null
                : statusNote || "Each press saves right away."}
          </span>
        </div>
      </div>
      {actionError && (
        <div className="notice notice-error">
          <p>{actionError.message}</p>
        </div>
      )}
      {loadError}
      <StaffTargetMatrix
        regionLabel={`Who can work each ${target.noun}`}
        tableLabel={`Who can work each ${target.noun}`}
        wrapClassName="table-wrap restriction-matrix-wrap"
        tableClassName="data-table restriction-matrix"
        busy={refresh || matrixQuery.loading}
        tableProps={tableProps}
        head={
          <tr>
            <th scope="col" className="rm-staff-col">
              Person
            </th>
            {visibleTargets.map((t) => {
              const available = availableByTarget.get(t.id) ?? 0;
              return (
                <th key={t.id} scope="col" className="rm-target-col">
                  {t.name}
                  <span
                    className={`rm-col-count${available < employees.length ? " is-blocked" : ""}`}
                  >
                    {available}/{employees.length} eligible here
                  </span>
                </th>
              );
            })}
          </tr>
        }
        body={filteredEmployees.map((emp, r) => (
          <MatrixRow
            stopCol={r === stop.r ? stop.c : -1}
            key={emp.id}
            target={target}
            employee={emp}
            rows={rowsFor(emp.id)}
            targets={visibleTargets}
            ready={ready}
            pendingTarget={pending.get(emp.id)}
            onToggle={onToggle}
            onOpenEmployee={onOpenEmployee}
          />
        ))}
      />
    </div>
  );
}

function MatrixRowView<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employee,
  rows,
  targets,
  ready,
  pendingTarget,
  stopCol,
  onToggle,
  onOpenEmployee,
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  rows: readonly R[];
  targets: readonly T[];
  ready: boolean;
  pendingTarget: string | undefined;
  stopCol: number;
  onToggle: (employee: Employee, target: T) => void;
  onOpenEmployee: (employeeId: string) => void;
}) {
  // A shift or position no longer in use keeps its restrictions but has no
  // column here.
  const activeByTarget = useMemo(
    () => activeRestrictions(rows, target.targetOf),
    [rows, target],
  );
  const blockedCount = targets.filter((t) => activeByTarget.has(t.id)).length;
  return (
    <tr>
      <th scope="row" className="rm-staff-cell">
        <div className="rm-staff">
          <button
            type="button"
            className="btn-link rm-staff-btn"
            tabIndex={stopCol === 0 ? 0 : -1}
            onClick={() => onOpenEmployee(employee.id)}
            title="Show notes and older entries for this person"
          >
            {employee.display_name}
          </button>
          {blockedCount > 0 && (
            <span className="tag">{blockedCount} blocked</span>
          )}
        </div>
      </th>
      {targets.map((t, column) => {
        const activeRow = activeByTarget.get(t.id);
        const isBlocked = Boolean(activeRow);
        const eligible = target.profileAllows(employee, t);
        const profileExcluded = !eligible && !isBlocked;
        const state = isBlocked ? "blocked" : eligible ? "allowed" : "excluded";
        const status = isBlocked
          ? "Blocked"
          : eligible
            ? "Allowed"
            : "Excluded by staff profile";
        const cellBusy = pendingTarget === t.id;
        return (
          <StaffMatrixToggleCell
            key={t.id}
            state={state}
            busy={cellBusy}
            disabled={!ready || pendingTarget !== undefined}
            tabIndex={stopCol === column + 1 ? 0 : -1}
            tdClassName="rm-cell"
            buttonClassName="rm-toggle"
            blockedGlyph="✕"
            title={
              isBlocked
                ? `${employee.display_name} never works ${t.name}.${activeRow?.notes ? ` Note: ${activeRow.notes}` : ""}`
                : eligible
                  ? `${employee.display_name} can work ${t.name}.`
                  : `${employee.display_name}’s profile already excludes ${t.name}.`
            }
            srText={`${status}: ${employee.display_name} on ${t.name}`}
            onToggle={() => {
              if (!profileExcluded) onToggle(employee, t);
            }}
          />
        );
      })}
    </tr>
  );
}
/** memo() loses the type parameters, so the cast keeps them. */
const MatrixRow = memo(MatrixRowView) as typeof MatrixRowView;

/**
 * Employee-scoped restriction manager for embedding directly inside the
 * person's sheet without repeating the person picker.
 */
export function EmployeeRestrictionSection<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employee,
  edits,
  sharedRows,
  targets,
  reloadEmployee,
}: {
  targets: RestrictionList<T>;
  reloadEmployee: () => void;
  target: RestrictionTarget<T, R>;
  employee: Employee;
  edits: DraftSwitch;
  sharedRows: PersonRestrictionList<R>;
}) {
  const sectionSourceId = useId();
  const setSectionSaving = useSourceSaving(edits, sectionSourceId);
  const mutation = useRecordMutation(setSectionSaving);
  const namedTargets = useNamedTargets(targets.data);
  useAnnouncement(
    !targets.data && !targets.error ? `Loading ${target.noun}s…` : null,
  );
  return (
    <>
      {targets.error && (
        <LoadError message={targets.error} onRetry={targets.reload} />
      )}
      {targets.data ? (
        <RestrictionManager
          key={`${target.sectionId}:${employee.id}`}
          target={target}
          employee={employee}
          targets={namedTargets}
          sourcesReady={!!targets.currentData}
          reloadEmployee={reloadEmployee}
          reloadTargets={targets.reload}
          mutation={mutation}
          edits={edits}
          sourceId={sectionSourceId}
          sharedRows={sharedRows}
        />
      ) : (
        !targets.error && <p className="status-line">Loading {target.noun}s…</p>
      )}
    </>
  );
}

function RestrictionManager<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>({
  target,
  employee,
  targets,
  mutation,
  edits,
  sourceId,
  sharedRows,
  sourcesReady,
  reloadEmployee,
  reloadTargets,
}: {
  target: RestrictionTarget<T, R>;
  employee: Employee;
  targets: readonly T[];
  mutation: Mutation;
  edits: DraftSwitch;
  sourceId: string;
  sharedRows?: PersonRestrictionList<R>;
  sourcesReady: boolean;
  reloadEmployee: () => void;
  reloadTargets: () => void;
}) {
  const { busy, feedback, setFeedback, run } = mutation;
  useWriteGuard(busy, "this restriction", feedback?.failed);
  const [historyOpen, setHistoryOpen] = useState(false);
  const scope = historyOpen ? "all" : "current";
  const local = useCommandQuery(
    sharedRows ? null : JSON.stringify([employee.id, scope]),
    () => target.list(employee.id, scope),
  );
  useOtherScreenChanges(() => {
    if (!sharedRows) local.reload();
  });
  const rows = sharedRows ?? local;
  const ready = sourcesReady && !!rows.currentData;
  useAnnouncement(
    !rows.error && (rows.data === null || rows.stale)
      ? "Loading restrictions…"
      : null,
  );
  const employeeActive = isActive(employee);
  const activeTargets = targets.filter(isActive);
  const activeTargetIds = useMemo(
    () => new Set(targets.filter(isActive).map((t) => t.id)),
    [targets],
  );
  // Active rows on active targets are rendered directly on the toggle board.
  // Keep paused, archived, or inactive-target records in the history disclosure.
  const historyRows = useMemo(
    () =>
      (rows.data ?? []).filter((r) => {
        if (!employeeActive) return true;
        return !isActive(r) || !activeTargetIds.has(target.targetOf(r));
      }),
    [rows.data, employeeActive, activeTargetIds, target],
  );
  const [draft, setDraft] = useState<{
    row: R | null;
    values: RestrictionValues;
  } | null>(null);
  const [opened, setOpened] = useState(0);
  const [archive, setArchive] = useState<R | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const togglingRef = useRef(false);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = () => focusAfterRender(() => heading.current);

  const activeByTarget = useMemo(
    () => activeRestrictions(rows.data ?? NO_ROWS, target.targetOf),
    [rows.data, target],
  );

  const restricted = useMemo(() => {
    const ids = new Map<string, string>();
    for (const [tId, row] of activeByTarget) ids.set(tId, row.id);
    return ids;
  }, [activeByTarget]);

  const blockedCount = activeTargets.filter((t) =>
    activeByTarget.has(t.id),
  ).length;
  const byId = new Map(targets.map((t) => [t.id, t]));
  const findTarget = (id: string) => byId.get(id);
  const targetName = (id: string) =>
    findTarget(id)?.name ?? `Unavailable ${target.noun}`;
  const restrictionLabel = (row: R) =>
    `${row.active_status} ${target.noun} restriction for ${employee.display_name} · ${targetName(target.targetOf(row))}`;
  function inEffectStatus(row: R) {
    const linked = findTarget(target.targetOf(row));
    // The status tag beside it already says inactive or archived.
    if (!isActive(row)) return null;
    if (!employeeActive) return "Paused: this person is not active";
    if (!linked || !isActive(linked))
      return `Paused: this ${target.noun} is not in use`;
    return "Blocked";
  }
  function open(row: R | null, values: RestrictionValues) {
    edits.changeFor(sourceId, () => {
      setDraft({ row, values });
      setOpened((v) => v + 1);
      setFeedback(null);
    });
  }
  function changed() {
    setDraft(null);
    // The person sheet refreshes its shared read on each successful write.
    if (!sharedRows) local.reload();
  }
  function refreshConflict(result: CommandResult<R> | null) {
    const conflict = restrictionConflict(result, employee.id);
    if (conflict === "target") reloadTargets();
    if (conflict === "employee") reloadEmployee();
    if (conflict === "blocks") rows.reload();
    return conflict;
  }
  async function quickToggleTarget(t: T) {
    if (togglingRef.current || busy || !ready || !employeeActive) return;
    togglingRef.current = true;
    const trigger = document.activeElement;
    try {
      const change = targetBlockChange(
        target,
        employee.id,
        t.id,
        rows.data ?? NO_ROWS,
      );
      const result = await run(change.save, {
        success: change.message(employee.display_name, t.name),
        onSuccess: changed,
      });
      const conflict = refreshConflict(result);
      if (
        (conflict === "employee" || conflict === "target") &&
        trigger === document.activeElement
      )
        focusHeading();
    } finally {
      togglingRef.current = false;
    }
  }
  async function save(values: RestrictionValues) {
    const row = draft?.row ?? null;
    const result = await run(
      () =>
        row ? target.update(row, values) : target.create(employee.id, values),
      {
        success: "Restriction saved.",
        onSuccess: () => {
          changed();
          focusHeading();
        },
        // Saving disables the form, which drops focus from it. The error above
        // has just scrolled into view, so focus returns without scrolling away.
        onFailure: () =>
          focusAfterRender(() => {
            form.current
              ?.querySelector<HTMLElement>('[type="submit"]')
              ?.focus({ preventScroll: true });
            return null;
          }, true),
      },
    );
    refreshConflict(result);
  }
  async function confirmArchive() {
    if (!archive) return;
    const row = archive;
    const result = await run(() => target.archive(row), {
      success: "Restriction archived.",
      onSuccess: changed,
    });
    setArchive(null);
    if (result?.status === "success" || result?.status === "no_change")
      focusHeading();
  }
  const Noun = capitalize(target.noun);
  return (
    <div className={sharedRows ? "restrictions is-embedded" : "restrictions"}>
      <h3
        ref={heading}
        tabIndex={-1}
        className={sharedRows ? "visually-hidden" : "restrictions-title"}
      >
        Restrictions for {employee.display_name}
      </h3>
      {!employeeActive && (
        <div className="notice notice-warn">
          <p>
            {employee.archived_at
              ? "This person is archived and can’t be reactivated."
              : "This person is inactive. Make them active before adding, moving or turning on a restriction."}{" "}
            You can still edit notes, turn restrictions off or archive them.
          </p>
        </div>
      )}

      {/* Single toggle list for active targets with inline note editing */}
      {employeeActive &&
        activeTargets.length > 0 &&
        rows.data &&
        !rows.error && (
          <div className="restriction-quick-board">
            <div className="restriction-quick-head">
              <span className="field-label">
                {blockedCount === 0
                  ? `No ${target.noun}s blocked`
                  : `${blockedCount} of ${activeTargets.length} blocked`}
              </span>
              <span className="fine-print">
                Click a {target.noun} to toggle a block.
              </span>
            </div>
            <div className="restriction-chip-grid">
              {activeTargets.map((t) => {
                const activeRow = activeByTarget.get(t.id);
                const blocked = Boolean(activeRow);
                const profileAllows = target.profileAllows(employee, t);
                const excluded = !profileAllows && !blocked;
                return (
                  <div
                    key={t.id}
                    className={`restriction-chip${blocked || excluded ? " hatch-off" : ""}`}
                  >
                    <button
                      type="button"
                      className="restriction-chip-toggle"
                      aria-disabled={busy || !ready || excluded}
                      title={
                        excluded
                          ? `Already excluded by ${employee.display_name}’s profile`
                          : activeRow?.notes
                            ? `Note: ${activeRow.notes}`
                            : undefined
                      }
                      onClick={() => {
                        if (!busy && ready && !excluded)
                          edits.changeFor(
                            sourceId,
                            () => void quickToggleTarget(t),
                          );
                      }}
                    >
                      <span className="restriction-chip-name">{t.name}</span>
                      <span className="visually-hidden">: </span>
                      <span className={blocked ? "tag" : "fine-print"}>
                        {blocked
                          ? "Blocked"
                          : profileAllows
                            ? "Allowed"
                            : "Excluded by profile"}
                      </span>
                    </button>
                    {activeRow && (
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet restriction-chip-edit"
                        disabled={busy}
                        title={
                          activeRow.notes
                            ? `Edit note: ${activeRow.notes}`
                            : `Add note for ${t.name}`
                        }
                        onClick={() =>
                          open(activeRow, {
                            targetId: t.id,
                            active_status: activeRow.active_status,
                            notes: activeRow.notes,
                          })
                        }
                      >
                        {activeRow.notes ? "Edit note" : "Add note"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

      {activeTargets.length === 0 && (
        <p className="fine-print restrictions-hint">
          No {target.noun} is in use yet, so there is nothing to block.
        </p>
      )}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={() => {
          setFeedback(null);
          setDraft(null);
          rows.reload();
        }}
        reloadLabel="Reload restrictions and discard edits"
      />
      {draft && (
        <RestrictionForm
          formRef={form}
          key={opened}
          label={Noun}
          rowId={draft.row?.id}
          restricted={restricted}
          ready={ready}
          edits={edits}
          sourceId={sourceId}
          initial={draft.values}
          targets={targets}
          employeeActive={employeeActive}
          busy={busy}
          onSave={(values) => {
            void save(values);
          }}
          onCancel={() => {
            setDraft(null);
            focusHeading();
          }}
        />
      )}
      {rows.error ? (
        <LoadError message={rows.error} onRetry={rows.reload} />
      ) : rows.data === null || rows.stale ? (
        <p className="status-line">Loading restrictions…</p>
      ) : (
        <details
          className="restriction-history-fold"
          open={historyOpen || !employeeActive}
          onToggle={(e) => {
            const isOpen = e.currentTarget.open;
            setHistoryOpen(isOpen);
            sharedRows?.onFilterChange(isOpen ? "all" : "current");
          }}
        >
          <summary>
            {employeeActive
              ? `Paused & archived history${historyRows.length > 0 ? ` (${historyRows.length})` : ""}`
              : `Restrictions (${historyRows.length})`}
          </summary>
          {historyRows.length === 0 ? (
            <p className="fine-print">No paused or archived restrictions.</p>
          ) : (
            <ul
              className={`ruled-list${rows.loading ? " is-refreshing" : ""}`}
              inert={rows.loading}
              aria-busy={rows.loading}
              aria-label={`${Noun} restriction history for ${employee.display_name}`}
            >
              {historyRows.map((r) => {
                const targetId = target.targetOf(r);
                const effect = inEffectStatus(r);
                return (
                  <li key={r.id} className="emp-restriction">
                    <div className="emp-restriction-body">
                      <p className="emp-restriction-title">
                        <strong>{targetName(targetId)}</strong>
                        {!isActive(r) && <RecordStatusTag record={r} />}
                        {effect && <span className="tag">{effect}</span>}
                      </p>
                      {r.notes && <p className="prewrap emp-note">{r.notes}</p>}
                    </div>
                    {!r.archived_at && (
                      <div className="cluster">
                        <button
                          className="btn btn-sm"
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            open(r, {
                              targetId,
                              active_status: r.active_status,
                              notes: r.notes,
                            })
                          }
                        >
                          Edit
                          <span className="visually-hidden">
                            {" "}
                            {restrictionLabel(r)}
                          </span>
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            edits.changeFor(sourceId, () => {
                              setDraft(null);
                              setArchive(r);
                            })
                          }
                        >
                          Archive
                          <span className="visually-hidden">
                            {" "}
                            {restrictionLabel(r)}
                          </span>
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      )}
      {archive && (
        <Confirmation
          title={`Archive ${targetName(target.targetOf(archive))} restriction?`}
          confirmLabel="Archive restriction"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => {
            void confirmArchive();
          }}
          onCancel={() => setArchive(null)}
        >
          <p>
            Other restrictions stay unchanged. Archiving can&rsquo;t be undone.
          </p>
        </Confirmation>
      )}
    </div>
  );
}

function RestrictionForm<T extends RestrictionTargetRecord>({
  formRef,
  label,
  rowId,
  restricted,
  ready,
  edits,
  sourceId,
  initial,
  targets,
  employeeActive,
  busy,
  onSave,
  onCancel,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  /** Names the target field: "Shift". */
  label: string;
  rowId: string | undefined;
  restricted: ReadonlyMap<string, string>;
  ready: boolean;
  edits: DraftSwitch;
  sourceId: string;
  initial: RestrictionValues;
  targets: readonly T[];
  employeeActive: boolean;
  busy: boolean;
  onSave: (values: RestrictionValues) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useGuardedDraft(initial, edits, false, sourceId);
  const existing = restricted.get(values.targetId);
  const duplicate =
    values.active_status === "active" &&
    existing !== undefined &&
    existing !== rowId;
  const noun = label.toLowerCase();
  const creating = rowId === undefined;
  const moved = !creating && values.targetId !== initial.targetId;
  const selected = targets.find((t) => t.id === values.targetId);
  const activeSources = employeeActive && !!selected && isActive(selected);
  // Compare with the saved link. An unsaved deactivation can be undone,
  // and a pending reactivation can still be reversed after a refresh.
  const wasInactive = initial.active_status === "inactive";
  const statusDisabled =
    !activeSources &&
    (creating || (wasInactive && values.active_status === "inactive"));
  let error = "";
  if (!activeSources) {
    if (creating && !employeeActive)
      error =
        "This person is no longer active. Copy your notes before canceling.";
    else if (moved)
      error = employeeActive
        ? `Choose the original ${noun} or an active one.`
        : `Choose the original ${noun} to keep editing this restriction.`;
    else if (creating)
      error = `Choose an active ${noun} to save this restriction.`;
    else if (wasInactive && values.active_status === "active")
      error = employeeActive
        ? `Choose an active ${noun} or set the restriction back to Inactive.`
        : "Set the restriction back to Inactive to save your notes.";
  }
  if (!error && duplicate)
    error = `This ${noun} is already blocked. Choose another one or edit the entry in the list.`;
  const canSave = ready && !busy && !error;
  const canSelect = (t: T) =>
    (!creating && t.id === initial.targetId) || (employeeActive && isActive(t));
  const options = targets.filter(
    (t) => t.id === values.targetId || canSelect(t),
  );
  useRevealOnMount(formRef);
  // A new restriction starts with what to block, a saved one with its notes.
  // The line above already scrolls to the form.
  useEffect(() => {
    formRef.current
      ?.querySelector<HTMLElement>(creating ? "select" : "textarea")
      ?.focus({ preventScroll: true });
  }, [formRef, creating]);
  useAnnouncement(error, "assertive");
  return (
    <form
      ref={formRef}
      className="panel-quiet restriction-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) onSave(values);
      }}
    >
      <fieldset className="form-section" disabled={busy}>
        <legend>{creating ? "New restriction" : "Edit restriction"}</legend>
        <div className="fields">
          <label>
            {label}
            <select
              required
              aria-invalid={!!error}
              disabled={!employeeActive && !moved}
              value={values.targetId}
              onChange={(e) =>
                setValues((v) => ({ ...v, targetId: e.target.value }))
              }
            >
              {!selected && (
                <option value={values.targetId} disabled>
                  Unavailable {noun}
                </option>
              )}
              {options.map((t) => (
                <option key={t.id} value={t.id} disabled={!canSelect(t)}>
                  {t.name}
                </option>
              ))}
            </select>
            {employeeActive && statusDisabled && !error && (
              <span className="field-help">
                Turning on this restriction requires an active {noun}.
              </span>
            )}
          </label>
          <StatusAndNotesFields
            value={values}
            statusDisabled={statusDisabled}
            onChange={(patch) =>
              setValues((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>
      </fieldset>
      {error && (
        <div className="notice notice-error">
          <p>{error}</p>
        </div>
      )}
      <div className="form-actions">
        <button className="btn btn-primary" type="submit" disabled={!canSave}>
          {busy ? "Saving…" : "Save restriction"}
        </button>
        <button
          className="btn btn-quiet"
          type="button"
          disabled={busy}
          onClick={() => edits.changeFor(sourceId, onCancel)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
