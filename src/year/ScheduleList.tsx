import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useUnkeptDrafts } from "../draft/unkeptDrafts";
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

type SortCol = "dates" | "state" | "publishing" | "updated";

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
  }, [schedules, sortCol, sortAsc, reminder, today]);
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
  const visibleFilters = useMemo(() => {
    if (listFilters.some((item) => item.value === filter)) return listFilters;
    const extra = allListFilters.find((item) => item.value === filter);
    return extra ? [...listFilters, extra] : listFilters;
  }, [filter]);

  function help() {
    const orderLabel =
      sortCol === "dates"
        ? sortAsc
          ? "oldest dates first"
          : "newest dates first"
        : sortCol === "state"
          ? sortAsc
            ? "drafts first"
            : "archived first"
          : sortCol === "publishing"
            ? sortAsc
              ? "earliest publish target first"
              : "latest publish status first"
            : sortAsc
              ? "oldest edits first"
              : "most recently changed first";
    let base: string;
    switch (filter) {
      case "all":
        base = "Every saved schedule";
        break;
      case "non_archived":
        base = "Active drafts and finals";
        break;
      case "draft":
        base = "Drafts that can still be edited";
        break;
      case "needs_action":
        base =
          "Drafts due soon or late, plus active finals waiting for a publish date";
        break;
      case "awaiting":
        base =
          "Active finals with no publish date. Review changes, then record when staff received the schedule";
        break;
      case "final": {
        const published = lists.final.length - lists.awaiting.length;
        base = `${published} of ${lists.final.length} published`;
        break;
      }
      case "archived":
        base =
          "Read-only records. An archived schedule can’t be made active again";
        break;
      case "due":
        base =
          reminder.kind === "loading"
            ? "Loading the reminder setting…"
            : reminder.kind === "failed"
              ? "The reminder setting isn’t available, so due drafts can’t be shown"
              : reminder.kind === "off"
                ? "Publish reminders are off"
                : "Drafts to publish within 7 days, and late ones that haven’t ended";
        break;
    }
    return `${base} · Sorted by ${orderLabel}.`;
  }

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
          {visibleFilters.map(({ value, label }) => {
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
      <p className="yl-help">
        {help()}
        {(filter === "due" || filter === "needs_action") && !dueUnknown && (
          <>
            {" "}
            <Link to="/settings?tab=rules">Publication settings</Link>
          </>
        )}
        {query && ` ${rows.length} of ${unfilteredLists[filter].length} shown.`}
      </p>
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
                New schedule…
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
                      {name && <small>{name}</small>}
                      {detail && <small>{detail}</small>}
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
                        {count && !archived && (
                          <span className="fine-print">
                            {count.total === 0
                              ? "No shifts"
                              : count.open > 0
                                ? `${count.open} open`
                                : "All filled"}
                          </span>
                        )}
                      </span>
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
                        {record ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-haspopup="dialog"
                            aria-label={`Record publication of ${label}`}
                            onClick={() =>
                              actions.changes(schedule, "published")
                            }
                          >
                            Record…
                          </button>
                        ) : (
                          <Link
                            className="btn btn-sm"
                            aria-label={`${archived ? "View" : "Open"} ${label}`}
                            to={scheduleHref(schedule.id)}
                          >
                            {archived ? "View" : "Open"}
                          </Link>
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
