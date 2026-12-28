import { groupBy } from "../lib/grouping";
import { useMemo, useRef, useState } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { sundayFirst } from "../lib/calendar";
import {
  readCommandResult,
  type CommandResult,
  type Weekday,
} from "../lib/ipc";
import {
  archiveCoverageItem,
  createCoverageItem,
  listActiveCoverageItems,
  listCoverageItems,
  updateCoverageItem,
  type CoverageItem,
  type CoverageTemplate,
} from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import { errorText } from "../lib/recordFeedback";
import {
  cellKey,
  cellOf,
  fingerprint,
  savedLines,
  type CellEdit,
  type DayPlan,
  type Edits,
  type NeedLine,
  type SaveStep,
  type WeekPlans,
} from "./weeklyNeedsData";

const noEdits: Edits = new Map();
const noLines: readonly NeedLine[] = [];

/** Why a cell wasn't saved. */
export interface CellFailure {
  readonly key: string;
  readonly message: string;
}
export interface SaveOutcome {
  readonly saved: number;
  readonly failures: readonly CellFailure[];
}

async function readDay(template: CoverageTemplate): Promise<DayPlan> {
  try {
    const items = readCommandResult(
      await listCoverageItems(template.id, "active"),
    );
    return { template, items, error: "" };
  } catch (error) {
    return { template, items: [], error: errorText(error) };
  }
}

async function readWeek(
  defaults: readonly (CoverageTemplate | null)[],
): Promise<WeekPlans> {
  let days: (DayPlan | null)[];
  try {
    const ids = defaults.flatMap((plan) => (plan ? [plan.id] : []));
    const items = readCommandResult(await listActiveCoverageItems(ids));
    const byPlan = groupBy(items, (item) => item.coverage_template_id);
    days = defaults.map((template) =>
      template
        ? {
            template,
            items: byPlan.get(template.id) ?? [],
            error: "",
          }
        : null,
    );
  } catch {
    // Isolate a broken plan so the other days remain visible and only
    // the affected weekdays appear in the reload message.
    days = await Promise.all(
      defaults.map((template) =>
        template ? readDay(template) : Promise.resolve(null),
      ),
    );
  }
  return Object.fromEntries(
    sundayFirst.map((day, i) => [day, days[i] ?? null]),
  ) as WeekPlans;
}

function send(step: SaveStep): Promise<CommandResult<CoverageItem>> {
  switch (step.kind) {
    case "create":
      return createCoverageItem(step.data);
    case "update":
      return updateCoverageItem(step.row, step.data);
    case "archive":
      return archiveCoverageItem(step.row);
  }
}

async function runStep(step: SaveStep): Promise<CoverageItem> {
  const result = await send(step);
  if (result.status === "stale_revision")
    throw new Error(
      "It was changed somewhere else. The latest number is loaded now.",
    );
  return readCommandResult(result);
}

/**
 * The normal week and its unsaved changes. The page holds this, so changes
 * stay in place while one of its other views is open.
 */
export function useWeeklyNeeds({
  templates,
  planLabels,
  version,
}: {
  templates: readonly CoverageTemplate[] | null;
  planLabels: ReadonlyMap<string, string>;
  /** Goes up with every refresh of the page's records. */
  version: number;
}) {
  const defaults = sundayFirst.map(
    (day) =>
      templates?.find(
        (t) => t.day_type === day && t.is_default && isActive(t),
      ) ?? null,
  );
  const query = useAsyncQuery(
    templates
      ? JSON.stringify([version, defaults.map((t) => t?.id ?? null)])
      : null,
    () => readWeek(defaults),
  );
  // Saved rows count at once. The read that follows a save replaces them.
  const [written, setWritten] = useState<{
    over: WeekPlans;
    week: WeekPlans;
  } | null>(null);
  const week =
    written && written.over === query.data ? written.week : query.data;
  const [edits, setEdits] = useState<Edits>(noEdits);
  const [saving, setSaving] = useState(false);
  const [lastFailed, setLastFailed] = useState(false);
  const inFlightRef = useRef(false);
  useWriteGuard(saving, "weekly needs", lastFailed);

  const saved = useMemo(
    () => (week ? savedLines(week) : new Map<string, readonly NeedLine[]>()),
    [week],
  );
  function unread(key: string) {
    const plan = week?.[cellOf(key).day];
    return !plan || !!plan.error;
  }
  const savedAt = (key: string) => saved.get(key) ?? noLines;
  const { changed, orphaned, overtaken, current, retainedEdits } =
    useMemo(() => {
      const changed = new Map<string, CellEdit>();
      const orphaned: string[] = [];
      const overtaken: string[] = [];
      const current = new Map(saved);
      const retainedEdits = new Map<string, CellEdit>();
      for (const [key, edit] of edits) {
        const plan = week?.[cellOf(key).day];
        // Preserve unresolved edits under their original plan identity instead of
        // applying them to a replacement default plan or silently discarding them.
        if (!plan || plan.template.id !== edit.templateId) {
          orphaned.push(key);
          retainedEdits.set(key, edit);
          continue;
        }
        // A failed read has no rows. It cannot confirm a pending deletion.
        if (!plan.error) {
          const base = fingerprint(saved.get(key) ?? noLines);
          if (fingerprint(edit.lines) === base) continue;
          if (edit.base !== base) overtaken.push(key);
        }
        changed.set(key, edit);
        retainedEdits.set(key, edit);
        current.set(key, edit.lines);
      }
      return { changed, orphaned, overtaken, current, retainedEdits };
    }, [edits, saved, week]);

  // Only retire an edit automatically when the same original plan's saved rows match it.
  if (!saving && query.currentData && retainedEdits.size < edits.size)
    setEdits(retainedEdits);

  function edit(cells: ReadonlyMap<string, readonly NeedLine[]>) {
    if (saving || !week) return;
    setEdits((previous) => {
      const next = new Map(previous);
      for (const [key, lines] of cells) {
        const plan = week[cellOf(key).day];
        if (!plan || plan.error) continue;
        // Never overwrite an unresolved edit belonging to a replaced default plan.
        const existing = previous.get(key);
        if (existing && existing.templateId !== plan.template.id) continue;
        const base = fingerprint(savedAt(key));
        if (!unread(key) && fingerprint(lines) === base) next.delete(key);
        else next.set(key, { templateId: plan.template.id, lines, base });
      }
      return next;
    });
  }

  function applyEdits(
    entries: ReadonlyMap<
      string,
      {
        readonly templateId: string;
        readonly base: string;
        readonly openedSaved: string;
        readonly lines: readonly NeedLine[];
      }
    >,
  ): string | null {
    if (saving)
      return "Wait for the current save to finish before applying changes.";
    if (!query.currentData)
      return "Weekly needs are refreshing. Wait for the week to finish loading, or cancel.";
    for (const [key, entry] of entries) {
      const plan = query.currentData[cellOf(key).day];
      if (!plan)
        return "That weekday no longer has a default coverage plan. Cancel to review the updated week without applying these changes.";
      if (plan.error)
        return "That weekday could not be loaded. Reload it first, or cancel.";
      if (plan.template.id !== entry.templateId)
        return "That weekday’s default coverage plan changed while this dialog was open. Cancel to review the new default plan without applying these changes.";
      const existing = edits.get(key);
      if (existing && existing.templateId !== entry.templateId)
        return "This cell has an unresolved edit for another default plan. Cancel and discard it first.";
      const liveSaved = fingerprint(savedAt(key));
      const submitted = fingerprint(entry.lines);
      if (liveSaved !== entry.openedSaved && submitted !== liveSaved)
        return "Saved coverage for this target changed while the dialog was open. Cancel to review the updated numbers.";
    }
    setEdits((previous) => {
      const next = new Map(previous);
      for (const [key, entry] of entries) {
        const plan = query.currentData?.[cellOf(key).day];
        if (!plan || plan.error || plan.template.id !== entry.templateId)
          continue;
        const existing = previous.get(key);
        if (existing && existing.templateId !== entry.templateId) continue;
        const liveBase = fingerprint(savedAt(key));
        if (fingerprint(entry.lines) === liveBase) next.delete(key);
        else
          next.set(key, {
            templateId: entry.templateId,
            lines: entry.lines,
            base: existing?.base ?? entry.base,
          });
      }
      return next;
    });
    return null;
  }

  function discardKeys(keys: readonly string[]) {
    if (saving || !keys.length) return;
    setEdits((previous) => {
      const next = new Map(previous);
      for (const key of keys) next.delete(key);
      return next;
    });
  }

  const ready =
    query.currentData !== null &&
    orphaned.length === 0 &&
    sundayFirst.every((day) => !query.currentData?.[day]?.error) &&
    ![...changed.keys()].some(unread);

  /** Save the reviewed steps cell by cell. A failed cell stays changed. */
  async function save(steps: readonly SaveStep[]): Promise<SaveOutcome> {
    if (inFlightRef.current || !ready || saving || !week || !query.data)
      return { saved: 0, failures: [] };
    inFlightRef.current = true;
    setLastFailed(false);
    setSaving(true);
    const failures = new Map<string, string>();
    const rows = new Map<Weekday, Map<string, CoverageItem>>();
    try {
      for (const step of steps) {
        if (failures.has(step.key)) continue;
        const { day } = cellOf(step.key);
        try {
          const row = await runStep(step);
          let items = rows.get(day);
          if (!items) {
            items = new Map(week[day]?.items.map((item) => [item.id, item]));
            rows.set(day, items);
          }
          if (isActive(row)) items.set(row.id, row);
          else items.delete(row.id);
        } catch (error) {
          failures.set(step.key, errorText(error));
        }
      }
      const next: Record<Weekday, DayPlan | null> = { ...week };
      for (const [day, items] of rows) {
        const plan = week[day];
        if (plan) next[day] = { ...plan, items: [...items.values()] };
      }
      setWritten({ over: query.data, week: next });
      if (!failures.size) setEdits(noEdits);
      else {
        // Part of a failed cell may be saved. That part is its new start, so
        // the cell doesn't look like someone else changed it.
        const now = savedLines(next);
        setEdits(
          (previous) =>
            new Map(
              [...previous].flatMap(([key, { templateId, lines }]) =>
                failures.has(key)
                  ? [
                      [
                        key,
                        {
                          templateId,
                          lines,
                          base: fingerprint(now.get(key) ?? noLines),
                        },
                      ],
                    ]
                  : [],
              ),
            ),
        );
      }
      setLastFailed(failures.size > 0);
      return {
        saved: changed.size - failures.size,
        failures: [...failures].map(([key, message]) => ({ key, message })),
      };
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  /** True only when the latest read succeeded for `day` with a live plan. */
  const canCopyDay = (day: Weekday) => {
    const plan = query.currentData?.[day];
    return Boolean(plan && !plan.error);
  };

  return {
    week,
    currentWeek: query.currentData,
    canCopyDay,
    saved,
    current,
    changed,
    orphaned,
    overtaken,
    saving,
    /** Every day has been read since the last refresh, so a save is safe. */
    ready,
    error: query.error,
    reload: query.reload,
    /** A new name arrives after the read that its save started, so it comes
     * from the list of plans and not from that read. */
    planName: (day: Weekday) => {
      const plan = week?.[day]?.template;
      return plan ? (planLabels.get(plan.id) ?? plan.name) : "";
    },
    linesAt: (day: Weekday, positionId: string) =>
      current.get(cellKey({ day, positionId })) ?? noLines,
    savedLinesAt: (day: Weekday, positionId: string) =>
      saved.get(cellKey({ day, positionId })) ?? noLines,
    edit,
    applyEdits,
    discardKeys,
    putBack: () => setEdits(noEdits),
    save,
  };
}

export type WeeklyNeeds = ReturnType<typeof useWeeklyNeeds>;
