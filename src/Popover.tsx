import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { MenuChevron } from "./components/icons";

export { MenuChevron };

const VIEWPORT_MARGIN = 8;
const PANEL_GAP = 6;

/**
 * A button that shows a small panel of choices in the top layer. It uses the
 * native `popover` attribute, so Escape and a click outside close it.
 *
 * Choosing an enabled link or button in the panel closes it before the choice's
 * own click handler runs: focus moves to the trigger first, so a dialog opened
 * by the choice restores focus to the trigger rather than to a hidden item.
 */
export function Popover({
  label,
  ariaLabel,
  title,
  className = "btn",
  disabled = false,
  align = "right",
  side = "bottom",
  panelLabel,
  panelRole = "menu",
  panelClassName,
  triggerRef,
  onOpenChange,
  children,
}: {
  label: ReactNode;
  ariaLabel?: string | undefined;
  title?: string | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
  /** Which edge of the trigger the panel aligns to when `side="bottom"`. */
  align?: "left" | "right" | undefined;
  /** `"bottom"` opens below/above the trigger; `"right"` flies out beside a left rail. */
  side?: "bottom" | "right" | undefined;
  /** Names the panel for assistive technology. */
  panelLabel: string;
  /** `"menu"` for action lists, `"dialog"` for rich interactive panels, `"group"` for static legends. */
  panelRole?: "menu" | "dialog" | "group" | undefined;
  panelClassName?: string | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const openedByPointer = useRef(false);
  const [expanded, setExpanded] = useState(false);

  const place = useCallback(() => {
    const anchor = button.current?.getBoundingClientRect();
    const element = panel.current;
    if (!anchor || !element) return;

    // Clear previous cap before measuring intrinsic height.
    element.style.maxHeight = "";
    const box = element.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const effectiveSide =
      side === "right" && viewportW <= 560 ? "bottom" : side;

    if (effectiveSide === "right") {
      const preferredLeft = Math.round(anchor.right + PANEL_GAP);
      const maxLeft = Math.max(
        VIEWPORT_MARGIN,
        Math.round(viewportW - box.width - VIEWPORT_MARGIN),
      );
      const left = Math.min(preferredLeft, maxLeft);
      const maxHeight = Math.max(120, viewportH - VIEWPORT_MARGIN * 2);
      const clampedHeight = Math.min(box.height, maxHeight);
      let top = Math.round(anchor.top);
      if (top + clampedHeight > viewportH - VIEWPORT_MARGIN) {
        top = Math.round(anchor.bottom - clampedHeight);
      }
      top = Math.max(
        VIEWPORT_MARGIN,
        Math.min(top, viewportH - VIEWPORT_MARGIN - clampedHeight),
      );
      element.style.left = `${left}px`;
      element.style.right = "auto";
      element.style.top = `${Math.floor(top)}px`;
      element.style.maxHeight = `${Math.floor(maxHeight)}px`;
      return;
    }

    const spaceBelow = Math.max(
      0,
      viewportH - anchor.bottom - PANEL_GAP - VIEWPORT_MARGIN,
    );
    const spaceAbove = Math.max(0, anchor.top - PANEL_GAP - VIEWPORT_MARGIN);

    const openAbove = box.height > spaceBelow && spaceAbove > spaceBelow;
    const availableHeight = Math.max(120, openAbove ? spaceAbove : spaceBelow);
    const clampedHeight = Math.min(box.height, availableHeight);

    const top = openAbove
      ? Math.max(VIEWPORT_MARGIN, anchor.top - clampedHeight - PANEL_GAP)
      : Math.min(
          viewportH - VIEWPORT_MARGIN - clampedHeight,
          anchor.bottom + PANEL_GAP,
        );

    element.style.top = `${Math.floor(top)}px`;
    element.style.maxHeight = `${Math.floor(availableHeight)}px`;

    if (align === "left") {
      const preferredLeft = Math.max(VIEWPORT_MARGIN, Math.round(anchor.left));
      const maxLeft = Math.max(
        VIEWPORT_MARGIN,
        Math.round(viewportW - box.width - VIEWPORT_MARGIN),
      );
      element.style.left = `${Math.min(preferredLeft, maxLeft)}px`;
      element.style.right = "auto";
    } else {
      const right = Math.max(
        VIEWPORT_MARGIN,
        Math.round(viewportW - anchor.right),
      );
      const alignLeft = viewportW - right - box.width < VIEWPORT_MARGIN;
      element.style.left = alignLeft ? `${VIEWPORT_MARGIN}px` : "auto";
      element.style.right = alignLeft ? "auto" : `${right}px`;
    }
  }, [align, side]);

  function close(restoreFocus = true) {
    if (restoreFocus) button.current?.focus({ preventScroll: true });
    if (panel.current?.matches(":popover-open")) panel.current.hidePopover();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return;
    const target = event.target as HTMLElement | null;
    const isTextInput =
      target instanceof HTMLInputElement &&
      target.type !== "checkbox" &&
      target.type !== "radio";
    if (isTextInput && (event.key === "Home" || event.key === "End")) return;
    const items = Array.from(
      panel.current?.querySelectorAll<HTMLElement>(
        '.menu-item:not(:disabled):not([aria-disabled="true"]), [data-menu-item]:not(:disabled):not([aria-disabled="true"]), [role="menuitem"]:not(:disabled):not([aria-disabled="true"])',
      ) ?? [],
    );
    if (items.length === 0) return;
    const idx = target ? items.indexOf(target) : -1;
    if (isTextInput && event.key === "ArrowDown") {
      event.preventDefault();
      items[0]?.focus();
      return;
    }
    const onPanel = target === panel.current;
    if (isTextInput || (idx < 0 && !onPanel)) return;
    event.preventDefault();
    if (event.key === "Home") items[0]?.focus();
    else if (event.key === "End" || (onPanel && event.key === "ArrowUp"))
      items.at(-1)?.focus();
    else if (event.key === "ArrowDown")
      items[(idx + 1) % items.length]?.focus();
    else if (idx === 0) {
      // Return to an embedded filter input (e.g. PlanPicker) when stepping up past the first item.
      const searchInput = panel.current?.querySelector<HTMLInputElement>(
        'input:not(:disabled):not([type="checkbox"]):not([type="radio"]):not([type="hidden"])',
      );
      if (searchInput) searchInput.focus();
      else items.at(-1)?.focus();
    } else {
      items[(idx - 1 + items.length) % items.length]?.focus();
    }
  }

  useEffect(() => {
    if (!expanded) return;
    const anchor = button.current;
    const menu = panel.current;
    if (!anchor || !menu) return;
    let frame = 0;
    function reposition() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!panel.current?.matches(":popover-open")) return;
        place();
      });
    }
    const resize = new ResizeObserver(reposition);
    resize.observe(menu);
    resize.observe(anchor);
    window.addEventListener("resize", reposition);
    function onScroll(event: Event) {
      if (event.target instanceof Node && event.target.contains(anchor))
        reposition();
    }
    window.addEventListener("scroll", onScroll, true);
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting && menu.matches(":popover-open"))
        menu.hidePopover();
    });
    visibility.observe(anchor);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", onScroll, true);
      visibility.disconnect();
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [expanded, place]);

  const hasPopup =
    panelRole === "menu"
      ? "menu"
      : panelRole === "dialog"
        ? "dialog"
        : undefined;

  return (
    <>
      <button
        ref={(el) => {
          button.current = el;
          if (triggerRef) triggerRef.current = el;
        }}
        type="button"
        className={className}
        disabled={disabled}
        aria-label={ariaLabel}
        title={title}
        aria-haspopup={hasPopup}
        aria-expanded={expanded}
        aria-controls={id}
        popoverTarget={id}
        onClick={(event) => {
          openedByPointer.current = event.detail > 0;
        }}
      >
        {label}
      </button>
      <div
        ref={panel}
        id={id}
        tabIndex={-1}
        popover="auto"
        role={panelRole}
        aria-label={panelLabel}
        className={panelClassName ? `popover ${panelClassName}` : "popover"}
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (
            next &&
            panel.current?.matches(":popover-open") &&
            !panel.current.contains(next) &&
            next !== button.current
          ) {
            close(false);
          }
        }}
        onClickCapture={(event) => {
          const item =
            event.target instanceof Element
              ? event.target.closest("a[href], button")
              : null;
          if (
            !item ||
            !panel.current?.contains(item) ||
            item.closest("[data-popover-keep-open]")
          )
            return;
          if (
            item.matches(":disabled") ||
            item.getAttribute("aria-disabled") === "true"
          ) {
            return;
          }
          close(true);
        }}
        onToggle={(event) => {
          const open = event.newState === "open";
          setExpanded(open);
          onOpenChange?.(open);
          if (open) {
            place();
            if (openedByPointer.current) {
              panel.current?.focus({ preventScroll: true });
            } else {
              panel.current
                ?.querySelector<HTMLElement>(
                  'a[href], button:enabled:not([aria-disabled="true"]), input:enabled:not([type=hidden]), select:enabled, textarea:enabled, summary',
                )
                ?.focus();
            }
          } else if (
            !document.activeElement ||
            document.activeElement === document.body ||
            panel.current?.contains(document.activeElement)
          ) {
            button.current?.focus({ preventScroll: true });
          }
        }}
      >
        {children}
      </div>
    </>
  );
}
