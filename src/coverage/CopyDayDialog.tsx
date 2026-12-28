import { useId, useState } from "react";
import { ModalDialog } from "../components/ModalDialog";
import { useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayLabels } from "../lib/calendar";
import type { Weekday } from "../lib/ipc";

/** Copies one day's numbers to other days as unsaved changes. */
export function CopyDayDialog({
  start,
  days,
  counts,
  disabled,
  onCopy,
  onClose,
}: {
  start: Weekday;
  /** The days that can be read and changed. */
  days: readonly Weekday[];
  counts?: Partial<Record<Weekday, number>> | undefined;
  disabled: boolean;
  onCopy: (from: Weekday, to: readonly Weekday[]) => string | void;
  onClose: () => void;
}) {
  const titleId = useId();
  const [from, setFrom] = useState(start);
  const [chosen, setChosen] = useState<ReadonlySet<Weekday>>(new Set());
  const [problem, setProblem] = useState("");
  useAnnouncement(problem, "assertive");
  const to = days.filter((day) => day !== from && chosen.has(day));
  const hasSource = days.includes(from);
  const canCopy = !disabled && hasSource && to.length > 0;
  return (
    <ModalDialog
      className="dialog"
      aria-labelledby={titleId}
      busy={false}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!canCopy) return;
          const rejected = onCopy(from, to);
          if (rejected) setProblem(rejected);
        }}
      >
        <header className="dialog-head">
          <h2 id={titleId}>Copy a day</h2>
        </header>
        <label className="wn-copy-from">
          Copy
          <select
            value={from}
            disabled={disabled}
            onChange={(event) => {
              const day = days.find((d) => d === event.target.value);
              if (day) {
                setProblem("");
                setFrom(day);
              }
            }}
          >
            {!hasSource && (
              <option value={from} disabled>
                {weekdayLabels[from]} unavailable
              </option>
            )}
            {days.map((day) => (
              <option key={day} value={day}>
                {weekdayLabels[day]}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="wn-copy-to" disabled={disabled}>
          <legend>To</legend>
          <div className="wn-copy-presets">
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => {
                setProblem("");
                setChosen(
                  new Set(
                    days.filter(
                      (d) => d !== from && d !== "saturday" && d !== "sunday",
                    ),
                  ),
                );
              }}
            >
              Weekdays
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => {
                setProblem("");
                setChosen(
                  new Set(
                    days.filter(
                      (d) => d !== from && (d === "saturday" || d === "sunday"),
                    ),
                  ),
                );
              }}
            >
              Weekend
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => {
                setProblem("");
                setChosen(new Set(days.filter((d) => d !== from)));
              }}
            >
              All other days
            </button>
          </div>
          {days
            .filter((day) => day !== from)
            .map((day) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={chosen.has(day)}
                  aria-label={weekdayLabels[day]}
                  onChange={(event) => {
                    setProblem("");
                    setChosen((previous) => {
                      const next = new Set(previous);
                      if (event.target.checked) next.add(day);
                      else next.delete(day);
                      return next;
                    });
                  }}
                />
                {shortWeekdays[sundayFirst.indexOf(day)]}
                {counts?.[day] !== undefined && (
                  <span className="fine-print"> ({counts[day]})</span>
                )}
              </label>
            ))}
        </fieldset>
        <p className={problem ? "wn-shift-problem" : undefined}>
          {problem
            ? problem
            : disabled
              ? "Wait for the week to load or cancel to review unavailable shifts."
              : !hasSource
                ? "Choose an available day to copy."
                : `Those days get the same numbers and shifts as ${weekdayLabels[from]}. Nothing is saved until you press Save.`}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            aria-disabled={!canCopy}
          >
            Copy
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
