import { useState } from "react";
import {
  boardShiftClock,
  positionDescriptionWithSlot,
  positionLabel,
  positionTitleWithSlot,
  positionWithSlot,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import type {
  TwoPersonMove,
  TwoPersonMoves,
} from "../schedule/useTwoPersonMoves";

interface DominoArcCanvasProps {
  readonly target: Assignment;
  readonly onPreview?: (id: string) => void;
  readonly onPick?: (id: string) => void;
  readonly recordsSickLeave?: boolean;
  readonly moves: TwoPersonMoves;
  readonly busy: boolean;
  readonly onApplyDomino: (chain: TwoPersonMove) => void;
}

/** Preview and apply the same pair, even when refreshed options change order. */
export function TwoPersonMoveCard({
  target,
  moves,
  busy,
  onPreview,
  onPick,
  recordsSickLeave,
  onApplyDomino,
}: DominoArcCanvasProps) {
  const [selectedId, setSelectedId] = useState("");
  const chains = moves.list;
  const activeChain =
    chains.find((chain) => chain.id === selectedId) ?? chains[0];
  if (!activeChain) return null;

  const targetTitle = positionWithSlot(target);
  const targetDay = dayTitle(target.schedule_date);

  return (
    <section
      className="domino-canvas"
      aria-label="Two-person moves"
      onMouseEnter={() => onPreview?.(activeChain.id)}
      onMouseLeave={() => onPreview?.("")}
      onFocus={() => onPreview?.(activeChain.id)}
      onBlur={() => onPreview?.("")}
    >
      <div className="domino-arc-card">
        <div className="domino-arc-head">
          <div>
            <h4>2-person zero-overtime chain</h4>
            <p className="fine-print">
              Relieves {activeChain.empAName} of{" "}
              {positionDescriptionWithSlot(activeChain.shiftA)} (
              {dayTitle(activeChain.shiftA.schedule_date)}) so neither person
              triggers overtime.
            </p>
          </div>
          {chains.length > 1 && (
            <div className="cluster" role="group" aria-label="Chain option">
              {chains.map((chain, idx) => (
                <button
                  key={chain.id}
                  type="button"
                  className={`pill${chain.id === activeChain.id ? " is-selected" : ""}`}
                  aria-pressed={chain.id === activeChain.id}
                  onClick={() => {
                    setSelectedId(chain.id);
                    onPick?.(chain.id);
                    onPreview?.(chain.id);
                  }}
                >
                  Option {idx + 1}
                </button>
              ))}
            </div>
          )}
        </div>

        <ol className="domino-vertical-steps">
          <li>
            <span className="tag">1. Cover</span>
            <strong>{activeChain.empBName}</strong> takes{" "}
            <b title={positionTitleWithSlot(activeChain.shiftA)}>
              {positionLabel(activeChain.shiftA)}
            </b>{" "}
            ({dayTitle(activeChain.shiftA.schedule_date)}{" "}
            {boardShiftClock(activeChain.shiftA)}) ·{" "}
            {formatHours(activeChain.cover.hoursBefore)} →{" "}
            {formatHours(activeChain.cover.hoursAfter)}
          </li>
          <li>
            <span className="tag">2. Move</span>
            <strong>{activeChain.empAName}</strong> moves to{" "}
            <b title={positionTitleWithSlot(target)}>{targetTitle}</b> (
            {targetDay}) · {formatHours(activeChain.aWeeklyBefore)} →{" "}
            {formatHours(activeChain.aWeeklyAfter)}
          </li>
        </ol>
        <div className="domino-arc-foot">
          <span className="fine-print">
            {recordsSickLeave && target.assigned_employee_id
              ? "Undo can restore both shifts after you change the absence in Time off."
              : "Ctrl+Z undoes both assignments together."}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            aria-disabled={busy || moves.isOld || undefined}
            onClick={() => {
              if (!busy && !moves.isOld) onApplyDomino(activeChain);
            }}
          >
            Apply 2-person move
          </button>
        </div>
      </div>
    </section>
  );
}

export const DominoArcCanvas = TwoPersonMoveCard;
