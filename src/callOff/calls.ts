import { useEffect } from "react";
import { isOpen, type AssignmentIndex } from "../lib/board";
import { listEmployees } from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import type { Absence } from "./absence";

/** What someone said on the phone, apart from yes. */
export type Reply = "no" | "no_answer";

export interface ShiftCalls {
  /** Who the shift was taken from. */
  readonly absent: string;
  readonly replies: ReadonlyMap<string, Reply>;
}

/** By shift. An entry lives only while its shift still needs someone. */
export type Calls = ReadonlyMap<string, ShiftCalls>;

interface Kept {
  readonly absence: Absence | null;
  readonly calls: Calls;
}

// A list of who said no can read as a record held against them, so it is
// never saved: it is in memory, by schedule, and gone when the app closes.
const kept = new Map<string, Kept>();
const leftOpen = new Set<string>();
const nothing: Kept = { absence: null, calls: new Map() };

export const rememberedCalls = (scheduleId: string): Kept =>
  kept.get(scheduleId) ?? nothing;

export function rememberCalls(
  scheduleId: string,
  absence: Absence | null,
  calls: Calls,
) {
  if (absence || calls.size) kept.set(scheduleId, { absence, calls });
  else kept.delete(scheduleId);
}

/** The call-off is closed for good. */
export function forgetCalls(scheduleId: string) {
  kept.delete(scheduleId);
  leftOpen.delete(scheduleId);
}

/** Another page was opened in the middle of a call round. */
export const callOffLeftOpen = (scheduleId: string) =>
  leftOpen.has(scheduleId) && rememberedCalls(scheduleId).absence !== null;

/** Without the calls for shifts that someone has taken, or that are gone. */
export function callsStillNeeded(
  calls: Calls,
  { get }: Pick<AssignmentIndex, "get">,
): Calls {
  const needed = new Map<string, ShiftCalls>();
  for (const [id, call] of calls) {
    const shift = get(id);
    if (shift && (isOpen(shift) || shift.assigned_employee_id === call.absent))
      needed.set(id, call);
  }
  return needed.size === calls.size ? calls : needed;
}

/** Null takes the reply back. */
export function withReply(
  calls: Calls,
  shiftId: string,
  absent: string,
  employeeId: string,
  reply: Reply | null,
): Calls {
  const replies = new Map(calls.get(shiftId)?.replies);
  if (reply) replies.set(employeeId, reply);
  else replies.delete(employeeId);
  const next = new Map(calls);
  if (replies.size) next.set(shiftId, { absent, replies });
  else next.delete(shiftId);
  return next;
}

/**
 * For the page that holds the call-off. Drops the calls for a shift however it
 * was filled, and notes whether the call-off was open when the page was left.
 */
export function useCallMemory(
  scheduleId: string,
  roster: AssignmentIndex | undefined,
  open: boolean,
) {
  useEffect(() => {
    if (!roster) return;
    const { absence, calls } = rememberedCalls(scheduleId);
    rememberCalls(scheduleId, absence, callsStillNeeded(calls, roster));
    if (open) leftOpen.add(scheduleId);
    else leftOpen.delete(scheduleId);
  }, [scheduleId, roster, open]);
}

// The board deliberately omits notes. Keep only the contact line in memory
// while the manager is making calls. Never copy surrounding prose for a number.
export async function loadContacts() {
  const employees = readCommandResult(await listEmployees("active", null, ""));
  const contacts = new Map<string, string>();
  for (const { id, notes } of employees) {
    if (!notes) continue;
    for (const raw of notes.split(/\r?\n/)) {
      const line = raw.trim();
      const contact =
        /^(?:tel|phone|cell|mobile|pager|ext|contact)\s*[:#-]/i.test(line)
          ? line
          : line.match(
              /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}|\b(?:ext|x)\.?\s*\d{2,6}\b/i,
            )?.[0];
      if (contact) {
        contacts.set(
          id,
          contact.length > 56 ? contact.slice(0, 55) + "…" : contact,
        );
        break;
      }
    }
  }
  return contacts;
}
