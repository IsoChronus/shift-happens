import { useLayoutEffect, type RefObject } from "react";
import type { BoardView } from "./useBoardPreferences";

const SCROLL_CONTAINER_SELECTOR =
  ".sb-wrap, .hw-scroll, .handoff-scroll, .fairness-table-wrap";

/**
 * Persistent bottom-overlay measurement owner across every schedule view
 * (Staff, Positions, Handoff week/day, and Fairness).
 *
 * Writes:
 * - `--type-it-h` onto `.page-workspace` whenever `.type-it` is mounted so
 *   `.ws-result-bar` clears the real composer height across view switches.
 * - `--sb-overlay-h` onto the active view's scroll container (`.sb-wrap`,
 *   `.hw-scroll`, `.handoff-scroll`, or `.fairness-table-wrap`) based on the
 *   union vertical intrusion of active persistent bottom overlays
 *   (`.board-floating-dock:is(.is-batch, .is-swap)`, `.type-it`, and
 *   `.ws-result-bar:not(.in-sheet)`), excluding transient drag-hover docks.
 *
 * Updates CSS custom properties directly on DOM nodes to avoid React re-renders
 * and ResizeObserver feedback loops.
 */
export function useOverlayClearance(
  boardRef: RefObject<HTMLDivElement | null>,
  view: BoardView,
  dayOpen: boolean,
) {
  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const workspace = board.closest(".page-workspace");
    const workspaceEl = workspace instanceof HTMLElement ? workspace : null;
    const outer = board.closest(".main-content");
    const outerScrollEl = outer instanceof HTMLElement ? outer : null;

    let currentTypeItH = -1;
    let currentDockH = -1;
    let currentOuterOverlayH = -1;
    let overlayRo: ResizeObserver | null = null;
    let scrollRo: ResizeObserver | null = null;
    let observedOverlays: Element[] = [];
    let observedScrolls: HTMLElement[] = [];
    let observedFooter: Element | null = null;
    const clearanceByScroll = new Map<HTMLElement, number>();
    const childObservers: MutationObserver[] = [];

    const findOverlays = (): Element[] => {
      const found: Element[] = [];
      const dock = board.querySelector(
        ".board-floating-dock:is(.is-batch, .is-swap)",
      );
      if (dock) found.push(dock);
      const typeIt = workspaceEl?.querySelector(".type-it");
      if (typeIt) found.push(typeIt);
      const resultBar = workspaceEl?.querySelector(
        ".ws-result-bar:not(.in-sheet)",
      );
      if (resultBar) found.push(resultBar);
      return found;
    };

    const findScrolls = (): HTMLElement[] => [
      ...board.querySelectorAll<HTMLElement>(SCROLL_CONTAINER_SELECTOR),
    ];

    const clearScroll = (el: HTMLElement) => {
      clearanceByScroll.delete(el);
      el.style.removeProperty("--sb-overlay-h");
    };

    const syncClearance = () => {
      const overlays = findOverlays();
      const typeIt = workspaceEl?.querySelector(".type-it");
      const nextTypeItH = typeIt
        ? Math.ceil(typeIt.getBoundingClientRect().height)
        : 0;
      if (workspaceEl && nextTypeItH !== currentTypeItH) {
        currentTypeItH = nextTypeItH;
        if (nextTypeItH > 0)
          workspaceEl.style.setProperty("--type-it-h", `${nextTypeItH}px`);
        else workspaceEl.style.removeProperty("--type-it-h");
      }

      const dock = board.querySelector(
        ".board-floating-dock:is(.is-batch, .is-swap)",
      );
      const nextDockH = dock
        ? Math.ceil(dock.getBoundingClientRect().height)
        : 0;
      if (workspaceEl && nextDockH !== currentDockH) {
        currentDockH = nextDockH;
        if (nextDockH > 0)
          workspaceEl.style.setProperty("--board-dock-h", `${nextDockH}px`);
        else workspaceEl.style.removeProperty("--board-dock-h");
      }

      const overlayRects: DOMRect[] = [];
      for (const el of overlays) {
        const rect = el.getBoundingClientRect();
        if (rect.height > 0 && rect.width > 0) overlayRects.push(rect);
      }

      const outerRect = outerScrollEl?.getBoundingClientRect() ?? null;
      const outerCanScrollDown = outerScrollEl
        ? Math.max(
            0,
            outerScrollEl.scrollHeight -
              outerScrollEl.clientHeight -
              outerScrollEl.scrollTop,
          )
        : 0;
      const viewportBottom =
        outerRect && outerScrollEl
          ? Math.min(
              outerRect.top +
                outerScrollEl.clientTop +
                outerScrollEl.clientHeight,
              window.innerHeight,
            )
          : window.innerHeight;
      const viewportTop =
        outerRect && outerScrollEl
          ? Math.max(outerRect.top + outerScrollEl.clientTop, 0)
          : 0;

      // Lift bottom controls rendered outside the scroller (.board-filter-empty,
      // .sb-legend, .handoff-active-ribbon) clear of viewport-fixed / board-anchored
      // bottom overlays without creating an anchor-position feedback loop with
      // grid-anchored .ws-result-bar when Quick Edit is closed.
      const hasOuterFooter = Boolean(
        board.querySelector(
          ":scope > .board-filter-empty, :scope > .sb-legend, .handoff-main > .handoff-active-ribbon",
        ),
      );
      let nextOuterOverlayH = 0;
      if (hasOuterFooter) {
        const boardRect = board.getBoundingClientRect();
        const boardVisibleTop = Math.max(boardRect.top, viewportTop);
        const boardVisibleBottom = Math.min(boardRect.bottom, viewportBottom);
        if (boardVisibleBottom > boardVisibleTop) {
          const outerOverlays: Element[] = [];
          if (dock) outerOverlays.push(dock);
          if (typeIt) {
            outerOverlays.push(typeIt);
            const resultBar = workspaceEl?.querySelector(
              ".ws-result-bar:not(.in-sheet)",
            );
            if (resultBar) outerOverlays.push(resultBar);
          }
          let maxOuterOverlap = 0;
          for (const el of outerOverlays) {
            const rect = el.getBoundingClientRect();
            if (
              rect.height <= 0 ||
              rect.width <= 0 ||
              rect.right <= boardRect.left ||
              rect.left >= boardRect.right ||
              rect.bottom <= boardVisibleTop ||
              rect.top >= boardVisibleBottom
            )
              continue;
            const overlap = boardVisibleBottom - rect.top;
            if (overlap > maxOuterOverlap) maxOuterOverlap = overlap;
          }
          if (maxOuterOverlap > 0) {
            const maxLift = Math.max(0, Math.floor(boardRect.height - 120));
            nextOuterOverlayH = Math.min(
              maxLift,
              Math.ceil(maxOuterOverlap) + 8,
            );
          }
        }
      }
      if (nextOuterOverlayH !== currentOuterOverlayH) {
        currentOuterOverlayH = nextOuterOverlayH;
        if (nextOuterOverlayH > 0)
          board.style.setProperty(
            "--sb-outer-overlay-h",
            `${nextOuterOverlayH}px`,
          );
        else board.style.removeProperty("--sb-outer-overlay-h");
      }

      for (const scrollEl of observedScrolls) {
        const scrollRect = scrollEl.getBoundingClientRect();
        if (scrollRect.height <= 0 || scrollRect.width <= 0) {
          if (clearanceByScroll.get(scrollEl) !== 0) {
            clearanceByScroll.set(scrollEl, 0);
            scrollEl.style.removeProperty("--sb-overlay-h");
          }
          continue;
        }
        const scrollElBottom =
          scrollRect.top + scrollEl.clientTop + scrollEl.clientHeight;
        const scrollportTop = Math.max(
          scrollRect.top + scrollEl.clientTop,
          viewportTop,
        );
        const scrollportBottom = Math.min(scrollElBottom, viewportBottom);
        if (scrollportBottom <= scrollportTop) {
          if (clearanceByScroll.get(scrollEl) !== 0) {
            clearanceByScroll.set(scrollEl, 0);
            scrollEl.style.removeProperty("--sb-overlay-h");
          }
          continue;
        }
        // Only add below-viewport extension that outer scrolling cannot bring into view.
        const offscreenBelow = Math.max(0, scrollElBottom - scrollportBottom);
        const unreachableBelow = Math.max(
          0,
          offscreenBelow - outerCanScrollDown,
        );
        let maxOverlap = 0;
        for (const rect of overlayRects) {
          if (
            rect.right <= scrollRect.left ||
            rect.left >= scrollRect.right ||
            rect.bottom <= scrollportTop ||
            rect.top >= scrollportBottom
          )
            continue;
          const overlap = scrollportBottom - rect.top + unreachableBelow;
          if (overlap > maxOverlap) maxOverlap = overlap;
        }
        const next = maxOverlap > 0 ? Math.ceil(maxOverlap) + 8 : 0;
        if (clearanceByScroll.get(scrollEl) === next) continue;
        clearanceByScroll.set(scrollEl, next);
        if (next > 0) scrollEl.style.setProperty("--sb-overlay-h", `${next}px`);
        else scrollEl.style.removeProperty("--sb-overlay-h");
      }
    };

    const disconnectChildObservers = () => {
      for (const mo of childObservers) mo.disconnect();
      childObservers.length = 0;
    };

    const watchChildren = (
      el: Element | null | undefined,
      options: MutationObserverInit = { childList: true },
    ) => {
      if (!el) return;
      const mo = new MutationObserver(rebind);
      mo.observe(el, options);
      childObservers.push(mo);
    };

    const rebind = () => {
      const nextOverlays = findOverlays();
      const overlaysChanged =
        nextOverlays.length !== observedOverlays.length ||
        nextOverlays.some((el, i) => el !== observedOverlays[i]);
      if (overlaysChanged) {
        overlayRo?.disconnect();
        observedOverlays = nextOverlays;
        if (observedOverlays.length > 0) {
          overlayRo = new ResizeObserver(syncClearance);
          for (const el of observedOverlays) overlayRo.observe(el);
        } else {
          overlayRo = null;
        }
      }

      const nextScrolls = findScrolls();
      const nextFooter = board.querySelector(".sb-table > tfoot");
      const scrollsChanged =
        nextScrolls.length !== observedScrolls.length ||
        nextScrolls.some((el, i) => el !== observedScrolls[i]) ||
        nextFooter !== observedFooter;
      if (scrollsChanged) {
        for (const prev of observedScrolls) {
          if (!nextScrolls.includes(prev)) clearScroll(prev);
        }
        scrollRo?.disconnect();
        observedScrolls = nextScrolls;
        observedFooter = nextFooter;
        if (observedScrolls.length > 0 || observedFooter) {
          scrollRo = new ResizeObserver(syncClearance);
          for (const el of observedScrolls) scrollRo.observe(el);
          if (observedFooter) scrollRo.observe(observedFooter);
        } else {
          scrollRo = null;
        }
      }

      disconnectChildObservers();
      watchChildren(workspaceEl?.querySelector(".ws-tool-bar"));
      watchChildren(workspaceEl?.querySelector(".type-it"));
      // BoardDock reuses a single <div> when switching between drag-hover and
      // is-batch / is-swap, mutating className in place without childList diffs.
      watchChildren(board.querySelector(".board-floating-dock-anchor"), {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class"],
      });
      watchChildren(board.querySelector(".sb-table"));
      watchChildren(board.querySelector(".handoff-shell"));
      watchChildren(board.querySelector(".handoff-unified"));
      watchChildren(board.querySelector(".handoff-main"));
      watchChildren(board.querySelector(".handoff-weeks"));
      watchChildren(board.querySelector(".fairness-view"));

      syncClearance();
    };

    rebind();
    const boardMo = new MutationObserver(rebind);
    boardMo.observe(board, { childList: true });
    let wsMo: MutationObserver | null = null;
    if (workspaceEl) {
      wsMo = new MutationObserver(rebind);
      wsMo.observe(workspaceEl, { childList: true });
    }
    window.addEventListener("resize", syncClearance);
    window.addEventListener("scroll", syncClearance, { passive: true });
    outerScrollEl?.addEventListener("scroll", syncClearance, { passive: true });

    return () => {
      overlayRo?.disconnect();
      scrollRo?.disconnect();
      boardMo.disconnect();
      wsMo?.disconnect();
      disconnectChildObservers();
      window.removeEventListener("resize", syncClearance);
      window.removeEventListener("scroll", syncClearance);
      outerScrollEl?.removeEventListener("scroll", syncClearance);
      for (const el of observedScrolls)
        el.style.removeProperty("--sb-overlay-h");
      clearanceByScroll.clear();
      board.style.removeProperty("--sb-outer-overlay-h");
      workspaceEl?.style.removeProperty("--type-it-h");
      workspaceEl?.style.removeProperty("--board-dock-h");
    };
  }, [boardRef, view, dayOpen]);
}
