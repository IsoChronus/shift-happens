import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router";
import {
  AppErrorBoundary,
  RouteErrorFallback,
} from "./components/AppErrorBoundary";
import { StartupGate } from "./StartupGate";
import { WindowCloseGuard } from "./WindowCloseGuard";
import { openOnInbox } from "./lib/launch";
import { applyRailMode, rememberedRailMode } from "./lib/layout";
import { applyTheme, startingTheme } from "./lib/theme";
import "./styles/index.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("The application root is missing.");
}

// Before a database has supplied a theme, the startup screens follow Windows.
applyTheme(startingTheme("system"));
applyRailMode(rememberedRailMode());

// WebView2 handles HTML drag-and-drop for shift cards. Refuse files and links
// dragged in from outside: unless dragover is canceled the drop event never
// fires, and WebView2 navigates to the file, discarding any open draft.
function refuseOutsideDrop(event: DragEvent) {
  const types = event.dataTransfer?.types;
  if (!types) return;
  const hasFiles = types.includes("Files");
  const hasUri = types.includes("text/uri-list");
  if (!hasFiles && !hasUri) return;
  const activeFileInput =
    event.target instanceof HTMLInputElement &&
    event.target.type === "file" &&
    !event.target.disabled;
  if (activeFileInput && hasFiles && !hasUri) return;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = "none";
}
window.addEventListener("dragover", refuseOutsideDrop, true);
window.addEventListener("drop", refuseOutsideDrop, true);

// Suppress Edge WebView2's browser context menu outside editable fields and
// active text selections; Shift Happens renders its own menus where needed.
window.addEventListener(
  "contextmenu",
  (event) => {
    if (event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (
      target?.closest(
        'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, [contenteditable="true"]',
      )
    )
      return;
    const selection = window.getSelection()?.toString().trim();
    if (selection) return;
    event.preventDefault();
  },
  true,
);

// Prevent accidental browser reload or view-source accelerators in desktop
// builds so open drafts and in-flight backups/restores cannot be severed.
if (isTauri() && !import.meta.env.DEV) {
  window.addEventListener(
    "keydown",
    (event) => {
      const key = event.key.toLowerCase();
      const ctrl = event.ctrlKey || event.metaKey;
      if (
        event.key === "F5" ||
        (ctrl && (key === "r" || key === "u" || key === "j" || key === "h"))
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
}

openOnInbox();

// Keep desktop hash URLs while allowing editors to block navigation,
// including Back and Find, before their draft is unmounted.
const router = createHashRouter([
  { path: "*", element: <StartupGate />, errorElement: <RouteErrorFallback /> },
]);
createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <WindowCloseGuard />
      <RouterProvider router={router} />
    </AppErrorBoundary>
  </StrictMode>,
);

// Reveal the initially hidden main window after the theme and first tree paint
// so startup never flashes a white WebView2 frame.
if (isTauri()) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      void getCurrentWindow()
        .show()
        .catch(() => {});
    });
  });
}
