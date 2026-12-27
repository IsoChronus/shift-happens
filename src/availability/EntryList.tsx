import {
  useId,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Link } from "react-router";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
import { pendingDrafts } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import type { AvailabilityType, EntryFilters } from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { calendarMonthRange, moveDate } from "../lib/localDate";
import { DirtySwitchDialog, RecordFilterSelect } from "../RecordControls";
import type { EntryKind } from "./entryKinds";
import { EntryPanel } from "./EntryPanel";

const RANGE_ERROR = "“From” date must be on or before “To” date.";

/** What the list shows. The page keeps it while the calendar is open. */
export interface ListChoices {
  readonly criteria: Omit<EntryFilters, "employee_id">;
  readonly kind: "pto" | "availability";
  readonly type: AvailabilityType;
}

/** Single full-width table view of every Time off or Availability record. */
export function EntryList({
  todayDate,
  saving,
  employees: list,
  chosen,
  employeeId,
  chooseEmployee,
  visibleStaff,
  activeOnly,
  setActiveOnly,
  choices: { criteria, kind: newKind, type: newType },
  setChoices,
  addRequest,
  onAddHandled,
  onBusyChange,
}: {
  todayDate: string;
  saving: boolean;
  employees: readonly Employee[];
  chosen: Employee | null | undefined;
  employeeId: string | null;
  chooseEmployee: (id: string | null) => void;
  visibleStaff: readonly Employee[];
  staffSearch: string;
  setStaffSearch: (value: string) => void;
  activeOnly: boolean;
  setActiveOnly: (value: boolean) => void;
  choices: ListChoices;
  setChoices: Dispatch<SetStateAction<ListChoices>>;
  addRequest?: { id: number; kind: EntryKind } | null | undefined;
  onAddHandled?: (() => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}) {
  const [pendingKind, setPendingKind] = useState<ListChoices["kind"] | null>(
    null,
  );
  const setFilters = (
    change: (criteria: ListChoices["criteria"]) => ListChoices["criteria"],
  ) =>
    setChoices((choices) => ({
      ...choices,
      criteria: change(choices.criteria),
    }));
  const setNewKind = (kind: ListChoices["kind"]) => {
    if (kind === newKind || saving) return;
    if (pendingDrafts()) {
      setPendingKind(kind);
      return;
    }
    setChoices((choices) => ({ ...choices, kind }));
  };
  const onTabKeyDown = useTablistKeys(
    ["pto", "availability"] as const,
    newKind,
    setNewKind,
  );
  const tabsId = useId();
  const filters = useMemo(
    () => ({ ...criteria, employee_id: employeeId }),
    [criteria, employeeId],
  );
  const dateRangeInvalid =
    filters.start_date !== null &&
    filters.end_date !== null &&
    filters.start_date > filters.end_date;
  useAnnouncement(dateRangeInvalid ? RANGE_ERROR : "");
  const allSelected = employeeId === null;
  const thisMonthRange = calendarMonthRange(todayDate.slice(0, 7));
  const next30End = moveDate(todayDate, 29) || "9999-12-31";
  const isThisMonth =
    thisMonthRange.ok &&
    filters.start_date === thisMonthRange.value.start_date &&
    filters.end_date === thisMonthRange.value.end_date;
  const isNext30 =
    filters.start_date === todayDate && filters.end_date === next30End;

  return (
    <div className="avail-list-flat">
      {pendingKind && (
        <DirtySwitchDialog
          subject={pendingDrafts() || "entry edits"}
          busy={saving}
          onCancel={() => setPendingKind(null)}
          onDiscard={() => {
            const next = pendingKind;
            setPendingKind(null);
            setChoices((choices) => ({ ...choices, kind: next }));
          }}
        />
      )}
      <div
        className="toolbar avail-list-toolbar"
        role="group"
        aria-label="List filters"
      >
        <div
          className="segmented"
          role="tablist"
          aria-label="Kinds of entries"
          onKeyDown={onTabKeyDown}
        >
          <button
            type="button"
            disabled={saving}
            {...tabProps(newKind === "pto", `${tabsId}-pto`)}
            onClick={() => setNewKind("pto")}
          >
            Time off
          </button>
          <button
            type="button"
            disabled={saving}
            {...tabProps(newKind === "availability", `${tabsId}-availability`)}
            onClick={() => setNewKind("availability")}
          >
            Availability
          </button>
        </div>
        <label>
          Staff
          <select
            value={employeeId ?? ""}
            onChange={(e) => chooseEmployee(e.target.value || null)}
          >
            <option value="">All staff ({visibleStaff.length})</option>
            {visibleStaff.map((e) => (
              <option key={e.id} value={e.id}>
                {e.display_name}
              </option>
            ))}
          </select>
        </label>
        <RecordFilterSelect
          label="Status"
          value={filters.filter}
          onChange={(filter) => setFilters((f) => ({ ...f, filter }))}
        />
        <label>
          From
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={filters.start_date ?? ""}
            onChange={(e) => {
              const nextStart = e.target.value || null;
              setFilters((f) => ({
                ...f,
                start_date: nextStart,
                end_date:
                  nextStart && f.end_date && f.end_date < nextStart
                    ? nextStart
                    : f.end_date,
              }));
            }}
          />
        </label>
        <label>
          To
          <input
            type="date"
            min={filters.start_date ?? "0001-01-01"}
            max="9999-12-31"
            value={filters.end_date ?? ""}
            onChange={(e) =>
              setFilters((f) => ({
                ...f,
                end_date: e.target.value || null,
              }))
            }
          />
        </label>
        <div
          className="pill-row avail-date-presets"
          role="group"
          aria-label="Quick date filters"
        >
          <button
            type="button"
            className="pill"
            aria-pressed={
              filters.start_date === todayDate && filters.end_date === null
            }
            onClick={() =>
              setFilters((f) => ({
                ...f,
                start_date: todayDate,
                end_date: null,
              }))
            }
          >
            Upcoming
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={isThisMonth}
            onClick={() => {
              if (thisMonthRange.ok) {
                setFilters((f) => ({
                  ...f,
                  start_date: thisMonthRange.value.start_date,
                  end_date: thisMonthRange.value.end_date,
                }));
              }
            }}
          >
            This month
          </button>
          <button
            type="button"
            className="pill"
            aria-pressed={isNext30}
            onClick={() => {
              setFilters((f) => ({
                ...f,
                start_date: todayDate,
                end_date: next30End,
              }));
            }}
          >
            Next 30d
          </button>
          {(filters.start_date || filters.end_date) && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={(event) => {
                event.currentTarget.parentElement
                  ?.querySelector("button")
                  ?.focus();
                setFilters((f) => ({
                  ...f,
                  start_date: null,
                  end_date: null,
                }));
              }}
            >
              All dates
            </button>
          )}
        </div>
        <label className="choice-line">
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(e) => setActiveOnly(e.target.checked)}
          />
          Active staff only
        </label>
        {chosen && (
          <span className="cluster">
            <RecordStatusTag record={chosen} />
            <Link
              className="btn btn-sm btn-quiet"
              to={`/employees?employee=${encodeURIComponent(chosen.id)}${chosen.archived_at ? "&show=archived" : ""}`}
            >
              Open {chosen.display_name}
            </Link>
          </span>
        )}
      </div>
      {dateRangeInvalid && <p className="notice notice-warn">{RANGE_ERROR}</p>}

      <div className="tab-panel" {...panelProps(`${tabsId}-${newKind}`)}>
        <EntryPanel
          kind={newKind}
          todayDate={todayDate}
          activeOnly={activeOnly}
          newType={newType}
          setNewType={(type) => setChoices((choices) => ({ ...choices, type }))}
          employees={list}
          defaultEmployeeId={
            chosen?.id ??
            (allSelected && visibleStaff.length === 1
              ? (visibleStaff[0]?.id ?? "")
              : "")
          }
          filters={filters}
          dateRangeInvalid={dateRangeInvalid}
          addRequest={addRequest}
          onAddHandled={onAddHandled}
          onBusyChange={onBusyChange}
          onSwitchKind={(nextKind) => {
            if (nextKind !== newKind && !saving && !pendingDrafts()) {
              setChoices((choices) => ({ ...choices, kind: nextKind }));
            }
          }}
        />
      </div>
    </div>
  );
}
