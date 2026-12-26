import { isActive, statusSuffix, type RecordStatus } from "../lib/records";
import {
  StatusAndNotesFields,
  DisplayLabelField,
} from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useId } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { useAnnouncement } from "../lib/announce";
import { formatHours } from "../lib/duration";
import {
  actualPreview,
  dayLabels,
  isOvernightShift,
  type CoverageItem,
  type CoverageItemData,
  type CoverageTemplate,
} from "../lib/positionsCoverage";
import { previewShiftTime } from "../lib/shiftTime";
import { timingFor, timings } from "./timings";
import type { CoveragePosition, CoverageShift } from "./weeklyNeeds";

// The template, position and shift lists keep the saved and the chosen
// record, marked once no longer active, so each always shows what Save
// sends.
function listed<T extends RecordStatus & { id: string }>(
  rows: readonly T[],
  saved: string,
  chosen: string,
) {
  return rows.filter(
    (row) => row.id === saved || row.id === chosen || isActive(row),
  );
}

export function CoverageItemForm({
  template,
  planLabels,
  positions,
  templates,
  shifts,
  row,
  activeItems,
  lastRequired,
  edits,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  /** The template whose items are being edited. */
  template: CoverageTemplate;
  planLabels: ReadonlyMap<string, string>;
  positions: readonly CoveragePosition[];
  templates: readonly CoverageTemplate[];
  shifts: readonly CoverageShift[];
  row: CoverageItem | null;
  activeItems: readonly CoverageItem[] | null;
  lastRequired: boolean;
  edits: DraftSwitch;
  initial: CoverageItemData;
  busy: boolean;
  onSave: (data: CoverageItemData) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  const templateHelp = useId();
  const problemId = useId();
  const archived = row !== null && row.archived_at !== null;
  const chosenTemplate = templates.find(
    (t) => t.id === data.coverage_template_id,
  );
  const planOption = (t: CoverageTemplate) =>
    `${planLabels.get(t.id)}, ${dayLabels[t.day_type]}${statusSuffix(t)}`;
  const position = positions.find((p) => p.id === data.shift_position_id);
  const shift = shifts.find((s) => s.id === data.shift_template_id);
  const timingValue = `${data.actual_start_day_offset},${data.actual_end_day_offset}`;
  const validTiming = (t: (typeof timings)[number]) =>
    !shift || isOvernightShift(shift) === (t.start !== t.end);
  function saveProblem() {
    const samePlan = data.coverage_template_id === template.id;
    if (lastRequired && (!samePlan || data.active_status === "inactive"))
      return "Add another active item before moving or deactivating the last item in a default plan.";
    if (data.active_status === "inactive") return "";
    if (!chosenTemplate || !isActive(chosenTemplate))
      return "Move this item to an active plan or reactivate its plan first.";
    if (!position || !isActive(position)) return "Choose an active position.";
    if (!shift || !isActive(shift)) return "Choose an active shift.";
    if (!timings.some((t) => t.value === timingValue && validTiming(t)))
      return "Choose a timing that matches this shift.";
    if (
      samePlan &&
      activeItems?.some(
        (item) =>
          item.id !== row?.id &&
          item.shift_position_id === position.id &&
          item.shift_template_id === shift.id &&
          item.actual_start_day_offset === data.actual_start_day_offset &&
          item.actual_end_day_offset === data.actual_end_day_offset,
      )
    )
      return "An active item already uses this position, shift and timing. Edit its required staff count to add people.";
    return "";
  }
  const problem = archived ? "" : saveProblem();
  const cannotSave = busy || archived || !activeItems || !!problem;
  useAnnouncement(problem);
  // A cleared field is not a number: + starts it at 1 and − waits.
  const canDecrease = data.required_count > 1;
  const canIncrease = !(data.required_count >= 100);
  const shiftPreview = shift
    ? previewShiftTime(shift.start_time, shift.end_time)
    : null;
  const intervalSummary = shift
    ? `Works ${actualPreview(chosenTemplate?.day_type ?? template.day_type, data, shift)}${shiftPreview?.ok ? ` · ${formatHours(shiftPreview.value.elapsed_minutes)} elapsed (${formatHours(shiftPreview.value.paid_minutes)} paid)` : ""}`
    : "";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!cannotSave) onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h3 className="pc-title">
            {archived
              ? "Coverage item"
              : row
                ? "Edit coverage item"
                : "New coverage item"}
            {row && <RecordStatusTag record={row} />}
          </h3>
        </div>
      </div>
      <fieldset className="emp-plain-fieldset" disabled={busy || archived}>
        <div className="fields">
          <label>
            Position
            <select
              required
              value={data.shift_position_id}
              title={position?.optionLabel}
              onChange={(e) =>
                setData((d) => ({ ...d, shift_position_id: e.target.value }))
              }
            >
              {listed(
                positions,
                initial.shift_position_id,
                data.shift_position_id,
              ).map((p) => (
                <option key={p.id} value={p.id} title={p.optionLabel}>
                  {p.optionLabel}
                </option>
              ))}
            </select>
          </label>
          <label>
            Shift
            <select
              required
              value={data.shift_template_id}
              title={shift?.optionLabel}
              onChange={(e) => {
                const next = shifts.find((s) => s.id === e.target.value);
                if (!next) return;
                setData((d) => {
                  const timing = timingFor(next, d.actual_start_day_offset);
                  return {
                    ...d,
                    shift_template_id: next.id,
                    actual_start_day_offset: timing.start,
                    actual_end_day_offset: timing.end,
                  };
                });
              }}
            >
              {listed(
                shifts,
                initial.shift_template_id,
                data.shift_template_id,
              ).map((s) => (
                <option key={s.id} value={s.id} title={s.optionLabel}>
                  {s.optionLabel}
                </option>
              ))}
            </select>
          </label>
          <label>
            Timing
            <select
              value={timingValue}
              onChange={(e) => {
                const timing = timings.find((t) => t.value === e.target.value);
                if (timing)
                  setData((d) => ({
                    ...d,
                    actual_start_day_offset: timing.start,
                    actual_end_day_offset: timing.end,
                  }));
              }}
            >
              {timings.map((t) => {
                const valid = validTiming(t);
                if (!valid && t.value !== timingValue) return null;
                return (
                  <option key={t.value} value={t.value} disabled={!valid}>
                    {t.label}
                    {!valid && " (incompatible with shift)"}
                  </option>
                );
              })}
            </select>
          </label>
          <div className="field-group">
            <span className="field-label">Required staff</span>
            <div className="pc-stepper-input">
              <button
                type="button"
                className="btn btn-sm pc-step-btn"
                disabled={busy || archived}
                // Stays focusable at the limit, so focus is not lost there.
                aria-disabled={busy || archived || !canDecrease}
                aria-label="Decrease required staff"
                onClick={() => {
                  if (canDecrease)
                    setData((d) => ({
                      ...d,
                      required_count: Math.max(1, d.required_count - 1),
                    }));
                }}
              >
                −
              </button>
              <input
                type="number"
                aria-label="Required staff"
                required
                min="1"
                max="100"
                step="1"
                value={
                  Number.isFinite(data.required_count)
                    ? data.required_count
                    : ""
                }
                onChange={(e) =>
                  setData((d) => ({
                    ...d,
                    required_count: e.target.valueAsNumber,
                  }))
                }
              />
              <button
                type="button"
                className="btn btn-sm pc-step-btn"
                disabled={busy || archived}
                aria-disabled={busy || archived || !canIncrease}
                aria-label="Increase required staff"
                onClick={() => {
                  if (canIncrease)
                    setData((d) => ({
                      ...d,
                      required_count: Math.min(
                        100,
                        (Number.isFinite(d.required_count)
                          ? d.required_count
                          : 0) + 1,
                      ),
                    }));
                }}
              >
                +
              </button>
            </div>
          </div>
        </div>

        {intervalSummary && (
          <p className="panel-quiet pc-sync-preview display">
            {intervalSummary}
          </p>
        )}

        <div className="fields rule-top">
          <DisplayLabelField
            value={data.display_label}
            onChange={(label) =>
              setData((d) => ({ ...d, display_label: label }))
            }
          />
          <StatusAndNotesFields
            value={data}
            onChange={(patch) =>
              setData((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>

        {row && (
          <details className="pc-item-move">
            <summary>Move to a different plan</summary>
            <div className="pc-item-move-body">
              <label>
                Plan
                <select
                  required
                  aria-describedby={templateHelp}
                  value={data.coverage_template_id}
                  title={chosenTemplate && planOption(chosenTemplate)}
                  onChange={(e) =>
                    setData((d) => ({
                      ...d,
                      coverage_template_id: e.target.value,
                    }))
                  }
                >
                  {listed(
                    templates,
                    initial.coverage_template_id,
                    data.coverage_template_id,
                  ).map((t) => (
                    <option key={t.id} value={t.id} title={planOption(t)}>
                      {planOption(t)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="field-help" id={templateHelp}>
                Moving an item can&rsquo;t leave a default template empty.
              </p>
            </div>
          </details>
        )}
      </fieldset>
      {problem && (
        <p id={problemId} className="notice notice-warn">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={onCancel}
        >
          {archived ? "Close" : "Cancel"}
        </button>
        {!archived && (
          <button
            type="submit"
            className="btn btn-primary"
            disabled={cannotSave}
            aria-describedby={problem ? problemId : undefined}
          >
            {busy ? "Saving…" : "Save coverage item"}
          </button>
        )}
      </div>
    </form>
  );
}
