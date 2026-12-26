import { useEffect, useState } from "react";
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
import type { BoardFocus } from "../schedule/boardFocus";
import type { useStamps } from "./useStamps";

function markKey(target: unknown) {
  return target instanceof Element
    ? target.closest<HTMLElement>(".sb-mark")?.dataset.boardKey
    : undefined;
}
function useAimedAt(marks: BoardFocus["marks"]) {
  const [key, setKey] = useState<string>();
  useEffect(() => {
    const aim = ({ target }: Event) =>
      setKey(markKey(target) ?? markKey(document.activeElement));
    document.addEventListener("pointerover", aim);
    document.addEventListener("focusin", aim);
    return () => {
      document.removeEventListener("pointerover", aim);
      document.removeEventListener("focusin", aim);
    };
  }, []);
  return key && marks?.get(key.replace("mark-", ""))?.title;
}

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
    skip,
  } = stamps;
  const list = useRovingButtons<HTMLDivElement>("horizontal", { wrap: true });
  const aimedAt = useAimedAt(stamps.marks);
  useEffect(() => {
    pickedButton.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [pickedButton, shift?.id, bandFilter]);

  return (
    <section ref={bar} className="ask-bar stamp-bar" aria-label="Stamp shifts">
      {(roster.openRows.length > 0 ||
        visibleList.length > 0 ||
        bandFilter !== "all") && (
        <div className="stamp-tray-head">
          <b aria-hidden="true">Stamp ({openCount} to fill)</b>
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
        </div>
      )}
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
        <span className={stamps.isChecking ? "stamp-wait" : undefined}>
          {aimedAt ||
            (message ?? (stamps.isChecking && "Checking who can take it…"))}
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
        {problem === "nobody" && skip && (
          <button type="button" className="btn btn-sm" onClick={skip}>
            Skip to next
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
