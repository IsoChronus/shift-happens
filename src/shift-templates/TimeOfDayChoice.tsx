import type { TimeOfDay } from "../lib/employees";
import { TIMES_OF_DAY, timeOfDayClass, timeOfDayTitle } from "../lib/timeOfDay";

export function TimeOfDayChoice({
  value,
  disabled,
  labelledBy,
  fill = false,
  onChange,
}: {
  value: TimeOfDay;
  disabled: boolean;
  labelledBy?: string | undefined;
  fill?: boolean | undefined;
  onChange: (value: TimeOfDay) => void;
}) {
  return (
    <div
      className={`segmented${fill ? " segmented-fill" : ""}`}
      role="group"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : "Time of day"}
    >
      {TIMES_OF_DAY.map((time) => (
        <button
          key={time}
          type="button"
          disabled={disabled}
          aria-pressed={value === time}
          onClick={() => {
            if (!disabled && time !== value) onChange(time);
          }}
        >
          <span
            className={`tod-swatch ${timeOfDayClass[time]}`}
            aria-hidden="true"
          />
          {timeOfDayTitle[time]}
        </button>
      ))}
    </div>
  );
}
