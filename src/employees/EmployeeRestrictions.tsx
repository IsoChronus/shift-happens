import { isActive, matchesFilter, type RecordFilter } from "../lib/records";
import type { DraftSwitch } from "../hooks/useDraftSwitch";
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
import { panelProps, tabProps, useTablistKeys } from "../hooks/useTablistKeys";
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
import {
  Confirmation,
  LoadError,
  RecordFeedback,
  RecordFilterSelect,
} from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import { formatHours } from "../lib/duration";
import type { ShiftTemplate, TemplateRestriction } from "../lib/shiftTemplates";
import type { Position, PositionRestriction } from "../lib/positionsCoverage";
import { plural } from "../lib/text";
import { mondayFirst, weekdayLabels } from "../lib/calendar";
import type { AppError, CommandResult } from "../lib/ipc";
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
  restriction_kind: "time_of_day_block",
  time_of_day: "day",
  weekday: null,
  start_time: null,
  end_time: null,
  active_status: "active",
  notes: null,
};

/** The restriction in words, with the clock range in the display face. */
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

type SubTab = "times" | "templates" | "positions";
const SUB_TABS: readonly SubTab[] = ["times", "templates", "positions"];

/**
 * What one person never works: times and shift types, shifts, and positions,
 * each with its count.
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
}) {
  const [subTab, setSubTab] = useState<SubTab>("times");
  const [filter, setFilter] = useState<RecordFilter>("current");

  // Match the form's weekday order. Keep the server's time order within a day.
  const visible = useMemo(() => {
    const day = (r: EmployeeRestriction) =>
      r.weekday ? mondayFirst.indexOf(r.weekday) : mondayFirst.length;
    return (times.data ?? [])
      .filter((r) => matchesFilter(r, filter))
      .sort((a, b) => day(a) - day(b));
  }, [times.data, filter]);

  const [draft, setDraft] = useState<{
    restriction: EmployeeRestriction | null;
    data: RestrictionData;
    /** What this form saved before another weekday failed. */
    saved: readonly RestrictionData[];
  } | null>(null);
  const [archive, setArchive] = useState<EmployeeRestriction | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation(
    edits.setSaving,
  );
  useWriteGuard(busy, "time restrictions", feedback?.failed);
  const titleId = useId();
  const tabsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const focusHeading = (onlyIfLost = false) =>
    focusAfterRender(() => heading.current, onlyIfLost);
  /**
   * Saving disables the form, which drops focus from it. The error above has
   * just scrolled into view, so focus returns without scrolling away from it.
   */
  const focusSave = () =>
    focusAfterRender(() => {
      // A partial save can leave Submit disabled until the rows reload.
      const target =
        form.current?.querySelector<HTMLElement>(
          'button[type="submit"]:enabled',
        ) ?? form.current?.querySelector<HTMLElement>("button:enabled");
      target?.focus({ preventScroll: true });
      return null;
    }, true);
  function switchTab(next: SubTab) {
    if (subTab === next) return;
    // The click or arrow already focused the new tab. Cancel should return
    // to the tab that still owns the edits.
    if (edits.dirty)
      document
        .getElementById(`${tabsId}-${subTab}`)
        ?.focus({ preventScroll: true });
    edits.change(() => {
      setDraft(null);
      setSubTab(next);
      if (edits.dirty)
        focusAfterRender(() => document.getElementById(`${tabsId}-${next}`));
    });
  }
  const onSubTabKey = useTablistKeys(SUB_TABS, subTab, switchTab);

  const archived = employee.archived_at !== null;
  const [seenArchived, setSeenArchived] = useState(archived);
  if (seenArchived !== archived) {
    setSeenArchived(archived);
    setDraft(null);
    setArchive(null);
    setFeedback(null);
  }

  function edit(restriction: EmployeeRestriction | null) {
    edits.change(() => {
      setFeedback(null);
      setDraft({
        restriction,
        data: restriction ? restrictionData(restriction) : newRestriction,
        saved: [],
      });
    });
  }
  useAnnouncement(
    subTab === "times" && !times.error && (times.data === null || times.stale)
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
  /** Saves one restriction per weekday. Days that already have it are left out. */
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
    // Each saved weekday emits its own change. Read the restrictions and
    // check the schedule once after the batch, including partial saves.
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
      // Days saved before the failure stay saved. Saving again continues with
      // the days that are left.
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

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="visually-hidden">
        Restrictions for {employee.display_name}
      </h2>
      <div
        className="pill-row emp-restriction-tabs"
        role="tablist"
        aria-label="Restriction categories"
        onKeyDown={onSubTabKey}
      >
        <button
          type="button"
          className="pill"
          disabled={edits.saving}
          {...tabProps(subTab === "times", `${tabsId}-times`)}
          onClick={() => switchTab("times")}
        >
          Times &amp; shift types
          {times.currentCount !== null && ` (${times.currentCount})`}
        </button>
        <button
          type="button"
          className="pill"
          disabled={edits.saving}
          {...tabProps(subTab === "templates", `${tabsId}-templates`)}
          onClick={() => switchTab("templates")}
        >
          Shifts
          {shiftBlocks.currentCount !== null &&
            ` (${shiftBlocks.currentCount})`}
        </button>
        <button
          type="button"
          className="pill"
          disabled={edits.saving}
          {...tabProps(subTab === "positions", `${tabsId}-positions`)}
          onClick={() => switchTab("positions")}
        >
          Positions
          {positionBlocks.currentCount !== null &&
            ` (${positionBlocks.currentCount})`}
        </button>
      </div>

      <div className="tab-panel" {...panelProps(`${tabsId}-${subTab}`)}>
        {subTab === "times" && (
          <>
            {!isActive(employee) && (
              <div className="notice notice-warn">
                <p>
                  Inactive and archived people are left out of new schedules.
                  Time blocks still apply to their existing shifts.
                </p>
              </div>
            )}
            <div className="toolbar">
              <RecordFilterSelect
                label="Status"
                value={filter}
                disabled={busy}
                onChange={(next) => {
                  times.onFilterChange(next);
                  setFilter(next);
                }}
              />
              <div className="toolbar-end">
                <button
                  className="btn"
                  type="button"
                  disabled={busy || archived || draft?.restriction === null}
                  onClick={() => edit(null)}
                >
                  Add time restriction
                </button>
              </div>
            </div>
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
            {week && times.currentData && templates.currentData && (
              <div className="person-parts-summary">
                <span className={`tag${capacityTight ? " tag-warn" : ""}`}>
                  {openDayCount}/7 days open · {week.openSlotCount}/21 parts
                </span>
                <span className="fine-print">
                  Use <strong>Paint blocks</strong> on the usual week grid above
                  for 1-click day or shift blocks, or add exact clock ranges
                  below.
                </span>
                {capacityTight && (
                  <p className="notice notice-warn">
                    {employee.display_name} needs at least{" "}
                    {minimumDetail(employee)}. At{" "}
                    {formatHours(maxTemplateMinutes)} per open day, the estimate
                    is {formatHours(estimatedCapacityMinutes)} over{" "}
                    {plural(openDayCount * weeks, "open day")}.
                  </p>
                )}
              </div>
            )}
            {times.error ? (
              <LoadError message={times.error} onRetry={times.reload} />
            ) : times.data === null || times.stale ? (
              <p className="status-line">Loading restrictions…</p>
            ) : visible.length === 0 ? (
              <div className="empty">
                <p>No times or shift types match this filter.</p>
              </div>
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
                        <RecordStatusTag record={r} />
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
                            edits.change(() => {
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
                  initial={draft.data}
                  editingId={draft.restriction?.id ?? null}
                  current={times.currentData}
                  saved={draft.saved}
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
          </>
        )}

        {subTab === "templates" && (
          <EmployeeRestrictionSection
            edits={edits}
            targets={templates}
            sharedRows={shiftBlocks}
            target={templateRestrictions}
            employee={employee}
            reloadEmployee={reloadEmployee}
          />
        )}

        {subTab === "positions" && (
          <EmployeeRestrictionSection
            edits={edits}
            targets={positions}
            sharedRows={positionBlocks}
            target={positionRestrictions}
            employee={employee}
            reloadEmployee={reloadEmployee}
          />
        )}
      </div>
    </section>
  );
}
