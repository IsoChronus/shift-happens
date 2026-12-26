import { useMemo, type ReactNode } from "react";
import { PeriodSwitch } from "../components/PeriodSwitch";
import {
  WeekTiles,
  type WeekTick,
  type WeekTile,
} from "../components/WeekTiles";
import { dateSpanLabel } from "../lib/board";
import { displayFriendlyDate } from "../lib/localDate";
import type { PeriodWeeks } from "../lib/periods";
import { TIMES_OF_DAY } from "../lib/timeOfDay";
import type { DayCoverage } from "./boardCoverage";
import type { StripWeek } from "./boardWeeks";
import type { NeighborShifts } from "./useNeighborShifts";

/**
 * The weeks above the board. A tile says what is still open in its week and
 * takes the board there; the switch beside them sets how many weeks it shows.
 */
export function WeekStrip({
  weeks,
  endDate,
  coverage,
  coverageChecked,
  neighbors: { schedules, ready, error },
  length,
  onLength,
  onWeek,
  children,
}: {
  weeks: readonly StripWeek[];
  /** The schedule's last day. The clock also shows the morning after it. */
  endDate: string;
  coverage: ReadonlyMap<string, DayCoverage>;
  /** Only a completed rule check can establish coverage. */
  coverageChecked: boolean;
  /** The shifts of the schedules before and after this one. */
  neighbors: Pick<NeighborShifts, "schedules" | "ready" | "error">;
  length: PeriodWeeks;
  onLength: (weeks: PeriodWeeks) => void;
  onWeek: (first: string) => void;
  children?: ReactNode;
}) {
  const tiles = useMemo(
    () =>
      weeks.map((week): WeekTile => {
        // The clock's extra morning: any shifts that start in this week are the
        // next schedule's.
        const after = week.side === null && week.first > endDate;
        const days = week.dates.map((date) =>
          after ? undefined : coverage.get(date),
        );
        const add = (value: (day: DayCoverage) => number) =>
          days.reduce((sum, day) => sum + (day ? value(day) : 0), 0);
        const total = add((day) => day.total);
        const open = add((day) => day.open);
        const errors = add((day) => day.errors);
        // The first or last week can include shifts outside the rule check.
        // A blank edge without a neighboring schedule needs no extra read.
        const includesNeighbor =
          week.side !== null ||
          (!after &&
            schedules.some(
              (s) => s.start_date <= week.last && s.end_date >= week.first,
            ));
        const [sub, alert]: [string, boolean] =
          includesNeighbor && !ready
            ? [error ? "Could not load" : "Loading…", open > 0 || errors > 0]
            : total === 0
              ? [after ? "Last night ends" : "No shifts", false]
              : open > 0
                ? [`${open} open`, true]
                : errors > 0
                  ? [`${errors} to fix`, true]
                  : !includesNeighbor && coverageChecked
                    ? ["Covered", false]
                    : ["All filled", false];
        const title = dateSpanLabel(week.first, week.last);
        return {
          key: week.first,
          title,
          sub,
          alert,
          outside: week.side !== null,
          label: `${displayFriendlyDate(week.first)} to ${displayFriendlyDate(week.last)}, ${
            week.side === null ? "" : `${week.side} schedule, `
          }${sub}`,
          ticks: TIMES_OF_DAY.map((period) =>
            days.map((day): WeekTick => {
              const part = day?.periods[period];
              if (!part?.total) return "off";
              return part.filled < part.total || part.errors > 0
                ? "alert"
                : "on";
            }),
          ),
        };
      }),
    [weeks, endDate, coverage, coverageChecked, schedules, ready, error],
  );
  const shown = new Set(
    weeks.filter((week) => week.shown).map((week) => week.first),
  );
  return (
    <div className="week-bar sb-weeks">
      <div className="sb-weeks-primary">
        <WeekTiles
          tiles={tiles}
          shown={(key) => shown.has(key)}
          onSelect={onWeek}
        />
        <span className="sb-weeks-zoom">
          <span className="fine-print" aria-hidden="true">
            View
          </span>
          <PeriodSwitch
            label="View weeks shown on board"
            value={length}
            onChange={onLength}
          />
        </span>
      </div>
      {children}
    </div>
  );
}
