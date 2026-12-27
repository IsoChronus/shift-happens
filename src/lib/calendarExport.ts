import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { desktopInvoke, type CommandResult } from "./ipc";
import { errorText } from "./recordFeedback";
import { fileNameStem, fileNameText } from "./fileDetails";
import { positionLabel, printedEmployee, printedShift } from "./board";
import type { Assignment, Schedule } from "./schedules";

export type CalendarTarget = "apple" | "standard";

export interface TextExportFile {
  readonly destination_path: string;
  readonly file_size_bytes: number;
}

export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function calendarTimeHint(zone: string | null) {
  return zone === null
    ? "Apple Calendar uses local clock times. A 7 AM shift stays at 7 AM when you change time zones."
    : `Check that this computer’s time zone (${zone}) matches the workplace before sharing. Google Calendar and Outlook can convert shift times to the recipient’s time zone.`;
}

/** Formats "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD HH:MM:SS" into "YYYYMMDDTHHMMSS". */
function icsLocalStamp(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  const ymd = digits.slice(0, 8).padEnd(8, "0");
  const hms = digits.slice(8, 14).padEnd(6, "0");
  return `${ymd}T${hms}`;
}

function utcStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

function icsEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

const utf8 = new TextEncoder();

/** Fold at 75 UTF-8 bytes including the space on continuation lines. */
function foldIcsLine(line: string): string {
  if (line.length <= 25) return line;
  const bytes = utf8.encode(line);
  if (bytes.length <= 75) return line;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const parts: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + (start ? 74 : 75));
    // A continuation byte belongs to the character beginning before it.
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    parts.push(decoder.decode(bytes.subarray(start, end)));
    start = end;
  }
  return parts.join("\r\n ");
}

function shiftSummary(row: Assignment, includePersonName: boolean): string {
  const pos = positionLabel(row);
  const shift = printedShift(row);
  const base = shift && shift !== pos ? `${pos} (${shift})` : pos;
  if (!includePersonName) return base;
  const person = printedEmployee(row) ?? "Open shift";
  return `${person}: ${base}`;
}

// Use the same opaque identity for a shift in full, personal and update files.
// Names, clock times and the order of other assignments can all change.
async function calendarUid(assignmentId: string) {
  const bytes = utf8.encode(`shifthappens/calendar/${assignmentId}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash, 0, 16), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `shift-${id}@shifthappens.local`;
}

export function buildScheduleIcs(options: {
  schedule: Pick<Schedule, "name" | "revision">;
  assignments: readonly Assignment[];
  personName?: string | null;
  target: CalendarTarget;
  includeReminder?: boolean;
}) {
  const {
    schedule,
    assignments,
    personName,
    target,
    includeReminder = true,
  } = options;
  return buildRawScheduleIcs({
    scheduleName: schedule.name,
    sequence: schedule.revision,
    personName: personName ?? null,
    target,
    includeReminder,
    events: assignments,
    toShift: (row) => ({
      ...calendarShift(row, !personName),
      description: `${schedule.name} · ${row.shift_start_snapshot}-${row.shift_end_snapshot}`,
    }),
  });
}

export interface CalendarShift {
  readonly assignmentId: string;
  readonly summary: string;
  readonly start: string;
  readonly end: string;
  readonly description?: string;
}

const calendarHeader = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Shift Happens//Hospital Schedule//EN",
  "METHOD:PUBLISH",
];

const qrCalendarHeader = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//SH//EN"];

function eventTimes(shift: CalendarShift, target: CalendarTarget) {
  const start = icsLocalStamp(shift.start);
  const end = icsLocalStamp(shift.end);
  // Only the export encodes the computer's local zone. UTC instants avoid
  // dangling TZID references and keep a QR small enough for a phone.
  if (target === "standard") {
    const instant = (raw: string, stamp: string) => {
      const date = new Date(raw.replace(" ", "T"));
      const year = date.getUTCFullYear();
      // Date rolls nonexistent local times forward through a clock change.
      if (
        date.getHours() !== Number(stamp.slice(9, 11)) ||
        date.getMinutes() !== Number(stamp.slice(11, 13)) ||
        date.getDate() !== Number(stamp.slice(6, 8))
      )
        return null;
      return year >= 1 && year <= 9999 ? utcStamp(date) : null;
    };
    const from = instant(shift.start, start);
    const to = instant(shift.end, end);
    if (from && to && from < to) return [`DTSTART:${from}`, `DTEND:${to}`];
  }
  // Apple uses floating times. Keep both endpoints floating if conversion
  // would change an endpoint or reverse the shift.
  return [`DTSTART:${start}`, `DTEND:${end}`];
}

function eventHeader(
  shift: CalendarShift,
  target: CalendarTarget,
  uid: string,
  stamp: string,
  sequence?: number,
) {
  return [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    ...(sequence !== undefined ? [`SEQUENCE:${sequence}`] : []),
    ...eventTimes(shift, target),
    `SUMMARY:${icsEscape(shift.summary)}`,
  ];
}

/** A single shift, kept compact so the QR matrix stays low-version and easy to scan. */
export async function buildRawShiftQrPayload(
  shift: CalendarShift,
  target: CalendarTarget,
) {
  const uid = await calendarUid(shift.assignmentId);
  return [
    ...qrCalendarHeader,
    ...eventHeader(shift, target, uid, utcStamp(new Date())),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ]
    .map(foldIcsLine)
    .join("\r\n");
}

/** Thrown when a generated `.ics` calendar exceeds the desktop 4 MiB export cap. */
export class CalendarSizeError extends Error {
  constructor(
    message = "This calendar exceeds 4 MB. Save individual staff calendars or turn off reminders.",
  ) {
    super(message);
    this.name = "CalendarSizeError";
  }
}

export async function buildRawScheduleIcs<T>(options: {
  scheduleName: string;
  /** Optional stable calendar title; defaults to person + scheduleName. */
  calendarName?: string;
  personName: string | null;
  includeReminder?: boolean;
  sequence?: number;
  target: CalendarTarget;
  events: readonly T[];
  removedEvents?: readonly T[];
  toShift: (item: T) => CalendarShift;
}): Promise<string> {
  const tz = localTimezone();
  const baseName = options.calendarName ?? options.scheduleName;
  const name = options.personName
    ? `${options.personName} · ${baseName}`
    : baseName;
  const stamp = utcStamp(new Date());
  const seq = options.sequence ?? 0;
  // The desktop rejects text exports over 4 MiB. Stop between batches
  // instead of preparing every remaining event and sending an oversized IPC.
  const parts: string[] = [];
  const desktop = isTauri();
  let size = 0;
  function append(lines: string[]) {
    const part = lines.map(foldIcsLine).join("\r\n") + "\r\n";
    if (desktop) {
      size += utf8.encode(part).length;
      if (size > 4 * 1024 * 1024) throw new CalendarSizeError();
    }
    parts.push(part);
  }
  append([
    ...calendarHeader,
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${icsEscape(name)}`,
    // Omit X-WR-TIMEZONE on Apple floating calendars so shift times stay floating.
    ...(options.target === "standard"
      ? [`X-WR-TIMEZONE:${icsEscape(tz)}`]
      : []),
  ]);
  // Bound concurrent Web Crypto jobs even for large rosters.
  for (let i = 0; i < options.events.length; i += 128) {
    const lines: string[] = [];
    const batch = options.events.slice(i, i + 128).map(options.toShift);
    const ids = await Promise.all(
      batch.map((ev) => calendarUid(ev.assignmentId)),
    );
    for (const [index, ev] of batch.entries()) {
      lines.push(...eventHeader(ev, options.target, ids[index]!, stamp, seq));
      lines.push(
        `DESCRIPTION:${icsEscape(ev.description ?? options.scheduleName)}`,
      );
      if (options.includeReminder) {
        lines.push(
          "BEGIN:VALARM",
          "TRIGGER:-PT60M",
          "ACTION:DISPLAY",
          `DESCRIPTION:${icsEscape(`${ev.summary} starts in 1 hour`)}`,
          "END:VALARM",
        );
      }
      lines.push("END:VEVENT");
    }
    append(lines);
  }
  if (options.removedEvents?.length) {
    for (let i = 0; i < options.removedEvents.length; i += 128) {
      const lines: string[] = [];
      const batch = options.removedEvents
        .slice(i, i + 128)
        .map(options.toShift);
      const ids = await Promise.all(
        batch.map((ev) => calendarUid(ev.assignmentId)),
      );
      for (const [index, ev] of batch.entries()) {
        lines.push(
          ...eventHeader(
            ev,
            options.target,
            ids[index]!,
            stamp,
            Math.max(1, seq),
          ),
          "STATUS:CANCELLED",
          `DESCRIPTION:${icsEscape(ev.description ?? options.scheduleName)}`,
          "END:VEVENT",
        );
      }
      append(lines);
    }
  }
  // A zone change between UID batches can produce a mix of UTC offsets.
  if (options.target === "standard" && tz !== localTimezone())
    throw new Error(
      "The computer’s time zone changed. Check the time zone and save the calendar again.",
    );
  append(["END:VCALENDAR"]);
  return parts.join("");
}

export function calendarShift(
  row: Assignment,
  includePersonName = false,
): CalendarShift {
  return {
    assignmentId: row.id,
    summary: shiftSummary(row, includePersonName),
    start: row.actual_start_datetime,
    end: row.actual_end_datetime,
  };
}

export function suggestedIcsFileName(
  scheduleName: string,
  personName?: string | null,
  suffix: "" | " (Updated shifts)" = "",
): string {
  const schedule = fileNameText(scheduleName) || "schedule";
  const base = personName
    ? `${fileNameText(personName) || "schedule"} - ${schedule}`
    : schedule;
  // Cap stems to <= 100 chars so full paths stay well under Windows MAX_PATH.
  const ending = personName ? suffix : " - Staff Calendar";
  return `${fileNameStem(base, Math.max(20, 100 - ending.length))}${ending}.ics`;
}

export const chooseIcsDestination = (defaultName: string) =>
  save({
    title: "Save phone calendar file",
    defaultPath: defaultName,
    filters: [{ name: "Calendar file (.ics)", extensions: ["ics"] }],
  });

type BuildText = () => string | Promise<string>;

/** Build only after a destination is chosen. An overwrite retry must write
 * the identical text, including the original calendar timestamp. */
export function textExportWriter(
  command: "export_schedule_ics" | "export_report_csv",
  build: BuildText,
) {
  let content: string | undefined;
  return async (
    path: string | null,
    token: string | null,
  ): Promise<CommandResult<TextExportFile>> => {
    try {
      content ??= await build();
    } catch (cause) {
      if (cause instanceof CalendarSizeError) {
        return {
          status: "validation_error",
          error: {
            code: "export_text_budget_exceeded",
            message: errorText(cause),
            context: {},
          },
        };
      }
      return {
        status: "failure",
        error: {
          code: "export_generation_failed",
          message: errorText(cause),
          context: {},
        },
      };
    }
    return desktopInvoke<TextExportFile>(command, {
      request: { destination_path: path, overwrite_token: token, content },
    });
  };
}

/** Safe CSV formula neutralization per SECURITY.md. */
export function buildSafeCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | null | undefined)[])[],
): string {
  const escapeCell = (raw: string | number | null | undefined) => {
    const str = raw == null ? "" : String(raw);
    const neutralized = /^[=+\-@＝＋－＠\t\r\n]/.test(str) ? `'${str}` : str;
    // Excel can use a semicolon as the regional field separator.
    if (/[",;\r\n]/.test(neutralized)) {
      return `"${neutralized.replace(/"/g, '""')}"`;
    }
    return neutralized;
  };
  // Excel uses the byte order mark to recognize UTF-8 on direct open.
  return (
    "\uFEFF" +
    [
      headers.map(escapeCell).join(","),
      ...rows.map((r) => r.map(escapeCell).join(",")),
    ].join("\r\n") +
    "\r\n"
  );
}

export const chooseCsvDestination = (defaultName: string) => {
  const rawBase = defaultName.replace(/\.csv$/i, "");
  const safeName = `${fileNameStem(fileNameText(rawBase), 100)}.csv`;
  return save({
    title: "Save CSV report",
    defaultPath: safeName,
    filters: [{ name: "CSV spreadsheet", extensions: ["csv"] }],
  });
};

/** Web preview fallback when running outside Tauri desktop shell. */
export async function downloadTextFallback(
  filename: string,
  build: BuildText,
  mime: string,
) {
  if (isTauri()) return false;
  const blob = new Blob([await build()], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
