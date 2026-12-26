import { useRef } from "react";
import { CloseIcon } from "../components/icons";
import { formatHours } from "../lib/duration";
import type { PeriodWeeks } from "../lib/periods";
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
    "Expand Day, Evening, and Night coverage bands and spotlight open gaps",
  ],
  [
    "hours",
    "Hours & OT",
    "Show total hours, nights, weekends, and overtime balance across staff",
  ],
  [
    "preferences",
    "Prefs",
    "Overlay staff availability, preferred days, and time-off requests",
  ],
];

const POSITION_LENSES: readonly (readonly [BoardLens, string, string])[] = [
  ["shifts", "Shifts", "Standard day, evening, and night shift cards"],
  [
    "coverage",
    "Coverage",
    "Expand Day, Evening, and Night coverage bands and spotlight open gaps",
  ],
];

/**
 * Compact single-row Lens & Telemetry bar embedded beside WeekStrip.
 * Duplicate triggers for Bench, Timeline, and Command/Type live in their
 * authoritative shell/inspector controls instead of crowding this bar.
 */
export function BoardLensTelemetry({
  totalOtMinutes,
  disabled,
  preferences,
  effectiveLens,
  weeks,
  todayInRange,
  onToday,
  onOpenHours,
  onOpenTypeIt,
  stagedCount,
}: {
  totalOtMinutes: number;
  disabled: boolean;
  preferences: BoardPreferences;
  effectiveLens: BoardLens;
  weeks: PeriodWeeks;
  todayInRange: boolean;
  benchOpen?: boolean | undefined;
  historyOpen?: boolean | undefined;
  historyCount?: number | undefined;
  onToday: () => void;
  onOpenHours: () => void;
  onToggleBench?: (() => void) | undefined;
  onToggleHistory?: (() => void) | undefined;
  onOpenTypeIt?: (() => void) | undefined;
  stagedCount: number;
}) {
  const lenses =
    preferences.view === "positions" ? POSITION_LENSES : STAFF_LENSES;
  const activeLens = useRef<HTMLButtonElement>(null);

  const activeChips: {
    key: string;
    label: string;
    clear: () => void;
  }[] = [];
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
      aria-label="Board lens and tools"
    >
      <div className="sb-lens-dock" role="group" aria-label="Board visual lens">
        {lenses.map(([id, text, tip]) => (
          <button
            key={id}
            ref={effectiveLens === id ? activeLens : undefined}
            type="button"
            className="sb-lens-pill"
            aria-pressed={effectiveLens === id}
            title={tip}
            onClick={() => preferences.setBoardLens(id)}
          >
            {text}
          </button>
        ))}
      </div>

      <div className="sb-ribbon-actions">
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
        {weeks > 1 && (
          <button
            type="button"
            className={`btn btn-sm${preferences.focusContext ? " is-lens-on" : ""}`}
            aria-pressed={preferences.focusContext}
            title="Expand the focused week to full 1-week detail while keeping remaining weeks compact"
            onClick={() =>
              preferences.setFocusContext(!preferences.focusContext)
            }
          >
            Focus
          </button>
        )}
        {activeChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            className="sb-filter-chip"
            title={`Clear filter: ${chip.label}`}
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
            title="Review staged changes in the command bar (Ctrl+K)"
            onClick={onOpenTypeIt}
          >
            {stagedCount} staged
          </button>
        )}
      </div>
    </div>
  );
}
