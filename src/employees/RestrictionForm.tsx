import { TimeInput, StatusAndNotesFields } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useEffect, useId, useState, type RefObject } from "react";
import {
  restrictionKindLabels,
  type EmployeeRestriction,
  type RestrictionData,
  type RestrictionKind,
} from "../lib/employees";
import { useAnnouncement } from "../lib/announce";
import { isActive } from "../lib/records";
import { plural } from "../lib/text";
import { TIMES_OF_DAY, timeOfDayTitle } from "../lib/timeOfDay";
import { localTimeMinutes, parseLocalTime } from "../lib/localTime";
import { useRevealOnMount } from "../lib/reveal";
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import { isWholeDayBlock } from "./format";
import { dayNames, sameRule } from "./restrictionWeek";
import type { Weekday } from "../lib/ipc";

function timeWindowBars(start: string | null, end: string | null) {
  if (!start || !end) return { overnight: false, sameDay: [], nextDay: [] };
  if (isWholeDayBlock(start, end)) {
    return {
      overnight: false,
      sameDay: [{ left: 0, width: 100 }],
      nextDay: [],
    };
  }
  if (start === end) return { overnight: false, sameDay: [], nextDay: [] };
  const s = parseLocalTime(start);
  const e = parseLocalTime(end);
  if (!s.ok || !e.ok) return { overnight: false, sameDay: [], nextDay: [] };
  const sm = localTimeMinutes(s.value);
  const em = localTimeMinutes(e.value);
  if (em > sm) {
    return {
      overnight: false,
      sameDay: [{ left: (sm / 1440) * 100, width: ((em - sm) / 1440) * 100 }],
      nextDay: [],
    };
  }
  return {
    overnight: true,
    sameDay: [{ left: (sm / 1440) * 100, width: ((1440 - sm) / 1440) * 100 }],
    nextDay: em > 0 ? [{ left: 0, width: (em / 1440) * 100 }] : [],
  };
}

export function RestrictionForm({
  formRef,
  edits,
  initial,
  editingId,
  current,
  saved,
  busy,
  onSave,
  onSaveMany,
  onCancel,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  edits: DraftSwitch;
  initial: RestrictionData;
  editingId: string | null;
  current: readonly EmployeeRestriction[] | null;
  saved: readonly RestrictionData[];
  busy: boolean;
  onSave: (data: RestrictionData) => void;
  onSaveMany: (
    items: readonly RestrictionData[],
    known: readonly RestrictionData[],
  ) => void;
  onCancel: () => void;
}) {
  const isNew = editingId === null;
  const [data, setData] = useGuardedDraft(initial, edits);
  const [selectedDays, setSelectedDays] = useState<readonly Weekday[]>(() => [
    initial.weekday ?? "monday",
  ]);
  const [savedClock, setSavedClock] = useState<{ start: string; end: string }>(
    () => ({
      start:
        initial.start_time &&
        !isWholeDayBlock(initial.start_time, initial.end_time)
          ? initial.start_time
          : "0900",
      end:
        initial.end_time &&
        !isWholeDayBlock(initial.start_time, initial.end_time)
          ? initial.end_time
          : "1700",
    }),
  );
  const wholeDay = isWholeDayBlock(data.start_time, data.end_time);
  const endHelpId = useId();
  const kindLabelId = useId();
  const shiftLabelId = useId();
  const dayLabelId = useId();
  const noticeId = useId();
  useRevealOnMount(formRef);
  // Opening the form disables the button that opened it, so focus moves here.
  // The line above already scrolls to the form.
  useEffect(() => {
    formRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [formRef]);

  function changeKind(kind: RestrictionKind) {
    if (kind === data.restriction_kind) return;
    const byTime = kind === "recurring_day_time_block";
    setData((d) => ({
      ...d,
      restriction_kind: kind,
      time_of_day: byTime ? null : "day",
      weekday: byTime ? (selectedDays[0] ?? "monday") : null,
      start_time: byTime ? "0900" : null,
      end_time: byTime ? "1700" : null,
    }));
  }

  function toggleDay(day: Weekday) {
    if (!isNew) {
      setSelectedDays([day]);
      setData((d) => ({ ...d, weekday: day }));
      return;
    }
    const has = selectedDays.includes(day);
    if (has && selectedDays.length === 1) return;
    const next = has
      ? selectedDays.filter((d) => d !== day)
      : [...selectedDays, day];
    const ordered = mondayFirst.filter((d) => next.includes(d));
    setSelectedDays(ordered);
    setData((d) => ({ ...d, weekday: ordered[0] ?? "monday" }));
  }

  const bars = timeWindowBars(data.start_time, data.end_time);
  const recurring = data.restriction_kind === "recurring_day_time_block";
  const multiDay = isNew && recurring && selectedDays.length > 1;
  const items = multiDay
    ? selectedDays.map((weekday) => ({ ...data, weekday }))
    : [data];
  const pending: RestrictionData[] = [];
  const existing: RestrictionData[] = [];
  for (const item of items) {
    // A partial save can include inactive rows, even after narrowing to one day.
    const alreadySaved = saved.some(
      (r) =>
        sameRule(r, item) &&
        r.active_status === item.active_status &&
        r.notes === item.notes,
    );
    const duplicate =
      item.active_status === "active" &&
      current?.some(
        (r) => r.id !== editingId && isActive(r) && sameRule(r, item),
      );
    if (alreadySaved || duplicate) existing.push(item);
    else pending.push(item);
  }
  const waiting = data.active_status === "active" && !current;
  const cannotSave = busy || waiting || pending.length === 0;
  const notice =
    busy || !existing.length
      ? null
      : recurring
        ? `This restriction already exists for ${dayNames(existing)}.`
        : "This shift type already has an active restriction.";
  useAnnouncement(notice);

  return (
    <form
      ref={formRef}
      className="panel-quiet emp-restriction-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (cannotSave) return;
        if (multiDay) onSaveMany(pending, existing);
        else onSave(data);
      }}
    >
      <fieldset className="form-section" disabled={busy}>
        <legend>
          {isNew ? "New time restriction" : "Edit time restriction"}
        </legend>
        <div className="fields">
          <div className="field-group span-all">
            <span className="field-label" id={kindLabelId}>
              Restrict by
            </span>
            <div
              className="segmented"
              role="group"
              aria-labelledby={kindLabelId}
            >
              {(["time_of_day_block", "recurring_day_time_block"] as const).map(
                (kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={data.restriction_kind === kind}
                    onClick={() => changeKind(kind)}
                  >
                    {restrictionKindLabels[kind]}
                  </button>
                ),
              )}
            </div>
          </div>

          {!recurring ? (
            <div className="field-group span-all">
              <span className="field-label" id={shiftLabelId}>
                Shift type
              </span>
              <div
                className="segmented"
                role="group"
                aria-labelledby={shiftLabelId}
              >
                {TIMES_OF_DAY.map((tod) => (
                  <button
                    key={tod}
                    type="button"
                    aria-pressed={(data.time_of_day ?? "day") === tod}
                    onClick={() => setData((d) => ({ ...d, time_of_day: tod }))}
                  >
                    {timeOfDayTitle[tod]}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="field-group span-all">
                <span className="field-label" id={dayLabelId}>
                  {isNew ? "Weekdays (pick one or more)" : "Weekday"}
                </span>
                <div
                  className="weekday-choices"
                  role="group"
                  aria-labelledby={dayLabelId}
                >
                  {mondayFirst.map((day) => {
                    const active = isNew
                      ? selectedDays.includes(day)
                      : (data.weekday ?? "monday") === day;
                    return (
                      <button
                        key={day}
                        type="button"
                        className="btn btn-sm"
                        aria-pressed={active}
                        onClick={() => toggleDay(day)}
                      >
                        {weekdayLabels[day].slice(0, 3)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="field-group span-all">
                <label className="person-check">
                  <input
                    type="checkbox"
                    checked={wholeDay}
                    onChange={(event) => {
                      if (event.target.checked) {
                        if (data.start_time && data.end_time && !wholeDay) {
                          setSavedClock({
                            start: data.start_time,
                            end: data.end_time,
                          });
                        }
                        setData((d) => ({
                          ...d,
                          start_time: "0000",
                          end_time: "0000",
                        }));
                      } else {
                        setData((d) => ({
                          ...d,
                          start_time: savedClock.start,
                          end_time: savedClock.end,
                        }));
                      }
                    }}
                  />
                  <span>All day (0000–0000)</span>
                </label>
              </div>
              {!wholeDay && (
                <>
                  <TimeInput
                    label="Start time"
                    value={data.start_time}
                    showPresets
                    onChange={(time) =>
                      setData((d) => ({ ...d, start_time: time }))
                    }
                  />
                  <div className="emp-field">
                    <TimeInput
                      label="End time"
                      value={data.end_time}
                      start={data.start_time}
                      describedBy={endHelpId}
                      showPresets
                      onChange={(time) =>
                        setData((d) => ({ ...d, end_time: time }))
                      }
                    />
                    <p id={endHelpId} className="field-help">
                      An end time before the start time ends the next day.
                    </p>
                  </div>
                </>
              )}
              {wholeDay && (
                <p id={endHelpId} className="field-help span-all">
                  This blocks the whole day, including the last minute before
                  midnight.
                </p>
              )}
              {(bars.sameDay.length > 0 || bars.nextDay.length > 0) && (
                <div className="span-all emp-block-clock" aria-hidden="true">
                  {bars.overnight && (
                    <span className="emp-block-clock-day">Same day</span>
                  )}
                  <div className="emp-block-clock-track">
                    {bars.sameDay.map((bar, i) => (
                      <span
                        key={i}
                        className="emp-block-clock-fill"
                        style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                      />
                    ))}
                  </div>
                  {bars.overnight && (
                    <>
                      <span className="emp-block-clock-day">Next day</span>
                      <div className="emp-block-clock-track">
                        {bars.nextDay.map((bar, i) => (
                          <span
                            key={i}
                            className="emp-block-clock-fill"
                            style={{
                              left: `${bar.left}%`,
                              width: `${bar.width}%`,
                            }}
                          />
                        ))}
                      </div>
                    </>
                  )}
                  <div className="emp-block-clock-ticks">
                    <span>0000</span>
                    <span>0600</span>
                    <span>1200</span>
                    <span>1800</span>
                    <span>2400</span>
                  </div>
                </div>
              )}
            </>
          )}

          <StatusAndNotesFields
            value={data}
            rows={2}
            onChange={(patch) =>
              setData((previous) => ({ ...previous, ...patch }))
            }
          />
        </div>
      </fieldset>
      {notice && (
        <p className="field-help" id={noticeId}>
          {notice}
        </p>
      )}
      <div className="form-actions">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={cannotSave}
          aria-describedby={notice ? noticeId : undefined}
        >
          {busy
            ? "Saving…"
            : !multiDay || waiting
              ? "Save restriction"
              : pending.length
                ? `Save ${plural(pending.length, "restriction")}`
                : "Nothing to save"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => edits.change(onCancel)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
