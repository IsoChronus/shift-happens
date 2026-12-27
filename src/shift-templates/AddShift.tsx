import { useId, useState } from "react";
import { DisplayLabelField, TimeInput } from "../components/RecordFields";
import { ModalDialog } from "../components/ModalDialog";
import {
  DirtySwitchDialog,
  RecordFeedback,
  RecordNameField,
} from "../RecordControls";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useDialogDraft, useWriteGuard } from "../hooks/useWindowDraft";
import type { TimeOfDay } from "../lib/employees";
import {
  createShiftTemplate,
  type ShiftTemplate,
  type ShiftTemplateData,
} from "../lib/shiftTemplates";
import { TimeOfDayChoice } from "./TimeOfDayChoice";
import { guessTimeOfDay } from "./shiftDraft";
import { breakRule, paidText, usePaidTime } from "./usePaidTime";

const blank = {
  name: "",
  display_label: null as string | null,
  start_time: "0900",
  end_time: "1730",
  /** Null follows the times. */
  time_of_day: null as TimeOfDay | null,
};

/** The few things a new shift needs. The rest is under More once it exists. */
export function AddShift({
  onAdded,
  onClose,
}: {
  onAdded: (row: ShiftTemplate) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const [data, setData] = useState(blank);
  const { busy, feedback, run } = useRecordMutation();
  const paid = usePaidTime(data);
  const timeOfDay = data.time_of_day ?? guessTimeOfDay(data);
  const subject = data.name.trim() || "this new shift";
  useWriteGuard(busy, subject, feedback?.failed);
  const { requestClose, confirmation } = useDialogDraft(
    !busy && JSON.stringify(data) !== JSON.stringify(blank),
    subject,
    onClose,
  );
  const change = (patch: Partial<typeof blank>) =>
    setData((d) => ({ ...d, ...patch }));
  function add() {
    const shift: ShiftTemplateData = {
      ...data,
      time_of_day: timeOfDay,
      is_night_shift: timeOfDay === "night",
      requires_recovery_after_shift: false,
      color_hex: null,
      active_status: "active",
      notes: null,
    };
    void run(() => createShiftTemplate(shift), {
      success: null,
      onSuccess: onAdded,
    });
  }
  return (
    <>
      <ModalDialog aria-labelledby={titleId} busy={busy} onClose={requestClose}>
        <h2 id={titleId}>Add a shift</h2>
        <form
          className="shift-add"
          onSubmit={(event) => {
            event.preventDefault();
            if (paid && !busy) add();
          }}
        >
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            errorsOnly
            onReload={onClose}
          />
          <fieldset disabled={busy} aria-label="Shift details">
            <RecordNameField
              autoFocus
              value={data.name}
              onChange={(name) => change({ name })}
            />
            <DisplayLabelField
              value={data.display_label}
              onChange={(display_label) => change({ display_label })}
            />
            <div className="fields-2">
              <TimeInput
                label="Start time"
                value={data.start_time}
                onChange={(time) => change({ start_time: time ?? "" })}
              />
              <TimeInput
                label="End time"
                value={data.end_time}
                start={data.start_time}
                onChange={(time) => change({ end_time: time ?? "" })}
              />
            </div>
            <p className="fine-print">
              {paid && <b>{paidText(paid)}. </b>}
              {breakRule}
            </p>
            <div className="field-group">
              <span className="field-label" id={`${titleId}-tod`}>
                Time of day
              </span>
              <TimeOfDayChoice
                value={timeOfDay}
                disabled={busy}
                labelledBy={`${titleId}-tod`}
                onChange={(time_of_day) => change({ time_of_day })}
              />
              <span className="field-help">
                Sets the shift&rsquo;s group and color.
                {timeOfDay === "night" && " It counts as a night shift."}
              </span>
            </div>
          </fieldset>
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={requestClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              aria-disabled={busy || undefined}
            >
              {busy ? "Adding…" : "Add shift"}
            </button>
          </div>
        </form>
      </ModalDialog>
      {confirmation && <DirtySwitchDialog {...confirmation} />}
    </>
  );
}
