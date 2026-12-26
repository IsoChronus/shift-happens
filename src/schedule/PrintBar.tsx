import type { ReactNode } from "react";
import type { Schedule } from "../lib/schedules";
import { ScheduleStatusTag } from "./PlanTags";

/** Clean two-tier studio header: Row 1 holds navigation, schedule context,
 * and primary actions; Row 2 holds the format tablist cleanly on its own line. */
export function PrintBar({
  back,
  onBack,
  busy = false,
  title,
  schedule,
  info,
  tabs,
  children,
}: {
  back: string;
  onBack: () => void;
  busy?: boolean;
  title: string;
  schedule?: Schedule | undefined;
  info: string;
  tabs?: ReactNode;
  children: ReactNode;
}) {
  return (
    <header className="wp-bar">
      <div className="wp-bar-top">
        <button type="button" className="btn" disabled={busy} onClick={onBack}>
          <span aria-hidden="true">‹</span> {back}
        </button>
        <div className="wp-bar-title">
          <h1 id="print-title">
            {schedule ? (
              <>
                {schedule.name}
                <span className="visually-hidden"> · {title}</span>
              </>
            ) : (
              title
            )}
          </h1>
          {schedule && <ScheduleStatusTag schedule={schedule} />}
          {info && <p>{info}</p>}
        </div>
        <div className="wp-bar-actions">{children}</div>
      </div>
      {tabs && <div className="wp-bar-tabs">{tabs}</div>}
    </header>
  );
}
