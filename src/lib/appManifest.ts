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
    label: "Weekly needs",
    group: "setup",
    detail:
      "How many people each position needs each day, one date at a time, and coverage plans for holidays",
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
      "In People → Staff, open Import… and choose Download CSV template or Copy headers. Enter one person per row, using Full-time, Part-time or PRN. Display name and holiday group can be blank.",
      "Choose an XLSX file, CSV or TSV, or paste cells with the header. Preview the rows and decide each name match. Invalid rows are skipped. Import adds active people with standard defaults. Check their hours and what they never work before you build a draft.",
    ],
  },
  {
    title: "Import a schedule from Excel",
    text: [
      "To reuse a week already in Shift Happens, choose Copy a week. The Excel export lists one shift per row. Import needs a grid of people and dates.",
      "In All schedules, choose Tools → Import schedule and pick an XLSX file with one row per person and one column per date. Codes such as T1, B, P, M and OR become shifts. A cell with two codes, such as T1/T4, T2/T5, T3/T4 or T3/T5, is a double shift: each shift goes in at its own time, hours the shifts share count once, and each shift keeps its own lunch. Blue cells become approved days off and grey cells become unavailable days. Comments in the file are never read.",
      "Connect each name on the sheet to someone on the staff list, add a new person, or skip the row. Click individual days to split a row between people. If the usual person still has days on that row, the saved match stays. Review shows which saved matches the import will remove. You can also forget a match on the person's sheet in People.",
      "Review the shifts and issues before importing as a new draft. Project days, and shifts beyond what the weekly needs ask for, are added as extra shifts. A shift that can't be assigned, such as one during approved time off, stays open or is left out. Shifts with warnings are still imported.",
    ],
  },
  {
    title: "Enter time off and answer requests",
    text: [
      "In People, open Time off. On the calendar, drag across the days in someone's row and choose what they are: approved time off, a request, or days they can't, can or would like to work. With the keyboard, hold Shift, press Left or Right, then press Enter. For the same weekday every week, choose Repeat on selected weekdays and untick the exceptions. Each date is saved on its own, so you can change one later.",
      "Waiting requests are listed beside the calendar and in the Inbox. Each one names the shifts it affects. Approve or deny it there, and choose Undo if you change your mind. Approving never moves a shift: the person stays on it until you give it to someone else, and the schedule can't be made final before then.",
    ],
  },
  {
    title: "Give someone a set schedule",
    text: [
      "In People, choose the person, then choose Change beside Set schedule. Choose whether it repeats every week or every two weeks, then pick a shift for each day they normally work. To remove it, choose Clear all, or choose Off for every day, then save.",
      "A new draft offers each person their set shifts first and keeps them for those shifts. Time off, restrictions and work rules still apply, so a set shift can go to someone else or stay open. Two-week set schedules count week 1 from the pay period start in Rules.",
    ],
  },
  {
    title: "Build a draft schedule",
    text: [
      "In All schedules, choose Start or Plan beside the dates, or choose Tools → New schedule, other dates. Shift Happens suggests a name and fills each shift using your rules, availability and rotations.",
      "Automatic drafting never schedules two shifts for the same person on one day, breaks your minimum rest or recovery settings, or exceeds your consecutive-day limit. If nobody fits within those rules, the shift stays open for you to decide.",
      "To plan part of a draft again, choose More schedule actions → Lock and rebuild. Lock the shifts you want to keep, then choose Rebuild. It changes as little as it can, and Undo takes the whole rebuild back.",
      "To reuse a week, open All schedules and choose Tools → Copy a week. Review changes to staffing and coverage before creating a separate draft. The current schedule stays selected.",
      "To add a one-off shift, such as a Project day, choose More schedule actions → Add extra shift on a draft. For an early-morning shift that belongs to the night before, set Timing to Starts next day. Only added shifts can be removed; mark a coverage shift open instead.",
    ],
  },
  {
    title: "Fill open shifts",
    text: [
      "Shifts filled, along the bottom of the schedule, gives the filled and needed shifts of each day. 5/6 means one shift is still open. Choose an open day to see who can take its open shift.",
      "Choose an open shift to open the Shift inspector beside the board. Candidates are grouped into ready, possible with a trade-off, and not possible, along with two-person swap moves when available. Choose a person to assign the shift.",
      "To fill several in a row, press B or choose Stamp beside Open shifts. Only people who could take the shift stay lit. Select one to give it to them, and the next open shift is picked up for you. Press Escape to stop. Each one is saved at once, and Undo takes it back.",
    ],
  },
  {
    title: "Type a change",
    text: [
      "Press Ctrl+K or choose Command in the left rail on any screen to open the Command palette and jump to a person, schedule, screen, action, or help guide (prefix with ? to search Help).",
      "On an open schedule, press Ctrl+Shift+K (or choose Quick edit shifts on this board in the Command palette) to open the Quick edit bar. Type a name, a day and a shift, such as “maria fri t1”, to preview changes live on the board before pressing Enter, or press Shift+Enter to stage multiple changes in a row. You can also type time off, a call-off, a swap or taking someone off a shift. If something could mean two things, you are asked which one.",
    ],
  },
  {
    title: "Compare schedules and review fairness",
    text: [
      "In All schedules, choose Tools → Compare drafts for two active drafts covering the same dates. Review shortfalls, weekly overtime and rule findings. Open any changed shift to inspect it.",
      "In Rules, set how many days before the start to publish. The Inbox shows drafts due in the next 7 days and late drafts through their last day. Clear Remind me to turn off reminders.",
      "In All schedules, choose Tools → History & analytics → Coverage history. Compare open shifts by position and weekday. Expand a count to see dates. Record when staff received each final schedule to see its lead time.",
      "Choose Fairness history in the same window. You can also open History & analytics from the Fairness view. Choose an end date and select final schedules. Resolve overlapping dates before comparing hours, nights and weekends. Sort by night or weekend share to compare percentages. Expand a count to see dates.",
    ],
  },
  {
    title: "Review and fix issues",
    text: [
      "Choose the number to check at the top of the schedule. Problems and warnings are grouped by cause, so one cause can cover many shifts. Problems, such as a shift during approved time off, must be fixed before you can finalize. Warnings, such as overtime or an unmet preference, can be accepted there or in the review, with a note if you like. An accepted warning comes back when its facts change.",
      "Choose a cause to highlight it on the board and see what you can do. Checks refresh as you edit schedules with up to 5,000 shifts. For larger schedules, choose Recheck after editing.",
    ],
  },
  {
    title: "Finalize or reopen a schedule",
    text: [
      "Choose Review and finalize when the schedule is ready. Fix what must be fixed, accept the rest with a note if you like, then finalize.",
      "Under Schedules before and after, choose the previous and next final rosters where available. Review rest, overlaps and split workweeks separately from the draft checks.",
      "More schedule actions → Changes since publication compares the schedule with the last roster staff received. Reopening clears the date but keeps that roster. Print changes before recording a new publication. Clearing the date by hand also removes the comparison.",
      "Reopen as draft saves the previous final assignments. After editing, choose More schedule actions and Changes since last final to print a list of affected people and newly open shifts.",
    ],
  },
  {
    title: "Cover a last-minute call-off",
    text: [
      "Choose Call-off above the schedule, or right-click the shift, and pick who is out. In Time off, Details on a request offers Cover… on each affected shift. You see the day without them and who to call, in order. Press Yes, No answer or No for each person. Yes gives them the shift. Reopen a final schedule first.",
      "Yes accepts the warnings shown beside the name. A new warning needs your confirmation. Approved time off and staff restrictions still block assignments.",
      "For active staff, select Also record approved sick time off to save the absence with the shift change. Undo leaves the approval in place. To put the person back on the shift, change the approval in Time off first.",
    ],
  },
  {
    title: "Print or export",
    text: [
      "Print & PDF opens on Wall calendar. Choose 1, 2, 4 or 6 weeks on landscape Letter or A4. Long rosters and shift keys can span several pages. Choose Each person to print calendars for everyone or just the people you select. The preview, printer and saved PDF use the same pages.",
      "In Weekly grid, choose Standard, Larger or Fit week under Text & fit. Check wrapped names and the page estimate; Save PDF writes that same weekly grid, paper and text size. In Shift log, choose Summary for a compact table without notes or Full log for manager records with notes and IDs.",
      "In Excel workbook, choose Staff copy to leave out notes and internal IDs or Manager detail for internal records. Check the preview before sharing. Use Excel for names the PDF font cannot print.",
      "Phone calendar saves a calendar file for one person or the full roster. Staff can scan a QR code to add a single shift.",
    ],
  },
  {
    title: "Back up and restore",
    text: [
      "After finalizing each period, use Backup to save a verified copy of your staff, rules, and schedules. Keep a copy on an approved device or network drive away from this computer. If the drive can’t lock files, save to an approved local folder first, then copy the finished backup to the drive.",
      "Restoring from a backup replaces your current data after automatically saving a safety copy first, then restarts Shift Happens.",
    ],
  },
  {
    title: "Archive or delete a schedule",
    text: [
      "Archiving removes an older schedule from your everyday switcher while keeping it available to view, print, or export under All schedules.",
      "Deleting permanently removes a draft that was never finalized, such as a test run. Once a schedule has been finalized, it is retained as a workplace record and can only be archived.",
    ],
  },
  {
    title: "Archive or delete a person",
    text: [
      "In People, choose the person and open the More menu. Archiving keeps a former staff member on past schedules but leaves them out of new ones.",
      "Deleting permanently removes someone who isn't on any schedule, such as a duplicate or someone added by mistake, along with their availability, time off, and restrictions. Archive anyone listed on a schedule that was ever finalized, including its saved final and published rosters. For other drafts, take the person off the draft or delete the draft first.",
    ],
  },
  {
    title: "Change the look, the sidebar or the welcome guide",
    text: [
      `Shift Happens includes ${THEMES.length} themes: Follow Windows, Slate Dark, Crisp Light, Warm Paper, High Contrast Dark, High Contrast Light, and Colorblind Safe. Switch anytime in Preferences in the sidebar footer or via Ctrl+K.`,
      "Press Ctrl+B or use the sidebar button in the top-left header to toggle between compact and expanded sidebar width.",
      "To see the workspace tour or your setup progress again, open Help and choose Welcome guide.",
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
