import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  batchEditApplies,
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionTitleWithSlot,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { hoursChange } from "../lib/candidateRanking";
import { dayTitle } from "../lib/handoffWeeks";
import type { Candidates } from "../lib/scheduleEditor";
import { useQuickCovers } from "./quickCovers";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { timeOfDayOf } from "../lib/timeOfDay";
import type { DayCoverage } from "./boardCoverage";
import type { CellGhost } from "./useAvailabilityOverlay";

export type BoardMenuState =
  | {
      kind: "shift";
      x: number;
      y: number;
      assignment: Assignment;
    }
  | {
      kind: "staff";
      x: number;
      y: number;
      employeeId: string;
      employeeName: string;
    }
  | {
      kind: "empty";
      x: number;
      y: number;
      employeeId: string;
      employeeName: string;
      date: string;
      ghostKind?: CellGhost["kind"] | undefined;
      openOnDay: readonly Assignment[];
    };

/**
 * Cursor-anchored context menu for shifts, staff rows, and empty cells.
 * Stays inside the viewport, closes on Escape, Tab, or an outside click, and
 * shows the card shortcuts beside the matching actions.
 */
export function BoardContextMenu({
  menu,
  coverage,
  schedule,
  candidateRefresh,
  reviewedCandidates,
  roster,
  policy,
  readOnly,
  disabled,
  selectedShifts = [],
  onBatchEdit,
  onClearSelection,
  onToggleMultiSelect,
  onClose,
  onInspect,
  onStartSwap,
  onQuickOpen,
  onQuickLockToggle,
  onQuickAssign,
  onCallOff,
  onAddShift,
  onRemoveShift,
  onFocusStaff,
  onOpenPto,
  onOpenPerson,
}: {
  menu: BoardMenuState;
  coverage: ReadonlyMap<string, DayCoverage>;
  schedule: Schedule;
  candidateRefresh: number | null;
  reviewedCandidates: () => Candidates | null;
  roster?: AssignmentIndex | undefined;
  policy?: SchedulingPolicy | undefined;
  readOnly: boolean;
  disabled: boolean;
  selectedShifts?: readonly Assignment[] | undefined;
  onBatchEdit?:
    | ((
        targets: readonly Assignment[],
        kind: "lock" | "unlock" | "open",
      ) => void)
    | undefined;
  onClearSelection?: (() => void) | undefined;
  onToggleMultiSelect?: ((a: Assignment) => void) | undefined;
  onClose: () => void;
  onInspect: (a: Assignment, employeeId?: string) => void;
  onStartSwap?: ((a: Assignment) => void) | undefined;
  onQuickOpen?: ((a: Assignment) => void) | undefined;
  onQuickLockToggle?: ((a: Assignment) => void) | undefined;
  onQuickAssign?: ((a: Assignment, employeeId: string) => void) | undefined;
  onCallOff?: ((employeeId: string, shiftId?: string) => void) | undefined;
  onAddShift?: ((date: string, employeeId: string) => void) | undefined;
  onRemoveShift?: ((a: Assignment) => void) | undefined;
  onFocusStaff: (employeeId: string, displayName: string) => void;
  onOpenPto: (employeeId: string, date?: string) => void;
  onOpenPerson?: ((employeeId: string) => void) | undefined;
}) {
  function result(shift: Assignment, change: 1 | -1) {
    const time = timeOfDayOf(shift);
    const period = coverage.get(shift.schedule_date)?.periods[time];
    if (!period) return null;
    return (
      <span
        className="board-ctx-pill"
        title={`${time} coverage on ${dayTitle(shift.schedule_date)} would be ${period.filled + change}/${period.total}`}
      >
        {period.filled + change}/{period.total}
      </span>
    );
  }
  const ref = useRef<HTMLDivElement>(null);
  const shiftMenuTarget =
    menu.kind === "shift" &&
    !readOnly &&
    !menu.assignment.locked &&
    onQuickAssign
      ? menu.assignment
      : null;
  const {
    options: quickCovers,
    loading: coversLoading,
    error: coverError,
  } = useQuickCovers(
    schedule,
    shiftMenuTarget,
    roster,
    policy,
    candidateRefresh,
    reviewedCandidates,
  );

  // Closing hands focus back to the cell or button that opened the menu.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const el = ref.current;
    return () => {
      const active = document.activeElement;
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (active === null || active === document.body || el?.contains(active))
      )
        opener.focus();
    };
  }, []);

  // Anchor and re-clamp when async quick-covers grow the menu height.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const margin = 8;
    const clamp = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const left = Math.max(
        margin,
        Math.min(menu.x, window.innerWidth - w - margin),
      );
      const spaceBelow = window.innerHeight - menu.y - margin;
      const placeAbove = spaceBelow < Math.min(h, 240) && menu.y > spaceBelow;
      const top = placeAbove
        ? Math.max(margin, menu.y - h)
        : Math.max(margin, Math.min(menu.y, window.innerHeight - h - margin));
      const maxHeight = Math.max(160, window.innerHeight - top - margin);
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      el.style.maxHeight = `${Math.min(440, maxHeight)}px`;
    };
    clamp();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(clamp);
    ro.observe(el);
    return () => ro.disconnect();
  }, [menu]);

  useLayoutEffect(() => {
    ref.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, [menu]);

  // Keys follow the WAI-ARIA menu pattern. The listener runs first (window,
  // capture) and stops every key it handles, so the board's single-key
  // shortcuts ("b", "f", "/") don't fire behind the open menu.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // An app shortcut (F1, Ctrl+K) opens a dialog over the menu. Close the
      // menu first, so it neither takes the dialog's keys nor stays behind it,
      // and the dialog later returns focus to the card.
      const shortcut =
        /^F\d+$/.test(e.key) ||
        ((e.ctrlKey || e.altKey || e.metaKey) &&
          !["Control", "Alt", "AltGraph", "Meta", "Shift"].includes(e.key));
      if (shortcut || document.querySelector("dialog[open]")) {
        onClose();
        return;
      }
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const typeahead =
        !e.ctrlKey && !e.altKey && !e.metaKey && /^\S$/u.test(e.key);
      if (
        !typeahead &&
        !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      const items = [
        ...(ref.current?.querySelectorAll<HTMLButtonElement>(
          "button:not(:disabled)",
        ) ?? []),
      ];
      const at = items.findIndex((item) => item === document.activeElement);
      if (typeahead) {
        // Next item whose label starts with the typed character, wrapping.
        const key = e.key.toLocaleLowerCase();
        const label = (item: HTMLButtonElement) =>
          (item.querySelector("span")?.textContent ?? "")
            .replace(/^[^\p{L}\p{N}]+/u, "")
            .toLocaleLowerCase();
        for (let step = 1; step <= items.length; step++) {
          const item = items[(at + step) % items.length];
          if (item && label(item).startsWith(key)) {
            item.focus();
            break;
          }
        }
        return;
      }
      const next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : e.key === "ArrowDown"
              ? (at + 1) % items.length
              : (Math.max(at, 0) - 1 + items.length) % items.length;
      items[next]?.focus();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const act = (fn: () => void) => {
    onClose();
    fn();
  };
  const inBatch =
    menu.kind === "shift" &&
    selectedShifts.some((s) => s.id === menu.assignment.id);
  const showBatchMenu =
    menu.kind === "shift" &&
    !readOnly &&
    Boolean(onBatchEdit) &&
    inBatch &&
    selectedShifts.length >= 2;
  const batchLockCount = showBatchMenu
    ? selectedShifts.filter((s) => batchEditApplies("lock", s)).length
    : 0;
  const batchUnlockCount = showBatchMenu
    ? selectedShifts.filter((s) => batchEditApplies("unlock", s)).length
    : 0;
  const batchOpenCount = showBatchMenu
    ? selectedShifts.filter((s) => batchEditApplies("open", s)).length
    : 0;
  const isEmptyUnavailable =
    menu.kind === "empty" &&
    (menu.ghostKind === "pto-approved" || menu.ghostKind === "unavailable");

  return createPortal(
    <>
      <div
        className="board-ctx-backdrop"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={ref}
        className="board-ctx-menu"
        role="menu"
        aria-label="Board actions"
        style={{ left: menu.x, top: menu.y }}
      >
        {menu.kind === "shift" &&
          (showBatchMenu && onBatchEdit ? (
            <>
              <div className="board-ctx-head">
                {selectedShifts.length} selected shifts
              </div>
              {batchLockCount > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item"
                  disabled={disabled}
                  onClick={() => act(() => onBatchEdit(selectedShifts, "lock"))}
                >
                  <span>Lock {batchLockCount} selected</span>
                </button>
              )}
              {batchUnlockCount > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item"
                  disabled={disabled}
                  onClick={() =>
                    act(() => onBatchEdit(selectedShifts, "unlock"))
                  }
                >
                  <span>Unlock {batchUnlockCount} selected</span>
                </button>
              )}
              {batchOpenCount > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item is-danger"
                  disabled={disabled}
                  onClick={() => act(() => onBatchEdit(selectedShifts, "open"))}
                >
                  <span>Mark {batchOpenCount} open</span>
                </button>
              )}
              {onClearSelection && (
                <>
                  <hr className="menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="board-ctx-item"
                    onClick={() => act(onClearSelection)}
                  >
                    <span>Clear selection</span>
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <div
                className="board-ctx-head"
                title={positionTitleWithSlot(menu.assignment)}
              >
                {positionWithSlot(menu.assignment)} ·{" "}
                {isOpen(menu.assignment)
                  ? "Open shift"
                  : employeeLabel(menu.assignment)}{" "}
                ({boardShiftClock(menu.assignment)})
              </div>
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                disabled={disabled}
                onClick={() => act(() => onInspect(menu.assignment))}
              >
                <span>
                  {readOnly
                    ? "View shift details"
                    : isOpen(menu.assignment)
                      ? "Fill open shift…"
                      : "Reassign / inspect…"}
                </span>
                <kbd>R</kbd>
              </button>
              {onStartSwap && !menu.assignment.locked && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item"
                  disabled={disabled}
                  onClick={() => act(() => onStartSwap(menu.assignment))}
                >
                  <span>Swap with another shift…</span>
                  <kbd>S</kbd>
                </button>
              )}
              {!readOnly && onQuickLockToggle && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item"
                  disabled={disabled}
                  onClick={() => act(() => onQuickLockToggle(menu.assignment))}
                >
                  <span>
                    {menu.assignment.locked ? "Unlock shift" : "Lock shift"}
                  </span>
                  <kbd>L</kbd>
                </button>
              )}
              {!readOnly && onToggleMultiSelect && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item"
                  disabled={disabled}
                  onClick={() =>
                    act(() => onToggleMultiSelect(menu.assignment))
                  }
                >
                  <span>
                    {inBatch ? "Remove from selection" : "Add to selection"}
                  </span>
                  <kbd>Ctrl+Click</kbd>
                </button>
              )}
              {!readOnly &&
                !menu.assignment.locked &&
                !isOpen(menu.assignment) &&
                onQuickOpen && (
                  <button
                    type="button"
                    role="menuitem"
                    className="board-ctx-item"
                    disabled={disabled}
                    onClick={() => act(() => onQuickOpen(menu.assignment))}
                  >
                    <span>Mark open</span>
                    <span className="board-ctx-tail">
                      {result(menu.assignment, -1)}
                      <kbd>O</kbd>
                    </span>
                  </button>
                )}
              {!isOpen(menu.assignment) &&
                menu.assignment.assigned_employee_id &&
                onCallOff && (
                  <>
                    <hr className="menu-sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="board-ctx-item is-danger"
                      disabled={disabled}
                      onClick={() =>
                        act(() =>
                          onCallOff(
                            menu.assignment.assigned_employee_id!,
                            menu.assignment.id,
                          ),
                        )
                      }
                    >
                      <span>
                        Cover call-off for {employeeLabel(menu.assignment)}…
                      </span>
                    </button>
                  </>
                )}
              {!readOnly &&
                !menu.assignment.locked &&
                menu.assignment.coverage_item_id === null &&
                onRemoveShift && (
                  <button
                    type="button"
                    role="menuitem"
                    className="board-ctx-item is-danger"
                    disabled={disabled}
                    onClick={() => act(() => onRemoveShift(menu.assignment))}
                  >
                    <span>Remove added shift…</span>
                  </button>
                )}
              {shiftMenuTarget && isOpen(menu.assignment) && onQuickAssign && (
                <>
                  <hr className="menu-sep" />
                  <div className="board-ctx-subhead">
                    {coversLoading
                      ? "Checking clean covers…"
                      : "Quick-assign (clean)"}
                  </div>
                  {quickCovers?.map((person) => (
                    <button
                      key={person.employeeId}
                      type="button"
                      role="menuitem"
                      className="board-ctx-item is-accent"
                      disabled={disabled}
                      title={person.summary}
                      onClick={() =>
                        act(() =>
                          onQuickAssign(menu.assignment, person.employeeId),
                        )
                      }
                    >
                      <span>
                        Assign {person.name}{" "}
                        <span className="board-ctx-result">
                          ({hoursChange(person)})
                        </span>
                      </span>
                    </button>
                  ))}
                  {coverError && (
                    <div className="board-ctx-empty">{coverError}</div>
                  )}
                  {quickCovers?.length === 0 && (
                    <div className="board-ctx-empty">
                      No clean cover — inspect for trade-offs
                    </div>
                  )}
                </>
              )}
            </>
          ))}

        {menu.kind === "staff" && (
          <>
            <div className="board-ctx-head">{menu.employeeName}</div>
            {onCallOff && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item is-danger"
                disabled={disabled}
                onClick={() => act(() => onCallOff(menu.employeeId))}
              >
                <span>Cover a call-off…</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() =>
                act(() => onFocusStaff(menu.employeeId, menu.employeeName))
              }
            >
              <span>Filter to {menu.employeeName} only</span>
            </button>
            {onOpenPerson && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                onClick={() => act(() => onOpenPerson(menu.employeeId))}
              >
                <span>Open {menu.employeeName}’s page</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() => act(() => onOpenPto(menu.employeeId))}
            >
              <span>Time off…</span>
            </button>
          </>
        )}

        {menu.kind === "empty" && (
          <>
            <div className="board-ctx-head">
              {menu.employeeName} · {dayTitle(menu.date)}
              {isEmptyUnavailable
                ? menu.ghostKind === "pto-approved"
                  ? " · Approved PTO"
                  : " · Unavailable"
                : ""}
            </div>
            {!readOnly &&
              !isEmptyUnavailable &&
              menu.openOnDay.map((slot) => (
                <button
                  key={slot.id}
                  type="button"
                  role="menuitem"
                  className="board-ctx-item is-accent"
                  disabled={disabled}
                  onClick={() => act(() => onInspect(slot, menu.employeeId))}
                >
                  <span title={positionTitleWithSlot(slot)}>
                    Review &amp; fill: {positionWithSlot(slot)} (
                    {boardShiftClock(slot)})…
                  </span>
                  {result(slot, 1)}
                </button>
              ))}
            {!readOnly && onAddShift && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                disabled={disabled}
                onClick={() =>
                  act(() => onAddShift(menu.date, menu.employeeId))
                }
              >
                <span>+ Add extra shift…</span>
              </button>
            )}
            {!readOnly &&
              (onAddShift ||
                (!isEmptyUnavailable && menu.openOnDay.length > 0)) && (
                <hr className="menu-sep" />
              )}
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() => act(() => onOpenPto(menu.employeeId, menu.date))}
            >
              <span>
                {isEmptyUnavailable
                  ? "View time off…"
                  : "Mark PTO or unavailable…"}
              </span>
            </button>
          </>
        )}
      </div>
    </>,
    document.body,
  );
}
