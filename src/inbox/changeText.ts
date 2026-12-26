import { displayFriendlyDate, moveDate } from "../lib/localDate";
import type { ChangedShift, RecentChange } from "../lib/recentChanges";
import { dayText } from "./words";

type NameOf = (employeeId: string | null) => string;

function shiftDay({ date, startsNextDay }: ChangedShift) {
  const day = displayFriendlyDate(date);
  return startsNextDay ? `${day} (starts ${dayText(moveDate(date, 1))})` : day;
}

const shiftOn = (shift: ChangedShift) => `${shift.code} on ${shiftDay(shift)}`;

const sameDay = (a: ChangedShift, b: ChangedShift) =>
  a.date === b.date && Boolean(a.startsNextDay) === Boolean(b.startsNextDay);

/** "You marked M on Fri, Jan 15, 2027 open." */
export function changeSentence(
  { kind, shift, other }: RecentChange,
  nameOf: NameOf,
): string {
  switch (kind) {
    case "opened":
      return `You marked ${shiftOn(shift)} open.`;
    case "assigned":
      return `You gave ${shiftOn(shift)} to ${nameOf(shift.personId)}.`;
    case "swapped":
      return other
        ? sameDay(shift, other)
          ? `You swapped ${shiftOn(shift)} with ${other.code}.`
          : `You swapped ${shiftOn(shift)} with ${shiftOn(other)}.`
        : `You swapped ${shiftOn(shift)}.`;
    case "paired":
      return other
        ? sameDay(shift, other)
          ? `You gave ${shiftOn(shift)} to ${nameOf(shift.personId)} and ${other.code} to ${nameOf(other.personId)}.`
          : `You gave ${shiftOn(shift)} to ${nameOf(shift.personId)} and ${shiftOn(other)} to ${nameOf(other.personId)}.`
        : `You gave ${shiftOn(shift)} to ${nameOf(shift.personId)}.`;
    case "added":
      return shift.personId
        ? `You added ${shiftOn(shift)} for ${nameOf(shift.personId)}.`
        : `You added ${shiftOn(shift)} as an open shift.`;
    case "removed":
      return `You removed ${shiftOn(shift)}.`;
    case "locked":
      return `You locked ${shiftOn(shift)}.`;
    case "unlocked":
      return `You unlocked ${shiftOn(shift)}.`;
    case "undone":
      return `You undid the last change to ${shiftOn(shift)}.`;
    case "redone":
      return `You put back the last change to ${shiftOn(shift)}.`;
  }
}

/** "Marked open, Wed, Jan 13, 2027", beside a card with the shift's code. */
export function changeLine(
  { kind, shift, other }: RecentChange,
  nameOf: NameOf,
): string {
  const day = shiftDay(shift);
  switch (kind) {
    case "opened":
      return `Marked open, ${day}`;
    case "assigned":
      return `Given to ${nameOf(shift.personId)}, ${day}`;
    case "paired":
      return other
        ? `Given to ${nameOf(shift.personId)}, paired with ${sameDay(shift, other) ? other.code : shiftOn(other)} (${nameOf(other.personId)}), ${day}`
        : `Given to ${nameOf(shift.personId)}, ${day}`;
    case "swapped":
      return other
        ? sameDay(shift, other)
          ? `${day}, swapped with ${other.code}`
          : `${day}, swapped with ${shiftOn(other)}`
        : `Swapped, ${day}`;
    case "added":
      return shift.personId
        ? `Added for ${nameOf(shift.personId)}, ${day}`
        : `Added as an open shift, ${day}`;
    case "removed":
      return `Removed, ${day}`;
    case "locked":
      return `Locked, ${day}`;
    case "unlocked":
      return `Unlocked, ${day}`;
    case "undone":
      return `Last change undone, ${day}`;
    case "redone":
      return `Last change put back, ${day}`;
  }
}
