import { useState } from "react";
import { CopyButton } from "../components/CopyPath";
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
import { Confirmation } from "../RecordControls";
import type {
  TwoPersonMove,
  TwoPersonMoves,
} from "../schedule/useTwoPersonMoves";

interface DominoArcCanvasProps {
  readonly target: Assignment;
  readonly onPreview?: (id: string) => void;
  readonly onPick?: (id: string) => void;
  readonly recordsSickLeave?: boolean;
  readonly contacts?: ReadonlyMap<string, string> | null;
  readonly names?: ReadonlyMap<string, string>;
  readonly shiftWhen?: string;
  readonly confirmApply?: boolean;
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
  contacts,
  names,
  shiftWhen,
  confirmApply = false,
  onApplyDomino,
}: DominoArcCanvasProps) {
  const [selectedId, setSelectedId] = useState("");
  const [confirming, setConfirming] = useState<TwoPersonMove | null>(null);
  const chains = moves.list;
  const activeChain =
    chains.find((chain) => chain.id === selectedId) ?? chains[0];
  if (!activeChain) return null;

  const targetTitle = positionWithSlot(target);
  const targetDay = dayTitle(target.schedule_date);
  const empBId = activeChain.cover.employeeId;
  const empAId = activeChain.shiftA.assigned_employee_id ?? "";
  const phoneB = contacts?.get(empBId);
  const phoneA = contacts?.get(empAId);
  const shortB = names?.get(empBId) ?? activeChain.empBName;
  const shortA = names?.get(empAId) ?? activeChain.empAName;
  const whenA = `${dayTitle(activeChain.shiftA.schedule_date)}, ${boardShiftClock(activeChain.shiftA)}`;
  const whenTarget = shiftWhen ?? `${targetDay}, ${boardShiftClock(target)}`;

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
            <h4>2-person swap (no overtime)</h4>
            <p className="fine-print">
              Relieves {activeChain.empAName} of{" "}
              {positionDescriptionWithSlot(activeChain.shiftA)} (
              {dayTitle(activeChain.shiftA.schedule_date)}) so neither person
              triggers overtime.
            </p>
          </div>
          {chains.length > 1 && (
            <div className="cluster" role="group" aria-label="Swap option">
              {chains.map((chain) => (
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
                  {names?.get(chain.cover.employeeId) ?? chain.empBName} +{" "}
                  {names?.get(chain.shiftA.assigned_employee_id ?? "") ??
                    chain.empAName}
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
            {(phoneB || contacts) && (
              <span className="domino-contact-row">
                {phoneB && <span className="co-contact">{phoneB}</span>}
                <CopyButton
                  className="btn btn-sm btn-quiet"
                  label="Copy text"
                  copied="Copied"
                  announcement={`Copied outreach message for ${activeChain.empBName}.`}
                  text={`Hi ${shortB}, could you cover ${positionLabel(activeChain.shiftA)} on ${whenA}? Please let me know if that works.`}
                />
              </span>
            )}
          </li>
          <li>
            <span className="tag">2. Move</span>
            <strong>{activeChain.empAName}</strong> moves to{" "}
            <b title={positionTitleWithSlot(target)}>{targetTitle}</b> (
            {targetDay}) · {formatHours(activeChain.aWeeklyBefore)} →{" "}
            {formatHours(activeChain.aWeeklyAfter)}
            {(phoneA || contacts) && (
              <span className="domino-contact-row">
                {phoneA && <span className="co-contact">{phoneA}</span>}
                <CopyButton
                  className="btn btn-sm btn-quiet"
                  label="Copy text"
                  copied="Copied"
                  announcement={`Copied outreach message for ${activeChain.empAName}.`}
                  text={`Hi ${shortA}, if ${shortB} covers your ${positionLabel(activeChain.shiftA)} shift on ${whenA}, could you move to ${positionLabel(target)} on ${whenTarget}?`}
                />
              </span>
            )}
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
            aria-haspopup={confirmApply ? "dialog" : undefined}
            onClick={() => {
              if (busy || moves.isOld) return;
              if (confirmApply) setConfirming(activeChain);
              else onApplyDomino(activeChain);
            }}
          >
            Apply 2-person swap
          </button>
        </div>
      </div>
      {confirming && (
        <Confirmation
          title="Apply this 2-person swap?"
          confirmLabel="Apply 2-person swap"
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const chain = confirming;
            setConfirming(null);
            onApplyDomino(chain);
          }}
        >
          <p>
            <strong>{confirming.empBName}</strong> will take{" "}
            {positionLabel(confirming.shiftA)} ({whenA}), and{" "}
            <strong>{confirming.empAName}</strong> will move to {targetTitle} (
            {whenTarget}).
          </p>
        </Confirmation>
      )}
    </section>
  );
}

export const DominoArcCanvas = TwoPersonMoveCard;
