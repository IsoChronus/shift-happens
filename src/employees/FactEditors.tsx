import { useId } from "react";
import { ActiveStatusField, NotesInput } from "../components/RecordFields";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useLocalToday } from "../hooks/useLocalToday";
import { getEmploymentDefaults, type EmployeeData } from "../lib/employees";
import { localWeekday, parseLocalDate } from "../lib/localDate";
import { TIMES_OF_DAY } from "../lib/timeOfDay";
import { HoursInput } from "./HoursInput";
import {
  anchorGuidance,
  defaultPaidMinutes,
  employeeRuleLimit,
  minimumRuleOf,
  upcomingWeekendSaturdays,
  withMinimumRule,
  type MinimumRule,
} from "./personRules";
import {
  availabilitySentence,
  dayText,
  typeChoices,
  typeWords,
} from "./sentences";

/** Each editor shows one fact of the record and hands back what changed. */
export interface FactEditorProps {
  data: EmployeeData;
  change: (patch: Partial<EmployeeData>) => void;
  disabled: boolean;
}

/** A few choices side by side, one of them on. */
export function Choices<T extends string>({
  label,
  options,
  value,
  disabled,
  onChoose,
}: {
  label: string;
  options: readonly (readonly [value: T, text: string])[];
  value: T;
  disabled: boolean;
  onChoose: (value: T) => void;
}) {
  return (
    <div className="field-group">
      <span className="field-label" aria-hidden="true">
        {label}
      </span>
      <div className="segmented" role="group" aria-label={label}>
        {options.map(([option, text]) => (
          <button
            key={option}
            type="button"
            disabled={disabled}
            aria-pressed={value === option}
            onClick={() => onChoose(option)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A switch for one yes-or-no part of a fact. */
export function Check({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="person-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

const PERIOD_CHOICES = [
  ["week", "Each week"],
  ["two_week", "Every two weeks"],
] as const;

export function HoursFields({ data, change, disabled }: FactEditorProps) {
  const rule = minimumRuleOf(data);
  const defaults = useCommandQuery(data.employment_type, () =>
    getEmploymentDefaults(data.employment_type),
  );
  const usual = defaults.currentData;
  return (
    <>
      <div className="hours-type-row">
        <Choices
          label="Type"
          options={typeChoices}
          value={data.employment_type}
          disabled={disabled}
          onChoose={(employment_type) => change({ employment_type })}
        />
        <button
          type="button"
          className="btn btn-sm"
          disabled={disabled || !usual}
          onClick={() => {
            if (!usual) return;
            change({
              minimum_period: usual.minimum_period,
              minimum_paid_minutes: usual.minimum_paid_minutes,
              minimum_assignment_count: usual.minimum_assignment_count,
              maximum_period: "none",
              maximum_paid_minutes: null,
            });
          }}
        >
          Use {typeWords[data.employment_type].toLowerCase()} defaults
        </button>
      </div>
      <div className="hours-bounds-grid">
        <div className="hours-bound-box">
          <label>
            Minimum
            <select
              disabled={disabled}
              value={rule}
              onChange={(e) =>
                change(withMinimumRule(data, e.target.value as MinimumRule))
              }
            >
              <option value="none">No minimum</option>
              <option value="hours">Paid hours</option>
              <option value="assignments">Number of shifts</option>
            </select>
          </label>
          {rule !== "none" && data.minimum_period !== "none" && (
            <div className="hours-bound-inputs">
              {rule === "hours" ? (
                <HoursInput
                  label="Hours"
                  disabled={disabled}
                  minutes={data.minimum_paid_minutes}
                  onChange={(minimum_paid_minutes) =>
                    change({ minimum_paid_minutes })
                  }
                />
              ) : (
                <label>
                  Shifts
                  <input
                    type="number"
                    disabled={disabled}
                    min={1}
                    max={employeeRuleLimit}
                    step={1}
                    required
                    value={data.minimum_assignment_count || ""}
                    onChange={(e) =>
                      change({
                        minimum_assignment_count: Number(e.target.value),
                      })
                    }
                  />
                </label>
              )}
              <label>
                Period
                <select
                  disabled={disabled}
                  value={data.minimum_period}
                  onChange={(e) =>
                    change({
                      minimum_period: e.target.value as "week" | "two_week",
                    })
                  }
                >
                  {PERIOD_CHOICES.map(([val, text]) => (
                    <option key={val} value={val}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>
        <div className="hours-bound-box">
          <label>
            Maximum
            <select
              disabled={disabled}
              value={data.maximum_period === "none" ? "none" : "hours"}
              onChange={(e) =>
                change(
                  e.target.value === "none"
                    ? { maximum_period: "none", maximum_paid_minutes: null }
                    : {
                        maximum_period:
                          data.maximum_period === "none"
                            ? "week"
                            : data.maximum_period,
                        maximum_paid_minutes:
                          data.maximum_paid_minutes ?? defaultPaidMinutes,
                      },
                )
              }
            >
              <option value="none">No maximum</option>
              <option value="hours">Paid hours</option>
            </select>
          </label>
          {data.maximum_period !== "none" && (
            <div className="hours-bound-inputs">
              <HoursInput
                label="Hours"
                disabled={disabled}
                minutes={data.maximum_paid_minutes}
                onChange={(maximum_paid_minutes) =>
                  change({ maximum_paid_minutes })
                }
              />
              <label>
                Period
                <select
                  disabled={disabled}
                  value={data.maximum_period}
                  onChange={(e) =>
                    change({
                      maximum_period: e.target.value as "week" | "two_week",
                    })
                  }
                >
                  {PERIOD_CHOICES.map(([val, text]) => (
                    <option key={val} value={val}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>
      </div>
      {(data.minimum_period === "two_week" ||
        data.maximum_period === "two_week") && (
        <p className="field-help">
          Two-week totals count from the pay-period start in Rules.
        </p>
      )}
    </>
  );
}

export function WorksFields({ data, change, disabled }: FactEditorProps) {
  return (
    <>
      <fieldset className="person-checks" disabled={disabled}>
        <legend>Shifts</legend>
        <Check
          label="Days"
          checked={data.can_work_day_shift}
          disabled={disabled}
          onChange={(can_work_day_shift) => change({ can_work_day_shift })}
        />
        <Check
          label="Evenings"
          checked={data.can_work_evening_shift}
          disabled={disabled}
          onChange={(can_work_evening_shift) =>
            change({ can_work_evening_shift })
          }
        />
        <Check
          label="Nights"
          checked={data.can_work_night_shift}
          disabled={disabled}
          onChange={(can_work_night_shift) => change({ can_work_night_shift })}
        />
      </fieldset>
      <fieldset className="person-checks" disabled={disabled}>
        <legend>On</legend>
        <Check
          label="Weekdays"
          checked={data.can_work_weekdays}
          disabled={disabled}
          onChange={(can_work_weekdays) => change({ can_work_weekdays })}
        />
        <Check
          label="Weekends"
          checked={data.can_work_weekends}
          disabled={disabled}
          onChange={(can_work_weekends) => change({ can_work_weekends })}
        />
        <Check
          label="Holidays"
          checked={data.can_work_holidays}
          disabled={disabled}
          onChange={(can_work_holidays) => change({ can_work_holidays })}
        />
      </fieldset>
      {!data.can_work_weekdays && (
        <p className="field-help">{availabilitySentence(data)}.</p>
      )}
      <fieldset className="person-checks" disabled={disabled}>
        <legend>Trained for</legend>
        <Check
          label="ORTHO & OR"
          checked={data.can_work_ortho_or}
          disabled={disabled}
          onChange={(can_work_ortho_or) => change({ can_work_ortho_or })}
        />
      </fieldset>
    </>
  );
}

const PREFERENCES = [
  ["none", "No preference"],
  ["day", "Days"],
  ["evening", "Evenings"],
  ["night", "Nights"],
] as const;

export function PrefersFields({ data, change, disabled }: FactEditorProps) {
  return (
    <Choices
      label="Prefers"
      options={PREFERENCES}
      value={data.preferred_time_of_day ?? "none"}
      disabled={disabled}
      onChoose={(choice) =>
        change({
          preferred_time_of_day:
            TIMES_OF_DAY.find((time) => time === choice) ?? null,
        })
      }
    />
  );
}

export function HolidayFields({ data, change, disabled }: FactEditorProps) {
  return (
    <Choices
      label="Holiday group"
      options={[
        ["none", "No group"],
        ["a", "Group A"],
        ["b", "Group B"],
      ]}
      value={data.holiday_group}
      disabled={disabled}
      onChoose={(holiday_group) => change({ holiday_group })}
    />
  );
}

export function WeekendFields({ data, change, disabled }: FactEditorProps) {
  const helpId = useId();
  const today = useLocalToday();
  const weekendsOff = !data.can_work_weekends;
  const rotating =
    !weekendsOff && data.weekend_rotation_pattern === "every_other_weekend";
  const weekends = rotating
    ? upcomingWeekendSaturdays(today, data.weekend_rotation_anchor_date)
    : [];
  const parsedAnchor = data.weekend_rotation_anchor_date
    ? parseLocalDate(data.weekend_rotation_anchor_date)
    : null;
  const anchorWeekday = parsedAnchor?.ok
    ? localWeekday(parsedAnchor.value)
    : null;
  const isWeekdayError =
    anchorWeekday !== null && anchorWeekday !== 0 && anchorWeekday !== 6;
  return (
    <>
      {weekendsOff && (
        <p className="notice notice-info">
          This person does not work weekends (change under “Works”). Weekend
          rotation is disabled until weekends are enabled.
        </p>
      )}
      <Choices
        label="Weekends"
        options={[
          ["none", "No rotation"],
          ["every_other_weekend", "Every other weekend"],
        ]}
        value={data.weekend_rotation_pattern}
        disabled={disabled || weekendsOff}
        onChoose={(weekend_rotation_pattern) =>
          change({
            weekend_rotation_pattern,
            ...(weekend_rotation_pattern === "none"
              ? { weekend_rotation_anchor_date: null }
              : {}),
          })
        }
      />
      {rotating && (
        <>
          <div className="person-fields">
            <label>
              A weekend they work
              <input
                type="date"
                disabled={disabled}
                min="0001-01-01"
                max="9999-12-31"
                required
                aria-invalid={isWeekdayError || undefined}
                aria-describedby={helpId}
                value={data.weekend_rotation_anchor_date ?? ""}
                onChange={(e) =>
                  change({
                    weekend_rotation_anchor_date: e.target.value || null,
                  })
                }
              />
            </label>
          </div>
          <p
            id={helpId}
            className={isWeekdayError ? "field-error" : "field-help"}
          >
            {anchorGuidance(data.weekend_rotation_anchor_date)}
          </p>
          {weekends.length > 0 && (
            <div
              className="person-weekends"
              role="group"
              aria-label="Coming weekends. Choose one they work"
            >
              {weekends.map((weekend) => (
                <button
                  key={weekend.sat}
                  type="button"
                  disabled={disabled}
                  aria-pressed={weekend.works === true}
                  onClick={() =>
                    change({ weekend_rotation_anchor_date: weekend.sat })
                  }
                >
                  <b>{dayText(weekend.sat)}</b>
                  <span>
                    {weekend.works === null
                      ? "Pick"
                      : weekend.works
                        ? "Works"
                        : "Off"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

export function AvailabilityFields({
  data,
  change,
  disabled,
}: FactEditorProps) {
  return (
    <>
      <Check
        label="Schedule only when entered as available"
        checked={data.requires_explicit_availability}
        disabled={disabled}
        onChange={(requires_explicit_availability) =>
          change({ requires_explicit_availability })
        }
      />
      <p className="field-help">
        The entered hours must cover the whole shift. Enter them on the Time off
        page.
      </p>
    </>
  );
}

export function NameFields({ data, change, disabled }: FactEditorProps) {
  return (
    <div className="person-fields person-names">
      <label>
        First name
        <input
          required
          maxLength={240}
          disabled={disabled}
          value={data.first_name}
          onChange={(e) => change({ first_name: e.target.value })}
        />
      </label>
      <label>
        Last name
        <input
          required
          maxLength={240}
          disabled={disabled}
          value={data.last_name}
          onChange={(e) => change({ last_name: e.target.value })}
        />
      </label>
      <label>
        Name on schedules
        <input
          required
          maxLength={240}
          disabled={disabled}
          value={data.display_name}
          onChange={(e) => change({ display_name: e.target.value })}
        />
      </label>
    </div>
  );
}

export function StatusFields({ data, change, disabled }: FactEditorProps) {
  return (
    <>
      <ActiveStatusField
        value={data.active_status}
        disabled={disabled}
        onChange={(active_status) => change({ active_status })}
      />
      <p className="field-help">
        Inactive people stay on past schedules and are left out of new ones.
      </p>
    </>
  );
}

export function NotesFields({ data, change, disabled }: FactEditorProps) {
  return (
    <NotesInput
      label="Notes"
      value={data.notes}
      rows={4}
      disabled={disabled}
      onChange={(notes) => change({ notes: notes || null })}
    />
  );
}
