import type { ReactNode } from "react";
import { BackIcon } from "../components/icons";
import type { Schedule } from "../lib/schedules";
import { ScheduleStatusTag } from "./PlanTags";

/** Compact single-row studio header on desktop (wraps tabs below on narrow viewports). */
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
  children?: ReactNode;
}) {
  return (
    <header className="wp-bar">
      <div className="wp-bar-top">
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          disabled={busy}
          onClick={onBack}
        >
          <BackIcon /> {back}
        </button>
        <div className="wp-bar-title">
          <h1 id="print-title" tabIndex={-1}>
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
        {tabs && <div className="wp-bar-tabs">{tabs}</div>}
        {children && <div className="wp-bar-actions">{children}</div>}
      </div>
    </header>
  );
}
