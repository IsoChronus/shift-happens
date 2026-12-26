import { useAnnouncement } from "../lib/announce";
import {
  positionLabel,
  positionTitleWithSlot,
  positionWithSlot,
  boardShiftClock,
  shiftKind,
} from "../lib/board";
import {
  noFreeCandidates,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { formatHours } from "../lib/duration";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";

/** "2 ready, 2 with a trade-off." */
function answer(ranked: readonly RankedCandidate[]) {
  const count = (tone: RankedCandidate["tone"]) =>
    ranked.filter((person) => person.tone === tone).length;
  const ready = count("ready");
  const caution = count("caution");
  if (ready)
    return caution
      ? `${ready} ready, ${caution} with a trade-off.`
      : `${ready} ready.`;
  return caution
    ? `Nobody is free without a trade-off, ${caution} with one.`
    : noFreeCandidates(ranked);
}

/** Above the board while it shows who can take an open shift. */
export function GapBar({
  row,
  others,
  ranked,
  error,
  onRetry,
  onChoose,
  onList,
  onClose,
}: {
  row: Assignment;
  /** The other open shifts in the same part of that day. */
  others: readonly Assignment[];
  /** Null until the check is back. */
  ranked: readonly RankedCandidate[] | null;
  error: string;
  onRetry: () => void;
  onChoose: (shift: Assignment) => void;
  onList: () => void;
  onClose: () => void;
}) {
  const counts = !error && ranked ? answer(ranked) : null;
  useAnnouncement(counts, "polite", ranked);
  return (
    <section className="ask-bar gap-bar" aria-labelledby="gap-title">
      <h2 id="gap-title" tabIndex={-1}>
        Who can take the {shiftKind(row)} shift on {dayTitle(row.schedule_date)}
        ?
      </h2>
      <p>
        {positionLabel(row)} {boardShiftClock(row)},{" "}
        {formatHours(row.shift_paid_minutes_snapshot)} paid.{" "}
        {error
          ? "Could not check who can work it."
          : (counts ?? "Checking who can work it…")}
      </p>
      {error && (
        <button
          type="button"
          className="btn btn-sm"
          onClick={(event) => {
            focusNearestHeading(event);
            onRetry();
          }}
        >
          Try again
        </button>
      )}
      {others.length > 0 && (
        <span className="gap-bar-others">
          Also open:
          {others.map((shift) => (
            <button
              key={shift.id}
              type="button"
              title={positionTitleWithSlot(shift)}
              className="btn btn-sm"
              onClick={() => onChoose(shift)}
            >
              {positionWithSlot(shift)} {boardShiftClock(shift)}
            </button>
          ))}
        </span>
      )}
      <span className="gap-bar-actions push">
        <button
          type="button"
          className="btn btn-sm"
          onClick={onList}
          title="Open the full shift inspector, including 2-person zero-overtime moves"
        >
          {ranked && ranked.every((p) => p.tone !== "ready")
            ? "Show 2-person moves & list"
            : "List & 2-person moves"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title="Back to everyone (Esc)"
          onClick={onClose}
        >
          Back to everyone
        </button>
      </span>
    </section>
  );
}
