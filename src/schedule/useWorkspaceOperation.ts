import { useLayoutEffect, useRef, useState } from "react";

export type IsCurrent = () => boolean;
export interface OperationScope {
  /** Still on the same open schedule (ignores shift selection changes). */
  readonly isPlanCurrent: IsCurrent;
  /** Still on the same open schedule and same selected shift. */
  readonly isSelectionCurrent: IsCurrent;
}
export type RunOperation = (
  work: (isCurrent: IsCurrent, scope: OperationScope) => Promise<void>,
) => Promise<void>;

// Schedule lifecycle changes and shift edits share a single write guard.
// Plan-level work (batch edits, background note saves) checks `isPlanCurrent`
// while inspector-scoped work checks `isSelectionCurrent`.
export function useWorkspaceOperation(scheduleId: string, selectedId: string) {
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const planOperation = useRef(0);
  const selectionOperation = useRef(0);
  useLayoutEffect(() => {
    planOperation.current += 1;
    return () => {
      planOperation.current += 1;
    };
  }, [scheduleId]);
  useLayoutEffect(() => {
    selectionOperation.current += 1;
    return () => {
      selectionOperation.current += 1;
    };
  }, [scheduleId, selectedId]);

  const run: RunOperation = async (work) => {
    if (active.current) return;
    active.current = true;
    const planSerial = planOperation.current;
    const selectionSerial = selectionOperation.current;
    setBusy(true);
    try {
      const isPlanCurrent = () => planOperation.current === planSerial;
      const isSelectionCurrent = () =>
        selectionOperation.current === selectionSerial;
      await work(isSelectionCurrent, { isPlanCurrent, isSelectionCurrent });
    } finally {
      active.current = false;
      setBusy(false);
    }
  };

  return { busy, run };
}
