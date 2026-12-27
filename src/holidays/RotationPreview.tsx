import { Link } from "react-router";
import type { RotationPreview as Rotation } from "../lib/holidays";
import { groupLabel } from "./labels";

/** Compact single-row rotation summary (the full 3-year projection lives in 3-Year Matrix). */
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
          {rotation.year}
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
        <details className="hol-rotation-info">
          <summary>Staff groups &amp; rules</summary>
          <div className="hol-rotation-info-body">
            {groupCounts && (
              <div className="hol-staff-groups">
                <span className="fine-print">Active staff:</span>
                <Link
                  className="tag tag-set-a"
                  to="/employees?show=active&group=a"
                >
                  Group A · {groupCounts.a}
                </Link>
                <Link
                  className="tag tag-set-b"
                  to="/employees?show=active&group=b"
                >
                  Group B · {groupCounts.b}
                </Link>
                {groupCounts.none > 0 && (
                  <Link className="tag" to="/employees?show=active&group=none">
                    No group · {groupCounts.none}
                  </Link>
                )}
              </div>
            )}
            <p className="fine-print">
              Holiday groups alternate every year starting from{" "}
              <span className="display">{rotation.start_year}</span> (swapping
              on Jan 1). Keep New Year&apos;s Eve and New Year&apos;s Day in the{" "}
              <strong>same set</strong> so one group doesn&apos;t work both
              back-to-back. Staff need Holidays enabled to work any holiday.
            </p>
          </div>
        </details>
      </div>
    </section>
  );
}
