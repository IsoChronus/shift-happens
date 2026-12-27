import type { RefObject } from "react";
import {
  RecordStatusTag,
  UnsavedIndicator,
} from "../components/RecordStatusTag";
import type { HolidayListEntry, HolidaySet } from "../lib/holidays";
import { displayFriendlyDate } from "../lib/localDate";
import { holidaySets, type HolidayLabel } from "./labels";

function HolidaySetTag({ set }: { set: HolidaySet }) {
  const label = holidaySets.find((s) => s.value === set)?.label ?? set;
  const tone =
    set === "a"
      ? "tag tag-set-a"
      : set === "b"
        ? "tag tag-set-b"
        : "tag tag-muted";
  return <span className={tone}>{label}</span>;
}

export function HolidayList({
  year,
  rows,
  totalCount,
  collisionDates,
  labelHoliday,
  selectedId,
  dirty = false,
  busy,
  headingRef,
  onChoose,
  onResetFilters,
  onAdd,
}: {
  /** The year the rows' dates are for. */
  year: number;
  rows: readonly HolidayListEntry[];
  totalCount: number;
  collisionDates: ReadonlySet<string>;
  labelHoliday: HolidayLabel;
  selectedId: string | null;
  dirty?: boolean | undefined;
  busy: boolean;
  /** The list's count line, which takes focus after an archive. */
  headingRef: RefObject<HTMLParagraphElement | null>;
  onChoose: (row: HolidayListEntry) => void;
  onResetFilters?: (() => void) | undefined;
  onAdd?: (() => void) | undefined;
}) {
  return (
    <div className="split-list">
      <p ref={headingRef} tabIndex={-1} className="split-list-header">
        <span>
          {totalCount === 0
            ? "No holidays added yet"
            : rows.length === 0
              ? "No holidays match these filters"
              : rows.length === 1
                ? "1 holiday"
                : `${rows.length} holidays`}
        </span>
      </p>
      {rows.length === 0 ? (
        <div className="empty" style={{ margin: 12 }}>
          <p>
            {totalCount === 0
              ? "No holidays added yet."
              : "No holidays match these filters."}
          </p>
          {totalCount === 0 && onAdd ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={onAdd}
            >
              Add holiday
            </button>
          ) : (
            onResetFilters && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onResetFilters}
              >
                Reset filters
              </button>
            )
          )}
        </div>
      ) : (
        <ul className="record-list" aria-label="Holidays">
          {rows.map((row) => {
            const selected = row.id === selectedId;
            const hasCollision =
              row.resolved_date !== null &&
              collisionDates.has(row.resolved_date);
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className={`record-item${selected ? " is-selected" : ""}`}
                  aria-current={selected ? "true" : undefined}
                  disabled={busy}
                  onClick={() => onChoose(row)}
                >
                  <span className="record-title">
                    {labelHoliday(row)}
                    {selected && dirty && <UnsavedIndicator />}
                    {hasCollision && (
                      <span className="tag tag-danger">Collision</span>
                    )}
                    <RecordStatusTag record={row} />
                  </span>
                  <span className="record-meta hol-item-meta">
                    {row.resolved_date ? (
                      <span className="display">
                        {displayFriendlyDate(row.resolved_date)}
                      </span>
                    ) : (
                      `No date in ${year}`
                    )}
                  </span>
                  <span className="record-meta hol-item-meta">
                    <HolidaySetTag set={row.holiday_set} />
                    {row.coverage_behavior === "custom" ? (
                      <span className="tag tag-info">Custom</span>
                    ) : (
                      <span>Normal coverage</span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
