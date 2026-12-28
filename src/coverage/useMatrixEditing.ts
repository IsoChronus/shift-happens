import { useMemo, useRef, useState } from "react";
import type { Position } from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import {
  coveragePositions,
  coverageShifts,
  lineKey,
  mixOf,
  withTotal,
  type CoveragePosition,
  type NeedLine,
  type ShiftsById,
} from "./weeklyNeedsData";

export interface MatrixOutcome {
  readonly saved: number;
  readonly failures: readonly {
    readonly key: string;
    readonly name: string;
    readonly message: string;
  }[];
}

/** Shared position and shift lookup maps for both weekly and plan matrices. */
export function useMatrixCatalog(
  rawPositions: readonly Position[] | null,
  rawShifts: readonly ShiftTemplate[] | null,
) {
  const positions = useMemo(
    () => (rawPositions ? coveragePositions(rawPositions) : null),
    [rawPositions],
  );
  const shifts = useMemo(
    () => (rawShifts ? coverageShifts(rawShifts) : null),
    [rawShifts],
  );
  const byId = useMemo(
    () => new Map(positions?.map((p) => [p.id, p])),
    [positions],
  );
  const shiftsById = useMemo<ShiftsById>(
    () => new Map(shifts?.map((s) => [s.id, s])),
    [shifts],
  );
  const canPick = (positionId: string) => {
    const pos = byId.get(positionId);
    return !!pos && isActive(pos);
  };
  return { positions, shifts, byId, shiftsById, canPick };
}

/** Shared draft validation for inactive positions or shift templates. */
export function findUnavailableMatrixKeys(
  changed: ReadonlyMap<string, { readonly lines: readonly NeedLine[] }>,
  byId: ReadonlyMap<string, CoveragePosition>,
  shiftsById: ShiftsById,
  sourcesCurrent: boolean,
  positionIdOf: (key: string) => string,
): readonly string[] {
  const keys: string[] = [];
  if (!sourcesCurrent) return keys;
  for (const [key, { lines }] of changed) {
    if (!lines.length) continue;
    const position = byId.get(positionIdOf(key));
    if (
      !position ||
      !isActive(position) ||
      lines.some(({ shiftId }) => {
        const shift = shiftsById.get(shiftId);
        return !shift || !isActive(shift);
      })
    ) {
      keys.push(key);
    }
  }
  return keys;
}

/** Active positions plus any retired positions still present in cells, sorted. */
export function sortMatrixPositions(
  positions: readonly CoveragePosition[] | null,
  usedPositionIds: ReadonlySet<string>,
): readonly CoveragePosition[] {
  return (positions ?? [])
    .filter((p) => isActive(p) || usedPositionIds.has(p.id))
    .sort((a, b) => a.sort_order - b.sort_order);
}

/** True when submitted lines introduce a shift template that is no longer active. */
export function hasNewInactiveShiftLine(
  lines: readonly NeedLine[],
  initialLines: readonly NeedLine[],
  shiftsById: ShiftsById,
): boolean {
  return lines.some((line) => {
    const shift = shiftsById.get(line.shiftId);
    if (shift && isActive(shift)) return false;
    return !initialLines.some(
      (orig) => lineKey(orig) === lineKey(line) && orig.count === line.count,
    );
  });
}

/** Shared numeric cell update calculation preserving existing shift mix rules. */
export function computeMatrixNumberChange(
  from: readonly NeedLine[],
  savedLines: readonly NeedLine[],
  total: number,
  fallbackLine: NeedLine | null,
): readonly NeedLine[] | null {
  return withTotal(mixOf(from, savedLines), total, fallbackLine);
}

/** Shared interactive UI state for coverage matrix editors. */
export function useMatrixUiState<TCell, TPick>() {
  const gridRef = useRef<HTMLTableElement>(null);
  const [selection, setSelection] = useState<TCell | null>(null);
  const [picking, setPicking] = useState<TPick | null>(null);
  const [outcome, setOutcome] = useState<MatrixOutcome | null>(null);
  const [blocked, setBlocked] = useState("");
  return {
    gridRef,
    selection,
    setSelection,
    picking,
    setPicking,
    outcome,
    setOutcome,
    blocked,
    setBlocked,
  };
}
