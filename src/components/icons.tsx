import type { ReactNode } from "react";
import type { ManagerRouteKey } from "../lib/appManifest";

/** Unified 16x16 stroke-icon primitive with consistent 1.4px optical weight,
 * round caps/joins, and non-focusable decorative accessibility attributes. */
function Icon({
  className = "icon",
  children,
}: {
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function NavIcon({
  routeKey,
  className,
}: {
  routeKey: Extract<
    ManagerRouteKey,
    | "schedule"
    | "schedules"
    | "employees"
    | "shift_templates"
    | "positions_coverage"
    | "holidays"
    | "backup"
    | "settings"
    | "about"
  >;
  className?: string | undefined;
}) {
  switch (routeKey) {
    case "schedule":
      return (
        <Icon className={className}>
          <rect x="2" y="3" width="12" height="11" rx="1.8" />
          <path d="M5 1.8v2.4M11 1.8v2.4M2 6.5h12" />
        </Icon>
      );
    case "schedules":
      return (
        <Icon className={className}>
          <path d="M2.5 4h5M2.5 8h11M6.5 12h7" />
          <circle cx="9.8" cy="4" r="1.2" />
          <circle cx="4.2" cy="12" r="1.2" />
        </Icon>
      );
    case "employees":
      return (
        <Icon className={className}>
          <circle cx="6" cy="5.2" r="2.3" />
          <path d="M2.2 13.2c.4-2.1 1.9-3.4 3.8-3.4s3.4 1.3 3.8 3.4M10.8 4.4a2 2 0 0 1 0 3.7M11.6 10c1.3.3 2.2 1.3 2.5 3.1" />
        </Icon>
      );
    case "shift_templates":
      return (
        <Icon className={className}>
          <circle cx="8" cy="8" r="6" />
          <path d="M8 4.6V8l2.4 1.6" />
        </Icon>
      );
    case "positions_coverage":
      return (
        <Icon className={className}>
          <rect x="2.2" y="2.5" width="11.6" height="11" rx="1.4" />
          <path d="M2.2 6.5h11.6M6.5 6.5v7M10.2 6.5v7" />
        </Icon>
      );
    case "holidays":
      return (
        <Icon className={className}>
          <path d="M8 1.8l1.7 3.7 4 .5-3 2.8.8 4L8 10.9 4.5 12.8l.8-4-3-2.8 4-.5z" />
        </Icon>
      );
    case "backup":
      return (
        <Icon className={className}>
          <path d="M3 4.2A1.2 1.2 0 0 1 4.2 3h6.8L13 5v6.8a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 11.8Z" />
          <path d="M5.5 3v3.5h5V3M5.5 13V9.5h5V13" />
        </Icon>
      );
    case "settings":
      return (
        <Icon className={className}>
          <path d="M8 1.8 13.4 4v3.8c0 3.3-2.3 5.5-5.4 6.4-3.1-.9-5.4-3.1-5.4-6.4V4L8 1.8Z" />
          <path d="m5.7 8 1.6 1.6L10.5 6.4" />
        </Icon>
      );
    case "about":
      return (
        <Icon className={className}>
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 7.2v3.6" />
          <circle cx="8" cy="5.1" r="0.7" fill="currentColor" stroke="none" />
        </Icon>
      );
  }
}

export function InboxIcon() {
  return (
    <Icon>
      <path d="M2.2 9.2 3.8 3.2h8.4l1.6 6v3.6a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V9.2Z" />
      <path d="M2.2 9.2h3.4l1 1.8h2.8l1-1.8h3.4" />
    </Icon>
  );
}

export function KeyboardIcon() {
  return (
    <Icon>
      <rect x="1.6" y="3.6" width="12.8" height="8.8" rx="1.6" />
      <path d="M4.2 6.5h1M7.5 6.5h1M10.8 6.5h1M5.2 9.6h5.6" />
    </Icon>
  );
}

export function HelpIcon() {
  return (
    <Icon>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M6.2 6.3a1.9 1.9 0 0 1 3.7.4c0 1.3-1.9 1.6-1.9 2.8" />
      <circle cx="8" cy="11.7" r="0.7" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function WelcomeIcon({
  className,
}: { className?: string | undefined } = {}) {
  return (
    <Icon className={className}>
      <circle cx="8" cy="8" r="6" />
      <path d="m10.6 5.4-1.5 3.7-3.7 1.5 1.5-3.7 3.7-1.5Z" />
    </Icon>
  );
}

export function PaletteIcon() {
  return (
    <Icon>
      <path d="M8 2a6 6 0 1 0 0 12h1.2a1.4 1.4 0 0 0 1-2.4 1.3 1.3 0 0 1 1-2.2h1.3A2.5 2.5 0 0 0 14 7.1 6 6 0 0 0 8 2z" />
      <circle cx="5.5" cy="6.5" r="0.75" fill="currentColor" stroke="none" />
      <circle cx="8" cy="4.8" r="0.75" fill="currentColor" stroke="none" />
      <circle cx="10.7" cy="6.4" r="0.75" fill="currentColor" stroke="none" />
      <circle cx="5.6" cy="9.7" r="0.75" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function SlidersIcon() {
  return (
    <Icon>
      <path d="M2.5 4.5h3.5M10 4.5h3.5M2.5 11.5h7.5M12.5 11.5h1" />
      <circle cx="8" cy="4.5" r="1.8" />
      <circle cx="11.2" cy="11.5" r="1.8" />
    </Icon>
  );
}

export function BoltIcon() {
  return (
    <Icon>
      <path d="M9 2 3.8 8.8h4L7 14l5.2-6.8h-4L9 2Z" />
    </Icon>
  );
}

export function SearchIcon() {
  return (
    <Icon>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.4 10.4L13.8 13.8" />
    </Icon>
  );
}

export function RailToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <Icon>
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
      <path d="M6 2.5v11" />
      <path d={collapsed ? "M8.8 6l2 2-2 2" : "M10.8 6l-2 2 2 2"} />
    </Icon>
  );
}

/** Three sliders, for the Setup area. */
export function SetupIcon() {
  return (
    <Icon>
      <path d="M2.2 4.4h5M11.4 4.4h2.4M2.2 8h1.4M7.8 8h6M2.2 11.6h6.4M12.8 11.6h1" />
      <circle cx="9.3" cy="4.4" r="1.6" />
      <circle cx="5.7" cy="8" r="1.6" />
      <circle cx="10.7" cy="11.6" r="1.6" />
    </Icon>
  );
}

export function UndoIcon() {
  return (
    <Icon>
      <path d="M5.5 3 2.8 5.7l2.7 2.7M3 5.7h6.3a3.6 3.6 0 0 1 0 7.2H6" />
    </Icon>
  );
}

export function RedoIcon() {
  return (
    <Icon>
      <path d="m10.5 3 2.7 2.7-2.7 2.7M13 5.7H6.7a3.6 3.6 0 0 0 0 7.2H10" />
    </Icon>
  );
}

export function PhoneIcon() {
  return (
    <Icon>
      <path d="M4 2.5h2l1 3-1.5 1a8 8 0 0 0 4 4l1-1.5 3 1v2a1.5 1.5 0 0 1-1.5 1.5A9.5 9.5 0 0 1 2.5 4 1.5 1.5 0 0 1 4 2.5Z" />
    </Icon>
  );
}

export function PrintIcon() {
  return (
    <Icon>
      <path d="M4.7 6V2.5h6.6V6M4.7 11.5H3.3A1.3 1.3 0 0 1 2 10.2V7.3A1.3 1.3 0 0 1 3.3 6h9.4A1.3 1.3 0 0 1 14 7.3v2.9a1.3 1.3 0 0 1-1.3 1.3h-1.4M4.7 9.5h6.6v4H4.7Z" />
    </Icon>
  );
}

export function BackIcon() {
  return (
    <Icon>
      <path d="M10 3 5 8l5 5" />
    </Icon>
  );
}

export function CheckIcon() {
  return (
    <Icon>
      <path d="m3 8.5 3.2 3.2L13 5" />
    </Icon>
  );
}

export function CloseIcon() {
  return (
    <Icon>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

export function ChevronDownIcon({
  className,
}: { className?: string | undefined } = {}) {
  return (
    <Icon className={className}>
      <path d="m4 6 4 4 4-4" />
    </Icon>
  );
}

export function ChevronUpIcon({
  className,
}: { className?: string | undefined } = {}) {
  return (
    <Icon className={className}>
      <path d="m4 10 4-4 4 4" />
    </Icon>
  );
}

export function ChevronLeftIcon({
  className,
}: { className?: string | undefined } = {}) {
  return (
    <Icon className={className}>
      <path d="m10 4-4 4 4 4" />
    </Icon>
  );
}

export function ChevronRightIcon({
  className,
}: { className?: string | undefined } = {}) {
  return (
    <Icon className={className}>
      <path d="m6 4 4 4-4 4" />
    </Icon>
  );
}

export const MenuChevron = ChevronDownIcon;

export function MoreHorizontalIcon() {
  return (
    <Icon>
      <circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function AlertTriangleIcon() {
  return (
    <Icon>
      <path d="M7.3 2.7a.8.8 0 0 1 1.4 0l5.4 9.7a.8.8 0 0 1-.7 1.2H2.6a.8.8 0 0 1-.7-1.2l5.4-9.7Z" />
      <path d="M8 6.2v3.1" />
      <circle cx="8" cy="11.4" r="0.7" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function AlertCircleIcon() {
  return (
    <Icon>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.8v3.6" />
      <circle cx="8" cy="11.1" r="0.7" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function LockIcon() {
  return (
    <Icon>
      <rect x="3.2" y="7.2" width="9.6" height="6.6" rx="1.4" />
      <path d="M5.4 7.2V5.3a2.6 2.6 0 0 1 5.2 0v1.9" />
    </Icon>
  );
}

export function NoteIcon() {
  return (
    <Icon>
      <path d="M3 3h10v7.2L10.2 13H3V3Z" />
      <path d="M10 10.2h2.8M5.4 6.2h5.2M5.4 8.8h3.2" />
    </Icon>
  );
}

export function RebuildIcon() {
  return (
    <Icon>
      <path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.6L13.5 6" />
      <path d="M13.5 2.8V6h-3.2" />
    </Icon>
  );
}
