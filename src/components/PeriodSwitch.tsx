import { useRovingButtons } from "../hooks/useRovingButtons";
import { PERIOD_WEEKS, type PeriodWeeks } from "../lib/periods";

/** The one switch for how many weeks a calendar shows. */
export function PeriodSwitch({
  value,
  onChange,
  label = "Weeks shown",
  disabled = false,
  compact = false,
}: {
  /** Null presses none, for a length the switch does not offer. */
  value: PeriodWeeks | null;
  onChange: (weeks: PeriodWeeks) => void;
  label?: string;
  /** Something has to finish first. The buttons keep the focus meanwhile. */
  disabled?: boolean;
  /** Short 1w / 2w / 4w / 6w labels for narrow rails like Print Studio. */
  compact?: boolean;
}) {
  const roving = useRovingButtons<HTMLDivElement>("horizontal", { wrap: true });
  return (
    <div
      {...roving}
      className={`segmented period-switch${compact ? " is-compact" : ""}`}
      role="group"
      aria-label={label}
    >
      {PERIOD_WEEKS.map((weeks) => {
        const full = weeks === 1 ? "1 week" : `${weeks} weeks`;
        return (
          <button
            key={weeks}
            type="button"
            tabIndex={-1}
            aria-label={compact ? full : undefined}
            aria-pressed={weeks === value}
            aria-disabled={disabled || undefined}
            onClick={() => {
              if (!disabled && weeks !== value) onChange(weeks);
            }}
          >
            {compact ? `${weeks}w` : full}
          </button>
        );
      })}
    </div>
  );
}
