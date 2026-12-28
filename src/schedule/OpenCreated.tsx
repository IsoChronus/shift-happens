import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { CloseIcon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";
import {
  hasPageDraft,
  hasPendingLeave,
  useHasPageDraft,
  useHasPendingLeave,
} from "../hooks/useWindowDraft";
import { announce } from "../lib/announce";
import { scheduleHref } from "../lib/schedules";
import { ReviewDialog } from "./ReviewDialog";
import { useInsideReviewDialog } from "./reviewDialogContext";

/** Opens a schedule that a tool just created. When unsaved edits keep the
 * manager on the current page, shows a confirmation link instead of closing
 * silently. Reuses the parent ReviewDialog shell when mounted inside one. */
export function OpenCreated({
  id,
  onCreated,
  onClose,
  closeOnNavigate = true,
}: {
  id: string;
  onCreated?: (() => void) | undefined;
  onClose: () => void;
  /** Dialog tools close themselves on navigation; full-page routes stay mounted until the route unmounts them. */
  closeOnNavigate?: boolean;
}) {
  const titleId = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const insideReviewDialog = useInsideReviewDialog();
  const leaving = useHasPendingLeave();
  const livePageDraft = useHasPageDraft();
  const destination = scheduleHref(id);
  const opened = useRef(false);
  const announcedStayedAfterLeave = useRef(false);
  const contentRef = useRef<HTMLParagraphElement>(null);
  const [stayedMode, setStayedMode] = useState<
    "none" | "unsaved" | "waiting-leave"
  >("none");
  const open = useEffectEvent(() => {
    // The tool's own write and draft have both retired in layout cleanup.
    // Give an already pending Back/navigation or window close priority over
    // page drafts so the actual leave guard settles before any stay fallback.
    const pendingLeave = hasPendingLeave();
    const pageDraft = hasPageDraft();
    if (!opened.current) {
      opened.current = true;
      onCreated?.();
      if (pendingLeave) {
        // A pending Back/navigation or window close is proceeding; do not
        // announce staying, enable dismissal, or override it with navigation.
        announce("Draft created.");
        return "waiting-leave" as const;
      }
      if (pageDraft) {
        announce(
          "Draft created. You stayed on this page because you have unsaved edits.",
        );
        return "unsaved" as const;
      }
      announce("Draft created.");
      void navigate(destination);
      if (closeOnNavigate) onClose();
      return "none" as const;
    }
    return pendingLeave
      ? ("waiting-leave" as const)
      : pageDraft
        ? ("unsaved" as const)
        : ("none" as const);
  });
  useEffect(() => {
    const mode = open();
    if (mode === "none") return;
    let active = true;
    queueMicrotask(() => {
      if (active) setStayedMode(mode);
    });
    return () => {
      active = false;
    };
  }, []);
  // Surface the fallback link only when the held router leave or native window
  // close actually resolves without leaving/closing the page (no timer).
  const stayed =
    stayedMode === "unsaved" || (stayedMode === "waiting-leave" && !leaving);
  useEffect(() => {
    if (
      stayedMode !== "waiting-leave" ||
      leaving ||
      announcedStayedAfterLeave.current
    )
      return;
    announcedStayedAfterLeave.current = true;
    announce(
      hasPageDraft()
        ? "You stayed on this page because you have unsaved edits."
        : "You stayed on this page. You can open the new draft now.",
    );
  }, [stayedMode, leaving]);
  useEffect(() => {
    if (stayed && `${location.pathname}${location.search}` === destination)
      onClose();
  }, [stayed, location.pathname, location.search, destination, onClose]);
  useEffect(() => {
    if (!insideReviewDialog) return;
    const dialog = contentRef.current?.closest("dialog");
    if (!dialog) return;
    const active = document.activeElement;
    // Never steal focus from a higher-layer leave or close guard dialog.
    const inAnotherDialog =
      active instanceof HTMLElement &&
      active.closest("dialog[open]") !== null &&
      !dialog.contains(active);
    if (!inAnotherDialog && !dialog.contains(active)) {
      dialog.focus({ preventScroll: true });
    }
  }, [insideReviewDialog, stayed]);
  if (!stayed) {
    if (!insideReviewDialog) return null;
    return (
      <ReviewDialog title="Draft created" busy onClose={onClose}>
        <p ref={contentRef} className="status-line" role="status">
          The new draft was saved. Finishing your request…
        </p>
      </ReviewDialog>
    );
  }

  const hasEdits = livePageDraft;
  const actions = (
    <div className="cluster">
      <button type="button" className="btn" onClick={onClose}>
        Stay here
      </button>
      <Link className="btn btn-primary" to={destination}>
        {hasEdits ? "Review unsaved edits & open" : "Open draft"}
      </Link>
    </div>
  );

  const summary = hasEdits
    ? "The new draft was saved, and you stayed on this page to keep your unsaved edits."
    : "The new draft was saved. You can open it now or stay on this page.";

  if (insideReviewDialog) {
    return (
      <ReviewDialog
        title="Draft created"
        footer={
          <div className="review-footer-bar">
            <span />
            {actions}
          </div>
        }
        onClose={onClose}
      >
        <p ref={contentRef} className="notice notice-success">
          {summary}
        </p>
      </ReviewDialog>
    );
  }

  return (
    <ModalDialog busy={false} aria-labelledby={titleId} onClose={onClose}>
      <div className="dialog-head">
        <h2 id={titleId}>Draft created</h2>
        <button
          type="button"
          className="btn btn-sm btn-quiet modal-close-btn"
          aria-label="Close (Esc)"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <p className="notice notice-success">{summary}</p>
      <div className="dialog-actions">{actions}</div>
    </ModalDialog>
  );
}
