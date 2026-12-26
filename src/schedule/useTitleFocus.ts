import { useCallback, useRef } from "react";

/** Moves fallback focus onto the visible schedule picker inside the header (or
 * `#page-title` when the heading itself is visible) without scrolling the page. */
export function focusWorkspaceHeader(node: HTMLHeadingElement | null) {
  if (!node) return;
  const picker = node
    .closest("header")
    ?.querySelector<HTMLElement>(".ws-top-picker:not(:disabled)");
  if (picker && picker.checkVisibility({ visibilityProperty: true })) {
    picker.focus({ preventScroll: true });
    return;
  }
  node.focus({ preventScroll: true });
}

/** The schedule's title, for moving focus to. The top row is built again once
 * the schedule has loaded. Focus that was in the old row would fall back to
 * the page, so the visible picker or title takes it. */
export function useTitleFocus() {
  const title = useRef<HTMLHeadingElement>(null);
  const hadFocus = useRef(false);
  const titleRef = useCallback((node: HTMLHeadingElement) => {
    title.current = node;
    if (hadFocus.current && document.activeElement === document.body)
      focusWorkspaceHeader(node);
    hadFocus.current = false;
    return () => {
      const row = node.closest("header") ?? node;
      hadFocus.current = row.contains(document.activeElement);
      title.current = null;
    };
  }, []);
  return { title, titleRef };
}
