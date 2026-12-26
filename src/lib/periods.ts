import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  parseLocalDate,
} from "./localDate";

/** How many weeks a calendar can show, everywhere in the app. */
export const PERIOD_WEEKS = [1, 2, 4, 6] as const;
export type PeriodWeeks = (typeof PERIOD_WEEKS)[number];

/** Inclusive limit used by the schedule generator and editor. */
export const MAX_SCHEDULE_DAYS = 370;

/** Operational dates from first through last, in calendar order. */
export function scheduleDays(first: string, last: string): string[] {
  const start = parseLocalDate(first);
  const end = parseLocalDate(last);
  if (!start.ok || !end.ok) return [];
  const span = localDateOrdinal(end.value) - localDateOrdinal(start.value);
  const dates: string[] = [];
  for (let offset = 0; offset <= span && offset < MAX_SCHEDULE_DAYS; offset++) {
    const day = addLocalDays(start.value, offset);
    if (day.ok) dates.push(formatLocalDate(day.value));
  }
  return dates;
}
