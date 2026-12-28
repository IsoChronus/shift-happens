import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useUnkeptDrafts } from "../draft/unkeptDraftList";
import { firstEscape } from "../lib/dialogFocus";
import { formatLocalTimestamp } from "../lib/fileDetails";
import { compareMetadataInstants } from "../lib/records";
import { planChoiceLabel, scheduleHref, type Schedule } from "../lib/schedules";
import { textSearchKey } from "../lib/text";
import { PlanTags } from "../schedule/PlanTags";
import { ScheduleRowMenu } from "./ScheduleRowMenu";
import {
  allListFilters,
  listFilters,
  scheduleLists,
  type ListFilter,
} from "./listFilters";
import type { ScheduleActions } from "./scheduleActions";
import {
  dayNumber,
  monthName,
  ownName,
  periodLabelWithYear,
  periodOf,
  publishTarget,
  scheduleWords,
  type Reminder,
  type ShiftCount,
} from "./yearPlan";

/** A dash matches however it is typed or spaced. */
const searchText = (text: string) =>
  textSearchKey(text).replace(/\s*[–—-]\s*/gu, "-");

/** What a search can match: the name, the dates as the row writes them, and
 * each end as a date or a month with its year. */
function searchable(schedule: Schedule) {
  const { name, start_date, end_date } = schedule;
  const ends = [start_date, end_date].flatMap((date) => [
    periodLabelWithYear({ start: date, end: date }),
    `${monthName(date)} ${date.slice(0, 4)}`,
  ]);
  const dates = periodLabelWithYear(periodOf(schedule));
  return searchText([name, dates, start_date, end_date, ...ends].join(" "));
}

type SortCol = "dates" | "state" | "open" | "publishing" | "updated";

/** Every saved schedule, newest dates first, with search and filters. */
export function ScheduleList({
  schedules,
  filter,
  onFilter,
  today,
  reminder,
  counts,
  details,
  drafts,
  currentId,
  actions,
}: {
  schedules: readonly Schedule[];
  filter: ListFilter;
  onFilter: (filter: ListFilter) => void;
  today: string;
  reminder: Reminder;
  counts: ReadonlyMap<string, ShiftCount>;
  details: ReadonlyMap<string, string>;
  drafts: ReadonlyMap<string, readonly Schedule[]>;
  currentId: string | null;
  actions: ScheduleActions;
}) {
  const [search, setSearch] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>("dates");
  const [sortAsc, setSortAsc] = useState(false);
  const searchField = useRef<HTMLInputElement>(null);
  const unkept = useUnkeptDrafts(schedules);
  const unkeptIds = useMemo(() => new Set(unkept.map((s) => s.id)), [unkept]);
  const lead = reminder.kind === "on" ? reminder.lead : null;
  const sorted = useMemo(() => {
    const dir = sortAsc ? 1 : -1;
    const stateRank = (s: Schedule) =>
      s.archived_at ? 3 : s.status === "final" ? 2 : 1;
    const publishKey = (s: Schedule): number => {
      if (s.archived_at) return 4e9;
      if (s.published_on) return 3e9 + dayNumber(s.published_on);
      if (s.end_date < today) return 2e9 + dayNumber(s.end_date);
      const target = publishTarget(s.start_date, reminder);
      return dayNumber(target ?? s.start_date);
    };
    return [...schedules].sort((a, b) => {
      if (sortCol === "updated") {
        return (
          dir * compareMetadataInstants(a.updated_at, b.updated_at) ||
          b.start_date.localeCompare(a.start_date)
        );
      }
      if (sortCol === "state") {
        return (
          dir * (stateRank(a) - stateRank(b)) ||
          b.start_date.localeCompare(a.start_date)
        );
      }
      if (sortCol === "open") {
        const aOpen = counts.get(a.id)?.open ?? -1;
        const bOpen = counts.get(b.id)?.open ?? -1;
        return (
          dir * (aOpen - bOpen) || b.start_date.localeCompare(a.start_date)
        );
      }
      if (sortCol === "publishing") {
        return (
          dir * (publishKey(a) - publishKey(b)) ||
          b.start_date.localeCompare(a.start_date)
        );
      }
      return (
        dir * a.start_date.localeCompare(b.start_date) ||
        dir * a.end_date.localeCompare(b.end_date) ||
        dir * compareMetadataInstants(a.created_at, b.created_at)
      );
    });
  }, [schedules, sortCol, sortAsc, reminder, today, counts]);
  function toggleSort(col: SortCol) {
    if (sortCol === col) setSortAsc((v) => !v);
    else {
      setSortCol(col);
      setSortAsc(col === "state" || col === "publishing");
    }
  }
  const query = searchText(search.trim());
  const searching = query !== "";
  const searchFiltered = useMemo(() => {
    if (!searching) return sorted;
    return sorted.filter((s) => searchable(s).includes(query));
  }, [sorted, searching, query]);
  const lists = useMemo(
    () => scheduleLists(searchFiltered, lead, today),
    [searchFiltered, lead, today],
  );
  const unfilteredLists = useMemo(
    () => (searching ? scheduleLists(sorted, lead, today) : lists),
    [searching, sorted, lead, today, lists],
  );
  const rows = lists[filter];
  const dueUnknown = reminder.kind === "loading" || reminder.kind === "failed";
  const countOf = (value: ListFilter) =>
    value === "due" && reminder.kind !== "on" ? null : lists[value].length;
  const extraFilter = listFilters.some((item) => item.value === filter)
    ? null
    : (allListFilters.find((item) => item.value === filter) ?? null);

  function emptyText() {
    if (query) return "No schedules match that search.";
    switch (filter) {
      case "due":
        if (reminder.kind === "off")
          return "Publish reminders are turned off, so no drafts are marked due.";
        if (reminder.kind === "failed")
          return "The reminder setting couldn’t be loaded.";
        if (reminder.kind === "loading")
          return "Loading the publish reminder setting…";
        return "No drafts are due in the next 7 days, and none are late.";
      case "needs_action":
        return "No drafts are due soon and no active finals are waiting for publication.";
      case "awaiting":
        return "No active finals are waiting for a publish date.";
      case "archived":
        return "Nothing has been archived.";
      case "final":
        return schedules.some((s) => s.finalized_once)
          ? "No active schedule is final."
          : "No schedule has been made final yet.";
      case "draft":
        return "There are no drafts.";
      case "non_archived":
        if (schedules.length > 0) return "No schedule is active.";
        return "There are no schedules yet.";
      case "all":
        return "There are no schedules yet.";
    }
  }

  const sortGlyph = (col: SortCol) =>
    sortCol === col ? (
      <span aria-hidden="true">{sortAsc ? "↑" : "↓"}</span>
    ) : (
      <span className="sort-idle" aria-hidden="true">
        ↕
      </span>
    );

  return (
    <>
      <div className="yl-bar">
        <div className="pill-row" role="group" aria-label="Show schedules">
          {listFilters.map(({ value, label }) => {
            const count = countOf(value);
            return (
              <button
                key={value}
                type="button"
                className="pill"
                aria-pressed={value === filter}
                onClick={() => onFilter(value)}
              >
                {label}
                {count !== null && <span className="yl-count">{count}</span>}
              </button>
            );
          })}
        </div>
        <input
          ref={searchField}
          type="search"
          className="yl-search"
          aria-label="Search schedules"
          placeholder="Search by name or date"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (!firstEscape(event.nativeEvent) || !search) return;
            event.preventDefault();
            setSearch("");
          }}
        />
      </div>
      {(extraFilter ||
        query ||
        ((filter === "due" || filter === "needs_action") && !dueUnknown)) && (
        <p className="yl-help">
          {extraFilter && (
            <span>
              Filtered: <strong>{extraFilter.label}</strong>{" "}
              <button
                type="button"
                className="btn-link"
                onClick={() => onFilter("needs_action")}
              >
                Show Needs action
              </button>{" "}
            </span>
          )}
          {query && (
            <span>
              Showing {rows.length} of {unfilteredLists[filter].length}.{" "}
            </span>
          )}
          {(filter === "due" || filter === "needs_action") && !dueUnknown && (
            <Link to="/settings?tab=rules">Publication settings</Link>
          )}
        </p>
      )}
      {rows.length === 0 ? (
        <div className="empty">
          <p>{emptyText()}</p>
          {query ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSearch("");
                searchField.current?.focus();
              }}
            >
              Clear search
            </button>
          ) : filter === "due" && reminder.kind === "off" ? (
            <Link className="btn" to="/settings?tab=rules">
              Open publication settings
            </Link>
          ) : (
            schedules.length === 0 && (
              <Link className="btn btn-primary" to="/?open=generate">
                New schedule
              </Link>
            )
          )}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table yl-table">
            <caption className="visually-hidden">
              Saved schedules,{" "}
              {allListFilters.find((item) => item.value === filter)?.label}
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "dates"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`table-sort-btn${sortCol === "dates" ? " is-active" : ""}`}
                    onClick={() => toggleSort("dates")}
                  >
                    Schedule {sortGlyph("dates")}
                  </button>
                </th>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "state"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`table-sort-btn${sortCol === "state" ? " is-active" : ""}`}
                    onClick={() => toggleSort("state")}
                  >
                    State {sortGlyph("state")}
                  </button>
                </th>
                <th
                  scope="col"
                  className="num"
                  aria-sort={
                    sortCol === "open"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`table-sort-btn${sortCol === "open" ? " is-active" : ""}`}
                    onClick={() => toggleSort("open")}
                  >
                    Open {sortGlyph("open")}
                  </button>
                </th>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "publishing"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`table-sort-btn${sortCol === "publishing" ? " is-active" : ""}`}
                    onClick={() => toggleSort("publishing")}
                  >
                    Publishing {sortGlyph("publishing")}
                  </button>
                </th>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "updated"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`table-sort-btn${sortCol === "updated" ? " is-active" : ""}`}
                    onClick={() => toggleSort("updated")}
                  >
                    Last changed {sortGlyph("updated")}
                  </button>
                </th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((schedule) => {
                const archived = schedule.archived_at !== null;
                const count = counts.get(schedule.id);
                const name = ownName(schedule);
                const detail = details.get(schedule.id);
                const dates = periodLabelWithYear(periodOf(schedule));
                const label = planChoiceLabel(schedule, detail);
                const words = scheduleWords(schedule, reminder, today);
                const record =
                  schedule.status === "final" &&
                  !schedule.published_on &&
                  !archived;
                return (
                  <tr key={schedule.id}>
                    <th scope="row">
                      <Link
                        to={scheduleHref(schedule.id)}
                        aria-label={label}
                        title={label}
                      >
                        {dates}
                      </Link>
                      {(name || detail) && (
                        <small>
                          {[name, detail].filter(Boolean).join(" · ")}
                        </small>
                      )}
                    </th>
                    <td>
                      <span className="cluster yl-tags">
                        <PlanTags
                          schedule={schedule}
                          current={schedule.id === currentId}
                        />
                        {unkeptIds.has(schedule.id) && (
                          <span className="tag tag-warn">Unkept</span>
                        )}
                      </span>
                    </td>
                    <td className="num display">
                      {archived || !count ? (
                        <span className="muted">—</span>
                      ) : count.total === 0 ? (
                        <span className="muted">No shifts</span>
                      ) : count.open > 0 ? (
                        <span className="yl-open-count">{count.open}</span>
                      ) : (
                        <span className="muted">0</span>
                      )}
                    </td>
                    <td>
                      {archived ? (
                        schedule.published_on ? (
                          words.head
                        ) : (
                          <span className="muted">Not published</span>
                        )
                      ) : (
                        <>
                          <span
                            className={
                              words.tone === "late" ? "yl-late" : undefined
                            }
                          >
                            {words.head}
                          </span>
                          <small>{words.sub}</small>
                        </>
                      )}
                    </td>
                    <td className="muted">
                      {formatLocalTimestamp(schedule.updated_at)}
                    </td>
                    <td className="actions">
                      <span className="yl-actions">
                        {record && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-haspopup="dialog"
                            aria-label={`Record publication of ${label}`}
                            onClick={() => actions.changes(schedule, "record")}
                          >
                            Record…
                          </button>
                        )}
                        <ScheduleRowMenu
                          schedule={schedule}
                          label={label}
                          isCurrent={schedule.id === currentId}
                          hasTwin={drafts.has(schedule.id)}
                          inlineRecord={record}
                          actions={actions}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
