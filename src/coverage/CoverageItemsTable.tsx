import { type RecordFilter, isActive, matchesFilter } from "../lib/records";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  RecordStatusConfirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
  SaveStatusPill,
} from "../RecordControls";
import { ModalDialog } from "../components/ModalDialog";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { swatchStyle } from "../lib/magnetColor";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import {
  actualPreview,
  archiveCoverageItem,
  coverageItemData,
  createCoverageItem,
  dayLabels,
  listCoverageItems,
  updateCoverageItem,
  type CoverageItem,
  type CoverageItemData,
  type CoverageTemplate,
  type Position,
} from "../lib/positionsCoverage";
import { CoverageItemForm } from "./CoverageItemForm";
import { timingFor } from "./timings";
import { coveragePositions, coverageShifts, withShiftDay } from "./weeklyNeeds";

export function CoverageItemsTable({
  edits,
  onSavingChange,
  onItemsSaved,
  onPopulation,
  template,
  planLabels,
  positions: rawPositions,
  templates,
  shifts: rawShifts,
  sourceRefresh,
  refreshSources,
  reloadToken,
}: {
  edits: DraftSwitch;
  onSavingChange: (saving: boolean) => void;
  /** Weekly needs holds the weekday defaults. */
  onItemsSaved: () => void;
  onPopulation: (value: { planId: string; populated: boolean } | null) => void;
  template: CoverageTemplate;
  planLabels: ReadonlyMap<string, string>;
  positions: readonly Position[];
  templates: readonly CoverageTemplate[];
  shifts: readonly ShiftTemplate[];
  sourceRefresh: number;
  refreshSources: () => void;
  /** Opening plan details also dismisses any inline item editor. Only a
   * source refresh or a different selection needs another read. */
  reloadToken: number;
}) {
  const positions = useMemo(
    () => coveragePositions(rawPositions),
    [rawPositions],
  );
  const shifts = useMemo(() => coverageShifts(rawShifts), [rawShifts]);
  const [filter, setFilter] = useState<RecordFilter>("current");
  // Keep active items available for validation even when the filter hides them.
  const scope = filter === "archived" || filter === "all" ? "all" : "current";
  const items = useCommandQuery(
    JSON.stringify([template.id, scope, sourceRefresh]),
    () => listCoverageItems(template.id, scope),
  );
  const { activeItems, activeHeadcount } = useMemo(() => {
    const activeItems: CoverageItem[] = [];
    let activeHeadcount = 0;
    for (const row of items.data ?? []) {
      if (!isActive(row)) continue;
      activeItems.push(row);
      activeHeadcount += row.required_count;
    }
    return { activeItems, activeHeadcount };
  }, [items.data]);
  const rows = useMemo(() => {
    if (!items.data || filter === scope) return items.data;
    if (filter === "active") return activeItems;
    return items.data.filter((row) => matchesFilter(row, filter));
  }, [activeItems, filter, items.data, scope]);
  const active = items.currentData ? activeItems : null;
  const populated = !template.is_default && active ? active.length > 0 : null;
  useLayoutEffect(() => {
    onPopulation(
      populated === null ? null : { planId: template.id, populated },
    );
  }, [onPopulation, populated, template.id]);
  const lastRequired =
    template.is_default && active?.length === 1 ? active[0]?.id : undefined;
  const [draft, setDraft] = useState<{
    row: CoverageItem | null;
    data: CoverageItemData;
  } | null>(null);
  // A fresh form for every opened draft.
  const [epoch, setEpoch] = useState(0);
  const [pendingCounts, setPendingCounts] = useState<
    ReadonlyMap<string, { row: CoverageItem; count: number }>
  >(() => new Map());
  const { busy: writing, feedback, setFeedback, run } = useRecordMutation();
  // Protect the debounce interval too, while still accepting more steps.
  const busy = writing || pendingCounts.size > 0;
  useLayoutEffect(() => {
    if (!busy) return;
    onSavingChange(true);
    return () => onSavingChange(false);
  }, [busy, onSavingChange]);
  useWriteGuard(busy, "this coverage plan", feedback?.failed);
  const [confirmation, setConfirmation] = useState<
    | { kind: "archive"; row: CoverageItem }
    | { kind: "inactive"; row: CoverageItem; data: CoverageItemData }
    | null
  >(null);
  // Focus returns to the heading once a form or dialog closes, instead of
  // falling to the page when the focused control disappears.
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = () => focusAfterRender(() => heading.current);
  const [seen, setSeen] = useState({ templateId: template.id, reloadToken });
  if (seen.templateId !== template.id || seen.reloadToken !== reloadToken) {
    // Keep the status on reload, but show current items on a new template.
    if (seen.templateId !== template.id) {
      setFilter("current");
      setPendingCounts(new Map());
    } else if (feedback?.stale) items.reload();
    setSeen({ templateId: template.id, reloadToken });
    setDraft(null);
    setFeedback(null);
    setConfirmation(null);
  }
  function openDraft(row: CoverageItem | null, data: CoverageItemData) {
    edits.change(() => {
      setDraft({ row, data });
      setEpoch((v) => v + 1);
      setFeedback(null);
    });
  }
  function itemPlan(row: CoverageItem) {
    return row.coverage_template_id === template.id
      ? template
      : templates.find((t) => t.id === row.coverage_template_id);
  }
  function saved(row: CoverageItem, previous: CoverageItem | null) {
    setDraft(null);
    if (row.revision === previous?.revision) return;
    if (
      !row.archived_at &&
      row.coverage_template_id === template.id &&
      !matchesFilter(row, filter)
    ) {
      setFilter("current");
    }
    items.reload();
    // A move affects both plans. An unknown destination may be a default
    // whose record is still being refreshed.
    const destination = itemPlan(row);
    if (
      (template.is_default && previous && isActive(previous)) ||
      (isActive(row) && (!destination || destination.is_default))
    )
      onItemsSaved();
  }
  function savedMessage(row: CoverageItem) {
    if (row.coverage_template_id !== template.id) {
      const destination = itemPlan(row);
      if (destination)
        return `Coverage item saved to ${planLabels.get(destination.id)} (${dayLabels[destination.day_type]}).`;
    }
    return "Coverage item saved.";
  }
  async function save(data: CoverageItemData) {
    const row = draft?.row ?? null;
    if (row?.active_status === "active" && data.active_status === "inactive") {
      setConfirmation({ kind: "inactive", row, data });
      return;
    }
    await run(
      () => (row ? updateCoverageItem(row, data) : createCoverageItem(data)),
      { success: savedMessage, onSuccess: (result) => saved(result, row) },
    );
    focusHeading();
  }
  async function confirm() {
    if (!confirmation) return;
    const action = confirmation;
    await run(
      () =>
        action.kind === "archive"
          ? archiveCoverageItem(action.row)
          : updateCoverageItem(action.row, action.data),
      {
        success:
          action.kind === "archive"
            ? "Coverage item archived."
            : (row) =>
                row.coverage_template_id === template.id
                  ? "Coverage item made inactive."
                  : savedMessage(row),
        onSuccess: (result) => saved(result, action.row),
      },
    );
    setConfirmation(null);
    focusHeading();
  }
  function add() {
    const position = positions.find(isActive),
      shift = shifts.find(isActive);
    if (!position || !shift) return;
    const timing = timingFor(shift);
    openDraft(null, {
      coverage_template_id: template.id,
      shift_position_id: position.id,
      shift_template_id: shift.id,
      display_label: null,
      sort_order: 10,
      required_count: 1,
      actual_start_day_offset: timing.start,
      actual_end_day_offset: timing.end,
      active_status: "active",
      notes: null,
    });
  }
  const canAdd =
    isActive(template) && positions.some(isActive) && shifts.some(isActive);
  const positionsById = useMemo(
    () => new Map(positions.map((p) => [p.id, p])),
    [positions],
  );
  const shiftsById = useMemo(
    () => new Map(shifts.map((s) => [s.id, s])),
    [shifts],
  );
  const refreshing = items.loading && rows !== null;
  useAnnouncement(!items.error && !rows ? "Loading coverage items…" : null);
  // After a change here the same rows reload. Their controls wait for it, but
  // the table is not inert, which would drop focus from a stepper.
  const waiting = writing || (items.loading && !items.stale);
  // One timer and one mutation for the table. Keep each row's original
  // revision, and attempt the other rows even if one fails.
  const savingCounts = useRef(false);
  const saveCounts = useEffectEvent(async () => {
    savingCounts.current = true;
    const changes = [...pendingCounts.values()];
    await run(
      async () => {
        const failures: string[] = [];
        for (const { row, count } of changes) {
          try {
            readCommandResult(
              await updateCoverageItem(row, {
                ...coverageItemData(row),
                required_count: count,
              }),
            );
          } catch (error) {
            failures.push(errorText(error));
          }
        }
        items.reload();
        if (template.is_default) onItemsSaved();
        if (failures.length) throw new Error(failures.join(" "));
        return { status: "success", data: null };
      },
      {
        success:
          changes.length === 1
            ? `Updated required count to ${changes[0]!.count}.`
            : "Required counts updated.",
      },
    );
    savingCounts.current = false;
    setPendingCounts(new Map());
  });
  useLayoutEffect(() => {
    if (!pendingCounts.size) return;
    const timer = window.setTimeout(() => void saveCounts(), 320);
    return () => window.clearTimeout(timer);
  }, [pendingCounts]);
  function stepRequired(row: CoverageItem, delta: -1 | 1) {
    if (waiting || edits.dirty || savingCounts.current) return;
    const pending = pendingCounts.get(row.id);
    const base = pending?.count ?? row.required_count;
    const next = base + delta;
    if (next < 1 || next > 100) return;
    const counts = new Map(pendingCounts);
    const original = pending?.row ?? row;
    if (next === original.required_count) counts.delete(row.id);
    else counts.set(row.id, { row: original, count: next });
    if (!pendingCounts.size) setFeedback(null);
    setPendingCounts(counts);
  }
  const headingId = `coverage-items-${template.id}`;
  return (
    <section className="section-gap" aria-labelledby={headingId}>
      <header className="section-header">
        <div className="cluster">
          <h3 ref={heading} tabIndex={-1} id={headingId} className="pc-title">
            Coverage items
          </h3>
          {/* Inactive and archived lists hold no active slots to count. */}
          {!items.stale &&
            !items.error &&
            rows &&
            rows.length > 0 &&
            filter !== "inactive" &&
            filter !== "archived" && (
              <span className="tag tag-info">
                {activeHeadcount} {activeHeadcount === 1 ? "slot" : "slots"} /
                day
              </span>
            )}
        </div>
        <div className="cluster">
          <RecordFilterSelect
            label="Item status"
            value={filter}
            disabled={busy}
            onChange={setFilter}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !canAdd}
            title={
              !canAdd ? "Needs an active plan, position, and shift" : undefined
            }
            onClick={add}
          >
            Add coverage item
          </button>
        </div>
      </header>
      {/* Always takes its line, so a result never moves the row under the
          pointer between two presses of a stepper. */}
      <p className="pc-result pc-items-result">
        <SaveStatusPill dirty={false} feedback={feedback} />
      </p>
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        errorsOnly
        onReload={() => {
          setDraft(null);
          setFeedback(null);
          items.reload();
          refreshSources();
        }}
        reloadLabel="Reload and discard edits"
      />
      {items.error ? (
        <LoadError message={items.error} onRetry={items.reload} />
      ) : rows === null ? (
        <p className="status-line">Loading coverage items…</p>
      ) : rows.length === 0 ? (
        <div
          className={`empty${refreshing ? " is-refreshing" : ""}`}
          inert={refreshing}
        >
          <p>No coverage items match this filter.</p>
        </div>
      ) : (
        <div
          className={`table-wrap${refreshing ? " is-refreshing" : ""}`}
          inert={items.stale}
          aria-busy={refreshing}
          tabIndex={0}
          role="region"
          aria-label="Coverage items"
        >
          <table
            className="data-table pc-items-table"
            aria-label={`${planLabels.get(template.id)}, ${dayLabels[template.day_type]}`}
          >
            <thead>
              <tr>
                <th scope="col">Position</th>
                <th scope="col">Shift</th>
                <th scope="col" className="num">
                  Required
                </th>
                <th scope="col">When</th>
                <th scope="col" className="num">
                  Sort
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const position = positionsById.get(row.shift_position_id),
                  shift = shiftsById.get(row.shift_template_id);
                const shownCount =
                  pendingCounts.get(row.id)?.count ?? row.required_count;
                const itemLabel = withShiftDay(
                  `${position?.optionLabel ?? "position"} · ${shift?.optionLabel ?? "shift"}`,
                  row.actual_start_day_offset,
                );
                return (
                  <tr key={row.id}>
                    <td>
                      {position ? (
                        <span
                          className="display pc-position"
                          title={position.optionLabel}
                        >
                          {position.columnLabel}
                        </span>
                      ) : (
                        "Position unavailable"
                      )}
                      {row.display_label && (
                        <span className="field-help">{row.display_label}</span>
                      )}
                    </td>
                    <td>
                      {shift ? (
                        <span className="pc-shift">
                          <span
                            className="swatch"
                            style={swatchStyle(shift.color_hex)}
                            aria-hidden="true"
                          />
                          <span title={shift.optionLabel}>
                            {shift.columnLabel}
                          </span>
                        </span>
                      ) : (
                        "Shift unavailable"
                      )}
                    </td>
                    <td className="num">
                      {!row.archived_at && isActive(row) ? (
                        <span className="pc-stepper">
                          <button
                            type="button"
                            className="btn btn-sm pc-step-btn"
                            // Stays focusable while it waits and at the limit,
                            // so focus is not lost between presses.
                            aria-disabled={
                              waiting || edits.dirty || shownCount <= 1
                            }
                            aria-label={`Decrease required count for ${itemLabel}`}
                            onClick={() => stepRequired(row, -1)}
                          >
                            −
                          </button>
                          <span className="display pc-required">
                            {shownCount}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm pc-step-btn"
                            aria-disabled={
                              waiting || edits.dirty || shownCount >= 100
                            }
                            aria-label={`Increase required count for ${itemLabel}`}
                            onClick={() => stepRequired(row, 1)}
                          >
                            +
                          </button>
                        </span>
                      ) : (
                        <span className="display pc-required">
                          {row.required_count}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="display">
                        {actualPreview(template.day_type, row, shift)}
                      </span>
                    </td>
                    <td className="num">
                      <span className="display">{row.sort_order}</span>
                    </td>
                    <td>
                      {isActive(row) ? (
                        "Active"
                      ) : (
                        <RecordStatusTag record={row} />
                      )}
                    </td>
                    <td className="actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy || waiting}
                        onClick={() => openDraft(row, coverageItemData(row))}
                      >
                        {row.archived_at ? "View" : "Edit"}
                      </button>
                      {!row.archived_at && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={
                            busy ||
                            waiting ||
                            edits.dirty ||
                            row.id === lastRequired
                          }
                          title={
                            row.id === lastRequired
                              ? "A default plan needs at least one active item."
                              : undefined
                          }
                          onClick={() =>
                            setConfirmation({ kind: "archive", row })
                          }
                        >
                          Archive
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {draft && (
        <ModalDialog
          className="dialog"
          aria-label={draft.row ? "Edit coverage item" : "New coverage item"}
          busy={busy}
          onClose={() =>
            edits.change(() => {
              setDraft(null);
              focusHeading();
            })
          }
        >
          <CoverageItemForm
            edits={edits}
            key={epoch}
            template={template}
            planLabels={planLabels}
            positions={positions}
            templates={templates}
            shifts={shifts}
            row={draft.row}
            activeItems={active}
            lastRequired={!!draft.row && draft.row.id === lastRequired}
            initial={draft.data}
            busy={busy}
            onSave={(data) => {
              void save(data);
            }}
            onCancel={() =>
              edits.change(() => {
                setDraft(null);
                focusHeading();
              })
            }
          />
        </ModalDialog>
      )}
      {confirmation && (
        <RecordStatusConfirmation
          kind={confirmation.kind}
          subject="coverage item"
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirmation(null)}
        >
          <p>
            It stops counting toward coverage, and a default plan must keep at
            least one active item.{" "}
            {confirmation.kind === "archive"
              ? "Archiving can’t be undone. Past schedules keep their copy."
              : "You can make it active again later."}
          </p>
        </RecordStatusConfirmation>
      )}
    </section>
  );
}
