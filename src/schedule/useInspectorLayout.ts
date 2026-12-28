import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { hasOpenModal, subscribeOpenModals } from "../hooks/useModalDialog";
import { emitAppEvent } from "../lib/appEvents";
import {
  canTakeReturnFocus,
  observeFocusVisibility,
  revealTargetFor,
  revealWithinScroller,
  type FocusVisibilityTracker,
} from "../lib/revealInScroller";
import type { IssuesStatus } from "./useIssues";

export interface IssuesReturnFocus {
  readonly id: number;
  readonly target: string;
}

const INSPECTOR_HEADING_SELECTOR = "#issues-title, #sheet-title, #bench-title";

type ScrollEntry = readonly [HTMLElement, number, number];

interface TextSelectionSnapshot {
  readonly start: number | null;
  readonly end: number | null;
  readonly direction: "forward" | "backward" | "none" | null;
}

interface ExternalFocusOrigin {
  readonly element: HTMLElement;
  readonly selection: TextSelectionSnapshot | null;
}

interface LayoutTransitionSnapshot {
  readonly scrolls: readonly ScrollEntry[];
  readonly focused: HTMLElement | null;
  readonly wasFocusedVisible: boolean;
  readonly hadInspectorFocus: boolean;
  readonly hadDialogFocus: boolean;
  readonly selection: TextSelectionSnapshot | null;
  readonly externalOrigin: ExternalFocusOrigin | null;
}

interface PendingLayoutTransition {
  readonly id: number;
  readonly targetDocked: boolean;
  readonly snapshot: LayoutTransitionSnapshot;
}

function captureTextSelection(
  el: HTMLElement | null,
): TextSelectionSnapshot | null {
  if (
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && typeof el.selectionStart === "number")
  ) {
    try {
      return {
        start: el.selectionStart,
        end: el.selectionEnd,
        direction: el.selectionDirection,
      };
    } catch {
      return null;
    }
  }
  return null;
}

function restoreTextSelection(
  el: HTMLElement,
  selection: TextSelectionSnapshot | null,
) {
  if (
    selection &&
    selection.start !== null &&
    selection.end !== null &&
    (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)
  ) {
    try {
      el.setSelectionRange(
        selection.start,
        selection.end,
        selection.direction ?? undefined,
      );
    } catch {
      // Input types like button or checkbox do not support selection ranges.
    }
  }
}

function captureScrolls(host: HTMLElement): readonly ScrollEntry[] {
  const scrolls: [HTMLElement, number, number][] = [];
  if (host.scrollTop !== 0 || host.scrollLeft !== 0) {
    scrolls.push([host, host.scrollTop, host.scrollLeft]);
  }
  for (const el of host.querySelectorAll<HTMLElement>("*")) {
    if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
      scrolls.push([el, el.scrollTop, el.scrollLeft]);
    }
  }
  return scrolls;
}

function captureExternalOrigin(host: HTMLElement): ExternalFocusOrigin | null {
  const active = document.activeElement;
  if (
    !(active instanceof HTMLElement) ||
    active === document.body ||
    active === document.documentElement ||
    host.contains(active) ||
    active.closest("dialog[open]") !== null
  ) {
    return null;
  }
  return {
    element: active,
    selection: captureTextSelection(active),
  };
}

function captureSnapshot(
  host: HTMLElement,
  tracker: FocusVisibilityTracker | null,
  externalOrigin: ExternalFocusOrigin | null,
): LayoutTransitionSnapshot {
  const scrolls = captureScrolls(host);
  const active = document.activeElement;
  const focused =
    active instanceof HTMLElement && host.contains(active) ? active : null;
  const hadInspectorFocus = focused !== null;
  const wasFocusedVisible = focused
    ? (tracker?.wasVisible(focused) ?? true)
    : false;
  const hadDialogFocus =
    !focused && active instanceof HTMLDialogElement && active.contains(host);
  const selection = captureTextSelection(focused);
  return {
    scrolls,
    focused,
    wasFocusedVisible,
    hadInspectorFocus,
    hadDialogFocus,
    selection,
    externalOrigin: hadDialogFocus ? externalOrigin : null,
  };
}

function restoreScrollEntries(scrolls: readonly ScrollEntry[] | null) {
  if (!scrolls) return;
  for (const [el, top, left] of scrolls) {
    if (!el.isConnected) continue;
    el.scrollTop = top;
    el.scrollLeft = left;
  }
}

function canFocusControl(el: HTMLElement, host: HTMLElement): boolean {
  return (
    el.isConnected &&
    host.contains(el) &&
    !el.matches(":disabled") &&
    el.closest("[inert]") === null &&
    el.checkVisibility({ visibilityProperty: true })
  );
}

function canFocusExternal(el: HTMLElement, host: HTMLElement): boolean {
  return (
    el.isConnected &&
    !host.contains(el) &&
    !el.matches(":disabled") &&
    el.closest("[inert]") === null &&
    el.closest("dialog[open]") === null &&
    el.checkVisibility({ visibilityProperty: true })
  );
}

function inspectorHeadingFallback(host: HTMLElement): HTMLElement | null {
  return (
    host.querySelector<HTMLElement>(INSPECTOR_HEADING_SELECTOR) ??
    host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
  );
}

function isFocusedInOtherModal(
  host: HTMLElement,
  ownModal: HTMLDialogElement | null,
): boolean {
  const active = document.activeElement;
  if (!(active instanceof Element)) return false;
  const activeDialog = active.closest("dialog[open]");
  if (!activeDialog) return false;
  if (ownModal && activeDialog === ownModal) return false;
  if (host.contains(activeDialog) || activeDialog.contains(host)) return false;
  return true;
}

/**
 * Applies a captured layout transition snapshot to `host`. Returns `true` if
 * focus was explicitly placed inside `host`.
 */
function applyLayoutSnapshot(
  snapshot: LayoutTransitionSnapshot,
  host: HTMLElement,
  toDocked: boolean,
  ownModal: HTMLDialogElement | null,
  tracker: FocusVisibilityTracker | null,
): boolean {
  restoreScrollEntries(snapshot.scrolls);
  if (isFocusedInOtherModal(host, ownModal) || hasOpenModal(ownModal)) {
    tracker?.sync(null, false);
    return false;
  }
  const {
    focused,
    wasFocusedVisible,
    hadInspectorFocus,
    hadDialogFocus,
    selection,
    externalOrigin,
  } = snapshot;
  if (focused && canFocusControl(focused, host)) {
    focused.focus({ preventScroll: true });
    restoreTextSelection(focused, selection);
    if (wasFocusedVisible) {
      revealWithinScroller(revealTargetFor(focused), host);
    }
    tracker?.sync(focused, wasFocusedVisible);
    return true;
  }
  if (toDocked && hadDialogFocus && externalOrigin) {
    if (canFocusExternal(externalOrigin.element, host)) {
      if (document.activeElement !== externalOrigin.element) {
        externalOrigin.element.focus({ preventScroll: true });
      }
      restoreTextSelection(externalOrigin.element, externalOrigin.selection);
      tracker?.sync(null, false);
      return false;
    }
  }
  if (toDocked && (hadDialogFocus || hadInspectorFocus)) {
    const heading = inspectorHeadingFallback(host);
    if (heading) {
      heading.focus({ preventScroll: true });
      tracker?.sync(heading, true);
      return true;
    }
  }
  tracker?.sync(null, false);
  return false;
}

/** Tracks whether viewport is wide enough (>= 1360px) for the Docked Right Inspector. */
function useDockedViewport(
  onBeforeChange: (nextDocked: boolean, committedDocked: boolean) => void,
): boolean {
  const [docked, setDocked] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1360px)").matches
      : true,
  );
  const committedRef = useRef(docked);
  useEffect(() => {
    committedRef.current = docked;
  }, [docked]);
  const beforeChange = useEffectEvent(onBeforeChange);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1360px)");
    const listener = (e: MediaQueryListEvent) => {
      beforeChange(e.matches, committedRef.current);
      setDocked(e.matches);
    };
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);
  return docked;
}

/**
 * Coordinates the right docked inspector (>= 1360px) vs the unified slide-over
 * ModalDialog sheet (< 1360px). Preserves inspector DOM/state, scroll position,
 * and active focus across 1360px transitions and height resizes, defers modal
 * sheet presentation while a foreground dialog is already open, preserves
 * untouched external board focus across resize round trips, and consumes
 * one-shot Issues return-focus requests cleanly inside the local scroll container.
 */
export function useInspectorLayout({
  inspectorHost,
  shiftOpen,
  issuesOpen,
  benchOpen = false,
  activeContextKey = "",
  issuesFocus,
  issuesStatus,
  openCauseId,
  onConsumeIssuesFocus,
  skipIssuesAutoFocus = false,
  candidateId,
  returnTo,
}: {
  inspectorHost: HTMLElement;
  shiftOpen: boolean;
  issuesOpen: boolean;
  benchOpen?: boolean | undefined;
  activeContextKey?: string | undefined;
  issuesFocus: IssuesReturnFocus | null;
  issuesStatus: IssuesStatus;
  openCauseId: string | null;
  onConsumeIssuesFocus: (id: number) => void;
  skipIssuesAutoFocus?: boolean | undefined;
  candidateId: string;
  returnTo: string | null;
}) {
  const anyOpen = shiftOpen || issuesOpen || benchOpen;
  const [sheetDeferred, setSheetDeferred] = useState(false);
  const transitionRef = useRef<PendingLayoutTransition | null>(null);
  const transitionSeqRef = useRef(0);
  const deferredScrollsRef = useRef<readonly ScrollEntry[] | null>(null);
  const sheetModalRef = useRef<HTMLDialogElement | null>(null);
  const resizeExternalOriginRef = useRef<ExternalFocusOrigin | null>(null);
  const visibilityTrackerRef = useRef<FocusVisibilityTracker | null>(null);

  useEffect(() => {
    const tracker = observeFocusVisibility(inspectorHost, {
      isPaused: () => transitionRef.current !== null,
    });
    visibilityTrackerRef.current = tracker;
    return () => {
      tracker.disconnect();
      if (visibilityTrackerRef.current === tracker) {
        visibilityTrackerRef.current = null;
      }
    };
  }, [inspectorHost]);

  const isDocked = useDockedViewport((nextDocked, committedDocked) => {
    if (!anyOpen || nextDocked === committedDocked) {
      transitionRef.current = null;
      if (nextDocked) setSheetDeferred(false);
      return;
    }

    if (!nextDocked) {
      // Narrowing from dock to sheet: if a foreground modal (Search, Help,
      // Rename & notes, Add shift, confirmation, etc.) is already open, defer
      // mounting the sheet modal so it never covers or steals focus from it,
      // while keeping the inspector portal and its scroll state alive.
      if (hasOpenModal(sheetModalRef.current)) {
        if (inspectorHost.isConnected) {
          deferredScrollsRef.current = captureScrolls(inspectorHost);
        }
        resizeExternalOriginRef.current = null;
        transitionRef.current = null;
        setSheetDeferred(true);
        return;
      }

      if (!inspectorHost.isConnected) {
        transitionRef.current = null;
        return;
      }
      resizeExternalOriginRef.current = captureExternalOrigin(inspectorHost);
      if (
        transitionRef.current === null ||
        transitionRef.current.targetDocked !== nextDocked
      ) {
        const id = ++transitionSeqRef.current;
        transitionRef.current = {
          id,
          targetDocked: nextDocked,
          snapshot: captureSnapshot(
            inspectorHost,
            visibilityTrackerRef.current,
            null,
          ),
        };
      }
      return;
    }

    // Widening from sheet (or deferred sheet) back to dock.
    setSheetDeferred(false);
    if (!inspectorHost.isConnected) {
      // Reattaching from deferred state: keep saved scrolls for attachDockSlot
      // and leave foreground modal focus untouched.
      resizeExternalOriginRef.current = null;
      transitionRef.current = null;
      return;
    }
    const externalOrigin = resizeExternalOriginRef.current;
    resizeExternalOriginRef.current = null;
    if (
      transitionRef.current === null ||
      transitionRef.current.targetDocked !== nextDocked
    ) {
      const id = ++transitionSeqRef.current;
      transitionRef.current = {
        id,
        targetDocked: nextDocked,
        snapshot: captureSnapshot(
          inspectorHost,
          visibilityTrackerRef.current,
          externalOrigin,
        ),
      };
    }
  });

  const effectiveDeferred = sheetDeferred && !isDocked && anyOpen;
  if (sheetDeferred && (isDocked || !anyOpen)) {
    setSheetDeferred(false);
  }
  const dockedOpen = isDocked && anyOpen;
  const sheetOpen = !isDocked && anyOpen && !effectiveDeferred;
  const inspector = useRef<HTMLElement>(inspectorHost);
  const issuesButton = useRef<HTMLButtonElement>(null);

  // Re-evaluate deferred sheet presentation once foreground modals settle/close,
  // and retire any remembered resize external origin if another modal opens.
  const handleModalStackChange = useEffectEvent(() => {
    const otherModalOpen = hasOpenModal(sheetModalRef.current);
    if (otherModalOpen) {
      resizeExternalOriginRef.current = null;
      return;
    }
    if (sheetDeferred) {
      setSheetDeferred(false);
    }
  });
  useEffect(() => subscribeOpenModals(() => handleModalStackChange()), []);

  // Clear stale deferred scroll snapshots and temporary resize external focus
  // when the inspector closes or switches tabs/shifts/returns.
  const prevContextKeyRef = useRef(activeContextKey);
  useEffect(() => {
    if (!anyOpen) {
      deferredScrollsRef.current = null;
      resizeExternalOriginRef.current = null;
      prevContextKeyRef.current = activeContextKey;
      return;
    }
    if (prevContextKeyRef.current !== activeContextKey) {
      prevContextKeyRef.current = activeContextKey;
      resizeExternalOriginRef.current = null;
    }
  }, [anyOpen, activeContextKey]);

  useEffect(() => {
    if (issuesFocus !== null) {
      resizeExternalOriginRef.current = null;
    }
  }, [issuesFocus]);

  // Any deliberate interaction inside the temporary sheet retires the
  // pre-resize external board focus target.
  useEffect(() => {
    if (!sheetOpen) return;
    const retireExternalOrigin = () => {
      if (transitionRef.current !== null) return;
      resizeExternalOriginRef.current = null;
    };
    const onSheetKeyDown = (event: KeyboardEvent) => {
      if (transitionRef.current !== null) return;
      if (
        event.key === "Shift" ||
        event.key === "Control" ||
        event.key === "Alt" ||
        event.key === "Meta"
      ) {
        return;
      }
      resizeExternalOriginRef.current = null;
    };
    inspectorHost.addEventListener("focusin", retireExternalOrigin, true);
    inspectorHost.addEventListener("pointerdown", retireExternalOrigin, true);
    const modal = sheetModalRef.current;
    modal?.addEventListener("pointerdown", retireExternalOrigin, true);
    modal?.addEventListener("keydown", onSheetKeyDown, true);
    return () => {
      inspectorHost.removeEventListener("focusin", retireExternalOrigin, true);
      inspectorHost.removeEventListener(
        "pointerdown",
        retireExternalOrigin,
        true,
      );
      modal?.removeEventListener("pointerdown", retireExternalOrigin, true);
      modal?.removeEventListener("keydown", onSheetKeyDown, true);
    };
  }, [sheetOpen, inspectorHost]);

  const attachInspectorHost = useCallback(
    (slot: HTMLElement | null) => {
      if (slot) {
        sheetModalRef.current = slot.closest("dialog");
        if (inspectorHost.parentElement !== slot) {
          slot.appendChild(inspectorHost);
          restoreScrollEntries(
            transitionRef.current?.snapshot.scrolls ??
              deferredScrollsRef.current,
          );
        }
      } else {
        sheetModalRef.current = null;
        if (inspectorHost.parentElement) {
          inspectorHost.remove();
        }
      }
    },
    [inspectorHost],
  );

  // Called by `<ModalDialog onOpen={onSheetOpened}>` right after `showModal()`
  // on both initial mount and React StrictMode's development effect replay.
  // Keeps `transitionRef` (and any deferred scrolls) alive across synchronous
  // StrictMode replay and lets a post-commit microtask retire them cleanly.
  const onSheetOpened = useCallback(
    (modal: HTMLDialogElement): boolean => {
      sheetModalRef.current = modal;
      const pending = transitionRef.current;
      if (pending && !pending.targetDocked && inspectorHost.isConnected) {
        return applyLayoutSnapshot(
          pending.snapshot,
          inspectorHost,
          false,
          modal,
          visibilityTrackerRef.current,
        );
      }
      const savedScrolls = deferredScrollsRef.current;
      if (savedScrolls && inspectorHost.isConnected) {
        restoreScrollEntries(savedScrolls);
        queueMicrotask(() => {
          if (deferredScrollsRef.current === savedScrolls) {
            deferredScrollsRef.current = null;
          }
        });
      }
      return false;
    },
    [inspectorHost],
  );

  // Restore scroll, live focused element, and textarea/input caret when moving
  // back to the docked inspector, and retire any pending transition snapshot
  // on a microtask once React's synchronous commit + StrictMode replay finish.
  const finishLayoutTransition = useEffectEvent(() => {
    if (dockedOpen && deferredScrollsRef.current && inspectorHost.isConnected) {
      const savedScrolls = deferredScrollsRef.current;
      restoreScrollEntries(savedScrolls);
      queueMicrotask(() => {
        if (deferredScrollsRef.current === savedScrolls) {
          deferredScrollsRef.current = null;
        }
      });
    }
    const pending = transitionRef.current;
    if (!pending) return;
    if (!anyOpen || !inspectorHost.isConnected) {
      transitionRef.current = null;
      return;
    }
    if (pending.targetDocked !== isDocked) return;
    if (isDocked) {
      applyLayoutSnapshot(
        pending.snapshot,
        inspectorHost,
        true,
        null,
        visibilityTrackerRef.current,
      );
    }
    const { id } = pending;
    queueMicrotask(() => {
      if (transitionRef.current?.id === id) {
        transitionRef.current = null;
      }
    });
  });
  useEffect(() => {
    finishLayoutTransition();
  }, [isDocked, anyOpen, dockedOpen]);

  useEffect(() => {
    if (!shiftOpen || !candidateId || !returnTo?.startsWith("minimum:")) return;
    if (!inspectorHost.isConnected || hasOpenModal(sheetModalRef.current)) {
      return;
    }
    const toggle = inspectorHost.querySelector<HTMLButtonElement>(
      ".as-row.is-on .as-pick",
    );
    if (!toggle) return;
    toggle.focus({ preventScroll: true });
    revealWithinScroller(toggle, inspectorHost);
  }, [shiftOpen, candidateId, returnTo, inspectorHost]);

  const shouldSkipAutoFocus = useEffectEvent(() => skipIssuesAutoFocus);
  const consumeIssuesFocus = useEffectEvent((id: number) =>
    onConsumeIssuesFocus(id),
  );
  useEffect(() => {
    if (!issuesOpen || shouldSkipAutoFocus()) return;
    if (transitionRef.current !== null) return;
    const root = inspectorHost;
    if (!root.isConnected || hasOpenModal(sheetModalRef.current)) return;

    if (!issuesFocus) {
      const active = document.activeElement;
      const inTablist =
        active instanceof Element &&
        active.closest('[role="tablist"]') !== null;
      const inInspector = active instanceof Element && root.contains(active);
      const inTemporarySheetDialog =
        active instanceof HTMLDialogElement &&
        active === sheetModalRef.current &&
        resizeExternalOriginRef.current !== null;
      const settled =
        (isDocked && active !== null && active !== document.body) ||
        inInspector ||
        inTemporarySheetDialog;
      if (settled || inTablist) return;
      root.querySelector<HTMLElement>("#issues-title")?.focus({
        preventScroll: true,
      });
      return;
    }

    // Hold return resolution while validation is still running so a refreshed
    // finding can mount before falling back to the panel heading.
    if (issuesStatus === "checking") {
      const active = document.activeElement;
      if (canTakeReturnFocus(active, root) && active?.id !== "issues-title") {
        root.querySelector<HTMLElement>("#issues-title")?.focus({
          preventScroll: true,
        });
      }
      return;
    }

    // Delayed shortfall matches resolve and consume their own return request
    // once `get_shortfall_matches` settles whenever Shortfalls is mounted.
    if (
      issuesFocus.target.startsWith("minimum:") &&
      root.querySelector("[data-shortfalls-root]") !== null
    ) {
      const active = document.activeElement;
      if (canTakeReturnFocus(active, root) && active?.id !== "issues-title") {
        root.querySelector<HTMLElement>("#issues-title")?.focus({
          preventScroll: true,
        });
      }
      return;
    }

    const target = root.querySelector<HTMLElement>(
      `[data-finding-id="${CSS.escape(issuesFocus.target)}"]`,
    );
    const active = document.activeElement;
    if (active === target || canTakeReturnFocus(active, root)) {
      const landing =
        target ?? root.querySelector<HTMLElement>("#issues-title");
      if (landing) {
        if (document.activeElement !== landing) {
          landing.focus({ preventScroll: true });
        }
        revealWithinScroller(landing, root);
      }
    }
    consumeIssuesFocus(issuesFocus.id);
  }, [
    isDocked,
    issuesOpen,
    sheetOpen,
    issuesFocus,
    issuesStatus,
    openCauseId,
    inspectorHost,
  ]);

  useEffect(() => {
    if (!dockedOpen) return;
    emitAppEvent("dock-state", true);
    return () => emitAppEvent("dock-state", false);
  }, [dockedOpen]);

  return {
    isDocked,
    dockedOpen,
    sheetOpen,
    anyInspectorOpen: anyOpen,
    inspector,
    issuesButton,
    attachInspectorHost,
    onSheetOpened,
  };
}
