import { useLayoutEffect, useState } from "react";
import { usePointerDrag } from "../hooks/usePointerDrag";
import { rememberInspectorWidth } from "../lib/theme";

const FALLBACK_MIN = 280;
const FALLBACK_MAX = 560;

/** The docked panel's left edge. Drag it or use Arrow, Home, End, or Enter/Space keys. */
export function DockSplitter({
  inspectorId,
  width,
  onWidth,
  onResizing,
}: {
  inspectorId: string;
  /** Null while the panel keeps its standard width. */
  width: number | null;
  onWidth: (width: number | null) => void;
  onResizing: (resizing: boolean) => void;
}) {
  const drag = usePointerDrag();
  const [size, setSize] = useState<{
    min: number;
    max: number;
    measured: number;
  } | null>(null);
  const automatic = width === null;
  useLayoutEffect(() => {
    const panel = document.getElementById(inspectorId);
    if (!panel) return;
    const measure = () => {
      const style = getComputedStyle(panel);
      const parsedMin = parseFloat(style.minWidth);
      const parsedMax = parseFloat(style.maxWidth);
      const min =
        Number.isFinite(parsedMin) && parsedMin > 0 ? parsedMin : FALLBACK_MIN;
      const max =
        Number.isFinite(parsedMax) && parsedMax >= min
          ? parsedMax
          : FALLBACK_MAX;
      setSize({
        min,
        max,
        measured: panel.offsetWidth || 360,
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [inspectorId, automatic]);
  if (!size) return null;
  const clampDockWidth = (value: number) =>
    Math.max(size.min, Math.min(size.max, Math.round(value)));
  const shown = clampDockWidth(width ?? size.measured);
  const resetWidth = () => {
    onWidth(null);
    rememberInspectorWidth(0);
  };
  return (
    <div
      className="ws-dock-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize inspector panel"
      aria-controls={inspectorId}
      aria-valuemin={Math.round(size.min)}
      aria-valuemax={Math.round(size.max)}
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
        if (event.key === "Home" || event.key === "End") {
          event.preventDefault();
          event.stopPropagation();
          const next = Math.round(event.key === "Home" ? size.min : size.max);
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
        const next = clampDockWidth(shown + step);
        if (next === shown) return;
        onWidth(next);
        rememberInspectorWidth(next);
      }}
      onPointerDown={(event) =>
        drag(event, () => {
          const startX = event.clientX;
          onResizing(true);
          let latest: number | null = null;
          return {
            move(clientX) {
              const next = clampDockWidth(shown - (clientX - startX));
              if (next === (latest ?? shown)) return;
              latest = next;
              onWidth(latest);
            },
            end() {
              onResizing(false);
              if (latest !== null) rememberInspectorWidth(latest);
            },
          };
        })
      }
    />
  );
}
