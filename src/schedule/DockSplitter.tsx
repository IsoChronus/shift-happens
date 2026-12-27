import { useLayoutEffect, useState, type RefObject } from "react";
import { usePointerDrag } from "../hooks/usePointerDrag";
import { useRailMode } from "../lib/layout";
import { rememberInspectorWidth } from "../lib/theme";

const FALLBACK_MIN = 280;
const FALLBACK_MAX = 560;

interface DockMetrics {
  min: number;
  max: number;
  measured: number;
}

const DEFAULT_METRICS: DockMetrics = {
  min: FALLBACK_MIN,
  max: FALLBACK_MAX,
  measured: 360,
};

function measurePanel(panel: HTMLElement | null): DockMetrics | null {
  if (!panel) return null;
  const style = getComputedStyle(panel);
  const parsedMin = parseFloat(style.minWidth);
  const parsedMax = parseFloat(style.maxWidth);
  const min =
    Number.isFinite(parsedMin) && parsedMin > 0
      ? Math.ceil(parsedMin)
      : FALLBACK_MIN;
  const rawMax =
    Number.isFinite(parsedMax) && parsedMax >= min
      ? Math.floor(parsedMax)
      : FALLBACK_MAX;
  const max = Math.max(min, rawMax);
  return {
    min,
    max,
    measured: Math.round(panel.offsetWidth || 360),
  };
}

/** The docked panel's left border overlay handle. Drag or press Arrow, Home, End, or Enter/Space keys. */
export function DockSplitter({
  inspectorId,
  panelRef,
  width,
  onWidth,
  onResizing,
}: {
  inspectorId: string;
  panelRef: RefObject<HTMLElement | null>;
  /** Null while the panel keeps its standard width. */
  width: number | null;
  onWidth: (width: number | null) => void;
  onResizing: (resizing: boolean) => void;
}) {
  const drag = usePointerDrag();
  const railMode = useRailMode();
  const [size, setSize] = useState<DockMetrics>(DEFAULT_METRICS);
  const automatic = width === null;
  useLayoutEffect(() => {
    const panel = panelRef.current ?? document.getElementById(inspectorId);
    if (!panel) return;
    const measure = () => {
      const next = measurePanel(panel);
      if (!next) return;
      setSize((prev) =>
        prev.min === next.min &&
        prev.max === next.max &&
        prev.measured === next.measured
          ? prev
          : next,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    observer?.observe(panel);
    if (panel.parentElement) observer?.observe(panel.parentElement);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [inspectorId, panelRef, automatic, railMode]);

  const clampDockWidth = (value: number, bounds: DockMetrics = size) =>
    Math.max(bounds.min, Math.min(bounds.max, Math.round(value)));
  const shown = clampDockWidth(width ?? size.measured);
  const resetWidth = () => {
    onWidth(null);
    rememberInspectorWidth(0);
  };
  const liveMetrics = () =>
    measurePanel(panelRef.current ?? document.getElementById(inspectorId)) ??
    size;

  return (
    <div
      className="ws-dock-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize inspector panel"
      aria-controls={inspectorId}
      aria-valuemin={size.min}
      aria-valuemax={size.max}
      aria-valuenow={shown}
      aria-valuetext={`${shown} pixels`}
      tabIndex={0}
      title="Drag or press Arrow keys to resize; double-click, Enter, or Space to reset"
      onDoubleClick={resetWidth}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          resetWidth();
          return;
        }
        const live = liveMetrics();
        const current = clampDockWidth(width ?? live.measured, live);
        if (event.key === "Home" || event.key === "End") {
          event.preventDefault();
          event.stopPropagation();
          const next = event.key === "Home" ? live.min : live.max;
          onWidth(next);
          rememberInspectorWidth(next);
          return;
        }
        // The handle is the panel's left edge: left widens it.
        const step =
          event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const next = clampDockWidth(current + step, live);
        if (next === current) return;
        onWidth(next);
        rememberInspectorWidth(next);
      }}
      onPointerDown={(event) =>
        drag(event, () => {
          const startBounds = liveMetrics();
          const startShown = clampDockWidth(
            width ?? startBounds.measured,
            startBounds,
          );
          const startX = event.clientX;
          const initialWidth = width;
          onResizing(true);
          let moved = false;
          let latest: number | null = null;
          return {
            move(clientX) {
              const liveBounds = liveMetrics();
              const next = clampDockWidth(
                startShown - (clientX - startX),
                liveBounds,
              );
              if (next === (latest ?? startShown)) return;
              moved = true;
              latest = next;
              onWidth(latest);
            },
            end() {
              onResizing(false);
              if (!moved || latest === null) return;
              const finalBounds = liveMetrics();
              const persisted = clampDockWidth(latest, finalBounds);
              if (persisted !== latest) onWidth(persisted);
              rememberInspectorWidth(persisted);
            },
            cancel() {
              onResizing(false);
              if (moved) onWidth(initialWidth);
            },
          };
        })
      }
    />
  );
}
