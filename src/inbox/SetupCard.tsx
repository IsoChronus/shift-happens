import { useId } from "react";
import { Link } from "react-router";
import { nextSetupItem, type SetupItem } from "../lib/setup";

/** While no schedule is planned, the way to the first one. */
export function SetupCard({ items }: { items: readonly SetupItem[] | null }) {
  const sectionId = useId();
  const rowId = useId();
  if (!items) return null;
  const next = nextSetupItem(items);
  const done = items.filter((item) => item.state === "ok").length;
  const tierClass = !next
    ? "is-tier-ok"
    : next.state === "blocking"
      ? "is-tier-danger"
      : "is-tier-warn";
  const tagClass = !next
    ? "tag-ok"
    : next.state === "blocking"
      ? "tag-danger"
      : "tag-warn";
  const badgeLabel = !next
    ? "Ready"
    : next.state === "blocking"
      ? next.tag || "Action needed"
      : `${done}/${items.length} done`;
  return (
    <section className={`inbox-card ${tierClass}`} aria-labelledby={sectionId}>
      <h3 id={sectionId}>Getting started</h3>
      <div
        className="inbox-row"
        data-inbox-row="setup"
        role="group"
        aria-labelledby={rowId}
        tabIndex={-1}
      >
        <div className="inbox-row-text">
          <div className="inbox-row-titleline">
            <p id={rowId}>
              <b>{next ? "Finish setting up" : "No schedule is planned"}</b>
            </p>
            <span className={`tag ${tagClass}`}>{badgeLabel}</span>
          </div>
          <small>
            {next
              ? `${done}/${items.length} done · Next: ${next.title} — ${next.detail}`
              : "Setup is complete. You can build your first draft."}
          </small>
        </div>
        <div className="inbox-row-actions">
          <Link
            className="btn btn-primary"
            to={next ? next.path : "/?open=generate"}
            data-inbox-open
          >
            {next ? `Open ${next.title}` : "Build first draft"}
          </Link>
        </div>
      </div>
    </section>
  );
}
