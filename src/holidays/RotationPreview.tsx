import { Link } from "react-router";
import { HowItWorks } from "../RecordControls";
import type { RotationPreview as Rotation } from "../lib/holidays";
import { groupLabel } from "./labels";

/** Compact single-year rotation summary (the full 3-year projection lives in 3-Year Matrix). */
export function RotationPreview({
  rotation,
  setACount,
  setBCount,
  noneCount,
  groupCounts,
}: {
  rotation: Rotation;
  setACount?: number | undefined;
  setBCount?: number | undefined;
  noneCount?: number | undefined;
  groupCounts?: { a: number; b: number; none: number } | undefined;
}) {
  return (
    <section className="hol-rotation-block" aria-labelledby="rotation-title">
      <div className="hol-rotation-pills">
        <h2 id="rotation-title" className="hol-rotation-heading">
          {rotation.year} rotation
        </h2>
        <span
          className={
            rotation.set_a_group === "a" ? "tag tag-set-a" : "tag tag-set-b"
          }
        >
          Set A → Group {groupLabel(rotation.set_a_group)}
          {setACount !== undefined ? ` (${setACount})` : ""}
        </span>
        <span
          className={
            rotation.set_b_group === "a" ? "tag tag-set-a" : "tag tag-set-b"
          }
        >
          Set B → Group {groupLabel(rotation.set_b_group)}
          {setBCount !== undefined ? ` (${setBCount})` : ""}
        </span>
        {(noneCount ?? 0) > 0 && (
          <span className="tag">No set ({noneCount})</span>
        )}
      </div>
      {groupCounts && (
        <div className="hol-staff-groups">
          <span className="fine-print">Active staff:</span>
          <Link className="tag tag-set-a" to="/employees?show=active&group=a">
            Group A · {groupCounts.a}
          </Link>
          <Link className="tag tag-set-b" to="/employees?show=active&group=b">
            Group B · {groupCounts.b}
          </Link>
          {groupCounts.none > 0 && (
            <Link className="tag" to="/employees?show=active&group=none">
              No group · {groupCounts.none}
            </Link>
          )}
        </div>
      )}
      <HowItWorks label="How yearly rotation works">
        <p>
          Holiday groups alternate every year starting from{" "}
          <span className="display">{rotation.start_year}</span>. Groups swap on
          Jan 1. Keep New Year&apos;s Eve and New Year&apos;s Day in the{" "}
          <strong>same set</strong> so one group doesn&apos;t work both
          back-to-back.
        </p>
        <p>
          Staff need Holidays enabled to work any holiday. Dates in Set A or Set
          B also require the group assigned to that set for the year.
        </p>
      </HowItWorks>
    </section>
  );
}
