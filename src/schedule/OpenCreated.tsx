import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { hasPendingLeave } from "../hooks/useWindowDraft";
import { announce } from "../lib/announce";
import { scheduleHref } from "../lib/schedules";
import { ReviewDialog } from "./ReviewDialog";

/** Opens a schedule that a tool just created. When unsaved edits keep the
 * manager on the current page, shows a confirmation link instead of closing
 * silently. */
export function OpenCreated({
  id,
  onCreated,
  onClose,
}: {
  id: string;
  onCreated?: (() => void) | undefined;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const opened = useRef(false);
  const [stayed] = useState(() => hasPendingLeave());
  const open = useEffectEvent(() => {
    if (opened.current) return;
    opened.current = true;
    // The tool's own write and draft have both retired in layout cleanup.
    onCreated?.();
    if (stayed) {
      announce(
        "Draft created. You stayed on this page because you have unsaved edits.",
      );
      return;
    }
    announce("Draft created.");
    void navigate(scheduleHref(id));
    onClose();
  });
  useEffect(() => open(), []);
  if (!stayed) return null;
  return (
    <ReviewDialog title="Draft created" onClose={onClose}>
      <p className="notice notice-success">
        The new draft was saved, and you stayed on this page to keep your
        unsaved edits.
      </p>
      <div className="cluster">
        <Link
          className="btn btn-primary"
          to={scheduleHref(id)}
          onClick={onClose}
        >
          Open new draft
        </Link>
        <button type="button" className="btn" onClick={onClose}>
          Stay here
        </button>
      </div>
    </ReviewDialog>
  );
}
