import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { LockIcon, NoteIcon } from "../components/icons";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionLabel,
  positionDescriptionWithSlot,
  positionName,
  positionWithSlot,
  shiftClock,
} from "../lib/board";
import type { ShiftBridge } from "../lib/circadian";
import { firstEscape } from "../lib/dialogFocus";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { displayFriendlyDate } from "../lib/localDate";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { Assignment } from "../lib/schedules";
import type { FatigueHighlight } from "../lib/schedulingPolicy";
import type { BoardView, BoardHorizon } from "./useBoardPreferences";

export { LockIcon, NoteIcon };

// Mount only the active card's details. A full board can contain hundreds of
// shifts. They sit outside the table, because anything added inside a cell
// makes the browser lay out every row of it again.
function ShiftDetails({
  id,
  anchor,
  children,
  dismiss,
}: {
  id: string;
  anchor: RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    const wrap = anchor.current;
    if (!card || !wrap) return;
    let frame = 0;
    function position() {
      frame = 0;
      if (!card || !wrap) return;
      const rect = wrap.getBoundingClientRect();
      // Sticky headers, staff names and coverage can cover a shift even
      // while its rectangle is still inside the board's scroll area.
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      if (!wrap.contains(center)) {
        dismiss();
        return;
      }
      const height = card.offsetHeight;
      const left = Math.min(
        window.innerWidth - card.offsetWidth - 8,
        rect.left,
      );
      const above = rect.top - height - 6;
      const below = rect.bottom + 6;
      card.style.left = Math.max(8, left) + "px";
      card.style.top =
        Math.max(
          8,
          above >= 8 ? above : Math.min(below, window.innerHeight - height - 8),
        ) + "px";
    }
    position();
    function reposition() {
      if (!frame) frame = requestAnimationFrame(position);
    }
    function escape(event: KeyboardEvent) {
      if (
        firstEscape(event) &&
        !document.querySelector(
          "dialog[open], :popover-open, .ws-tool-bar, .board-floating-dock",
        )
      ) {
        event.preventDefault();
        dismiss();
      }
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("dragstart", dismiss);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("dragstart", dismiss);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [anchor, dismiss]);
  return createPortal(
    <div ref={ref} id={id} role="tooltip" className="magnet-hover-card">
      {children}
    </div>,
    document.body,
  );
}

export const Magnet = memo(function Magnet({
  assignment,
  rowLabel,
  compactLabel,
  view,
  selected,
  multiSelected = false,
  horizon = "1w",
  previewHolder,
  isMoving = false,
  draggable = false,
  isDragging = false,
  isSwapSource = false,
  issueSeverity,
  issueMessages,
  fatigueHighlight,
  circadianBridge,
  onSelect,
  onMultiToggle,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onDropOnCard,
  onDropBenchEmployee,
  onKeyDown,
  ring,
  stamping = false,
  outside,
  clickLocks,
}: {
  assignment: Assignment;
  rowLabel: string;
  compactLabel: string | undefined;
  view: BoardView;
  selected: boolean;
  multiSelected?: boolean | undefined;
  horizon?: BoardHorizon;
  /** The destination of a proposed move. The shift still has its old holder. */
  previewHolder?: string;
  isMoving?: boolean;
  draggable?: boolean | undefined;
  isDragging?: boolean | undefined;
  isSwapSource?: boolean | undefined;
  issueSeverity?: "error" | "warning" | undefined;
  issueMessages?: readonly string[] | undefined;
  fatigueHighlight?: FatigueHighlight | undefined;
  circadianBridge?: ShiftBridge | undefined;
  onSelect?: ((assignment: Assignment) => void) | undefined;
  onMultiToggle?:
    ((assignment: Assignment, range?: boolean) => void) | undefined;
  onContextMenu?:
    | ((e: React.MouseEvent<HTMLButtonElement>, a: Assignment) => void)
    | undefined;
  onDragStart?: ((assignment: Assignment) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
  onDropOnCard?: ((target: Assignment) => void) | undefined;
  onDropBenchEmployee?:
    ((shift: Assignment, employeeId: string) => void) | undefined;
  onKeyDown?:
    | ((e: ReactKeyboardEvent<HTMLButtonElement>, a: Assignment) => void)
    | undefined;
  /** Needs a look or just changed. */
  ring?: "flag" | "changed" | undefined;
  /** A click just put this card under the pointer, and the next one follows. */
  stamping?: boolean;
  /** Why a shift of another schedule cannot be changed on this board. */
  outside?: string | undefined;
  /** On the draft board a click toggles the lock, or inspects an open shift. */
  clickLocks?: boolean | undefined;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);
  const tooltipId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const clearHoverTimer = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };
  useEffect(() => clearHoverTimer, []);
  const closeDetails = () => {
    clearHoverTimer();
    setShowDetails(false);
  };
  const isPreview = previewHolder !== undefined;
  const open = !isPreview && isOpen(assignment);
  const inspectsOpen = clickLocks && open;
  const noteText = assignment.notes?.trim() ?? "";
  const hasNote = Boolean(noteText);
  const startsNextDay = assignment.coverage_start_offset_snapshot === 1;
  const crossesMidnight =
    assignment.coverage_end_offset_snapshot >
    assignment.coverage_start_offset_snapshot;
  const isNight = assignment.shift_night_snapshot || crossesMidnight;
  const canDragCard = draggable && !assignment.locked;
  const position = positionLabel(assignment);
  const staffName = previewHolder ?? employeeLabel(assignment);
  const clock = shiftClock(assignment);
  const showPosition = view === "employees" || open;
  // A position can have a new code on an extra shift or a neighboring week.
  const differentCode = !showPosition && position !== rowLabel;
  const title = showPosition ? position : staffName;
  const description = [
    positionDescriptionWithSlot(assignment),
    assignment.shift_name_snapshot,
    assignment.shift_name_snapshot.includes(clock) ? null : clock,
    startsNextDay ? "starts next day" : null,
    crossesMidnight ? "overnight" : isNight ? "night shift" : null,
    dayTitle(assignment.schedule_date),
    open ? "open shift" : staffName,
    assignment.locked ? "locked" : null,
    hasNote ? "has note" : null,
    outside,
    isMoving ? "would move" : null,
    ring === "changed" ? "just changed" : null,
    multiSelected ? "in the selection" : null,
    issueSeverity === "error"
      ? "has blocking error"
      : issueSeverity === "warning"
        ? "has rule warning"
        : ring === "flag"
          ? "needs a look"
          : null,
  ]
    .filter(Boolean)
    .join(", ");

  const label = compactLabel ?? title;
  const shiftName = showDetails
    ? assignment.shift_name_snapshot.replace(clock, "").trim()
    : "";
  const fullPosition = showDetails ? positionName(assignment) : position;
  const clippedNote =
    noteText.length > 110 ? `${noteText.slice(0, 107)}…` : noteText;

  // Single trailing status slot inside button bounds:
  // priority ! > ▲ > ✓ > Lock > Note (never paints over shift clocks).
  const locked = assignment.locked && !outside;
  const statusMark =
    issueSeverity === "error" ? (
      <span className="sb-card-status is-error" aria-hidden="true">
        !
      </span>
    ) : issueSeverity === "warning" ? (
      <span className="sb-card-status is-warning" aria-hidden="true">
        ▲
      </span>
    ) : multiSelected ? (
      <span className="sb-card-status is-selected" aria-hidden="true">
        ✓
      </span>
    ) : locked ? (
      <span className="sb-card-status is-icon" aria-hidden="true">
        <LockIcon />
      </span>
    ) : hasNote ? (
      <span className="sb-card-status is-icon" aria-hidden="true">
        <NoteIcon />
      </span>
    ) : null;
  const content = (
    <>
      <span className="sb-card-main">
        <b className={compactLabel && label.length > 2 ? "sb-code" : undefined}>
          {isMoving && horizon !== "4w" && horizon !== "6w" && (
            <span className="sb-was">was </span>
          )}
          {differentCode && (
            <span className="sb-captured-code">{position}</span>
          )}
          {label}
          {startsNextDay && <sup className="starts-next-day">+1d</sup>}
        </b>
        {(horizon === "1w" || horizon === "2w") && <small>{clock}</small>}
        {circadianBridge && (horizon === "1w" || horizon === "2w") && (
          <span
            className={`sb-bridge-pill is-${circadianBridge.severity}`}
            title={circadianBridge.detail}
          >
            {circadianBridge.label}
            {circadianBridge.suffix && <span>{circadianBridge.suffix}</span>}
          </span>
        )}
      </span>
      {statusMark}
    </>
  );
  const className = [
    "sb-card tod-card",
    timeOfDayClass[timeOfDayOf(assignment)],
    differentCode && "has-captured-code",
    isPreview && "is-preview",
    isMoving && "is-moving",
    open && "is-open",
    outside && "is-elsewhere",
    locked && "is-locked",
    (issueSeverity || ring === "flag") && "is-flagged",
    ring === "changed" && "is-changed",
    multiSelected && "is-multi-selected",
    fatigueHighlight && "is-fatigue",
    canDragCard && "is-draggable",
    isDragging && "is-dragging",
    isSwapSource && "is-swap-target",
  ]
    .filter(Boolean)
    .join(" ");
  const previewKey = isPreview
    ? `${assignment.id}:${assignment.revision}:${issueSeverity ?? ""}`
    : undefined;
  if (!onSelect && !outside)
    return (
      <div
        className="sb-card-wrap"
        data-card-id={isPreview ? undefined : assignment.id}
        data-card-rev={isPreview ? undefined : assignment.revision}
        data-preview-key={previewKey}
      >
        <span
          className={className}
          title={isPreview ? `Proposed: ${description}` : description}
        >
          {content}
        </span>
      </div>
    );
  const hasExtraTooltip = Boolean(
    hasNote ||
    (issueSeverity && issueMessages && issueMessages.length > 0) ||
    circadianBridge ||
    fatigueHighlight ||
    outside,
  );
  const buttonEl = (
    <button
      type="button"
      className={className}
      data-assignment-id={assignment.id}
      data-board-key={
        onKeyDown || outside ? "shift-" + assignment.id : undefined
      }
      tabIndex={onKeyDown || outside ? -1 : undefined}
      aria-pressed={
        outside || inspectsOpen
          ? undefined
          : clickLocks
            ? assignment.locked
            : selected
      }
      aria-expanded={inspectsOpen ? selected : undefined}
      aria-disabled={outside ? true : undefined}
      aria-label={description}
      aria-describedby={showDetails && hasExtraTooltip ? tooltipId : undefined}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) {
          clearHoverTimer();
          setShowDetails(true);
        }
      }}
      onBlur={closeDetails}
      draggable={canDragCard}
      onDragStart={(e) => {
        if (!canDragCard) {
          e.preventDefault();
          return;
        }
        closeDetails();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(
          "application/x-shifthappens-shift",
          assignment.id,
        );
        onDragStart?.(assignment);
      }}
      onDragEnd={() => onDragEnd?.()}
      onDragOver={(e) => {
        if (
          open &&
          !assignment.locked &&
          onDropBenchEmployee &&
          e.dataTransfer.types.includes(
            "application/x-shifthappens-bench-employee",
          )
        ) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          e.currentTarget.setAttribute("data-bench-over", "true");
          return;
        }
        // A card is a swap target. Never fall through to the cell's
        // single-shift reassignment when a swap isn't possible.
        e.stopPropagation();
        if (!onDropOnCard || assignment.locked) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        e.currentTarget.setAttribute("data-swap-over", "true");
      }}
      onDragLeave={(e) => {
        if (
          e.relatedTarget instanceof Node &&
          e.currentTarget.contains(e.relatedTarget)
        )
          return;
        e.currentTarget.removeAttribute("data-bench-over");
        e.currentTarget.removeAttribute("data-swap-over");
      }}
      onDrop={(e) => {
        e.currentTarget.removeAttribute("data-bench-over");
        e.currentTarget.removeAttribute("data-swap-over");
        if (open && !assignment.locked && onDropBenchEmployee) {
          const empId = e.dataTransfer.getData(
            "application/x-shifthappens-bench-employee",
          );
          if (empId) {
            e.preventDefault();
            e.stopPropagation();
            onDropBenchEmployee(assignment, empId);
            return;
          }
        }
        e.preventDefault();
        e.stopPropagation();
        if (!onDropOnCard || assignment.locked) return;
        onDropOnCard(assignment);
      }}
      onKeyDown={onKeyDown ? (e) => onKeyDown(e, assignment) : undefined}
      onContextMenu={
        onContextMenu
          ? (e) => {
              closeDetails();
              onContextMenu(e, assignment);
            }
          : undefined
      }
      onClick={(e) => {
        closeDetails();
        if ((e.ctrlKey || e.metaKey || e.shiftKey) && onMultiToggle) {
          e.preventDefault();
          onMultiToggle(assignment, e.shiftKey);
          return;
        }
        onSelect?.(assignment);
      }}
    >
      {content}
    </button>
  );

  return (
    <div
      ref={wrap}
      className="sb-card-wrap"
      data-card-id={isPreview ? undefined : assignment.id}
      data-card-rev={isPreview ? undefined : assignment.revision}
      data-preview-key={previewKey}
      onMouseEnter={(event) => {
        if (event.buttons || (stamping && ring === "changed")) return;
        clearHoverTimer();
        hoverTimerRef.current = window.setTimeout(() => {
          hoverTimerRef.current = null;
          setShowDetails(true);
        }, 450);
      }}
      onMouseLeave={closeDetails}
    >
      {buttonEl}
      {showDetails && !isDragging && (
        <ShiftDetails id={tooltipId} anchor={wrap} dismiss={closeDetails}>
          <div className="magnet-hover-head">
            <strong>
              {positionWithSlot(assignment)} · {open ? "Open shift" : staffName}
            </strong>
            <span className="display">
              {formatHours(assignment.shift_paid_minutes_snapshot)}
            </span>
          </div>
          <p className="magnet-hover-date">
            {displayFriendlyDate(assignment.schedule_date)} ·{" "}
            {boardShiftClock(assignment)}
            {shiftName && shiftName !== position ? ` · ${shiftName}` : ""}
            {fullPosition !== position && fullPosition !== shiftName
              ? ` · ${fullPosition}`
              : ""}
            {assignment.locked ? " · Locked" : ""}
            {isMoving ? " · Would move" : ""}
          </p>
          {issueSeverity && issueMessages && issueMessages.length > 0 && (
            <div
              className={`magnet-hover-issue ${issueSeverity === "error" ? "is-error" : "is-warn"}`}
            >
              {issueMessages.slice(0, 2).map((msg, i) => (
                <p key={i}>{msg}</p>
              ))}
              {issueMessages.length > 2 && (
                <p className="magnet-hover-hint">
                  +{issueMessages.length - 2} more{" "}
                  {issueMessages.length - 2 === 1 ? "issue" : "issues"}
                </p>
              )}
            </div>
          )}
          {circadianBridge && <p>{circadianBridge.detail}</p>}
          {fatigueHighlight && (
            <div
              className={`magnet-hover-issue ${fatigueHighlight.kind === "clopening" ? "is-error" : "is-warn"}`}
            >
              <p>{fatigueHighlight.detail}</p>
            </div>
          )}
          {hasNote && <p className="magnet-hover-note">“{clippedNote}”</p>}
          {outside && (
            <p className="magnet-hover-hint">
              {outside}. Open that schedule to edit.
            </p>
          )}
        </ShiftDetails>
      )}
    </div>
  );
});
