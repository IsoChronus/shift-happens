import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { useAsyncQuery, type useCommandQuery } from "../hooks/useCommandQuery";
import {
  useGuardedDraft,
  useSourceSaving,
  type DraftSwitch,
} from "../hooks/useDraftSwitch";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useWriteGuard } from "../hooks/useWindowDraft";
import { LoadError, RecordFeedback } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { shortWeekdays, sundayFirst, weekdayNames } from "../lib/calendar";
import { formatHours } from "../lib/duration";
import type { Employee } from "../lib/employees";
import type { Weekday } from "../lib/ipc";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { Popover } from "../Popover";
import { isSaveShortcut } from "../lib/dialogFocus";
import { isActive } from "../lib/records";
import { updateSetSchedule, type SetSchedule } from "../lib/setSchedules";
import {
  restrictionTargetLabels,
  type ShiftTemplate,
} from "../lib/shiftTemplates";
import { canWorkShiftType } from "../lib/timeOfDay";
import { loadWeeklyShiftCounts } from "../shift-templates/shiftUsage";

interface Draft {
  repeat_weeks: 1 | 2;
  days: readonly (string | null)[];
}

/** The employee's standing pattern: one shift or none for each weekday. */
export function SetScheduleSection({
  employee,
  edits,
  sourceId,
  saved,
  templates,
  missingAnchor,
  workweekStart = "sunday",
  onDone,
}: {
  employee: Employee;
  edits: DraftSwitch;
  sourceId?: string;
  saved: ReturnType<typeof useCommandQuery<SetSchedule>>;
  templates: ReturnType<typeof useCommandQuery<readonly ShiftTemplate[]>>;
  missingAnchor: boolean;
  workweekStart?: Weekday;
  onDone?: (() => void) | undefined;
}) {
  const fallbackSourceId = useId();
  const setSourceId = sourceId ?? fallbackSourceId;
  const onSetSaving = useSourceSaving(edits, setSourceId);
  // If weekly counts are unavailable, offer shifts in template order.
  const usage = useAsyncQuery("usage", () =>
    loadWeeklyShiftCounts().catch(() => new Map<string, number>()),
  );
  const mutation = useRecordMutation(onSetSaving);
  useWriteGuard(mutation.busy, "the set schedule", mutation.feedback?.failed);
  // Saving or reloading can remove the focused control. Leave focus alone
  // if it has already moved elsewhere.
  const heading = useRef<HTMLHeadingElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current || saved.loading || templates.loading || usage.loading)
      return;
    refocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body)
      heading.current?.focus({ preventScroll: true });
  });
  function reloadSaved() {
    refocus.current = true;
    saved.reload();
  }
  useOtherScreenChanges(usage.reload);
  // Keep the last read while refreshing so an open draft stays mounted.
  const schedule = saved.stale ? null : saved.data;
  const error = saved.error || templates.error;
  const missing = !schedule || !templates.data || !usage.data;
  const loading = !error && missing;
  useAnnouncement(loading ? "Loading set schedule…" : null);
  return (
    <section>
      {missing && (
        <header>
          <h3 ref={heading} tabIndex={-1}>
            Set schedule
          </h3>
        </header>
      )}
      {error && (
        <LoadError
          message={error}
          onRetry={() => {
            if (saved.error) reloadSaved();
            if (templates.error) templates.reload();
          }}
        />
      )}
      {loading && <p>Loading set schedule…</p>}
      {schedule && templates.data && usage.data && (
        <SetScheduleForm
          // A new revision replaces the draft with what was saved.
          key={schedule.revision}
          headingRef={heading}
          employee={employee}
          saved={schedule}
          templates={templates.data}
          usage={usage.data}
          workweekStart={workweekStart}
          missingAnchor={missingAnchor}
          edits={edits}
          sourceId={setSourceId}
          ready={!!saved.currentData && !!templates.currentData}
          saving={mutation.busy || saved.loading}
          onSave={(draft) =>
            void mutation.run(
              () =>
                updateSetSchedule(
                  employee.id,
                  schedule.revision,
                  draft.repeat_weeks,
                  draft.days,
                ),
              {
                success: draft.days.some(Boolean)
                  ? "Set schedule saved."
                  : "Set schedule removed.",
                onSuccess: (next) => {
                  refocus.current = true;
                  saved.accept(next);
                },
              },
            )
          }
          onNothingToSave={() => {
            refocus.current = true;
            mutation.setFeedback({
              message: "No changes to save.",
              stale: false,
              failed: false,
            });
          }}
          onDone={onDone}
        />
      )}
      {!schedule && onDone && (
        <div className="person-form-actions">
          <button type="button" className="btn btn-quiet" onClick={onDone}>
            Done
          </button>
        </div>
      )}
      <RecordFeedback
        feedback={mutation.feedback}
        busy={mutation.busy}
        onReload={() => {
          mutation.setFeedback(null);
          reloadSaved();
        }}
        reloadLabel="Reload the saved set schedule and discard edits"
      />
    </section>
  );
}

function SetScheduleForm({
  headingRef,
  employee,
  saved,
  templates,
  usage,
  workweekStart,
  missingAnchor,
  edits,
  sourceId,
  ready,
  saving,
  onSave,
  onNothingToSave,
  onDone,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  employee: Employee;
  saved: SetSchedule;
  templates: readonly ShiftTemplate[];
  usage: ReadonlyMap<string, number>;
  workweekStart: Weekday;
  missingAnchor: boolean;
  edits: DraftSwitch;
  sourceId: string;
  ready: boolean;
  saving: boolean;
  onSave: (draft: Draft) => void;
  onNothingToSave: () => void;
  onDone?: (() => void) | undefined;
}) {
  const initial: Draft = { repeat_weeks: saved.repeat_weeks, days: saved.days };
  const [draft, setDraft] = useGuardedDraft(initial, edits, false, sourceId);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  // A failed refresh keeps the draft and its Discard action available.
  // Only a save in progress should hold navigation until it finishes.
  const busy = saving || !ready;
  const readOnly = employee.archived_at !== null;
  const byId = useMemo(
    () => new Map(templates.map((t) => [t.id, t])),
    [templates],
  );
  const labels = useMemo(
    () => restrictionTargetLabels(templates, true),
    [templates],
  );
  const activeTemplates = useMemo(
    () => templates.filter(isActive),
    [templates],
  );
  const activeOptions = useMemo(
    () =>
      activeTemplates.map((t) => (
        <option key={t.id} value={t.id}>
          {labels.get(t.id)}
        </option>
      )),
    [activeTemplates, labels],
  );

  // Match the server over a full cycle. Going from two weeks to one repeats
  // week 1 on the second week, just like copying week 1 into week 2.
  function addsRetiredShift(days: Draft["days"]) {
    for (let day = 0; day < 14; day++) {
      const id = days[day % days.length];
      if (!id || id === saved.days[day % saved.days.length]) continue;
      const shift = byId.get(id);
      if (!shift || !isActive(shift)) return true;
    }
    return false;
  }
  const week1 = draft.days.slice(0, 7);
  const swapped = [...draft.days.slice(7), ...week1];
  const copyBlocked = draft.repeat_weeks === 2 && addsRetiredShift(week1);
  const swapBlocked = draft.repeat_weeks === 2 && addsRetiredShift(swapped);
  const retired = addsRetiredShift(draft.days);
  // Clearing the pattern saves an empty weekly schedule even when the
  // existing pattern used two weeks.
  const twoWeekBlocked = missingAnchor && draft.repeat_weeks === 2;
  const invalid = retired || (twoWeekBlocked && draft.days.some(Boolean));

  // The week 2 that "Every week" took away, for going back to two weeks. Null
  // when it was no more than a copy of week 1.
  const droppedWeek2 = useRef<Draft["days"] | null>(null);
  const [undoSnapshot, setUndoSnapshot] = useState<{
    label: string;
    draft: Draft;
  } | null>(null);

  function setRepeat(repeat_weeks: 1 | 2) {
    if (repeat_weeks === draft.repeat_weeks) return;
    setUndoSnapshot(null);
    if (repeat_weeks === 1) {
      const week2 = draft.days.slice(7);
      droppedWeek2.current = week2.some((id, day) => id !== week1[day])
        ? week2
        : null;
      setDraft({ repeat_weeks, days: week1 });
    } else {
      // Two weeks start as a copy of the one-week pattern.
      const week2 = droppedWeek2.current ?? week1;
      droppedWeek2.current = null;
      setDraft({ repeat_weeks, days: [...week1, ...week2] });
    }
  }
  /** Starts over from another pattern, without the week 2 of this one. */
  function replaceDraft(next: Draft, undoLabel?: string) {
    droppedWeek2.current = null;
    if (undoLabel && draft.days.some(Boolean)) {
      setUndoSnapshot({ label: undoLabel, draft });
    } else {
      setUndoSnapshot(null);
    }
    setDraft(next);
  }
  function setDay(day: number, id: string) {
    setUndoSnapshot(null);
    setDraft((d) => ({
      ...d,
      days: d.days.map((value, i) => (i === day ? id || null : value)),
    }));
  }
  function copyWeek1To2() {
    setUndoSnapshot(null);
    setDraft({ repeat_weeks: 2, days: [...week1, ...week1] });
  }
  function swapWeeks() {
    setUndoSnapshot(null);
    setDraft({ repeat_weeks: 2, days: swapped });
  }
  function clearAll() {
    replaceDraft(
      { ...draft, days: draft.days.map(() => null) },
      "Cleared all set shifts.",
    );
  }

  // Prefer the employee's time of day, then the highest weekly demand.
  // A tie keeps the first shift in the template list.
  const preferredTemplate = useMemo(() => {
    let best: ShiftTemplate | undefined;
    let preferred = false;
    let most = -1;
    for (const t of activeTemplates) {
      if (!canWorkShiftType(employee, t.time_of_day, t.is_night_shift))
        continue;
      const matches = t.time_of_day === employee.preferred_time_of_day;
      if (preferred && !matches) continue;
      const count = usage.get(t.id) ?? 0;
      if (matches !== preferred || count > most) {
        best = t;
        preferred = matches;
        most = count;
      }
    }
    return best;
  }, [activeTemplates, employee, usage]);

  const [presetTemplateId, setPresetTemplateId] = useState<string>("");
  const chosenPresetTemplate =
    (presetTemplateId ? byId.get(presetTemplateId) : null) ?? preferredTemplate;

  function applyPreset(
    repeat_weeks: 1 | 2,
    dayIndexes: readonly number[],
    presetLabel: string,
  ) {
    if (!chosenPresetTemplate) return;
    const len = repeat_weeks * 7;
    const days: (string | null)[] = Array.from({ length: len }, (_, idx) =>
      dayIndexes.includes(idx) ? chosenPresetTemplate.id : null,
    );
    replaceDraft({ repeat_weeks, days }, `Applied ${presetLabel}.`);
  }

  const weeks = draft.repeat_weeks === 2 ? [0, 1] : [0];
  // Preserve the unit's workweek start column order across both 1w and 2w views.
  const firstDay = sundayFirst.indexOf(workweekStart);
  const weekStats = weeks.map((week) => {
    const slice = draft.days.slice(week * 7, week * 7 + 7);
    let count = 0;
    let minutes = 0;
    for (const id of slice) {
      if (!id) continue;
      count += 1;
      minutes += byId.get(id)?.paid_minutes ?? 0;
    }
    return { count, minutes };
  });
  const totalShifts = weekStats.reduce((sum, w) => sum + w.count, 0);
  const totalMinutes = weekStats.reduce((sum, w) => sum + w.minutes, 0);
  const weeklyCap =
    employee.maximum_period === "week" && employee.maximum_paid_minutes !== null
      ? Math.min(2400, employee.maximum_paid_minutes)
      : 2400;
  const heavyWeeks = weekStats
    .map((stats, idx) => ({ idx, minutes: stats.minutes }))
    .filter((w) => w.minutes > weeklyCap);

  const headerSummary =
    totalShifts === 0
      ? "Not set"
      : `${totalShifts} set ${totalShifts === 1 ? "shift" : "shifts"}, ${formatHours(totalMinutes)} ${draft.repeat_weeks === 2 ? "every two weeks" : "a week"}`;

  return (
    <>
      <header>
        <h3 ref={headingRef} tabIndex={-1}>
          Set schedule
        </h3>
        <span className="display set-schedule-summary">{headerSummary}</span>
      </header>
      <form
        className="set-schedule"
        onKeyDown={(e) => {
          if (isSaveShortcut(e.nativeEvent)) {
            e.preventDefault();
            if (!e.repeat && !readOnly) e.currentTarget.requestSubmit();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty || busy || readOnly || invalid) return;
          // With no shifts before or now, there is nothing to save.
          if (draft.days.some(Boolean) || saved.days.some(Boolean)) {
            setUndoSnapshot(null);
            onSave(draft);
          } else {
            replaceDraft(initial);
            onNothingToSave();
          }
        }}
      >
        <p className="muted">
          A new draft gives {employee.display_name} these shifts first. Time
          off, restrictions and work rules still apply.
        </p>
        <div className="set-schedule-bar">
          <div
            className="segmented"
            role="group"
            aria-label="How often it repeats"
          >
            <button
              type="button"
              disabled={readOnly || busy || copyBlocked}
              aria-pressed={draft.repeat_weeks === 1}
              onClick={() => setRepeat(1)}
            >
              Every week
            </button>
            <button
              type="button"
              disabled={readOnly || busy || missingAnchor}
              aria-pressed={draft.repeat_weeks === 2}
              onClick={() => setRepeat(2)}
            >
              Every two weeks
            </button>
          </div>
          {!readOnly && (
            <div className="cluster" style={{ gap: 6 }}>
              {chosenPresetTemplate && (
                <Popover
                  label="Apply pattern…"
                  className="btn btn-sm"
                  panelLabel="Common weekly patterns"
                  panelRole="dialog"
                  panelClassName="menu set-schedule-presets-pop"
                  disabled={busy}
                >
                  <div className="stack" style={{ padding: 10, minWidth: 220 }}>
                    <label className="set-schedule-preset-shift">
                      <span>Pattern shift</span>
                      <select
                        value={chosenPresetTemplate.id}
                        disabled={busy}
                        onChange={(e) => setPresetTemplateId(e.target.value)}
                      >
                        {activeOptions}
                      </select>
                    </label>
                    <div className="pill-row">
                      <button
                        type="button"
                        className="pill"
                        disabled={busy}
                        onClick={() => applyPreset(1, [1, 2, 3], "Mon–Wed")}
                      >
                        Mon–Wed
                      </button>
                      <button
                        type="button"
                        className="pill"
                        disabled={busy}
                        onClick={() => applyPreset(1, [4, 5, 6], "Thu–Sat")}
                      >
                        Thu–Sat
                      </button>
                      <button
                        type="button"
                        className="pill"
                        disabled={busy || missingAnchor}
                        onClick={() =>
                          applyPreset(
                            2,
                            [1, 2, 5, 6, 7, 10, 11],
                            "2-2-3 over two weeks",
                          )
                        }
                      >
                        2-2-3 (2w)
                      </button>
                      <button
                        type="button"
                        className="pill"
                        disabled={busy}
                        onClick={() => applyPreset(1, [1, 2, 3, 4], "Mon–Thu")}
                      >
                        Mon–Thu
                      </button>
                      <button
                        type="button"
                        className="pill"
                        disabled={busy}
                        onClick={() =>
                          applyPreset(1, [1, 2, 3, 4, 5], "Mon–Fri")
                        }
                      >
                        Mon–Fri
                      </button>
                    </div>
                  </div>
                </Popover>
              )}
              {draft.repeat_weeks === 2 && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy || copyBlocked || missingAnchor}
                    onClick={copyWeek1To2}
                  >
                    Copy week 1 to week 2
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy || swapBlocked || missingAnchor}
                    onClick={swapWeeks}
                  >
                    Swap weeks
                  </button>
                </>
              )}
              {totalShifts > 0 && (
                <button
                  type="button"
                  className="btn btn-quiet btn-sm"
                  disabled={busy}
                  onClick={(event) => {
                    // This button goes away with the last shift.
                    focusNearestHeading(event);
                    clearAll();
                  }}
                >
                  Clear all
                </button>
              )}
            </div>
          )}
        </div>
        {!readOnly && missingAnchor && (
          <p className="field-help">
            To use a two-week pattern, set the pay period start in{" "}
            <Link to="/rules">Rules</Link>.
          </p>
        )}
        {!readOnly && (retired || copyBlocked || swapBlocked) && (
          <p className="notice notice-warn">
            Inactive or archived shifts can stay only on their saved days.
            Replace or clear them before moving them to other days.
          </p>
        )}
        {undoSnapshot && !readOnly && (
          <div className="notice notice-info set-schedule-undo" role="status">
            <span>{undoSnapshot.label}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => {
                const restore = undoSnapshot.draft;
                setUndoSnapshot(null);
                setDraft(restore);
              }}
            >
              Undo
            </button>
          </div>
        )}
        {!readOnly && heavyWeeks.length > 0 && (
          <p className="notice notice-warn">
            {heavyWeeks
              .map((w) =>
                weeks.length > 1
                  ? `Week ${w.idx + 1} totals ${formatHours(w.minutes)}`
                  : `This pattern totals ${formatHours(w.minutes)}`,
              )
              .join("; ")}{" "}
            (above {formatHours(weeklyCap)}/wk).
          </p>
        )}
        {draft.repeat_weeks === 2 && !missingAnchor && (
          <p className="field-help" style={{ margin: 0 }}>
            Two-week cycle parity aligns with the pay period start in Rules.
          </p>
        )}
        {weeks.map((week) => {
          const stats = weekStats[week]!;
          return (
            <fieldset key={week} className="set-schedule-week-block">
              <legend className="set-schedule-week-head">
                <span className="set-schedule-week-label">
                  {weeks.length > 1 ? `Week ${week + 1}` : "Each week"}
                </span>
                <span className="display set-schedule-week-total">
                  {stats.count === 0
                    ? "Off"
                    : `${stats.count} ${stats.count === 1 ? "shift" : "shifts"} · ${formatHours(stats.minutes)}`}
                </span>
              </legend>
              <div className="set-schedule-table-wrap">
                <table className="data-table set-schedule-table">
                  <thead>
                    <tr>
                      <th scope="col">Day</th>
                      <th scope="col">Shift</th>
                      <th scope="col" className="num">
                        Hours
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from(
                      { length: 7 },
                      (_, i) => (firstDay + i) % 7,
                    ).map((weekday) => {
                      const name = weekdayNames[weekday]!;
                      const day = week * 7 + weekday;
                      const current = draft.days[day] ?? null;
                      const chosen = current
                        ? (byId.get(current) ?? null)
                        : null;
                      const isWeekend = weekday === 0 || weekday === 6;
                      return (
                        <tr
                          key={name}
                          className={isWeekend ? "is-weekend" : undefined}
                        >
                          <th scope="row" title={name}>
                            {shortWeekdays[weekday]}
                          </th>
                          <td>
                            <select
                              aria-label={`${weeks.length > 1 ? `Week ${week + 1} ` : ""}${name}`}
                              value={current ?? ""}
                              disabled={readOnly || busy || twoWeekBlocked}
                              onChange={(e) => setDay(day, e.target.value)}
                            >
                              <option value="">Off</option>
                              {current && (!chosen || !isActive(chosen)) && (
                                <option value={current}>
                                  {chosen
                                    ? labels.get(current)
                                    : "Shift not found"}
                                </option>
                              )}
                              {activeOptions}
                            </select>
                          </td>
                          <td className="num display">
                            {chosen
                              ? formatHours(chosen.paid_minutes)
                              : current
                                ? "Missing shift"
                                : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </fieldset>
          );
        })}
        {readOnly ? (
          <div className="person-form-actions set-schedule-actions">
            <p className="muted" style={{ margin: 0 }}>
              Archived people can&rsquo;t be changed.
            </p>
            {onDone && (
              <button type="button" className="btn btn-quiet" onClick={onDone}>
                Done
              </button>
            )}
          </div>
        ) : (
          <div className="person-form-actions set-schedule-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!dirty || busy || invalid}
            >
              {saving ? "Saving…" : "Save set schedule"}
            </button>
            {dirty && (
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => replaceDraft(initial)}
              >
                Discard changes
              </button>
            )}
            {onDone && (
              <button
                type="button"
                className="btn btn-quiet"
                disabled={saving}
                onClick={onDone}
              >
                Done
              </button>
            )}
          </div>
        )}
      </form>
    </>
  );
}
