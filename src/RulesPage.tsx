import {
  Fragment,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Link } from "react-router";
import { DirtyBar } from "./components/DirtyBar";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { useWriteGuard } from "./hooks/useWindowDraft";
import { useAnnouncement } from "./lib/announce";
import { sundayFirst, weekdayLabels, weekdayOffset } from "./lib/calendar";
import { listEmployees } from "./lib/employees";
import { describeWarnings } from "./lib/errors";
import {
  updateManagerSetting,
  type SettingValue,
  type SettingView,
} from "./lib/ipc";
import {
  daysBetween,
  displayFriendlyDate,
  localWeekday,
  parseLocalDate,
} from "./lib/localDate";
import {
  CHANGES_DISCARDED,
  errorText,
  mutationFeedback,
  type Feedback,
} from "./lib/recordFeedback";
import { publicationLead } from "./lib/schedules";
import { policyFromSettings } from "./lib/schedulingPolicy";
import { plural } from "./lib/text";
import { Confirmation } from "./RecordControls";
import {
  allRests,
  allRuns,
  longRunCount,
  publicationPreview,
  payPeriodLine,
  restLine,
  runLine,
  shortRestCount,
  weekLine,
  type PeriodCheck,
} from "./rules/effects";
import {
  hoursWords,
  limits,
  parseRule,
  PARTIAL_DATE,
  REMINDERS_OFF,
  ruleNames,
  ruleText,
  ruleWords,
  sameValue,
  withDrafts,
  type RuleDrafts,
  type RuleKey,
  type RuleRows,
} from "./rules/ruleDrafts";
import {
  HoursEffect,
  NoEffect,
  PublishEffect,
  RestEffect,
  RunsEffect,
  TwoWeekBoundaryPreview,
} from "./rules/RuleEffects";
import { EffectPanel } from "./rules/EffectPanel";
import { Stepper } from "./rules/Stepper";
import type { Roster, useCurrentRoster } from "./rules/useCurrentRoster";
import { PERIOD, WEEK, type usePeriodCheck } from "./rules/usePeriodCheck";

const REST = "minimum_rest_minutes_between_shifts";
const REST_AFTER = "quick_turnaround_rule_enabled";
const DAYS = "max_consecutive_workdays";
const PUBLISH = "publication_lead_days";
type NumberRule = keyof typeof limits;

/** Rules that share one panel. */
type Group = "rest" | "days" | "publish" | "week" | "period";

const controlId = (key: RuleKey) => `rule-${key}`;
const noteId = (key: RuleKey) => `rule-${key}-note`;

const EMPTY: RuleDrafts = new Map();

/** The next whole hour or day, from a value that may lie between two. */
function stepped(key: NumberRule, from: number, direction: 1 | -1) {
  const size = key === REST ? 60 : 1;
  const next =
    direction > 0
      ? (Math.floor(from / size) + 1) * size
      : (Math.ceil(from / size) - 1) * size;
  const [min, max] = limits[key];
  return Math.min(max, Math.max(min, next));
}

async function saveRule(
  key: RuleKey,
  value: SettingValue | null,
  revision: number,
) {
  const outcome: { row?: SettingView; failure?: Feedback; notes: string } = {
    notes: "",
  };
  try {
    const result = await updateManagerSetting(key, value, revision);
    mutationFeedback(
      result,
      (row) => (outcome.row = row),
      (failure) => (outcome.failure = failure),
      null,
    );
    if (result.status === "success")
      outcome.notes = describeWarnings(result.warnings);
  } catch (error) {
    outcome.failure = { message: errorText(error), stale: false, failed: true };
  }
  return outcome;
}

function useWorkloadPreview(
  roster: Roster | null,
  everyShift: boolean,
  minimumRestMinutes: number,
  maxConsecutiveWorkdays: number,
) {
  const counted = useMemo(
    () =>
      roster && {
        rests: allRests(roster.people),
        runs: allRuns(roster.people, roster.schedule),
      },
    [roster],
  );
  const restsAfter = (every: boolean) =>
    counted?.rests[every ? "every" : "marked"] ?? [];
  const rests = restsAfter(everyShift);
  const restNote = useMemo(
    () => (roster ? restLine(rests, minimumRestMinutes, roster) : ""),
    [rests, roster, minimumRestMinutes],
  );
  const daysNote = useMemo(
    () =>
      counted && roster
        ? runLine(counted.runs, maxConsecutiveWorkdays, roster)
        : "",
    [counted, roster, maxConsecutiveWorkdays],
  );
  return { counted, restsAfter, rests, restNote, daysNote };
}

function RuleRow({
  label,
  selected,
  onSelect,
  children,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <section
      className="rules-row"
      aria-label={label}
      data-selected={selected || undefined}
      onFocus={onSelect}
      onClick={onSelect}
    >
      {children}
    </section>
  );
}

/** Every scheduling rule as a sentence, with what a change does to the
 * current schedule before it is saved. */
export function RulesPage({
  loaded,
  rows,
  drafts,
  open,
  current,
  hours,
  onDrafts,
  onSaved,
  onReload,
  heading: Heading,
  headingId,
}: {
  loaded: readonly SettingView[];
  rows: RuleRows;
  drafts: RuleDrafts;
  open: readonly RuleKey[];
  current: ReturnType<typeof useCurrentRoster>;
  hours: ReturnType<typeof usePeriodCheck>;
  onDrafts: Dispatch<SetStateAction<RuleDrafts>>;
  onSaved: (changes: RuleRows) => void;
  onReload: () => void;
  heading: "h1" | "h2";
  headingId: string | undefined;
}) {
  const today = useLocalToday();
  const [group, setGroup] = useState<Group>("rest");
  /** Rules whose mistake is shown: after leaving the field, or on Save. */
  const [shown, setShown] = useState<ReadonlySet<RuleKey>>(new Set());
  const [failures, setFailures] = useState<ReadonlyMap<RuleKey, string>>(
    new Map(),
  );
  const [outcome, setOutcome] = useState<{
    text: string;
    failed: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [lastEdit, setLastEdit] = useState<RuleKey | null>(null);
  /** The days to go back to when reminders are turned on again. */
  const [lastLead, setLastLead] = useState("14");
  /** Changes to give the date field a fresh start. Its value does not show a
   * part that is still in it, so setting the value cannot clear that part. */
  const [dateField, setDateField] = useState(0);
  const inFlight = useRef(false);
  const focusAfterRender = useFocusAfterRender();
  useWriteGuard(saving, "scheduling rules", outcome?.failed);

  // Load active staff counts only when confirming removal/change of pay-period start.
  const activeStaff = useCommandQuery(
    confirming ? "rules-active-staff" : null,
    () => listEmployees("active", null, "", { omit_notes: true }),
  );
  const twoWeekStaffCount = useMemo(() => {
    if (!activeStaff.data) return null;
    return activeStaff.data.filter(
      (e) => e.minimum_period === "two_week" || e.maximum_period === "two_week",
    ).length;
  }, [activeStaff.data]);

  // ---------- The rules, saved and as they now stand ----------

  const savedValue = (key: RuleKey) => rows.get(key)?.value ?? null;
  const text = (key: RuleKey) =>
    drafts.get(key)?.text ?? ruleText(key, savedValue(key));
  const parse = (key: RuleKey) => parseRule(key, text(key));
  const invalid = open.filter((key) => !parse(key).ok);
  const conflicts = open.filter(
    (key) => drafts.get(key)!.revision !== rows.get(key)!.revision,
  );
  const changed = (key: RuleKey) =>
    open.includes(key) && !invalid.includes(key);
  const { saved: savedSettings, drafted } = withDrafts(loaded, rows, drafts);
  const savedPolicy = policyFromSettings(savedSettings);
  const policy = policyFromSettings(drafted);

  // ---------- What they do to the current schedule ----------

  const roster = current.currentData?.roster ?? null;
  // Reopening Rules retries a missing neighbor or a failed read. Refreshing
  // the roster already invalidates both hours checks.
  const retryFailed = useEffectEvent(() => {
    if (
      current.error ||
      roster?.before === "failed" ||
      roster?.after === "failed"
    ) {
      current.reload();
      return;
    }
    hours.retryFailed();
  });
  useEffect(() => {
    retryFailed();
  }, []);
  const {
    quickTurnaroundRuleEnabled: everyShift,
    minimumRestMinutes,
    maxConsecutiveWorkdays,
  } = policy;
  const { counted, restsAfter, rests, restNote, daysNote } = useWorkloadPreview(
    roster,
    everyShift,
    minimumRestMinutes,
    maxConsecutiveWorkdays,
  );

  const hoursLine = (line: (check: PeriodCheck, roster: Roster) => string) =>
    !roster
      ? ""
      : hours.hasInvalidPeriodRule
        ? "Fix the pay-period date to preview hours."
        : hours.changed.currentData
          ? line(hours.changed.currentData, roster)
          : hours.changed.error
            ? "Hours in the current schedule could not be checked."
            : "Checking hours…";

  const lead = publicationLead(drafted);
  const schedules = current.currentData?.schedules;
  // Like the Inbox, keep overdue drafts through their last day.
  const upcoming = useMemo(
    () =>
      schedules
        ?.filter((s) => !s.archived_at && s.end_date >= today)
        .sort((a, b) => a.start_date.localeCompare(b.start_date)),
    [schedules, today],
  );
  const publication = upcoming && publicationPreview(upcoming, today, lead);
  const next = publication?.next;

  function effectLine(key: RuleKey): string {
    if (key === PUBLISH)
      return lead === null
        ? "No reminders."
        : next
          ? `${next.name.charAt(0).toUpperCase()}${next.name.slice(1)}: ${next.head.charAt(0).toLowerCase()}${next.head.slice(1)}.`
          : "";
    if (!roster || !counted)
      return current.loading ? "Counting the current schedule…" : "";
    switch (key) {
      case REST:
        return restNote;
      case REST_AFTER: {
        const total = counted.rests.every.length;
        if (total === 0)
          return `There are no rests to check in ${roster.dates}.`;
        if (!everyShift)
          return `The rule checks ${rests.length} of ${plural(total, "rest")} in ${roster.dates}. These follow shifts marked “Always rest after this shift” in Shifts.`;
        return `The rule checks ${plural(total, "rest")} in ${roster.dates}.`;
      }
      case DAYS:
        return daysNote;
      case WEEK:
        return hoursLine((check, by) => weekLine(check, policy, by));
      case PERIOD:
        return hoursLine((check, by) => payPeriodLine(check, policy, by));
    }
  }

  // ---------- Changing a rule ----------

  const focusRule = (key: RuleKey) =>
    focusAfterRender(() => document.getElementById(controlId(key)));

  function without<T>(entries: ReadonlyMap<RuleKey, T>, key: RuleKey) {
    const rest = new Map(entries);
    rest.delete(key);
    return rest;
  }

  /** `final` is false while someone is still typing, so "10." stays as it is
   * though it already means the saved 10. */
  function edit(key: RuleKey, typed: string, final: boolean) {
    if (inFlight.current) return;
    const row = rows.get(key)!;
    const parsed = parseRule(key, typed);
    onDrafts((previous) =>
      final && parsed.ok && sameValue(parsed.value, row.value)
        ? without(previous, key)
        : new Map(previous).set(key, {
            text: typed,
            revision: previous.get(key)?.revision ?? row.revision,
          }),
    );
    setShown((previous) => new Set([...previous].filter((k) => k !== key)));
    setFailures((previous) => without(previous, key));
    setOutcome(null);
    setLastEdit(key);
  }

  /** On leaving a field: tidy what was typed, or say what is wrong with it. */
  function finish(key: RuleKey, typed = drafts.get(key)?.text) {
    if (typed === undefined || inFlight.current) return;
    const parsed = parseRule(key, typed);
    if (!parsed.ok) return setShown((previous) => new Set(previous).add(key));
    const tidy = ruleText(key, parsed.value);
    onDrafts((previous) => {
      const draft = previous.get(key);
      if (!draft) return previous;
      return sameValue(parsed.value, savedValue(key))
        ? without(previous, key)
        : new Map(previous).set(key, { ...draft, text: tidy });
    });
  }

  /** Reads the date field into its draft, and returns what it holds. Filling or
   * erasing a part can leave the value empty, which is no change event, so
   * this runs after each key and on leaving the field too. */
  function readDate(input: HTMLInputElement) {
    const typed = input.validity.badInput ? PARTIAL_DATE : input.value;
    if (typed !== text(PERIOD)) edit(PERIOD, typed, false);
    return typed;
  }

  const numberOf = (key: NumberRule) => {
    const parsed = parse(key);
    return parsed.ok && parsed.value?.kind === "integer"
      ? parsed.value.value
      : null;
  };
  const numberSaved = (key: NumberRule) => {
    const saved = savedValue(key);
    return saved?.kind === "integer" ? saved.value : null;
  };
  function step(key: NumberRule, direction: 1 | -1) {
    const from = numberOf(key) ?? numberSaved(key) ?? limits[key][0];
    const value = stepped(key, from, direction);
    edit(key, ruleText(key, { kind: "integer", value }), true);
  }

  function remind(on: boolean) {
    if (on) return edit(PUBLISH, lastLead, true);
    const days = numberOf(PUBLISH);
    if (days !== null) setLastLead(String(days));
    edit(PUBLISH, REMINDERS_OFF, true);
  }

  function putBack() {
    if (!open.length || inFlight.current) return;
    onDrafts(EMPTY);
    setShown(new Set());
    setFailures(new Map());
    setLastEdit(null);
    setDateField((count) => count + 1);
    setOutcome({ text: CHANGES_DISCARDED, failed: false });
  }

  function answerConflict(key: RuleKey, keep: boolean) {
    const row = rows.get(key)!;
    const draft = drafts.get(key)!;
    onDrafts((previous) =>
      keep
        ? new Map(previous).set(key, { ...draft, revision: row.revision })
        : without(previous, key),
    );
    if (key === PERIOD && !keep) setDateField((count) => count + 1);
    setFailures((previous) => without(previous, key));
    setShown((previous) => new Set([...previous].filter((k) => k !== key)));
    setOutcome(null);
    focusRule(key);
  }

  // ---------- Saving ----------

  async function save(confirmed = false) {
    if (inFlight.current || !open.length) return;
    setFailures(new Map());
    const [wrong] = invalid;
    if (wrong) {
      setShown(new Set(invalid));
      setOutcome({
        text: "Nothing saved. Correct the marked rule first.",
        failed: true,
      });
      return focusRule(wrong);
    }
    const [conflict] = conflicts;
    if (conflict) {
      setOutcome({
        text: "Nothing saved. Choose which value to keep first.",
        failed: true,
      });
      return focusAfterRender(() =>
        document.getElementById(`${controlId(conflict)}-keep`),
      );
    }
    if (!confirmed && open.includes(PERIOD) && savedValue(PERIOD) !== null)
      return setConfirming(true);

    inFlight.current = true;
    setSaving(true);
    setOutcome(null);
    const changes = new Map<RuleKey, SettingView>();
    const failed = new Map<RuleKey, string>();
    const notes: string[] = [];
    let outdated = false;
    for (const key of open) {
      const parsed = parse(key);
      if (!parsed.ok) continue;
      const result = await saveRule(key, parsed.value, rows.get(key)!.revision);
      if (result.row) {
        changes.set(key, result.row);
        if (result.notes) notes.push(result.notes);
      } else {
        const stale = result.failure?.stale === true;
        outdated ||= stale;
        // The choice between both values follows once the rules are reloaded.
        failed.set(
          key,
          stale
            ? "This rule was changed in another place."
            : (result.failure?.message ?? "This rule was not saved."),
        );
      }
    }
    // Recheck the schedule once with all successful changes, including
    // partial saves. Keep failed rules open for correction.
    if (changes.size) {
      onSaved(changes);
      onDrafts((previous) => {
        const remaining = new Map(previous);
        for (const key of changes.keys()) remaining.delete(key);
        return remaining;
      });
    }
    inFlight.current = false;
    setSaving(false);
    setConfirming(false);
    setFailures(failed);
    setLastEdit(null);
    const saved = changes.size;
    const [firstFailed] = failed.keys();
    if (!firstFailed)
      return setOutcome({
        text: [saved === 1 ? "Saved." : `Saved ${saved} rules.`, ...notes].join(
          " ",
        ),
        failed: false,
      });
    setOutcome({
      text: [
        saved
          ? `${plural(saved, "rule")} saved, ${failed.size} not saved.`
          : "Not saved.",
        ...notes,
      ].join(" "),
      failed: true,
    });
    if (outdated) onReload();
    focusRule(firstFailed);
  }

  // ---------- What a screen reader hears ----------

  const line =
    lastEdit && !invalid.includes(lastEdit) ? effectLine(lastEdit) : null;
  useAnnouncement(line && !line.endsWith("…") ? line : null);
  useAnnouncement(
    outcome && [outcome.text, ...failures.values()].join(" "),
    outcome?.failed ? "assertive" : "polite",
    outcome,
  );
  const wrongNow = invalid.filter((key) => shown.has(key));
  useAnnouncement(
    wrongNow
      .map((key) => {
        const parsed = parse(key);
        return parsed.ok ? "" : `${ruleNames[key]}: ${parsed.message}`;
      })
      .join(" "),
    "assertive",
  );
  useAnnouncement(
    conflicts.map((key) => `${ruleNames[key]}: ${conflictText(key)}`).join(" "),
    "assertive",
  );

  function conflictText(key: RuleKey) {
    return `Changed in another place while you edited. It is now ${ruleWords(key, savedValue(key))}.`;
  }

  const samePeriods =
    savedPolicy.twoWeekAnchorDate !== null &&
    policy.twoWeekAnchorDate !== null &&
    daysBetween(savedPolicy.twoWeekAnchorDate, policy.twoWeekAnchorDate) %
      14 ===
      0;
  const periodStart =
    policy.twoWeekAnchorDate === null
      ? null
      : parseLocalDate(policy.twoWeekAnchorDate);
  const mismatch =
    periodStart?.ok &&
    weekdayOffset(periodStart.value, policy.workweekStart) !== 0
      ? `The pay period starts on a ${weekdayLabels[sundayFirst[localWeekday(periodStart.value)]]}, but work weeks start on ${weekdayLabels[policy.workweekStart]}. A pay period is normally two whole work weeks, so two-week limits and weekly overtime will not line up. Your payroll office can confirm both.`
      : "";
  // Said when an edit brings it up, not on every visit.
  useAnnouncement(open.includes(PERIOD) || open.includes(WEEK) ? mismatch : "");

  // ---------- The page ----------

  const note = (key: RuleKey) => {
    const parsed = parse(key);
    const wrong = !parsed.ok && shown.has(key);
    const words = !parsed.ok
      ? parsed.message
      : key === lastEdit && line !== null
        ? line
        : effectLine(key);
    return (
      <>
        <p id={noteId(key)} className={wrong ? "field-error" : "rules-effect"}>
          {words}
        </p>
        {conflicts.includes(key) ? (
          <div className="notice notice-warn rules-conflict">
            <p>{conflictText(key)}</p>
            <div className="cluster">
              <button
                id={`${controlId(key)}-keep`}
                type="button"
                disabled={saving}
                className="btn btn-sm"
                onClick={() => answerConflict(key, true)}
              >
                Keep mine
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={saving}
                onClick={() => answerConflict(key, false)}
              >
                Use {ruleWords(key, savedValue(key))}
              </button>
            </div>
          </div>
        ) : (
          failures.has(key) &&
          open.includes(key) && (
            <p className="notice notice-error">{failures.get(key)}</p>
          )
        )}
      </>
    );
  };
  const control = (key: RuleKey) => ({
    id: controlId(key),
    disabled: saving,
    "aria-describedby": noteId(key),
    "aria-label": ruleNames[key],
  });
  const stepper = (
    key: NumberRule,
    label: string,
    less: string,
    more: string,
    disabled = false,
  ) => {
    const value = disabled ? Number(lastLead) : numberOf(key);
    const unit = key === REST ? 60 : 1;
    const one = value === unit;
    const [min, max] = limits[key];
    return (
      <Stepper
        id={controlId(key)}
        label={label}
        text={disabled ? lastLead : text(key)}
        unit={key === REST ? (one ? "hour" : "hours") : one ? "day" : "days"}
        value={value === null ? null : value / unit}
        range={[min / unit, max / unit]}
        spoken={
          value === null
            ? ""
            : key === REST
              ? hoursWords(value)
              : plural(value, "day")
        }
        less={less}
        more={more}
        invalid={!parse(key).ok && shown.has(key)}
        disabled={disabled || saving}
        describedBy={noteId(key)}
        onText={(typed) => edit(key, typed, false)}
        onStep={(direction) => step(key, direction)}
        onDone={() => finish(key)}
      />
    );
  };

  const groups: readonly (readonly [Group, string, ReactNode])[] = [
    [
      "rest",
      "Minimum rest between shifts",
      <>
        <p className="rules-sentence">
          Everyone gets at least{" "}
          {stepper(
            REST,
            "Hours of rest between two shifts",
            "Decrease rest to the previous whole hour",
            "Increase rest to the next whole hour",
          )}{" "}
          between two shifts.
        </p>
        {note(REST)}
        <p className="rules-sentence">
          That rest applies after{" "}
          <select
            {...control(REST_AFTER)}
            value={text(REST_AFTER)}
            onChange={(event) => edit(REST_AFTER, event.target.value, true)}
          >
            <option value="true">every shift</option>
            <option value="false">marked shifts only</option>
          </select>
          .
        </p>
        {note(REST_AFTER)}
      </>,
    ],
    [
      "days",
      "Maximum consecutive workdays",
      <>
        <p className="rules-sentence">
          Nobody works more than{" "}
          {stepper(
            DAYS,
            "Most days in a row",
            "One day fewer in a row",
            "One day more in a row",
          )}{" "}
          in a row.
        </p>
        {note(DAYS)}
      </>,
    ],
    [
      "publish",
      "Publication reminder lead time",
      <>
        <p className="rules-sentence">
          Publish each schedule{" "}
          {stepper(
            PUBLISH,
            "Days before the start to publish",
            "Publish one day later",
            "Publish one day earlier",
            lead === null && text(PUBLISH) === REMINDERS_OFF,
          )}{" "}
          before it starts.
        </p>
        <label className="rules-check">
          <input
            type="checkbox"
            disabled={saving}
            checked={text(PUBLISH) !== REMINDERS_OFF}
            onChange={(event) => remind(event.target.checked)}
          />
          Remind me
        </label>
        {note(PUBLISH)}
      </>,
    ],
    [
      "week",
      "Workweek start day",
      <>
        <p className="rules-sentence">
          The work week starts on{" "}
          <select
            {...control(WEEK)}
            value={text(WEEK)}
            onChange={(event) => edit(WEEK, event.target.value, true)}
          >
            {sundayFirst.map((day) => (
              <option key={day} value={day}>
                {weekdayLabels[day]}
              </option>
            ))}
          </select>
          .
        </p>
        {note(WEEK)}
      </>,
    ],
    [
      "period",
      "Two-week pay period start date",
      <>
        <p className="rules-sentence">
          Pay periods are two weeks, counted from{" "}
          <input
            key={dateField}
            {...control(PERIOD)}
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            aria-invalid={(!parse(PERIOD).ok && shown.has(PERIOD)) || undefined}
            value={text(PERIOD) === PARTIAL_DATE ? "" : text(PERIOD)}
            onChange={(event) => readDate(event.currentTarget)}
            onKeyUp={(event) => readDate(event.currentTarget)}
            onBlur={(event) => finish(PERIOD, readDate(event.currentTarget))}
          />
          .
        </p>
        {note(PERIOD)}
        {policy.twoWeekAnchorDate === null && (
          <p className="notice notice-warn">
            Enter the first day of any two-week pay period. Your payroll office
            can confirm the date. Schedules for staff with two-week minimums,
            maximums or set schedules need it before you generate.
          </p>
        )}
        {mismatch && <p className="notice notice-warn">{mismatch}</p>}
      </>,
    ],
  ];

  function effect() {
    if (group === "publish" && publication)
      return (
        <PublishEffect
          preview={publication}
          savedLead={numberSaved(PUBLISH)}
          changed={changed(PUBLISH)}
          today={today}
        />
      );
    if (!roster || !counted) {
      if (
        group === "period" &&
        policy.twoWeekAnchorDate &&
        !current.loading &&
        !current.error
      ) {
        return (
          <EffectPanel title="Two-week pay period calendar">
            <TwoWeekBoundaryPreview
              anchorDate={policy.twoWeekAnchorDate}
              referenceDate={today}
            />
            <p className="fine-print">
              No current schedule yet. Once you create one, two-week hour checks
              will appear here.
            </p>
          </EffectPanel>
        );
      }
      return (
        <NoEffect
          error={current.error}
          loading={current.loading}
          hasSchedules={schedules ? schedules.length > 0 : undefined}
          retry={current.reload}
        />
      );
    }
    switch (group) {
      case "publish":
        return null;
      case "rest":
        return (
          <RestEffect
            roster={roster}
            rests={rests}
            savedRests={restsAfter(savedPolicy.quickTurnaroundRuleEnabled)}
            limit={minimumRestMinutes}
            savedLimit={savedPolicy.minimumRestMinutes}
            savedRule={`${hoursWords(savedPolicy.minimumRestMinutes)} after ${ruleWords(REST_AFTER, savedValue(REST_AFTER))}`}
            changed={changed(REST) || changed(REST_AFTER)}
            onPick={(minutes) =>
              edit(
                REST,
                ruleText(REST, { kind: "integer", value: minutes }),
                true,
              )
            }
          />
        );
      case "days":
        return (
          <RunsEffect
            roster={roster}
            runs={counted.runs}
            limit={maxConsecutiveWorkdays}
            savedLimit={savedPolicy.maxConsecutiveWorkdays}
            onPick={(days) =>
              edit(DAYS, ruleText(DAYS, { kind: "integer", value: days }), true)
            }
          />
        );
      case "week":
      case "period": {
        const key = group === "week" ? WEEK : PERIOD;
        return (
          <HoursEffect
            roster={roster}
            period={group === "week" ? "week" : "two_week"}
            now={{
              check: hours.changed.currentData,
              error: hours.changed.error,
              retry: hours.changed.reload,
            }}
            saved={hours.saved.currentData}
            policy={policy}
            savedRule={
              key === PERIOD && !savedPolicy.twoWeekAnchorDate
                ? null
                : ruleWords(key, savedValue(key))
            }
            changed={changed(key)}
            invalid={hours.hasInvalidPeriodRule}
          />
        );
      }
    }
  }

  const bundleDiffs: {
    key: RuleKey;
    label: string;
    before: string;
    after: string;
    impact?: string | undefined;
  }[] = [];
  for (const key of open) {
    const parsed = parse(key);
    if (!parsed.ok) continue;
    const before = ruleWords(key, savedValue(key));
    const after = ruleWords(key, parsed.value);
    let impact: string | undefined;
    if ((key === REST || key === REST_AFTER) && counted) {
      const beforeShort = shortRestCount(
        restsAfter(savedPolicy.quickTurnaroundRuleEnabled),
        savedPolicy.minimumRestMinutes,
      );
      const afterShort = shortRestCount(rests, minimumRestMinutes);
      impact =
        beforeShort === afterShort
          ? `${plural(afterShort, "short rest")} (no change)`
          : `Short rests: ${beforeShort} → ${afterShort}`;
    } else if (key === DAYS && counted) {
      const beforeLong = longRunCount(
        counted.runs,
        savedPolicy.maxConsecutiveWorkdays,
      );
      const afterLong = longRunCount(counted.runs, maxConsecutiveWorkdays);
      impact =
        beforeLong === afterLong
          ? `${plural(afterLong, "long stretch", "long stretches")} (no change)`
          : `Long stretches: ${beforeLong} → ${afterLong}`;
    }
    bundleDiffs.push({ key, label: ruleNames[key], before, after, impact });
  }

  return (
    <form
      className="rules"
      noValidate
      aria-busy={saving}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="view-head rules-head">
        <Heading id={headingId}>Rules</Heading>
        <div className="push cluster">
          <p className="rules-state" data-failed={outcome?.failed || undefined}>
            {outcome?.text ??
              (open.length ? `${plural(open.length, "change")} not saved` : "")}
          </p>
        </div>
      </header>
      <DirtyBar
        dirty={open.length > 0}
        busy={saving}
        saveLabel={
          open.length === 1 ? "Save rule" : `Save ${open.length} rules`
        }
        onDiscard={putBack}
      />
      <p className="rules-intro">
        Change a rule to see what it does to the current schedule. Nothing is
        saved until you press Save.
      </p>
      {policy.twoWeekAnchorDate === null && group !== "period" && (
        <div className="notice notice-warn rules-top-anchor-warn">
          <p style={{ margin: 0 }}>
            <strong>Two-week pay-period anchor date is not set.</strong> Staff
            with two-week minimums, maximums, or 2-week set schedules require it
            before generating a schedule.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setGroup("period");
              focusRule(PERIOD);
            }}
          >
            Set anchor date →
          </button>
        </div>
      )}
      <div className="rules-body">
        {groups.flatMap(([key, label, content]) => {
          const row = (
            <RuleRow
              key={key}
              label={label}
              selected={key === group}
              onSelect={() => setGroup(key)}
            >
              {content}
            </RuleRow>
          );
          return key === group
            ? [row, <Fragment key={`${key}-effect`}>{effect()}</Fragment>]
            : [row];
        })}
        <div className="rules-fixed">
          {bundleDiffs.length > 0 && (
            <section
              className="rules-bundle-diff"
              aria-label="Combined unsaved rule changes"
            >
              <div className="rules-bundle-head">
                <strong>
                  Pending changes ({plural(bundleDiffs.length, "rule")})
                </strong>
                {roster && (
                  <span className="fine-print">
                    Previewed against current schedule
                  </span>
                )}
              </div>
              <ul className="rules-bundle-list">
                {bundleDiffs.map((item) => (
                  <li key={item.key}>
                    <span className="rules-bundle-name">{item.label}</span>
                    <span className="rules-bundle-change">
                      {item.before} → <strong>{item.after}</strong>
                    </span>
                    {item.impact && (
                      <span className="tag tag-warn">{item.impact}</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <h2>Set by the app</h2>
          <p>
            Overtime starts after{" "}
            {hoursWords(policy.weeklyOvertimeThresholdMinutes)} in a work week.
          </p>
          <p>
            Holiday turns are counted from {policy.holidayRotationStartYear}.{" "}
            <Link to="/holidays">Open Holidays</Link>
          </p>
        </div>
      </div>
      {confirming && (
        <Confirmation
          title={
            policy.twoWeekAnchorDate === null
              ? "Remove the pay-period start?"
              : "Change the pay-period start?"
          }
          confirmLabel={
            policy.twoWeekAnchorDate === null
              ? "Remove pay-period start"
              : "Save changes"
          }
          danger={policy.twoWeekAnchorDate === null}
          busyLabel="Saving…"
          busy={saving}
          onConfirm={() => void save(true)}
          onCancel={() => setConfirming(false)}
        >
          <p>
            {ruleWords(PERIOD, savedValue(PERIOD))} →{" "}
            {policy.twoWeekAnchorDate
              ? displayFriendlyDate(policy.twoWeekAnchorDate)
              : "not set"}
          </p>
          {policy.twoWeekAnchorDate === null ? (
            <>
              {twoWeekStaffCount !== null && twoWeekStaffCount > 0 && (
                <p className="notice notice-warn">
                  <strong>
                    {plural(twoWeekStaffCount, "active employee")}
                  </strong>{" "}
                  currently use a two-week minimum or maximum (in addition to
                  any staff with 2-week set schedules).
                </p>
              )}
              <p>
                Without this date, two-week limits and minimums are not checked,
                and you can&rsquo;t generate or import a schedule while any
                active employee has a two-week rule or set schedule. Weekly
                overtime still follows the start of the work week.
              </p>
            </>
          ) : samePeriods ? (
            <p>
              Both dates start a pay period on the same two-week calendar. This
              date change leaves the boundaries for two-week limits, minimums
              and set schedules unchanged.
            </p>
          ) : (
            <p>
              Changing this date moves the boundaries for two-week limits and
              minimums. It can also switch weeks 1 and 2 of set schedules.
              Weekly overtime still follows the start of the work week.
            </p>
          )}
        </Confirmation>
      )}
    </form>
  );
}
