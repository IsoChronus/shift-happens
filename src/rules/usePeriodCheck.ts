import { useAsyncQuery } from "../hooks/useCommandQuery";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import type { Schedule } from "../lib/schedules";
import { validateSchedule, type ValidationResult } from "../lib/validation";
import { periodCheck } from "./effects";
import {
  parseRule,
  type RuleDrafts,
  type RuleKey,
  type RuleRows,
} from "./ruleDrafts";

export const WEEK = "workweek_start_weekday";
export const PERIOD = "two_week_period_anchor_date";
const periods = [WEEK, PERIOD] as const;

/**
 * Who goes over or under their hours in the schedule, with the saved rules
 * and as if the edits were saved. Hours by week and pay period have too many
 * exceptions to count a second time here, so the app's own check does both.
 */
export function usePeriodCheck(
  schedule: Schedule | null,
  rows: RuleRows,
  drafts: RuleDrafts,
  open: readonly RuleKey[],
) {
  const rules = periods.map((key) => rows.get(key)?.revision).join(":");
  const hasInvalidPeriodRule = periods.some(
    (key) => open.includes(key) && !parseRule(key, drafts.get(key)!.text).ok,
  );
  const changes = hasInvalidPeriodRule
    ? []
    : periods.flatMap((key) => {
        if (!open.includes(key)) return [];
        const parsed = parseRule(key, drafts.get(key)!.text);
        return parsed.ok ? [{ key, value: parsed.value }] : [];
      });
  const base = schedule ? `${schedule.id}:${schedule.revision}:${rules}` : null;
  const saved = useAsyncQuery(base, async () =>
    periodCheck(readCommandResult(await validateSchedule(schedule!.id))),
  );
  const changed = useAsyncQuery(
    base && changes.length ? `${base}:${JSON.stringify(changes)}` : null,
    async () =>
      periodCheck(
        readCommandResult(
          await desktopInvoke<ValidationResult>("preview_rule_changes", {
            request: { id: schedule!.id, changes },
          }),
        ),
      ),
    250,
  );
  return {
    saved,
    changed: hasInvalidPeriodRule
      ? {
          currentData: null,
          data: null,
          error: "",
          loading: false,
          stale: false,
          reload: changed.reload,
        }
      : changes.length
        ? changed
        : saved,
    hasInvalidPeriodRule,
    retryFailed() {
      if (saved.error) saved.reload();
      if (changed.error) changed.reload();
    },
  };
}
