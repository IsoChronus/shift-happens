import { memo, useMemo, useState } from "react";
import { factEntries, hasFacts } from "../lib/findings";

/**
 * Displays structured rule facts behind a quiet "Details" toggle so each
 * finding scans as a crisp 1-line item until the manager asks for raw values.
 */
export const FindingDetails = memo(function FindingDetails({
  finding,
}: {
  finding: { readonly context: Readonly<Record<string, unknown>> };
}) {
  const [expanded, setExpanded] = useState(false);
  const entries = useMemo(
    () => (hasFacts(finding.context) ? factEntries(finding.context) : []),
    [finding.context],
  );
  if (entries.length === 0) return null;

  return (
    <div className="finding-details">
      <button
        type="button"
        className="finding-more-btn"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? "Hide details" : `Details (${entries.length})`}
      </button>
      {expanded && (
        <dl className="finding-facts">
          {entries.map(([label, text]) => (
            <div key={label} className="finding-fact-chip">
              <dt>{label}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
});
