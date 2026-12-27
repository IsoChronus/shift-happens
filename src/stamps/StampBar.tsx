import { useEffect } from "react";
import { CheckIcon } from "../components/icons";
import { useRovingButtons } from "../hooks/useRovingButtons";
import {
  boardShiftClock,
  employeeLabel,
  positionLabel,
  positionTitleWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import type { TimeOfDay } from "../lib/employees";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { useStamps } from "./useStamps";

const BAND_FILTERS: readonly (readonly ["all" | TimeOfDay, string])[] = [
  ["all", "All"],
  ["day", "Day"],
  ["evening", "Eve"],
  ["night", "Night"],
];

/** Choose a shift from the active time of day and fill it from the board. */
export function StampBar({
  stamps,
  roster,
  onWhy,
  onRetry,
}: {
  stamps: ReturnType<typeof useStamps>;
  roster: AssignmentIndex;
  /** Opens the shift, which says why each person can't take it. */
  onWhy: (shift: Assignment) => void;
  onRetry: () => void;
}) {
  const {
    bar,
    pickedButton,
    openCount,
    pager,
    visibleList,
    bandFilter,
    setBandFilter,
    shortcuts,
    shift,
    bestClean,
    placeBestClean,
    message,
    problem,
    prev,
    skip,
  } = stamps;
  const list = useRovingButtons<HTMLDivElement>("horizontal", { wrap: true });
  useEffect(() => {
    pickedButton.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [pickedButton, shift?.id, bandFilter]);

  return (
    <section ref={bar} className="ask-bar stamp-bar" aria-label="Stamp shifts">
      <div className="stamp-tray-head">
        {shift ? (
          <div className="stamp-active-badge">
            <span
              className={`tod-swatch ${timeOfDayClass[timeOfDayOf(shift)]}`}
              aria-hidden="true"
            />
            <span className="stamp-active-label">
              Stamping: <strong>{positionLabel(shift)}</strong> ·{" "}
              {dayTitle(shift.schedule_date)}, {boardShiftClock(shift)}
            </span>
            <span className="fine-print">({openCount} left)</span>
          </div>
        ) : (
          <b aria-hidden="true">Stamp ({openCount} to fill)</b>
        )}
        {(prev || skip) && (
          <div
            className="stamp-steppers"
            role="group"
            aria-label="Step open shifts"
          >
            <button
              type="button"
              className="btn btn-sm"
              disabled={!prev}
              title="Previous open shift"
              onClick={() => prev?.()}
            >
              ‹ Prev
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!skip}
              title="Next open shift"
              onClick={() => skip?.()}
            >
              Next ›
            </button>
          </div>
        )}
        {(roster.openRows.length > 0 ||
          visibleList.length > 0 ||
          bandFilter !== "all") && (
          <>
            <div
              className="segmented stamp-band-filter"
              role="group"
              aria-label="Filter stamp brushes by time of day"
            >
              {BAND_FILTERS.map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={bandFilter === val}
                  onClick={() => setBandFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>
            {pager}
          </>
        )}
      </div>
      {visibleList.length > 0 && (
        <div
          {...list}
          className="stamp-list"
          role="group"
          aria-label="Open shifts"
        >
          {visibleList.map((row) => {
            const tod = timeOfDayOf(row);
            const code = positionLabel(row);
            const title = positionTitleWithSlot(row);
            const text = (
              <>
                <span
                  className={`tod-swatch ${timeOfDayClass[tod]}`}
                  aria-hidden="true"
                />
                <b>{code}</b> {dayTitle(row.schedule_date)},{" "}
                {boardShiftClock(row)}
              </>
            );
            if (!row.open_shift) {
              const name = employeeLabel(row);
              return (
                <span
                  key={row.id}
                  className="stamp is-placed"
                  title={`${title} · ${name} has it`}
                >
                  <CheckIcon />
                  <span>{text}</span>
                  <span className="visually-hidden">, filled by {name}</span>
                </span>
              );
            }
            const number = shortcuts.indexOf(row);
            const key = number < 0 ? undefined : String(number + 1);
            return (
              <button
                key={row.id}
                ref={row === shift ? pickedButton : undefined}
                type="button"
                className="stamp"
                aria-pressed={row === shift}
                aria-keyshortcuts={key}
                title={title === code ? undefined : title}
                tabIndex={-1}
                onClick={() => stamps.pick(row.id)}
              >
                {key && (
                  <span className="stamp-key" aria-hidden="true">
                    {key}
                  </span>
                )}
                <span>{text}</span>
              </button>
            );
          })}
        </div>
      )}
      <p className={`stamp-text${problem === "error" ? " is-error" : ""}`}>
        <span
          className={`stamp-text-inner${stamps.isChecking ? " stamp-wait" : ""}`}
        >
          {message ?? (stamps.isChecking && "Checking who can take it…")}
        </span>
      </p>
      <div className="stamp-actions">
        {bestClean && shift && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            title={`Assign ${bestClean.name} (zero warnings) and advance to the next open shift`}
            onClick={placeBestClean}
          >
            Fill with {bestClean.name}
          </button>
        )}
        {problem === "nobody" && shift && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onWhy(shift)}
          >
            See why / 2-person move
          </button>
        )}
        {problem === "error" && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              bar.current
                ?.querySelector<HTMLElement>("[data-stamps-done]")
                ?.focus();
              onRetry();
            }}
          >
            Try again
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm"
          data-stamps-done
          title="Stop stamping (Esc)"
          onClick={stamps.finish}
        >
          Done
        </button>
      </div>
    </section>
  );
}
