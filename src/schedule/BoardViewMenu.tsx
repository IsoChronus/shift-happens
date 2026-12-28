import type { ReactNode } from "react";
import type { useBoardPreferences } from "./useBoardPreferences";

function Check({
  checked,
  onChange,
  sub,
  children,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="board-view-check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {children}
        {sub && <span className="board-view-check-sub">{sub}</span>}
      </span>
    </label>
  );
}

const shownShifts = [
  ["all", "All shifts"],
  ["open", "Open"],
  ["issues", "Flagged"],
] as const;

/** Passive board display & filtering options shown in Row 2's View options menu. */
export function BoardViewMenu({
  preferences,
}: {
  preferences: ReturnType<typeof useBoardPreferences>;
}) {
  const { view } = preferences;
  const staff = view === "employees";
  if (!staff && view !== "positions") return null;
  return (
    <div
      className="board-view-options"
      role="group"
      aria-label="Board display filters"
    >
      <span className="menu-group-label">Shifts shown</span>
      <div className="segmented" role="group" aria-label="Shifts shown">
        {shownShifts.map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={preferences.quickFilter === value}
            onClick={() => preferences.setQuickFilter(value)}
          >
            {text}
          </button>
        ))}
      </div>
      <Check
        checked={preferences.hideEmpty}
        onChange={preferences.setHideEmpty}
      >
        Hide rows with no shifts
      </Check>
      <Check
        checked={preferences.density === "compact"}
        onChange={(on) =>
          preferences.setDensity(on ? "compact" : "comfortable")
        }
      >
        Compact rows
      </Check>
      {preferences.weeks > 1 && (
        <Check
          checked={preferences.focusContext}
          onChange={preferences.setFocusContext}
          sub="Show the active week at full width while keeping other weeks compact"
        >
          Expand active week
        </Check>
      )}
      <Check
        checked={preferences.showLegend}
        onChange={preferences.setShowLegend}
      >
        Show legend
      </Check>
    </div>
  );
}
