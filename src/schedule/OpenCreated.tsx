import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ModalDialog } from "../components/ModalDialog";
import { hasPageDraft, hasPendingLeave } from "../hooks/useWindowDraft";
import { announce } from "../lib/announce";
import { scheduleHref } from "../lib/schedules";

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
  const titleId = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = scheduleHref(id);
  const opened = useRef(false);
  const [stayed, setStayed] = useState(false);
  const open = useEffectEvent(() => {
    // The tool's own write and draft have both retired in layout cleanup.
    const blocked = hasPendingLeave() || hasPageDraft();
    if (!opened.current) {
      opened.current = true;
      onCreated?.();
      if (blocked) {
        announce(
          "Draft created. You stayed on this page because you have unsaved edits.",
        );
      } else {
        announce("Draft created.");
        void navigate(destination);
        onClose();
        return false;
      }
    }
    return blocked;
  });
  useEffect(() => {
    if (!open()) return;
    let active = true;
    queueMicrotask(() => {
      if (active) setStayed(true);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (stayed && `${location.pathname}${location.search}` === destination)
      onClose();
  }, [stayed, location.pathname, location.search, destination, onClose]);
  if (!stayed) return null;
  return (
    <ModalDialog busy={false} aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>Draft created</h2>
      <p className="notice notice-success">
        The new draft was saved, and you stayed on this page to keep your
        unsaved edits.
      </p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Stay here
        </button>
        <Link className="btn btn-primary" to={destination}>
          Review unsaved edits &amp; open
        </Link>
      </div>
    </ModalDialog>
  );
}
