import { emitAppEvent } from "../lib/appEvents";
import { useEffect, useRef, useState } from "react";

/** Tracks whether viewport is wide enough (>= 1200px) for the Docked Right Inspector. */
function useDockedViewport(): boolean {
  const [docked, setDocked] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1200px)").matches
      : true,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1200px)");
    const listener = (e: MediaQueryListEvent) => setDocked(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);
  return docked;
}

/**
 * Coordinates the right docked inspector (>= 1200px) vs the unified slide-over
 * ModalDialog sheet (< 1200px). Docked panels stay open when browsing WeekStrip
 * or toolbar controls and dismiss cleanly via Escape or the rail's Close button.
 */
export function useInspectorLayout({
  shiftOpen,
  issuesOpen,
  benchOpen = false,
  issuesFocus,
  candidateId,
  returnTo,
}: {
  shiftOpen: boolean;
  issuesOpen: boolean;
  benchOpen?: boolean | undefined;
  issuesFocus: string | null;
  candidateId: string;
  returnTo: string | null;
}) {
  const isDocked = useDockedViewport();
  const anyOpen = shiftOpen || issuesOpen || benchOpen;
  const dockedOpen = isDocked && anyOpen;
  const sheetOpen = !isDocked && anyOpen;
  const inspector = useRef<HTMLElement>(null);
  const issuesButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!shiftOpen || !candidateId || !returnTo?.startsWith("minimum:")) return;
    const root = inspector.current;
    const toggle = root?.querySelector<HTMLButtonElement>(
      ".as-row.is-on .as-pick",
    );
    toggle?.focus({ preventScroll: true });
    toggle?.scrollIntoView({ block: "start" });
  }, [isDocked, shiftOpen, candidateId, returnTo]);

  useEffect(() => {
    const active = document.activeElement;
    const inTablist =
      active instanceof Element && active.closest('[role="tablist"]') !== null;
    const settled = isDocked && active !== null && active !== document.body;
    if (!issuesOpen || (!issuesFocus && (settled || inTablist))) return;
    const root = inspector.current;
    const target = issuesFocus
      ? root?.querySelector<HTMLElement>(
          `[data-finding-id="${CSS.escape(issuesFocus)}"]`,
        )
      : null;
    (target ?? root?.querySelector<HTMLElement>("#issues-title"))?.focus({
      preventScroll: true,
    });
  }, [isDocked, issuesOpen, issuesFocus]);

  useEffect(() => {
    if (!dockedOpen) return;
    emitAppEvent("dock-state", true);
    return () => emitAppEvent("dock-state", false);
  }, [dockedOpen]);

  return {
    isDocked,
    dockedOpen,
    sheetOpen,
    inspector,
    issuesButton,
  };
}
