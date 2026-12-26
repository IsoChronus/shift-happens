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

/** Passive board display & filtering options shown in BoardTopBar's View menu.
 * Analytical lenses (`Prefs`, `Coverage`) are owned solely by the Lens bar,
 * and active modes (`Stamp`) live on the Open Shifts bar. */
export function BoardViewMenu({
  preferences,
}: {
  preferences: ReturnType<typeof useBoardPreferences>;
  stamping?: boolean | undefined;
  onToggleStamps?: (() => void) | undefined;
}) {
  const { view } = preferences;
  const staff = view === "employees";
  if (!staff && view !== "positions") return null;
  return (
    <div className="board-view-options" role="group" aria-label="Board view">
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
      <Check
        checked={preferences.showLegend}
        onChange={preferences.setShowLegend}
      >
        Show legend
      </Check>
    </div>
  );
}
