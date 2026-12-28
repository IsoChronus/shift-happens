import { useEffect, useMemo, useRef, useState } from "react";
import { DirtyBar } from "../components/DirtyBar";
import { ModalDialog } from "../components/ModalDialog";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { announce, useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import { appendToGroup, groupBy } from "../lib/grouping";
import {
  readCommandResult,
  type CommandResult,
  type Weekday,
} from "../lib/ipc";
import {
  archiveCoverageItem,
  archiveCoverageTemplate,
  coverageItemData,
  coveragePlanLabels,
  coverageTemplateData,
  createCoverageItem,
  createCoverageTemplate,
  dayLabels,
  listActiveCoverageItems,
  listCoverageItems,
  setDefaultCoverageTemplate,
  updateCoverageItem,
  updateCoverageTemplate,
  type CoverageItem,
  type CoverageTemplate,
  type CoverageTemplateData,
  type DayType,
  type Position,
} from "../lib/positionsCoverage";
import { errorText } from "../lib/recordFeedback";
import { isActive, matchesFilter, type RecordFilter } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { Popover } from "../Popover";
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
  SaveStatusPill,
} from "../RecordControls";
import { CellShiftsDialog } from "./CellShiftsDialog";
import { CoverageTemplateForm } from "./CoverageTemplateForm";
import { PlanMatrixGrid, type PlanMatrixColumn } from "./NeedsGrid";
import type { WeeklyNeeds as WeekNeedsState } from "./useWeeklyNeeds";
import {
  computeMatrixNumberChange,
  findUnavailableMatrixKeys,
  hasNewInactiveShiftLine,
  sortMatrixPositions,
  useMatrixCatalog,
  useMatrixUiState,
} from "./useMatrixEditing";
import {
  cellHours,
  cellTotal,
  coverageClock,
  fingerprint,
  lineKey,
  mainLine,
  planCellKey,
  positionName,
  type CellEdit,
  type NeedLine,
  type PlanMatrixCell,
  type SaveStep,
} from "./weeklyNeedsData";

interface PlanLoad {
  readonly template: CoverageTemplate;
  readonly items: readonly CoverageItem[];
  readonly error: string;
}

const NO_LINES: readonly NeedLine[] = [];

const itemLine = (item: CoverageItem): NeedLine => ({
  shiftId: item.shift_template_id,
  start: item.actual_start_day_offset,
  end: item.actual_end_day_offset,
  count: item.required_count,
});

function splitPlanKey(key: string): PlanMatrixCell {
  const idx = key.indexOf("|");
  return { columnId: key.slice(0, idx), positionId: key.slice(idx + 1) };
}

async function readSinglePlan(template: CoverageTemplate): Promise<PlanLoad> {
  try {
    const items = readCommandResult(
      await listCoverageItems(template.id, "active"),
    );
    return { template, items, error: "" };
  } catch (err) {
    return { template, items: [], error: errorText(err) };
  }
}

async function readPlans(
  templates: readonly CoverageTemplate[],
): Promise<ReadonlyMap<string, PlanLoad>> {
  if (!templates.length) return new Map();
  let loads: PlanLoad[];
  try {
    const items = readCommandResult(
      await listActiveCoverageItems(templates.map((t) => t.id)),
    );
    const byPlan = groupBy(items, (item) => item.coverage_template_id);
    loads = templates.map((template) => ({
      template,
      items: byPlan.get(template.id) ?? [],
      error: "",
    }));
  } catch {
    loads = await Promise.all(templates.map(readSinglePlan));
  }
  return new Map(loads.map((load) => [load.template.id, load]));
}

function sendItemStep(step: SaveStep): Promise<CommandResult<CoverageItem>> {
  switch (step.kind) {
    case "create":
      return createCoverageItem(step.data);
    case "update":
      return updateCoverageItem(step.row, step.data);
    case "archive":
      return archiveCoverageItem(step.row);
  }
}

async function runItemStep(step: SaveStep): Promise<CoverageItem> {
  const result = await sendItemStep(step);
  if (result.status === "stale_revision")
    throw new Error(
      "It was changed somewhere else. The latest number is loaded now.",
    );
  return readCommandResult(result);
}

function planSaveSteps(
  plansById: ReadonlyMap<string, PlanLoad>,
  changed: ReadonlyMap<string, CellEdit>,
  positions: ReadonlyMap<string, Position>,
): readonly SaveStep[] {
  const steps: SaveStep[] = [];
  const removals: SaveStep[] = [];
  const originals = new Map<string, CoverageItem[]>();
  for (const [planId, plan] of plansById) {
    for (const item of plan.items) {
      const key = planCellKey({
        columnId: planId,
        positionId: item.shift_position_id,
      });
      if (!changed.has(key)) continue;
      appendToGroup(originals, key, item);
    }
  }
  for (const [key, { templateId, lines }] of changed) {
    const { columnId: planId, positionId } = splitPlanKey(key);
    const plan = plansById.get(planId);
    if (!plan || plan.template.id !== templateId) continue;
    const wanted = new Map(lines.map((line) => [lineKey(line), line]));
    const spare: CoverageItem[] = [];
    for (const item of originals.get(key) ?? []) {
      const line = itemLine(item);
      const match = wanted.get(lineKey(line));
      wanted.delete(lineKey(line));
      if (!match) spare.push(item);
      else if (match.count !== line.count)
        steps.push({
          kind: "update",
          key,
          row: item,
          data: { ...coverageItemData(item), required_count: match.count },
        });
    }
    let reused = 0;
    for (const line of wanted.values()) {
      const change = {
        shift_template_id: line.shiftId,
        required_count: line.count,
        actual_start_day_offset: line.start,
        actual_end_day_offset: line.end,
      };
      const row = spare[reused++];
      if (row)
        steps.push({
          kind: "update",
          key,
          row,
          data: { ...coverageItemData(row), ...change },
        });
      else
        steps.push({
          kind: "create",
          key,
          data: {
            ...change,
            coverage_template_id: plan.template.id,
            shift_position_id: positionId,
            display_label: null,
            sort_order: positions.get(positionId)?.sort_order ?? 0,
            active_status: "active",
            notes: null,
          },
        });
    }
    for (const row of spare.slice(reused))
      removals.push({ kind: "archive", key, row });
  }
  return [...steps, ...removals];
}

/**
 * Matrix editor for Holiday plans and Weekday alternative plans, powered by
 * the same PlanMatrixGrid, NeedCell, CellShiftsDialog, and DirtyBar as Normal
 * week (consolidating CoverageTemplates + CoverageItemsTable for A-197).
 */
export function PlanNeedsEditor({
  scope,
  workweekStart,
  edits,
  templates,
  planLabels: sourceLabels,
  positions: rawPositions,
  shifts: rawShifts,
  weekNeeds,
  version,
  sourcesCurrent,
  onSavingChange,
  onRefreshSources,
  onOpenPositions,
}: {
  scope: "holiday" | "alternatives";
  workweekStart: Weekday;
  edits: DraftSwitch;
  templates: readonly CoverageTemplate[];
  planLabels: ReadonlyMap<string, string>;
  positions: readonly Position[];
  shifts: readonly ShiftTemplate[];
  weekNeeds: WeekNeedsState;
  version: number;
  sourcesCurrent: boolean;
  onSavingChange: (saving: boolean) => void;
  onRefreshSources: () => void;
  onOpenPositions: () => void;
}) {
  const orderedWeekdays = useMemo(() => {
    const startIdx = sundayFirst.indexOf(workweekStart);
    return [...sundayFirst.slice(startIdx), ...sundayFirst.slice(0, startIdx)];
  }, [workweekStart]);
  const defaultAltDay = useMemo<Weekday>(() => {
    const withAlt = orderedWeekdays.find((day) =>
      templates.some(
        (t) => t.day_type === day && !t.is_default && t.archived_at === null,
      ),
    );
    return withAlt ?? orderedWeekdays[0] ?? "monday";
  }, [orderedWeekdays, templates]);
  const [weekday, setWeekday] = useState<Weekday>(defaultAltDay);
  const [filter, setFilter] = useState<RecordFilter>("current");
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [justSaved, setJustSaved] = useState<CoverageTemplate | null>(null);
  const [planDraft, setPlanDraft] = useState<{
    row: CoverageTemplate | null;
    data: CoverageTemplateData;
  } | null>(null);
  const [planEpoch, setPlanEpoch] = useState(0);
  const [planConfirm, setPlanConfirm] = useState<
    | { kind: "archive"; row: CoverageTemplate }
    | { kind: "inactive"; row: CoverageTemplate; data: CoverageTemplateData }
    | { kind: "default"; row: CoverageTemplate; previous: CoverageTemplate }
    | null
  >(null);
  const [copyDaySource, setCopyDaySource] = useState<Weekday | "">("");

  const day: DayType = scope === "holiday" ? "holiday_custom" : weekday;
  const isWeekdayScope = scope === "alternatives";
  const [seenScopeDay, setSeenScopeDay] = useState(`${scope}:${day}`);
  if (`${scope}:${day}` !== seenScopeDay) {
    setSeenScopeDay(`${scope}:${day}`);
    setFilter("current");
    setSelectedPlanId("");
    setPlanDraft(null);
    setPlanConfirm(null);
    setCopyDaySource("");
  }
  if (
    justSaved &&
    templates.some(
      (t) => t.id === justSaved.id && t.revision >= justSaved.revision,
    )
  ) {
    setJustSaved(null);
  }
  const { available, planLabels } = useMemo(() => {
    if (!justSaved) return { available: templates, planLabels: sourceLabels };
    const merged = [
      ...templates
        .filter((t) => t.id !== justSaved.id)
        .map((t) =>
          justSaved.is_default &&
          t.is_default &&
          t.day_type === justSaved.day_type
            ? { ...t, is_default: false }
            : t,
        ),
      justSaved,
    ];
    return { available: merged, planLabels: coveragePlanLabels(merged) };
  }, [justSaved, templates, sourceLabels]);

  const visiblePlans = useMemo(() => {
    const list = available.filter(
      (t) => t.day_type === day && matchesFilter(t, filter),
    );
    // Keep the weekday's default first for side-by-side comparison.
    return [...list].sort(
      (a, b) =>
        Number(b.is_default) - Number(a.is_default) ||
        (planLabels.get(a.id) ?? a.name).localeCompare(
          planLabels.get(b.id) ?? b.name,
        ),
    );
  }, [available, day, filter, planLabels]);
  const currentDefault = useMemo(
    () =>
      isWeekdayScope
        ? available.find(
            (t) => t.day_type === day && t.is_default && isActive(t),
          )
        : undefined,
    [available, day, isWeekdayScope],
  );
  const selectedPlan =
    (selectedPlanId
      ? visiblePlans.find((t) => t.id === selectedPlanId)
      : undefined) ??
    visiblePlans.find((t) => !t.is_default) ??
    visiblePlans[0];

  const planIdsKey = visiblePlans.map((p) => `${p.id}:${p.revision}`).join(",");
  const itemsQuery = useAsyncQuery(
    visiblePlans.length
      ? JSON.stringify([version, day, filter, planIdsKey])
      : null,
    () => readPlans(visiblePlans),
  );
  const [written, setWritten] = useState<{
    over: ReadonlyMap<string, PlanLoad> | null;
    plans: ReadonlyMap<string, PlanLoad>;
  } | null>(null);
  const plansById = useMemo(
    () =>
      written && written.over === itemsQuery.data
        ? written.plans
        : (itemsQuery.data ?? new Map<string, PlanLoad>()),
    [written, itemsQuery.data],
  );

  const [cellEdits, setCellEdits] = useState<ReadonlyMap<string, CellEdit>>(
    () => new Map(),
  );
  const [savingCells, setSavingCells] = useState(false);
  const [lastCellFailed, setLastCellFailed] = useState(false);
  const savingCellsRef = useRef(false);
  const {
    gridRef,
    selection,
    setSelection,
    picking,
    setPicking,
    outcome,
    setOutcome,
    blocked,
    setBlocked,
  } = useMatrixUiState<
    PlanMatrixCell,
    {
      cell: PlanMatrixCell;
      templateId: string;
      /** Earlier pending-edit baseline if present, otherwise saved at open. */
      base: string;
      /** Exact saved contents of this cell when Choose shifts opened. */
      openedSaved: string;
      initialLines: readonly NeedLine[];
      startCount: number;
      typedAt?: number | undefined;
    }
  >();
  const [removals, setRemovals] = useState<{
    changes: ReadonlyMap<string, CellEdit>;
    snapshot: ReadonlyMap<string, PlanLoad> | null;
    version: number;
    steps: readonly SaveStep[];
    lines: readonly { id: string; text: string }[];
  } | null>(null);

  const planMutation = useRecordMutation(onSavingChange);
  const busy = savingCells || planMutation.busy;
  useWriteGuard(
    busy,
    "coverage plan changes",
    lastCellFailed || planMutation.feedback?.failed,
  );

  const {
    positions: catalogPositions,
    shifts: catalogShifts,
    byId,
    shiftsById,
    canPick,
  } = useMatrixCatalog(rawPositions, rawShifts);
  const positions = useMemo(() => catalogPositions ?? [], [catalogPositions]);
  const shifts = useMemo(() => catalogShifts ?? [], [catalogShifts]);

  const saved = useMemo(() => {
    const map = new Map<string, NeedLine[]>();
    for (const [planId, load] of plansById) {
      for (const item of load.items) {
        const key = planCellKey({
          columnId: planId,
          positionId: item.shift_position_id,
        });
        appendToGroup(map, key, itemLine(item));
      }
    }
    return map;
  }, [plansById]);

  /** Only active, non-default plans are edited here. Active weekday defaults
   * have a single authoritative edit state in Normal week (useWeeklyNeeds),
   * and inactive/archived plans cannot accept new active coverage items. */
  const canEditPlan = (plan: CoverageTemplate | undefined): boolean =>
    Boolean(plan && isActive(plan) && !plan.is_default);

  const { changed, orphaned, overtaken, current, retainedEdits } =
    useMemo(() => {
      const nextChanged = new Map<string, CellEdit>();
      const nextOrphaned: string[] = [];
      const nextOvertaken: string[] = [];
      const nextCurrent = new Map<string, readonly NeedLine[]>(saved);
      const nextRetained = new Map<string, CellEdit>();
      for (const [key, edit] of cellEdits) {
        const { columnId } = splitPlanKey(key);
        const load = plansById.get(columnId);
        // Preserve unresolved edits under their original plan identity instead of
        // silently dropping them or applying them to an ineligible plan.
        if (
          !load ||
          load.template.id !== edit.templateId ||
          !canEditPlan(load.template)
        ) {
          nextOrphaned.push(key);
          nextRetained.set(key, edit);
          continue;
        }
        if (!load.error) {
          const base = fingerprint(saved.get(key) ?? NO_LINES);
          if (fingerprint(edit.lines) === base) continue;
          if (edit.base !== base) nextOvertaken.push(key);
        }
        nextChanged.set(key, edit);
        nextRetained.set(key, edit);
        nextCurrent.set(key, edit.lines);
      }
      return {
        changed: nextChanged,
        orphaned: nextOrphaned,
        overtaken: nextOvertaken,
        current: nextCurrent,
        retainedEdits: nextRetained,
      };
    }, [cellEdits, saved, plansById]);

  // Only retire an edit automatically when the same eligible plan's saved rows match it.
  if (
    !savingCells &&
    itemsQuery.currentData &&
    retainedEdits.size < cellEdits.size
  )
    setCellEdits(retainedEdits);

  // Sync unsaved matrix counts directly with DraftSwitch without latching stale
  // initial values (so Discard clears cellEdits and Cancel keeps them).
  const { setDirty } = edits;
  const totalPending = changed.size + orphaned.length;
  const hasUnsavedCells = totalPending > 0 && !planDraft;
  useEffect(() => {
    if (!planDraft) setDirty(hasUnsavedCells);
    return () => {
      if (!planDraft) setDirty(false);
    };
  }, [hasUnsavedCells, planDraft, setDirty]);

  const unavailable = useMemo(
    () =>
      findUnavailableMatrixKeys(
        changed,
        byId,
        shiftsById,
        sourcesCurrent,
        (key) => splitPlanKey(key).positionId,
      ),
    [byId, changed, shiftsById, sourcesCurrent],
  );

  const ready =
    !visiblePlans.length ||
    (itemsQuery.currentData !== null &&
      visiblePlans.every((p) => !itemsQuery.currentData?.get(p.id)?.error));
  const changedTargetsValid = useMemo(() => {
    if (!itemsQuery.currentData) return false;
    for (const [key, edit] of changed) {
      const { columnId } = splitPlanKey(key);
      const load = itemsQuery.currentData.get(columnId);
      if (
        !load ||
        load.error ||
        load.template.id !== edit.templateId ||
        !canEditPlan(load.template)
      )
        return false;
    }
    return true;
  }, [changed, itemsQuery.currentData]);
  const count = changed.size;
  const canSave =
    count > 0 &&
    orphaned.length === 0 &&
    ready &&
    changedTargetsValid &&
    !busy &&
    sourcesCurrent &&
    !unavailable.length;
  if (
    removals &&
    (!canSave ||
      removals.changes !== changed ||
      removals.snapshot !== itemsQuery.currentData ||
      removals.version !== version)
  )
    setRemovals(null);

  const linesAt = (columnId: string, positionId: string): readonly NeedLine[] =>
    current.get(planCellKey({ columnId, positionId })) ?? NO_LINES;

  const rows = useMemo(() => {
    const used = new Set<string>();
    for (const [key, lines] of current) {
      if (lines.length) used.add(splitPlanKey(key).positionId);
    }
    return sortMatrixPositions(positions, used);
  }, [positions, current]);

  const columnTotals = useMemo(() => {
    const map = new Map<string, { shifts: number; minutes: number }>();
    for (const plan of visiblePlans) {
      let totalShifts = 0;
      let totalMinutes = 0;
      for (const pos of rows) {
        const cellLines =
          current.get(planCellKey({ columnId: plan.id, positionId: pos.id })) ??
          NO_LINES;
        for (const line of cellLines) {
          totalShifts += line.count;
          totalMinutes +=
            line.count * (shiftsById.get(line.shiftId)?.paid_minutes ?? 0);
        }
      }
      map.set(plan.id, { shifts: totalShifts, minutes: totalMinutes });
    }
    return map;
  }, [visiblePlans, rows, current, shiftsById]);

  const active =
    selection &&
    visiblePlans.some((p) => p.id === selection.columnId) &&
    rows.some((r) => r.id === selection.positionId)
      ? selection
      : null;
  const activeLines = active
    ? linesAt(active.columnId, active.positionId)
    : null;
  const activePlan = active
    ? visiblePlans.find((p) => p.id === active.columnId)
    : undefined;

  const formHeading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();

  function cellDisplayName(key: string) {
    const { columnId, positionId } = splitPlanKey(key);
    return `${positionName(byId.get(positionId))} on ${planLabels.get(columnId) ?? "plan"}`;
  }
  function editCells(next: ReadonlyMap<string, readonly NeedLine[]>) {
    if (busy || !itemsQuery.currentData) return;
    setOutcome(null);
    setBlocked("");
    setCellEdits((prev) => {
      const merged = new Map(prev);
      for (const [key, lines] of next) {
        const { columnId } = splitPlanKey(key);
        const load = itemsQuery.currentData?.get(columnId);
        if (!load || load.error || !canEditPlan(load.template)) continue;
        const existing = prev.get(key);
        if (existing && existing.templateId !== load.template.id) continue;
        const base = fingerprint(saved.get(key) ?? NO_LINES);
        if (fingerprint(lines) === base) merged.delete(key);
        else merged.set(key, { templateId: load.template.id, lines, base });
      }
      return merged;
    });
  }
  function usualLineForPlan(cell: PlanMatrixCell): NeedLine | null {
    const usable = (line: NeedLine) => {
      const s = shiftsById.get(line.shiftId);
      return s !== undefined && isActive(s);
    };
    const here = mainLine(
      (saved.get(planCellKey(cell)) ?? NO_LINES).filter(usable),
    );
    if (here) return here;
    // Check other visible plans first, then fall back to successfully read normal week defaults.
    for (const plan of visiblePlans) {
      if (plan.id === cell.columnId) continue;
      if (plansById.get(plan.id)?.error) continue;
      const candidate = mainLine(
        linesAt(plan.id, cell.positionId).filter(usable),
      );
      if (candidate) return candidate;
    }
    for (const d of sundayFirst) {
      if (!weekNeeds.canCopyDay(d)) continue;
      const candidate = mainLine(
        weekNeeds.savedLinesAt(d, cell.positionId).filter(usable),
      );
      if (candidate) return candidate;
    }
    return null;
  }
  function openPicking(
    cell: PlanMatrixCell,
    startCount: number,
    typedAt?: number,
  ) {
    if (busy || !itemsQuery.currentData || !sourcesCurrent) return;
    const load = itemsQuery.currentData.get(cell.columnId);
    if (!load || load.error || !canEditPlan(load.template)) return;
    const key = planCellKey(cell);
    if (orphaned.includes(key)) return;
    const existing = changed.get(key);
    const openedSaved = fingerprint(saved.get(key) ?? NO_LINES);
    setPicking({
      cell,
      templateId: existing?.templateId ?? load.template.id,
      base: existing?.base ?? openedSaved,
      openedSaved,
      initialLines: linesAt(cell.columnId, cell.positionId),
      startCount,
      typedAt,
    });
  }
  function applyPickedCell(
    target: {
      readonly cell: PlanMatrixCell;
      readonly templateId: string;
      readonly base: string;
      readonly openedSaved: string;
      readonly initialLines: readonly NeedLine[];
    },
    lines: readonly NeedLine[],
  ): string | null {
    // Unchanged submissions leave the matrix untouched (preserving any
    // refreshed live values or pre-existing matrix edit and baseline).
    if (fingerprint(lines) === fingerprint(target.initialLines)) {
      return null;
    }
    if (busy)
      return "Wait for the current action to finish before applying these shifts.";
    if (!sourcesCurrent || !itemsQuery.currentData)
      return "Coverage plans are refreshing. Wait for them to finish loading, or cancel.";
    const load = itemsQuery.currentData.get(target.cell.columnId);
    if (!load || load.template.id !== target.templateId)
      return "This coverage plan is no longer available here. Cancel to review the updated plans without applying these shifts.";
    if (load.error)
      return "This coverage plan could not be loaded. Reload it first, or cancel.";
    if (!canEditPlan(load.template))
      return "This coverage plan is no longer editable (it became inactive, archived, or default). Cancel without applying these shifts.";
    if (lines.length > 0 && !canPick(target.cell.positionId))
      return "This position is no longer active. Remove all lines or cancel.";
    if (hasNewInactiveShiftLine(lines, target.initialLines, shiftsById))
      return "A selected shift is no longer active. Pick an active shift, remove that line, or cancel.";
    const key = planCellKey(target.cell);
    const existing = cellEdits.get(key);
    if (existing && existing.templateId !== target.templateId)
      return "This cell has an unresolved edit for another plan. Cancel and discard it first.";
    const liveSaved = fingerprint(saved.get(key) ?? NO_LINES);
    const submitted = fingerprint(lines);
    if (liveSaved !== target.openedSaved && submitted !== liveSaved)
      return "Saved coverage for this cell changed while the dialog was open. Cancel to review the updated numbers.";
    setOutcome(null);
    setBlocked("");
    setCellEdits((prev) => {
      const merged = new Map(prev);
      const currentExisting = prev.get(key);
      if (currentExisting && currentExisting.templateId !== target.templateId)
        return prev;
      if (submitted === liveSaved) merged.delete(key);
      else
        merged.set(key, {
          templateId: target.templateId,
          lines,
          base: currentExisting?.base ?? target.base,
        });
      return merged;
    });
    return null;
  }
  function setNumber(
    cell: PlanMatrixCell,
    total: number,
    from: readonly NeedLine[],
    typedAt?: number,
  ) {
    const load = itemsQuery.currentData?.get(cell.columnId);
    if (!load || load.error || !canEditPlan(load.template) || !sourcesCurrent)
      return;
    const key = planCellKey(cell);
    if (orphaned.includes(key)) return;
    if (!canPick(cell.positionId) && total >= cellTotal(from)) return;
    const lines = computeMatrixNumberChange(
      from,
      saved.get(key) ?? NO_LINES,
      total,
      usualLineForPlan(cell),
    );
    if (!lines) return openPicking(cell, total, typedAt);
    editCells(new Map([[key, lines]]));
    announce(String(total));
  }
  function fillRow(
    positionId: string,
    fromColumnId: string,
    targetColumnIds: readonly string[],
  ) {
    if (busy || !itemsQuery.currentData || !canPick(positionId)) return;
    const sourceLoad = itemsQuery.currentData.get(fromColumnId);
    if (!sourceLoad || sourceLoad.error) return;
    const editableTargets = targetColumnIds.filter((colId) => {
      const dest = itemsQuery.currentData?.get(colId);
      return Boolean(dest && !dest.error && canEditPlan(dest.template));
    });
    if (editableTargets.length === 0) return;
    const sourceLines = linesAt(fromColumnId, positionId);
    editCells(
      new Map(
        editableTargets.map((colId) => [
          planCellKey({ columnId: colId, positionId }),
          sourceLines,
        ]),
      ),
    );
    announce(
      `Copied ${positionName(byId.get(positionId))} across selected plans. Not saved yet.`,
    );
  }
  function copyFromNormalDay(targetPlan: CoverageTemplate, sourceDay: Weekday) {
    setCopyDaySource("");
    if (busy || !canEditPlan(targetPlan)) return;
    // Require a current, successful read for BOTH the weekday source and target plan.
    if (!weekNeeds.canCopyDay(sourceDay)) return;
    const destLoad = itemsQuery.currentData?.get(targetPlan.id);
    if (!destLoad || destLoad.error) return;
    const next = new Map<string, readonly NeedLine[]>();
    for (const pos of rows) {
      next.set(
        planCellKey({ columnId: targetPlan.id, positionId: pos.id }),
        weekNeeds.savedLinesAt(sourceDay, pos.id),
      );
    }
    editCells(next);
    announce(
      `Copied ${weekdayLabels[sourceDay]} into ${planLabels.get(targetPlan.id) ?? targetPlan.name}. Not saved yet.`,
    );
  }
  function askToSave() {
    if (!canSave || !itemsQuery.currentData) return;
    const steps = planSaveSteps(itemsQuery.currentData, changed, byId);
    const lost: { id: string; text: string }[] = [];
    for (const step of steps) {
      if (step.kind !== "archive") continue;
      const { columnId, positionId } = splitPlanKey(step.key);
      lost.push({
        id: `${step.key}:${step.row.id}`,
        text: `${positionName(byId.get(positionId))} ${coverageClock(shiftsById.get(step.row.shift_template_id), step.row.actual_start_day_offset)} (${planLabels.get(columnId) ?? "plan"})`,
      });
    }
    if (lost.length)
      setRemovals({
        changes: changed,
        snapshot: itemsQuery.currentData,
        version,
        steps,
        lines: lost,
      });
    else void commitSave(steps);
  }
  async function commitSave(steps: readonly SaveStep[]) {
    setRemovals(null);
    if (savingCellsRef.current || !canSave) return;
    savingCellsRef.current = true;
    setSavingCells(true);
    onSavingChange(true);
    setLastCellFailed(false);
    setBlocked("");
    setOutcome(null);
    const failures = new Map<string, string>();
    const updatedPlans = new Map<string, Map<string, CoverageItem>>();
    try {
      for (const step of steps) {
        if (failures.has(step.key)) continue;
        const { columnId } = splitPlanKey(step.key);
        try {
          const row = await runItemStep(step);
          let items = updatedPlans.get(columnId);
          if (!items) {
            items = new Map(
              (plansById.get(columnId)?.items ?? []).map((item) => [
                item.id,
                item,
              ]),
            );
            updatedPlans.set(columnId, items);
          }
          if (isActive(row)) items.set(row.id, row);
          else items.delete(row.id);
        } catch (err) {
          failures.set(step.key, errorText(err));
        }
      }
      const nextMap = new Map(plansById);
      for (const [planId, items] of updatedPlans) {
        const load = plansById.get(planId);
        if (load) nextMap.set(planId, { ...load, items: [...items.values()] });
      }
      setWritten({ over: itemsQuery.data, plans: nextMap });
      if (!failures.size) {
        setCellEdits(new Map());
      } else {
        const nextSaved = new Map<string, NeedLine[]>();
        for (const [planId, load] of nextMap) {
          for (const item of load.items) {
            appendToGroup(
              nextSaved,
              planCellKey({
                columnId: planId,
                positionId: item.shift_position_id,
              }),
              itemLine(item),
            );
          }
        }
        setCellEdits(
          (prev) =>
            new Map(
              [...prev].flatMap(([key, { templateId, lines }]) =>
                failures.has(key)
                  ? [
                      [
                        key,
                        {
                          templateId,
                          lines,
                          base: fingerprint(nextSaved.get(key) ?? NO_LINES),
                        },
                      ],
                    ]
                  : [],
              ),
            ),
        );
      }
      const savedCount = changed.size - failures.size;
      setLastCellFailed(failures.size > 0);
      setOutcome({
        saved: savedCount,
        failures: [...failures].map(([key, message]) => ({
          key,
          name: cellDisplayName(key),
          message,
        })),
      });
      if (failures.size) {
        announce(`${plural(failures.size, "change")} not saved.`, "assertive");
      } else {
        announce(`Saved ${plural(savedCount, "change")}.`);
      }
      onRefreshSources();
    } finally {
      savingCellsRef.current = false;
      setSavingCells(false);
      onSavingChange(false);
    }
  }

  // Plan lifecycle (create, edit metadata, set as default, archive).
  const selectedLoad = selectedPlan
    ? plansById.get(selectedPlan.id)
    : undefined;
  const selectedPopulated =
    selectedLoad && !selectedLoad.error ? selectedLoad.items.length > 0 : null;
  const archiveBlock = selectedPlan?.is_default
    ? "Choose another default plan first."
    : selectedPopulated
      ? "Set all cells in this plan to 0 and save before archiving."
      : "";

  const normalWeekDirty =
    weekNeeds.changed.size > 0 || weekNeeds.orphaned.length > 0;
  function openPlanDraft(
    row: CoverageTemplate | null,
    data: CoverageTemplateData,
  ) {
    edits.change(() => {
      // Discarding unsaved cell edits clears them cleanly before opening the form.
      setCellEdits(new Map());
      setRemovals(null);
      setOutcome(null);
      setBlocked("");
      setPlanDraft({ row, data });
      setPlanEpoch((v) => v + 1);
      planMutation.setFeedback(null);
    });
  }
  function closePlanDraft() {
    edits.change(() => {
      setPlanDraft(null);
      planMutation.setFeedback(null);
      if (planMutation.feedback?.stale) onRefreshSources();
    });
  }
  function onPlanSaved(row: CoverageTemplate) {
    setPlanDraft(null);
    setJustSaved(row);
    if (!row.archived_at && !matchesFilter(row, filter)) setFilter("current");
    setSelectedPlanId(row.id);
    setPlanEpoch((v) => v + 1);
    onRefreshSources();
  }
  async function savePlanMeta(data: CoverageTemplateData) {
    const row = planDraft?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setPlanConfirm({ kind: "inactive", row, data });
      return;
    }
    await planMutation.run(
      () =>
        row ? updateCoverageTemplate(row, data) : createCoverageTemplate(data),
      { success: "Coverage plan saved.", onSuccess: onPlanSaved },
    );
    focusAfterRender(() => formHeading.current);
  }
  async function confirmPlanAction() {
    if (!planConfirm) return;
    const action = planConfirm;
    if (
      (action.kind === "default" && (normalWeekDirty || totalPending > 0)) ||
      (action.kind === "archive" && totalPending > 0)
    ) {
      setPlanConfirm(null);
      return;
    }
    await planMutation.run(
      () =>
        action.kind === "archive"
          ? archiveCoverageTemplate(action.row)
          : action.kind === "inactive"
            ? updateCoverageTemplate(action.row, action.data)
            : setDefaultCoverageTemplate(action.row, action.previous),
      {
        success:
          action.kind === "default"
            ? "Default coverage plan updated."
            : action.kind === "archive"
              ? "Coverage plan archived."
              : "Coverage plan made inactive.",
        onSuccess: onPlanSaved,
      },
    );
    setPlanConfirm(null);
  }

  useAnnouncement(
    orphaned.length > 0
      ? "A coverage plan changed while you had unsaved numbers. Discard those changes before saving."
      : unavailable.length > 0
        ? "A position or shift is no longer active. Clear or replace it before saving."
        : null,
    "assertive",
  );

  const planNotice = (
    <RecordFeedback
      feedback={planMutation.feedback}
      busy={busy}
      onReload={() => {
        setPlanDraft(null);
        planMutation.setFeedback(null);
        setPlanEpoch((v) => v + 1);
        onRefreshSources();
      }}
      reloadLabel="Reload coverage plans"
    />
  );

  const otherEditablePlanIds = active
    ? visiblePlans
        .filter((plan) => {
          if (plan.id === active.columnId) return false;
          const load = itemsQuery.currentData?.get(plan.id);
          return Boolean(load && !load.error && canEditPlan(load.template));
        })
        .map((plan) => plan.id)
    : [];
  const columns: PlanMatrixColumn[] = visiblePlans.map((plan) => {
    const load = plansById.get(plan.id);
    const planPopulated = load && !load.error ? load.items.length > 0 : null;
    const planArchiveBlock = plan.is_default
      ? "Choose another default plan first."
      : planPopulated
        ? "Set all cells in this plan to 0 and save before archiving."
        : "";
    const totals = columnTotals.get(plan.id) ?? { shifts: 0, minutes: 0 };
    const label = planLabels.get(plan.id) ?? plan.name;
    const badge = plan.archived_at
      ? "Archived"
      : !isActive(plan)
        ? "Inactive"
        : isWeekdayScope && plan.is_default
          ? "Default"
          : undefined;
    const canCopyHere =
      canEditPlan(plan) &&
      itemsQuery.currentData?.get(plan.id) &&
      !itemsQuery.currentData.get(plan.id)?.error &&
      rows.length > 0 &&
      orderedWeekdays.some(weekNeeds.canCopyDay);
    return {
      id: plan.id,
      label,
      title: [
        plan.is_default
          ? `${label} (${dayLabels[plan.day_type]} default — edit in Normal week)`
          : !isActive(plan)
            ? `${label} (${plan.archived_at ? "archived" : "inactive"} — read-only)`
            : `${label} (${dayLabels[plan.day_type]})`,
        plan.notes?.trim() ? plan.notes.trim() : "",
      ]
        .filter(Boolean)
        .join(" · "),
      badge,
      missing: load?.error
        ? "Not loaded"
        : !load && itemsQuery.loading
          ? "Loading…"
          : "",
      locked:
        !canEditPlan(plan) || Boolean(load?.error) || !itemsQuery.currentData,
      isSelected: selectedPlan?.id === plan.id,
      shifts: totals.shifts,
      minutes: totals.minutes,
      onSelectHeader: () => setSelectedPlanId(plan.id),
      headerActions: (
        <Popover
          label="⋯"
          ariaLabel={`Manage ${label}`}
          title={`Manage ${label}`}
          className="btn btn-sm btn-quiet"
          align="right"
          disabled={busy}
          panelRole="dialog"
          panelLabel={`${label} actions`}
          panelClassName="wn-plan-col-menu"
        >
          <div className="wn-plan-col-menu-head">
            <div className="cluster">
              <strong>{label}</strong>
              {isWeekdayScope &&
                (plan.is_default ? (
                  <span className="tag tag-current">Default</span>
                ) : (
                  <span className="tag">Alternative</span>
                ))}
              <RecordStatusTag record={plan} />
            </div>
            {plan.notes && <p className="fine-print">{plan.notes}</p>}
          </div>
          {plan.archived_at === null ? (
            <div className="wn-plan-col-menu-actions">
              {canCopyHere && (
                <label className="wn-copy-inline">
                  <span className="visually-hidden">
                    Copy shifts from a normal weekday into {label}
                  </span>
                  <select
                    aria-label={`Copy from normal weekday into ${label}`}
                    value={copyDaySource}
                    disabled={busy}
                    onChange={(e) => {
                      const val = e.target.value as Weekday | "";
                      if (val) {
                        setSelectedPlanId(plan.id);
                        copyFromNormalDay(plan, val);
                      }
                    }}
                  >
                    <option value="">Copy from weekday…</option>
                    {orderedWeekdays.filter(weekNeeds.canCopyDay).map((d) => (
                      <option key={d} value={d}>
                        {weekdayLabels[d]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={busy}
                onClick={() => {
                  setSelectedPlanId(plan.id);
                  openPlanDraft(plan, coverageTemplateData(plan));
                }}
              >
                Edit details…
              </button>
              {isWeekdayScope && !plan.is_default && (
                <button
                  type="button"
                  className="btn btn-sm btn-quiet"
                  disabled={
                    busy ||
                    totalPending > 0 ||
                    normalWeekDirty ||
                    !isActive(plan) ||
                    !currentDefault ||
                    !planPopulated
                  }
                  title={
                    normalWeekDirty
                      ? "Save or discard unsaved Normal week edits first."
                      : totalPending > 0
                        ? "Save or discard unsaved numbers first."
                        : !isActive(plan)
                          ? "Make this plan active first."
                          : planPopulated === false
                            ? "Add at least one shift and save first."
                            : undefined
                  }
                  onClick={() => {
                    if (currentDefault) {
                      setSelectedPlanId(plan.id);
                      setPlanConfirm({
                        kind: "default",
                        row: plan,
                        previous: currentDefault,
                      });
                    }
                  }}
                >
                  Set as default…
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                disabled={
                  busy ||
                  totalPending > 0 ||
                  planPopulated === null ||
                  Boolean(planArchiveBlock)
                }
                title={
                  totalPending > 0
                    ? "Save or discard unsaved numbers first."
                    : planArchiveBlock || undefined
                }
                onClick={() => {
                  setSelectedPlanId(plan.id);
                  setPlanConfirm({ kind: "archive", row: plan });
                }}
              >
                Archive plan…
              </button>
            </div>
          ) : (
            <p className="fine-print">Archived plans are read-only.</p>
          )}
        </Popover>
      ),
    };
  });

  return (
    <div className="stack">
      <div className="toolbar wn-plan-toolbar">
        {isWeekdayScope && (
          <div
            className="segmented"
            role="group"
            aria-label="Weekday for alternative plans"
          >
            {orderedWeekdays.map((d) => {
              const altCount = available.filter(
                (t) =>
                  t.day_type === d && !t.is_default && t.archived_at === null,
              ).length;
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={weekday === d}
                  disabled={busy}
                  onClick={() => {
                    if (weekday !== d)
                      edits.change(() => {
                        setCellEdits(new Map());
                        setWeekday(d);
                      });
                  }}
                >
                  {shortWeekdays[sundayFirst.indexOf(d)]}
                  {altCount > 0 ? ` (${altCount})` : ""}
                </button>
              );
            })}
          </div>
        )}
        <RecordFilterSelect
          label="Plan status"
          value={filter}
          disabled={busy}
          onChange={(v) =>
            edits.change(() => {
              setCellEdits(new Map());
              setFilter(v);
              setSelectedPlanId("");
              setPlanDraft(null);
              planMutation.setFeedback(null);
            })
          }
        />
        <div className="toolbar-end cluster">
          <SaveStatusPill
            dirty={false}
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
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() =>
              openPlanDraft(null, {
                name: "",
                day_type: day,
                active_status: "active",
                notes: null,
              })
            }
          >
            {isWeekdayScope ? "+ Alternative plan" : "+ Holiday plan"}
          </button>
        </div>
      </div>

      {!planDraft && planNotice}
      {isWeekdayScope && !currentDefault && (
        <p className="notice notice-warn" role="status">
          {dayLabels[day]} has no active default coverage plan.
        </p>
      )}

      {orphaned.length > 0 && (
        <div className="notice notice-error">
          <p>
            A coverage plan became inactive, archived, default, or unavailable
            while you had unsaved numbers (
            {orphaned.map(cellDisplayName).join(", ")}). Those edits cannot be
            saved to it. Discard them before saving.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => {
              setOutcome(null);
              setBlocked("");
              setCellEdits((prev) => {
                const next = new Map(prev);
                for (const key of orphaned) next.delete(key);
                return next;
              });
            }}
          >
            Discard {orphaned.length === 1 ? "this change" : "these changes"}
          </button>
        </div>
      )}
      {unavailable.length > 0 && (
        <div className="notice notice-error">
          <p>
            A position or shift is no longer active. Clear or replace it before
            saving.
          </p>
        </div>
      )}
      {blocked && <p className="notice notice-error">{blocked}</p>}
      {itemsQuery.error && (
        <LoadError message={itemsQuery.error} onRetry={itemsQuery.reload} />
      )}
      {!!outcome?.failures.length && (
        <div className="notice notice-error wn-failures">
          <p>
            {plural(outcome.failures.length, "change")} not saved
            {outcome.saved > 0 && `, ${plural(outcome.saved, "other")} saved`}.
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
      {overtaken.length > 0 && !busy && (
        <div className="notice notice-warn">
          <p>
            Changed somewhere else too:{" "}
            {overtaken.map(cellDisplayName).join(", ")}. Saving puts your number
            there.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              editCells(
                new Map(
                  overtaken.map((key) => [key, saved.get(key) ?? NO_LINES]),
                ),
              )
            }
          >
            Use the newer {overtaken.length === 1 ? "number" : "numbers"}
          </button>
        </div>
      )}

      {visiblePlans.length === 0 ? (
        <div className="empty">
          <p>
            {scope === "holiday"
              ? "No holiday coverage plans match this status. Create one to give holidays custom staffing."
              : `No coverage plans match ${dayLabels[day]} and this status.`}
          </p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() =>
              openPlanDraft(null, {
                name: "",
                day_type: day,
                active_status: "active",
                notes: null,
              })
            }
          >
            {isWeekdayScope ? "+ Alternative plan" : "+ Holiday plan"}
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty">
          <p>No positions yet. Add your first position to set plan needs.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={onOpenPositions}
          >
            Add first position
          </button>
        </div>
      ) : (
        <>
          <div className="wn-tools">
            {active && activeLines ? (
              <>
                <p className="wn-tools-cell">
                  <b>{cellDisplayName(planCellKey(active))}</b>{" "}
                  {activeLines.length
                    ? cellHours(activeLines, shiftsById)
                    : "nobody needed"}
                  {activePlan?.is_default
                    ? " · Active default (edit in Normal week)"
                    : activePlan && !isActive(activePlan)
                      ? activePlan.archived_at
                        ? " · Archived (read-only)"
                        : " · Inactive (make active in Edit details to edit shifts)"
                      : ""}
                </p>
                {canEditPlan(activePlan) &&
                itemsQuery.currentData?.get(active.columnId) &&
                !itemsQuery.currentData.get(active.columnId)?.error &&
                canPick(active.positionId) ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => openPicking(active, 1)}
                    >
                      Choose shifts…
                    </button>
                    {otherEditablePlanIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        disabled={
                          busy || unavailable.includes(planCellKey(active))
                        }
                        onClick={() =>
                          fillRow(
                            active.positionId,
                            active.columnId,
                            otherEditablePlanIds,
                          )
                        }
                      >
                        Fill across row
                      </button>
                    )}
                  </>
                ) : canEditPlan(activePlan) &&
                  itemsQuery.currentData?.get(active.columnId) &&
                  !itemsQuery.currentData.get(active.columnId)?.error ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy || !activeLines.length}
                    onClick={() => setNumber(active, 0, activeLines)}
                  >
                    Clear cell
                  </button>
                ) : null}
              </>
            ) : (
              <p>
                Click a cell in an active plan to adjust, type a digit, or
                double-click to pick shifts. Click a column heading to manage
                that plan.
              </p>
            )}
          </div>
          <PlanMatrixGrid
            gridRef={gridRef}
            ariaLabel={
              scope === "holiday"
                ? "People needed on holiday coverage plans"
                : `People needed on ${dayLabels[day]} coverage plans`
            }
            positions={rows}
            columns={columns}
            linesAt={linesAt}
            savedTotal={(cell) => {
              const key = planCellKey(cell);
              return changed.has(key)
                ? cellTotal(saved.get(key) ?? NO_LINES)
                : null;
            }}
            shifts={shiftsById}
            active={active}
            onActive={(cell) => {
              setSelection(cell);
              setSelectedPlanId(cell.columnId);
            }}
            onNumber={setNumber}
            onFillRow={busy ? undefined : fillRow}
            onOpen={(cell) => {
              const load = itemsQuery.currentData?.get(cell.columnId);
              if (
                !busy &&
                load &&
                !load.error &&
                canEditPlan(load.template) &&
                canPick(cell.positionId)
              )
                openPicking(cell, 1);
            }}
            locked={busy}
          />
        </>
      )}

      <DirtyBar
        dirty={totalPending > 0}
        busy={savingCells}
        saveLabel={`Save ${plural(count, "change")}`}
        saveDisabled={!canSave}
        onSave={askToSave}
        onDiscard={() => {
          setOutcome(null);
          setBlocked("");
          setCellEdits(new Map());
        }}
      />

      {picking && (
        <CellShiftsDialog
          title={cellDisplayName(planCellKey(picking.cell))}
          lines={picking.initialLines}
          startCount={picking.startCount}
          typedAt={picking.typedAt}
          shifts={shifts}
          onUse={(lines) => {
            const rejected = applyPickedCell(picking, lines);
            if (rejected) return rejected;
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}

      {removals && (
        <Confirmation
          title="Take these shifts out of the coverage plan?"
          confirmLabel="Save"
          busy={savingCells}
          onConfirm={() => void commitSave(removals.steps)}
          onCancel={() => setRemovals(null)}
        >
          <ul className="wn-removals">
            {removals.lines.map(({ id, text }) => (
              <li key={id}>{text}</li>
            ))}
          </ul>
          <p>
            Schedules already made stay as they are. Holidays and dates using
            this plan will follow the updated counts in future schedules.
          </p>
        </Confirmation>
      )}

      {planDraft && (
        <ModalDialog
          className="dialog"
          aria-label={
            planDraft.row ? "Edit coverage plan" : "New coverage plan"
          }
          busy={busy}
          onClose={closePlanDraft}
        >
          <CoverageTemplateForm
            edits={edits}
            key={planEpoch}
            headingRef={formHeading}
            notice={planNotice}
            row={planDraft.row}
            hasActiveItems={
              planDraft.row?.id === selectedPlan?.id &&
              selectedPopulated === true
            }
            initial={planDraft.data}
            busy={busy}
            onSave={(data) => {
              void savePlanMeta(data);
            }}
            onCancel={closePlanDraft}
          />
        </ModalDialog>
      )}

      {planConfirm && (
        <Confirmation
          title={
            planConfirm.kind === "default"
              ? "Change the default coverage plan?"
              : planConfirm.kind === "archive"
                ? "Archive coverage plan?"
                : "Make coverage plan inactive?"
          }
          confirmLabel={
            planConfirm.kind === "default"
              ? "Set as default"
              : planConfirm.kind === "archive"
                ? "Archive plan"
                : "Make inactive"
          }
          busyLabel={planConfirm.kind === "archive" ? "Archiving…" : "Saving…"}
          danger={planConfirm.kind === "archive"}
          busy={busy}
          confirmDisabled={
            (planConfirm.kind === "default" &&
              (normalWeekDirty || totalPending > 0)) ||
            (planConfirm.row.id === selectedPlan?.id &&
              (planConfirm.kind === "default"
                ? !selectedPopulated
                : selectedPopulated === null || Boolean(archiveBlock)))
          }
          onConfirm={() => {
            void confirmPlanAction();
          }}
          onCancel={() => setPlanConfirm(null)}
        >
          {planConfirm.kind === "default" ? (
            <p>
              {planLabels.get(planConfirm.row.id)} will replace{" "}
              {planLabels.get(planConfirm.previous.id)} as the default for{" "}
              {dayLabels[day]}.
            </p>
          ) : (
            <p>
              Set every cell in this plan to 0 and save before archiving. A
              default plan needs a replacement first.{" "}
              {planConfirm.kind === "archive"
                ? "Archiving can’t be undone. Past schedules keep their copy."
                : "You can make it active again later."}
            </p>
          )}
        </Confirmation>
      )}
    </div>
  );
}
