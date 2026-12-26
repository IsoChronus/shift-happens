import { draftDeadlines, type Schedule } from "../lib/schedules";

/** The `show` values in the address. Links elsewhere use them. */
export type ListFilter =
  | "all"
  | "non_archived"
  | "draft"
  | "needs_action"
  | "due"
  | "awaiting"
  | "final"
  | "archived";

/** Primary filter pills shown in ScheduleList. */
export const listFilters: readonly { value: ListFilter; label: string }[] = [
  { value: "non_archived", label: "Active" },
  { value: "draft", label: "Drafts" },
  { value: "needs_action", label: "Needs action" },
  { value: "final", label: "Final" },
  { value: "archived", label: "Archived" },
];

/** All accepted URL `show` query parameter values, including deep links. */
export const allListFilters: readonly { value: ListFilter; label: string }[] = [
  { value: "all", label: "All" },
  ...listFilters,
  { value: "due", label: "Due soon" },
  { value: "awaiting", label: "Awaiting publication" },
];

/** Preserve the selected sort order in every filter, including searches. */
export function scheduleLists(
  sorted: Schedule[],
  lead: number | null,
  today: string,
) {
  const due = lead === null ? null : draftDeadlines(sorted, lead, today);
  const lists: Record<ListFilter, Schedule[]> = {
    all: sorted,
    non_archived: [],
    draft: [],
    needs_action: [],
    due: [],
    awaiting: [],
    final: [],
    archived: [],
  };
  for (const plan of sorted) {
    if (plan.archived_at) {
      lists.archived.push(plan);
      continue;
    }
    lists.non_archived.push(plan);
    lists[plan.status].push(plan);
    const isDue = Boolean(due?.has(plan.id));
    const isAwaiting =
      plan.status === "final" && !plan.published_on && plan.end_date >= today;
    if (isDue) lists.due.push(plan);
    if (isAwaiting) lists.awaiting.push(plan);
    if (isDue || isAwaiting) lists.needs_action.push(plan);
  }
  return lists;
}
