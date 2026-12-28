import {
  memo,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useLocation } from "react-router";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import {
  availabilityLabels,
  entryData,
  entryTagClass,
  listAvailability,
  listPto,
  ptoLabels,
  type AvailabilityType,
  type Entry,
  type EntryFilters,
  type PtoEntry,
  type PtoStatus,
} from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { displayFriendlyDate } from "../lib/localDate";
import { isActive } from "../lib/records";
import { useAnnouncement } from "../lib/announce";
import { Popover } from "../Popover";
import { LoadError, RecordFeedback } from "../RecordControls";
import { AnswerBar } from "./AnswerBar";
import { EntryEditor } from "./EntryEditor";
import { draftOf, type EntryKind } from "./entryKinds";
import { entryPeriod } from "./intervalPreview";
import { newEntry, useEntryEditor, usePtoDecision } from "./useEntryEditor";
import { usePtoApprovalGuard } from "./usePtoApprovalGuard";

const pageSize = 50;

export const EntryPanel = memo(function EntryPanel({
  kind,
  type,
  status,
  todayDate,
  activeOnly = false,
  newType,
  setNewType,
  employees,
  defaultEmployeeId,
  filters,
  dateRangeInvalid,
  addRequest,
  onAddHandled,
  onSwitchKind,
  onBusyChange,
}: {
  kind: "availability" | "pto";
  type: AvailabilityType | "";
  status: PtoStatus | "";
  todayDate: string;
  activeOnly?: boolean;
  newType: AvailabilityType;
  setNewType: (value: AvailabilityType) => void;
  employees: readonly Employee[];
  filters: EntryFilters;
  dateRangeInvalid: boolean;
  defaultEmployeeId: string;
  addRequest?: { id: number; kind: EntryKind } | null | undefined;
  onAddHandled?: (() => void) | undefined;
  onSwitchKind?: ((nextKind: "availability" | "pto") => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}) {
  const showEmployee = filters.employee_id === null;
  const query = {
    ...filters,
    active_employees_only: activeOnly && showEmployee,
  };
  const filterKey = JSON.stringify({ kind, query, type, status });
  // Previous and Next keep the range they leave, so the pager, and focus on it,
  // stay in place while the next page loads.
  const [page, setPage] = useState({ filterKey, offset: 0, leaving: "" });
  if (page.filterKey !== filterKey)
    setPage({ filterKey, offset: 0, leaving: "" });
  const { offset } = page;
  // One extra record tells us whether Next is available without a count query.
  const pageRequest = { offset, limit: pageSize + 1 };
  const entries = useCommandQuery<readonly Entry[]>(
    dateRangeInvalid ? null : JSON.stringify([filterKey, offset]),
    () =>
      kind === "availability"
        ? listAvailability(query, type || null, pageRequest)
        : listPto(query, status || null, pageRequest),
  );
  // Archiving or editing the last matching row can empty the current page.
  if (offset && entries.currentData?.length === 0)
    setPage({
      filterKey,
      offset: Math.max(0, offset - pageSize),
      leaving: page.leaving,
    });
  useOtherScreenChanges(entries.reload);
  const [edited, setEdited] = useState<Entry | null>(null);
  const editor = useEntryEditor((entry) => {
    if (entry) setEdited(entry);
    entries.reload();
  });
  const { draft, feedback, setFeedback, setConfirmation } = editor;
  const decision = usePtoDecision(editor.run, entries.reload);
  const { key: place, search } = useLocation();
  function choose(row: Entry | null) {
    const defaultType = type || newType;
    if (type && type !== newType) setNewType(type);
    // Never seed a new entry with a multi-week browse filter range.
    const defaultDate =
      filters.start_date && filters.start_date === filters.end_date
        ? filters.start_date
        : todayDate;
    editor.open(
      row,
      row
        ? entryData(row)
        : newEntry(
            kind,
            defaultType,
            defaultEmployeeId,
            defaultDate,
            defaultDate,
          ),
    );
  }
  const canApproveCurrent = entries.currentData !== null && !entries.loading;
  const approvalGuard = usePtoApprovalGuard<{
    entry: PtoEntry;
    employeeName: string;
  }>({
    canApprove: canApproveCurrent,
    busy: editor.busy,
    deps: [entries.currentData, employees, search, place],
    isCurrentEntry: (entry) =>
      entries.currentData?.some(
        (row) =>
          row.id === entry.id &&
          row.revision === entry.revision &&
          "status" in row &&
          row.status === "requested",
      ) ?? false,
    onApproved: ({ entry, employeeName }) =>
      decision.decide(entry, "approved", employeeName, null),
    onLookupFailed: ({ entry }) => choose(entry),
  });
  const busy = editor.busy || approvalGuard.checking;
  const headerBusy = busy || approvalGuard.hasWarning;
  useEffect(() => {
    onBusyChange?.(headerBusy);
  }, [headerBusy, onBusyChange]);
  useEffect(
    () => () => {
      onBusyChange?.(false);
    },
    [onBusyChange],
  );
  const handledAddId = useRef<number | null>(null);
  useEffect(() => {
    if (!addRequest || handledAddId.current === addRequest.id) return;
    if (busy) return;
    handledAddId.current = addRequest.id;
    if (!draft && !approvalGuard.hasWarning && employees.length > 0) {
      const targetKind =
        addRequest.kind.group === "Availability" ? "availability" : "pto";
      onSwitchKind?.(targetKind);
      const defaultDate =
        filters.start_date && filters.start_date === filters.end_date
          ? filters.start_date
          : todayDate;
      editor.open(
        null,
        draftOf(addRequest.kind, defaultEmployeeId, defaultDate, defaultDate),
        true,
      );
    }
    onAddHandled?.();
  });
  const lastDecision = decision.last;
  // Once the editor changes the entry again, the decision can't be undone.
  if (
    lastDecision &&
    edited?.id === lastDecision.entry.id &&
    edited.revision > lastDecision.entry.revision
  )
    decision.dismiss();
  // A dialog opened over the editor, such as the Inbox, can link to this same
  // page. As on the timeline, the editor was for the view before the link, so
  // it closes, unless a save still has to show its result there.
  const [lastSearch, setLastSearch] = useState(search);
  if (search !== lastSearch) {
    setLastSearch(search);
    if (!busy) {
      if (draft) editor.close();
      setConfirmation(null);
    }
  }
  // No success message: the Undo row says what was decided.
  useAnnouncement(
    lastDecision
      ? `${lastDecision.action === "approved" ? "Approved" : "Denied"} time off for ${lastDecision.employeeName}, ${entryPeriod(lastDecision.entry)}.`
      : "",
    "polite",
    lastDecision,
  );
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const dialogOpen =
    !!draft || !!editor.confirmation || approvalGuard.hasWarning;
  const wasOpen = useRef(false);
  const tableBody = useRef<HTMLTableSectionElement>(null);
  const pressed = useRef<{
    button: HTMLButtonElement;
    entryId: string;
    index: number;
  } | null>(null);
  // Approve, Deny, Undo and Dismiss disappear once used, which would drop
  // keyboard focus. The Edit button of the same row keeps the user's place, or
  // of the row now there if a filter hides the decided one. A second Enter on
  // Edit can't decide another request or undo this one.
  useEffect(() => {
    const closed = wasOpen.current && !dialogOpen;
    wasOpen.current = dialogOpen;
    const press = pressed.current;
    if (!press) {
      // An archived or filtered-out row can no longer receive dialog focus.
      if (closed && document.activeElement === document.body)
        heading.current?.focus({ preventScroll: true });
      return;
    }
    // An approval warning can still be canceled or lead to a write.
    if (dialogOpen || busy || entries.loading) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    if (press.button.isConnected || feedback?.failed) {
      // Don't scroll the error away. A failed Undo also removes its button.
      const target = press.button.isConnected ? press.button : heading.current;
      target?.focus({ preventScroll: true });
      return;
    }
    const shown = tableBody.current?.rows;
    const found =
      entries.data?.findIndex((row) => row.id === press.entryId) ?? -1;
    const index =
      found < 0 ? Math.min(press.index, (shown?.length ?? 0) - 1) : found;
    const edit = shown?.[index]?.querySelector<HTMLElement>(
      "[data-edit-entry], .avail-row-menu > button",
    );
    (edit ?? heading.current)?.focus();
  }, [dialogOpen, busy, entries.loading, entries.data, lastDecision, feedback]);
  /** `index` is the row's position, or -1 from the Undo bar. */
  function rememberPress(
    e: MouseEvent<HTMLButtonElement>,
    entryId: string,
    index: number,
  ) {
    // Only a click made from the keyboard has a click count of 0. Mouse users
    // keep their place.
    pressed.current =
      e.detail === 0 ? { button: e.currentTarget, entryId, index } : null;
  }
  const title = kind === "availability" ? "Availability" : "Time off";
  const noun = kind === "availability" ? "availability" : "time off";

  const employeesById = useMemo(
    () => new Map(employees.map((e) => [e.id, e])),
    [employees],
  );

  const rows = entries.data?.slice(0, pageSize) ?? null;
  const hasNext = (entries.data?.length ?? 0) > pageSize;
  const pageRange =
    !rows || entries.stale || entries.error || !(offset > 0 || hasNext)
      ? ""
      : rows.length === 1
        ? `Entry ${offset + 1}`
        : `Entries ${offset + 1}–${offset + rows.length}`;
  useAnnouncement(pageRange);
  const loadingText =
    !dateRangeInvalid && !entries.error && (!rows || entries.stale)
      ? `Loading ${noun} entries…`
      : "";
  useAnnouncement(loadingText);
  const pagerText = pageRange || (loadingText && page.leaving);
  const canPage = !busy && !entries.loading;
  const turnPage = (by: number) =>
    setPage({ filterKey, offset: offset + by, leaving: pageRange });
  const paginationBar = pagerText ? (
    <div className="toolbar avail-pager">
      <button
        type="button"
        className="btn btn-sm"
        // Stays focusable while loading and at either end, so focus is kept.
        aria-disabled={!canPage || !offset}
        onClick={() => canPage && offset > 0 && turnPage(-pageSize)}
      >
        Previous
      </button>
      <span className="display">{pagerText}</span>
      <button
        type="button"
        className="btn btn-sm"
        aria-disabled={!canPage || !hasNext}
        onClick={() => canPage && hasNext && turnPage(pageSize)}
      >
        Next
      </button>
    </div>
  ) : null;
  return (
    <section className="avail-panel" aria-labelledby={titleId}>
      <h2 ref={heading} tabIndex={-1} id={titleId} className="visually-hidden">
        {title}
      </h2>
      {!draft && (
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => {
            setFeedback(null);
            entries.reload();
          }}
          reloadLabel="Reload entries"
        />
      )}
      {lastDecision && (
        <AnswerBar
          key={`${lastDecision.entry.id}:${lastDecision.entry.revision}`}
          busy={busy}
          onUndo={(e) => {
            rememberPress(e, lastDecision.entry.id, -1);
            decision.undo();
          }}
          onClose={(byHand, e) => {
            if (byHand && e) rememberPress(e, lastDecision.entry.id, -1);
            decision.dismiss();
          }}
        >
          {lastDecision.action === "approved" ? "Approved" : "Denied"} time off
          for <strong>{lastDecision.employeeName}</strong> (
          {entryPeriod(lastDecision.entry)}).
        </AnswerBar>
      )}
      {dateRangeInvalid ? null : entries.error ? (
        <LoadError message={entries.error} onRetry={entries.reload} />
      ) : rows === null || entries.stale ? (
        <p className="status-line">{loadingText}</p>
      ) : rows.length === 0 ? (
        <div
          className={`empty avail-empty${entries.loading ? " is-refreshing" : ""}`}
          aria-busy={entries.loading}
        >
          <p>No {noun} entries match these filters.</p>
        </div>
      ) : (
        <div
          key={offset}
          className={`table-wrap${entries.loading ? " is-refreshing" : ""}`}
          inert={entries.loading}
          aria-busy={entries.loading}
        >
          <table
            className={`data-table avail-table${showEmployee ? " has-employee-col" : ""}`}
          >
            <caption className="visually-hidden">{title} entries</caption>
            <thead>
              <tr>
                {showEmployee && <th scope="col">Employee</th>}
                <th scope="col">
                  {kind === "availability" ? "Type" : "Approval"}
                </th>
                <th scope="col">Dates</th>
                <th scope="col">Time</th>
                <th scope="col">Notes</th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody ref={tableBody}>
              {rows.map((row, index) => {
                const selected = draft?.row?.id === row.id;
                const employee = employeesById.get(row.employee_id);
                const name = employee?.display_name ?? "Employee unavailable";
                const about = `${name}, ${entryPeriod(row)}`;
                const label =
                  "entry_type" in row
                    ? availabilityLabels[row.entry_type]
                    : ptoLabels[row.status];
                const overnight =
                  row.start_time !== null &&
                  row.end_time !== null &&
                  row.end_time < row.start_time;
                const singleDay = row.start_date === row.end_date;
                const canQuickTriage =
                  !("entry_type" in row) &&
                  row.status === "requested" &&
                  isActive(row) &&
                  employee !== undefined &&
                  isActive(employee);
                const recordDimmed = !isActive(row);
                return (
                  <tr
                    key={row.id}
                    className={`avail-row${selected ? " is-selected" : ""}`}
                    aria-current={selected ? "true" : undefined}
                    onClick={(e) => {
                      if (
                        busy ||
                        (e.target instanceof Element &&
                          e.target.closest(
                            "button, a, input, select, [popover]",
                          ))
                      )
                        return;
                      choose(row);
                    }}
                  >
                    {showEmployee && <td>{name}</td>}
                    <td>
                      <span className="cluster avail-status-cell">
                        <span
                          className={
                            entryTagClass[
                              "entry_type" in row ? row.entry_type : row.status
                            ]
                          }
                        >
                          {label}
                        </span>
                        {recordDimmed && <RecordStatusTag record={row} />}
                      </span>
                    </td>
                    <td>
                      {singleDay ? (
                        <span className="display">
                          {displayFriendlyDate(row.start_date)}
                        </span>
                      ) : (
                        <>
                          <span className="display">
                            {displayFriendlyDate(row.start_date)}
                          </span>{" "}
                          –{" "}
                          <span className="display">
                            {displayFriendlyDate(row.end_date)}
                          </span>
                        </>
                      )}
                    </td>
                    <td>
                      {row.is_full_day ? (
                        <span className="avail-all-day">All day</span>
                      ) : (
                        <span className="cluster avail-window">
                          <span className="display">
                            {row.start_time}–{row.end_time}
                          </span>
                          {overnight && <span className="tag">Overnight</span>}
                        </span>
                      )}
                    </td>
                    <td className="avail-notes-cell">
                      <span className="avail-notes-line">
                        {"series_id" in row && row.series_id && (
                          <span
                            className="tag"
                            title="Part of a repeating series"
                          >
                            Repeats
                          </span>
                        )}
                        {row.notes?.trim() ? (
                          <span
                            className="avail-notes-text"
                            title={row.notes.trim()}
                          >
                            {row.notes.trim()}
                          </span>
                        ) : !("series_id" in row && row.series_id) ? (
                          <span className="fine-print">—</span>
                        ) : null}
                      </span>
                    </td>
                    <td className="actions">
                      {canQuickTriage && (
                        <>
                          <button
                            className="btn btn-sm btn-primary"
                            type="button"
                            disabled={busy || !canApproveCurrent}
                            title={
                              !canApproveCurrent
                                ? "Reload the list before approving"
                                : undefined
                            }
                            onClick={(e) => {
                              rememberPress(e, row.id, index);
                              approvalGuard.approve({
                                entry: row,
                                employeeName: name,
                              });
                            }}
                          >
                            {approvalGuard.checkingId === row.id
                              ? "Checking…"
                              : "Approve"}
                            <span className="visually-hidden">
                              {" "}
                              time off for {about}
                            </span>
                          </button>
                          <button
                            className="btn btn-sm"
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              rememberPress(e, row.id, index);
                              decision.decide(row, "denied", name, null);
                            }}
                          >
                            Deny
                            <span className="visually-hidden">
                              {" "}
                              time off for {about}
                            </span>
                          </button>
                        </>
                      )}
                      <span className="avail-row-menu">
                        <Popover
                          label="⋯"
                          ariaLabel={`Actions for ${label} entry for ${about}`}
                          title="Edit or archive"
                          className="btn btn-sm btn-quiet"
                          align="right"
                          disabled={busy}
                          panelLabel={`Actions for ${about}`}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className="menu-item"
                            disabled={busy}
                            onClick={() => choose(row)}
                          >
                            {row.archived_at ? "View details" : "Edit entry"}
                          </button>
                          {!row.archived_at && (
                            <button
                              type="button"
                              role="menuitem"
                              className="menu-item is-danger"
                              disabled={busy}
                              onClick={() => setConfirmation(row)}
                            >
                              Archive entry
                            </button>
                          )}
                        </Popover>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {paginationBar}
      <EntryEditor editor={editor} employees={employees} />
      {approvalGuard.warningDialog}
    </section>
  );
});
