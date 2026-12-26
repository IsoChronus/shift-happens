import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { DirtyBar } from "../components/DirtyBar";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useLocalToday } from "../hooks/useLocalToday";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { desktopInvoke } from "../lib/ipc";
import { formatHours } from "../lib/duration";
import { positionLabel } from "../lib/board";
import { groupBy } from "../lib/grouping";
import { holidaysPath } from "../lib/holidays";
import type { Position } from "../lib/positionsCoverage";
import { numberSharedLabels, type ShiftTemplate } from "../lib/shiftTemplates";
import { formatShiftWithClock } from "../lib/shiftTime";
import { staffNameKey } from "../lib/staffLabels";
import {
  displayFriendlyDate,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useAnnouncement } from "../lib/announce";
import {
  coveragePositions,
  coverageShifts,
  MAX_NEEDED,
  type CoveragePosition,
  type CoverageShift,
} from "./weeklyNeeds";

interface Day {
  date: string;
  coverage_template_id: string;
  template: string;
  holiday: string | null;
  custom: boolean;
  stale_changes: Record<string, number>;
  saved_dates: string[];
  version: string;
  changes: Record<string, number>;
  lines: {
    id: string;
    created_at: string;
    shift_position_id: string;
    shift_template_id: string;
    shift_revision: number;
    display_label: string | null;
    position: string;
    shift: string;
    start_time: string;
    end_time: string;
    start_offset: number;
    end_offset: number;
    paid_minutes: number;
    base_count: number;
  }[];
}

/** Keep the date's own clocks, offsets and overrides. The source lists can
 * still be refreshing, so an older name must not replace the date's label. */
function displayDay(
  day: Day,
  positions: ReadonlyMap<string, CoveragePosition>,
  shifts: ReadonlyMap<string, CoverageShift>,
  planLabels: ReadonlyMap<string, string>,
) {
  const labels = new Map<string, string>();
  const lines = day.lines.map((line) => {
    const p = positions.get(line.shift_position_id);
    const position = p && positionLabel(p) === line.position ? p : undefined;
    const s = shifts.get(line.shift_template_id);
    const shift = s?.revision === line.shift_revision ? s : undefined;
    const label = formatShiftWithClock(
      line.display_label ?? shift?.columnLabel ?? line.shift,
      line.start_time,
      line.end_time,
    );
    labels.set(line.id, label);
    return {
      ...line,
      position: position?.columnLabel ?? line.position,
      positionTitle: position?.optionLabel ?? line.position,
      positionName: position?.columnTitle ?? line.position,
      shiftTitle:
        shift?.optionLabel ??
        formatShiftWithClock(line.shift, line.start_time, line.end_time),
    };
  });
  // Two item-specific overrides can hide otherwise distinct shift names.
  const groups = groupBy(lines, (line) =>
    JSON.stringify([
      staffNameKey(line.position),
      line.start_offset,
      line.end_offset,
    ]),
  );
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sameLabel = groupBy(group, (line) =>
      staffNameKey(labels.get(line.id)!),
    );
    for (const matches of sameLabel.values()) {
      if (matches.length < 2) continue;
      for (const line of matches)
        if (line.display_label && line.shiftTitle !== labels.get(line.id))
          labels.set(line.id, `${line.display_label} · ${line.shiftTitle}`);
    }
    numberSharedLabels(group, labels);
  }
  return {
    ...day,
    template: planLabels.get(day.coverage_template_id) ?? day.template,
    lines: lines.map((line) => ({ ...line, shift: labels.get(line.id)! })),
  };
}

export function DateCoverage({
  initialDate,
  positions,
  shifts,
  planLabels,
  edits,
  onSavingChange,
}: {
  initialDate: string | null;
  positions: readonly Position[] | null;
  shifts: readonly ShiftTemplate[] | null;
  planLabels: ReadonlyMap<string, string>;
  edits: DraftSwitch;
  onSavingChange: (saving: boolean) => void;
}) {
  const today = useLocalToday();
  const [date, setDate] = useState(
    initialDate && parseLocalDate(initialDate).ok ? initialDate : today,
  );
  const [saveEpoch, setSaveEpoch] = useState(0);
  const [showAllExceptions, setShowAllExceptions] = useState(false);
  const savingRef = useRef(false);
  // A typed date that hasn't been chosen yet. Every key makes a whole date, so
  // an unfinished year waits here, and with unsaved counts every typed date
  // does until it is entered. The question about the counts then comes once.
  const [typed, setTyped] = useState<string | null>(null);
  const typing = useRef(false);
  const parsed = parseLocalDate(date);
  const query = useCommandQuery(parsed.ok ? date : null, () =>
    desktopInvoke<Day>("get_date_coverage", { date }),
  );
  const mutation = useRecordMutation(onSavingChange);
  useWriteGuard(
    mutation.busy,
    "the numbers for one date",
    mutation.feedback?.failed,
  );
  // A save or a reload after a refused save remounts the editor, so focus its
  // heading once the read ends.
  const heading = useRef<HTMLHeadingElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (query.loading || !refocus.current) return;
    refocus.current = false;
    heading.current?.focus();
  }, [query.loading]);
  const focusAfterRender = useFocusAfterRender();
  useOtherScreenChanges(() => {
    if (!edits.dirty) query.reload();
  });
  const positionsById = useMemo(
    () => new Map(coveragePositions(positions ?? []).map((p) => [p.id, p])),
    [positions],
  );
  const shiftsById = useMemo(
    () => new Map(coverageShifts(shifts ?? []).map((s) => [s.id, s])),
    [shifts],
  );
  const source = parsed.ok && !query.stale && !query.error ? query.data : null;
  const day = useMemo(
    () => source && displayDay(source, positionsById, shiftsById, planLabels),
    [source, positionsById, shiftsById, planLabels],
  );
  useAnnouncement(
    parsed.ok && !day && query.loading ? "Reading that day…" : null,
  );
  function choose(next: string) {
    setTyped(null);
    if (next === date) return;
    edits.change(() => {
      mutation.setFeedback(null);
      setDate(next);
    });
  }
  function enterTyped() {
    if (typed === null) return;
    if (parseLocalDate(typed).ok) choose(typed);
    else setTyped(null);
  }
  const previous = moveDate(date, -1),
    next = moveDate(date, 1);
  async function save(changes: Record<string, number>) {
    if (savingRef.current || !day || !query.currentData) return;
    savingRef.current = true;
    setTyped(null);
    try {
      await mutation.run(
        () =>
          desktopInvoke<null>("update_date_coverage", {
            request: { date, version: day.version, changes },
          }),
        {
          success: Object.keys(changes).length
            ? "Coverage saved for " + displayFriendlyDate(date) + "."
            : "Default restored for " + displayFriendlyDate(date) + ".",
          onSuccess: () => {
            // Reset DayEditor via saveEpoch so even a no_change save keeps
            // useGuardedDraft and edits.dirty in sync.
            setSaveEpoch((n) => n + 1);
            refocus.current = true;
            query.reload();
          },
          // The pressed Save button was disabled while the save ran.
          onFailure: () => focusAfterRender(() => heading.current, true),
        },
      );
    } finally {
      savingRef.current = false;
    }
  }
  return (
    <div className="stack">
      <div className="toolbar">
        <label>
          Date
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={typed ?? date}
            disabled={mutation.busy}
            onChange={(e) => {
              const { value } = e.target;
              if (
                typing.current &&
                (edits.dirty || (value && value < "1000-01-01"))
              )
                setTyped(value);
              else choose(value);
            }}
            onKeyDown={(e) => {
              // Only these keys change the text. Every other way to a new date
              // is the calendar, where a press picks one.
              typing.current =
                !e.altKey &&
                /^(\S|Backspace|Delete|ArrowUp|ArrowDown)$/.test(e.key);
              if (e.key === "Enter") enterTyped();
            }}
            onClick={() => {
              typing.current = false;
            }}
            onBlur={enterTyped}
          />
        </label>
        <div className="cluster" style={{ gap: 4 }}>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Previous day"
            title="Previous day"
            disabled={!previous || mutation.busy}
            onClick={() => choose(previous)}
          >
            ‹
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={mutation.busy}
            // Stays focusable on today, so focus is not lost when pressed.
            aria-disabled={date === today || mutation.busy}
            onClick={() => choose(today)}
          >
            Today
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Next day"
            title="Next day"
            disabled={!next || mutation.busy}
            onClick={() => choose(next)}
          >
            ›
          </button>
        </div>
      </div>
      {!!query.data?.saved_dates.length && (
        <div
          className="pill-row wn-exception-chips"
          role="group"
          aria-label="Saved single-date exceptions"
        >
          <span className="fine-print" style={{ alignSelf: "center" }}>
            Saved exceptions ({query.data.saved_dates.length}):
          </span>
          {(showAllExceptions
            ? query.data.saved_dates
            : query.data.saved_dates.slice(0, 8)
          ).map((value) => (
            <button
              key={value}
              type="button"
              className="pill"
              disabled={mutation.busy}
              aria-pressed={value === date}
              onClick={() => choose(value)}
            >
              {displayFriendlyDate(value)}
            </button>
          ))}
          {query.data.saved_dates.length > 8 && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-expanded={showAllExceptions}
              onClick={() => setShowAllExceptions((v) => !v)}
            >
              {showAllExceptions
                ? "Show fewer"
                : `+${query.data.saved_dates.length - 8} more`}
            </button>
          )}
        </div>
      )}
      <RecordFeedback
        feedback={mutation.feedback}
        busy={mutation.busy}
        onReload={() => {
          mutation.setFeedback(null);
          refocus.current = true;
          query.reload();
        }}
      />
      {query.error && (
        <>
          <LoadError message={query.error} onRetry={query.reload} />
          <Link to={holidaysPath(date)}>Review holidays</Link>
        </>
      )}
      {!parsed.ok ? (
        <p>Choose a date to see its coverage.</p>
      ) : day ? (
        <DayEditor
          key={`${day.date}|${day.version}|${saveEpoch}`}
          day={day}
          edits={edits}
          busy={mutation.busy || query.loading}
          refreshing={query.loading}
          headingRef={heading}
          save={(nextChanges) => void save(nextChanges)}
          clearFeedback={() => mutation.setFeedback(null)}
        />
      ) : (
        query.loading && <p>Reading that day…</p>
      )}
    </div>
  );
}

const NO_SHIFTS = "Keep at least one required shift on this date.";
const countDigits = /^\d{1,3}$/;

function DayEditor({
  day,
  edits,
  busy,
  refreshing,
  headingRef,
  save,
  clearFeedback,
}: {
  day: ReturnType<typeof displayDay>;
  edits: DraftSwitch;
  busy: boolean;
  /** A same-date reload keeps this editor visible but inert. */
  refreshing: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  save: (changes: Record<string, number>) => void;
  clearFeedback: () => void;
}) {
  const dateLabel = displayFriendlyDate(day.date);
  const { lines } = day;
  const initial = useMemo(
    () => lines.map((line) => String(day.changes[line.id] ?? line.base_count)),
    [lines, day.changes],
  );
  const [values, setValues] = useGuardedDraft(initial, edits);
  const [confirm, setConfirm] = useState<"reset" | "outdated" | null>(null);
  const [changesOnly, setChangesOnly] = useState(false);
  // Under "Show only changes", an edited row stays listed when its count returns
  // to the default. Removing it on blur would move the button being pressed.
  const [edited, setEdited] = useState<ReadonlySet<number>>(new Set());
  const outdated = Object.keys(day.stale_changes).length;
  const stale = outdated > 0;
  const saved = Object.keys(day.changes).length + outdated;
  let missing = outdated;
  const changes: Record<string, number> = {};
  let total = 0,
    minutes = 0;
  let valid = true;
  const items: {
    line: (typeof lines)[number];
    label: string;
    i: number;
    changed: boolean;
    invalid: boolean;
    parsed: number | null;
  }[] = [];
  for (const [i, line] of lines.entries()) {
    const value = values[i] ?? "";
    const count = Number(value);
    const invalid = !countDigits.test(value) || count > MAX_NEEDED;
    if (invalid) valid = false;
    total += count;
    minutes += count * line.paid_minutes;
    // Keep invalid input visible even when it converts to the default count.
    const changed = invalid || count !== line.base_count;
    if (Object.hasOwn(day.stale_changes, line.id)) missing--;
    if (changed) changes[line.id] = count;
    const label = `${line.positionName} ${line.shift}${line.start_offset ? " starting the next day" : line.end_offset ? " overnight" : ""}`;
    items.push({
      line,
      label,
      i,
      changed,
      invalid,
      parsed: invalid ? null : count,
    });
  }
  function edit(index: number, value: string) {
    clearFeedback();
    setEdited((old) => new Set(old).add(index));
    // Compare counts in their saved form, but leave invalid input editable.
    const count = countDigits.test(value) ? String(Number(value)) : value;
    setValues((old) => old.map((v, i) => (i === index ? count : v)));
  }
  const listed = changesOnly
    ? items.filter(({ i, changed }) => changed || edited.has(i))
    : items;
  function adjustAll(delta: number) {
    clearFeedback();
    // Scope bulk stepping strictly to visible rows so filtered-out rows stay untouched.
    const visibleIndexes = new Set(listed.map(({ i }) => i));
    const touched = new Set(edited);
    const next = items.map(({ parsed, i }) => {
      if (!visibleIndexes.has(i) || parsed === null) return values[i] ?? "";
      const count = Math.max(0, Math.min(MAX_NEEDED, parsed + delta));
      if (count === parsed) return values[i]!;
      if (changesOnly) touched.add(i);
      return String(count);
    });
    if (changesOnly) setEdited(touched);
    setValues(next);
  }
  function resetAllToBase() {
    clearFeedback();
    setEdited(new Set());
    setValues(day.lines.map((line) => String(line.base_count)));
  }
  function discard() {
    setEdited(new Set());
    setValues(initial);
    clearFeedback();
    // Both discard buttons go away with the edits.
    headingRef.current?.focus({ preventScroll: true });
  }
  const count = Object.keys(changes).length;
  const pendingEdits = values.filter((val, idx) => val !== initial[idx]).length;
  const staleNotice = stale
    ? `The shift, plan or holiday changed. The table previews coverage after clearing ${outdated} outdated ${outdated === 1 ? "count" : "counts"}.${missing > 0 ? ` ${missing} ${missing === 1 ? "shift is" : "shifts are"} no longer on this plan.` : ""} Review these changes before generating a draft.`
    : "";
  const noShifts = valid && !total && day.lines.length > 0;
  useAnnouncement(staleNotice, "assertive");
  useAnnouncement(noShifts ? NO_SHIFTS : "");
  return (
    <section
      className={`stack${refreshing ? " is-refreshing" : ""}`}
      inert={refreshing}
      aria-busy={refreshing}
      aria-label="Coverage for one date"
    >
      {!stale && (
        <DirtyBar
          dirty={edits.dirty}
          busy={busy}
          saveLabel={`Save for ${dateLabel}`}
          saveDisabled={!valid || !total}
          onSave={() => save(changes)}
          onDiscard={discard}
        />
      )}
      <div className="cluster">
        <h3 ref={headingRef} tabIndex={-1} className="pc-title">
          {day.template}
        </h3>
        <span className="tag">
          {day.custom ? "Custom holiday coverage" : "Weekday default"}
        </span>
        {day.holiday && <strong>{day.holiday}</strong>}
        {saved > 0 && <span className="tag tag-warn">Date exception</span>}
      </div>
      <p className="field-help">
        New schedules and copied weeks use these numbers. Schedules and
        recurring templates you already made stay as they are. Enter 0 for a
        shift nobody needs on this date.
      </p>
      {stale && <p className="notice notice-warn">{staleNotice}</p>}
      <div className="cluster" style={{ justifyContent: "space-between" }}>
        <div className="cluster">
          <strong aria-live="polite">
            {valid
              ? `${total} required ${total === 1 ? "shift" : "shifts"} · ${formatHours(minutes)} paid`
              : "Enter whole numbers from 0 to 100."}
          </strong>
          {!stale && (
            <label className="choice-line">
              <input
                type="checkbox"
                checked={changesOnly}
                onChange={(e) => {
                  setEdited(new Set());
                  setChangesOnly(e.target.checked);
                }}
              />
              Show only changes ({count})
            </label>
          )}
        </div>
        {!stale && day.lines.length > 0 && (
          <div className="cluster" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || listed.length === 0}
              onClick={() => adjustAll(1)}
            >
              {changesOnly ? "+1 visible" : "+1 all"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || listed.length === 0}
              onClick={() => adjustAll(-1)}
            >
              {changesOnly ? "−1 visible" : "−1 all"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={busy}
              // Stays focusable once nothing is left to reset.
              aria-disabled={busy || count === 0}
              onClick={() => {
                if (count > 0) resetAllToBase();
              }}
            >
              Reset draft to default
            </button>
          </div>
        )}
      </div>
      {day.lines.length === 0 ? (
        <p>Add shifts to this plan before editing by date.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Position</th>
                <th scope="col">Shift</th>
                <th scope="col">Default</th>
                <th scope="col">{dateLabel}</th>
                <th scope="col">{stale ? "Previously saved" : "Change"}</th>
              </tr>
            </thead>
            <tbody>
              {listed.map(({ line, label, i, changed, invalid, parsed }) => (
                <tr
                  key={line.id}
                  className={changed && !stale ? "date-row-changed" : undefined}
                >
                  <th scope="row" title={line.positionTitle}>
                    {line.position}
                  </th>
                  <td>
                    <strong title={line.shiftTitle}>{line.shift}</strong>
                    {line.end_offset === 1 && (
                      <div className="fine-print display">
                        {line.start_offset ? "+1d start" : "Overnight"}
                      </div>
                    )}
                  </td>
                  <td className="display">{line.base_count}</td>
                  <td>
                    <div className="date-stepper" title={label}>
                      <button
                        type="button"
                        className="cov-step-btn"
                        disabled={busy || stale}
                        // Stays focusable at the limit.
                        aria-disabled={
                          busy || stale || (parsed !== null && parsed <= 0)
                        }
                        aria-label={`Decrease ${label} count on ${dateLabel}`}
                        onClick={() =>
                          edit(
                            i,
                            String(
                              Math.max(0, (parsed ?? line.base_count) - 1),
                            ),
                          )
                        }
                      >
                        −
                      </button>
                      <input
                        className="date-headcount"
                        aria-invalid={invalid}
                        type="number"
                        min={0}
                        max={MAX_NEEDED}
                        step={1}
                        required
                        aria-label={`${label} required staff on ${dateLabel}`}
                        disabled={busy || stale}
                        value={values[i]}
                        onChange={(e) => edit(i, e.target.value)}
                      />
                      <button
                        type="button"
                        className="cov-step-btn"
                        disabled={busy || stale}
                        aria-disabled={
                          busy ||
                          stale ||
                          (parsed !== null && parsed >= MAX_NEEDED)
                        }
                        aria-label={`Increase ${label} count on ${dateLabel}`}
                        onClick={() =>
                          edit(
                            i,
                            String(
                              Math.min(
                                MAX_NEEDED,
                                (parsed ?? line.base_count) + 1,
                              ),
                            ),
                          )
                        }
                      >
                        +
                      </button>
                    </div>
                  </td>
                  <td>
                    {stale ? (
                      day.stale_changes[line.id] !== undefined ? (
                        `${day.stale_changes[line.id]} (outdated)`
                      ) : (
                        (day.changes[line.id] ?? "—")
                      )
                    ) : changed ? (
                      <div className="cluster">
                        {parsed !== null && (
                          <span className="tag tag-warn display">
                            {line.base_count} → {parsed}
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-quiet"
                          disabled={busy}
                          title={label}
                          aria-label={`Reset ${label} to ${line.base_count}`}
                          onClick={(e) => {
                            // This button goes away with the change.
                            e.currentTarget
                              .closest("tr")
                              ?.querySelector("input")
                              ?.focus();
                            edit(i, String(line.base_count));
                          }}
                        >
                          Reset
                        </button>
                      </div>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {listed.length === 0 && (
            <p className="summary-line date-empty-changes">
              No changes from the default.
            </p>
          )}
        </div>
      )}
      {noShifts && <p className="notice notice-error">{NO_SHIFTS}</p>}
      <div className="cluster">
        {stale && count > 0 && (
          <button
            className="btn btn-primary"
            disabled={busy || !total}
            onClick={() => setConfirm("outdated")}
          >
            Clear outdated counts only…
          </button>
        )}
        {!!saved && (
          <button
            className="btn btn-danger"
            disabled={busy}
            onClick={() => setConfirm("reset")}
          >
            Erase saved overrides…
          </button>
        )}
      </div>
      {confirm && (
        <Confirmation
          title={
            confirm === "outdated"
              ? "Clear outdated counts?"
              : "Restore default coverage?"
          }
          danger={confirm === "reset"}
          busy={busy}
          onCancel={() => setConfirm(null)}
          confirmLabel={
            confirm === "outdated" ? "Clear outdated counts" : "Restore default"
          }
          onConfirm={() => {
            setConfirm(null);
            save(confirm === "outdated" ? day.changes : {});
          }}
        >
          {confirm === "outdated" ? (
            <p>
              Use the preview for {dateLabel}? This clears {outdated} outdated
              {outdated === 1 ? " count" : " counts"} and keeps {count}{" "}
              unchanged
              {count === 1 ? " exception" : " exceptions"}.
            </p>
          ) : (
            <p>
              Erase {saved} saved {saved === 1 ? "override" : "overrides"}
              {pendingEdits > 0
                ? ` and ${pendingEdits} unsaved ${pendingEdits === 1 ? "edit" : "edits"}`
                : ""}{" "}
              for {dateLabel} and use {day.template} again? This cannot be
              undone.
            </p>
          )}
        </Confirmation>
      )}
    </section>
  );
}
