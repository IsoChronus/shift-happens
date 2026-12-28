import { shortWeekdays, weekdayNames } from "../lib/calendar";
import { positionDescription } from "../lib/board";
import { useMemo, useRef, useState } from "react";
import type { useCommandQuery } from "../hooks/useCommandQuery";
import { REVIEW_PAGE_SIZE, useReviewPages } from "../hooks/useReviewPages";
import {
  displayLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { shiftShare } from "../lib/schedulingPolicy";
import { buildSafeCsv } from "../lib/calendarExport";
import { useHistoryCsv } from "./useHistoryCsv";
import { HowItWorks, LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";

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

export function CoverageHistory({
  report,
  start,
  end,
  onBusy,
}: {
  report: ReturnType<typeof useCommandQuery<CoverageReport>>;
  start: string;
  end: string;
  onBusy: (busy: boolean) => void;
}) {
  const [gapsOnly, setGapsOnly] = useState(false);
  const [showAllRows, setShowAllRows] = useState(false);
  const [selectedCell, setSelectedCell] = useState<{
    positionId: string;
    weekday: number | null;
  } | null>(null);
  const selectedToggle = useRef<HTMLButtonElement>(null);
  const csvSource = useMemo(
    () => ({ data: report.currentData, gapsOnly, selectedCell }),
    [report.currentData, gapsOnly, selectedCell],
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
  if (selectedCell && !selected) setSelectedCell(null);
  const rows = selected
    ? [...selected.weekdays.values()].filter(
        (r) =>
          (!gapsOnly || r.gaps.length >= 2) &&
          (selectedCell?.weekday === null ||
            r.weekday === selectedCell?.weekday),
      )
    : baseRows;

  function clearSelection(preventScroll = false) {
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
  const detailRows = selected ? rows : tablePages.visible;
  const showHeatmap = heatmap.length > 0 && !showAllRows;
  const showDetailTable =
    Boolean(selected) || showAllRows || heatmap.length === 0;

  return (
    <div aria-busy={report.loading || undefined}>
      <div className="kpi-strip">
        <div className="kpi-tile">
          <span className="kpi-label">Fill rate</span>
          <span className="kpi-value">{fillRate}</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Shifts needed</span>
          <span className="kpi-value">{summary.slots}</span>
        </div>
        <div className={`kpi-tile${summary.open > 0 ? " is-warn" : ""}`}>
          <span className="kpi-label">Open shifts</span>
          <span className="kpi-value">{summary.open}</span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Changed by hand</span>
          <span className="kpi-value">{summary.edited}</span>
        </div>
        <div className={`kpi-tile${repeated.length > 0 ? " is-danger" : ""}`}>
          <span className="kpi-label">Repeated gaps</span>
          <span className="kpi-value">{repeated.length}</span>
        </div>
      </div>

      <div className="hist-subbar">
        <div className="cluster">
          {heatmap.length > 0 && (
            <div
              className="segmented"
              role="group"
              aria-label="Coverage display"
            >
              <button
                type="button"
                disabled={csv.busy}
                aria-pressed={!showAllRows}
                onClick={() => setShowAllRows(false)}
              >
                Grid
              </button>
              <button
                type="button"
                disabled={csv.busy}
                aria-pressed={showAllRows}
                onClick={() => {
                  setSelectedCell(null);
                  setShowAllRows(true);
                }}
              >
                Table ({rows.length})
              </button>
            </div>
          )}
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
        </div>
        <div className="cluster">
          {selected && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={csv.busy}
              onClick={(event) => clearSelection(event.detail > 0)}
            >
              Clear filter: <span title={selected.title}>{selected.name}</span>
              {selectedCell?.weekday !== null &&
              selectedCell?.weekday !== undefined
                ? ` · ${weekdayNames[selectedCell.weekday]}`
                : ""}{" "}
              ×
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            disabled={!rows.length || csv.busy}
            onClick={() => void csv.save(start, end, buildCsv)}
          >
            {selected ? "Export selected CSV" : "Export CSV"}
          </button>
        </div>
      </div>
      {csv.feedback}

      {showHeatmap && (
        <div
          className="review-results"
          role="region"
          aria-label="Open shifts by position and weekday"
        >
          {heatPages.top}
          <div className="table-wrap" key={heatPages.page}>
            <table className="data-table hist-heatmap-table">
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
                          ref={selected?.id === id ? selectedToggle : undefined}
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
                            ? "is-danger"
                            : cell.open > 0
                              ? "is-warn"
                              : "is-zero";
                        const detail =
                          cell &&
                          `${title} on ${weekdayNames[wd]}: ${cell.open} of ${cell.slots} shifts open, on ${cell.gaps.length} ${cell.gaps.length === 1 ? "date" : "dates"}.`;
                        return (
                          <td key={wd} className="num hist-heat-td">
                            {cell ? (
                              <button
                                type="button"
                                className={`hist-heat-cell ${tone}${isCellSelected ? " is-selected" : ""}${dimmed ? " is-dimmed" : ""}`}
                                aria-pressed={isCellSelected}
                                disabled={csv.busy || dimmed}
                                title={
                                  dimmed
                                    ? `${detail} Hidden by Repeated gaps only.`
                                    : `${detail} Click to inspect dates.`
                                }
                                aria-label={
                                  pos === title ? detail : `${pos}, ${detail}`
                                }
                                onClick={() =>
                                  setSelectedCell((cur) =>
                                    cur?.positionId === id && cur.weekday === wd
                                      ? null
                                      : { positionId: id, weekday: wd },
                                  )
                                }
                              >
                                {cell.open > 0 ? cell.open : "·"}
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

      {showDetailTable && (
        <div
          className="hist-drilldown"
          role="region"
          aria-label={
            selected ? "Selected coverage breakdown" : "Full coverage breakdown"
          }
        >
          {selected && (
            <div className="hist-drilldown-head">
              <strong title={selected.title}>
                {selected.name}
                {selectedCell?.weekday !== null &&
                selectedCell?.weekday !== undefined
                  ? ` · ${weekdayNames[selectedCell.weekday]}`
                  : " · All weekdays"}
              </strong>
            </div>
          )}
          {detailRows.length > 0 ? (
            <div className="review-results">
              {!selected && tablePages.top}
              <div
                className="table-wrap"
                key={`${gapsOnly}:${selected?.id ?? "all"}:${tablePages.page}`}
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Position</th>
                      <th scope="col">Weekday</th>
                      <th scope="col" className="num">
                        Open / Needed
                      </th>
                      <th scope="col" className="num">
                        Edited
                      </th>
                      <th scope="col">Gap dates</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailRows.map((r) => (
                      <tr key={`${r.weekday}:${r.positionId}`}>
                        <td>
                          <strong title={r.title}>{r.name}</strong>
                        </td>
                        <td>{weekdayNames[r.weekday]}</td>
                        <td className="num display">
                          {r.open > 0 ? (
                            <strong>{r.open}</strong>
                          ) : (
                            <span className="muted">0</span>
                          )}{" "}
                          / {r.slots}
                        </td>
                        <td className="num display">{r.edited}</td>
                        <td>
                          {r.gaps.length > 0 ? (
                            <span className="fine-print">
                              <strong>
                                {r.gaps.length} of {r.dates}:
                              </strong>{" "}
                              {r.gaps.join(", ")}
                            </span>
                          ) : (
                            <span className="muted">None</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!selected && tablePages.bottom}
            </div>
          ) : (
            <p className="fine-print">
              No repeated gaps matched this selection.
            </p>
          )}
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
          and edited counts can overlap. Click any cell in the grid to inspect
          exact gap dates.
        </p>
      </HowItWorks>
    </div>
  );
}
