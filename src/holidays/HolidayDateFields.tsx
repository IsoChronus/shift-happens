import {
  mondayFirst as weekdays,
  MONTH_NAMES as months,
  sundayFirst,
  weekdayLabels,
} from "../lib/calendar";
import { useId } from "react";
import type { DateKind, HolidayData, RotationPreview } from "../lib/holidays";
import {
  daysInMonth,
  displayFriendlyDate,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { groupLabel, requiredGroup } from "./labels";
import { useAnnouncement } from "../lib/announce";

const dateRules: readonly {
  value: DateKind;
  label: string;
  title: string;
}[] = [
  {
    value: "fixed",
    label: "Same date",
    title: "Same calendar date every year",
  },
  {
    value: "nth_weekday",
    label: "Weekday of month",
    title: "Specific weekday of the month (e.g. 4th Thursday)",
  },
  {
    value: "last_weekday",
    label: "Last weekday",
    title: "Last weekday of the month (e.g. Memorial Day)",
  },
  { value: "exact_date", label: "One-time", title: "One-time exact date" },
];
const occurrences = ["First", "Second", "Third", "Fourth"];

/** Resolve a holiday date rule synchronously for instant, flicker-free previews. */
function resolveHolidayDate(data: HolidayData, year: number): string | null {
  switch (data.date_kind) {
    case "fixed": {
      const m = data.month;
      const d = data.day_of_month;
      if (
        m === null ||
        d === null ||
        !Number.isInteger(m) ||
        m < 1 ||
        m > 12 ||
        !Number.isInteger(d) ||
        d < 1 ||
        d > daysInMonth(2025, m)
      )
        return null;
      return formatLocalDate({ year, month: m, day: d });
    }
    case "nth_weekday": {
      const m = data.month;
      const nth = data.nth;
      if (m === null || !data.weekday || nth === null || nth < 1 || nth > 4)
        return null;
      const targetDow = sundayFirst.indexOf(data.weekday);
      if (targetDow < 0) return null;
      const firstDow = localWeekday({ year, month: m, day: 1 });
      const offset = (targetDow - firstDow + 7) % 7;
      const day = 1 + offset + (nth - 1) * 7;
      return day <= daysInMonth(year, m)
        ? formatLocalDate({ year, month: m, day })
        : null;
    }
    case "last_weekday": {
      const m = data.month;
      if (m === null || !data.weekday) return null;
      const targetDow = sundayFirst.indexOf(data.weekday);
      if (targetDow < 0) return null;
      const lastDay = daysInMonth(year, m);
      const lastDow = localWeekday({ year, month: m, day: lastDay });
      const back = (lastDow - targetDow + 7) % 7;
      return formatLocalDate({ year, month: m, day: lastDay - back });
    }
    case "exact_date": {
      if (!data.exact_date) return null;
      const parsed = parseLocalDate(data.exact_date);
      if (!parsed.ok) return null;
      return parsed.value.year === year ? data.exact_date : null;
    }
  }
}

/** The holiday's date rule, with the date it falls on in the chosen year. */
export function HolidayDateFields({
  data,
  initial,
  year,
  rotation,
  onChange,
}: {
  data: HolidayData;
  /** The saved values, or the blank holiday. */
  initial: HolidayData;
  year: number;
  rotation?: RotationPreview | undefined;
  onChange: (data: HolidayData) => void;
}) {
  const helpId = useId();
  const errorId = `${helpId}-error`;
  const workingGroup = requiredGroup(data, rotation);
  // Annual dates must also exist in a non-leap year, as in validate_rule.
  const maxDay = daysInMonth(2025, data.month ?? 1);
  const day = data.day_of_month;
  const invalidDay =
    data.date_kind === "fixed" &&
    (day === null || !Number.isInteger(day) || day < 1 || day > maxDay);
  const invalidExact =
    data.date_kind === "exact_date" &&
    (!data.exact_date || !parseLocalDate(data.exact_date).ok);
  const resolvedDate =
    invalidDay || invalidExact ? null : resolveHolidayDate(data, year);
  const exactOtherYear =
    data.date_kind === "exact_date" &&
    !invalidExact &&
    !resolvedDate &&
    data.exact_date
      ? data.exact_date
      : null;
  const friendlyResolved = resolvedDate
    ? displayFriendlyDate(resolvedDate)
    : null;
  const displayInYear =
    friendlyResolved && friendlyResolved.endsWith(`, ${year}`)
      ? friendlyResolved.slice(0, -`, ${year}`.length)
      : friendlyResolved;
  const showFeb29Hint = data.date_kind === "fixed" && data.month === 2;
  const error = invalidDay
    ? `Enter a whole day from 1 to ${maxDay} for ${months[(data.month ?? 1) - 1]}.`
    : invalidExact
      ? "Enter a valid calendar date."
      : "";
  useAnnouncement(error, "assertive");
  function changeKind(kind: DateKind) {
    // Pressing the current rule again must keep the date already entered.
    if (kind === data.date_kind) return;
    // Going back to the saved rule restores its saved date.
    if (kind === initial.date_kind) {
      const { month, day_of_month, weekday, nth, exact_date } = initial;
      onChange({
        ...data,
        date_kind: kind,
        month,
        day_of_month,
        weekday,
        nth,
        exact_date,
      });
      return;
    }
    // Preserve the entered month/day/weekday when switching rule kinds instead
    // of wiping them back to Jan 1.
    const parsedExact =
      data.exact_date && parseLocalDate(data.exact_date).ok
        ? parseLocalDate(data.exact_date)
        : null;
    const keptMonth =
      data.month ?? (parsedExact?.ok ? parsedExact.value.month : 1);
    const maxForKept = daysInMonth(2025, keptMonth);
    const keptDay = Math.min(
      maxForKept,
      Math.max(
        1,
        data.day_of_month ?? (parsedExact?.ok ? parsedExact.value.day : 1),
      ),
    );
    const keptWeekday =
      data.weekday ??
      (parsedExact?.ok
        ? sundayFirst[localWeekday(parsedExact.value)]
        : sundayFirst[
            localWeekday({ year, month: keptMonth, day: keptDay })
          ]) ??
      "monday";
    const keptNth =
      data.nth ?? Math.min(4, Math.max(1, Math.ceil(keptDay / 7)));
    onChange({
      ...data,
      date_kind: kind,
      month: kind === "exact_date" ? null : keptMonth,
      day_of_month: kind === "fixed" ? keptDay : null,
      weekday:
        kind === "nth_weekday" || kind === "last_weekday" ? keptWeekday : null,
      nth: kind === "nth_weekday" ? keptNth : null,
      exact_date:
        kind === "exact_date"
          ? (data.exact_date ??
            formatLocalDate({ year, month: keptMonth, day: keptDay }))
          : null,
    });
  }
  return (
    <>
      <div className="fields">
        <label>
          Date rule
          <select
            aria-describedby={helpId}
            value={data.date_kind}
            onChange={(e) => {
              const kind = dateRules.find(
                (r) => r.value === e.target.value,
              )?.value;
              if (kind) changeKind(kind);
            }}
          >
            {dateRules.map((r) => (
              <option key={r.value} value={r.value} title={r.title}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {data.date_kind !== "exact_date" && (
          <label>
            Month
            <select
              value={data.month ?? ""}
              onChange={(e) => {
                const nextMonth = Number(e.target.value);
                const nextMax = daysInMonth(2025, nextMonth);
                onChange({
                  ...data,
                  month: nextMonth,
                  day_of_month:
                    data.day_of_month !== null
                      ? Math.min(data.day_of_month, nextMax)
                      : null,
                });
              }}
            >
              {months.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        )}
        {data.date_kind === "fixed" && (
          <label>
            Day of month
            <input
              required
              type="number"
              min="1"
              max={maxDay}
              step="1"
              aria-invalid={invalidDay || undefined}
              aria-describedby={invalidDay ? errorId : helpId}
              value={data.day_of_month ?? ""}
              onChange={(e) =>
                onChange({
                  ...data,
                  day_of_month:
                    e.target.value === "" ? null : Number(e.target.value),
                })
              }
            />
            {invalidDay && (
              <span className="field-error" id={errorId}>
                {error}
              </span>
            )}
          </label>
        )}
        {data.date_kind === "nth_weekday" && (
          <label>
            Occurrence
            <select
              value={data.nth ?? ""}
              onChange={(e) =>
                onChange({ ...data, nth: Number(e.target.value) })
              }
            >
              {occurrences.map((label, i) => (
                <option key={label} value={i + 1}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {(data.date_kind === "nth_weekday" ||
          data.date_kind === "last_weekday") && (
          <label>
            Weekday
            <select
              value={data.weekday ?? ""}
              onChange={(e) => {
                const weekday = weekdays.find((w) => w === e.target.value);
                if (weekday) onChange({ ...data, weekday });
              }}
            >
              {weekdays.map((w) => (
                <option key={w} value={w}>
                  {weekdayLabels[w]}
                </option>
              ))}
            </select>
          </label>
        )}
        {data.date_kind === "exact_date" && (
          <label>
            Date
            <input
              required
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              aria-invalid={invalidExact || undefined}
              aria-describedby={invalidExact ? errorId : helpId}
              value={data.exact_date ?? ""}
              onChange={(e) =>
                onChange({ ...data, exact_date: e.target.value || null })
              }
            />
            {invalidExact && (
              <span className="field-error" id={errorId}>
                {error}
              </span>
            )}
          </label>
        )}
      </div>
      <p className="field-help" id={helpId}>
        {showFeb29Hint ? "For February 29, use a one-time date. " : ""}Observed
        or substitute days aren&rsquo;t added.
      </p>
      <div className="panel-quiet hol-date-preview">
        <p>
          {error ? (
            <span className="muted">Enter a valid date above to preview.</span>
          ) : displayInYear ? (
            <>
              In {year}: <strong className="display">{displayInYear}</strong>
              {workingGroup && workingGroup !== "none" && (
                <span
                  className={
                    workingGroup === "a" ? "tag tag-set-a" : "tag tag-set-b"
                  }
                >
                  Worked by Group {groupLabel(workingGroup)}
                </span>
              )}
            </>
          ) : exactOtherYear ? (
            <>
              Falls on{" "}
              <strong className="display">
                {displayFriendlyDate(exactOtherYear)}
              </strong>{" "}
              <span className="muted">(not in {year}).</span>
            </>
          ) : (
            <>No date in {year}.</>
          )}
        </p>
      </div>
    </>
  );
}
