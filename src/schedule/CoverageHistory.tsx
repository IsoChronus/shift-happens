import { shortWeekdays, weekdayNames } from "../lib/calendar";
import { positionDescription } from "../lib/board";
import { Activity, useMemo, useRef, useState } from "react";
import type { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { REVIEW_PAGE_SIZE, useReviewPages } from "../hooks/useReviewPages";
import {
  displayLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";

import type { Schedule } from "../lib/schedules";
import { shiftShare } from "../lib/schedulingPolicy";
import { buildSafeCsv } from "../lib/calendarExport";
import { useHistoryCsv } from "./useHistoryCsv";
import { HowItWorks, LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { Publication } from "./Publication";

interface PositionDay {
  date: string;
  position_id: string;
  slots: number;
  open_slots: number;
  edited: number;
}
export interface CoverageReport {
  days: PositionDay[];
  positions: Record<string, { name: string; title: string }>;
  publications: Record<string, string>;
}

function summarize({ days, positions }: CoverageReport) {
  const groups = new Map<
    string,
    {
      positionId: string;
      weekday: number;
      dates: number;
      gaps: string[];
      slots: number;
      open: number;
      edited: number;
    }
  >();
  let slots = 0,
    open = 0,
    edited = 0;
  // A year has at most 366 dates but can have 100,000 position-days.
  const weekdays = new Map<string, number>();
  const labelsByDate = new Map<string, string>();
  for (const day of days) {
    let weekday = weekdays.get(day.date);
    if (weekday === undefined) {
      const date = parseLocalDate(day.date);
      if (!date.ok) return null;
      weekday = localWeekday(date.value);
      weekdays.set(day.date, weekday);
      labelsByDate.set(day.date, displayLocalDate(day.date));
    }
    const key = weekday + ":" + day.position_id;
    const row = groups.get(key) ?? {
      positionId: day.position_id,
      weekday,
      dates: 0,
      gaps: [],
      slots: 0,
      open: 0,
      edited: 0,
    };
    row.dates++;
    if (day.open_slots) row.gaps.push(day.date);
    row.slots += day.slots;
    row.open += day.open_slots;
    row.edited += day.edited;
    slots += day.slots;
    open += day.open_slots;
    edited += day.edited;
    groups.set(key, row);
  }
  const rows = [...groups.values()]
    .map((row) => ({
      ...row,
      ...positions[row.positionId]!,
      gaps: row.gaps.sort().map((date) => labelsByDate.get(date)!),
    }))
    .sort(
      (a, b) =>
        b.gaps.length - a.gaps.length ||
        b.open - a.open ||
        a.name.localeCompare(b.name) ||
        a.weekday - b.weekday,
    );
  const repeated = rows.filter((row) => row.gaps.length >= 2);
  return { slots, open, edited, rows, repeated };
}

function GapDates({ gaps, dates }: { gaps: readonly string[]; dates: number }) {
  const [expanded, setExpanded] = useState(false);
  if (!gaps.length)
    return <span className="tag tag-ok display">0 of {dates}</span>;
  return (
    <details
      className="fairness-dates"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <span
          className={`tag ${gaps.length >= 2 ? "tag-danger" : "tag-warn"} display`}
        >
          {gaps.length} of {dates}
        </span>
      </summary>
      {expanded && <div>{gaps.join(", ")}</div>}
    </details>
  );
}

export function CoverageHistory({
  report,
  plans,
  details,
  start,
  end,
  saving,
  onDirty,
  onPublicationSaved,
  onBusy,
}: {
  report: ReturnType<typeof useCommandQuery<CoverageReport>>;
  plans: Schedule[];
  details: ReadonlyMap<string, string>;
  start: string;
  end: string;
  saving: boolean;
  onDirty: (id: string, dirty: boolean) => void;
  onPublicationSaved: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const today = useLocalToday();
  const [gapsOnly, setGapsOnly] = useState(false);
  const [showFullTable, setShowFullTable] = useState(false);
  const [selectedCell, setSelectedCell] = useState<{
    positionId: string;
    weekday: number | null;
  } | null>(null);
  const selectedToggle = useRef<HTMLButtonElement>(null);
  const [subTab, setSubTab] = useState<"gaps" | "publications">("gaps");
  const [openedPublications, setOpenedPublications] = useState(false);
  const csvSource = useMemo(
    () => ({ data: report.currentData, gapsOnly, selectedCell, subTab }),
    [report.currentData, gapsOnly, selectedCell, subTab],
  );
  const csv = useHistoryCsv("Coverage", csvSource, onBusy);
  const summary = useMemo(
    () => (report.data ? summarize(report.data) : null),
    [report.data],
  );
  const heatmap = useMemo(() => {
    if (!summary) return [];
    const byPos = new Map<
      string,
      {
        name: string;
        title: string;
        weekdays: Map<number, (typeof summary.rows)[number]>;
      }
    >();
    for (const r of summary.rows) {
      let pos = byPos.get(r.positionId);
      if (!pos) {
        pos = { name: r.name, title: r.title, weekdays: new Map() };
        byPos.set(r.positionId, pos);
      }
      pos.weekdays.set(r.weekday, r);
    }
    return [...byPos.entries()]
      .map(([id, pos]) => ({ id, ...pos }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [summary]);
  // A new window can keep a position but omit its selected weekday.
  // A cell with no repeated gaps is still a valid selection.
  const selectedIndex = useMemo(
    () =>
      selectedCell
        ? heatmap.findIndex(
            (p) =>
              p.id === selectedCell.positionId &&
              (selectedCell.weekday === null ||
                p.weekdays.has(selectedCell.weekday)),
          )
        : -1,
    [heatmap, selectedCell],
  );
  const selected = heatmap[selectedIndex];
  const [previousSummary, setPreviousSummary] = useState(summary);
  const [heatPage, setHeatPage] = useState(0);
  const [tablePage, setTablePage] = useState(0);
  if (summary !== previousSummary) {
    setPreviousSummary(summary);
    setHeatPage(Math.floor(Math.max(0, selectedIndex) / REVIEW_PAGE_SIZE));
    setTablePage(0);
  }
  const heatPages = useReviewPages(
    heatmap,
    heatPage,
    setHeatPage,
    "positions",
    csv.busy,
  );
  const baseRows = (gapsOnly ? summary?.repeated : summary?.rows) ?? [];
  const tablePages = useReviewPages(
    baseRows,
    tablePage,
    setTablePage,
    "rows",
    csv.busy,
  );
  // Keep the report mounted during routine refreshes so open Publication edits
  // and expanded disclosures are never destroyed.
  const waiting = report.stale || !report.data;
  useAnnouncement(
    !report.error && (waiting || report.loading) ? "Loading coverage…" : null,
  );
  useAnnouncement(
    !report.error && !waiting && !summary
      ? "A shift has an invalid operational date."
      : null,
    "assertive",
  );
  if (report.error)
    return <LoadError message={report.error} onRetry={report.reload} />;
  if (waiting) return <p className="status-line">Loading coverage…</p>;
  if (!summary)
    return (
      <p className="notice notice-error">
        A shift has an invalid operational date.
      </p>
    );
  const { repeated } = summary;
  const fillRate =
    summary.slots > 0
      ? shiftShare(summary.slots - summary.open, summary.slots)
      : "100%";
  const fillClass = summary.open > 0 ? "kpi-tile is-warn" : "kpi-tile is-ok";
  if (selectedCell && !selected) setSelectedCell(null);
  // Weekdays were inserted in breakdown order. Selection needs at most seven.
  const rows = selected
    ? [...selected.weekdays.values()].filter(
        (r) =>
          (!gapsOnly || r.gaps.length >= 2) &&
          (selectedCell?.weekday === null ||
            r.weekday === selectedCell?.weekday),
      )
    : baseRows;

  function clearSelection(preventScroll = false) {
    // The selected position may be on another page of the heatmap.
    const target = selectedToggle.current ?? heatPages.firstPager.current;
    target?.focus({ preventScroll });
    setSelectedCell(null);
  }

  function buildCsv() {
    return buildSafeCsv(
      [
        "Position",
        "Weekday",
        "Gap Dates Count",
        "Dates Checked",
        "Open Shifts",
        "Shifts Needed",
        "Edited",
        "Gap Dates",
      ],
      rows.map((r) => [
        r.name,
        weekdayNames[r.weekday],
        r.gaps.length,
        r.dates,
        r.open,
        r.slots,
        r.edited,
        r.gaps.join("; "),
      ]),
    );
  }
  return (
    <div aria-busy={report.loading || undefined}>
      <div className="kpi-strip">
        <div className={fillClass}>
          <span className="kpi-label">Fill rate</span>
          <span className="kpi-value">{fillRate}</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Shifts needed</span>
          <span className="kpi-value">{summary.slots}</span>
        </div>
        <div className={fillClass}>
          <span className="kpi-label">Open shifts</span>
          <span className="kpi-value">{summary.open}</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Changed by hand</span>
          <span className="kpi-value">{summary.edited}</span>
        </div>
        <div
          className={`kpi-tile${repeated.length > 0 ? " is-danger" : " is-ok"}`}
        >
          <span className="kpi-label">Repeated gaps</span>
          <span className="kpi-value">{repeated.length}</span>
        </div>
      </div>

      <div className="hist-subbar">
        <div
          className="segmented"
          role="group"
          aria-label="Coverage history sections"
        >
          <button
            type="button"
            aria-pressed={subTab === "gaps"}
            disabled={saving}
            onClick={() => setSubTab("gaps")}
          >
            Coverage by weekday ({summary.rows.length})
          </button>
          <button
            type="button"
            aria-pressed={subTab === "publications"}
            disabled={csv.busy}
            onClick={() => {
              setOpenedPublications(true);
              setSubTab("publications");
            }}
          >
            Publication lead times ({plans.length})
          </button>
        </div>
        {subTab === "gaps" && (
          <div className="cluster" style={{ gap: 10 }}>
            <label className="choice-line">
              <input
                type="checkbox"
                checked={gapsOnly}
                disabled={csv.busy}
                onChange={(e) => {
                  setGapsOnly(e.target.checked);
                  setTablePage(0);
                }}
              />
              Repeated gaps only ({repeated.length})
            </label>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!rows.length || csv.busy}
              onClick={() => void csv.save(start, end, buildCsv)}
            >
              {selected ? "Export selected CSV" : "Export CSV"}
            </button>
          </div>
        )}
      </div>
      {csv.feedback}

      {/* Hidden, not unmounted, so open publication edits survive a tab switch. */}
      <Activity mode={subTab === "gaps" ? "visible" : "hidden"}>
        {heatmap.length > 0 && (
          <div
            className="review-results"
            role="region"
            aria-label="Open shifts by position and weekday"
            style={{ marginBottom: 14 }}
          >
            <div
              className="cluster"
              style={{ justifyContent: "space-between", marginBottom: 6 }}
            >
              <strong style={{ fontSize: 13 }}>
                Open shifts by position and weekday
              </strong>
              {selected && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={csv.busy}
                  onClick={(event) => clearSelection(event.detail > 0)}
                >
                  Showing <span title={selected.title}>{selected.name}</span>
                  {selectedCell?.weekday !== null &&
                  selectedCell?.weekday !== undefined
                    ? ` · ${weekdayNames[selectedCell.weekday]}`
                    : ""}{" "}
                  · Clear ×
                </button>
              )}
            </div>
            {heatPages.top}
            <div className="table-wrap" key={heatPages.page}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Position</th>
                    {shortWeekdays.map((d) => (
                      <th key={d} scope="col" className="num">
                        {d}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {heatPages.visible.map(
                    ({ id, name: pos, title, weekdays: wk }) => (
                      <tr key={id}>
                        <td>
                          <button
                            ref={
                              selected?.id === id ? selectedToggle : undefined
                            }
                            type="button"
                            className="btn-link"
                            title={title}
                            aria-label={positionDescription(pos, title)}
                            disabled={csv.busy}
                            aria-pressed={
                              selectedCell?.positionId === id &&
                              selectedCell.weekday === null
                            }
                            onClick={() =>
                              setSelectedCell((cur) =>
                                cur?.positionId === id && cur.weekday === null
                                  ? null
                                  : { positionId: id, weekday: null },
                              )
                            }
                          >
                            <strong>{pos}</strong>
                          </button>
                        </td>
                        {shortWeekdays.map((_, wd) => {
                          const cell = wk.get(wd);
                          const isCellSelected =
                            selectedCell?.positionId === id &&
                            selectedCell.weekday === wd;
                          const dimmed =
                            Boolean(cell) && gapsOnly && cell!.gaps.length < 2;
                          const tone = !cell
                            ? ""
                            : cell.gaps.length >= 2
                              ? "tag-danger"
                              : cell.open > 0
                                ? "tag-warn"
                                : "tag-ok";
                          const detail =
                            cell &&
                            `${title} on ${weekdayNames[wd]}: ${cell.open} of ${cell.slots} shifts open, on ${cell.gaps.length} ${cell.gaps.length === 1 ? "date" : "dates"}.`;
                          return (
                            <td key={wd} className="num">
                              {cell ? (
                                <button
                                  type="button"
                                  className={`tag ${tone} display hist-heat-btn${isCellSelected ? " is-selected" : ""}`}
                                  style={dimmed ? { opacity: 0.32 } : undefined}
                                  aria-pressed={isCellSelected}
                                  disabled={csv.busy || dimmed}
                                  title={
                                    dimmed
                                      ? `${detail} Hidden by Repeated gaps only.`
                                      : `${detail} Click to filter table.`
                                  }
                                  aria-label={
                                    pos === title ? detail : `${pos}, ${detail}`
                                  }
                                  onClick={() =>
                                    setSelectedCell((cur) =>
                                      cur?.positionId === id &&
                                      cur.weekday === wd
                                        ? null
                                        : { positionId: id, weekday: wd },
                                    )
                                  }
                                >
                                  {cell.open > 0 ? `${cell.open} open` : "✓"}
                                </button>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
            {heatPages.bottom}
          </div>
        )}
        {selected ? (
          <div
            className="panel-quiet hist-drilldown"
            role="region"
            aria-label="Selected gap breakdown"
          >
            <div
              className="cluster"
              style={{ justifyContent: "space-between", marginBottom: 8 }}
            >
              <strong title={selected.title}>
                {selected.name}
                {selectedCell?.weekday !== null &&
                selectedCell?.weekday !== undefined
                  ? ` · ${weekdayNames[selectedCell.weekday]}`
                  : " · All weekdays"}
              </strong>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={csv.busy}
                onClick={() => clearSelection()}
              >
                Close breakdown
              </button>
            </div>
            {rows.length > 0 ? (
              <ul className="ruled-list">
                {rows.map((r) => (
                  <li key={`${r.weekday}:${r.positionId}`}>
                    <div
                      className="cluster"
                      style={{ justifyContent: "space-between" }}
                    >
                      <span>
                        <strong>{weekdayNames[r.weekday]}</strong> · {r.open}{" "}
                        open of {r.slots} shifts ({r.edited} edited)
                      </span>
                      <span
                        className={`tag ${r.gaps.length >= 2 ? "tag-danger" : r.gaps.length > 0 ? "tag-warn" : "tag-ok"} display`}
                      >
                        {r.gaps.length} of {r.dates} gap{" "}
                        {r.gaps.length === 1 ? "date" : "dates"}
                      </span>
                    </div>
                    {r.gaps.length > 0 && (
                      <p className="fine-print" style={{ marginTop: 4 }}>
                        Gap dates: {r.gaps.join(", ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="fine-print">
                No repeated gaps matched this selection.
              </p>
            )}
          </div>
        ) : (
          rows.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-expanded={showFullTable}
                onClick={() => setShowFullTable((v) => !v)}
              >
                {showFullTable
                  ? "Hide full breakdown table"
                  : `Show full breakdown table (${rows.length} rows)`}
              </button>
            </div>
          )
        )}
        {!selected && showFullTable && rows.length > 0 && (
          <div
            className="review-results"
            role="region"
            aria-label="Full coverage breakdown"
          >
            {tablePages.top}
            <div className="table-wrap" key={`${gapsOnly}:${tablePages.page}`}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Position</th>
                    <th scope="col">Weekday</th>
                    <th scope="col">Dates with gaps</th>
                    <th scope="col" className="num">
                      Open shifts
                    </th>
                    <th scope="col" className="num">
                      Shifts needed
                    </th>
                    <th scope="col" className="num">
                      Edited
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tablePages.visible.map((r) => (
                    <tr key={`${r.weekday}:${r.positionId}`}>
                      <td>
                        <strong title={r.title}>{r.name}</strong>
                      </td>
                      <td>{weekdayNames[r.weekday]}</td>
                      <td>
                        <GapDates gaps={r.gaps} dates={r.dates} />
                      </td>
                      <td className="num display">{r.open}</td>
                      <td className="num display">{r.slots}</td>
                      <td className="num display">{r.edited}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {tablePages.bottom}
          </div>
        )}
        {!rows.length && !selected && (
          <p className="summary-line">
            {gapsOnly
              ? "No position had open shifts on two or more occurrences of the same weekday."
              : "No shifts were needed in this window."}
          </p>
        )}
        <HowItWorks label="How coverage gaps are counted">
          <p>
            Scheduled figures only. Each shift counts once on its operational
            date. Edits include saved changes to staffing, notes or locks. Open
            and edited counts can overlap. Gaps show dates with open shifts out
            of dates requiring that position.
          </p>
        </HowItWorks>
      </Activity>
      <Activity mode={subTab === "publications" ? "visible" : "hidden"}>
        <section className="publication-history">
          <p className="fine-print">
            Record when staff received each final roster. Lead time uses the
            full roster&rsquo;s start date. Recording publication replaces the
            staff comparison. Reopening resets the date but keeps the
            comparison. Archived dates are read-only.
          </p>
          {openedPublications &&
            plans.map((plan) => (
              <Publication
                key={plan.id + ":" + plan.revision}
                plan={plan}
                detail={details.get(plan.id)}
                initial={report.data?.publications[plan.id] ?? null}
                today={today}
                onSaved={onPublicationSaved}
                onDirty={(dirty) => onDirty(plan.id, dirty)}
                onBusy={onBusy}
              />
            ))}
        </section>
      </Activity>
    </div>
  );
}
