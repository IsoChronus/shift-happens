import {
  memo,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { usePointerDrag } from "../hooks/usePointerDrag";
import { formatHours } from "../lib/duration";
import type { ShiftTemplate, ShiftTemplateData } from "../lib/shiftTemplates";
import { shiftGroup, timeOfDayClass } from "../lib/timeOfDay";
import {
  axisPercent,
  dragTimes,
  shiftSpan,
  timesText,
  type ShiftTimes,
  type Span,
} from "./shiftDraft";
import type { ShiftUse } from "./shiftUsage";

type ChangeTimes = (times: ShiftTimes) => void;

function lineOf(row: ShiftTemplate, use: ShiftUse | null | undefined) {
  if (row.archived_at !== null) return "Archived";
  if (row.active_status === "inactive") return "Inactive";
  if (use === undefined) return "";
  return use ? use.where : <b>Not used</b>;
}

/** One shift on the clock. Only the selected one gets `draft`, always with
 * times that can be drawn. */
export const ShiftLane = memo(function ShiftLane({
  row,
  name,
  use,
  axis,
  selected,
  draft,
  paidMinutes,
  onSelect,
  onTimes,
  onDragActiveChange,
}: {
  row: ShiftTemplate;
  name: string;
  /** Null when nothing asks for this shift, undefined while that is unknown. */
  use: ShiftUse | null | undefined;
  axis: Span;
  selected: boolean;
  draft?:
    | (ShiftTimes & Pick<ShiftTemplateData, "time_of_day" | "is_night_shift">)
    | undefined;
  paidMinutes: number | null;
  onSelect: (row: ShiftTemplate) => void;
  onTimes: ChangeTimes | undefined;
  onDragActiveChange?: ((active: boolean) => void) | undefined;
}) {
  const lane = useRef<HTMLLIElement>(null);
  // Its buttons can make the lane taller, and the bar at the bottom of the
  // window must not cover them.
  useEffect(() => {
    if (selected) lane.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const saved = shiftSpan(row);
  const shown = draft ?? row;
  const span = draft ? shiftSpan(draft) : saved;
  const moved = timesText(shown) !== timesText(row);
  const off = row.active_status === "inactive";
  const usage =
    !moved && !off && row.archived_at === null
      ? (use?.title ?? use?.where)
      : undefined;
  const place = (at: Span): CSSProperties => ({
    left: `${axisPercent(at.start, axis)}%`,
    width: `${axisPercent(at.end, axis) - axisPercent(at.start, axis)}%`,
  });
  return (
    <li
      ref={lane}
      className={`shift-lane${selected ? " is-selected" : ""}${off || use === null ? " is-unused" : ""}`}
    >
      <button
        type="button"
        className="shift-lane-name"
        data-shift={row.id}
        aria-current={selected ? "true" : undefined}
        aria-label={usage ? `${name}, ${usage}` : undefined}
        title={usage ? `${name} · ${usage}` : name}
        onClick={() => onSelect(row)}
      >
        <strong>{name}</strong>
        <span>{moved ? `Was ${timesText(row)}` : lineOf(row, use)}</span>
      </button>
      <LaneTrack
        axis={axis}
        span={selected && row.archived_at === null ? span : null}
        onTimes={onTimes}
        onDragActiveChange={onDragActiveChange}
      >
        {moved && saved && (
          <span
            className="shift-bar-was"
            style={place(saved)}
            aria-hidden="true"
          />
        )}
        {span && (
          <span
            className={`shift-bar ${timeOfDayClass[shiftGroup(shown)]}${axisPercent(span.end, axis) > 80 ? " is-late" : ""}`}
            style={place(span)}
          >
            <span>{timesText(shown)}</span>
          </span>
        )}
      </LaneTrack>
      <span className="shift-lane-hours">
        {paidMinutes !== null && <b>{formatHours(paidMinutes)}</b>}
        {moved && <small>was {formatHours(row.paid_minutes)}</small>}
      </span>
    </li>
  );
});

function LaneTrack({
  axis,
  span,
  onTimes,
  onDragActiveChange,
  children,
}: {
  axis: Span;
  span: Span | null;
  onTimes: ChangeTimes | undefined;
  onDragActiveChange?: ((active: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<keyof ShiftTimes | "move" | null>(
    null,
  );
  const steps = span && {
    start: axisPercent(span.start, axis),
    end: axisPercent(span.end, axis),
  };
  const open = span !== null;

  const drag = usePointerDrag(open && !!onTimes);
  function startDrag(
    mode: keyof ShiftTimes | "move",
    event: React.PointerEvent<HTMLElement>,
  ) {
    if (!onTimes || !span || !track.current) return;
    const { width } = track.current.getBoundingClientRect();
    if (width <= 0) return;
    drag(event, () => {
      const startX = event.clientX;
      const scale = (axis.end - axis.start) / width;
      setDragging(mode);
      onDragActiveChange?.(true);
      return {
        move(clientX) {
          const times = dragTimes(span, mode, (clientX - startX) * scale);
          if (times) onTimes(times);
        },
        end() {
          setDragging(null);
          onDragActiveChange?.(false);
        },
      };
    });
  }
  return (
    <div
      ref={track}
      className={`shift-track${dragging ? (dragging === "move" ? " is-moving" : " is-dragging") : ""}`}
    >
      {children}
      {steps && onTimes && (
        <>
          <span
            role="presentation"
            className={`shift-drag-body${dragging === "move" ? " is-active" : ""}`}
            style={{
              left: `${steps.start}%`,
              width: `${Math.max(0, steps.end - steps.start)}%`,
            }}
            title="Drag bar to slide shift preserving duration (snaps to 15 min)"
            onPointerDown={(e) => startDrag("move", e)}
          />
          <span
            role="presentation"
            className={`shift-drag-handle is-start${dragging === "start_time" ? " is-active" : ""}`}
            style={{ left: `${steps.start}%` }}
            title="Drag to adjust start time (snaps to 15 min)"
            onPointerDown={(e) => startDrag("start_time", e)}
          />
          <span
            role="presentation"
            className={`shift-drag-handle is-end${dragging === "end_time" ? " is-active" : ""}`}
            style={{ left: `${steps.end}%` }}
            title="Drag to adjust end time (snaps to 15 min)"
            onPointerDown={(e) => startDrag("end_time", e)}
          />
        </>
      )}
    </div>
  );
}
