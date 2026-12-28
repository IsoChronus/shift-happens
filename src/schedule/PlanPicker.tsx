import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { MenuChevron, Popover } from "../Popover";
import { useUnkeptDrafts } from "../draft/unkeptDraftList";
import { displayLocalDate } from "../lib/localDate";
import { scheduleHref, type Schedule } from "../lib/schedules";
import { textSearchKey } from "../lib/text";

/** Switches the workspace to another draft or final plan. Archived plans are
 * listed in All schedules. */
export function PlanPicker({
  schedules,
  details,
  openId,
  currentId,
  onSwitch,
  onGenerate,
  onImport,
  triggerLabel,
  triggerTitle,
  triggerClassName,
}: {
  schedules: readonly Schedule[];
  details: ReadonlyMap<string, string>;
  openId: string | null;
  currentId: string | null;
  onSwitch: () => void;
  onGenerate?: (() => void) | undefined;
  onImport?: (() => void) | undefined;
  triggerLabel?: ReactNode;
  triggerTitle?: string;
  triggerClassName?: string;
}) {
  // Archiving a schedule can shorten this list while the picker is closed.
  // Keep a used filter visible, even as its last character is erased.
  const [query, setQuery] = useState<string | null>(null);
  const unkeptDrafts = useUnkeptDrafts(schedules);
  const unkeptIds = useMemo(
    () => new Set(unkeptDrafts.map((s) => s.id)),
    [unkeptDrafts],
  );
  const needle = textSearchKey(query ?? "");
  const { drafts, finals } = useMemo(() => {
    const matches = needle
      ? schedules.filter((schedule) => {
          const hay = textSearchKey(
            [
              schedule.name,
              displayLocalDate(schedule.start_date),
              displayLocalDate(schedule.end_date),
              details.get(schedule.id) ?? "",
            ].join(" "),
          );
          return hay.includes(needle);
        })
      : schedules;
    return {
      drafts: matches.filter((s) => s.status === "draft"),
      finals: matches.filter((s) => s.status !== "draft"),
    };
  }, [schedules, details, needle]);

  const showSearch = schedules.length >= 4 || query !== null;
  const renderList = (items: readonly Schedule[]) => (
    <ul className="plan-picker-list">
      {items.map((schedule) => (
        <li key={schedule.id}>
          <Link
            className="plan-picker-item"
            data-menu-item=""
            to={scheduleHref(schedule.id)}
            aria-current={schedule.id === openId ? "true" : undefined}
            onClick={(event) => {
              setQuery(null);
              // With one of these keys held, the link doesn't switch the plan.
              const modified =
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.metaKey;
              if (schedule.id !== openId && !modified) onSwitch();
            }}
          >
            <span className="plan-picker-name">{schedule.name}</span>
            <span className="plan-picker-meta">
              <span className="display">
                {displayLocalDate(schedule.start_date)} –{" "}
                {displayLocalDate(schedule.end_date)}
              </span>
              {schedule.id === currentId && (
                <span className="tag tag-current">Current</span>
              )}
              {unkeptIds.has(schedule.id) && (
                <span
                  className="tag tag-warn"
                  title="Waiting for Keep or Discard"
                >
                  Unkept
                </span>
              )}
              {details.has(schedule.id) && (
                <span>· {details.get(schedule.id)}</span>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <Popover
      label={
        triggerLabel ?? (
          <>
            Switch schedule
            <MenuChevron />
          </>
        )
      }
      ariaLabel={
        triggerTitle ? `${triggerTitle} · Switch schedule` : "Switch schedule"
      }
      title={triggerTitle}
      align="left"
      className={triggerClassName}
      panelLabel="Schedules"
      panelRole="dialog"
      panelClassName="menu plan-picker"
      onOpenChange={(open) => {
        if (!open) setQuery(null);
      }}
    >
      <>
        {showSearch && (
          <div className="plan-picker-search" data-popover-keep-open="true">
            <input
              type="search"
              autoComplete="off"
              spellCheck={false}
              aria-label="Filter schedules"
              placeholder="Filter schedules…"
              value={query ?? ""}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
        <div className="plan-picker-scroll">
          {schedules.length === 0 && (
            <p className="menu-note">No draft or final schedules.</p>
          )}
          {schedules.length > 0 &&
            drafts.length === 0 &&
            finals.length === 0 && (
              <p className="menu-note">No schedules match "{query?.trim()}".</p>
            )}
          {drafts.length > 0 && (
            <>
              <span className="menu-group-label">Drafts</span>
              {renderList(drafts)}
            </>
          )}
          {finals.length > 0 && (
            <>
              <span className="menu-group-label">Final</span>
              {renderList(finals)}
            </>
          )}
        </div>
        <div
          className="plan-picker-footer cluster"
          style={{ flexWrap: "wrap", gap: 6, padding: "8px 10px" }}
        >
          {onGenerate && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setQuery(null);
                onGenerate();
              }}
            >
              + New…
            </button>
          )}
          {onImport && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => {
                setQuery(null);
                onImport();
              }}
            >
              Import…
            </button>
          )}
          <Link
            className="btn btn-sm btn-quiet push"
            to="/schedules"
            onClick={() => setQuery(null)}
          >
            All schedules
          </Link>
        </div>
      </>
    </Popover>
  );
}
