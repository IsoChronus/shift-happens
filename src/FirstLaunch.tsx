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

interface UnitPreset {
  readonly id: "medsurg" | "icu" | "outpatient" | "pharmacy";
  readonly label: string;
  readonly summary: string;
  readonly rows: readonly (readonly [
    string,
    readonly (SampleShift | null)[],
  ])[];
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
  d12: sampleShift(`${timeOfDayCode.day}12`, "0700", "1930", "day"),
  m12: sampleShift(`${timeOfDayCode.night}12`, "1900", "0730", "night"),
  day: sampleShift("Day", "0645", "1515", "day"),
  t3: sampleShift("T3", "0900", "1730", "day"),
  eve: sampleShift("Eve", "1500", "2330", "evening"),
  mid: sampleShift(timeOfDayCode.night, "1900", "0700", "night"),
  buy: sampleShift("B", "0700", "1530", "day"),
  t12: sampleShift("T12", "1230", "2100", "evening"),
  clinic: sampleShift("Day 8", "0800", "1630", "day"),
  late: sampleShift("Late 8", "1000", "1830", "evening"),
};

const FIRST_DATE = 3;

const UNIT_PRESETS: readonly UnitPreset[] = [
  {
    id: "pharmacy",
    label: "Pharmacy / Lab 8h+12h",
    summary: "Day, Evening, Midnight & Buyer coverage across 7 days",
    rows: [
      ["Alex M.", [null, S.day, S.day, S.day, S.day, S.day, null]],
      ["Jordan P.", [null, S.eve, S.eve, null, S.eve, S.eve, S.eve]],
      ["Sam R.", [S.mid, S.mid, null, null, S.mid, null, null]],
      ["Casey T.", [null, S.t3, S.t3, S.t3, S.t3, S.t3, null]],
      ["Morgan L.", [null, null, S.mid, S.mid, null, S.mid, null]],
      ["Riley K.", [S.day, null, S.day, S.day, null, S.day, S.day]],
      ["Taylor B.", [null, S.buy, S.buy, S.buy, S.buy, S.buy, null]],
      ["Drew H.", [S.t12, null, null, S.eve, S.eve, null, S.t12]],
    ],
  },
  {
    id: "medsurg",
    label: "Med-Surg 3×12",
    summary: "Three 12-hour shifts per nurse with alternating weekend blocks",
    rows: [
      ["Alex M.", [null, S.d12, S.d12, S.d12, null, null, null]],
      ["Jordan P.", [S.d12, null, null, null, S.d12, S.d12, null]],
      ["Sam R.", [null, S.m12, S.m12, null, null, S.m12, null]],
      ["Casey T.", [null, null, S.d12, S.d12, S.d12, null, null]],
      ["Morgan L.", [S.m12, null, null, S.m12, S.m12, null, null]],
      ["Riley K.", [null, S.d12, null, null, null, S.d12, S.d12]],
      ["Taylor B.", [null, null, S.m12, S.m12, null, null, S.m12]],
      ["Drew H.", [S.d12, null, null, null, null, null, S.d12]],
    ],
  },
  {
    id: "icu",
    label: "ICU / ED 24/7",
    summary: "Continuous 12h Day/Midnight + staggered mid-shift surge coverage",
    rows: [
      ["Alex M.", [S.d12, S.d12, null, null, S.d12, null, null]],
      ["Jordan P.", [null, null, S.t12, S.t12, S.t12, null, null]],
      ["Sam R.", [S.m12, S.m12, null, null, null, S.m12, null]],
      ["Casey T.", [null, S.d12, S.d12, S.d12, null, null, null]],
      ["Morgan L.", [null, null, S.m12, S.m12, S.m12, null, null]],
      ["Riley K.", [S.t12, null, null, null, S.t12, S.t12, null]],
      ["Taylor B.", [null, null, null, S.d12, S.d12, S.d12, null]],
      ["Drew H.", [null, S.m12, null, null, null, S.m12, S.m12]],
    ],
  },
  {
    id: "outpatient",
    label: "Outpatient 5×8",
    summary: "Weekday clinic blocks with late-afternoon staggered coverage",
    rows: [
      [
        "Alex M.",
        [null, S.clinic, S.clinic, S.clinic, S.clinic, S.clinic, null],
      ],
      ["Jordan P.", [null, S.late, S.late, S.late, S.late, S.late, null]],
      ["Sam R.", [null, S.clinic, S.clinic, null, S.clinic, S.clinic, null]],
      ["Casey T.", [null, S.day, S.day, S.day, S.day, S.day, null]],
      ["Morgan L.", [null, null, S.late, S.late, S.late, S.late, null]],
      [
        "Riley K.",
        [null, S.clinic, S.clinic, S.clinic, S.clinic, S.clinic, null],
      ],
    ],
  },
];

const QUICK_THEME_IDS: readonly ThemePreference[] = THEMES.map((t) => t.id);

/** Interactive unit-template sandbox preview using authentic time-of-day shift cards. */
function ExampleWeek({
  preset,
  onSelectPreset,
}: {
  preset: UnitPreset;
  onSelectPreset: (id: UnitPreset["id"]) => void;
}) {
  return (
    <div
      className="first-launch-week"
      aria-label={`Interactive example week for ${preset.label} showing ${preset.rows.length} staff members`}
    >
      <div className="first-launch-week-head">
        <div>
          <p className="first-launch-week-dates">Visual theme preview</p>
          <p className="first-launch-week-sub">
            Sample schedule layout only ({preset.summary})
          </p>
        </div>
        <div
          className="first-launch-preset-tabs"
          role="group"
          aria-label="Sample shift pattern preview"
        >
          {UNIT_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="first-launch-preset-btn"
              aria-pressed={item.id === preset.id}
              onClick={() => onSelectPreset(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="first-launch-grid">
        <div className="first-launch-staff-head">Staff</div>
        {shortWeekdays.map((name, index) => (
          <div className="first-launch-date" key={name}>
            {name} <span>{FIRST_DATE + index}</span>
          </div>
        ))}
        {preset.rows.map(([name, shifts]) => (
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
                    <b
                      title={
                        shift === S.buy
                          ? "Buyer"
                          : timeOfDayCodeTitle[shift.tod]
                      }
                    >
                      {shift.name}
                    </b>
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
  const [presetId, setPresetId] = useState<UnitPreset["id"]>("pharmacy");
  const restore = useRestore();
  const backupTask = useBackupTask();
  const busy = creating || restore.phase !== "idle" || backupTask !== null;
  useAnnouncement(error, "assertive");
  useEffect(() => followTheme(pickedTheme), [pickedTheme]);

  const preset =
    UNIT_PRESETS.find((p) => p.id === presetId) ?? UNIT_PRESETS[0]!;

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
            Pick a comfortable color theme, see how schedules look in it, and
            start your local workspace.
          </p>
          <div className="first-launch-themes">
            <span className="first-launch-themes-label">
              Workspace lighting &amp; accessibility
            </span>
            <div
              className="first-launch-swatches"
              role="group"
              aria-label="Choose initial theme"
            >
              {QUICK_THEME_IDS.map((id) => {
                const def = THEMES.find((t) => t.id === id)!;
                return (
                  <button
                    key={id}
                    type="button"
                    className="first-launch-swatch"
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
          <p className="first-launch-hint">
            Moving from another computer? Restore your backup file.
          </p>
        </div>
        <p className="fine-print">
          Works without internet. Your schedules are saved on this computer.
        </p>
      </div>
      <div className="first-launch-preview">
        <ExampleWeek preset={preset} onSelectPreset={setPresetId} />
      </div>
    </main>
  );
}
