import { useMemo, useRef, useState, type ReactNode } from "react";
import { DirtyBar } from "../components/DirtyBar";
import { Confirmation, LoadError, SaveStatusPill } from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";
import type { Position } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { CellShiftsDialog } from "./CellShiftsDialog";
import { CopyDayDialog } from "./CopyDayDialog";
import { NeedsGrid, type DayTotals } from "./NeedsGrid";
import { SupplyBar } from "./SupplyBar";
import type { WeeklyNeeds as Needs } from "./useWeeklyNeeds";
import {
  cellKey,
  cellName,
  cellOf,
  cellHours,
  cellTotal,
  coverageClock,
  coveragePositions,
  coverageShifts,
  dayList,
  hourlyStaffing,
  mixOf,
  peopleAtWork,
  positionName,
  saveSteps,
  usualLine,
  withTotal,
  type Cell,
  type NeedLine,
  type SaveStep,
} from "./weeklyNeeds";

/** A normal week: how many people each position needs on each day. */
export function WeeklyNeeds({
  needs,
  positions: rawPositions,
  shifts: rawShifts,
  workweekStart,
  overtimeThreshold,
  version,
  refreshSources,
  onOpenPositions,
  sourcesCurrent,
  children,
}: {
  needs: Needs;
  /** Null until read. */
  positions: readonly Position[] | null;
  shifts: readonly ShiftTemplate[] | null;
  workweekStart: Weekday;
  overtimeThreshold: number | null;
  version: number;
  refreshSources: () => void;
  onOpenPositions: () => void;
  sourcesCurrent: boolean;
  /** Page messages, shown above the week. */
  children: ReactNode;
}) {
  const grid = useRef<HTMLTableElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const [selection, setSelection] = useState<Cell | null>(null);
  const [picking, setPicking] = useState<{
    cell: Cell;
    startCount: number;
    typedAt?: number | undefined;
  } | null>(null);
  const [copying, setCopying] = useState(false);
  const [removals, setRemovals] = useState<{
    changes: Needs["changed"];
    steps: readonly SaveStep[];
    lines: readonly { id: string; text: string }[];
  } | null>(null);
  const [outcome, setOutcome] = useState<{
    saved: number;
    failures: readonly { key: string; name: string; message: string }[];
  } | null>(null);
  const [blocked, setBlocked] = useState("");
  const [showCurve, setShowCurve] = useState(false);
  const [curveDay, setCurveDay] = useState<Weekday | "avg" | "active">(
    "active",
  );
  const { week, changed, saving, current: needsCurrent } = needs;
  const positions = useMemo(
    () => rawPositions && coveragePositions(rawPositions),
    [rawPositions],
  );
  const shifts = useMemo(
    () => rawShifts && coverageShifts(rawShifts),
    [rawShifts],
  );
  const byId = useMemo(
    () => new Map(positions?.map((p) => [p.id, p])),
    [positions],
  );
  const shiftsById = useMemo(
    () => new Map(shifts?.map((s) => [s.id, s])),
    [shifts],
  );
  // An unsaved shift can outlive its position or template. Check the entire
  // draft before the first write, but still allow clearing a retired entry.
  const unavailable = useMemo(() => {
    const keys: string[] = [];
    if (sourcesCurrent) {
      for (const [key, { lines }] of changed) {
        if (!lines.length) continue;
        const position = byId.get(cellOf(key).positionId);
        if (
          !position ||
          !isActive(position) ||
          lines.some(({ shiftId }) => {
            const shift = shiftsById.get(shiftId);
            return !shift || !isActive(shift);
          })
        )
          keys.push(key);
      }
    }
    return keys;
  }, [byId, changed, shiftsById, sourcesCurrent]);
  const count = changed.size;
  const canSave =
    count > 0 &&
    needs.ready &&
    !saving &&
    sourcesCurrent &&
    !unavailable.length;
  // A refreshed week may remove a different set of shifts.
  if (removals && (!canSave || removals.changes !== changed)) setRemovals(null);

  const orderedWeekdays = useMemo(() => {
    const startIdx = sundayFirst.indexOf(workweekStart);
    return [...sundayFirst.slice(startIdx), ...sundayFirst.slice(0, startIdx)];
  }, [workweekStart]);

  const cells = useMemo(
    () =>
      [...needsCurrent].map(([key, lines]) => ({
        ...cellOf(key),
        lines,
      })),
    [needsCurrent],
  );
  const totals = useMemo(() => {
    const byDay = new Map(
      sundayFirst.map((day) => [day, { shifts: 0, minutes: 0 }]),
    );
    for (const { day, lines } of cells) {
      const total = byDay.get(day)!;
      for (const line of lines) {
        total.shifts += line.count;
        total.minutes +=
          line.count * (shiftsById.get(line.shiftId)?.paid_minutes ?? 0);
      }
    }
    return byDay;
  }, [cells, shiftsById]);
  const days = orderedWeekdays.map((day): DayTotals => {
    const plan = week?.[day];
    return {
      day,
      missing: !plan ? "No plan" : plan.error ? "Not loaded" : "",
      plan: needs.planName(day),
      ...totals.get(day)!,
    };
  });
  const failed = days.filter((day) => day.missing === "Not loaded");
  const unplanned = days.filter((day) => day.missing === "No plan");
  const open = days.filter((day) => !day.missing).map(({ day }) => day);
  const canFill = sourcesCurrent && needs.ready && !saving;
  const canCopy = canFill && !unavailable.length && open.length > 1;
  const complete = !!week && !failed.length;
  const rows = useMemo(() => {
    const used = new Set(cells.map((cell) => cell.positionId));
    return (positions ?? [])
      .filter((p) => isActive(p) || used.has(p.id))
      .sort((a, b) => a.sort_order - b.sort_order);
  }, [positions, cells]);
  // Clearing a retired position's last cell removes the whole row.
  const active =
    selection &&
    open.includes(selection.day) &&
    rows.some((row) => row.id === selection.positionId)
      ? selection
      : null;
  const effectiveCurveDay: Weekday | "avg" =
    curveDay === "active" ? (active?.day ?? "avg") : curveDay;
  const work = useMemo(
    () => (complete ? peopleAtWork(cells, shiftsById) : null),
    [complete, cells, shiftsById],
  );
  const stackedCurve =
    work &&
    hourlyStaffing(
      work,
      effectiveCurveDay === "avg"
        ? orderedWeekdays.filter((day) => week?.[day])
        : [effectiveCurveDay],
    );

  const focusCell = (key?: string) =>
    grid.current?.querySelector<HTMLElement>(
      key ? `[data-cell="${CSS.escape(key)}"]` : '[data-cell][tabindex="0"]',
    ) ?? heading.current;
  function change(next: ReadonlyMap<string, readonly NeedLine[]>) {
    setOutcome(null);
    setBlocked("");
    needs.edit(next);
  }
  function restoreCells(keys: readonly string[]) {
    change(new Map(keys.map((key) => [key, needs.saved.get(key) ?? []])));
    focusAfterRender(() => focusCell());
  }
  function canPick(positionId: string) {
    const position = byId.get(positionId);
    return !!position && isActive(position);
  }
  function setNumber(
    cell: Cell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) {
    if (!canPick(cell.positionId)) {
      if (total >= cellTotal(from)) return;
      // Keep keyboard focus when the last edit held the row in the grid.
      if (!total) focusAfterRender(() => focusCell(), true);
    }
    const key = cellKey(cell);
    const lines = withTotal(
      mixOf(from, needs.saved.get(key) ?? []),
      total,
      usualLine(cell, needs.saved, needs.current, shiftsById),
    );
    if (!lines) return setPicking({ cell, startCount: total, typedAt });
    change(new Map([[key, lines]]));
    announce(String(total));
  }
  function copyDay(from: Weekday, to: readonly Weekday[]) {
    if (
      !canCopy ||
      !open.includes(from) ||
      to.some((day) => !open.includes(day))
    )
      return;
    change(
      new Map(
        to.flatMap((day) =>
          rows.map((position) => [
            cellKey({ day, positionId: position.id }),
            needs.linesAt(from, position.id),
          ]),
        ),
      ),
    );
    setCopying(false);
    announce(`${weekdayLabels[from]} copied to ${dayList(to)}. Not saved yet.`);
  }
  function fillRow(
    positionId: string,
    fromDay: Weekday,
    targetDays: readonly Weekday[],
  ) {
    if (
      !canFill ||
      !open.includes(fromDay) ||
      !canPick(positionId) ||
      targetDays.length === 0 ||
      unavailable.includes(cellKey({ day: fromDay, positionId }))
    )
      return;
    const sourceLines = needs.linesAt(fromDay, positionId);
    change(
      new Map(
        targetDays.map((day) => [cellKey({ day, positionId }), sourceLines]),
      ),
    );
    announce(
      `Filled ${positionName(byId.get(positionId))} across ${dayList(targetDays)}. Not saved yet.`,
    );
  }

  function askToSave() {
    if (!canSave || !week) return;
    const bare = days.find(
      ({ day, shifts: left }) => !left && !!week[day]?.items.length,
    );
    if (bare) {
      const message = `${weekdayLabels[bare.day]} needs at least one shift. Give it one, then save.`;
      setBlocked(message);
      announce(message, "assertive");
      const emptied = [...changed.keys()].find(
        (key) => cellOf(key).day === bare.day,
      );
      focusCell(emptied)?.focus();
      return;
    }
    const steps = saveSteps(week, changed, byId);
    // One line for each shift a position loses, with its days.
    const lost = new Map<string, { name: string; days: Weekday[] }>();
    for (const step of steps) {
      if (step.kind !== "archive") continue;
      const { day, positionId } = cellOf(step.key);
      const { shift_template_id: shiftId, actual_start_day_offset: start } =
        step.row;
      const id = JSON.stringify([
        positionId,
        shiftId,
        start,
        step.row.actual_end_day_offset,
      ]);
      const entry = lost.get(id);
      if (entry) entry.days.push(day);
      else
        lost.set(id, {
          name: `${positionName(byId.get(positionId))} ${coverageClock(shiftsById.get(shiftId), start)}`,
          days: [day],
        });
    }
    if (lost.size)
      setRemovals({
        changes: changed,
        steps,
        lines: [...lost].map(([id, { name, days }]) => ({
          id,
          text: `${name}: ${dayList(days)}`,
        })),
      });
    else void save(steps);
  }
  async function save(steps: readonly SaveStep[]) {
    setRemovals(null);
    if (!canSave) return;
    setBlocked("");
    setOutcome(null);
    const { saved, failures } = await needs.save(steps);
    setOutcome({
      saved,
      failures: failures.map(({ key, message }) => ({
        key,
        name: cellName(key, byId),
        message,
      })),
    });
    if (failures.length) {
      announce(
        `${plural(failures.length, "change")} not saved. ${saved ? `${plural(saved, "change")} saved.` : ""}`,
        "assertive",
      );
      refreshSources();
    } else {
      announce(`Saved ${plural(saved, "change")}.`);
      needs.reload();
    }
  }

  const overtaken = needs.overtaken;
  useAnnouncement(
    unavailable.length > 0
      ? "A position or shift is no longer active. Clear or replace it before saving."
      : null,
    "assertive",
  );
  useAnnouncement(
    overtaken.length && !saving
      ? `${plural(overtaken.length, "number")} you changed also changed somewhere else.`
      : null,
  );
  const activeLines = active && needs.linesAt(active.day, active.positionId);
  const otherOpenDays = active ? open.filter((d) => d !== active.day) : [];

  return (
    <>
      <header className="view-head wn-head">
        <div>
          <h1 id="page-title" ref={heading} tabIndex={-1}>
            Weekly needs
          </h1>
          <p>A normal week. Holidays have their own.</p>
        </div>
        <div className="push cluster">
          <SaveStatusPill
            dirty={count > 0}
            feedback={
              outcome && !outcome.failures.length
                ? {
                    message: `Saved ${plural(outcome.saved, "change")}.`,
                    stale: false,
                    failed: false,
                  }
                : null
            }
          />
        </div>
      </header>
      <DirtyBar
        dirty={count > 0}
        busy={saving}
        saveLabel={`Save ${plural(count, "change")}`}
        saveDisabled={!canSave}
        onSave={askToSave}
        onDiscard={() => {
          setOutcome(null);
          setBlocked("");
          needs.putBack();
        }}
      />
      {children}
      {unavailable.length > 0 && (
        <div className="notice notice-error">
          <p>
            A position or shift is no longer active. Clear or replace it before
            saving. Affected cells include{" "}
            {unavailable.map((key) => cellName(key, byId)).join(", ")}.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={saving || !needs.ready}
            onClick={() => restoreCells(unavailable)}
          >
            Discard {unavailable.length === 1 ? "this change" : "these changes"}
          </button>
        </div>
      )}
      {needs.error && (
        <LoadError message={needs.error} onRetry={needs.reload} />
      )}
      {week && positions && shifts && (
        <>
          {rows.length > 0 && (
            <SupplyBar
              overtimeThreshold={overtimeThreshold}
              minutes={days.reduce((sum, day) => sum + day.minutes, 0)}
              shifts={days.reduce((sum, day) => sum + day.shifts, 0)}
              complete={complete}
              version={version}
            />
          )}
          {failed.length > 0 && (
            <LoadError
              message={`${dayList(failed.map(({ day }) => day))} couldn't be loaded, so nothing can be saved yet. ${week[failed[0]!.day]?.error ?? ""}`}
              onRetry={needs.reload}
            />
          )}
          {unplanned.length > 0 && (
            <p className="notice notice-warn">
              {dayList(unplanned.map(({ day }) => day))}{" "}
              {unplanned.length === 1 ? "has" : "have"} no default coverage
              plan, so new schedules ask for nobody then. Pick one in the
              Coverage plans tab above.
            </p>
          )}
          {blocked && <p className="notice notice-error">{blocked}</p>}
          {!!outcome?.failures.length && (
            <div className="notice notice-error wn-failures">
              <p>
                {plural(outcome.failures.length, "change")} not saved
                {outcome.saved > 0 &&
                  `, ${plural(outcome.saved, "other")} saved`}
                . {outcome.failures.length === 1 ? "It is" : "They are"} still
                outlined below, so you can try again.
              </p>
              <ul>
                {outcome.failures.map(({ key, name, message }) => (
                  <li key={key}>
                    <strong>{name}:</strong> {message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {overtaken.length > 0 && !saving && (
            <div className="notice notice-warn">
              <p>
                Changed somewhere else too:{" "}
                {overtaken
                  .map(
                    (key) =>
                      `${cellName(key, byId)} (now ${cellTotal(needs.saved.get(key) ?? [])})`,
                  )
                  .join(", ")}
                . Saving puts your number there.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => restoreCells(overtaken)}
              >
                Use the newer {overtaken.length === 1 ? "number" : "numbers"}
              </button>
            </div>
          )}
          {rows.length ? (
            <>
              <div className="wn-tools">
                {active && activeLines ? (
                  <>
                    <p className="wn-tools-cell">
                      <b>{cellName(cellKey(active), byId)}</b>{" "}
                      {activeLines.length
                        ? cellHours(activeLines, shiftsById)
                        : "nobody needed"}
                    </p>
                    {canPick(active.positionId) ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-disabled={saving}
                          onClick={() => {
                            if (!saving)
                              setPicking({ cell: active, startCount: 1 });
                          }}
                        >
                          Choose shifts…
                        </button>
                        {canFill && otherOpenDays.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-sm btn-quiet"
                            disabled={
                              saving || unavailable.includes(cellKey(active))
                            }
                            onClick={() =>
                              fillRow(
                                active.positionId,
                                active.day,
                                otherOpenDays,
                              )
                            }
                          >
                            Fill across row
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={saving || !activeLines.length}
                        onClick={() => setNumber(active, 0, activeLines)}
                      >
                        Clear cell
                      </button>
                    )}
                  </>
                ) : (
                  <p>
                    Click a number to step, type a digit, or double-click to
                    pick shifts.
                  </p>
                )}
                <div className="push cluster">
                  {stackedCurve && (
                    <button
                      type="button"
                      className={`btn btn-sm${showCurve ? " is-on" : " btn-quiet"}`}
                      aria-expanded={showCurve}
                      onClick={() => setShowCurve((v) => !v)}
                    >
                      24h curve
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-disabled={!canCopy}
                    onClick={() => {
                      if (canCopy) setCopying(true);
                    }}
                  >
                    Copy a day…
                  </button>
                </div>
              </div>
              {showCurve && stackedCurve && (
                <section
                  className="wn-curve-card"
                  aria-label="24-hour stacked staffing curve (0700 to 0700)"
                >
                  <div className="wn-curve-head">
                    <div className="cluster" style={{ gap: 8 }}>
                      <strong>
                        24-hour staffing curve (0700–0700) ·{" "}
                        {effectiveCurveDay === "avg"
                          ? "Week avg"
                          : weekdayLabels[effectiveCurveDay]}
                      </strong>
                      <span className="fine-print">
                        <b className="display">{stackedCurve.min}</b> to{" "}
                        <b className="display">{stackedCurve.peak}</b> on duty
                        across the hour
                      </span>
                      <span className="wn-curve-legend fine-print">
                        <i className="is-day" aria-hidden="true" /> Day
                        <i className="is-evening" aria-hidden="true" /> Evening
                        <i className="is-night" aria-hidden="true" /> Night
                      </span>
                    </div>
                    <div
                      className="pill-row"
                      role="group"
                      aria-label="Select day for 24-hour curve"
                    >
                      <button
                        type="button"
                        className="pill"
                        aria-pressed={effectiveCurveDay === "avg"}
                        onClick={() => setCurveDay("avg")}
                      >
                        Avg
                      </button>
                      {orderedWeekdays.map((d) => (
                        <button
                          key={d}
                          type="button"
                          className="pill"
                          aria-pressed={effectiveCurveDay === d}
                          onClick={() => setCurveDay(d)}
                        >
                          {shortWeekdays[sundayFirst.indexOf(d)]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="wn-curve-plot">
                    <svg
                      viewBox="0 0 240 62"
                      preserveAspectRatio="none"
                      role="img"
                      aria-label="Hourly stacked required headcount from 0700 to 0700 by Day, Evening, and Night shifts"
                    >
                      {stackedCurve.buckets.map((b, slot) => {
                        const x = slot * 10 + 1;
                        const scale = 54 / Math.max(1, stackedCurve.peak);
                        const hNight = b.night * scale;
                        const hEve = b.evening * scale;
                        const hDay = b.day * scale;
                        const yNight = 58 - hNight;
                        const yEve = yNight - hEve;
                        const yDay = yEve - hDay;
                        const dip =
                          b.minTotal < b.peakTotal
                            ? ` · min ${b.minTotal}, peak ${b.peakTotal}`
                            : "";
                        return (
                          <g key={slot}>
                            <title>{`${String(b.hour).padStart(2, "0")}00: ${b.total} avg (Day ${b.day}, Eve ${b.evening}, Night ${b.night})${dip}`}</title>
                            {hNight > 0 && (
                              <rect
                                x={x}
                                y={yNight}
                                width={8}
                                height={hNight}
                                className="is-night"
                              />
                            )}
                            {hEve > 0 && (
                              <rect
                                x={x}
                                y={yEve}
                                width={8}
                                height={hEve}
                                className="is-evening"
                              />
                            )}
                            {hDay > 0 && (
                              <rect
                                x={x}
                                y={yDay}
                                width={8}
                                height={hDay}
                                className="is-day"
                              />
                            )}
                          </g>
                        );
                      })}
                    </svg>
                    <div className="wn-curve-axis" aria-hidden="true">
                      <span>0700</span>
                      <span>1300</span>
                      <span>1900</span>
                      <span>0100</span>
                      <span>0700</span>
                    </div>
                  </div>
                </section>
              )}
              <NeedsGrid
                gridRef={grid}
                positions={rows}
                days={days}
                linesAt={needs.linesAt}
                savedTotal={(cell) => {
                  const key = cellKey(cell);
                  return changed.has(key)
                    ? cellTotal(needs.saved.get(key) ?? [])
                    : null;
                }}
                shifts={shiftsById}
                active={active}
                onActive={(cell) => {
                  setSelection(cell);
                  setCurveDay("active");
                }}
                onNumber={setNumber}
                onFillRow={canFill ? fillRow : undefined}
                onOpen={(cell) => {
                  if (!saving && canPick(cell.positionId))
                    setPicking({ cell, startCount: 1 });
                }}
                locked={saving}
              />
            </>
          ) : (
            <div className="empty">
              <p>
                No positions yet. Add your first position to set weekly needs.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={onOpenPositions}
              >
                Add first position
              </button>
            </div>
          )}
        </>
      )}
      {picking && (
        <CellShiftsDialog
          title={cellName(cellKey(picking.cell), byId)}
          lines={needs.linesAt(picking.cell.day, picking.cell.positionId)}
          startCount={picking.startCount}
          typedAt={picking.typedAt}
          shifts={shifts ?? []}
          onUse={(lines) => {
            change(new Map([[cellKey(picking.cell), lines]]));
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {copying && (
        <CopyDayDialog
          start={active?.day ?? (open.includes("monday") ? "monday" : open[0]!)}
          days={open}
          disabled={!canCopy}
          onCopy={copyDay}
          onClose={() => setCopying(false)}
        />
      )}
      {removals && (
        <Confirmation
          title="Take these shifts out of the week?"
          confirmLabel="Save"
          busy={saving}
          onConfirm={() => void save(removals.steps)}
          onCancel={() => setRemovals(null)}
        >
          <ul className="wn-removals">
            {removals.lines.map(({ id, text }) => (
              <li key={id}>{text}</li>
            ))}
          </ul>
          <p>
            Schedules already made stay as they are. If you changed one of these
            shifts for a single date, check that date again.
          </p>
        </Confirmation>
      )}
    </>
  );
}
