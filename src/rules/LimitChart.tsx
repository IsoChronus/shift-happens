import { plural } from "../lib/text";
import { longRunCount, shortRestCount, type Rest, type Run } from "./effects";

const HOURS = 7;

/** Seven whole hours centered around the current rest rule (8 h–14 h by default). */
function firstHour(hours: number) {
  if (hours >= 8 && hours <= 14) return 8;
  return Math.min(42, Math.max(0, Math.floor(hours) - 3));
}

export interface ThresholdColumn {
  readonly value: number;
  readonly count: number;
  readonly label: string;
  readonly ariaLabel: string;
}

/** Shared collapsible sensitivity strip for rest-hour and consecutive-day thresholds. */
export function ThresholdChart({
  caption,
  groupLabel,
  columns,
  activeValue,
  onPick,
}: {
  caption: string;
  groupLabel: string;
  columns: readonly ThresholdColumn[];
  activeValue: number;
  onPick: (value: number) => void;
}) {
  const most = Math.max(0, ...columns.map(({ count }) => count));
  if (most === 0) return null;
  return (
    <details className="rules-chart-fold">
      <summary>Compare thresholds</summary>
      <figure className="rules-chart">
        <figcaption>{caption}</figcaption>
        <div className="rules-chart-strip" role="group" aria-label={groupLabel}>
          {columns.map(({ value, count, label, ariaLabel }) => (
            <button
              key={value}
              type="button"
              className="rules-chart-pill"
              aria-pressed={value === activeValue}
              aria-label={ariaLabel}
              onClick={() => onPick(value)}
            >
              <span className="rules-chart-count">{count}</span>
              <span className="rules-chart-meter" aria-hidden="true">
                <span
                  className="rules-chart-bar"
                  style={{ height: `${Math.max(8, (count / most) * 100)}%` }}
                />
              </span>
              <span className="rules-chart-label">{label}</span>
            </button>
          ))}
        </div>
      </figure>
    </details>
  );
}

/**
 * Collapsible sensitivity strip showing how many rests are shorter than each
 * hour threshold. Clicking a pill updates the draft rule.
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
  const columns: ThresholdColumn[] = Array.from({ length: HOURS }, (_, i) => {
    const minutes = (first + i) * 60;
    const count = shortRestCount(rests, minutes);
    return {
      value: minutes,
      count,
      label: `${minutes / 60}h`,
      ariaLabel: `Set to ${plural(minutes / 60, "hour")}. ${count === 1 ? "1 rest is" : `${count} rests are`} shorter.`,
    };
  });
  return (
    <ThresholdChart
      caption="Click an hour to test how many rests fall short"
      groupLabel="Test rest thresholds"
      columns={columns}
      activeValue={limit}
      onPick={onPick}
    />
  );
}

/** Collapsible sensitivity strip showing how many stretches exceed each day limit. */
export function RunsChart({
  runs,
  limit,
  onPick,
}: {
  runs: readonly Run[];
  limit: number;
  onPick: (days: number) => void;
}) {
  const first =
    limit >= 3 && limit <= 9 ? 3 : Math.min(25, Math.max(1, limit - 3));
  const columns: ThresholdColumn[] = Array.from({ length: 7 }, (_, i) => {
    const days = first + i;
    const count = longRunCount(runs, days);
    return {
      value: days,
      count,
      label: `${days}d`,
      ariaLabel: `Set limit to ${plural(days, "day")}. ${count === 1 ? "1 stretch is" : `${count} stretches are`} longer.`,
    };
  });
  return (
    <ThresholdChart
      caption="Click a day limit to test how many stretches exceed it"
      groupLabel="Test consecutive day limits"
      columns={columns}
      activeValue={limit}
      onPick={onPick}
    />
  );
}
