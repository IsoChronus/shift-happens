import type {
  Holiday,
  HolidayData,
  HolidayGroup,
  HolidaySet,
  RotationPreview,
} from "../lib/holidays";
import { numberSharedLabels } from "../lib/shiftTemplates";

export type HolidayLabel = (row: Pick<Holiday, "id" | "name">) => string;

/** Keep the same numbers across years, filters and collision notices. */
export function holidayLabels(rows: readonly Holiday[]): HolidayLabel {
  const labels = numberSharedLabels(
    rows,
    new Map(rows.map((row) => [row.id, row.name])),
  );
  return (row) => labels.get(row.id) ?? row.name;
}

export const holidaySets: readonly { value: HolidaySet; label: string }[] = [
  { value: "a", label: "Set A" },
  { value: "b", label: "Set B" },
  { value: "none", label: "No set" },
];

export const groupLabel = (group: HolidayGroup) =>
  group === "none" ? "none" : group.toUpperCase();

/** No rotation applies to inactive holidays. An active holiday without
 * a set can be worked by people from any group. */
export function requiredGroup(
  holiday: HolidayData,
  rotation: RotationPreview | undefined,
) {
  if (!rotation || holiday.active_status !== "active") return null;
  if (holiday.holiday_set === "a") return rotation.set_a_group;
  if (holiday.holiday_set === "b") return rotation.set_b_group;
  return "none";
}
