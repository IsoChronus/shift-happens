import { slotLabel } from "../lib/board";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useDialogDraft, useWriteGuard } from "../hooks/useWindowDraft";
import { DirtySwitchDialog } from "../RecordControls";
import { useMemo, useRef, useState } from "react";
import { useAnnouncement } from "../lib/announce";
import { scheduleClock } from "../lib/handoffWeeks";
import { nameError, plural } from "../lib/text";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { exclusionLabels } from "../lib/generation";
import { editorFindingLabel } from "../lib/editorText";
import { canCopyWeek, type Schedule } from "../lib/schedules";
import {
  displayLocalDate,
  localWeekday,
  moveDate,
  parseLocalDate,
} from "../lib/localDate";
import { weekdayNames } from "../lib/calendar";
import { planLabel } from "../year/yearPlan";
import { OpenCreated } from "./OpenCreated";
import { ReviewDialog, ReviewTable } from "./ReviewDialog";

interface Decision {
  date: string;
  position: string;
  slot_index: number;
  required_count: number;
  start: string;
  end: string;
  employee: string | null;
  copy_as: string | null;
  copied: boolean;
  reasons: string[];
}
interface Preview {
  token: string;
  rows: Decision[];
  unmatched: number;
  extras: number;
}
const isException = (row: Decision) => !!row.copy_as || row.reasons.length > 0;
function weekdayOf(date: string) {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localWeekday(parsed.value) : null;
}
const labels: Readonly<Record<string, string>> = {
  ...exclusionLabels,
  source_open: "Already open",
  new_slot: "Added shift slot",
  coverage_changed: "Position or shift changed",
};

/** 7-day week starts available inside a source schedule. */
function sourceWeeks(source: Schedule): { label: string; start: string }[] {
  const maxStart = moveDate(source.end_date, -6);
  if (!maxStart) return [];
  const list: { label: string; start: string }[] = [];
  let cursor = source.start_date;
  let index = 1;
  while (cursor && cursor <= maxStart && index <= 12) {
    list.push({ label: `Week ${index}`, start: cursor });
    cursor = moveDate(cursor, 7);
    index++;
  }
  return list;
}

export function CopyWeek({
  plans,
  openId,
  onCreated,
  onClose,
}: {
  plans: readonly Schedule[];
  /** The schedule open behind the dialog, copied from unless another is chosen. */
  openId?: string | undefined;
  onCreated?: (() => void) | undefined;
  onClose: () => void;
}) {
  const [createdId, setCreatedId] = useState("");
  const sources = useMemo(
    () =>
      plans.filter(canCopyWeek).map((p) => ({
        ...p,
        label: `${planLabel(p)} · ${p.status === "final" ? "Final" : "Draft"}`,
      })),
    [plans],
  );
  const [sourceId, setSourceId] = useState("");
  const first = openId ? sources.find((p) => p.id === openId) : sources[0];
  const source = sourceId ? sources.find((p) => p.id === sourceId) : first;
  const [from, setFrom] = useState(source?.start_date ?? "");
  const [start, setStart] = useState(moveDate(from, 7));
  const [name, setName] = useState("");
  const defaultName = start
    ? "Week of " + displayLocalDate(start)
    : "New draft";
  const [action, setAction] = useState<"preview" | "create" | null>(null);
  const busy = action !== null;
  const [startTouched, setStartTouched] = useState(false);
  const [startEdited, setStartEdited] = useState(false);
  const [editingDates, setEditingDates] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [exceptions, setExceptions] = useState(true);
  const previewButton = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  useWriteGuard(action === "create", "the week copy", !!error);
  const { requestClose, confirmation } = useDialogDraft(
    !createdId &&
      (!!name.trim() ||
        source?.id !== first?.id ||
        from !== (first?.start_date ?? "") ||
        start !== moveDate(from, 7)),
    "the week copy",
    onClose,
  );
  function reset() {
    setError("");
    setPreview(null);
  }
  const effectiveName = name.trim() || defaultName;
  const draftNameError = name.trim() ? nameError(name, "Draft name") : "";
  async function review(save: boolean) {
    if (busy || !source || draftNameError) return;
    const request = {
      source_id: source.id,
      source_revision: source.revision,
      source_start: from,
      destination_start: start,
      name: effectiveName,
    };
    setAction(save && preview ? "create" : "preview");
    setError("");
    try {
      if (save && preview) {
        const plan = readCommandResult(
          await desktopInvoke<Schedule>("create_week_copy", {
            request: { request, token: preview.token },
          }),
        );
        setCreatedId(plan.id);
      } else {
        const result = readCommandResult(
          await desktopInvoke<Preview>("preview_week_copy", { request }),
        );
        setPreview(result);
        setEditingDates(false);
        setExceptions(result.rows.some(isException));
      }
    } catch (e) {
      setError(errorText(e));
      setPreview(null);
      if (save) focusAfterRender(() => previewButton.current);
    } finally {
      setAction(null);
    }
  }
  const open = useMemo(
    () => preview?.rows.reduce((n, row) => (row.copied ? n : n + 1), 0) ?? 0,
    [preview],
  );
  const shown = useMemo(
    () =>
      (exceptions ? preview?.rows.filter(isException) : preview?.rows) ?? [],
    [preview, exceptions],
  );
  const weekChips = useMemo(
    () => (source ? sourceWeeks(source) : []),
    [source],
  );
  const fromWeekday = weekdayOf(from);
  const startWeekday = weekdayOf(start);
  const weekdayMismatch =
    fromWeekday !== null &&
    startWeekday !== null &&
    fromWeekday !== startWeekday;
  useAnnouncement(
    action === "create"
      ? "Creating draft…"
      : action === "preview"
        ? "Checking the new week…"
        : null,
  );
  useAnnouncement(error || null, "assertive");
  useAnnouncement(
    startTouched && weekdayMismatch
      ? `The copied days start on a ${weekdayNames[fromWeekday]}. Start the new week on a ${weekdayNames[fromWeekday]} too.`
      : null,
  );
  useAnnouncement(
    preview
      ? [
          `${preview.rows.length - open} copied`,
          `${open} left open`,
          plural(preview.unmatched, "unmatched slot"),
          preview.extras > 0
            ? `${plural(preview.extras, "extra shift")} skipped`
            : "",
        ]
          .filter(Boolean)
          .join(", ") + "."
      : null,
    "polite",
    preview,
  );
  if (createdId)
    return (
      <OpenCreated id={createdId} onCreated={onCreated} onClose={onClose} />
    );
  const footer = source ? (
    <div className="review-footer-bar">
      <span className="summary-line" role="status">
        {busy
          ? action === "create"
            ? "Creating draft…"
            : "Checking the new week…"
          : ""}
      </span>
      <div className="cluster">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={requestClose}
        >
          Cancel
        </button>
        <button
          ref={previewButton}
          type="button"
          className={preview ? "btn" : "btn btn-primary"}
          disabled={!from || !start || weekdayMismatch || !!draftNameError}
          aria-disabled={busy}
          onClick={() => void review(false)}
        >
          {preview ? "Refresh preview" : "Preview week"}
        </button>
        {preview && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!!draftNameError}
            aria-disabled={busy}
            onClick={() => void review(true)}
          >
            {action === "create" ? "Creating draft…" : "Create draft"}
          </button>
        )}
      </div>
    </div>
  ) : undefined;

  const showForm = !preview || editingDates;

  return (
    <ReviewDialog
      title="Copy a week"
      subtitle="Reuse seven days of assignments in a new draft starting on the same weekday. Notes and locks stay behind."
      busy={busy}
      footer={footer}
      onClose={requestClose}
    >
      {confirmation && <DirtySwitchDialog {...confirmation} />}
      {!source ? (
        <p>A source schedule must span at least seven days.</p>
      ) : (
        <>
          {preview && !editingDates && (
            <div className="copy-summary-bar">
              <div>
                <strong>{effectiveName}</strong>
                <span className="fine-print">
                  From {source.label} ({displayLocalDate(from)} –{" "}
                  {displayLocalDate(moveDate(from, 6))}) →{" "}
                  {displayLocalDate(start)} –{" "}
                  {displayLocalDate(moveDate(start, 6))}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setEditingDates(true)}
              >
                Edit dates
              </button>
            </div>
          )}

          {showForm && (
            <>
              <fieldset disabled={busy} className="review-fields">
                <label>
                  Source schedule
                  <select
                    value={source.id}
                    onChange={(e) => {
                      const next = sources.find((p) => p.id === e.target.value);
                      if (next) {
                        setSourceId(next.id);
                        setFrom(next.start_date);
                        setStart(moveDate(next.start_date, 7));
                        setStartEdited(false);
                        reset();
                      }
                    }}
                  >
                    {sources.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  New draft name
                  <input
                    value={name}
                    placeholder={defaultName}
                    aria-invalid={draftNameError ? true : undefined}
                    onChange={(e) => {
                      setName(e.target.value);
                      setError("");
                    }}
                  />
                  {draftNameError && (
                    <span className="field-error">{draftNameError}</span>
                  )}
                </label>
                <div className="copy-date-field">
                  <label>
                    Copy from
                    <input
                      type="date"
                      min={source.start_date}
                      max={moveDate(source.end_date, -6)}
                      value={from}
                      onChange={(e) => {
                        setFrom(e.target.value);
                        if (!startEdited) setStart(moveDate(e.target.value, 7));
                        reset();
                      }}
                    />
                  </label>
                  <span className="field-help">
                    Through{" "}
                    {moveDate(from, 6)
                      ? displayLocalDate(moveDate(from, 6))
                      : "—"}
                  </span>
                  {weekChips.length > 1 && (
                    <div className="pill-row copy-week-chips">
                      {weekChips.map((w) => (
                        <button
                          key={w.start}
                          type="button"
                          className="pill"
                          aria-pressed={from === w.start}
                          onClick={() => {
                            setFrom(w.start);
                            if (!startEdited) setStart(moveDate(w.start, 7));
                            reset();
                          }}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="copy-date-field">
                  <label>
                    New week starts
                    {fromWeekday !== null
                      ? ` (${weekdayNames[fromWeekday]})`
                      : ""}
                    <input
                      type="date"
                      step={7}
                      min={from ? moveDate(from, -364) : undefined}
                      value={start}
                      onChange={(e) => {
                        setStart(e.target.value);
                        setStartEdited(true);
                        reset();
                      }}
                      onBlur={() => setStartTouched(true)}
                    />
                  </label>
                  <span className="field-help">
                    Through{" "}
                    {moveDate(start, 6)
                      ? displayLocalDate(moveDate(start, 6))
                      : "—"}
                  </span>
                  {from && (
                    <div className="pill-row copy-week-chips">
                      {([1, 2, 4] as const).map((wks) => {
                        const target = moveDate(from, wks * 7);
                        if (!target) return null;
                        return (
                          <button
                            key={wks}
                            type="button"
                            className="pill"
                            aria-pressed={start === target}
                            onClick={() => {
                              setStart(target);
                              setStartEdited(true);
                              reset();
                            }}
                          >
                            +{wks} wk{wks === 1 ? "" : "s"}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </fieldset>
              <p className="fine-print">
                Current coverage and rules apply. Conflicts, unmatched shifts,
                and requested time off leave slots open.
              </p>
            </>
          )}
          {weekdayMismatch &&
            (() => {
              const delta = (fromWeekday - startWeekday + 7) % 7;
              const snapped = moveDate(start, delta);
              return (
                <div className="notice notice-warn cluster">
                  <span>
                    The copied days start on a{" "}
                    <strong>{weekdayNames[fromWeekday]}</strong>. Start the new
                    week on a {weekdayNames[fromWeekday]} too.
                  </span>
                  {snapped && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setStart(snapped);
                        setStartEdited(true);
                        reset();
                      }}
                    >
                      Snap to {weekdayNames[fromWeekday]} (
                      {displayLocalDate(snapped)})
                    </button>
                  )}
                </div>
              );
            })()}
          {error && <p className="notice notice-error">{error}</p>}
          {preview && (
            <>
              <div className="kpi-strip" role="group" aria-label="Copy summary">
                <div className="kpi-tile is-ok">
                  <span className="kpi-label">Copied</span>
                  <strong className="kpi-value">
                    {preview.rows.length - open}
                  </strong>
                </div>
                <div className={`kpi-tile${open > 0 ? " is-warn" : ""}`}>
                  <span className="kpi-label">Left open</span>
                  <strong className="kpi-value">{open}</strong>
                </div>
                <div className="kpi-tile">
                  <span className="kpi-label">Unmatched shifts</span>
                  <strong className="kpi-value">{preview.unmatched}</strong>
                </div>
                {preview.extras > 0 && (
                  <div className="kpi-tile">
                    <span className="kpi-label">Extra shifts skipped</span>
                    <strong className="kpi-value">{preview.extras}</strong>
                  </div>
                )}
              </div>
              <div
                className="cluster"
                style={{ justifyContent: "space-between" }}
              >
                <span className="fine-print">
                  {shown.length} {shown.length === 1 ? "row" : "rows"} shown
                </span>
                <label className="choice-line">
                  <input
                    type="checkbox"
                    checked={exceptions}
                    onChange={(e) => setExceptions(e.target.checked)}
                  />
                  Exceptions only
                </label>
              </div>
              {shown.length ? (
                <ReviewTable
                  key={String(exceptions)}
                  rowKey={(r) =>
                    `${r.date}:${r.position}:${r.slot_index}:${r.start}`
                  }
                  headers={[
                    "Date",
                    "Position",
                    "Actual time",
                    "Source staff",
                    "Decision",
                  ]}
                  rows={shown}
                  render={(r) => (
                    <>
                      <td>{displayLocalDate(r.date)}</td>
                      <td>
                        {slotLabel(r.position, r.slot_index, r.required_count)}
                      </td>
                      <td>{scheduleClock(r.date, r.start, r.end)}</td>
                      <td>{r.employee ?? "—"}</td>
                      <td>
                        <span
                          className={
                            r.copied && !r.copy_as
                              ? "tag tag-ok"
                              : "tag tag-warn"
                          }
                        >
                          {r.copy_as
                            ? `Copy as ${r.copy_as}`
                            : r.copied
                              ? "Copy"
                              : "Leave open"}
                        </span>
                        {r.reasons.map((reason) => (
                          <div key={reason} className="field-help">
                            {labels[reason] ?? editorFindingLabel(reason)}
                          </div>
                        ))}
                      </td>
                    </>
                  )}
                />
              ) : (
                <p>No exceptions.</p>
              )}
            </>
          )}
        </>
      )}
    </ReviewDialog>
  );
}
