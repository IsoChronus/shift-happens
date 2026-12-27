import type { Schedule } from "../lib/schedules";

export function ScheduleStatusTag({ schedule }: { schedule: Schedule }) {
  if (schedule.archived_at)
    return (
      <span className="tag tag-archived">
        Archived {schedule.status === "final" ? "final" : "draft"}
      </span>
    );
  return schedule.status === "final" ? (
    <span className="tag tag-final">Final</span>
  ) : (
    <span className="tag tag-draft">Draft</span>
  );
}

/** Status tags for a plan; an archived plan keeps its draft/final state in one badge. */
export function PlanTags({
  schedule,
  current,
}: {
  schedule: Schedule;
  current: boolean;
}) {
  return (
    <>
      <ScheduleStatusTag schedule={schedule} />
      {current && <span className="tag tag-current">Current</span>}
    </>
  );
}
