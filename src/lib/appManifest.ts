import { THEMES } from "./themes";

/**
 * Single Source of Truth (SSoT) for Shift Happens navigation, feature metadata,
 * Welcome Guide tour cards, Help topics, Command Palette actions, and printable
 * quick-reference content.
 *
 * Update routes, labels, or feature summaries here once and AppRail, Welcome,
 * Help (F1), Printable Quick Reference, and Ctrl+K Find stay in sync.
 */

export const managerRoutes = [
  {
    path: "/",
    key: "schedule",
    label: "Schedule",
    group: "workspace",
    detail:
      "Build a draft, change shifts on the board, review problems, finalize, print and export",
  },
  {
    path: "/inbox",
    key: "inbox",
    label: "Inbox",
    group: "inbox",
    detail:
      "Late schedules, time-off requests, backup reminders and where you stopped",
  },
  {
    path: "/schedules",
    key: "schedules",
    label: "All schedules",
    group: "workspace",
    detail:
      "Every schedule by month and what to publish next, plus importing, copying a week, comparing drafts, and fairness and coverage history",
  },
  {
    path: "/employees",
    key: "employees",
    label: "Staff",
    group: "people",
    detail:
      "One sheet per person: hours, weekends and holidays, a set schedule and what they never work",
  },
  {
    path: "/availability-pto",
    key: "availability_pto",
    label: "Time off",
    group: "people",
    detail:
      "Requests to answer, and everyone's time off and availability on one calendar",
  },
  {
    path: "/shift-templates",
    key: "shift_templates",
    label: "Shifts",
    group: "setup",
    detail: "Shift codes and times, paid hours, and night and rest rules",
  },
  {
    path: "/positions-coverage",
    key: "positions_coverage",
    label: "Coverage & positions",
    group: "setup",
    detail:
      "How many people each position needs each day, single-date overrides, holiday plans, and positions",
  },
  {
    path: "/rules",
    key: "settings",
    label: "Rules",
    group: "setup",
    detail:
      "Rest between shifts, days in a row, work week, pay periods, and publish reminders",
  },
  {
    path: "/holidays",
    key: "holidays",
    label: "Holidays",
    group: "setup",
    detail:
      "Holiday dates, the groups that take turns, and staffing on a holiday",
  },
  {
    path: "/backup",
    key: "backup",
    label: "Backup",
    group: "utility",
    detail: "Save a complete verified backup file or restore from one",
  },
  {
    path: "/appearance",
    key: "appearance",
    label: "Preferences",
    group: "utility",
    detail: "Color themes, sidebar width, undo bar behavior, and welcome guide",
  },
  {
    path: "/about",
    key: "about",
    label: "About",
    group: "footer",
    detail: "App version, local database health, intended use, and licenses",
  },
] as const;

export type ManagerRoute = (typeof managerRoutes)[number];
export type ManagerRouteKey = ManagerRoute["key"];

/** Valid standalone sub-screen route linked from All schedules, Schedule, and Search. */
export const importScheduleRoute = {
  path: "/schedules/import",
  label: "Import schedule",
} as const;

/** Addresses of screens merged into Schedule, kept so old links still work. */
export const legacyRoutes = [
  "/schedule-editor",
  "/validation",
  "/generate-schedule",
] as const;

export const routeByKey: Record<ManagerRouteKey, ManagerRoute> =
  Object.fromEntries(
    managerRoutes.map((route) => [route.key, route]),
  ) as Record<ManagerRouteKey, ManagerRoute>;

/**
 * Welcome Guide tour cards, one for each place in the navigation. They link to
 * live routes in `managerRoutes`, so names stay accurate automatically.
 */
export const welcomeTourAreas: readonly {
  readonly id: string;
  readonly title: string;
  readonly routeKeys: readonly ManagerRouteKey[];
  readonly summary: string;
}[] = [
  {
    id: "inbox",
    title: "Inbox",
    routeKeys: ["inbox"],
    summary:
      "The app opens here. Check drafts due soon, finals awaiting publication, time off requests and backup reminders.",
  },
  {
    id: "schedule",
    title: "Schedule",
    routeKeys: ["schedule", "schedules"],
    summary:
      "Build a draft, then change it on the board for 1, 2, 4 or 6 weeks at a time. Review what is left, make the schedule final, and print or export it.",
  },
  {
    id: "people",
    title: "People",
    routeKeys: ["employees", "availability_pto"],
    summary:
      "One sheet per person for hours, weekends, a set schedule and what they never work. Time off shows everyone's requests and days off on one calendar.",
  },
  {
    id: "setup",
    title: "Setup",
    routeKeys: [
      "shift_templates",
      "positions_coverage",
      "settings",
      "holidays",
    ],
    summary: `Shift times, how many people each day needs, rest rules, and holidays. Backups, Preferences (${THEMES.length} color themes), and About live in the sidebar footer.`,
  },
];

/** One-time setup steps, aligned between Help and the printed quick reference. */
export const setupSteps = [
  {
    path: routeByKey.settings.path,
    title: "Check the rules",
    detail:
      "Set the day your work week starts, the first day of a pay period, the least rest between shifts and the most days in a row.",
  },
  {
    path: routeByKey.employees.path,
    title: "Add your people",
    detail:
      "Choose Add or Import… in People → Staff. Check each person's hours, weekends and what they never work.",
  },
  {
    path: routeByKey.shift_templates.path,
    title: "Review shifts",
    detail:
      "Check the shift times, the paid hours, and which shifts are nights.",
  },
  {
    path: routeByKey.positions_coverage.path,
    title: "Review weekly needs",
    detail:
      "Check how many people each position needs on every day of a normal week.",
  },
  {
    path: routeByKey.availability_pto.path,
    title: "Enter time off and availability",
    detail:
      "Approved time off blocks new assignments. Reassign any existing shifts that overlap it. Pending requests raise warnings.",
  },
  {
    path: routeByKey.holidays.path,
    title: "Review holidays",
    detail:
      "Check this year's dates, which group works each holiday, and holidays that fall on the same day.",
  },
] as const;

/** Routine workflow for each schedule period. */
export const monthlySteps = [
  {
    path: "/?open=generate",
    title: "Build a draft",
    detail:
      "Choose a calendar month or other dates. The draft fills every shift it can within your rules.",
  },
  {
    path: "/",
    title: "Adjust the board",
    detail:
      "Choose any shift to see who could work it, give it to someone else, add a note or lock it.",
  },
  {
    path: "/?open=issues",
    title: "Review what needs a look",
    detail:
      "Check problems and warnings by cause. For more than 5,000 shifts, run the check again after edits.",
  },
  {
    path: "/",
    title: "Finalize",
    detail:
      "Choose Review and finalize. Fix problems and accept any remaining warnings.",
  },
  {
    path: "/",
    title: "Print or export",
    detail:
      "Print a wall schedule or individual calendars, or save an Excel workbook, PDF or phone calendar.",
  },
  {
    path: routeByKey.backup.path,
    title: "Save a backup",
    detail:
      "Keep a verified copy of your data on a hospital-approved network drive or encrypted device.",
  },
] as const;

export const scheduleLabels = [
  {
    term: "Draft",
    meaning: "You can edit or rebuild an active draft and check the rules.",
  },
  {
    term: "Final",
    meaning:
      "Read-only. You can reopen an active final as a draft. Record publication when staff receive it.",
  },
  {
    term: "Archived",
    meaning:
      "Kept as a read-only historical record and hidden from your daily schedule switcher.",
  },
  {
    term: "Current",
    meaning: "The schedule that opens when you choose Schedule.",
  },
] as const;

export const howTo = [
  {
    title: "Import a roster",
    text: [
      "1. Open People → Staff → Import… and pick an XLSX, CSV, or TSV file (or paste cells with headers).",
      "2. Review name matches and edit or skip invalid rows, then import. New staff start active with standard defaults; check hours and restrictions before drafting.",
    ],
  },
  {
    title: "Import a schedule from Excel",
    text: [
      "1. Open All schedules → More → Import schedule (or use Copy a week to reuse an existing Shift Happens schedule).",
      "2. Pick an XLSX grid with one row per person and one column per date (double codes like T1/T4 become split shifts; blue cells become approved time off; grey cells become unavailable).",
      "3. Match each name to staff, add new people, split dates between people, or skip rows, then review shifts and issues before saving as a draft.",
    ],
  },
  {
    title: "Enter time off and answer requests",
    text: [
      "1. Open People → Time off. Drag across days in a person's row (or Shift+Arrow then Enter) to add approved time off, a request, or availability.",
      "2. Review pending requests in the calendar rail or Inbox. Approve, deny, or undo; approving flags affected shifts without moving them automatically.",
    ],
  },
  {
    title: "Give someone a set schedule",
    text: [
      "1. Open People, select a person, switch to Availability & rules, and click Change beside Set schedule.",
      "2. Choose weekly or two-week rotation (anchored from Rules → Pay period start) and assign each day's shift, then save.",
    ],
  },
  {
    title: "Build a draft schedule",
    text: [
      "1. Open All schedules and click New schedule (or Start beside a gap). Auto-drafting respects rules, availability, rest, and rotations.",
      "2. To refine a draft, open More schedule actions → Lock & rebuild, lock shifts to keep, and click Rebuild (Ctrl+Z undoes the whole rebuild).",
      "3. Use More → Copy a week on All schedules to clone an existing week, or More schedule actions → Add extra shift on a draft for one-off shifts.",
    ],
  },
  {
    title: "Fill open shifts",
    text: [
      "1. Click an open shift to open the Shift inspector with ranked candidates (ready, trade-off, blocked) and two-person no-OT swap options.",
      "2. Press B or click Stamp beside Open shifts to fill openings in sequence: click any lit person on the board to assign and advance automatically, or press Esc to stop.",
    ],
  },
  {
    title: "Search and quick-edit the board",
    text: [
      "1. Press Ctrl+K or click Search in the left rail to jump to any person, schedule, screen, theme, action, or help topic (prefix with ? to search Help).",
      "2. On an open schedule, press Ctrl+Shift+K to open the Quick edit bar and type shift edits, swaps, time off, or call-offs (for example, “maria fri t1”). Press Shift+Enter to stage multiple edits.",
    ],
  },
  {
    title: "Compare drafts and review history",
    text: [
      "1. Open All schedules → More → Compare drafts to inspect shortfalls, overtime, and shift differences between two drafts for the same dates.",
      "2. Open All schedules → More → History & analytics (or History… from Fairness view) for Fairness and Coverage history across finalized schedules.",
      "3. Set your publish lead-time reminder in Setup → Rules to surface upcoming and overdue drafts in Inbox.",
    ],
  },
  {
    title: "Review and fix issues",
    text: [
      "1. Click the issue count at the top of the schedule to open Issues beside the board. Findings group by cause so you can fix blockers or accept warnings with optional notes.",
      "2. Schedules up to 5,000 shifts recheck automatically; larger schedules update when you click Recheck.",
    ],
  },
  {
    title: "Finalize, publish, or reopen a schedule",
    text: [
      "1. Click Review & finalize to confirm zero blockers, review cross-schedule boundary alerts, and finalize the draft.",
      "2. Record when staff receive the final schedule to track lead time. After reopening a final draft to make edits, open More schedule actions → Roster changes… to notify affected staff or print a change sheet.",
    ],
  },
  {
    title: "Cover a last-minute call-off",
    text: [
      "1. Click Call-off in the schedule header (or right-click a shift) and select who is out and for how long.",
      "2. Call down the ranked ladder (or check 2-person swaps for zero-OT cover). Optionally check Also record approved sick time off to save the absence alongside the shift update.",
    ],
  },
  {
    title: "Print or export",
    text: [
      "1. Print & PDF offers Wall poster (1–6 weeks), Each person (individual calendars), Weekly table (Standard, Larger, or Fit week), and Shift log (Summary or Full log).",
      "2. Excel workbook exports either a Staff copy (no notes/IDs) or Manager detail. Phone calendar exports .ics files and scannable single-shift QR slips.",
    ],
  },
  {
    title: "Back up and restore",
    text: [
      "1. Open Backup in the sidebar footer to save a verified copy of your staff, rules, and schedules to an approved local or network location.",
      "2. Restoring automatically saves a safety copy before replacing data and restarting Shift Happens.",
    ],
  },
  {
    title: "Archive or delete a schedule",
    text: [
      "1. Archiving hides older schedules from the everyday picker while keeping them viewable and exportable under All schedules.",
      "2. Only drafts that were never finalized can be permanently deleted; finalized schedules remain workplace records and can only be archived.",
    ],
  },
  {
    title: "Archive or delete a person",
    text: [
      "1. Open a person in People → Staff and use the ⋯ menu to archive (keeps them on historical schedules, excludes them from new drafts).",
      "2. Permanent deletion is available only when the person has no shifts on any finalized, published, or draft schedule.",
    ],
  },
  {
    title: "Change the look, sidebar, or getting started",
    text: [
      `1. Switch between all ${THEMES.length} themes anytime in Preferences (sidebar footer) or via Ctrl+K.`,
      "2. Press Ctrl+B to toggle compact vs expanded sidebar width. Track live setup progress in Inbox or on an empty Schedule, or revisit Help → Getting started anytime.",
    ],
  },
] as const;

/** The one shortcut list shared by Help and the printed quick reference. */
export const shortcutCategories = [
  "Navigation",
  "Inbox triage",
  "Board editing",
  "Selection and swaps",
  "Time off & setup grids",
  "Forms & setup",
  "Views and tools",
] as const;

export const shortcuts: readonly {
  readonly keys: string;
  readonly action: string;
  readonly category: (typeof shortcutCategories)[number];
}[] = [
  {
    keys: "Ctrl+K",
    action:
      "Open the Command palette to jump to a person, schedule, screen, action, or help guide",
    category: "Navigation",
  },
  {
    keys: "Ctrl+I",
    action: "Open the Inbox, or go back to the screen you came from",
    category: "Navigation",
  },
  {
    keys: "Ctrl+B",
    action: "Collapse or expand the navigation sidebar",
    category: "Navigation",
  },
  {
    keys: "Alt+Left / Alt+Right",
    action: "Navigate back or forward",
    category: "Navigation",
  },
  {
    keys: "?",
    action: "Open Keyboard shortcuts in Help",
    category: "Navigation",
  },
  {
    keys: "F1",
    action: "Open searchable help and quick reference",
    category: "Navigation",
  },
  {
    keys: "PageUp / PageDown",
    action: "Jump 6 results at a time inside the Command palette",
    category: "Navigation",
  },
  {
    keys: "Tab / Shift+Tab",
    action:
      "Move between controls or enter and leave the board at the last focused shift",
    category: "Navigation",
  },
  {
    keys: "Ctrl+S",
    action:
      "Save unsaved changes in Rules, Shifts, Weekly needs, and People forms",
    category: "Forms & setup",
  },
  {
    keys: "Ctrl+Z",
    action:
      "Undo the last shift edit, swap, or draft rebuild (Schedule / Draft)",
    category: "Board editing",
  },
  {
    keys: "Ctrl+Y or Ctrl+Shift+Z",
    action: "Redo a shift edit or swap (Schedule)",
    category: "Board editing",
  },
  {
    keys: "Ctrl+Shift+K",
    action:
      "Open the Quick edit bar on an open schedule to type assignments, swaps, time off, or call-offs",
    category: "Board editing",
  },
  {
    keys: "Shift+Enter",
    action: "Stage a typed change in the Quick edit bar to apply as a batch",
    category: "Board editing",
  },
  {
    keys: "R / S / L / O",
    action:
      "On a focused shift (Staff view): Reassign, Swap, Lock/Unlock, or Mark open",
    category: "Board editing",
  },
  {
    keys: "B",
    action: "Start or stop stamping open shifts onto people (Staff view)",
    category: "Board editing",
  },
  {
    keys: "1–9",
    action: "Pick up that open shift while stamping",
    category: "Board editing",
  },
  {
    keys: "A–Z",
    action: "Jump to a matching item inside an open shift context menu",
    category: "Board editing",
  },
  {
    keys: "Down / Up or J / K",
    action: "Next or previous item in the Inbox",
    category: "Inbox triage",
  },
  {
    keys: "Enter",
    action: "Open the selected Inbox item",
    category: "Inbox triage",
  },
  {
    keys: "A / D",
    action: "Approve or deny the selected time off request in the Inbox",
    category: "Inbox triage",
  },
  {
    keys: "Z",
    action: "Undo the last time off decision in the Inbox",
    category: "Inbox triage",
  },
  {
    keys: "Shift+Left / Right, Enter",
    action:
      "Select a range of days in a person's row on Time off, then enter availability or PTO",
    category: "Time off & setup grids",
  },
  {
    keys: "F2",
    action: "Edit the focused day or cell on Time off",
    category: "Time off & setup grids",
  },
  {
    keys: "Ctrl+Home / Ctrl+End",
    action: "Jump to the first or last cell in the Time off calendar",
    category: "Time off & setup grids",
  },
  {
    keys: "Arrow keys, Home / End, PgUp / PgDn",
    action: "Navigate cells across Role Matrix and Weekly needs tables",
    category: "Time off & setup grids",
  },
  {
    keys: "Ctrl/Shift+Click",
    action: "Multi-select shifts for batch Lock, Unlock, or Mark open",
    category: "Selection and swaps",
  },
  {
    keys: "Escape",
    action:
      "Close the open dialog or drawer, go back to everyone, cancel a swap, or stop stamping",
    category: "Selection and swaps",
  },
  {
    keys: "Ctrl+P",
    action: "Open Print for the active schedule",
    category: "Views and tools",
  },
  {
    keys: "/",
    action: "Focus the staff or position filter (Schedule Staff view)",
    category: "Views and tools",
  },
  {
    keys: "F",
    action: "Show or hide the free staff panel (Schedule)",
    category: "Views and tools",
  },
  {
    keys: "Arrow keys",
    action: "Move around the schedule board. Up and down stay on one day.",
    category: "Views and tools",
  },
  {
    keys: "Home / End",
    action: "Jump to the first or last board control",
    category: "Views and tools",
  },
  {
    keys: "PgUp / PgDn",
    action: "Change periods while focused on the schedule grid",
    category: "Views and tools",
  },
];

export const privacy = [
  {
    title: "Local-only storage",
    text: "All staff, rules, and schedules remain on this computer inside your Windows user profile. Shift Happens requires no accounts, makes no network connections, and sends no telemetry. You can inspect or copy the exact storage path on About.",
  },
  {
    title: "Protecting your files",
    text: "Windows account sign-in and full-disk encryption (such as BitLocker) protect your local data, so always lock your computer (Windows+L) when stepping away. Saved backups, exports, and printouts are standard unencrypted files—store them only in hospital-approved locations.",
  },
  {
    title: "Record retention",
    text: "Finalized schedules cannot be deleted—only archived—so your department keeps an accurate scheduling record. Follow your hospital's retention policy (federal wage-and-hour guidelines typically expect work schedules to be kept for at least two years).",
  },
] as const;

export const limitations = [
  "Designed for one department manager on one Windows computer, with no employee self-service, cloud sync, or automatic updates.",
  "Hour totals, minimums, maximums, and overtime reflect only the open schedule, not shifts worked elsewhere. Period minimums are enforced in full only when the schedule covers the entire period.",
  "Building a draft and the schedule check use only the open schedule. Rest and days in a row shown for a person when you fill a shift also count their shifts in the schedules right before and after it. The review offers a separate check of overlaps, rest and weekly overtime across selected adjacent final rosters.",
  "Shift Happens is an administrative scheduling aid and supplements—rather than replaces—your hospital's official scheduling, timekeeping, and payroll systems.",
] as const;
