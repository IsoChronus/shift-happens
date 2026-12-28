import { useId, useMemo, useState } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useDialogDraft, useWriteGuard } from "../hooks/useWindowDraft";
import {
  createEmployee,
  getEmploymentDefaults,
  listEmployees,
  type Employee,
  type EmployeeData,
  type EmploymentType,
} from "../lib/employees";
import { staffNameKey } from "../lib/staffLabels";
import {
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { Choices } from "./FactEditors";
import { blankEmployee, employeeError } from "./personRules";
import { hoursSentence, typeChoices } from "./sentences";

/** The dialog opens after React has rendered, so it needs the attribute. */
const focusOnOpen = (input: HTMLInputElement | null) =>
  input?.setAttribute("autofocus", "");

/** Only what a new person needs. Their sheet has the rest. */
export function AddPersonDialog({
  directory,
  onClose,
  onAdded,
}: {
  /** Wait for a pending read. Only a failed read needs a separate lookup. */
  directory: readonly Employee[] | undefined | null;
  onClose: () => void;
  onAdded: (employee: Employee) => void;
}) {
  const titleId = useId();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  /** Tracks whether the user explicitly edited the display name field. */
  const [displayValue, setDisplayValue] = useState("");
  const [displayEdited, setDisplayEdited] = useState(false);
  const [type, setType] = useState<EmploymentType>(
    blankEmployee.employment_type,
  );
  const [days, setDays] = useState(blankEmployee.can_work_day_shift);
  const [evenings, setEvenings] = useState(
    blankEmployee.can_work_evening_shift,
  );
  const [nights, setNights] = useState(blankEmployee.can_work_night_shift);
  const [weekdays, setWeekdays] = useState(blankEmployee.can_work_weekdays);
  const [weekends, setWeekends] = useState(blankEmployee.can_work_weekends);
  const [weekdaysEdited, setWeekdaysEdited] = useState(false);
  const defaults = useCommandQuery(type, () => getEmploymentDefaults(type));
  // Inactive and archived people too: their names are on earlier schedules.
  const fallback = useCommandQuery(directory === null ? "all" : null, () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  const people = directory ?? fallback.currentData;
  const { busy, feedback, setFeedback, run } = useRecordMutation();

  const autoDisplay = `${first.trim()} ${last.trim()}`.trim();
  const display = displayEdited ? displayValue : autoDisplay;
  const dirty =
    !!(first.trim() || last.trim() || (displayEdited && displayValue.trim())) ||
    type !== blankEmployee.employment_type ||
    days !== blankEmployee.can_work_day_shift ||
    evenings !== blankEmployee.can_work_evening_shift ||
    nights !== blankEmployee.can_work_night_shift ||
    weekdays !== (type !== "prn") ||
    weekends !== blankEmployee.can_work_weekends;
  const subject = display || "a new person";
  useWriteGuard(busy, subject, feedback?.failed);
  const { requestClose, confirmation } = useDialogDraft(
    dirty && !busy,
    subject,
    onClose,
  );
  const usual = defaults.currentData;
  const data: EmployeeData | null = usual && {
    ...blankEmployee,
    ...usual,
    first_name: first,
    last_name: last,
    display_name: display,
    employment_type: type,
    can_work_day_shift: days,
    can_work_evening_shift: evenings,
    can_work_night_shift: nights,
    can_work_weekdays: weekdays,
    can_work_weekends: weekends,
  };
  const names = useMemo(() => {
    const current = new Map<string, boolean>();
    for (const person of people ?? []) {
      const key = staffNameKey(person.display_name);
      current.set(
        key,
        person.archived_at === null || current.get(key) === true,
      );
    }
    return current;
  }, [people]);
  const taken = names.get(staffNameKey(display));
  const takenBy = taken ? "Someone" : "An archived person";

  function save() {
    if (busy || !data) return;
    const problem = employeeError(data);
    if (problem) {
      setFeedback({ message: problem, stale: false, failed: true });
      return;
    }
    void run(() => createEmployee(data), {
      success: null,
      onSuccess: onAdded,
    });
  }

  return (
    <ModalDialog
      aria-labelledby={titleId}
      busy={busy}
      onClose={requestClose}
      className="dialog people-add"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h2 id={titleId}>Add a person</h2>
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          onReload={() => setFeedback(null)}
          reloadLabel="Close"
        />
        <fieldset
          className="person-fields person-names-grid"
          disabled={busy}
          aria-label="Name"
        >
          <label>
            First name
            <input
              ref={focusOnOpen}
              required
              maxLength={240}
              value={first}
              onChange={(event) => setFirst(event.target.value)}
            />
          </label>
          <label>
            Last name
            <input
              required
              maxLength={240}
              value={last}
              onChange={(event) => setLast(event.target.value)}
            />
          </label>
          <label className="span-all">
            Name on schedules
            <input
              required
              maxLength={240}
              value={display}
              placeholder={autoDisplay || "Shown on schedule"}
              onChange={(event) => {
                setDisplayEdited(true);
                setDisplayValue(event.target.value);
              }}
            />
          </label>
        </fieldset>
        {taken !== undefined && (
          <p className="field-help" role="status">
            {takenBy} already has this name. A middle initial or a nickname
            tells them apart on printed schedules.
          </p>
        )}
        <Choices
          label="Type"
          options={typeChoices}
          value={type}
          disabled={busy}
          onChoose={(nextType) => {
            setType(nextType);
            if (!weekdaysEdited) setWeekdays(nextType !== "prn");
          }}
        />
        {defaults.error ? (
          <LoadError message={defaults.error} onRetry={defaults.reload} />
        ) : (
          <p className="field-help">
            {data ? `${hoursSentence(data)}.` : "Loading the usual hours…"} You
            can adjust this on their sheet.
          </p>
        )}
        <fieldset className="person-checks" disabled={busy}>
          <legend>Can work</legend>
          <div className="person-cap-groups">
            <div
              className="pill-row person-cap-pills"
              role="group"
              aria-label="Shifts"
            >
              {(
                [
                  ["Days", days, setDays],
                  ["Evenings", evenings, setEvenings],
                  ["Nights", nights, setNights],
                ] as const
              ).map(([label, pressed, toggle]) => (
                <button
                  key={label}
                  type="button"
                  className="pill"
                  disabled={busy}
                  aria-pressed={pressed}
                  onClick={() => toggle(!pressed)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div
              className="pill-row person-cap-pills"
              role="group"
              aria-label="Days"
            >
              <button
                type="button"
                className="pill"
                disabled={busy}
                aria-pressed={weekdays}
                onClick={() => {
                  setWeekdaysEdited(true);
                  setWeekdays(!weekdays);
                }}
              >
                Weekdays
              </button>
              <button
                type="button"
                className="pill"
                disabled={busy}
                aria-pressed={weekends}
                onClick={() => setWeekends(!weekends)}
              >
                Weekends
              </button>
            </div>
          </div>
        </fieldset>
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            aria-disabled={busy || undefined}
            onClick={() => !busy && requestClose()}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            aria-disabled={busy || !data || undefined}
          >
            {busy ? "Adding…" : "Add person"}
          </button>
        </div>
      </form>
      {confirmation && <DirtySwitchDialog {...confirmation} />}
    </ModalDialog>
  );
}
