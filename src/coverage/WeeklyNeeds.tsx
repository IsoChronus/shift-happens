import { useMemo, useRef, useState, type ReactNode } from "react";
import { DirtyBar } from "../components/DirtyBar";
import { Confirmation, LoadError, SaveStatusPill } from "../RecordControls";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { announce, useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import type { Weekday } from "../lib/ipc";
import type { CoverageTemplate, Position } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { CellShiftsDialog } from "./CellShiftsDialog";
import { CopyDayDialog } from "./CopyDayDialog";
import { NeedsGrid, type DayTotals } from "./NeedsGrid";
import { PlanNeedsEditor } from "./PlanNeedsEditor";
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
  fingerprint,
  hourlyStaffing,
  lineKey,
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

export type NeedsScope = "normal" | "holiday" | "alternatives";

/** A normal week plus holiday and alternative coverage plans in one matrix. */
export function WeeklyNeeds({
  needs,
  scope,
  onScopeChange,
  edits,
  templates,
  planLabels,
  positions: rawPositions,
  shifts: rawShifts,
  workweekStart,
  overtimeThreshold,
  version,
  refreshSources,
  onSavingChange,
  onOpenPositions,
  sourcesCurrent,
  subNav,
  children,
}: {
  needs: Needs;
  scope: NeedsScope;
  onScopeChange: (next: NeedsScope) => void;
  edits: DraftSwitch;
  templates: readonly CoverageTemplate[] | null;
  planLabels: ReadonlyMap<string, string>;
  /** Null until read. */
  positions: readonly Position[] | null;
  shifts: readonly ShiftTemplate[] | null;
  workweekStart: Weekday;
  overtimeThreshold: number | null;
  version: number;
  refreshSources: () => void;
  onSavingChange: (saving: boolean) => void;
  onOpenPositions: () => void;
  sourcesCurrent: boolean;
  subNav?: ReactNode | undefined;
  /** Page messages, shown above the week. */
  children: ReactNode;
}) {
  const grid = useRef<HTMLTableElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const [selection, setSelection] = useState<Cell | null>(null);
  const [picking, setPicking] = useState<{
    cell: Cell;
    templateId: string;
    /** Earlier pending-edit baseline if present, otherwise saved at open. */
    base: string;
    /** Exact saved contents of this cell when Choose shifts opened. */
    openedSaved: string;
    initialLines: readonly NeedLine[];
    startCount: number;
    typedAt?: number | undefined;
  } | null>(null);
  const [copying, setCopying] = useState<{
    readonly planIds: ReadonlyMap<Weekday, string>;
    readonly baselines: ReadonlyMap<string, string>;
    readonly openedSaved: ReadonlyMap<string, string>;
    readonly sourceSnapshots: ReadonlyMap<
      Weekday,
      ReadonlyMap<string, readonly NeedLine[]>
    >;
  } | null>(null);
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
  const orphaned = needs.orphaned;
  const count = changed.size;
  const totalPending = count + orphaned.length;
  const canSave =
    count > 0 &&
    orphaned.length === 0 &&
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
  function openPicking(cell: Cell, startCount: number, typedAt?: number) {
    if (saving || !sourcesCurrent) return;
    const plan = needs.currentWeek?.[cell.day];
    if (!plan || plan.error) return;
    const key = cellKey(cell);
    if (orphaned.includes(key)) return;
    const existing = changed.get(key);
    const openedSaved = fingerprint(needs.saved.get(key) ?? []);
    setPicking({
      cell,
      templateId: existing?.templateId ?? plan.template.id,
      base: existing?.base ?? openedSaved,
      openedSaved,
      initialLines: needs.linesAt(cell.day, cell.positionId),
      startCount,
      typedAt,
    });
  }
  function openCopying() {
    if (!canCopy || !needs.currentWeek) return;
    const planIds = new Map<Weekday, string>();
    const baselines = new Map<string, string>();
    const openedSaved = new Map<string, string>();
    const sourceSnapshots = new Map<
      Weekday,
      ReadonlyMap<string, readonly NeedLine[]>
    >();
    for (const day of open) {
      const plan = needs.currentWeek[day];
      if (!plan || plan.error) continue;
      planIds.set(day, plan.template.id);
      const dayLines = new Map<string, readonly NeedLine[]>();
      for (const position of rows) {
        const key = cellKey({ day, positionId: position.id });
        const savedFp = fingerprint(needs.saved.get(key) ?? []);
        openedSaved.set(key, savedFp);
        baselines.set(key, changed.get(key)?.base ?? savedFp);
        dayLines.set(position.id, needs.linesAt(day, position.id));
      }
      sourceSnapshots.set(day, dayLines);
    }
    if (planIds.size < 2) return;
    setCopying({ planIds, baselines, openedSaved, sourceSnapshots });
  }
  function setNumber(
    cell: Cell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) {
    const plan = needs.currentWeek?.[cell.day];
    if (!plan || plan.error || !sourcesCurrent) return;
    const key = cellKey(cell);
    if (orphaned.includes(key)) return;
    if (!canPick(cell.positionId)) {
      if (total >= cellTotal(from)) return;
      // Keep keyboard focus when the last edit held the row in the grid.
      if (!total) focusAfterRender(() => focusCell(), true);
    }
    const lines = withTotal(
      mixOf(from, needs.saved.get(key) ?? []),
      total,
      usualLine(cell, needs.saved, needs.current, shiftsById),
    );
    if (!lines) return openPicking(cell, total, typedAt);
    change(new Map([[key, lines]]));
    announce(String(total));
  }
  function copyDay(from: Weekday, to: readonly Weekday[]): string | void {
    if (!copying || !canCopy || !needs.currentWeek) {
      return "Wait for the week to finish loading before copying, or cancel.";
    }
    if (!open.includes(from) || to.some((day) => !open.includes(day))) {
      return "A selected weekday is no longer available. Cancel and reopen Copy a day.";
    }
    const sourcePlan = needs.currentWeek[from];
    const expectedSourceId = copying.planIds.get(from);
    const sourceLines = copying.sourceSnapshots.get(from);
    if (
      !sourcePlan ||
      sourcePlan.error ||
      !expectedSourceId ||
      sourcePlan.template.id !== expectedSourceId ||
      !sourceLines
    ) {
      return `${weekdayLabels[from]}’s default coverage plan changed while this dialog was open. Cancel and reopen Copy a day to review the updated plan.`;
    }
    for (const position of rows) {
      const sourceKey = cellKey({ day: from, positionId: position.id });
      const liveSource = needs.linesAt(from, position.id);
      const originalSource = sourceLines.get(position.id);
      const openedSourceSaved = copying.openedSaved.get(sourceKey);
      const liveSourceSaved = fingerprint(needs.saved.get(sourceKey) ?? []);
      if (
        !originalSource ||
        openedSourceSaved === undefined ||
        liveSourceSaved !== openedSourceSaved ||
        fingerprint(liveSource) !== fingerprint(originalSource) ||
        orphaned.includes(sourceKey)
      ) {
        return `${weekdayLabels[from]}’s numbers changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
      }
    }
    for (const [savedKey, savedLines] of needs.saved) {
      if (cellOf(savedKey).day !== from) continue;
      const opened = copying.openedSaved.get(savedKey) ?? "";
      if (fingerprint(savedLines) !== opened) {
        return `${weekdayLabels[from]}’s numbers changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
      }
    }
    const entries = new Map<
      string,
      {
        readonly templateId: string;
        readonly base: string;
        readonly openedSaved: string;
        readonly lines: readonly NeedLine[];
      }
    >();
    const destinationSet = new Set(to);
    for (const [openedKey, openedFp] of copying.openedSaved) {
      const { day, positionId } = cellOf(openedKey);
      const liveSaved = fingerprint(needs.saved.get(openedKey) ?? []);
      if (day === from) {
        if (liveSaved !== openedFp) {
          return `${weekdayLabels[from]}’s numbers changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
        }
        continue;
      }
      if (!destinationSet.has(day)) continue;
      const proposed = fingerprint(sourceLines.get(positionId) ?? []);
      if (liveSaved !== openedFp && proposed !== liveSaved) {
        return `${weekdayLabels[day]}’s saved coverage changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
      }
    }
    for (const [savedKey, savedLines] of needs.saved) {
      const { day, positionId } = cellOf(savedKey);
      if (!destinationSet.has(day)) continue;
      const opened = copying.openedSaved.get(savedKey) ?? "";
      const liveSaved = fingerprint(savedLines);
      const proposed = fingerprint(sourceLines.get(positionId) ?? []);
      if (liveSaved !== opened && proposed !== liveSaved) {
        return `${weekdayLabels[day]}’s saved coverage changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
      }
    }
    for (const day of to) {
      const targetPlan = needs.currentWeek[day];
      const expectedTargetId = copying.planIds.get(day);
      if (
        !targetPlan ||
        targetPlan.error ||
        !expectedTargetId ||
        targetPlan.template.id !== expectedTargetId
      ) {
        return `${weekdayLabels[day]}’s default coverage plan changed while this dialog was open. Cancel and reopen Copy a day to review the updated plans.`;
      }
      for (const position of rows) {
        const key = cellKey({ day, positionId: position.id });
        if (orphaned.includes(key)) {
          return "Discard unresolved edits for replaced default plans before copying.";
        }
        const proposedLines = sourceLines.get(position.id) ?? [];
        const opened = copying.openedSaved.get(key);
        const liveSaved = fingerprint(needs.saved.get(key) ?? []);
        const proposedFp = fingerprint(proposedLines);
        if (opened === undefined) {
          if (liveSaved !== "" || proposedFp !== liveSaved) {
            return `${weekdayLabels[day]}’s positions changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
          }
        } else if (liveSaved !== opened && proposedFp !== liveSaved) {
          return `${weekdayLabels[day]}’s saved coverage changed while this dialog was open. Cancel and reopen Copy a day to review the updated numbers.`;
        }
        const currentTargetLines = needs.linesAt(day, position.id);
        const hasNewInactiveShift = proposedLines.some((line) => {
          const shift = shiftsById.get(line.shiftId);
          if (shift && isActive(shift)) return false;
          return !currentTargetLines.some(
            (orig) =>
              lineKey(orig) === lineKey(line) && orig.count === line.count,
          );
        });
        if (hasNewInactiveShift) {
          return `A shift on ${weekdayLabels[from]} is no longer active. Cancel and update it before copying.`;
        }
        entries.set(key, {
          templateId: expectedTargetId,
          base: copying.baselines.get(key) ?? liveSaved,
          openedSaved: opened ?? "",
          lines: proposedLines,
        });
      }
    }
    const rejected = needs.applyEdits(entries);
    if (rejected) return rejected;
    setOutcome(null);
    setBlocked("");
    setCopying(null);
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
    orphaned.length > 0
      ? "A weekday's default coverage plan changed while you had unsaved numbers. Discard those changes before saving."
      : unavailable.length > 0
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
  const holidayPlansCount = useMemo(
    () =>
      templates
        ? templates.filter(
            (t) => t.day_type === "holiday_custom" && t.archived_at === null,
          ).length
        : null,
    [templates],
  );
  const alternativePlansCount = useMemo(
    () =>
      templates
        ? templates.filter(
            (t) =>
              t.day_type !== "holiday_custom" &&
              !t.is_default &&
              t.archived_at === null,
          ).length
        : null,
    [templates],
  );

  return (
    <>
      <header className="view-head wn-head">
        <div>
          <h1 id="page-title" ref={heading} tabIndex={-1}>
            Weekly &amp; holiday needs
          </h1>
          <p>
            Normal week defaults, holiday plans, and alternative weekday plans.
          </p>
        </div>
        <div className="push cluster">
          {scope === "normal" && (
            <SaveStatusPill
              dirty={totalPending > 0}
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
          )}
        </div>
      </header>
      {subNav}
      <div className="wn-scope-bar">
        <div className="segmented" role="group" aria-label="Coverage plan set">
          <button
            type="button"
            aria-pressed={scope === "normal"}
            disabled={saving}
            onClick={() => onScopeChange("normal")}
          >
            Normal week
            {totalPending > 0 && scope !== "normal" ? " •" : ""}
          </button>
          <button
            type="button"
            aria-pressed={scope === "holiday"}
            disabled={saving}
            onClick={() => onScopeChange("holiday")}
          >
            Holiday plans
            {holidayPlansCount !== null ? ` (${holidayPlansCount})` : ""}
          </button>
          <button
            type="button"
            aria-pressed={scope === "alternatives"}
            disabled={saving}
            onClick={() => onScopeChange("alternatives")}
          >
            Weekday alternatives
            {alternativePlansCount !== null
              ? ` (${alternativePlansCount})`
              : ""}
          </button>
        </div>
      </div>
      {children}
      {scope !== "normal" ? (
        templates && rawPositions && rawShifts ? (
          <PlanNeedsEditor
            key={scope}
            scope={scope}
            workweekStart={workweekStart}
            edits={edits}
            templates={templates}
            planLabels={planLabels}
            positions={rawPositions}
            shifts={rawShifts}
            weekNeeds={needs}
            version={version}
            sourcesCurrent={sourcesCurrent}
            onSavingChange={onSavingChange}
            onRefreshSources={refreshSources}
            onOpenPositions={onOpenPositions}
          />
        ) : null
      ) : (
        <>
          {orphaned.length > 0 && (
            <div className="notice notice-error">
              <p>
                A weekday’s default coverage plan changed while you had unsaved
                numbers ({orphaned.map((key) => cellName(key, byId)).join(", ")}
                ). Those edits were not applied to the new default plan. Discard
                them before saving.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={saving}
                onClick={() => {
                  setOutcome(null);
                  setBlocked("");
                  needs.discardKeys(orphaned);
                  focusAfterRender(() => focusCell());
                }}
              >
                Discard{" "}
                {orphaned.length === 1 ? "this change" : "these changes"}
              </button>
            </div>
          )}
          {unavailable.length > 0 && (
            <div className="notice notice-error">
              <p>
                A position or shift is no longer active. Clear or replace it
                before saving. Affected cells include{" "}
                {unavailable.map((key) => cellName(key, byId)).join(", ")}.
              </p>
              <button
                type="button"
                className="btn btn-sm"
                disabled={saving || !needs.ready}
                onClick={() => restoreCells(unavailable)}
              >
                Discard{" "}
                {unavailable.length === 1 ? "this change" : "these changes"}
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
                  plan, so new schedules ask for nobody then.{" "}
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => onScopeChange("alternatives")}
                  >
                    Pick or create a default plan
                  </button>
                </p>
              )}
              {blocked && <p className="notice notice-error">{blocked}</p>}
              {!!outcome?.failures.length && (
                <div className="notice notice-error wn-failures">
                  <p>
                    {plural(outcome.failures.length, "change")} not saved
                    {outcome.saved > 0 &&
                      `, ${plural(outcome.saved, "other")} saved`}
                    . {outcome.failures.length === 1 ? "It is" : "They are"}{" "}
                    still outlined below, so you can try again.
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
                    Use the newer{" "}
                    {overtaken.length === 1 ? "number" : "numbers"}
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
                                if (!saving) openPicking(active, 1);
                              }}
                            >
                              Choose shifts…
                            </button>
                            {canFill && otherOpenDays.length > 0 && (
                              <button
                                type="button"
                                className="btn btn-sm btn-quiet"
                                disabled={
                                  saving ||
                                  unavailable.includes(cellKey(active))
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
                        Click a cell to adjust, type a digit, or double-click to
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
                          if (canCopy) openCopying();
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
                            <b className="display">{stackedCurve.peak}</b> on
                            duty across the hour
                          </span>
                          <span className="wn-curve-legend fine-print">
                            <i className="is-day" aria-hidden="true" /> Day
                            <i className="is-evening" aria-hidden="true" />{" "}
                            Evening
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
                            aria-pressed={curveDay === "active"}
                            onClick={() => setCurveDay("active")}
                          >
                            Follow cell
                          </button>
                          <button
                            type="button"
                            className="pill"
                            aria-pressed={curveDay === "avg"}
                            onClick={() => setCurveDay("avg")}
                          >
                            Avg
                          </button>
                          {orderedWeekdays.map((d) => (
                            <button
                              key={d}
                              type="button"
                              className="pill"
                              aria-pressed={curveDay === d}
                              onClick={() => setCurveDay(d)}
                            >
                              {shortWeekdays[sundayFirst.indexOf(d)]}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="wn-curve-body">
                        <div className="wn-curve-yaxis" aria-hidden="true">
                          <span>{stackedCurve.peak}</span>
                          <span>0</span>
                        </div>
                        <div className="wn-curve-plot">
                          <svg
                            viewBox="0 0 240 62"
                            preserveAspectRatio="none"
                            role="img"
                            aria-label="Hourly stacked required headcount from 0700 to 0700 by Day, Evening, and Night shifts"
                          >
                            <line
                              x1={0}
                              y1={4}
                              x2={240}
                              y2={4}
                              className="wn-curve-gridline"
                            />
                            <line
                              x1={0}
                              y1={31}
                              x2={240}
                              y2={31}
                              className="wn-curve-gridline"
                            />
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
                    }}
                    onNumber={setNumber}
                    onFillRow={canFill ? fillRow : undefined}
                    onOpen={(cell) => {
                      if (!saving && canPick(cell.positionId))
                        openPicking(cell, 1);
                    }}
                    locked={saving}
                  />
                </>
              ) : (
                <div className="empty">
                  <p>
                    No positions yet. Add your first position to set weekly
                    needs.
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
          <DirtyBar
            dirty={totalPending > 0}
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
          {picking && (
            <CellShiftsDialog
              title={cellName(cellKey(picking.cell), byId)}
              lines={picking.initialLines}
              startCount={picking.startCount}
              typedAt={picking.typedAt}
              shifts={shifts ?? []}
              onUse={(lines) => {
                // Unchanged submissions leave the matrix untouched (preserving any
                // refreshed live values or pre-existing matrix edit and baseline).
                if (fingerprint(lines) === fingerprint(picking.initialLines)) {
                  setPicking(null);
                  return;
                }
                if (!sourcesCurrent) {
                  return "Weekly needs are refreshing. Wait for the week to finish loading, or cancel.";
                }
                if (lines.length > 0 && !canPick(picking.cell.positionId)) {
                  return "This position is no longer active. Remove all lines or cancel.";
                }
                const hasNewInactiveShift = lines.some((line) => {
                  const shift = shiftsById.get(line.shiftId);
                  if (shift && isActive(shift)) return false;
                  return !picking.initialLines.some(
                    (orig) =>
                      lineKey(orig) === lineKey(line) &&
                      orig.count === line.count,
                  );
                });
                if (hasNewInactiveShift) {
                  return "A selected shift is no longer active. Pick an active shift, remove that line, or cancel.";
                }
                const key = cellKey(picking.cell);
                const rejected = needs.applyEdits(
                  new Map([
                    [
                      key,
                      {
                        templateId: picking.templateId,
                        base: picking.base,
                        openedSaved: picking.openedSaved,
                        lines,
                      },
                    ],
                  ]),
                );
                if (rejected) return rejected;
                setOutcome(null);
                setBlocked("");
                setPicking(null);
              }}
              onClose={() => setPicking(null)}
            />
          )}
          {copying && (
            <CopyDayDialog
              start={
                active?.day ?? (open.includes("monday") ? "monday" : open[0]!)
              }
              days={open}
              disabled={!canCopy}
              onCopy={copyDay}
              onClose={() => setCopying(null)}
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
                Schedules already made stay as they are. If you changed one of
                these shifts for a single date, check that date again.
              </p>
            </Confirmation>
          )}
        </>
      )}
    </>
  );
}
