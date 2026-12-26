import { Link } from "react-router";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { announce } from "../lib/announce";
import { planChoiceDetails, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { planLabel } from "../year/yearPlan";
import { forgetUnkept, useUnkeptDrafts } from "./unkeptDrafts";

/** Drafts that were built and then left without keeping or discarding them. */
export function UnkeptDrafts({
  schedules,
}: {
  schedules: readonly Schedule[];
}) {
  const waiting = useUnkeptDrafts(schedules);
  if (!waiting.length) return null;
  const details = planChoiceDetails(schedules);

  if (waiting.length === 1) {
    const schedule = waiting[0]!;
    const label = [planLabel(schedule), details.get(schedule.id)]
      .filter(Boolean)
      .join(" · ");
    return (
      <div className="notice notice-warn is-dismissible">
        <p>The new draft for {label} is not kept or discarded yet.</p>
        <div className="cluster">
          <Link
            className="btn btn-sm"
            to={`/?open=generate&id=${encodeURIComponent(schedule.id)}`}
            aria-label={`Open the draft for ${label}`}
          >
            Open it
          </Link>
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Keep the draft for ${label}`}
            onClick={(event) => {
              focusNearestHeading(event);
              forgetUnkept(schedule.id);
              announce(`Kept the draft for ${label}.`);
            }}
          >
            Keep it
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="notice notice-warn">
      <p>
        {plural(waiting.length, "new draft is", "new drafts are")} not kept or
        discarded yet.
      </p>
      <details>
        <summary>Review unkept drafts ({waiting.length})</summary>
        <ul className="ruled-list">
          {waiting.map((schedule) => {
            const label = [planLabel(schedule), details.get(schedule.id)]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={schedule.id} className="cluster">
                <span>{label}</span>
                <span className="cluster push">
                  <Link
                    className="btn btn-sm"
                    to={`/?open=generate&id=${encodeURIComponent(schedule.id)}`}
                    aria-label={`Open the draft for ${label}`}
                  >
                    Open
                  </Link>
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Keep the draft for ${label}`}
                    onClick={(event) => {
                      focusNearestHeading(event);
                      forgetUnkept(schedule.id);
                      announce(`Kept the draft for ${label}.`);
                    }}
                  >
                    Keep
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}
