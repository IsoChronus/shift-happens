import { useId, type RefObject } from "react";
import { Link } from "react-router";
import { LoadError, RecordNameField, SaveStatusPill } from "../RecordControls";
import { DirtyBar } from "../components/DirtyBar";
import { RecordStatusTag } from "../components/RecordStatusTag";
import { NotesInput, ActiveStatusField } from "../components/RecordFields";
import { useAnnouncement } from "../lib/announce";
import type { Holiday, HolidayData, RotationPreview } from "../lib/holidays";
import type { Feedback } from "../lib/recordFeedback";
import { HolidayDateFields } from "./HolidayDateFields";
import { holidaySets, type HolidayLabel } from "./labels";

export function HolidayForm({
  row,
  labelHoliday,
  data,
  initial,
  dirty,
  year,
  rotation,
  templates,
  selectedPlanLabel,
  planProblem,
  templatesError,
  busy,
  feedback,
  headingRef,
  formRef,
  onChange,
  onRetryTemplates,
  onSave,
  onCancel,
  onArchive,
}: {
  row: Holiday | null;
  labelHoliday: HolidayLabel;
  /** The edited values; the page keeps them. */
  data: HolidayData;
  /** The saved values, or the blank holiday; Discard resets to these. */
  initial: HolidayData;
  dirty: boolean;
  year: number;
  rotation?: RotationPreview | undefined;
  /** Custom coverage a holiday can use, or null until verified. */
  templates: readonly { id: string; label: string }[] | null;
  selectedPlanLabel: string | undefined;
  planProblem: string;
  templatesError: string;
  busy: boolean;
  feedback?: Feedback | null | undefined;
  /** The form's heading, which takes focus after a save. */
  formRef: RefObject<HTMLFormElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onChange: (data: HolidayData) => void;
  onRetryTemplates: () => void;
  onSave: (data: HolidayData) => void;
  onCancel: () => void;
  onArchive: () => void;
}) {
  const archived = row?.archived_at != null;
  const custom = data.coverage_behavior === "custom";
  const problemId = useId();
  const saveDisabled = archived || !!planProblem;
  useAnnouncement(planProblem, "assertive");
  // Keep the selected ID in the control even during a reload or failure.
  const previousTemplate =
    data.custom_coverage_template_id !== null && !selectedPlanLabel;
  return (
    <form
      ref={formRef}
      className="hol-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !saveDisabled) onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>
            {row ? labelHoliday(row) : "New holiday"}
          </h2>
        </div>
        <div className="cluster">
          <SaveStatusPill dirty={dirty} feedback={feedback ?? null} />
          {row?.seed_key && <span className="tag">Built-in</span>}
          {row && <RecordStatusTag record={row} />}
          <button
            type="button"
            className="btn btn-quiet btn-sm"
            disabled={busy}
            onClick={onCancel}
          >
            {row ? "Close" : "Cancel"}
          </button>
        </div>
      </div>
      <DirtyBar
        dirty={dirty}
        busy={busy}
        saveLabel="Save holiday"
        saveDisabled={saveDisabled}
        onDiscard={() => onChange(initial)}
      />
      {archived && (
        <div className="notice notice-info">
          <p>This holiday is archived and can&rsquo;t be edited.</p>
        </div>
      )}
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Holiday</legend>
        <div className="fields">
          <RecordNameField
            value={data.name}
            onChange={(name) => onChange({ ...data, name })}
          />
          <div className="hol-seg-field">
            <span className="hol-seg-label">Holiday set</span>
            <div className="segmented" role="group" aria-label="Holiday set">
              {holidaySets.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  disabled={busy || archived}
                  aria-pressed={data.holiday_set === s.value}
                  onClick={() => onChange({ ...data, holiday_set: s.value })}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <ActiveStatusField
            value={data.active_status}
            onChange={(status) => onChange({ ...data, active_status: status })}
          />
        </div>
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Date</legend>
        <HolidayDateFields
          data={data}
          initial={initial}
          year={year}
          rotation={rotation}
          onChange={onChange}
        />
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Coverage</legend>
        <div className="fields">
          <div className="hol-seg-field">
            <span className="hol-seg-label">Coverage</span>
            <div
              className="segmented"
              role="group"
              aria-label="Holiday coverage"
            >
              {(
                [
                  ["normal", "Normal weekday"],
                  ["custom", "Custom holiday"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  disabled={busy || archived}
                  aria-pressed={data.coverage_behavior === val}
                  onClick={() => {
                    // Pressing the current choice again keeps the chosen
                    // template, and going back to custom restores the saved
                    // one, instead of resetting it to the first one.
                    if (val === data.coverage_behavior) return;
                    onChange({
                      ...data,
                      coverage_behavior: val,
                      custom_coverage_template_id:
                        val === "custom"
                          ? (initial.custom_coverage_template_id ??
                            templates?.[0]?.id ??
                            null)
                          : null,
                    });
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          {custom && (
            <label>
              Custom coverage plan
              <select
                required
                disabled={templates === null}
                aria-describedby={planProblem ? problemId : undefined}
                aria-invalid={!!planProblem && templates !== null}
                value={data.custom_coverage_template_id ?? ""}
                title={selectedPlanLabel}
                onChange={(e) =>
                  onChange({
                    ...data,
                    custom_coverage_template_id: e.target.value || null,
                  })
                }
              >
                <option value="">
                  {templates === null && !templatesError
                    ? "Loading plans…"
                    : "Choose a plan"}
                </option>
                {previousTemplate && (
                  <option
                    value={data.custom_coverage_template_id ?? ""}
                    disabled
                  >
                    {templates !== null
                      ? "Previous plan (no longer available)"
                      : templatesError
                        ? "Selected plan (couldn’t verify)"
                        : "Checking selected plan…"}
                  </option>
                )}
                {templates?.map((t) => (
                  <option key={t.id} value={t.id} title={t.label}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {custom && templatesError && (
          <LoadError message={templatesError} onRetry={onRetryTemplates} />
        )}
        {planProblem && (
          <p className="field-error" id={problemId}>
            {planProblem}
          </p>
        )}
        {custom && templates?.length === 0 && (
          <p className="field-help">
            No active holiday plan has shifts. Add one under{" "}
            <Link to="/positions-coverage?plans=holiday">
              Coverage plans and holidays
            </Link>
            .
          </p>
        )}
        {custom &&
          previousTemplate &&
          templates &&
          !planProblem &&
          !archived && (
            <p className="field-help">
              Choose a current plan before making this holiday active.
            </p>
          )}
      </fieldset>
      <fieldset className="form-section" disabled={busy || archived}>
        <legend>Notes</legend>
        <NotesInput
          value={data.notes}
          onChange={(text) => onChange({ ...data, notes: text || null })}
        />
      </fieldset>
      <div className="form-actions">
        {!archived && (
          <button
            className="btn btn-primary"
            type="submit"
            disabled={busy || saveDisabled || (row !== null && !dirty)}
          >
            {busy ? "Saving…" : "Save holiday"}
          </button>
        )}
        {row && !archived && (
          <>
            <span className="spacer" />
            <button
              className="btn btn-danger"
              type="button"
              disabled={busy}
              onClick={onArchive}
            >
              Archive holiday
            </button>
          </>
        )}
      </div>
    </form>
  );
}
