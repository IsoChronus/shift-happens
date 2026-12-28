import { TimeInput, StatusAndNotesFields } from "../components/RecordFields";
import { useGuardedDraft, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useEffect, useId, useMemo, useState, type RefObject } from "react";
import { isSaveShortcut } from "../lib/dialogFocus";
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
import { useRevealOnMount } from "../lib/reveal";
import { sundayFirst, weekdayLabels } from "../lib/calendar";
import { endsNextDay, isWholeDayBlock, WHOLE_DAY } from "./format";
import { dayNames, sameRule } from "./restrictionWeek";
import type { Weekday } from "../lib/ipc";

export function RestrictionForm({
  formRef,
  edits,
  sourceId,
  initial,
  editingId,
  current,
  saved,
  workweekStart = "sunday",
  busy,
  onSave,
  onSaveMany,
  onCancel,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  edits: DraftSwitch;
  sourceId?: string;
  initial: RestrictionData;
  editingId: string | null;
  current: readonly EmployeeRestriction[] | null;
  saved: readonly RestrictionData[];
  workweekStart?: Weekday;
  busy: boolean;
  onSave: (data: RestrictionData) => void;
  onSaveMany: (
    items: readonly RestrictionData[],
    known: readonly RestrictionData[],
  ) => void;
  onCancel: () => void;
}) {
  const fallbackSourceId = useId();
  const formSourceId = sourceId ?? fallbackSourceId;
  const isNew = editingId === null;
  const orderedWeekdays = useMemo(() => {
    const startIdx = sundayFirst.indexOf(workweekStart);
    return Array.from(
      { length: 7 },
      (_, i) => sundayFirst[(startIdx + i) % 7]!,
    );
  }, [workweekStart]);
  const initialDay = initial.weekday ?? workweekStart;
  const [selectedDays, setSelectedDays] = useState<readonly Weekday[]>(() => [
    initialDay,
  ]);
  const daysDirty =
    isNew && (selectedDays.length !== 1 || selectedDays[0] !== initialDay);
  const [data, setData] = useGuardedDraft(
    initial,
    edits,
    daysDirty,
    formSourceId,
  );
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
      weekday: byTime ? (selectedDays[0] ?? workweekStart) : null,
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
    const ordered = orderedWeekdays.filter((d) => next.includes(d));
    setSelectedDays(ordered);
    setData((d) => ({ ...d, weekday: ordered[0] ?? workweekStart }));
  }

  const recurring = data.restriction_kind === "recurring_day_time_block";
  const multiDay = isNew && recurring && selectedDays.length > 1;
  const items = multiDay
    ? selectedDays.map((weekday) => ({ ...data, weekday }))
    : [data];
  const pending: RestrictionData[] = [];
  const existing: RestrictionData[] = [];
  for (const item of items) {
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

  const summaryDays = (isNew ? selectedDays : [data.weekday ?? workweekStart])
    .map((d) => weekdayLabels[d].slice(0, 3))
    .join(", ");
  const clockSummary = wholeDay
    ? "All day"
    : data.start_time && data.end_time
      ? `${data.start_time}–${data.end_time}${endsNextDay(data) ? " (next day)" : ""}`
      : "";

  return (
    <form
      ref={formRef}
      className="panel-quiet emp-restriction-form"
      onKeyDown={(e) => {
        if (isSaveShortcut(e.nativeEvent)) {
          e.preventDefault();
          if (!e.repeat) e.currentTarget.requestSubmit();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (cannotSave) return;
        if (multiDay) onSaveMany(pending, existing);
        else onSave(data);
      }}
    >
      <fieldset className="form-section" disabled={busy}>
        <legend>{isNew ? "New time block" : "Edit time block"}</legend>
        <div className="fields">
          {!isNew && (
            <div className="field-group span-all">
              <span className="field-label" id={kindLabelId}>
                Restrict by
              </span>
              <div
                className="segmented"
                role="group"
                aria-labelledby={kindLabelId}
              >
                {(
                  ["recurring_day_time_block", "time_of_day_block"] as const
                ).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={data.restriction_kind === kind}
                    onClick={() => changeKind(kind)}
                  >
                    {restrictionKindLabels[kind]}
                  </button>
                ))}
              </div>
            </div>
          )}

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
              <p className="field-help">
                To disable a whole shift type for this person, prefer the Works
                toggles on the Overview tab.
              </p>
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
                  {orderedWeekdays.map((day) => {
                    const active = isNew
                      ? selectedDays.includes(day)
                      : (data.weekday ?? workweekStart) === day;
                    return (
                      <button
                        key={day}
                        type="button"
                        className="btn btn-sm"
                        aria-label={weekdayLabels[day]}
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
                          start_time: WHOLE_DAY.start,
                          end_time: WHOLE_DAY.end,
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
                  <span>All day</span>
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
              {clockSummary && (
                <p className="span-all emp-block-summary display">
                  Blocks: <strong>{summaryDays}</strong> · {clockSummary}
                </p>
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
              ? "Save block"
              : pending.length
                ? `Save ${plural(pending.length, "block")}`
                : "Nothing to save"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => edits.changeFor(formSourceId, onCancel)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
