import type { Schedule } from "../lib/schedules";

/** What the page can do to a schedule from any of its rows. */
export interface ScheduleActions {
  readonly busy: boolean;
  setCurrent: (schedule: Schedule) => void;
  clearCurrent: () => void;
  open: (kind: "archive" | "reopen" | "details", schedule: Schedule) => void;
  /** Opens the confirmation; nothing is deleted before it. */
  remove: (schedule: Schedule) => void;
  /** "record" opens the publication dialog; "published" and "final" open RosterChanges on that baseline. */
  changes: (
    schedule: Schedule,
    source: "published" | "final" | "record",
  ) => void;
  compare: (schedule: Schedule) => void;
}
