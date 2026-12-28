import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { guardWrite } from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { CommandError, readCommandResult } from "../lib/ipc";
import {
  displayFriendlyDate,
  localDateOrdinal,
  parseLocalDate,
} from "../lib/localDate";
import { errorText } from "../lib/recordFeedback";
import {
  needsScheduleReload,
  updateRosterPublication,
  type Schedule,
} from "../lib/schedules";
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
  onReload,
  onBusy,
  onDirty,
}: {
  plan: Schedule;
  detail: string | undefined;
  initial: string | null;
  today: string;
  onSaved: (date: string | null, previous: string | null) => void;
  onReload?: (() => void) | undefined;
  onBusy: (busy: boolean) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const errorId = useId();
  const defaultDraft = (value: string | null) =>
    value ?? (plan.archived_at ? "" : today);
  const syncKey = `${plan.id}:${plan.revision}:${initial ?? ""}`;
  const [syncedKey, setSyncedKey] = useState(syncKey);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => defaultDraft(initial));
  const [editing, setEditing] = useState(false);
  const [userEdited, setUserEdited] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const [errorOutdated, setErrorOutdated] = useState(false);
  const [dateTouched, setDateTouched] = useState(false);

  if (syncKey !== syncedKey) {
    setSyncedKey(syncKey);
    setSaved(initial);
    setConfirmClear(false);
    setErrorOutdated(false);
    if (!userEdited) {
      setDraft(defaultDraft(initial));
      setIncomplete(false);
      setEditing(false);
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
  const hasSavedDate = Boolean(saved);
  const invalid = incomplete || (draft !== "" && !parseLocalDate(draft).ok);
  const empty = !incomplete && draft === "";
  const disabled =
    busy ||
    errorOutdated ||
    invalid ||
    empty ||
    draft > today ||
    (hasSavedDate && draft === saved);
  const dateError = invalid
    ? "Enter a complete date."
    : draft > today && !plan.archived_at
      ? "Choose today or an earlier publication date."
      : "";
  useAnnouncement(dateTouched ? dateError : "");
  useAnnouncement(error || null, "assertive");

  function editDate(value: string, partial = false) {
    setConfirmClear(false);
    setUserEdited(true);
    setIncomplete(partial);
    setDraft(value);
    onDirty(partial || value !== (saved ?? ""));
    if (!errorOutdated) setError("");
  }
  function editInput(input: HTMLInputElement) {
    editDate(input.value, input.validity.badInput);
  }
  function cancelEdit() {
    setConfirmClear(false);
    setEditing(false);
    setUserEdited(false);
    setIncomplete(false);
    setDraft(defaultDraft(saved));
    setDateTouched(false);
    if (!errorOutdated) setError("");
    onDirty(false);
  }
  async function save(explicitValue?: string | null) {
    const nextValue =
      explicitValue !== undefined ? explicitValue : draft || null;
    if (
      errorOutdated ||
      (explicitValue === undefined && disabled) ||
      inFlight.current
    )
      return;
    setConfirmClear(false);
    inFlight.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    setErrorOutdated(false);
    try {
      const value = readCommandResult(
        await guardWrite("publication date", () =>
          updateRosterPublication(plan, saved, nextValue),
        ),
      );
      setSaved(value);
      setDraft(defaultDraft(value));
      setIncomplete(false);
      setUserEdited(false);
      setEditing(false);
      setDateTouched(false);
      onDirty(false);
      onSaved(value, saved);
    } catch (e) {
      setError(errorText(e));
      setErrorOutdated(
        e instanceof CommandError && needsScheduleReload(e.code),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusy(false);
    }
  }

  const readOnlyPublished = hasSavedDate && !editing && !plan.archived_at;
  const prospectiveLead =
    !dateError && draft && !invalid ? leadTime(plan.start_date, draft) : null;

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
        void save();
      }}
    >
      <div>
        <strong>{name ?? period}</strong>
        {subtitle && <div className="fine-print">{subtitle}</div>}
      </div>

      {plan.archived_at ? (
        saved ? (
          <span>{displayFriendlyDate(saved)}</span>
        ) : (
          <span className="muted">Not recorded</span>
        )
      ) : readOnlyPublished ? (
        <div className="cluster">
          <span className="publication-recorded">
            Published <strong>{displayFriendlyDate(saved!)}</strong>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy || errorOutdated}
            onClick={() => {
              setConfirmClear(false);
              setDraft(saved ?? today);
              setEditing(true);
            }}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy || errorOutdated}
            onClick={() => setConfirmClear(true)}
          >
            Clear…
          </button>
        </div>
      ) : (
        <div className="cluster">
          <input
            aria-label={"Publication date for " + label}
            type="date"
            max={today}
            min="0001-01-01"
            value={draft}
            aria-invalid={dateError ? true : undefined}
            aria-describedby={dateError || error ? errorId : undefined}
            disabled={busy}
            onChange={(e) => editInput(e.currentTarget)}
            onBlur={() => setDateTouched(true)}
            onKeyUp={(e) => {
              if (e.currentTarget.validity.badInput !== incomplete)
                editInput(e.currentTarget);
            }}
          />
          <button
            type="submit"
            className={`btn btn-sm${hasSavedDate ? " btn-primary" : ""}`}
            aria-disabled={disabled}
          >
            {busy ? "Saving…" : hasSavedDate ? "Save" : "Record"}
          </button>
          {editing && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={busy}
              onClick={cancelEdit}
            >
              Cancel
            </button>
          )}
        </div>
      )}

      {!(plan.archived_at && !saved) && (
        <span
          className={
            dateError
              ? "tag tag-danger"
              : readOnlyPublished || (plan.archived_at && saved)
                ? "tag tag-ok"
                : "tag"
          }
        >
          {dateError
            ? "Invalid date"
            : readOnlyPublished || (plan.archived_at && saved)
              ? leadTime(plan.start_date, saved)
              : prospectiveLead
                ? prospectiveLead
                : "Not recorded"}
        </span>
      )}

      {dateError && (
        <p id={errorId} className="notice notice-error">
          {dateError}
        </p>
      )}
      {confirmClear && !errorOutdated && readOnlyPublished && hasSavedDate && (
        <div className="notice notice-warn" role="status">
          <p>
            Clear publication date ({saved ? displayFriendlyDate(saved) : "—"})
            and its saved staff comparison for {label}? The schedule itself
            stays intact.
          </p>
          <div className="cluster">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => setConfirmClear(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={() => {
                setConfirmClear(false);
                void save(null);
              }}
            >
              {busy ? "Clearing…" : "Clear publication"}
            </button>
          </div>
        </div>
      )}
      {error && (
        <div
          id={dateError ? undefined : errorId}
          className="notice notice-error"
        >
          <p>{error}</p>
          {errorOutdated && onReload && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={onReload}
            >
              Reload schedule
            </button>
          )}
        </div>
      )}
    </form>
  );
}
