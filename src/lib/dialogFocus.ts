import type { KeyboardEvent } from "react";

export function hasPrimaryModifier(
  event: Pick<globalThis.KeyboardEvent, "ctrlKey" | "metaKey" | "altKey">,
) {
  return (event.ctrlKey || event.metaKey) && !event.altKey;
}

export function isSaveShortcut(event: globalThis.KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    hasPrimaryModifier(event) &&
    !event.shiftKey &&
    event.key.toLowerCase() === "s"
  );
}

export function isShortcutsKey(event: globalThis.KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.key === "?" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

/** Let one press dismiss one layer. Holding Escape must not trigger the
 * browser's own search clear after a tooltip consumed the first press. */
export function firstEscape(event: globalThis.KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
    return false;
  if (!event.repeat) return true;
  event.preventDefault();
  return false;
}

// Elements Tab can stop on in these dialogs. A summary is a stop only as its
// details' toggle, which `tabIndex` reports.
const CANDIDATES =
  "a[href], button, input, select, textarea, summary, [tabindex]";

/** Whether Tab can stop on `control`, as the browser decides it. */
function tabbable(control: HTMLElement, dialog: HTMLElement) {
  if (
    control.tabIndex < 0 ||
    // Also true for every control in a disabled fieldset.
    control.matches(":disabled") ||
    control.closest("[inert]") !== null ||
    // Hidden, or inside a closed details.
    !control.checkVisibility({ visibilityProperty: true })
  )
    return false;
  // A radio group with a checked button is one stop, at that button.
  return !(
    control instanceof HTMLInputElement &&
    control.type === "radio" &&
    !control.checked &&
    control.name &&
    dialog.querySelector(
      `input[type="radio"][name="${CSS.escape(control.name)}"]:checked`,
    )
  );
}

/**
 * Keep keyboard navigation inside a modal `<dialog>`, including WebView focus
 * boundaries: Tab past the last stop wraps to the first, and Shift+Tab before
 * the first wraps to the last. Elsewhere the browser moves focus itself.
 */
export function trapDialogFocusIn(
  event: Pick<
    KeyboardEvent<HTMLElement>,
    "key" | "shiftKey" | "defaultPrevented" | "preventDefault"
  >,
  dialog: HTMLDialogElement,
) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const active = document.activeElement ?? dialog;
  if (active.closest("dialog") !== dialog) return;
  const controls = [...dialog.querySelectorAll<HTMLElement>(CANDIDATES)];
  if (event.shiftKey) controls.reverse();
  const direction = event.shiftKey
    ? Node.DOCUMENT_POSITION_PRECEDING
    : Node.DOCUMENT_POSITION_FOLLOWING;
  if (
    controls.some(
      // Visibility checks can require layout. Stop at the first usable
      // control in the direction of travel, even on long review lists.
      (control) =>
        active.compareDocumentPosition(control) & direction &&
        tabbable(control, dialog),
    )
  )
    return;
  event.preventDefault();
  const target = controls.find((control) => tabbable(control, dialog));
  if (target) target.focus();
  else dialog.focus();
}

export function trapDialogFocus(event: KeyboardEvent<HTMLDialogElement>) {
  trapDialogFocusIn(event, event.currentTarget);
}

// An empty contenteditable and "plaintext-only" are editable too.
const FIELDS =
  "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/** Whether a key press belongs to a form field, so a one-key shortcut inside
 * a dialog should leave it alone. */
export function isFieldTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(FIELDS) !== null;
}

/** Page shortcuts leave form fields, dialogs and open popovers alone. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return (
    isFieldTarget(target) ||
    (target instanceof Element &&
      target.closest("dialog[open], :popover-open") !== null)
  );
}
