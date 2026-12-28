import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { hasPositionTraining } from "../lib/board";
import {
  shortWeekdays,
  sundayFirst,
  weekdayLabels,
  weekdayNames,
} from "../lib/calendar";
import type { EmployeeData } from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import type { Feedback } from "../lib/recordFeedback";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  canWorkShiftType,
  timeOfDayClass,
  timeOfDayTitle,
  worksField,
} from "../lib/timeOfDay";
import { weekendRotation } from "./personRules";
import {
  bandHours,
  bandLabelSpan,
  MATRIX_BANDS,
  type RestrictionWeek,
  type Band,
} from "./restrictionWeek";
import { usualWeek } from "./scheduleStats";
import { availabilitySentence } from "./sentences";

/** Match validation's rotation for the saved holiday set and operational year. */
function holidayGroup(shift: Assignment, startYear: number | undefined) {
  const set = shift.holiday_set_snapshot;
  if (!set || set === "none" || startYear === undefined) return null;
  const year = Number(shift.schedule_date.slice(0, 4));
  if ((year - startYear) % 2 === 0) return set;
  return set === "a" ? "b" : "a";
}

/**
 * Unified interactive week canvas: inspect worked shifts in read-only Worked
 * mode, or switch to Paint blocks mode to toggle recurring weekday cells,
 * whole days, or whole shift bands cleanly aligned to workweekStart.
 */
export function UsualWeek({
  data,
  shifts,
  week,
  blockedShifts,
  blockedPositions,
  workweekStart = "sunday",
  holidayRotationStartYear,
  caption,
  busy = false,
  feedback = null,
  wideAction = null,
  onClearFeedback,
  onOpenNeverWorks,
  onToggleCell,
  onToggleDay,
  onToggleBand,
}: {
  data: EmployeeData;
  /** Null while the shifts are not known, so no cell claims there are none. */
  shifts: readonly Assignment[] | null;
  /** Null while the restrictions are not known. */
  week: RestrictionWeek | null;
  blockedShifts: ReadonlyMap<string, string>;
  blockedPositions: ReadonlyMap<string, string>;
  workweekStart?: Weekday;
  holidayRotationStartYear: number | undefined;
  /** What the numbers count, e.g. "shifts on each day, Jan 3–30". */
  caption: string;
  busy?: boolean;
  feedback?: Feedback | null;
  wideAction?: { label: string; onRemove: () => void } | null;
  onClearFeedback?: (() => void) | undefined;
  onOpenNeverWorks?: (() => void) | undefined;
  onToggleCell?: ((weekday: Weekday, band: Band) => void) | undefined;
  onToggleDay?: ((weekday: Weekday) => void) | undefined;
  onToggleBand?: ((band: Band) => void) | undefined;
}) {
  const titleId = useId();
  const canPaint = Boolean(onToggleCell);
  const paintMode = canPaint;
  // Skip busy controls when tabbing without blurring the one being saved.
  const paintLock = busy ? { "aria-disabled": true, tabIndex: -1 } : undefined;
  const editedCell = useRef<HTMLTableCellElement | null>(null);
  useLayoutEffect(() => {
    if (busy) return;
    const cell = editedCell.current;
    editedCell.current = null;
    // A second block can leave this slot read-only after removing the first.
    if (
      cell &&
      document.activeElement === document.body &&
      !cell.querySelector("button")
    )
      cell.focus({ preventScroll: true });
  });
  const assignments = useMemo(
    () => (shifts ? usualWeek(shifts) : null),
    [shifts],
  );

  const startIdx = sundayFirst.indexOf(workweekStart);
  const orderedIndices = useMemo(
    () => Array.from({ length: 7 }, (_, i) => (startIdx + i) % 7),
    [startIdx],
  );

  const worksWeekend = useMemo(
    () =>
      data.weekend_rotation_pattern === "every_other_weekend"
        ? weekendRotation(data.weekend_rotation_anchor_date)
        : null,
    [data.weekend_rotation_pattern, data.weekend_rotation_anchor_date],
  );
  const bands = week?.bands ?? MATRIX_BANDS;
  const rows = useMemo(
    () =>
      bands.map((band) => {
        const time = band.id;
        return {
          time,
          band,
          cells: orderedIndices.map((index) => {
            const weekday = sundayFirst[index]!;
            const weekend = index === 0 || index === 6;
            const weekdayAvailOnly = !weekend && !data.can_work_weekdays;
            const blocked = week?.cell(weekday, band);
            const typeBlocked =
              blocked?.profileBlocked ?? !data[worksField[time]];
            const profileBlocked =
              typeBlocked || (weekend && !data.can_work_weekends);
            const profileReason = (blockedType: boolean) =>
              blockedType
                ? data[worksField[time]]
                  ? "Does not work nights"
                  : `Does not work ${timeOfDayTitle[time].toLowerCase()}s`
                : weekend && !data.can_work_weekends
                  ? "Does not work weekends"
                  : "";
            const worked = assignments?.[time][index];
            const showWorked = !paintMode && Boolean(worked?.length);
            let why = profileReason(typeBlocked);
            let onlyHolidays = showWorked;
            if (showWorked && worked) {
              // Compare actual assignments with this profile. Position and
              // holiday rules do not close a recurring slot in Paint mode.
              const reasons: string[] = [];
              let conflicts = 0;
              for (const shift of worked) {
                const before = reasons.length;
                const holiday = shift.holiday_id !== null;
                if (!holiday) onlyHolidays = false;
                const profile = profileReason(
                  !canWorkShiftType(data, time, shift.shift_night_snapshot),
                );
                const block = blocked?.blockFor(shift);
                const template = blockedShifts.get(shift.shift_template_id);
                const position = blockedPositions.get(shift.shift_position_id);
                if (profile) reasons.push(profile);
                if (block) reasons.push(`Blocked: ${block}`);
                if (template) reasons.push(`Blocked shift ${template}`);
                if (position) reasons.push(`Blocked position ${position}`);
                if (
                  !hasPositionTraining(data, shift.position_seed_key_snapshot)
                )
                  reasons.push("Needs ORTHO & OR training");
                if (weekend && worksWeekend) {
                  const date = parseLocalDate(shift.schedule_date);
                  if (date.ok && worksWeekend(date.value) === false)
                    reasons.push("Outside their weekend rotation");
                }
                if (holiday) {
                  if (!data.can_work_holidays)
                    reasons.push("Does not work holidays");
                  const group = holidayGroup(shift, holidayRotationStartYear);
                  if (group && group !== data.holiday_group)
                    reasons.push(
                      `Holiday requires Group ${group.toUpperCase()}`,
                    );
                }
                if (reasons.length > before) conflicts++;
              }
              why = [...new Set(reasons)].join(". ");
              if (conflicts > 0 && conflicts < worked.length)
                why = `${conflicts} of ${worked.length} shifts. ${why}`;
            } else if (!why && blocked?.state === "blocked") {
              why = `Blocked: ${blocked.blockedBy || "restriction"}`;
            }
            const partly =
              !showWorked && !why && blocked?.state === "partly"
                ? `Partly blocked: ${blocked.blockedBy}`
                : "";
            // A condition does not rule the day out, so it is said in words only.
            const only =
              !why &&
              (data.requires_explicit_availability ||
                (!weekend && !onlyHolidays && !data.can_work_weekdays))
                ? availabilitySentence(data)
                : "";
            const wideBlock = Boolean(blocked?.own && blocked.wide);
            const canToggle =
              canPaint &&
              week !== null &&
              !profileBlocked &&
              (blocked?.state !== "blocked" || Boolean(blocked.own));
            return {
              weekday,
              name: weekdayNames[index],
              count: worked?.length ?? null,
              showWorked,
              why,
              wideBlock,
              exactBlock: Boolean(blocked?.own && !blocked.wide),
              canToggle,
              weekdayAvailOnly,
              blockedState: blocked?.state ?? "open",
              notes: [why, partly, only].filter(Boolean),
            };
          }),
        };
      }),
    [
      assignments,
      bands,
      blockedPositions,
      blockedShifts,
      canPaint,
      data,
      holidayRotationStartYear,
      orderedIndices,
      paintMode,
      week,
      worksWeekend,
    ],
  );

  const cells = rows.flatMap((row) => row.cells);
  const anyBlocked = cells.some((cell) => cell.why && !cell.showWorked);
  const anyAgainst = cells.some((cell) => cell.why && cell.showWorked);
  return (
    <section
      className={`person-week${paintMode ? " is-paint-mode" : ""}`}
      aria-labelledby={titleId}
    >
      <div className="person-week-head">
        <h3 id={titleId}>
          {paintMode ? "Recurring blocks" : "Usual week"}{" "}
          <small>
            {paintMode
              ? "click cells, days, or rows to toggle recurring blocks"
              : caption}
          </small>
        </h3>
        {week !== null && (
          <span className="fine-print display">
            {week.openDayCount}/7 days · {week.openSlotCount}/21 slots open
            {!data.can_work_weekdays ? " (weekdays avail. only)" : ""}
          </span>
        )}
      </div>
      <table aria-labelledby={titleId}>
        <thead>
          <tr>
            <td />
            {orderedIndices.map((index) => {
              const weekday = sundayFirst[index]!;
              return (
                <th key={weekday} scope="col">
                  {paintMode && onToggleDay && week !== null ? (
                    <button
                      type="button"
                      className="person-week-hdr-btn"
                      {...paintLock}
                      title={`Block or allow all of ${weekdayLabels[weekday]}`}
                      onClick={() => !busy && onToggleDay(weekday)}
                    >
                      {shortWeekdays[index]}
                    </button>
                  ) : (
                    shortWeekdays[index]
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ time, band, cells: rowCells }) => {
            const spanLabel = week !== null ? bandLabelSpan(band) : null;
            const fullSpan = bandHours(band);
            return (
              <tr key={time}>
                <th scope="row">
                  {paintMode && onToggleBand && week !== null ? (
                    <button
                      type="button"
                      className="person-week-hdr-btn is-band"
                      {...paintLock}
                      title={`Block or allow all ${timeOfDayTitle[time]} shifts (${fullSpan})`}
                      onClick={() => !busy && onToggleBand(band)}
                    >
                      <span>{timeOfDayTitle[time]}</span>
                      {spanLabel && (
                        <>
                          <small
                            className="fine-print display"
                            aria-hidden="true"
                          >
                            {" "}
                            {spanLabel}
                          </small>
                          <span className="visually-hidden"> ({fullSpan})</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <>
                      <span>{timeOfDayTitle[time]}</span>
                      {spanLabel && (
                        <>
                          <small
                            className="fine-print display"
                            aria-hidden="true"
                          >
                            {" "}
                            {spanLabel}
                          </small>
                          <span className="visually-hidden"> ({fullSpan})</span>
                        </>
                      )}
                    </>
                  )}
                </th>
                {rowCells.map(
                  ({
                    weekday,
                    name,
                    count,
                    showWorked,
                    why,
                    wideBlock,
                    exactBlock,
                    canToggle,
                    weekdayAvailOnly,
                    blockedState,
                    notes,
                  }) => {
                    const words = [
                      ...(count === null
                        ? []
                        : [count ? plural(count, "shift") : "No shifts"]),
                      ...notes,
                    ].join(". ");
                    const cls = showWorked
                      ? `person-cell is-worked ${timeOfDayClass[time]}${why ? " is-against" : ""}`
                      : `person-cell${why ? " is-never hatch-off" : ""}${paintMode && !why ? " is-open-paint" : ""}`;
                    const actionHint = wideBlock
                      ? "Covered by a broader rule (edit under Never works)."
                      : exactBlock
                        ? `Remove the ${bandHours(band)} time block.`
                        : `Block shifts overlapping ${bandHours(band)}.`;
                    const slot = `${name} ${timeOfDayTitle[time].toLowerCase()}`;
                    const label = words ? `${slot}: ${words}` : slot;
                    return (
                      <td
                        key={weekday}
                        tabIndex={paintMode && !canToggle ? -1 : undefined}
                      >
                        {paintMode && canToggle ? (
                          <button
                            type="button"
                            className={`${cls} is-interactive`}
                            {...paintLock}
                            aria-pressed={exactBlock || wideBlock}
                            title={`${label}. ${actionHint}`}
                            onClick={(event) => {
                              if (busy) return;
                              editedCell.current =
                                event.currentTarget.closest("td");
                              onToggleCell?.(weekday, band);
                            }}
                          >
                            {exactBlock || wideBlock ? (
                              <span
                                className="person-cell-mark"
                                aria-hidden="true"
                              >
                                {wideBlock ? "■" : "✕"}
                              </span>
                            ) : (
                              <span
                                className="person-cell-open"
                                aria-hidden="true"
                              >
                                {blockedState === "partly"
                                  ? "Partly"
                                  : weekdayAvailOnly
                                    ? "Avail"
                                    : count
                                      ? `${count}·✓`
                                      : "Open"}
                              </span>
                            )}
                            <span className="visually-hidden">
                              {label}. {actionHint}
                            </span>
                          </button>
                        ) : (
                          <span className={cls} title={label}>
                            {showWorked ? (
                              <b aria-hidden="true">{count}</b>
                            ) : null}
                            <span className="visually-hidden">{words}</span>
                          </span>
                        )}
                      </td>
                    );
                  },
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {feedback && (
        <div
          className={`person-week-feedback notice ${feedback.failed ? "notice-error" : "notice-info"}`}
          role="status"
        >
          <span>{feedback.message}</span>
          <div className="cluster" style={{ gap: 6 }}>
            {wideAction && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={wideAction.onRemove}
              >
                {wideAction.label}
              </button>
            )}
            {onOpenNeverWorks && feedback.message.includes("Never works") && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onOpenNeverWorks}
              >
                Open Never works
              </button>
            )}
            {onClearFeedback && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={onClearFeedback}
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
      {(anyBlocked || anyAgainst || paintMode) && (
        <p className="person-legend">
          {paintMode && (
            <>
              <span>
                <strong aria-hidden="true">✕</strong> Cell block
              </span>
              <span>
                <strong aria-hidden="true">■</strong> Whole day or shift band
              </span>
              <span>Open = available to schedule</span>
            </>
          )}
          {anyBlocked && (
            <span>
              <i className="hatch-off" aria-hidden="true" />
              Does not work these
            </span>
          )}
          {anyAgainst && (
            <span>
              <i className="is-against" aria-hidden="true" />
              Worked, although this page says they do not
            </span>
          )}
        </p>
      )}
    </section>
  );
}
