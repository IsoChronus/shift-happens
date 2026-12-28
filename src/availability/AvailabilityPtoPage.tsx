import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { PeopleTabs } from "../components/PeopleTabs";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { pendingDrafts, useDraftSave } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { listEmployees, type Employee } from "../lib/employees";
import { parseLocalDate, windowDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { isActive } from "../lib/records";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { Popover } from "../Popover";
import {
  DirtySwitchDialog,
  DraftNavigationGuard,
  LoadError,
} from "../RecordControls";
import { EntryList, type ListChoices } from "./EntryList";
import { entryKinds, type EntryKind } from "./entryKinds";
import type { CalendarTarget } from "./TimeOffCalendar";
import { TimeOffView } from "./TimeOffView";
import { calendarOrder, daysFrom, weekWindow } from "./timeOffWeeks";
import { useHome } from "./useTimeOffData";

type RowFilter = "all" | "night" | "weekend";
const rowFilters: readonly (readonly [RowFilter, string])[] = [
  ["all", "Everyone"],
  ["night", "Can work nights"],
  ["weekend", "Can work weekends"],
];
const passes = (employee: Employee, filter: RowFilter) =>
  filter === "all" ||
  (filter === "night"
    ? employee.can_work_night_shift
    : employee.can_work_weekends);

export function AvailabilityPto() {
  const { key: locationKey, search: locationSearch } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const employeeId = searchParams.get("employee") || null;
  function chooseEmployee(id: string | null) {
    if (id === employeeId) return;
    const next = new URLSearchParams(searchParams);
    if (id) next.set("employee", id);
    else next.delete("employee");
    setSearchParams(next, { replace: true });
  }
  const employees = useCommandQuery("employees", () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  // An employee saved elsewhere shows here with its current name and status.
  useOtherScreenChanges(employees.reload);
  const heading = useRef<HTMLHeadingElement>(null);
  const today = useLocalToday();
  const {
    home,
    schedules,
    schedulesKnown,
    error: homeError,
    reload,
  } = useHome(today);

  const [mode, setMode] = useState<"calendar" | "list">("calendar");
  const [pendingMode, setPendingMode] = useState<"calendar" | "list" | null>(
    null,
  );
  // Switching views unmounts the writer without changing the route.
  const { saving } = useDraftSave();
  function requestMode(next: "calendar" | "list") {
    if (next === mode || saving) return;
    if (pendingDrafts()) {
      setPendingMode(next);
      return;
    }
    if (next === "list") setLink(null);
    setMode(next);
  }
  // Null follows the schedule the manager is working on.
  const [date, setDate] = useState<string | null>(null);
  const [weeks, setWeeks] = useState<PeriodWeeks | null>(null);
  const [link, setLink] = useState<CalendarTarget | null>(null);
  const [staffSearch, setStaffSearch] = useState("");
  const [rowFilter, setRowFilter] = useState<RowFilter>("all");
  const [activeOnly, setActiveOnly] = useState(true);
  const nextAddId = useRef(0);
  const [viewBusy, setViewBusy] = useState(false);
  const [addRequest, setAddRequest] = useState<{
    id: number;
    kind: EntryKind;
  } | null>(null);
  const clearAddRequest = useCallback(() => setAddRequest(null), []);
  // Never replay an unconsumed Add request after switching views or navigating.
  const addScope = `${mode}:${locationKey}:${locationSearch}`;
  const [lastAddScope, setLastAddScope] = useState(addScope);
  if (addScope !== lastAddScope) {
    setLastAddScope(addScope);
    if (addRequest !== null) setAddRequest(null);
  }
  const [choices, setChoices] = useState<ListChoices>({
    criteria: { filter: "current", start_date: null, end_date: null },
    kind: "pto",
    type: "available",
  });

  // Existing entries and a proposed date range both open at their first day.
  const linkedStart = searchParams.get("start");
  const linkedEnd = searchParams.get("end");
  const linkedSearch =
    linkedStart === null && linkedEnd === null ? null : searchParams.toString();
  const [followedSearch, setFollowedSearch] = useState<string | null>(null);
  if (linkedSearch !== followedSearch) {
    setFollowedSearch(linkedSearch);
    if (linkedStart !== null && parseLocalDate(linkedStart).ok) {
      const requestId = searchParams.get("request");
      setMode("calendar");
      setDate(linkedStart);
      setStaffSearch("");
      setRowFilter("all");
      setLink(
        employeeId
          ? {
              employeeId,
              date: linkedStart,
              requestId,
              endDate:
                requestId === null &&
                linkedEnd !== null &&
                linkedEnd >= linkedStart &&
                parseLocalDate(linkedEnd).ok
                  ? linkedEnd
                  : null,
            }
          : null,
      );
    } else if (linkedSearch !== null) setLink(null);
  } else if (link && link.employeeId !== employeeId) setLink(null);
  // Removed once read, so the same link works again and the address doesn't
  // bring back an old date.
  useEffect(() => {
    if (linkedStart === null && linkedEnd === null) return;
    const next = new URLSearchParams(searchParams);
    next.delete("start");
    next.delete("end");
    next.delete("request");
    setSearchParams(next, { replace: true });
  }, [linkedStart, linkedEnd, searchParams, setSearchParams]);

  const clearPrefill = useCallback(() => {
    setLink((current) => (current?.endDate ? null : current));
  }, []);
  function goTo(date: string | null) {
    clearPrefill();
    setDate(date);
  }

  const list = useMemo(
    () => (employees.data ? staffLabels(employees.data).employees() : null),
    [employees.data],
  );
  const loadingText = employees.error
    ? ""
    : list === null
      ? "Loading employees…"
      : !schedulesKnown && !homeError
        ? "Loading the schedule…"
        : "";
  useAnnouncement(loadingText);
  const chosen =
    employeeId === null ? null : list?.find((e) => e.id === employeeId);
  const findStaff = useMemo(() => staffSearchIndex(list ?? []), [list]);
  const visibleStaff = useMemo(
    () =>
      // The chosen person stays, so neither a search nor a filter hides them.
      findStaff(staffSearch).filter(
        (e) =>
          e === chosen ||
          ((!activeOnly || isActive(e)) &&
            (mode === "list" || passes(e, rowFilter))),
      ),
    [findStaff, staffSearch, activeOnly, rowFilter, mode, chosen],
  );
  const rows = useMemo(
    () =>
      chosen && !visibleStaff.includes(chosen)
        ? [chosen, ...visibleStaff]
        : visibleStaff,
    [chosen, visibleStaff],
  );
  // List view does not render Calendar's search or shift-capability filters,
  // so derive its staff options from activeOnly and explicit selection alone.
  const listStaff = useMemo(() => {
    const base = (list ?? []).filter(
      (e) => e === chosen || !activeOnly || isActive(e),
    );
    return chosen && !base.includes(chosen) ? [chosen, ...base] : base;
  }, [list, chosen, activeOnly]);

  const view = useMemo(
    () => home && weekWindow(home, date ?? home.opensOn, weeks ?? home.weeks),
    [home, date, weeks],
  );
  const days = useMemo(
    () => (view ? daysFrom(view.start, view.weeks * 7) : []),
    [view],
  );
  const ordered = useMemo(
    () => (home ? calendarOrder(schedules, home.schedule?.id) : schedules),
    [home, schedules],
  );
  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const atHome =
    !home ||
    (home.schedule
      ? first <= home.schedule.end_date && last >= home.schedule.start_date
      : first <= today && last >= today);

  const resetRows = useCallback(() => {
    setStaffSearch("");
    setRowFilter("all");
  }, [setStaffSearch, setRowFilter]);
  const filterCount = (rowFilter !== "all" ? 1 : 0) + (!activeOnly ? 1 : 0);
  const filtered = filterCount > 0;
  const nobody = list?.length === 0;
  const addDisabled =
    saving || viewBusy || (mode === "calendar" && (!home || !view));

  return (
    <section
      className={`time-off-page${mode === "calendar" ? " is-calendar" : ""}`}
      aria-labelledby="page-title"
    >
      {/* Saving a series closes the drawer before navigation can resume. */}
      <DraftNavigationGuard guardSearch />
      {pendingMode && (
        <DirtySwitchDialog
          subject={pendingDrafts() || "time off edits"}
          busy={saving}
          onCancel={() => setPendingMode(null)}
          onDiscard={() => {
            const next = pendingMode;
            setPendingMode(null);
            if (next === "list") setLink(null);
            setMode(next);
          }}
        />
      )}
      <header className="people-header">
        <h1
          id="page-title"
          ref={heading}
          tabIndex={-1}
          className="visually-hidden"
        >
          Time off
        </h1>
        <PeopleTabs employeeId={employeeId} />
        {!nobody && (
          <div className="segmented" role="group" aria-label="View">
            <button
              type="button"
              aria-pressed={mode === "calendar"}
              disabled={saving}
              onClick={() => requestMode("calendar")}
            >
              Calendar
            </button>
            <button
              type="button"
              aria-pressed={mode === "list"}
              disabled={saving}
              onClick={() => requestMode("list")}
            >
              List
            </button>
          </div>
        )}
        {!nobody && mode === "calendar" && !atHome && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => goTo(null)}
          >
            {home?.schedule ? "Back to schedule" : "Back to today"}
          </button>
        )}
        <span className="push" />
        <div className="off-tools">
          {mode === "calendar" && list && list.length > 0 && (
            <>
              {chosen && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet off-chosen"
                  aria-label={`Stop highlighting ${chosen.display_name}`}
                  title="Stop highlighting"
                  onClick={() => {
                    setLink(null);
                    chooseEmployee(null);
                  }}
                >
                  <span className="off-chosen-name">{chosen.display_name}</span>
                  <span className="off-chosen-x" aria-hidden="true">
                    ✕
                  </span>
                </button>
              )}
              <GoToDate onGo={goTo} />
              <Popover
                label={filtered ? `Filter (${filterCount})` : "Filter"}
                className={`btn btn-sm${filtered ? " is-on" : ""}`}
                panelLabel="Which people to show"
                panelRole="dialog"
                panelClassName="off-filter"
              >
                <fieldset>
                  <legend>Show</legend>
                  {rowFilters.map(([value, text]) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="off-rows"
                        checked={rowFilter === value}
                        onChange={() => setRowFilter(value)}
                      />
                      {text}
                    </label>
                  ))}
                </fieldset>
                <label>
                  <input
                    type="checkbox"
                    checked={activeOnly}
                    onChange={(event) => setActiveOnly(event.target.checked)}
                  />
                  Active staff only
                </label>
              </Popover>
            </>
          )}
          {list && list.length > 0 && (
            <Popover
              label="+ Add entry"
              className="btn btn-primary btn-sm"
              disabled={addDisabled}
              title={
                addDisabled
                  ? "Wait for the current action to finish before adding an entry"
                  : undefined
              }
              align="right"
              panelLabel="What to add"
              panelClassName="menu off-add-menu"
            >
              {(["Time off", "Availability"] as const).map((group, gi) => (
                <div key={group} role="group" aria-label={group}>
                  {gi > 0 && <hr className="menu-sep" />}
                  <div className="menu-group-label">{group}</div>
                  {entryKinds
                    .filter((kind) => kind.group === group)
                    .map((kind) => (
                      <button
                        key={kind.label}
                        type="button"
                        className="menu-item"
                        disabled={addDisabled}
                        onClick={() => {
                          if (addDisabled) return;
                          nextAddId.current += 1;
                          setAddRequest({ id: nextAddId.current, kind });
                        }}
                      >
                        <span
                          className={`off-swatch is-${kind.looks}${kind.swatchClass ? ` ${kind.swatchClass}` : ""}`}
                          aria-hidden="true"
                        />
                        <span className="menu-item-label">{kind.label}</span>
                      </button>
                    ))}
                </div>
              ))}
            </Popover>
          )}
        </div>
      </header>
      <div className="page time-off">
        {employees.error && (
          <LoadError
            message={`The staff list couldn’t be loaded. ${employees.error}`}
            onRetry={employees.reload}
          />
        )}
        {homeError && mode === "calendar" && (
          <LoadError
            message={`The schedules couldn’t be loaded. ${homeError}`}
            onRetry={reload}
          />
        )}
        {loadingText && <p className="status-line">{loadingText}</p>}
        {nobody && (
          <div className="empty">
            <h2>No staff yet</h2>
            <p>Add your staff first. Then their time off goes here.</p>
            <Link className="btn btn-primary" to="/employees">
              Go to Staff
            </Link>
          </div>
        )}
        {list &&
          !nobody &&
          (mode === "list" ? (
            <EntryList
              todayDate={today}
              saving={saving}
              employees={list}
              chosen={chosen}
              employeeId={employeeId}
              chooseEmployee={chooseEmployee}
              visibleStaff={listStaff}
              staffSearch={staffSearch}
              setStaffSearch={setStaffSearch}
              activeOnly={activeOnly}
              setActiveOnly={setActiveOnly}
              choices={choices}
              setChoices={setChoices}
              addRequest={addRequest}
              onAddHandled={clearAddRequest}
              onBusyChange={setViewBusy}
            />
          ) : (
            home &&
            view && (
              <TimeOffView
                today={today}
                home={home}
                schedules={ordered}
                schedulesKnown={schedulesKnown}
                reloadSchedules={reload}
                view={view}
                staff={list}
                visible={rows}
                highlightedId={chosen?.id ?? null}
                link={link}
                onClearPrefill={clearPrefill}
                search={staffSearch}
                onSearch={setStaffSearch}
                onWeeks={(count) => {
                  clearPrefill();
                  setWeeks(count);
                }}
                onWeek={(start) => {
                  // A tile of a long view opens that one week.
                  if (view.weeks > 2) setWeeks(1);
                  goTo(start);
                }}
                onPage={(direction) =>
                  goTo(
                    windowDate(date ?? home.opensOn, direction * view.step * 7),
                  )
                }
                onShow={(employee, start) => {
                  clearPrefill();
                  if (!rows.some((e) => e.id === employee)) resetRows();
                  if (start) setDate(start);
                }}
                onShowAll={() => {
                  resetRows();
                  if (!list.some(isActive)) setActiveOnly(false);
                }}
                addRequest={addRequest}
                onAddHandled={clearAddRequest}
                onBusyChange={setViewBusy}
              />
            )
          ))}
      </div>
    </section>
  );
}

function GoToDate({ onGo }: { onGo: (date: string) => void }) {
  const [typed, setTyped] = useState("");
  // Native date inputs report partial years such as 0002 while typing 2027.
  // Jump immediately for common years, and accept any complete date on commit.
  function commit() {
    if (parseLocalDate(typed).ok) onGo(typed);
  }
  return (
    <label className="off-go">
      Go to
      <input
        type="date"
        min="0001-01-01"
        max="9999-12-31"
        value={typed}
        onChange={(event) => {
          const { value } = event.target;
          setTyped(value);
          if (value >= "2000-01-01" && value <= "2100-12-31") onGo(value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
        onBlur={() => {
          commit();
          setTyped("");
        }}
      />
    </label>
  );
}
