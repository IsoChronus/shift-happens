import { RecordNameField } from "../RecordControls";
import { StatusAndNotesFields } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { type ReactNode, type RefObject } from "react";
import {
  dayLabels,
  dayTypes,
  type CoverageTemplate,
  type CoverageTemplateData,
} from "../lib/positionsCoverage";

export function CoverageTemplateForm({
  row,
  hasActiveItems,
  edits,
  initial,
  busy,
  headingRef,
  notice,
  onSave,
  onCancel,
}: {
  row: CoverageTemplate | null;
  hasActiveItems: boolean;
  edits: DraftSwitch;
  initial: CoverageTemplateData;
  busy: boolean;
  /** The form's heading, which takes focus after a failed save. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Why the last save failed. */
  notice: ReactNode;
  onSave: (data: CoverageTemplateData) => void;
  onCancel: () => void;
}) {
  const [data, setData] = useGuardedDraft(initial, edits);
  const cannotDeactivate = hasActiveItems && initial.active_status === "active";
  const blocked = hasActiveItems && data.active_status === "inactive";
  const blankName = !data.name.trim();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !blocked && !blankName) onSave(data);
      }}
    >
      <div className="detail-header">
        <div>
          <h2 ref={headingRef} tabIndex={-1} className="pc-title">
            {row ? "Edit coverage plan" : "New coverage plan"}
          </h2>
          {row?.is_default && (
            <p className="fine-print pc-form-note">
              A default plan keeps its day and stays active until another plan
              replaces it.
            </p>
          )}
          {!row?.is_default && cannotDeactivate && (
            <p className="fine-print pc-form-note">
              Move, deactivate, or archive this plan&rsquo;s active shifts
              before making it inactive.
            </p>
          )}
        </div>
      </div>
      {notice}
      <fieldset disabled={busy} style={{ border: 0, margin: 0, padding: 0 }}>
        <div className="fields">
          <RecordNameField
            value={data.name}
            onChange={(name) => setData((d) => ({ ...d, name }))}
          />
          <label>
            Applies to
            <select
              value={data.day_type}
              disabled={row?.is_default}
              onChange={(e) => {
                const day = dayTypes.find((d) => d === e.target.value);
                if (day) setData((d) => ({ ...d, day_type: day }));
              }}
            >
              {dayTypes.map((day) => (
                <option key={day} value={day}>
                  {dayLabels[day]}
                </option>
              ))}
            </select>
          </label>
          <StatusAndNotesFields
            value={data}
            statusDisabled={!!row?.is_default || cannotDeactivate}
            onChange={(patch) =>
              setData((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>
      </fieldset>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || blocked || blankName}
        >
          {busy ? "Saving…" : "Save plan"}
        </button>
      </div>
    </form>
  );
}
