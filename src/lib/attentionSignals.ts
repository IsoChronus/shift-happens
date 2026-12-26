import { listPto, type PtoEntry } from "./availabilityPto";
import {
  BACKUP_STALE_DAYS,
  backupAgeDays,
  getBackupScreen,
  type BackupScreen,
} from "./backup";
import { listEmployees } from "./employees";
import {
  getSettings,
  readCommandResult,
  type CommandResult,
  type SettingView,
} from "./ipc";
import { isActive } from "./records";
import {
  draftDeadlines,
  listSchedules,
  planChoiceDetails,
  planChoiceLabel,
  publicationLead,
  type Schedule,
} from "./schedules";
import { loadSetupStatus, type SetupItem } from "./setup";
import { shortNames } from "./shortNames";
import { staffLabels } from "./staffLabels";

interface PendingPtoItem {
  readonly entry: PtoEntry;
  readonly employeeName: string;
}

interface DueDraftItem {
  readonly schedule: Schedule;
  readonly deadline: string;
  readonly overdue: boolean;
}

export interface AttentionSummary {
  /** At least one read failed, so items may be missing or out of date. */
  readonly incomplete: boolean;
  /** What to call each active employee in a sentence, by id. */
  readonly staff: ReadonlyMap<string, string>;
  /** Full labels for incoming requests, including people with the same name. */
  readonly staffNames: ReadonlyMap<string, string>;
  /** Include published copies and plans outside the reminder window. */
  readonly planLabels: ReadonlyMap<
    string,
    { label: string; detail: string | undefined }
  >;
  readonly pendingPto: readonly PendingPtoItem[];
  readonly dueDrafts: readonly DueDraftItem[];
  readonly awaitingPublication: readonly Schedule[];
  readonly backupAgeDays: number | null;
  /** No successful backup to date the age from. */
  readonly backupNeverSaved: boolean;
  readonly backupLastFailed: boolean;
  readonly backupRestoreWarning: string | null;
  readonly backupStale: boolean;
  /** The setup checklist, while no schedule is planned; null otherwise. */
  readonly setup: readonly SetupItem[] | null;
  readonly totalCount: number;
}

export const EMPTY_ATTENTION: AttentionSummary = {
  incomplete: false,
  staff: new Map(),
  staffNames: new Map(),
  planLabels: new Map(),
  pendingPto: [],
  dueDrafts: [],
  awaitingPublication: [],
  backupAgeDays: null,
  backupNeverSaved: false,
  backupLastFailed: false,
  backupRestoreWarning: null,
  backupStale: false,
  setup: null,
  totalCount: 0,
};

function planLabels(
  schedules: readonly Schedule[],
): AttentionSummary["planLabels"] {
  const details = planChoiceDetails(schedules);
  return new Map(
    schedules.map((plan) => {
      const detail = details.get(plan.id);
      return [
        plan.id,
        { label: planChoiceLabel(plan, detail), detail },
      ] as const;
    }),
  );
}

function findDueDrafts(
  schedules: readonly Schedule[],
  settings: readonly SettingView[],
  today: string,
): readonly DueDraftItem[] {
  const lead = publicationLead(settings);
  if (lead === null) return [];
  const deadlines = draftDeadlines(schedules, lead, today);

  const dueDrafts: DueDraftItem[] = [];
  for (const s of schedules) {
    const deadline = deadlines.get(s.id);
    if (deadline) {
      dueDrafts.push({
        schedule: s,
        deadline,
        overdue: deadline < today,
      });
    }
  }
  return dueDrafts.sort((a, b) => a.deadline.localeCompare(b.deadline));
}

/** Keep notes because approve, deny and undo send the whole entry back. */
export const listPendingPto = () =>
  listPto(
    { employee_id: null, filter: "active", start_date: null, end_date: null },
    "requested",
  );

/** Both request lists use the same active staff and the desktop's date order. */
export function pendingRequests(
  requests: readonly PtoEntry[],
  names: ReadonlyMap<string, string>,
): readonly PendingPtoItem[] {
  return requests.flatMap((entry) => {
    const employeeName = names.get(entry.employee_id);
    return employeeName === undefined ? [] : [{ entry, employeeName }];
  });
}

/** Null when the read failed. */
const readOrNull = <T>(request: Promise<CommandResult<T>>) =>
  request.then(readCommandResult).catch(() => null);

function backupStatus(backup: BackupScreen, hasSchedules: boolean) {
  const saved = backup.last_successful_backup;
  const age = saved ? backupAgeDays(saved.completed_at) : null;
  const backupLastFailed = backup.last_manual_backup?.status === "failed";
  const backupRestoreWarning = backup.restore_size_warning?.message ?? null;
  // Prompt for the first copy once a schedule exists, but always flag a failed attempt.
  const backupNeverSaved = !saved && hasSchedules;
  return {
    backupAgeDays: age,
    backupNeverSaved,
    backupLastFailed,
    backupRestoreWarning,
    backupStale:
      backupLastFailed ||
      backupNeverSaved ||
      !!backupRestoreWarning ||
      (age !== null && age > BACKUP_STALE_DAYS),
  };
}

function counted(
  summary: Omit<AttentionSummary, "totalCount">,
): AttentionSummary {
  const unfinishedSetup = summary.setup
    ? summary.setup.filter((item) => item.state !== "ok").length
    : 0;
  const totalCount =
    summary.pendingPto.length +
    summary.dueDrafts.length +
    summary.awaitingPublication.length +
    Number(summary.backupStale) +
    unfinishedSetup;
  return { ...summary, totalCount };
}

/** After a backup, all other sections of a complete summary are still current. */
export async function refreshBackupStatus(
  previous: AttentionSummary,
): Promise<AttentionSummary> {
  const screen = await readOrNull(getBackupScreen());
  if (!screen?.history_available) return { ...previous, incomplete: true };
  return counted({
    ...previous,
    ...backupStatus(screen, previous.setup === null),
  });
}

/** A time off decision doesn't change the active staff or their labels. */
export async function refreshRequests(
  previous: AttentionSummary,
): Promise<AttentionSummary> {
  const requests = await readOrNull(listPendingPto());
  if (!requests) return { ...previous, incomplete: true };
  return counted({
    ...previous,
    pendingPto: pendingRequests(requests, previous.staffNames),
  });
}

/** Changing the publication lead only affects reminders for live drafts. */
export async function refreshDraftDeadlines(
  previous: AttentionSummary,
  today: string,
): Promise<AttentionSummary> {
  const [drafts, settings] = await Promise.all([
    readOrNull(listSchedules("draft")),
    readOrNull(getSettings()),
  ]);
  if (!drafts || !settings) return { ...previous, incomplete: true };
  return counted({
    ...previous,
    dueDrafts: findDueDrafts(drafts, settings, today),
  });
}

const awaitingPublication = (s: Schedule, today: string) =>
  s.status === "final" &&
  !s.archived_at &&
  !s.published_on &&
  s.end_date >= today;

/** Recording or correcting a publication doesn't change draft deadlines. */
export async function refreshPublications(
  previous: AttentionSummary,
  today: string,
): Promise<AttentionSummary> {
  const finals = await readOrNull(listSchedules("final"));
  if (!finals) return { ...previous, incomplete: true };
  return counted({
    ...previous,
    awaitingPublication: finals.filter((s) => awaitingPublication(s, today)),
  });
}

/**
 * Everything that waits for the manager, for the Inbox and the count on its
 * link. A section whose reads failed keeps what `previous` had, and the
 * summary is `incomplete`.
 */
export async function loadAttentionSummary(
  today: string,
  previous: AttentionSummary,
): Promise<AttentionSummary> {
  const [requests, employees, schedules, settings, screen] = await Promise.all([
    readOrNull(listPendingPto()),
    // All of them, so a shared name gets the same label as on Time off.
    readOrNull(listEmployees("all", null, "", { omit_notes: true })),
    readOrNull(listSchedules("non_archived")),
    readOrNull(getSettings()),
    readOrNull(getBackupScreen()),
  ]);

  // The backup screen still loads when its history can't be read.
  const backup = screen?.history_available ? screen : null;

  const active = staffLabels(employees ?? [])
    .employees()
    .filter(isActive);
  const staffNames = employees
    ? new Map(active.map((e) => [e.id, e.display_name]))
    : previous.staffNames;
  const pendingPto =
    requests && employees
      ? pendingRequests(requests, staffNames)
      : previous.pendingPto;

  let setup = schedules?.length ? null : previous.setup;
  let setupFailed = false;
  if (schedules?.length === 0) {
    const status = await loadSetupStatus(today, {
      activeEmployeeCount: employees ? active.length : null,
      settings,
    }).catch(() => null);
    if (status) setup = status;
    else setupFailed = true;
  }

  return counted({
    ...previous,
    ...(backup
      ? backupStatus(
          backup,
          schedules ? schedules.length > 0 : previous.setup === null,
        )
      : {}),
    incomplete:
      !requests ||
      !employees ||
      !schedules ||
      !settings ||
      !backup ||
      setupFailed,
    staff: employees ? shortNames(active) : previous.staff,
    staffNames,
    planLabels: schedules ? planLabels(schedules) : previous.planLabels,
    pendingPto,
    dueDrafts:
      schedules && settings
        ? findDueDrafts(schedules, settings, today)
        : previous.dueDrafts,
    awaitingPublication: schedules
      ? schedules.filter((s) => awaitingPublication(s, today))
      : previous.awaitingPublication,
    setup,
  });
}
