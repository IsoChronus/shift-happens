import { Link } from "react-router";
import { nextSetupItem, type SetupItem } from "../lib/setup";

/** While no schedule is planned, the way to the first one. */
export function SetupCard({
  items,
  selectedKey,
}: {
  items: readonly SetupItem[] | null;
  selectedKey?: string | null | undefined;
}) {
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
  return (
    <section
      className={`inbox-card ${tierClass}`}
      aria-labelledby="inbox-setup"
    >
      <h3 id="inbox-setup">Getting started</h3>
      <div
        className={`inbox-row${selectedKey === "setup" ? " is-selected" : ""}`}
        data-inbox-row="setup"
        role="group"
        aria-labelledby="inbox-setup-row"
        tabIndex={-1}
      >
        <div className="inbox-row-text">
          <div className="inbox-row-titleline">
            <p id="inbox-setup-row">
              <b>{next ? "Finish setting up" : "No schedule is planned"}</b>
            </p>
            <span className={`tag ${tagClass}`}>
              {next ? `${done}/${items.length} ready` : "Ready"}
            </span>
          </div>
          <small>
            {next
              ? `${done} of ${items.length} steps done. ${next.detail}`
              : "Setup is done. You can build a draft."}
          </small>
        </div>
        <div className="inbox-row-actions">
          <Link
            className="btn btn-primary"
            to={next ? next.path : "/?open=generate"}
            data-inbox-open
          >
            {next ? `Open ${next.title}` : "Build a draft"}
          </Link>
        </div>
      </div>
    </section>
  );
}
