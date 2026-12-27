import { useEffect, useState } from "react";
import { RestoreOutcomeNotice, RestoreSteps } from "./Backup";
import { useRestore } from "./hooks/useRestore";
import { useAnnouncement } from "./lib/announce";
import { useBackupTask } from "./lib/backup";
import { shortWeekdays } from "./lib/calendar";
import { formatHours } from "./lib/duration";
import { errorText } from "./lib/recordFeedback";
import { previewShiftTime } from "./lib/shiftTime";
import type { StartupReport } from "./lib/startup";
import { followTheme, startingTheme } from "./lib/theme";
import { THEMES, type ThemePreference } from "./lib/themes";
import type { TimeOfDay } from "./lib/employees";
import {
  timeOfDayClass,
  timeOfDayCode,
  timeOfDayCodeTitle,
} from "./lib/timeOfDay";

interface SampleShift {
  readonly name: string;
  readonly time: string;
  readonly paidMinutes: number;
  readonly tod: TimeOfDay;
}

function sampleShift(
  name: string,
  start: string,
  end: string,
  tod: TimeOfDay,
): SampleShift {
  const time = previewShiftTime(start, end);
  if (!time.ok) throw new Error(`Invalid sample shift ${name}`);
  return {
    name,
    time: `${start}–${end}`,
    tod,
    paidMinutes: time.value.paid_minutes,
  };
}

const S = {
  day: sampleShift("Day", "0700", "1530", "day"),
  eve: sampleShift("Eve", "1500", "2330", "evening"),
  mid: sampleShift(timeOfDayCode.night, "1900", "0700", "night"),
  t3: sampleShift("Mid", "0900", "1730", "day"),
};

const FIRST_DATE = 3;

const SAMPLE_ROWS: readonly (readonly [
  string,
  readonly (SampleShift | null)[],
])[] = [
  ["Alex M.", [null, S.day, S.day, S.day, S.day, S.day, null]],
  ["Jordan P.", [null, S.eve, S.eve, null, S.eve, S.eve, S.eve]],
  ["Sam R.", [S.mid, S.mid, null, null, S.mid, null, null]],
  ["Casey T.", [null, S.t3, S.t3, S.t3, S.t3, S.t3, null]],
];

const PRIMARY_THEME_IDS: readonly ThemePreference[] = [
  "system",
  "dark",
  "light",
  "high-contrast-dark",
];

/** Static sample schedule preview showing Day, Evening, and Night shift contrast. */
function ExampleWeek() {
  return (
    <div
      className="first-launch-week"
      aria-label="Theme preview showing sample Day, Evening, and Night shift cards"
    >
      <div className="first-launch-week-head">
        <div>
          <p className="first-launch-week-dates">Theme preview</p>
          <p className="first-launch-week-sub">
            Sample shifts illustrating Day, Evening, and Night contrast
          </p>
        </div>
      </div>
      <div className="first-launch-grid">
        <div className="first-launch-staff-head">Staff</div>
        {shortWeekdays.map((name, index) => (
          <div className="first-launch-date" key={name}>
            {name} <span>{FIRST_DATE + index}</span>
          </div>
        ))}
        {SAMPLE_ROWS.map(([name, shifts]) => (
          <div className="first-launch-row" key={name}>
            <div className="first-launch-person">
              {name}
              <span>
                {formatHours(
                  shifts.reduce(
                    (total, shift) => total + (shift?.paidMinutes ?? 0),
                    0,
                  ),
                )}
              </span>
            </div>
            {shifts.map((shift, index) => (
              <div className="first-launch-cell" key={shortWeekdays[index]}>
                {shift && (
                  <div
                    className={`tod-card first-launch-card ${timeOfDayClass[shift.tod]}`}
                  >
                    <b title={timeOfDayCodeTitle[shift.tod]}>{shift.name}</b>
                    <small>{shift.time}</small>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** No database yet: nothing is saved until the manager starts new or restores
 * a backup. */
export function FirstLaunch({
  report,
  creating,
  onCreate,
}: {
  report: StartupReport;
  creating: boolean;
  onCreate: (theme: ThemePreference) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [pickedTheme, setPickedTheme] = useState<ThemePreference>(() =>
    startingTheme("system"),
  );
  const restore = useRestore();
  const backupTask = useBackupTask();
  const busy = creating || restore.phase !== "idle" || backupTask !== null;
  useAnnouncement(error, "assertive");
  useEffect(() => followTheme(pickedTheme), [pickedTheme]);

  async function create() {
    setError("");
    try {
      await onCreate(pickedTheme);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <main className="first-launch" tabIndex={-1}>
      <div className="first-launch-intro">
        <div className="first-launch-brand">
          <img src="./icon.svg" alt="" width="40" height="40" />
          <p>Shift Happens</p>
        </div>
        <div className="first-launch-start">
          <h1>Plan your department&rsquo;s shifts</h1>
          <p className="first-launch-lede">
            Common hospital shifts, positions, and holidays are ready to adjust.
            Pick a comfortable lighting theme and start your local workspace.
          </p>
          <div className="first-launch-themes">
            <span className="first-launch-themes-label">
              Lighting &amp; contrast
            </span>
            <div
              className="first-launch-swatches"
              role="group"
              aria-label="Choose initial theme"
            >
              {PRIMARY_THEME_IDS.map((id) => {
                const def = THEMES.find((t) => t.id === id)!;
                return (
                  <button
                    key={id}
                    type="button"
                    className="pill first-launch-swatch"
                    aria-pressed={pickedTheme === id}
                    disabled={busy}
                    onClick={() => setPickedTheme(id)}
                    title={def.description}
                  >
                    <span
                      className="first-launch-dot"
                      style={{
                        background: def.swatches[1],
                        borderColor: def.swatches[3],
                      }}
                      aria-hidden="true"
                    />
                    <span>{def.name}</span>
                  </button>
                );
              })}
            </div>
            <p className="fine-print">
              Warm Paper, High Contrast Light, and Colorblind Safe are also
              available anytime in Preferences.
            </p>
          </div>
          <div className="first-launch-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void create()}
            >
              {creating ? "Setting up…" : "Start new workspace"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setError("");
                void restore.choose();
              }}
            >
              {restore.phase === "checking"
                ? "Checking the backup…"
                : "Restore backup"}
            </button>
          </div>
          {error && <p className="notice notice-error">{error}</p>}
          {report.restore && <RestoreOutcomeNotice outcome={report.restore} />}
          <RestoreSteps restore={restore} firstLaunch />
        </div>
        <p className="fine-print">
          Works without internet. Your schedules are saved on this computer.
        </p>
      </div>
      <div className="first-launch-preview">
        <ExampleWeek />
      </div>
    </main>
  );
}
