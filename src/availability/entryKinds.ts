import type { AvailabilityType, EntryDraft } from "../lib/availabilityPto";
import type { BarKind } from "./timeOffBars";
import { newEntry } from "./useEntryEditor";

export interface EntryKind {
  readonly label: string;
  readonly group: "Time off" | "Availability";
  /** How it will look on the calendar. */
  readonly looks: BarKind;
  readonly swatchClass?: string;
  readonly kind:
    | { readonly status: "approved" | "requested" }
    | { readonly type: AvailabilityType };
}

/** Everything that can be added on the calendar. */
export const entryKinds: readonly EntryKind[] = [
  {
    label: "Approved time off",
    group: "Time off",
    looks: "off",
    kind: { status: "approved" },
  },
  {
    label: "Time off request",
    group: "Time off",
    looks: "asked",
    kind: { status: "requested" },
  },
  {
    label: "Unavailable",
    group: "Availability",
    looks: "away",
    kind: { type: "unavailable" },
  },
  {
    label: "Hard block",
    group: "Availability",
    looks: "away",
    swatchClass: "is-hard",
    kind: { type: "hard_block" },
  },
  {
    label: "Available",
    group: "Availability",
    looks: "can",
    kind: { type: "available" },
  },
  {
    label: "Preferred",
    group: "Availability",
    looks: "can",
    swatchClass: "is-preferred",
    kind: { type: "preferred" },
  },
];

export function draftOf(
  { kind }: EntryKind,
  employeeId: string,
  from: string,
  to: string,
): EntryDraft {
  if ("type" in kind)
    return newEntry("availability", kind.type, employeeId, from, to);
  const base = newEntry("pto", "unavailable", employeeId, from, to);
  return "status" in base ? { ...base, status: kind.status } : base;
}
