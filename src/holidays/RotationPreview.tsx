import { Link } from "react-router";
import { Popover } from "../Popover";
import type { RotationPreview as Rotation } from "../lib/holidays";
import { groupLabel } from "./labels";

/** Compact single-row rotation summary with direct staff-group links and a non-reflowing rules popover. */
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
        {groupCounts && (
          <>
            <Link
              className="btn btn-sm btn-quiet"
              to="/employees?show=active&group=a"
              title="View active staff in Group A"
            >
              Group A: {groupCounts.a}
            </Link>
            <Link
              className="btn btn-sm btn-quiet"
              to="/employees?show=active&group=b"
              title="View active staff in Group B"
            >
              Group B: {groupCounts.b}
            </Link>
            {groupCounts.none > 0 && (
              <Link
                className="btn btn-sm btn-quiet"
                to="/employees?show=active&group=none"
                title="View active staff without a holiday group"
              >
                No group: {groupCounts.none}
              </Link>
            )}
          </>
        )}
        <Popover
          label="Rotation rules"
          className="btn btn-sm btn-quiet"
          panelLabel="Holiday rotation rules"
          panelRole="group"
          panelClassName="draft-how-popover"
        >
          <p>
            Holiday groups alternate every year starting from{" "}
            <span className="display">{rotation.start_year}</span> (swapping on
            Jan 1).
          </p>
          <p>
            Keep New Year&apos;s Eve and New Year&apos;s Day in the{" "}
            <strong>same set</strong> so one group doesn&apos;t work both
            back-to-back. Staff need Holidays enabled to work any holiday.
          </p>
        </Popover>
      </div>
    </section>
  );
}
