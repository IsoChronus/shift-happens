import {
  type ActiveStatus,
  compareMetadataInstants,
  isActive,
  type RecordFilter,
  revisionRequest,
  statusSuffix,
  type RecordMetadata,
  type SeededRecord,
} from "./records";
import { groupBy } from "./grouping";
import { positionDescription, positionLabel, positionName } from "./board";
import { desktopInvoke } from "./ipc";
import type { TimeOfDay } from "./employees";
import type { Position } from "./positionsCoverage";
import { formatShiftWithClock, type ShiftTimeCalculation } from "./shiftTime";
import { staffNameKey } from "./staffLabels";

export interface ShiftTemplateData {
  name: string;
  display_label: string | null;
  start_time: string;
  end_time: string;
  time_of_day: TimeOfDay;
  requires_recovery_after_shift: boolean;
  is_night_shift: boolean;
  color_hex: string | null;
  active_status: ActiveStatus;
  notes: string | null;
}
export interface ShiftTemplate extends ShiftTemplateData, SeededRecord {
  readonly unpaid_lunch_minutes: number;
  readonly paid_minutes: number;
}
export function templateOptionLabel(shift: ShiftTemplate): string {
  return (
    formatShiftWithClock(shift.name, shift.start_time, shift.end_time) +
    statusSuffix(shift)
  );
}

/** Resolve the full list before filtering so a restriction, its picker and
 * the person's saved pattern identify the same shift or position. */
export function restrictionTargetLabels(
  rows: readonly (ShiftTemplate | Position)[],
  showClocks = false,
) {
  const labels = new Map<string, string>();
  const fullName = (row: ShiftTemplate | Position) =>
    "start_time" in row ? row.name : positionName(row);
  const names = groupBy(rows, (row) => staffNameKey(fullName(row)));
  for (const group of names.values()) {
    const shared = group.length > 1;
    for (const row of group) {
      const name = fullName(row);
      const base =
        "start_time" in row && (shared || showClocks)
          ? templateOptionLabel(row)
          : name + statusSuffix(row);
      const extra =
        shared &&
        ("start_time" in row ? row.display_label : positionLabel(row));
      labels.set(
        row.id,
        extra && staffNameKey(extra) !== staffNameKey(name)
          ? base + " · " + extra
          : base,
      );
    }
  }
  return numberSharedLabels(
    rows,
    labels,
    undefined,
    rows[0] && "start_time" in rows[0] ? "created" : "id",
  );
}

/** Matrix headings use the short label when it identifies one position.
 * Adding the full name to a shared label can match another short label. */
export function positionColumnLabels(rows: readonly Position[]) {
  const groups = groupBy(rows, (row) => staffNameKey(positionLabel(row)));
  const labels = new Map<string, string>();
  const fixed = new Set<string>();
  for (const [key, group] of groups) {
    for (const row of group) {
      const label = positionLabel(row);
      if (group.length === 1) {
        fixed.add(row.id);
        labels.set(row.id, label);
      } else {
        const name = positionName(row);
        const detail = staffNameKey(name) === key ? "" : " · " + name;
        labels.set(row.id, label + detail + statusSuffix(row));
      }
    }
  }
  return numberSharedLabels(rows, labels, fixed, "id");
}

/** Pair compact headings with the names read aloud and used in sentences. */
export function positionHeadings(rows: readonly Position[]) {
  const labels = positionColumnLabels(rows);
  const titles = new Map(labels);
  for (const row of rows) {
    const code = positionLabel(row);
    // Shared codes already include the name, status and any needed number.
    if (labels.get(row.id) !== code) continue;
    const name = positionName(row);
    const full = positionDescription(code, name);
    titles.set(row.id, full + statusSuffix(row));
  }
  // An expanded title such as "M (Midnight)" can itself be a saved name.
  return { labels, titles: numberSharedLabels(rows, titles, undefined, "id") };
}

export function numberSharedLabels(
  rows: readonly Pick<RecordMetadata, "id" | "created_at">[],
  labels: Map<string, string>,
  fixed?: ReadonlySet<string>,
  order: "created" | "id" = "created",
) {
  // Reserve literal names such as "Relief #1". A roster captures position
  // IDs but no creation dates, so match roster_labels.rs for positions.
  const groups = groupBy(rows, (row) => staffNameKey(labels.get(row.id)!));
  for (const [base, group] of groups) {
    if (group.length < 2) continue;
    group.sort((a, b) => {
      if (order === "id") return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      return (
        compareMetadataInstants(a.created_at, b.created_at) ||
        a.id.localeCompare(b.id)
      );
    });
    let number = 1;
    for (const { id } of group) {
      if (fixed?.has(id)) continue;
      while (groups.has(base + " #" + number)) number++;
      labels.set(id, labels.get(id)! + " #" + number);
      number++;
    }
  }
  return labels;
}

export function templateData(row: ShiftTemplate): ShiftTemplateData {
  return {
    name: row.name,
    display_label: row.display_label,
    start_time: row.start_time,
    end_time: row.end_time,
    time_of_day: row.time_of_day,
    requires_recovery_after_shift: row.requires_recovery_after_shift,
    is_night_shift: row.is_night_shift,
    color_hex: row.color_hex,
    active_status: row.active_status,
    notes: row.notes,
  };
}
export const listShiftTemplates = (filter: RecordFilter, search = "") =>
  desktopInvoke<readonly ShiftTemplate[]>("list_shift_templates", {
    request: { filter, search },
  });
export const getShiftTemplate = (id: string) =>
  desktopInvoke<ShiftTemplate>("get_shift_template", { request: { id } });
export const createShiftTemplate = (template: ShiftTemplateData) =>
  desktopInvoke<ShiftTemplate>(
    "create_shift_template",
    { request: { template } },
    (saved) => ({ weeklyLines: !isActive(saved) }),
  );
export const updateShiftTemplate = (
  row: ShiftTemplate,
  template: ShiftTemplateData,
) =>
  desktopInvoke<ShiftTemplate>(
    "update_shift_template",
    { request: { ...revisionRequest(row), template } },
    (saved) => ({ weeklyLines: isActive(row) === isActive(saved) }),
  );
export const archiveShiftTemplate = (row: ShiftTemplate) =>
  desktopInvoke<ShiftTemplate>(
    "archive_shift_template",
    { request: revisionRequest(row) },
    () => ({ weeklyLines: !isActive(row) }),
  );
export const previewShiftTimeAuthoritative = (
  start_time: string,
  end_time: string,
) =>
  desktopInvoke<ShiftTimeCalculation>("preview_shift_time", {
    request: { start_time, end_time },
  });

export interface TemplateRestrictionData {
  shift_template_id: string;
  restriction_type: "cannot_work";
  active_status: ActiveStatus;
  notes: string | null;
}
export interface TemplateRestriction
  extends TemplateRestrictionData, RecordMetadata {
  readonly employee_id: string;
}
/** Null lists every employee's restrictions, ordered by employee. */
export const listTemplateRestrictions = (
  employee_id: string | null,
  filter: RecordFilter,
) =>
  desktopInvoke<readonly TemplateRestriction[]>(
    "list_employee_shift_template_restrictions",
    { request: { employee_id, filter } },
  );
export const createTemplateRestriction = (
  employee_id: string,
  restriction: TemplateRestrictionData,
) =>
  desktopInvoke<TemplateRestriction>(
    "create_employee_shift_template_restriction",
    { request: { employee_id, restriction } },
  );
export const updateTemplateRestriction = (
  row: TemplateRestriction,
  restriction: TemplateRestrictionData,
) =>
  desktopInvoke<TemplateRestriction>(
    "update_employee_shift_template_restriction",
    { request: { ...revisionRequest(row), restriction } },
  );
export const archiveTemplateRestriction = (row: TemplateRestriction) =>
  desktopInvoke<TemplateRestriction>(
    "archive_employee_shift_template_restriction",
    { request: revisionRequest(row) },
  );
