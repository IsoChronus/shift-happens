import type {
  RestrictionTarget,
  RestrictionValues,
  RestrictionRecord,
  RestrictionTargetRecord,
} from "./RestrictionsPanel";
import { hasPositionTraining } from "../lib/board";
import type { CommandResult } from "../lib/ipc";
import { isActive } from "../lib/records";
import { canWorkShiftType } from "../lib/timeOfDay";
import {
  archiveTemplateRestriction,
  createTemplateRestriction,
  listTemplateRestrictions,
  updateTemplateRestriction,
  type ShiftTemplate,
  type TemplateRestriction,
  type TemplateRestrictionData,
} from "../lib/shiftTemplates";
import {
  archivePositionRestriction,
  createPositionRestriction,
  listPositionRestrictions,
  updatePositionRestriction,
  type Position,
  type PositionRestriction,
  type PositionRestrictionData,
} from "../lib/positionsCoverage";

const positionData = (v: RestrictionValues): PositionRestrictionData => ({
  shift_position_id: v.targetId,
  restriction_type: "cannot_work",
  active_status: v.active_status,
  notes: v.notes,
});
export const positionRestrictions: RestrictionTarget<
  Position,
  PositionRestriction
> = {
  noun: "position",
  profileAllows: (employee, position) =>
    hasPositionTraining(employee, position.seed_key),
  sectionId: "position-restrictions",
  list: listPositionRestrictions,
  create: (employeeId, values) =>
    createPositionRestriction(employeeId, positionData(values)),
  update: (row, values) => updatePositionRestriction(row, positionData(values)),
  archive: archivePositionRestriction,
  targetOf: (row) => row.shift_position_id,
};

const templateData = (v: RestrictionValues): TemplateRestrictionData => ({
  shift_template_id: v.targetId,
  restriction_type: "cannot_work",
  active_status: v.active_status,
  notes: v.notes,
});
export const templateRestrictions: RestrictionTarget<
  ShiftTemplate,
  TemplateRestriction
> = {
  noun: "shift",
  profileAllows: (employee, shift) =>
    canWorkShiftType(employee, shift.time_of_day, shift.is_night_shift),
  sectionId: "template-restrictions",
  list: listTemplateRestrictions,
  create: (employeeId, values) =>
    createTemplateRestriction(employeeId, templateData(values)),
  update: (row, values) => updateTemplateRestriction(row, templateData(values)),
  archive: archiveTemplateRestriction,
  targetOf: (row) => row.shift_template_id,
};

/** A concurrent change can invalidate the block, the employee or its target. */
export function restrictionConflict(
  result: CommandResult<unknown> | null,
  employeeId: string,
) {
  if (result?.status !== "validation_error") return null;
  const { code, context } = result.error;
  if (code === "duplicate_restriction") return "blocks";
  if (code === "invalid_restriction" && context.id)
    return context.id === employeeId ? "employee" : "target";
  return null;
}

/** Reuse a paused block and keep its note, whether edited in Staff or Setup. */
export function targetBlockChange<
  T extends RestrictionTargetRecord,
  R extends RestrictionRecord,
>(
  target: RestrictionTarget<T, R>,
  employeeId: string,
  targetId: string,
  rows: readonly R[],
) {
  const matching = rows.filter(
    (row) => !row.archived_at && target.targetOf(row) === targetId,
  );
  const active = matching.find(isActive);
  const existing = active ?? matching[0];
  function save() {
    if (!existing)
      return target.create(employeeId, {
        targetId,
        active_status: "active",
        notes: null,
      });
    // Pause rather than archive so a 1-click toggle stays reversible and keeps history.
    return target.update(existing, {
      targetId,
      active_status: active ? "inactive" : "active",
      notes: existing.notes,
    });
  }
  function message(person: string, item: string) {
    return active
      ? `Removed the ${item} block for ${person}.${active.notes ? " The note is kept." : ""}`
      : `Blocked ${item} for ${person}.`;
  }
  return { save, message };
}
