import { isActive, matchesFilter } from "../lib/records";
import { useSourceSaving, type DraftSwitch } from "../hooks/useDraftSwitch";
import { useId, useMemo, useRef, useState } from "react";
import { RecordStatusTag } from "../components/RecordStatusTag";
import {
  EmployeeRestrictionSection,
  type PersonRestrictionList,
} from "../components/RestrictionsPanel";
import type { useCommandQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useWriteGuard } from "../hooks/useWindowDraft";
import {
  archiveRestriction,
  createRestriction,
  restrictionData,
  updateRestriction,
  type Employee,
  type EmployeeRestriction,
  type RestrictionData,
} from "../lib/employees";
import {
  templateRestrictions,
  positionRestrictions,
} from "../components/restrictionTargets";
import { Confirmation, LoadError, RecordFeedback } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { formatHours } from "../lib/duration";
import type { ShiftTemplate, TemplateRestriction } from "../lib/shiftTemplates";
import type { Position, PositionRestriction } from "../lib/positionsCoverage";
import { plural } from "../lib/text";
import { sundayFirst, weekdayLabels } from "../lib/calendar";
import type { AppError, CommandResult, Weekday } from "../lib/ipc";
import {
  endsNextDay,
  isWholeDayBlock,
  minimumDetail,
  restrictionDescription,
} from "./format";
import { RestrictionForm } from "./RestrictionForm";
import { dayNames, type RestrictionWeek } from "./restrictionWeek";

type ListQuery<T> = ReturnType<typeof useCommandQuery<readonly T[]>>;

const newRestriction: RestrictionData = {
  restriction_kind: "recurring_day_time_block",
  time_of_day: null,
  weekday: "monday",
  start_time: "0900",
  end_time: "1700",
  active_status: "active",
  notes: null,
};

function RestrictionSummary({
  restriction: r,
}: {
  restriction: RestrictionData;
}) {
  if (
    r.restriction_kind === "time_of_day_block" ||
    isWholeDayBlock(r.start_time, r.end_time)
  )
    return <>{restrictionDescription(r)}</>;
  return (
    <>
      {r.weekday ? weekdayLabels[r.weekday] : ""}{" "}
      <span className="display">
        {r.start_time}–{r.end_time}
      </span>
      {endsNextDay(r) ? " (ends next day)" : ""}
    </>
  );
}

/**
 * Direct titled sections for what one person never works:
 * Blocked days & times (open by default) plus collapsible Shifts and Positions.
 */
export function EmployeeRestrictions({
  employee,
  reloadEmployee,
  edits,
  onSavingDays,
  times,
  shiftBlocks,
  positionBlocks,
  templates,
  positions,
  week,
  workweekStart = "sunday",
  headingId,
}: {
  employee: Employee;
  reloadEmployee: () => void;
  edits: DraftSwitch;
  onSavingDays: (saving: boolean) => void;
  times: PersonRestrictionList<EmployeeRestriction>;
  shiftBlocks: PersonRestrictionList<TemplateRestriction>;
  positionBlocks: PersonRestrictionList<PositionRestriction>;
  templates: ListQuery<ShiftTemplate>;
  positions: ListQuery<Position>;
  week: RestrictionWeek | null;
  workweekStart?: Weekday;
  headingId?: string;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const filter = showArchived ? "all" : "current";

  const startIdx = sundayFirst.indexOf(workweekStart);
  const visible = useMemo(() => {
    const day = (r: EmployeeRestriction) => {
      if (!r.weekday) return 7;
      const idx = sundayFirst.indexOf(r.weekday);
      return idx < 0 ? 7 : (idx - startIdx + 7) % 7;
    };
    return (times.data ?? [])
      .filter((r) => matchesFilter(r, filter))
      .sort((a, b) => day(a) - day(b));
  }, [times.data, filter, startIdx]);

  const timeFormId = useId();
  const onTimeSaving = useSourceSaving(edits, timeFormId);
  const [draft, setDraft] = useState<{
    restriction: EmployeeRestriction | null;
    data: RestrictionData;
    saved: readonly RestrictionData[];
  } | null>(null);
  const [archive, setArchive] = useState<EmployeeRestriction | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation(onTimeSaving);
  useWriteGuard(busy, "time restrictions", feedback?.failed);
  const fallbackTitleId = useId();
  const titleId = headingId ?? fallbackTitleId;
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = (onlyIfLost = false) =>
    focusAfterRender(() => heading.current, onlyIfLost);
  const focusSave = () =>
    focusAfterRender(() => {
      const target =
        form.current?.querySelector<HTMLElement>(
          'button[type="submit"]:enabled',
        ) ?? form.current?.querySelector<HTMLElement>("button:enabled");
      target?.focus({ preventScroll: true });
      return null;
    }, true);

  const archived = employee.archived_at !== null;
  const [seenArchived, setSeenArchived] = useState(archived);
  if (seenArchived !== archived) {
    setSeenArchived(archived);
    setDraft(null);
    setArchive(null);
    setFeedback(null);
  }

  function edit(restriction: EmployeeRestriction | null) {
    edits.changeFor(timeFormId, () => {
      setFeedback(null);
      setDraft({
        restriction,
        data: restriction
          ? restrictionData(restriction)
          : { ...newRestriction, weekday: workweekStart },
        saved: [],
      });
    });
  }
  useAnnouncement(
    !times.error && (times.data === null || times.stale)
      ? "Loading restrictions…"
      : null,
  );
  async function save(data: RestrictionData) {
    const restriction = draft?.restriction ?? null;
    const result = await run(
      () =>
        restriction
          ? updateRestriction(restriction, data)
          : createRestriction(employee.id, data),
      {
        success: "Restriction saved.",
        onSuccess: () => {
          setDraft(null);
          focusHeading(true);
        },
        onFailure: focusSave,
      },
    );
    if (
      result?.status === "validation_error" &&
      result.error.code === "duplicate_restriction"
    )
      times.reload();
  }
  function saveMany(
    items: readonly RestrictionData[],
    known: readonly RestrictionData[],
  ) {
    const saved: RestrictionData[] = [];
    const existing = [...known];
    async function saveDays(): Promise<CommandResult<unknown>> {
      let duplicate: AppError | null = null;
      for (const item of items) {
        const result = await createRestriction(employee.id, item);
        if (result.status === "success") {
          saved.push(item);
        } else if (
          result.status === "validation_error" &&
          result.error.code === "duplicate_restriction"
        ) {
          existing.push(item);
          duplicate = result.error;
        } else if ("error" in result) {
          const done = saved.length > 0 ? `${dayNames(saved)} saved. ` : "";
          const message = `${done}${dayNames([item])} not saved: ${result.error.message}`;
          return { ...result, error: { ...result.error, message } };
        } else {
          return result;
        }
      }
      if (duplicate && saved.length === 0) {
        const message = `This restriction already exists for ${dayNames(existing)}.`;
        return {
          status: "validation_error",
          error: { ...duplicate, message },
        };
      }
      return { status: "success", data: null };
    }
    async function saveBatch() {
      onSavingDays(true);
      try {
        return await saveDays();
      } finally {
        onSavingDays(false);
      }
    }
    void run(saveBatch, {
      success: () =>
        `${plural(saved.length, "restriction")} saved.` +
        (existing.length > 0
          ? ` ${dayNames(existing)} already had this restriction, so nothing changed there.`
          : ""),
      onSuccess: () => {
        setDraft(null);
        focusHeading(true);
      },
      onFailure: () => {
        if (saved.length)
          setDraft((d) => d && { ...d, saved: [...d.saved, ...saved] });
        focusSave();
      },
    });
  }
  const restrictionLabel = (row: EmployeeRestriction) =>
    `${row.active_status} time restriction for ${employee.display_name} · ${restrictionDescription(row)}`;
  function confirmArchive(restriction: EmployeeRestriction) {
    void run(() => archiveRestriction(restriction), {
      success: "Restriction archived.",
      onSuccess: () => {
        setArchive(null);
        setDraft(null);
        focusHeading();
      },
      onFailure: () => setArchive(null),
    });
  }

  const openDayCount = week?.openDayCount ?? 0;
  const weeks = employee.minimum_period === "two_week" ? 2 : 1;
  const maxTemplateMinutes = useMemo(() => {
    const active = templates.data?.filter(isActive) ?? [];
    if (active.length === 0) return 8 * 60;
    return Math.max(...active.map((t) => t.paid_minutes));
  }, [templates.data]);
  const estimatedCapacityMinutes = openDayCount * weeks * maxTemplateMinutes;
  const capacityTight =
    employee.minimum_period !== "none" &&
    employee.minimum_paid_minutes !== null &&
    estimatedCapacityMinutes < employee.minimum_paid_minutes;

  const shiftCount = shiftBlocks.currentCount ?? 0;
  const posCount = positionBlocks.currentCount ?? 0;

  return (
    <div className="emp-restrictions-flat">
      <section aria-labelledby={titleId}>
        <div className="toolbar">
          <h3 id={titleId} ref={heading} tabIndex={-1} className="emp-subhead">
            Blocked days &amp; times
            {times.currentCount !== null ? ` (${times.currentCount})` : ""}
          </h3>
          <div className="toolbar-end cluster">
            <label className="choice-line emp-show-archived">
              <input
                type="checkbox"
                checked={showArchived}
                disabled={busy}
                onChange={(e) => {
                  const next = e.target.checked;
                  times.onFilterChange(next ? "all" : "current");
                  setShowArchived(next);
                }}
              />
              <span>Show archived</span>
            </label>
            <button
              className="btn btn-sm"
              type="button"
              disabled={busy || archived || draft?.restriction === null}
              onClick={() => edit(null)}
            >
              Add time block
            </button>
          </div>
        </div>
        {!isActive(employee) && (
          <p className="notice notice-warn">
            Inactive and archived people are left out of new schedules. Time
            blocks still apply to their existing shifts.
          </p>
        )}
        {!draft && (
          <RecordFeedback
            feedback={feedback}
            busy={busy}
            onReload={() => {
              setDraft(null);
              setFeedback(null);
              times.reload();
            }}
            reloadLabel="Reload restrictions and discard edits"
          />
        )}
        {templates.error && (
          <LoadError message={templates.error} onRetry={templates.reload} />
        )}
        {week &&
          times.currentData &&
          templates.currentData &&
          capacityTight && (
            <p className="notice notice-warn">
              {employee.display_name} needs at least {minimumDetail(employee)}.
              At {formatHours(maxTemplateMinutes)} per open day, the estimate is{" "}
              {formatHours(estimatedCapacityMinutes)} over{" "}
              {plural(openDayCount * weeks, "open day")}.
            </p>
          )}
        {draft && (
          <>
            <RecordFeedback
              feedback={feedback}
              busy={busy}
              onReload={() => {
                setDraft(null);
                setFeedback(null);
                times.reload();
              }}
              reloadLabel="Reload restrictions and discard edits"
            />
            <RestrictionForm
              formRef={form}
              key={`${draft.restriction?.id ?? "new"}:${draft.restriction?.revision ?? 0}`}
              edits={edits}
              sourceId={timeFormId}
              initial={draft.data}
              editingId={draft.restriction?.id ?? null}
              current={times.currentData}
              saved={draft.saved}
              workweekStart={workweekStart}
              busy={busy}
              onSave={(data) => void save(data)}
              onSaveMany={saveMany}
              onCancel={() => {
                setDraft(null);
                setFeedback(null);
                focusHeading();
              }}
            />
          </>
        )}
        {times.error ? (
          <LoadError message={times.error} onRetry={times.reload} />
        ) : times.data === null || times.stale ? (
          <p className="status-line">Loading restrictions…</p>
        ) : visible.length === 0 ? (
          <p className="fine-print">No time restrictions match this filter.</p>
        ) : (
          <ul
            className="ruled-list"
            aria-labelledby={titleId}
            inert={times.loading}
            aria-busy={times.loading}
          >
            {visible.map((r) => (
              <li key={r.id} className="emp-restriction">
                <div className="emp-restriction-body">
                  <p className="emp-restriction-title">
                    <span>
                      <RestrictionSummary restriction={r} />
                    </span>
                    {!isActive(r) && <RecordStatusTag record={r} />}
                  </p>
                  {r.notes && <p className="prewrap emp-note">{r.notes}</p>}
                </div>
                {!archived && r.archived_at === null && (
                  <div className="cluster">
                    <button
                      className="btn btn-sm"
                      type="button"
                      disabled={busy || draft?.restriction?.id === r.id}
                      onClick={() => edit(r)}
                    >
                      Edit
                      <span className="visually-hidden">
                        {" "}
                        {restrictionLabel(r)}
                      </span>
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        edits.changeFor(timeFormId, () => {
                          setDraft(null);
                          setArchive(r);
                        })
                      }
                    >
                      Archive
                      <span className="visually-hidden">
                        {" "}
                        {restrictionLabel(r)}
                      </span>
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {archive && (
          <Confirmation
            title={`Archive ${restrictionDescription(archive)}?`}
            confirmLabel="Archive"
            busyLabel="Archiving…"
            danger
            busy={busy}
            onConfirm={() => confirmArchive(archive)}
            onCancel={() => setArchive(null)}
          >
            <p>
              Other restrictions and saved shifts stay unchanged. Archiving
              can&rsquo;t be undone.
            </p>
          </Confirmation>
        )}
      </section>

      <details className="emp-restriction-fold" open={shiftCount > 0}>
        <summary>
          Blocked shifts
          {shiftBlocks.currentCount !== null ? ` (${shiftCount})` : ""}
        </summary>
        <div className="emp-restriction-fold-body">
          <EmployeeRestrictionSection
            edits={edits}
            targets={templates}
            sharedRows={shiftBlocks}
            target={templateRestrictions}
            employee={employee}
            reloadEmployee={reloadEmployee}
          />
        </div>
      </details>

      <details className="emp-restriction-fold" open={posCount > 0}>
        <summary>
          Blocked positions
          {positionBlocks.currentCount !== null ? ` (${posCount})` : ""}
        </summary>
        <div className="emp-restriction-fold-body">
          <EmployeeRestrictionSection
            edits={edits}
            targets={positions}
            sharedRows={positionBlocks}
            target={positionRestrictions}
            employee={employee}
            reloadEmployee={reloadEmployee}
          />
        </div>
      </details>
    </div>
  );
}
