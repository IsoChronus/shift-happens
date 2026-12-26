import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Confirmation } from "../RecordControls";
import { guardWrite } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { readCommandResult } from "../lib/ipc";
import {
  displayFriendlyDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";
import { updateRosterPublication, type Schedule } from "../lib/schedules";
import {
  ownName,
  periodLabelWithYear,
  periodOf,
  planLabel,
} from "../year/yearPlan";

function leadTime(start: string, published: string | null) {
  const a = parseLocalDate(start),
    b = parseLocalDate(published ?? "");
  if (!a.ok || !b.ok) return "Not recorded";
  const days = localDateOrdinal(a.value) - localDateOrdinal(b.value);
  return days === 0
    ? "Start day"
    : Math.abs(days) +
        " " +
        (Math.abs(days) === 1 ? "day" : "days") +
        (days > 0 ? " before start" : " after start");
}

export function Publication({
  plan,
  detail,
  initial,
  today,
  onSaved,
  onBusy,
  onDirty,
}: {
  plan: Schedule;
  detail: string | undefined;
  initial: string | null;
  today: string;
  onSaved: (date: string | null, previous: string | null) => void;
  onBusy: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const defaultDraft = (value: string | null) =>
    value ?? (plan.archived_at ? "" : today);
  const [syncedInitial, setSyncedInitial] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => defaultDraft(initial));
  const [userEdited, setUserEdited] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const [dateTouched, setDateTouched] = useState(false);

  if (initial !== syncedInitial) {
    setSyncedInitial(initial);
    setSaved(initial);
    if (!userEdited) {
      setDraft(defaultDraft(initial));
      setIncomplete(false);
    }
  }
  const clearDirtyOnUnmount = useEffectEvent(() => onDirty(false));
  useEffect(() => () => clearDirtyOnUnmount(), []);

  const period = periodLabelWithYear(periodOf(plan));
  const name = ownName(plan);
  const subtitle = [name && period, plan.archived_at && "Archived", detail]
    .filter(Boolean)
    .join(" · ");
  const label = planLabel(plan) + (detail ? " · " + detail : "");
  const dirty = incomplete || draft !== (saved ?? "");
  const invalid = incomplete || (draft !== "" && !parseLocalDate(draft).ok);
  const clearing = !invalid && !draft && !!saved;
  const disabled = busy || !dirty || invalid || draft > today;
  const dateError = invalid
    ? "Enter a complete date or clear all the date fields."
    : draft > today && !plan.archived_at
      ? "Choose today or an earlier publication date."
      : "";
  // Shown while typing, read once the field has been left or submitted.
  useAnnouncement(dateTouched ? dateError : "");
  useAnnouncement(error || null, "assertive");
  function editDate(value: string, partial = false) {
    setUserEdited(true);
    setIncomplete(partial);
    setDraft(value);
    onDirty(partial || value !== (saved ?? ""));
    setError("");
  }
  // A partially filled native date has the same value as an empty one.
  function editInput(input: HTMLInputElement) {
    editDate(input.value, input.validity.badInput);
  }
  async function save() {
    if (disabled || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      const value = readCommandResult(
        await guardWrite("publication date", () =>
          updateRosterPublication(plan, saved, draft || null),
        ),
      );
      setSaved(value);
      setUserEdited(false);
      onDirty(false);
      onSaved(value, saved);
    } catch (e) {
      setError(errorText(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <form
      className="publication-row"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) {
          if (dateError) setDateTouched(true);
          return;
        }
        if (clearing) setConfirmClear(true);
        else void save();
      }}
    >
      <div>
        <strong>{name ?? period}</strong>
        {subtitle && <div className="fine-print">{subtitle}</div>}
      </div>
      {plan.archived_at ? (
        <span>{saved ? displayFriendlyDate(saved) : "—"}</span>
      ) : (
        <div className="cluster">
          <input
            aria-label={"Publication date for " + label}
            type="date"
            max={today}
            min="0001-01-01"
            value={draft}
            aria-invalid={dateError ? true : undefined}
            onChange={(e) => editInput(e.currentTarget)}
            onBlur={() => setDateTouched(true)}
            onKeyUp={(e) => {
              // Erasing the final segment can change validity without
              // changing the empty string exposed by the date control.
              if (e.currentTarget.validity.badInput !== incomplete)
                editInput(e.currentTarget);
            }}
            readOnly={busy}
          />
          {/* Not disabled: each of these stops applying once it is used, and
              a disabled button would drop keyboard focus. */}
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-disabled={busy || draft === today}
            onClick={() => {
              if (!busy && draft !== today) editDate(today);
            }}
          >
            Today
          </button>
          <button className="btn btn-sm btn-primary" aria-disabled={disabled}>
            {busy
              ? "Saving…"
              : clearing
                ? "Clear publication…"
                : saved
                  ? "Update date"
                  : "Record publication"}
          </button>
        </div>
      )}
      <span
        className={
          dateError
            ? "tag tag-danger"
            : clearing
              ? "tag tag-warn"
              : draft && !invalid
                ? "tag tag-ok"
                : "tag"
        }
      >
        {dateError
          ? "Invalid date"
          : clearing
            ? "Will clear"
            : leadTime(plan.start_date, !invalid && draft ? draft : saved)}
      </span>
      {dateError && <p className="notice notice-error">{dateError}</p>}
      {clearing && (
        <p className="notice notice-warn">
          Clearing this publication also removes its saved staff comparison.
        </p>
      )}
      {confirmClear && (
        <Confirmation
          title="Clear publication?"
          confirmLabel="Clear publication"
          danger
          busy={busy}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            setConfirmClear(false);
            void save();
          }}
        >
          <p>
            This removes the publication date (
            {saved ? displayFriendlyDate(saved) : "—"}) and the saved staff
            comparison for {label}. The schedule itself will be kept.
          </p>
        </Confirmation>
      )}
      {error && <p className="notice notice-error">{error}</p>}
    </form>
  );
}
