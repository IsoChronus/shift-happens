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
import type {
  TwoPersonMove,
  TwoPersonMoves,
} from "../schedule/useTwoPersonMoves";

function ContactLink({ value }: { value: string }) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/[^+\d]/g, "");
  const href = trimmed.includes("@")
    ? `mailto:${trimmed}`
    : digits.length >= 7
      ? `tel:${digits}`
      : null;
  return href ? (
    <a className="co-contact" href={href}>
      {trimmed}
    </a>
  ) : (
    <span className="co-contact">{trimmed}</span>
  );
}

interface DominoArcCanvasProps {
  readonly target: Assignment;
  readonly onPreview?: (id: string) => void;
  readonly onPick?: (id: string) => void;
  readonly recordsSickLeave?: boolean;
  /** Stable key for the exact sick-leave employee and interval being submitted. */
  readonly sickLeaveKey?: string;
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
  sickLeaveKey = "",
  contacts,
  names,
  shiftWhen,
  confirmApply = false,
  onApplyDomino,
}: DominoArcCanvasProps) {
  const [selectedId, setSelectedId] = useState("");
  const [confirming, setConfirming] = useState<{
    readonly key: string;
    readonly list: readonly TwoPersonMove[];
  } | null>(null);
  const chains = moves.list;
  const activeChain =
    chains.find((chain) => chain.id === selectedId) ?? chains[0];
  const currentKey = activeChain
    ? [
        activeChain.id,
        `${target.id}@${target.revision}`,
        `${activeChain.shiftA.id}@${activeChain.shiftA.revision}`,
        activeChain.cover.employeeId,
        activeChain.shiftA.assigned_employee_id ?? "",
        recordsSickLeave ? "1" : "0",
        sickLeaveKey,
      ].join("|")
    : "";
  const isConfirming =
    confirming !== null &&
    activeChain !== undefined &&
    !moves.isOld &&
    confirming.list === chains &&
    confirming.key === currentKey;
  if (confirming !== null && !isConfirming) setConfirming(null);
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
          <p className="fine-print">
            Relieves {activeChain.empAName} of{" "}
            {positionDescriptionWithSlot(activeChain.shiftA)} (
            {dayTitle(activeChain.shiftA.schedule_date)}) so neither person
            triggers overtime.
          </p>
          {chains.length > 1 && (
            <div className="cluster" role="group" aria-label="Swap option">
              {chains.map((chain) => (
                <button
                  key={chain.id}
                  type="button"
                  className={`pill${chain.id === activeChain.id ? " is-selected" : ""}`}
                  aria-pressed={chain.id === activeChain.id}
                  onClick={() => {
                    setConfirming(null);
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
            {phoneB && (
              <span className="domino-contact-row">
                <ContactLink value={phoneB} />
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
            {phoneA && (
              <span className="domino-contact-row">
                <ContactLink value={phoneA} />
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
        {isConfirming ? (
          <div
            className="notice notice-warn cluster domino-arc-foot"
            role="status"
          >
            <span>
              Assign <strong>{activeChain.empBName}</strong> to{" "}
              {positionLabel(activeChain.shiftA)} ({whenA}) and move{" "}
              <strong>{activeChain.empAName}</strong> to {targetTitle} (
              {whenTarget})
              {recordsSickLeave ? ", and record approved sick time off" : ""}?
            </span>
            <div className="cluster">
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setConfirming(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy || moves.isOld}
                onClick={() => {
                  if (busy || moves.isOld || !isConfirming) return;
                  setConfirming(null);
                  onApplyDomino(activeChain);
                }}
              >
                Confirm swap
              </button>
            </div>
          </div>
        ) : (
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
                if (busy || moves.isOld) return;
                if (confirmApply)
                  setConfirming({ key: currentKey, list: chains });
                else onApplyDomino(activeChain);
              }}
            >
              Apply 2-person swap
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export const DominoArcCanvas = TwoPersonMoveCard;
