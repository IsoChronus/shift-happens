import {
  type ActiveStatus,
  type RecordFilter,
  revisionRequest,
  type RecordMetadata,
} from "./records";
import type { Assignment } from "./schedules";
import { desktopInvoke, readCommandResult, type CommandResult } from "./ipc";

export type AvailabilityType =
  "available" | "unavailable" | "preferred" | "hard_block";
export type PtoStatus = "requested" | "approved" | "denied" | "canceled";
export interface EntryData {
  employee_id: string;
  start_date: string;
  end_date: string;
  is_full_day: boolean;
  start_time: string | null;
  end_time: string | null;
  active_status: ActiveStatus;
  notes: string | null;
}
interface AvailabilityData extends EntryData {
  entry_type: AvailabilityType;
}
export interface PtoData extends EntryData {
  status: PtoStatus;
}
export type EntryMetadata = RecordMetadata;
export type AvailabilityEntry = AvailabilityData &
  EntryMetadata & { readonly series_id: string | null };
export type Occurrence = Pick<
  AvailabilityEntry,
  "id" | "revision" | "start_date"
>;
export const previewSeries = (row: EntryMetadata) =>
  desktopInvoke<readonly Occurrence[]>("preview_availability_series", {
    request: revisionRequest(row),
  });
export type PtoEntry = PtoData & EntryMetadata;
export type Entry = AvailabilityEntry | PtoEntry;

/** Link to a saved entry, a range to add, or just a person or date. */
export function calendarHref({
  employee_id,
  start_date,
  end_date,
  id,
}: {
  employee_id: string | null;
  start_date?: string | null | undefined;
  end_date?: string | undefined;
  id?: string | null;
}) {
  const query = new URLSearchParams();
  if (employee_id) query.set("employee", employee_id);
  if (start_date) query.set("start", start_date);
  if (employee_id && start_date) {
    if (id) query.set("request", id);
    else if (end_date) query.set("end", end_date);
  }
  return query.size ? `/availability-pto?${query}` : "/availability-pto";
}
export type UpcomingEntry = Pick<
  Entry,
  "id" | "start_date" | "end_date" | "start_time" | "end_time"
> & { total: number } & (
    | { status: null; entry_type: AvailabilityType }
    | { status: PtoStatus; entry_type: null }
  );
export const upcomingEntries = (employeeId: string, today: string) =>
  desktopInvoke<readonly UpcomingEntry[]>("upcoming_entries", {
    employeeId,
    today,
  });
export type EntryDraft = AvailabilityData | PtoData;
export interface EntryFilters {
  employee_id: string | null;
  filter: RecordFilter;
  start_date: string | null;
  end_date: string | null;
}
export const availabilityLabels: Record<AvailabilityType, string> = {
  available: "Available",
  preferred: "Preferred",
  unavailable: "Unavailable",
  hard_block: "Hard block",
};
export const ptoLabels: Record<PtoStatus, string> = {
  requested: "Requested",
  approved: "Approved",
  denied: "Denied",
  canceled: "Canceled",
};
// Tags follow the Time off calendar: ok supplies coverage, plain is a soft
// preference, warn (amber) is a request, block (grey) keeps the person off the
// schedule, and muted has no scheduling effect.
export const entryTagClass: Record<AvailabilityType | PtoStatus, string> = {
  available: "tag tag-ok",
  preferred: "tag",
  unavailable: "tag tag-block",
  hard_block: "tag tag-block",
  requested: "tag tag-warn",
  approved: "tag tag-block",
  denied: "tag tag-muted",
  canceled: "tag tag-muted",
};
function entryFields(row: EntryData): EntryData {
  return {
    employee_id: row.employee_id,
    start_date: row.start_date,
    end_date: row.end_date,
    is_full_day: row.is_full_day,
    start_time: row.start_time,
    end_time: row.end_time,
    active_status: row.active_status,
    notes: row.notes,
  };
}
export function entryData(row: EntryDraft): EntryDraft {
  const data = entryFields(row);
  return "entry_type" in row
    ? { ...data, entry_type: row.entry_type }
    : { ...data, status: row.status };
}

export type AffectedShift = Pick<
  Assignment,
  | "id"
  | "schedule_id"
  | "position_seed_key_snapshot"
  | "position_name_snapshot"
  | "position_display_snapshot"
  | "roster_position_label"
  | "coverage_required_count_snapshot"
  | "coverage_slot_index_snapshot"
  | "actual_start_datetime"
  | "actual_end_datetime"
  | "locked"
>;

/** Only the full review drawer needs to load rosters and rank replacements. */
export async function affectedShifts(entry: EntryDraft) {
  // Blocking availability has the same interval but the command requires PTO.
  const request: PtoData = {
    ...entryFields(entry),
    status: "status" in entry ? entry.status : "approved",
    notes: null,
  };
  const review = await desktopInvoke<{ shifts: readonly AffectedShift[] }>(
    "get_pto_impact",
    { request, countOnly: true },
  );
  return readCommandResult(review).shifts;
}

type EntryPage = { offset: number; limit: number };
// Read-only overlays and overlap counts don't need the editor's notes.
type EntryRead = EntryFilters & {
  active_employees_only?: boolean;
  omit_notes?: true;
  date_ranges?: readonly (readonly [string, string])[];
};
export const listAvailability = (
  filters: EntryRead & { blocking_only?: true },
  entryType: AvailabilityType | null,
  page?: EntryPage,
) =>
  desktopInvoke<readonly AvailabilityEntry[]>("list_availability_entries", {
    request: { ...filters, entry_type: entryType, page },
  });
export const listPto = (
  filters: EntryRead & { scheduling_only?: boolean },
  status: PtoStatus | null,
  page?: EntryPage,
) =>
  desktopInvoke<readonly PtoEntry[]>("list_pto_entries", {
    request: { ...filters, status, page },
  });
/** Both the Time off calendar and the board use the scheduling subset of PTO. */
export const listSchedulingPto = (filters: EntryRead) =>
  listPto({ ...filters, scheduling_only: true }, null);

export async function loadSchedulingEntries(
  filters: EntryRead,
  availability: "all" | "blocking" = "all",
) {
  const [entries, pto] = await Promise.all([
    listAvailability(
      availability === "blocking"
        ? { ...filters, blocking_only: true }
        : filters,
      null,
    ),
    listSchedulingPto(filters),
  ]);
  return {
    availability: readCommandResult(entries),
    pto: readCommandResult(pto),
  };
}

const getAvailability = (id: string) =>
  desktopInvoke<AvailabilityEntry>("get_availability_entry", {
    request: { id },
  });
const getPto = (id: string) =>
  desktopInvoke<PtoEntry>("get_pto_entry", { request: { id } });
const createAvailability = (entry: AvailabilityData) =>
  desktopInvoke<AvailabilityEntry>("create_availability_entry", {
    request: { entry },
  });
const createPto = (entry: PtoData) =>
  desktopInvoke<PtoEntry>("create_pto_entry", { request: { entry } });
const updateAvailability = (
  row: EntryMetadata,
  entry: AvailabilityData,
  following?: readonly Occurrence[],
) =>
  desktopInvoke<AvailabilityEntry>("update_availability_entry", {
    request: { ...revisionRequest(row), entry, following },
  });
export const updatePto = (row: EntryMetadata, entry: PtoData) =>
  desktopInvoke<PtoEntry>("update_pto_entry", {
    request: { ...revisionRequest(row), entry },
  });
const archiveAvailability = (row: EntryMetadata) =>
  desktopInvoke<AvailabilityEntry>("archive_availability_entry", {
    request: revisionRequest(row),
  });
const archivePto = (row: EntryMetadata) =>
  desktopInvoke<PtoEntry>("archive_pto_entry", {
    request: revisionRequest(row),
  });

/** Creates or updates an availability or PTO entry, whichever `data` is. */
export function saveEntry(
  row: Entry | null,
  data: EntryDraft,
  dates?: readonly string[],
  following?: readonly Occurrence[],
): Promise<CommandResult<Entry>> {
  if ("entry_type" in data && !row && dates)
    return desktopInvoke<AvailabilityEntry>("create_availability_series", {
      request: { entry: data, dates },
    });
  if ("entry_type" in data)
    return row
      ? updateAvailability(row, data, following)
      : createAvailability(data);
  return row ? updatePto(row, data) : createPto(data);
}
export const archiveEntry = (row: Entry): Promise<CommandResult<Entry>> =>
  "entry_type" in row ? archiveAvailability(row) : archivePto(row);
export const getEntry = (row: Entry): Promise<CommandResult<Entry>> =>
  "entry_type" in row ? getAvailability(row.id) : getPto(row.id);
