import { useRef } from "react";
import { MenuChevron, Popover } from "../Popover";
import { CloseIcon } from "../components/icons";
import { formatHours } from "../lib/duration";
import { BoardViewMenu } from "./BoardViewMenu";
import type { BoardLens, BoardPreferences } from "./useBoardPreferences";

const STAFF_LENSES: readonly (readonly [BoardLens, string, string])[] = [
  ["shifts", "Shifts", "Standard day, evening, and night shift cards"],
  [
    "fatigue",
    "Fatigue",
    "Highlight short rest, Day-to-Night flips, and 14-day recovery scores",
  ],
  [
    "coverage",
    "Coverage",
    "Spotlight open gaps and Day/Evening/Night shortfall pips",
  ],
  [
    "hours",
    "Hours",
    "Show total hours, nights, weekends, and overtime balance across staff",
  ],
  [
    "preferences",
    "Availability",
    "Overlay staff preferred days, availability, and time-off requests",
  ],
];

const POSITION_LENSES: readonly (readonly [BoardLens, string, string])[] = [
  ["shifts", "Shifts", "Standard day, evening, and night shift cards"],
  [
    "coverage",
    "Coverage",
    "Spotlight open gaps and Day/Evening/Night shortfall pips",
  ],
];

/**
 * Compact single-row board control strip beside WeekStrip: visual lens pills,
 * View options popover, removable filter/highlight chips, Today, Stamp, and
 * contextual OT/staged pills.
 */
export function BoardLensTelemetry({
  totalOtMinutes,
  disabled,
  preferences,
  effectiveLens,
  todayInRange,
  pickedName,
  onClearPicked,
  stamping,
  onToggleStamps,
  onToday,
  onOpenHours,
  onOpenTypeIt,
  stagedCount,
}: {
  totalOtMinutes: number;
  disabled: boolean;
  preferences: BoardPreferences;
  effectiveLens: BoardLens;
  todayInRange: boolean;
  pickedName?: string | null | undefined;
  onClearPicked?: (() => void) | undefined;
  stamping?: boolean | undefined;
  onToggleStamps?: (() => void) | undefined;
  onToday: () => void;
  onOpenHours: () => void;
  onOpenTypeIt?: (() => void) | undefined;
  stagedCount: number;
}) {
  const lenses =
    preferences.view === "positions" ? POSITION_LENSES : STAFF_LENSES;
  const activeLens = useRef<HTMLButtonElement>(null);
  const currentLensLabel =
    lenses.find(([id]) => id === effectiveLens)?.[1] ?? "Shifts";

  const activeChips: {
    key: string;
    label: string;
    clear: () => void;
  }[] = [];
  if (pickedName && onClearPicked) {
    activeChips.push({
      key: "picked",
      label: `Highlighting: ${pickedName}`,
      clear: onClearPicked,
    });
  }
  if (preferences.quickFilter === "open") {
    activeChips.push({
      key: "open",
      label: "Open only",
      clear: () => preferences.setQuickFilter("all"),
    });
  } else if (preferences.quickFilter === "issues") {
    activeChips.push({
      key: "issues",
      label: "Flagged only",
      clear: () => preferences.setQuickFilter("all"),
    });
  }
  if (preferences.hideEmpty) {
    activeChips.push({
      key: "empty",
      label: "Empty hidden",
      clear: () => preferences.setHideEmpty(false),
    });
  }

  return (
    <div
      className="sb-week-controls"
      role="region"
      aria-label="Board lens and options"
    >
      <div className="sb-ribbon-actions">
        <Popover
          label={
            <>
              {effectiveLens === "shifts"
                ? "Lens"
                : `Lens: ${currentLensLabel}`}{" "}
              <MenuChevron />
            </>
          }
          className={`btn btn-sm${effectiveLens !== "shifts" ? " is-lens-on" : ""}`}
          title="Choose board visual lens (Shifts, Fatigue, Coverage, Hours, Availability)"
          panelLabel="Board visual lens"
          panelClassName="menu"
        >
          {lenses.map(([id, text, tip]) => (
            <button
              key={id}
              ref={effectiveLens === id ? activeLens : undefined}
              type="button"
              role="menuitemradio"
              className="menu-item"
              aria-checked={effectiveLens === id}
              title={tip}
              onClick={() => preferences.setBoardLens(id)}
            >
              <span>{text}</span>
              {effectiveLens === id && (
                <span className="menu-item-check" aria-hidden="true">
                  ✓
                </span>
              )}
            </button>
          ))}
        </Popover>
        <Popover
          label={
            <>
              View <MenuChevron />
            </>
          }
          className="btn btn-sm"
          title="Board filters, row density, and legend"
          panelLabel="Board view options"
          panelRole="dialog"
          panelClassName="menu ws-view-popover"
        >
          <div data-popover-keep-open="true">
            <BoardViewMenu preferences={preferences} />
          </div>
        </Popover>
        {onToggleStamps && (
          <button
            type="button"
            className={`btn btn-sm${stamping ? " is-lens-on" : ""}`}
            aria-pressed={Boolean(stamping)}
            title="Stamp open shifts onto people (B)"
            data-stamps-start=""
            disabled={disabled}
            onClick={onToggleStamps}
          >
            Stamp
          </button>
        )}
        {todayInRange && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onToday}
            title="Jump to today"
          >
            Today
          </button>
        )}
        {activeChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className="sb-filter-chip"
            title={`Clear: ${chip.label}`}
            onClick={() => {
              chip.clear();
              activeLens.current?.focus();
            }}
          >
            <span>{chip.label}</span>
            <CloseIcon />
          </button>
        ))}
        {totalOtMinutes > 0 && (
          <button
            type="button"
            className="sb-ot-chip"
            title="Inspect overtime drivers and straight-time headroom"
            aria-haspopup="dialog"
            disabled={disabled}
            onClick={onOpenHours}
          >
            {formatHours(totalOtMinutes)} OT
          </button>
        )}
        {onOpenTypeIt && stagedCount > 0 && (
          <button
            type="button"
            className="btn btn-sm is-lens-on"
            title="Review staged changes in Quick edit (Ctrl+Shift+K)"
            onClick={onOpenTypeIt}
          >
            {stagedCount} staged
          </button>
        )}
      </div>
    </div>
  );
}
