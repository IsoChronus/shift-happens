import { groupBy } from "../lib/grouping";
import { positionLabel } from "../lib/board";
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import { readCommandResult } from "../lib/ipc";
import { numberSharedLabels, positionHeadings } from "../lib/shiftTemplates";
import { staffNameKey } from "../lib/staffLabels";
import {
  listActiveCoverageItems,
  type CoverageItem,
  listCoverageTemplates,
  listPositions,
} from "../lib/positionsCoverage";

/** How often the weekly needs ask for one shift, and for whom. */
export interface ShiftUse {
  /** 0 when no normal week asks for it. */
  readonly perWeek: number;
  /** "T3, Mon to Fri" */
  readonly where: string;
  /** Expanded names for the lane tooltip and accessible name. */
  readonly title?: string;
  /** Plans that use this shift when no weekday default does, in a sentence. */
  readonly outsideWeek?: string;
}
interface WeeklyUsage {
  /** Has no entry for a shift that no plan asks for. */
  readonly shifts: ReadonlyMap<string, ShiftUse>;
}

const dayName = (day: number) => weekdayLabels[mondayFirst[day]!].slice(0, 3);
const andList = (words: readonly string[]) => words.join(" and ");

/** Days of the week in words. `days` counts from Monday and is in order. */
function describeDays(days: readonly number[]): string {
  const [first = 0] = days;
  const last = days.at(-1) ?? first;
  if (days.length === 7) return "every day";
  if (days.length > 2 && last - first === days.length - 1)
    return `${dayName(first)} to ${dayName(last)}`;
  if (days.length > 4)
    return `except ${andList([0, 1, 2, 3, 4, 5, 6].filter((day) => !days.includes(day)).map(dayName))}`;
  const names = days.map(dayName);
  return days.length === 2 ? andList(names) : names.join(" ");
}

interface WeeklyLine {
  readonly id: string;
  readonly created_at: string;
  readonly code: string;
  readonly title: string;
  readonly alias: string | null;
  readonly nextDay: boolean;
  readonly perDay: number[];
}

function weeklyUse(lines: readonly WeeklyLine[]): ShiftUse {
  const labels = new Map<string, string>();
  const titles = new Map<string, string>();
  for (const { id, code, title, alias, nextDay } of lines) {
    labels.set(id, (alias ?? code) + (nextDay ? " +1d" : ""));
    titles.set(
      id,
      (alias ? `${alias} · ${title}` : title) +
        (nextDay ? " (starts next day)" : ""),
    );
  }
  // A coverage label can hide the distinction between two positions.
  if (lines.length > 1) {
    const groups = groupBy(lines, ({ id }) => staffNameKey(labels.get(id)!));
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const { id, alias, code, nextDay } of group)
        if (alias) labels.set(id, `${alias} · ${code}${nextDay ? " +1d" : ""}`);
    }
    numberSharedLabels(lines, labels);
    numberSharedLabels(lines, titles);
  }

  // Days that need the same number of people read as one phrase.
  let perWeek = 0;
  const parts = lines.flatMap(({ id, perDay }) => {
    for (const count of perDay) perWeek += count;
    return [...new Set(perDay.filter((count) => count > 0))].map((count) => ({
      id,
      slots: count > 1 ? ` ×${count}` : "",
      days: describeDays(
        perDay.flatMap((needed, day) => (needed === count ? [day] : [])),
      ),
    }));
  });
  const describe = (names: ReadonlyMap<string, string>) =>
    parts
      .map(({ id, slots, days }) => {
        const comma = parts.length === 1 && !/^e/.test(days) ? "," : "";
        return `${names.get(id)}${slots}${comma} ${days}`;
      })
      .join(", ");
  return { perWeek, where: describe(labels), title: describe(titles) };
}

async function loadWeeklyItems(scope: "defaults" | "all" = "all") {
  const active = readCommandResult(await listCoverageTemplates("active"));
  const templates =
    scope === "defaults" ? active.filter((plan) => plan.is_default) : active;
  const items = templates.length
    ? readCommandResult(
        await listActiveCoverageItems(templates.map((plan) => plan.id)),
      )
    : [];
  const plans = new Map(
    templates.map((plan, index) => [plan.id, { plan, index }]),
  );
  return { plans, items };
}

/** Staff quick patterns rank shifts by demand in a normal week. */
export async function loadWeeklyShiftCounts() {
  const { items } = await loadWeeklyItems("defaults");
  const counts = new Map<string, number>();
  for (const { shift_template_id: id, required_count } of items)
    counts.set(id, (counts.get(id) ?? 0) + required_count);
  return counts;
}

/** Setup counts every shift in use, but only default weekdays add to a week. */
export async function loadWeeklySummary() {
  const { plans, items } = await loadWeeklyItems();
  const shifts = new Set<string>();
  let total = 0;
  for (const item of items) {
    shifts.add(item.shift_template_id);
    if (plans.get(item.coverage_template_id)!.plan.is_default)
      total += item.required_count;
  }
  return { total, shifts };
}

/** Reads what each day of the week needs and adds it up per shift. */
export async function loadWeeklyUsage(): Promise<WeeklyUsage> {
  const [{ plans, items }, positions] = await Promise.all([
    loadWeeklyItems(),
    listPositions("all").then(readCommandResult),
  ]);
  const byPosition = groupBy(items, (item) => item.shift_position_id);
  const order = (item: CoverageItem) =>
    plans.get(item.coverage_template_id)!.index;
  const holidays = new Set<string>();
  const alternatives = new Set<string>();
  const byShift = new Map<string, Map<string, WeeklyLine>>();
  const { labels, titles } = positionHeadings(positions);
  const ordered = [...positions].sort((a, b) => a.sort_order - b.sort_order);
  for (const position of ordered) {
    const lines = byPosition.get(position.id);
    if (!lines) continue;
    const raw = positionLabel(position);
    const code = labels.get(position.id)!;
    const title = titles.get(position.id)!;
    // Preserve the template list's day and name ordering within each position.
    for (const item of lines.sort((a, b) => order(a) - order(b))) {
      const { plan } = plans.get(item.coverage_template_id)!;
      // A holiday may name any holiday plan, a weekday only uses its default.
      if (plan.day_type === "holiday_custom") {
        holidays.add(item.shift_template_id);
        continue;
      }
      if (!plan.is_default) {
        alternatives.add(item.shift_template_id);
        continue;
      }
      const day = mondayFirst.indexOf(plan.day_type);
      // The same shift can start on the plan date and again the next day.
      const alias =
        item.display_label === raw || item.display_label === code
          ? null
          : item.display_label;
      const nextDay = item.actual_start_day_offset === 1;
      const key = JSON.stringify([position.id, nextDay, alias]);
      const uses =
        byShift.get(item.shift_template_id) ?? new Map<string, WeeklyLine>();
      byShift.set(item.shift_template_id, uses);
      const line = uses.get(key) ?? {
        id: item.id,
        created_at: item.created_at,
        code,
        title,
        alias,
        nextDay,
        perDay: [0, 0, 0, 0, 0, 0, 0],
      };
      uses.set(key, line);
      line.perDay[day] = (line.perDay[day] ?? 0) + item.required_count;
    }
  }
  const shifts = new Map<string, ShiftUse>();
  for (const id of new Set([...alternatives, ...holidays])) {
    if (byShift.has(id)) continue;
    const use = !holidays.has(id)
      ? { where: "Alternative plans only", outsideWeek: "alternative plans" }
      : !alternatives.has(id)
        ? { where: "Holiday plans only", outsideWeek: "holiday plans" }
        : {
            where: "Holiday and alternative plans",
            outsideWeek: "holiday and alternative plans",
          };
    shifts.set(id, { perWeek: 0, ...use });
  }
  for (const [id, lines] of byShift)
    shifts.set(id, weeklyUse([...lines.values()]));
  return { shifts };
}
