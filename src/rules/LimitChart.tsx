import { plural } from "../lib/text";
import { shortRestCount, type Rest } from "./effects";

const HOURS = 7;

/** Seven whole hours centered around the current rest rule (8 h–14 h by default). */
function firstHour(hours: number) {
  if (hours >= 8 && hours <= 14) return 8;
  return Math.min(42, Math.max(0, Math.floor(hours) - 3));
}

/**
 * Compact clickable sensitivity strip showing how many rests are shorter than
 * each hour threshold. Clicking a pill updates the draft rule.
 */
export function LimitChart({
  rests,
  limit,
  onPick,
}: {
  /** Every rest the rule applies to, shortest first. */
  rests: readonly Rest[];
  /** The rule, in minutes. */
  limit: number;
  onPick: (minutes: number) => void;
}) {
  const first = firstHour(limit / 60);
  const columns = Array.from({ length: HOURS }, (_, i) => {
    const minutes = (first + i) * 60;
    return { minutes, count: shortRestCount(rests, minutes) };
  });
  const most = Math.max(0, ...columns.map(({ count }) => count));
  if (most === 0) return null;
  return (
    <figure className="rules-chart">
      <figcaption>Click an hour to test how many rests fall short</figcaption>
      <div
        className="rules-chart-strip"
        role="group"
        aria-label="Test rest thresholds"
      >
        {columns.map(({ minutes, count }) => (
          <button
            key={minutes}
            type="button"
            className="rules-chart-pill"
            aria-pressed={minutes === limit}
            aria-label={`Set to ${plural(minutes / 60, "hour")}. ${count === 1 ? "1 rest is" : `${count} rests are`} shorter.`}
            onClick={() => onPick(minutes)}
          >
            <span className="rules-chart-count">{count}</span>
            <span className="rules-chart-meter" aria-hidden="true">
              <span
                className="rules-chart-bar"
                style={{ height: `${Math.max(8, (count / most) * 100)}%` }}
              />
            </span>
            <span className="rules-chart-label">{minutes / 60}h</span>
          </button>
        ))}
      </div>
    </figure>
  );
}
