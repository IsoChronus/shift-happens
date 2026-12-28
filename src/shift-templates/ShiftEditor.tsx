import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router";
import { CloseIcon } from "../components/icons";
import { firstEscape, isSaveShortcut } from "../lib/dialogFocus";
import { RecordFeedback, RecordNameField } from "../RecordControls";
import {
  ActiveStatusField,
  DisplayLabelField,
  NotesInput,
  TimeInput,
} from "../components/RecordFields";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import { routeByKey } from "../lib/appManifest";
import type { Feedback } from "../lib/recordFeedback";
import { scrollIntoViewGently } from "../lib/reveal";
import type { ShiftTemplate, ShiftTemplateData } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { TimeOfDayChoice } from "./TimeOfDayChoice";
import { crossesMidnight, timesText, type ShiftTimes } from "./shiftDraft";
import type { ShiftUse } from "./shiftUsage";
import { breakRule, paidText, usePaidTime } from "./usePaidTime";

const NIGHT_MISMATCH =
  "Time of day is Night, but “Count as a night shift” is off.";

const weeklyNeeds = (
  <Link to={routeByKey.positions_coverage.path}>Weekly needs</Link>
);

/** What the selected shift is used for, and what saving would change. */
function ShiftSays({
  row,
  title,
  data,
  usable,
  dirty,
  blocked,
  use,
}: {
  row: ShiftTemplate;
  title: string;
  data: ShiftTemplateData;
  usable: boolean;
  dirty: boolean;
  blocked: boolean;
  use: ShiftUse | null | undefined;
}) {
  if (row.archived_at !== null)
    return (
      <p>
        <b>{title}</b> is archived. It can&rsquo;t be changed or used again.
      </p>
    );
  const moved = usable && timesText(data) !== timesText(row);
  const week = (count: number) => `${plural(count, "shift")} a week`;
  if (moved) {
    if (blocked) {
      const overnight = crossesMidnight(data);
      return (
        <>
          <p>
            <b className="shift-warn">
              {title} would now end{" "}
              {overnight ? "the next day" : "the same day"}.
            </b>{" "}
            {weeklyNeeds} expects it to end{" "}
            {overnight ? "the same day" : "the next day"}, so this can&rsquo;t
            be saved.
          </p>
          <small>
            Add a shift with these times instead, then choose it in Weekly
            needs.
          </small>
        </>
      );
    }
    return (
      <>
        <p>
          <b>
            {title} changes from {timesText(row)} to {timesText(data)}.
          </b>{" "}
          {use && use.perWeek > 0 && `${week(use.perWeek)} use it.`}
          {use === null && "Nothing uses it yet."}
        </p>
        <small>
          Schedules already made keep the old times. New drafts use the new
          ones.
          {data.name !== row.name && ` The name becomes “${data.name.trim()}”.`}
        </small>
      </>
    );
  }
  if (!usable)
    return (
      <p>
        <b>Type a start and an end</b>, like 0900 and 1730. They can&rsquo;t be
        the same.
      </p>
    );
  if (dirty)
    return (
      <p>
        <b>{title}</b> has changes that aren&rsquo;t saved yet.
      </p>
    );
  if (row.active_status === "inactive")
    return (
      <p>
        <b>{title}</b> is inactive, so it isn&rsquo;t offered for schedules.
      </p>
    );
  return (
    <p>
      <b>{title}</b>{" "}
      {use === undefined ? (
        `runs ${timesText(row)}.`
      ) : use === null ? (
        <>
          is not used, so new drafts leave it out. Choose it in {weeklyNeeds} to
          use it.
        </>
      ) : use.outsideWeek ? (
        <>
          is used in {use.outsideWeek}. To include it in a normal week, choose
          it in {weeklyNeeds}.
        </>
      ) : (
        `is used by ${week(use.perWeek)}.`
      )}
    </p>
  );
}

/** The times of the selected shift in numbers, what saving would do, and
 * everything else about the shift behind More. */
export function ShiftEditor({
  row,
  title,
  data,
  preview,
  dirty,
  use,
  busy,
  feedback,
  formRef,
  more,
  onMore,
  onTimes,
  onSettle,
  onChange,
  onPutBack,
  onSave,
  onArchive,
  onReload,
  onClose,
}: {
  /** Null when creating a new shift directly inside the inspector. */
  row: ShiftTemplate | null;
  title: string;
  data: ShiftTemplateData;
  /** Includes any automatic name change when a shorthand time is saved. */
  preview: ShiftTemplateData;
  dirty: boolean;
  use: ShiftUse | null | undefined;
  busy: boolean;
  feedback: Feedback | null;
  formRef: RefObject<HTMLFormElement | null>;
  more: boolean;
  onMore: (open: boolean) => void;
  /** `whole` is false while a time is still being typed. */
  onTimes: (times: Partial<ShiftTimes>, whole: boolean) => void;
  /** The typed times are done, however short they are. */
  onSettle: () => void;
  onChange: (patch: Partial<ShiftTemplateData>) => void;
  onPutBack: () => void;
  onSave: () => void;
  onArchive: () => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const moreId = useId();
  const moreRef = useRef<HTMLDivElement>(null);
  const nightSwitch = useRef<HTMLButtonElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const isNew = row === null;
  const archived = row !== null && row.archived_at !== null;
  const locked = busy || archived;
  // The weekly needs that use a shift count on the day it ends.
  const paid = usePaidTime(data);
  const blocked =
    row !== null && !!use && crossesMidnight(data) !== crossesMidnight(row);
  const canSave =
    !locked && paid !== null && !blocked && (!isNew || data.name.trim() !== "");
  const nightMismatch = data.time_of_day === "night" && !data.is_night_shift;
  // Read aloud when an edit causes it, not each time a saved shift opens.
  useAnnouncement(
    nightMismatch &&
      (isNew ||
        data.time_of_day !== row.time_of_day ||
        data.is_night_shift !== row.is_night_shift)
      ? NIGHT_MISMATCH
      : "",
  );
  useEffect(() => {
    if (more) scrollIntoViewGently(moreRef.current);
  }, [more]);

  const editorKey = useEffectEvent((event: KeyboardEvent) => {
    if (!formRef.current?.checkVisibility()) return;
    if (
      firstEscape(event) &&
      !document.querySelector("dialog[open], :popover-open")
    ) {
      event.preventDefault();
      if (!busy) onClose();
      return;
    }
    if (
      !isSaveShortcut(event) ||
      !(isNew ? canSave : dirty) ||
      document.querySelector("dialog[open]")
    )
      return;
    event.preventDefault();
    if (!event.repeat && !busy) formRef.current.requestSubmit();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => editorKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <form
      ref={formRef}
      className={`shift-editor${more ? " is-open" : ""}`}
      aria-label={isNew ? "Add a shift" : `Change ${title}`}
      onSubmit={(event) => {
        event.preventDefault();
        onSettle();
        if ((isNew || dirty) && canSave) onSave();
      }}
      onInvalidCapture={(event) => {
        // The browser can't show a problem in a field that is put away.
        if (more || !moreRef.current?.contains(event.target as Node)) return;
        event.preventDefault();
        onMore(true);
        focusAfterRender(() =>
          moreRef.current?.querySelector<HTMLElement>(
            ":is(input, textarea):invalid",
          ),
        );
      }}
    >
      <div className="shift-dock">
        <RecordFeedback
          feedback={feedback}
          busy={busy}
          errorsOnly
          onReload={onReload}
        />
        <div className="shift-dock-line">
          <div className="shift-says">
            <div className="cluster">
              <h2 style={{ margin: 0, fontSize: "16px" }}>
                {isNew ? "New shift" : title}
              </h2>
              {isNew ? (
                <span className="tag tag-info">New</span>
              ) : row.archived_at !== null ? (
                <span className="tag tag-archived">Archived</span>
              ) : row.active_status === "inactive" ? (
                <span className="tag">Inactive</span>
              ) : use === null ? (
                <span className="tag">Unused</span>
              ) : use && use.perWeek > 0 ? (
                <span className="tag display">
                  {plural(use.perWeek, "shift")}/wk
                </span>
              ) : null}
            </div>
            {isNew
              ? paid === null && (
                  <p>
                    <b>Type a start and an end</b>, like 0900 and 1730. They
                    can&rsquo;t be the same.
                  </p>
                )
              : (blocked ||
                  paid === null ||
                  (paid !== null && timesText(preview) !== timesText(row)) ||
                  row.archived_at !== null ||
                  use === null ||
                  Boolean(use?.outsideWeek)) && (
                  <ShiftSays
                    row={row}
                    title={title}
                    data={preview}
                    usable={paid !== null}
                    dirty={dirty}
                    blocked={blocked}
                    use={use}
                  />
                )}
          </div>
          <button
            type="button"
            className="btn btn-sm btn-quiet modal-close-btn"
            aria-label="Close shift details (Esc)"
            title="Close (Esc)"
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="shift-dock-line">
          <fieldset
            disabled={locked}
            className="shift-times"
            onBlur={onSettle}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                onSettle();
            }}
          >
            <legend className="visually-hidden">Times</legend>
            <TimeInput
              label="Start"
              value={data.start_time}
              showPresets
              onChange={(time, whole) =>
                onTimes({ start_time: time ?? "" }, whole)
              }
            />
            <TimeInput
              label="End"
              value={data.end_time}
              start={data.start_time}
              showPresets
              onChange={(time, whole) =>
                onTimes({ end_time: time ?? "" }, whole)
              }
            />
          </fieldset>
          <span className="shift-paid">
            {paid && <b>{paidText(paid)}. </b>}
            {breakRule}
          </span>
        </div>
        <fieldset disabled={locked} className="shift-core-fields">
          <legend className="visually-hidden">Core shift details</legend>
          <RecordNameField
            autoFocus={isNew}
            value={data.name}
            onChange={(name) => onChange({ name })}
          />
          <DisplayLabelField
            value={data.display_label}
            onChange={(display_label) => onChange({ display_label })}
          />
          <div className="field-group">
            <span className="field-label" id={`${moreId}-tod`}>
              Time of day
            </span>
            <TimeOfDayChoice
              value={data.time_of_day}
              disabled={locked}
              labelledBy={`${moreId}-tod`}
              fill
              onChange={(time_of_day) => onChange({ time_of_day })}
            />
          </div>
          <ActiveStatusField
            value={data.active_status}
            onChange={(active_status) => onChange({ active_status })}
          />
        </fieldset>
        {nightMismatch && (
          <p className="notice notice-warn">
            <span>
              {NIGHT_MISMATCH}{" "}
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  onChange({ is_night_shift: true });
                  if (!more) onMore(true);
                  focusAfterRender(() => nightSwitch.current);
                }}
              >
                Turn it on
              </button>
            </span>
          </p>
        )}
        <div className="shift-dock-line">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-expanded={more}
            aria-controls={moreId}
            onClick={() => onMore(!more)}
          >
            {more ? "Hide rules & notes" : "Rules & notes"}
          </button>
        </div>
      </div>
      <div ref={moreRef} id={moreId} className="shift-more" hidden={!more}>
        <fieldset disabled={locked}>
          <legend className="visually-hidden">Classification and rest</legend>
          <Row
            title="Count as a night shift"
            help="Checks that staff can work nights, and counts toward each person’s share of nights."
          >
            <button
              ref={nightSwitch}
              type="button"
              role="switch"
              className="fluent-switch"
              aria-checked={data.is_night_shift}
              aria-label="Count as a night shift"
              onClick={() => onChange({ is_night_shift: !data.is_night_shift })}
            />
          </Row>
          <Row
            title="Always rest after this shift"
            help="New drafts keep the minimum rest from Rules after it, even when the rest rule covers marked shifts only."
          >
            <button
              type="button"
              role="switch"
              className="fluent-switch"
              aria-checked={data.requires_recovery_after_shift}
              aria-label="Always rest after this shift"
              onClick={() =>
                onChange({
                  requires_recovery_after_shift:
                    !data.requires_recovery_after_shift,
                })
              }
            />
          </Row>
        </fieldset>
        <fieldset disabled={locked}>
          <legend>Notes</legend>
          <NotesInput
            value={data.notes}
            onChange={(text) => onChange({ notes: text || null })}
          />
        </fieldset>
      </div>
      {!archived && (
        <div className="shift-editor-footer">
          {isNew ? (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={onClose}
              >
                Cancel
              </button>
              <span className="push" />
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                title="Add shift (Ctrl+S)"
                disabled={!canSave}
              >
                {busy ? "Adding…" : "Add shift"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                onClick={onArchive}
              >
                Archive
              </button>
              <span className="push" />
              {dirty && (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={onPutBack}
                  >
                    Discard
                  </button>
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary"
                    title="Save shift (Ctrl+S)"
                    aria-disabled={!canSave || undefined}
                  >
                    {busy ? "Saving…" : "Save"}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
    </form>
  );
}

function Row({
  title,
  help,
  children,
}: {
  title: string;
  help: string;
  children: ReactNode;
}) {
  return (
    <div className="fluent-row">
      <div>
        <strong>{title}</strong>
        <span className="field-help">{help}</span>
      </div>
      {children}
    </div>
  );
}
