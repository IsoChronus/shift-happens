import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type { Assignment, Schedule } from "../lib/schedules";
import type { AssignmentIndex } from "../lib/board";
import { announce } from "../lib/announce";
import { firstEscape, hasPrimaryModifier } from "../lib/dialogFocus";
import type { Candidate, Candidates } from "../lib/scheduleEditor";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import type { BoardView } from "./useBoardPreferences";

type ShiftAction = (shift: Assignment) => void;

export function useBoardInteractions({
  boardRef,
  roster,
  view,
  schedule,
  candidateRefresh,
  reviewedCandidates,
  readOnly,
  canMove = !readOnly,
  disabledRef,
  onSelect,
  onMultiToggle,
  onQuickOpen,
  onQuickLockToggle,
  onSwapShifts,
}: {
  boardRef: RefObject<HTMLDivElement | null>;
  roster: AssignmentIndex;
  view: BoardView;
  schedule: Schedule;
  candidateRefresh: number | null;
  reviewedCandidates: () => Candidates | null;
  readOnly: boolean;
  canMove?: boolean;
  /** Read when an event fires, so a save changes no card. */
  disabledRef: RefObject<boolean>;
  onSelect: ShiftAction | undefined;
  onMultiToggle?: ((shift: Assignment, range: boolean) => void) | undefined;
  onQuickOpen: ShiftAction | undefined;
  onQuickLockToggle: ShiftAction | undefined;
  onSwapShifts: ((first: Assignment, second: Assignment) => void) | undefined;
}) {
  // Drag-and-drop & keyboard swap state
  const [draggingShift, setDraggingShift] = useState<Assignment | null>(null);
  // Hover is purely visual. Moving across cells should not render the roster.
  const dragOverCell = useRef<HTMLElement | null>(null);
  const highlightDropCell = useCallback((cell: HTMLElement | null) => {
    if (dragOverCell.current === cell) return;
    dragOverCell.current?.removeAttribute("data-drag-over");
    dragOverCell.current = cell;
    cell?.setAttribute("data-drag-over", "");
  }, []);
  const [swapSelection, setKeyboardSwapSource] = useState<Assignment | null>(
    null,
  );

  const source =
    swapSelection && onSwapShifts ? roster.get(swapSelection.id) : null;
  const keyboardSwapSource =
    source && !source.locked && source.revision === swapSelection?.revision
      ? source
      : null;
  // Never restore a pending swap after returning from another tool.
  if (swapSelection && !keyboardSwapSource) setKeyboardSwapSource(null);

  const cancelButton = useRef<HTMLButtonElement>(null);
  const cancelSwap = useCallback(() => {
    setKeyboardSwapSource(null);
    announce("Swap canceled.");
    // Removing the focused banner button would strand focus on the body.
    if (
      cancelButton.current &&
      document.activeElement === cancelButton.current
    ) {
      const board = boardRef.current;
      const stop = board?.querySelector<HTMLElement>(
        'button[data-board-key][tabindex="0"]:enabled',
      );
      (stop ?? board?.querySelector<HTMLElement>(".sb-wrap"))?.focus();
    }
  }, [boardRef]);

  // A swap can span pages. Escape still cancels from the pager, filters,
  // and banner, before the workspace handles it as "close inspector".
  useEffect(() => {
    if (!keyboardSwapSource) return;
    function escape(event: KeyboardEvent) {
      // An Escape that already closed something (the card hover details, or
      // a selection) stops there; the next one cancels the swap.
      if (
        !firstEscape(event) ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      cancelSwap();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [keyboardSwapSource, cancelSwap]);

  // Position rows only support swaps. Eligibility shading is advisory while
  // dragging over employees. The editor checks again when committing a drop.
  const { data } = useAssignmentCandidates(
    schedule,
    !readOnly && view === "employees" ? draggingShift : null,
    candidateRefresh,
    { reviewed: reviewedCandidates },
  );
  const dragCandidates = useMemo(() => {
    if (!data) return null;
    const map = new Map<string, Candidate["status"]>();
    for (const c of data.candidates) map.set(c.employee_id, c.status);
    map.set("open", data.open.status);
    return map;
  }, [data]);

  const handleCardClick = useCallback(
    (a: Assignment) => {
      if (disabledRef.current) return;
      if (keyboardSwapSource) {
        if (keyboardSwapSource.id === a.id) {
          setKeyboardSwapSource(null);
          announce("Swap canceled.");
          return;
        }
        if (a.locked) {
          announce(
            "Cannot swap with a locked shift. Unlock it first or press Escape to cancel.",
          );
          return;
        }
        setKeyboardSwapSource(null);
        if (onSwapShifts) {
          onSwapShifts(keyboardSwapSource, a);
          return;
        }
      }
      onSelect?.(a);
    },
    [disabledRef, keyboardSwapSource, onSelect, onSwapShifts],
  );

  const handleCardKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>, a: Assignment) => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey) return;
      if (
        hasPrimaryModifier(e) &&
        !e.shiftKey &&
        (e.key === " " || e.code === "Space")
      ) {
        if (!disabledRef.current && canMove && onMultiToggle) {
          e.preventDefault();
          onMultiToggle(a, false);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (e.repeat && ["r", "l", "o", "s", "x"].includes(key)) return;
      if (!disabledRef.current) {
        if (key === "r") {
          e.preventDefault();
          setKeyboardSwapSource(null);
          onSelect?.(a);
          return;
        }
        if (readOnly || !canMove) return;
        if (key === "x" && onMultiToggle) {
          e.preventDefault();
          onMultiToggle(a, false);
          return;
        }
        if (key === "l" && onQuickLockToggle) {
          e.preventDefault();
          setKeyboardSwapSource(null);
          onQuickLockToggle(a);
          return;
        }
        if (key === "o" && !a.locked && !a.open_shift && onQuickOpen) {
          e.preventDefault();
          setKeyboardSwapSource(null);
          onQuickOpen(a);
          return;
        }
        if (key === "s" && onSwapShifts) {
          e.preventDefault();
          if (a.locked) {
            announce(
              "Locked shifts cannot be swapped. Press L to unlock first.",
            );
            return;
          }
          if (keyboardSwapSource) handleCardClick(a);
          else setKeyboardSwapSource(a);
        }
      }
    },
    [
      handleCardClick,
      keyboardSwapSource,
      readOnly,
      canMove,
      disabledRef,
      onSelect,
      onMultiToggle,
      onQuickLockToggle,
      onQuickOpen,
      onSwapShifts,
    ],
  );
  // Some rows show only during a drag: the open row, and staff a filter hides.
  // Scroll by as much as they push, so the dragged row stays at the pointer.
  const dragRow = useRef<HTMLElement | null>(null);
  const dragRowTop = useRef<number | null>(null);
  const holdDragRow = useCallback(() => {
    dragRowTop.current = dragRow.current?.getBoundingClientRect().top ?? null;
  }, []);
  useLayoutEffect(() => {
    const row = dragRow.current;
    const top = dragRowTop.current;
    dragRowTop.current = null;
    if (!row?.isConnected || top === null) return;
    const moved = Math.round(row.getBoundingClientRect().top - top);
    if (moved) row.closest(".sb-wrap")?.scrollBy(0, moved);
  }, [draggingShift]);
  const startCardDrag = useCallback(
    (shift: Assignment) => {
      dragRow.current =
        boardRef.current
          ?.querySelector(`[data-assignment-id="${CSS.escape(shift.id)}"]`)
          ?.closest("tr") ?? null;
      holdDragRow();
      setKeyboardSwapSource(null);
      setDraggingShift(shift);
    },
    [boardRef, holdDragRow],
  );
  const endCardDrag = useCallback(() => {
    holdDragRow();
    setDraggingShift(null);
    highlightDropCell(null);
  }, [highlightDropCell, holdDragRow]);
  function dragOverTarget(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    highlightDropCell(event.currentTarget);
  }
  function leaveTarget(event: DragEvent<HTMLElement>) {
    if (dragOverCell.current === event.currentTarget) highlightDropCell(null);
  }
  const dropOnCard = useCallback(
    (target: Assignment) => {
      if (!draggingShift || draggingShift.id === target.id || !onSwapShifts)
        return;
      endCardDrag();
      if (!disabledRef.current) onSwapShifts(draggingShift, target);
    },
    [disabledRef, draggingShift, endCardDrag, onSwapShifts],
  );

  return {
    draggingShift,
    dragCandidates,
    keyboardSwapSource,
    startSwap: setKeyboardSwapSource,
    cancelButton,
    cancelSwap,
    handleCardClick,
    handleCardKeyDown,
    startCardDrag,
    endCardDrag,
    dragOverTarget,
    leaveTarget,
    dropOnCard,
  };
}
