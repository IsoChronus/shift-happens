# Shift Happens Technical Reference

Detailed architecture, scheduling rules, storage safety, CLI tools, and release
procedures for Shift Happens. For a quick overview and setup steps, start with
the [README](../README.md).

## Contents

- [App structure](#app-structure)
- [Stack and development setup](#stack-and-development-setup)
- [Identity and versioning](#identity-and-versioning)
- [Desktop security](#desktop-security)
- [Dates, times, and text](#dates-times-and-text)
- [Database and startup safety](#database-and-startup-safety)
- [Employees and restrictions](#employees-and-restrictions)
- [Shift templates and paid time](#shift-templates-and-paid-time)
- [Positions and coverage](#positions-and-coverage)
- [Availability and PTO](#availability-and-pto)
- [Holidays](#holidays)
- [Schedules, editing, and finalization](#schedules-editing-and-finalization)
- [Schedule generation](#schedule-generation)
- [Schedule validation](#schedule-validation)
- [Backup and restore](#backup-and-restore)
- [Exports and printing](#exports-and-printing)
- [Windows installer and local release](#windows-installer-and-local-release)

---

## App structure

### Where to make changes

| Surface                   | Code and behavior to keep together                                                                                                                                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation and onboarding | Define routes and groups in `src/lib/appManifest.ts`. `App.tsx` loads the screen modules. `AppRail.tsx` shows the Inbox count from `lib/attentionSignals.ts`. The Welcome Guide and setup checklist read the same readiness summary from `lib/setup.ts`.                                                                                        |
| Reads and refreshes       | Use `hooks/useCommandQuery.ts` for a desktop command or its `useAsyncQuery` helper for a composite read. Include all input filters in the key. A null key suspends the read. Use `data` to preserve a view during refresh and `currentData` for actions and previews that require a fresh result.                                               |
| Writes and preferences    | `lib/records.ts` builds revision requests. `lib/operations.ts` decides which successful writes invalidate findings and refresh other screens. `lib/appEvents.ts` defines the event payloads. `lib/preferences.ts` handles optional browser storage.                                                                                             |
| Record editors            | `hooks/useRecordMutation.ts` handles feedback and concurrent submissions. Positions, shift templates and holidays use `hooks/useRecordSwitch.ts` for unsaved changes and focus. The Time off list and calendar share `availability/useEntryEditor.ts` and `availability/EntryEditor.tsx`.                                                       |
| Employees and setup       | `components/restrictionTargets.ts` connects employee, template, and position views to the same restriction controls. In Rust, `target_restrictions.rs` handles revisions, duplicates, and archival. Each target module checks its own foreign key and source status. Time and shift-category restrictions have separate rules.                  |
| Calendar and schedule     | `lib/localDate.ts` handles civil dates. `lib/calendar.ts` supplies labels and workweek offsets for the schedule, policy calculations, and print view. `lib/validation.ts` associates findings with both affected shifts.                                                                                                                        |
| Board and output          | `ScheduleBoard.tsx` coordinates the grid. `schedule/Magnet.tsx` renders each shift and `schedule/useAvailabilityOverlay.ts` ranks overlapping availability and leave entries. `schedule/PrintPages.tsx` draws pages from `print_pages.rs`. `schedule/PrintPreview.tsx` renders **Weekly grid** and **Summary & log**. Rust generates the files. |
| Local commands            | `src-tauri/src/cli.rs` selects the operation and handles overwrite confirmation. Backup and export retry once using the exact path and token returned by the first attempt. Startup owns the instance and database locks.                                                                                                                       |

### Shared screen behavior

- `lib/records.ts` owns status filters and labels for archivable records.
  Positions and shift templates use `hooks/useNamedRecords.ts` to search both
  the name and display label while keeping the order returned by the desktop.
- `components/ModalDialog.tsx` handles focus, Escape and outside clicks for
  dialogs that open on mount. The owner supplies the close action, including
  any unsaved-change prompt. Print and review dialogs render in the document
  body so the app shell can be hidden during printing.
- `hooks/useWindowDraft.ts` tracks unsaved edits and writes in progress.
  A pending navigation waits for the write to finish. If the write fails,
  the manager stays on the screen with the error and can try again.
- **Who can work what** and the position and shift restriction grids use
  `hooks/useMatrixKeys.ts`. Tab enters or leaves the grid. Arrow keys move
  one cell, Page Up and Page Down move ten rows, and Home and End go to
  the ends of the row. Hold Ctrl with Home or End to reach the first or last
  cell. The grid remembers the employee and column across filters.
- `schedule/usePlanData.ts` reads assignments at the revision returned with
  undo history. It keeps the prior board visible during refresh and suspends
  candidate reads until the new assignments, employees and policy arrive.
  `PlanWorkspace.tsx` owns shift selection, navigation and the inspector.
  `schedule/BoardTopBar.tsx` is the row above the board.
  `schedule/usePlanShortcuts.ts` handles window shortcuts.
- `lib/candidateRanking.ts` puts everyone who could take a shift in one order,
  with the reasons shown beside each name. Every list of candidates uses it.
- `schedule/boardFocus.ts` describes what a tool lights up on the board: who
  stays lit, marks in cells, planned moves and sections. Stamping, open days,
  causes, typed changes, call-offs and rebuilding pass one to the same grid.
  `schedule/SwapPicker.tsx` owns search and paging for unlocked swap targets.
- `hooks/useFileSave.ts` handles backup and export results. While a replacement
  awaits confirmation, the hook holds the original write operation together
  with the destination and token returned by the desktop. Changing the schedule
  revision closes the old export dialog and invalidates its pending selection.
  A backup still running when you leave Backup reports to a screen that is
  gone. `App.tsx` shows its result on another screen, and `Backup.tsx` shows it
  if you have come back, both from the `operation` event. `App.tsx` also says
  how a restore check ended after you left, and, once the app has restarted,
  how the restore went.
- Screen styles live in `styles/screens/`, including the Welcome Guide,
  Help and Fairness. Shared controls live in `styles/components.css`.
  `styles/index.css` sets the import order and loads print styles last.

### Navigation

All routes, menu groups, Welcome Guide tour cards, Help topics and **Find**
commands derive from a single source of truth (`src/lib/appManifest.ts`),
keeping onboarding and documentation aligned whenever features or layouts
change.

- **Navigation rail** gives access to Find, Inbox, Schedule, People, Setup,
  Theme and Help. Shift cards use the time of day for their colors.
- **Find (`Ctrl+K`):** With a schedule open, opens a bar over
  the board. Type a change ("name, day, shift"), a person or a date. The board
  previews the change before you save it. A leading `?` searches Help only.
  Give one shift start or a range such as `0700–1500`. For a swap, the choices
  can include a different shift code and range after each name. A code
  next to a clock must match the same shift. Picking a person or day
  preserves the shift details already typed. Shift+Enter stages
  a change for the open schedule and never applies the queue. Closing the bar
  keeps staged changes. With the field empty, Enter applies them in order,
  pausing if a preview changes, including rest warnings and time off saved
  without moving any shifts. A paused change stays staged until it is saved
  or removed. Shift+Enter updates that change after review. Clear the field
  to type a separate command. Leaving the
  schedule or closing the app asks before discarding staged changes.
  For a date outside the open schedule, the choices show the other
  schedules' names and full date ranges so overlapping drafts can be
  distinguished.
  If several time off requests for one person have the same dates,
  open **Time off** and choose the request in **List** to approve it.
  When a choice needs a clock to distinguish shifts with the same code,
  it puts `+0d` or `+1d` before the clock to specify the schedule day or the
  following day. This also keeps a position and its hours distinct from a
  template with the same name. Find also looks up screens,
  actions and all 19 color themes. On other screens, it opens the searchable
  list. `src/typeIt/` reads the text, checks it and draws it.
- **Welcome Guide (`WelcomeModal`):** Automatically opens for first-time users
  (`welcome_completed = false`, as in a newly created database) with a curated
  starter theme picker, an auto-synced workspace tour, a live setup checklist,
  and keyboard shortcuts. Managers can reopen it anytime from **Help**, the
  bottom of **Appearance**, or `Ctrl+K`.
- **Inbox (`/inbox`):** The app opens here. Lists due drafts, finals awaiting publication, time off
  requests and an overdue backup from `lib/attentionSignals.ts`, which also
  gives the rail its count. **Other date** opens the publication form for
  the selected schedule. When a revised final has a previous staff roster,
  **Review and record** displays the changes before saving a new comparison.
  **Where you stopped** shows the shifts changed last (`lib/recentChanges.ts`)
  on a seven-day board. Switching to a decision preview and back keeps the
  selected shift. A time-off or availability change refreshes only the cover
  suggestions when the panel is visible. A schedule change refreshes the
  shifts too. Inbox stores recent edits outside the database. Starting a new
  workspace clears the list. Restoring a backup keeps only edits that the
  restored schedules still contain.
  `Ctrl+I` switches to the Inbox and back. Up and Down,
  or `K` and `J`, move between the items. The arrows scroll the page instead
  past either end of the list and while a control outside it has the focus.
- **Schedule (`/`):** Main workspace for viewing, editing, checking, exporting,
  printing, and finalizing a schedule.
  - Opens the saved **Current** schedule, or falls back to the most recent
    non-archived schedule (labeled **Most recent**) without modifying the saved
    setting. If the saved current schedule is missing or archived, a banner lets
    you clear it.
  - **Board:** Shows 1, 2, 4 or 6 weeks by person or by position, with a week
    jump selector, **Today**, a filter and **Hide unscheduled**. A window longer
    than the schedule is completed with the neighboring weeks, read-only and
    behind a divider, where the schedule's dates link to it. Pairs of weeks
    follow the two-week pay period once Rules has its start date, even when
    it starts on a different weekday than the workweek (`schedule/boardWeeks.ts`).
    The Staff board totals the visible dates in the selected schedule.
    It adds up shortfalls in each complete period on screen, even if the
    first or last period is partial. It shows a target for the whole window
    only when all its days belong to complete periods. Extra hours in
    another week do not cancel a weekly shortfall. Review identifies which
    shortfalls approved leave explains.
    Earlier hours in the first workweek count toward the overtime threshold.
    The display counts overtime earned on the dates shown. A proposed move
    checks the full workweeks it affects, including later days off screen.
    The **Open shifts** row appears whenever a shift is open.
    Scroll within a day to reach the rest of its openings. A **+1d** beside a
    shift means it starts the day after the column date.
    **Shifts filled** along the bottom gives the filled and needed shifts of
    each day, such as 5/6. Counts stay provisional until the rule check
    completes without truncation.
  - **Handoff** shows every shift of 1, 2, 4 or 6 weeks on a shared time
    axis. Select a name to see one person's shifts, or a day heading to open
    that day. **Hour by hour** uses the schedule date. **On duty** uses the
    calendar date. For example, Sunday at 0300⁺¹ and Monday at 0300 are the
    same instant. The clock can include a shift from each of those dates.
  - **Fairness** compares hours against the minimum, weekends, evenings,
    nights and preferred time of day. It includes neighboring schedules
    shown in the window and uses the same overtime calculation as Staff.
    The hours bar prorates the target across the days counted.
    A person counts as below minimum if
    they fall short in any complete period, even with overtime in another.
    The summary separates unchecked minimums and compares exact preference
    shares before rounding for display. Fairness and Review use the same
    percentage format. A dash can mean no shifts, no preference or a former
    employee whose current preference is unavailable. Only approved full
    days without a shift count as days off. Hover over a date to see the
    approved hours, including the portion of overnight leave on that date.
  - **Top row:** Undo/Redo (`Ctrl+Z`, `Ctrl+Y` / `Ctrl+Shift+Z`), **Recent
    edits**, **Call-off**, a status button (**N open** or **N to check**) that
    opens the schedule check with findings grouped by cause, **Accept**, a rule
    guide and **Recheck**, and **Review and finalize** (a full page). A final
    schedule has **Reopen as draft…** and **Print…** instead. **More schedule
    actions** holds the rest, including **Print…** (`Ctrl+P`, with a wall page,
    calendars for each person, weekly grid, summary and full shift log) and
    **Export…**.
  - In Staff view, clicking an open shift or an open day sorts
    the board by who can take it (`src/gap/`). Elsewhere a click opens the assign
    panel (`AssignmentSheet.tsx`), which also says why a shift is flagged. Both,
    and **Free staff**, take their order and reasons from
    `lib/candidateRanking.ts`. Rest, days in a row and nights include the
    neighboring week plus one day on either side. If a person works every
    day in that span, `schedule/besideShifts.ts` follows the run farther
    through the neighboring schedules. The board reuses those dates at the
    same schedule revision. Copy, import and compare refresh affected
    neighbors even when unsaved edits keep the current board open.
    **Fatigue** includes neighboring shifts in the card highlights. Its
    14-day recovery score ends on the last visible date of the open
    schedule. The board reads any earlier shifts needed to cover that
    period and the rest before its first shift when the lens is on.
    Weekly hours count only the open schedule. **Stamp** (`B`) steps through
    unlocked openings in schedule order, filtered by time of day. The tray
    shows up to 50 shifts per page. Keys `1` through `9` pick the first nine
    openings on that page. Filling a shift moves to the next opening in the
    same filter, across pages if needed (`src/stamps/useStamps.ts`). Arrow
    keys move through the openings and Tab leaves the list.
  - **Build a draft (`/?open=generate`):** A full page (`src/draft/`) that shows
    what goes into the draft, builds it, and lets shifts be locked before
    **Rebuild** plans the others again. It has the board's 1, 2, 4 and 6-week
    views, and Undo takes back one click at a time, however many shifts it
    locked. Opening the assignment panel or schedule check keeps a new draft
    once navigation succeeds. Canceling the prompt for an unsaved name leaves
    the draft undecided. Renaming, discarding and replacing a draft use the
    reviewed revision. If the original changes while its replacement is being
    built, both remain in All schedules. For a saved draft, **Lock and rebuild…** in the **⋯**
    menu opens the same page.
- **All schedules (`/schedules`):** One row for each schedule on an axis of
  months, with the publish date, how late it is and the periods nobody has
  started. **Table view** has status filters and a search by name or date.
  The chosen filter stays in the URL. **Tools** opens a new schedule for other
  dates, import, comparison, week copy and **History & analytics**.
  Legacy routes (`/schedule-editor`, `/validation`, `/generate-schedule`)
  redirect into `/`.
- **People:** **Staff** (`/employees`) is a list with one sheet per person,
  where each fact has its own **Change**, including **Never works** and **Set
  schedule**. **Can work** uses **D** for Day, **E** for Evening and **M**
  for Midnight, as do the board’s shift transitions and the appearance
  preview. Saved positions keep their own codes.
  Staff, Find, Time off and both restriction grids distinguish shared
  names across the full directory before filtering. A person keeps the
  same number when the view hides someone with the same name.
  **Who can work what** shows active staff in one table. **Time off**
  (`/availability-pto`) is a keyboard-accessible calendar for 1, 2, 4 or 6
  weeks with the requests that wait for an answer beside it, and a searchable
  list of time off and availability.
- **Setup:** **Shifts** (`/shift-templates`) draws every shift on one clock and
  opens one shift at a time to edit. With none open, the bottom bar gives the
  hours no shift covers, the hours in which more than one runs (**handoff
  overlap**) and how many shifts are active. Only active shifts count. **Weekly needs** (`/positions-coverage`)
  shows the normal week. **Change one date**, **Positions**, **Coverage plans
  and holidays** and **Who can't work a position** open from it. **Rules**
  (`/settings`) shows what a change does to the current schedule before it is
  saved. **Holidays** (`/holidays`) has a year stepper, the paired yearly
  rotation, a 12-month strip of the year's active holidays and a date preview
  that names the group working a Set A or Set B holiday. **Backup**
  (`/backup`), **Appearance** (`/settings?tab=appearance`, with 19 themes) and **About** (`/about`, with one-click copy of the data
  path and support info) complete the list.
- **Help (`F1`):** Searchable, with a one-page printable quick reference.
  **Theme** in the rail switches themes without leaving the screen.

### UI conventions

- Use `components/RecordFields.tsx` for status, display labels, notes and
  clock inputs. `RecordNameField` in `RecordControls.tsx` handles required
  names. Forms that skip native validation must check their own errors before
  saving. Text limits count Unicode scalar values after trimming.
- Appearance and Welcome render theme choices with `components/ThemeCard.tsx`.
  `components/CopyPath.tsx` provides copy feedback and selectable text if
  clipboard access fails.
- **Time units:** Durations are stored and calculated in whole minutes, and
  entered or displayed in decimal hours (for example, `7.5 h`). Exports retain
  minute columns alongside formatted `H:MM` text.
- **Themes & styling:** `src/styles/tokens.css` and `src/lib/themes.ts` define
  19 curated color themes (`system`, `dark`, `light`, 6 low-glare clinical and
  light themes, 7 focused dark themes, and 3 accessibility themes including WCAG
  AAA high-contrast and Okabe-Ito colorblind-safe). The board and handoff
  views use the text and background colors in `src/styles/time-of-day.css`.
  Draft comparisons use a shift's saved color for the border and tint, with
  text in the theme's foreground color. Fonts use native Windows system
  faces (Bahnschrift and Segoe UI Variable).
- **Finalization celebration:** Shown briefly only after a backend-confirmed,
  zero-error, zero-warning finalization. Reduced-motion mode uses a static
  display, and the outcome is always stated in text.
- **Third-party notices:** `npm run notices` regenerates
  `src/generated/third-party-notices.txt` from the Windows Rust dependency graph
  and production npm packages. The build ships it as a separate hashed file,
  which **About** fetches when the notices are opened. The package
  selector reads the generator's 78-character separators and shows the license
  shared by each group of packages. The full document remains available even
  if the package list cannot be extracted. For published
  crates that omit their license file, reviewed upstream copies live in
  `scripts/notice-supplements/`. Any package left without license text is flagged
  by the script.

---

## Stack and development setup

- **Desktop & backend:** Tauri 2.12.7 (CLI 2.12.2), Rust 1.94+ (stable MSVC
  toolchain, edition 2024), SQLx 0.9.1 with bundled `libsqlite3-sys` 0.39.1
  (SQLite 3.54.1).
- **Frontend:** React 19, strict TypeScript 6, Vite 8, React Router 8, Tailwind
  CSS 4.
- **Runtime:** Node.js 24 LTS (minimum 22.22), npm only. Windows requires
  Microsoft C++ Build Tools (**Desktop development with C++**), the Windows SDK,
  and Microsoft Edge WebView2.

The Vite dev server binds strictly to `127.0.0.1:1420`. Production builds embed
all frontend assets into the executable with no HTTP listener.

### Scripts

| Command                   | What it does                                               |
| ------------------------- | ---------------------------------------------------------- |
| `npm run dev`             | Open the desktop dev app (WSL or Windows, picked for you)  |
| `npm run dev:web`         | Start only the Vite frontend dev server                    |
| `npm run preview`         | Preview the built frontend                                 |
| `npm run format`          | Format frontend, config, and docs with Prettier            |
| `npm run format:check`    | Verify Prettier formatting                                 |
| `npm run typecheck`       | Run strict TypeScript checks (`src/` and Vite config)      |
| `npm run lint`            | Run ESLint with zero warnings allowed                      |
| `npm run build`           | Sync version, typecheck, and build production frontend     |
| `npm run rust:fmt`        | Check Rust formatting (`cargo fmt --check`)                |
| `npm run rust:clippy`     | Run Clippy on Windows with warnings denied                 |
| `npm run tauri:dev`       | Run the native Windows dev app                             |
| `npm run tauri:dev:wsl`   | Cross-compile and launch the Windows dev app from WSL      |
| `npm run tauri:build`     | Build the release `.exe` without an installer (Windows)    |
| `npm run tauri:installer` | Build the per-user NSIS installer (Windows)                |
| `npm run release:windows` | Run all local release gates, build, and generate checksums |
| `npm run notices`         | Regenerate `src/generated/third-party-notices.txt`         |

### Developing from WSL

Install `cargo-xwin`, LLVM (`llvm-rc`), Clang, LLD (`lld-link`), and the MSVC
target (`rustup target add x86_64-pc-windows-msvc`). NSIS is also needed if you
build installers rather than standalone `.exe` files.

```sh
export XWIN_CACHE_DIR="$HOME/.cache/shifthappens-xwin"
export XWIN_ARCH=x86_64

# Release executable
npm run tauri:build -- --runner cargo-xwin --target x86_64-pc-windows-msvc

# Windows Clippy check
cargo xwin clippy --manifest-path src-tauri/Cargo.toml --locked --target x86_64-pc-windows-msvc --bins --lib -- -D warnings
```

For a bundled debug executable (no Vite server):

```sh
npm run build
cargo xwin build --manifest-path src-tauri/Cargo.toml --locked --target x86_64-pc-windows-msvc --features tauri/custom-protocol --bins --lib
```

`npm run dev` (`scripts/dev.mjs`) runs `npm run tauri:dev:wsl` when it detects
WSL and `npm run tauri:dev` otherwise; either way Tauri starts Vite through
`npm run dev:web`.

`npm run tauri:dev:wsl` runs `tauri dev` via `cargo-xwin` and launches the
Windows `.exe` through WSL interop (`networkingMode=mirrored` connects to
`127.0.0.1:1420`). It uses `setpriv --pdeathsig TERM` as the Cargo runner so
stopping `tauri dev` closes the Windows process cleanly instead of invoking Wine
or leaving an orphan window. Close any installed copy of Shift Happens first,
since both share the same single-instance lock.

For Linux-only library checks in WSL (with Tauri's GTK/WebKit dev packages
installed), you can run `cargo check --manifest-path src-tauri/Cargo.toml --locked --lib`.
The desktop app itself supports Windows only.

### Verification policy

Per [AGENTS.md](../AGENTS.md), this repository has **no automated test suite**
and no testing dependencies. Changes are verified directly by reading code,
running formatting/type/lint/build checks, and exercising the app and CLI
directly.

ESLint also runs typescript-eslint's type-checked rules on `src/` and rejects
`any`, deprecated APIs, and a `switch` with no `default` that misses a case.
Rust denies `unsafe` code (`[lints.rust]` in `Cargo.toml`). Only the Windows
calls in `lib.rs`, `cli.rs` and `safe_destination.rs` and the SQLite calls in
`backup_sqlite.rs` allow it, each with a stated reason. Clippy warns on `dbg!`,
`todo!` and `unimplemented!`, which `-D warnings` turns into errors.

---

## Identity and versioning

- **App / window title:** Shift Happens (`main`)
- **Identifier:** `com.diddymoe.shifthappens`
- **Publisher:** IsoChronus
- **Program file:** `ShiftHappens.exe` (`mainBinaryName` in
  `src-tauri/tauri.conf.json`; the Cargo package stays `shift-happens`)
- **Installer file:** `ShiftHappens_<version>_x64-setup.exe` (see
  [Installer configuration](#installer-configuration))
- **Version source of truth:** `package.json`

Tauri and Vite both read the version from `package.json`.
`scripts/sync-version.mjs` syncs it into `src-tauri/Cargo.toml` and
`src-tauri/Cargo.lock` during `npm run build` and `npm version`. Change the
version with:

```sh
npm version patch --no-git-tag-version
```

Resetting a development database never changes the app or migration version.

### Keeping data across updates

A new version opens the same database only while these stay the same:

- **Identifier:** The data folder is Tauri's app-local data directory,
  `%LOCALAPPDATA%\<identifier>` (`app_local_data_dir()` in
  `src-tauri/src/lib.rs`). Tauri also stores WebView `localStorage` there, which
  caches the theme for instant first paint alongside lightweight UI conveniences
  (sidebar collapse state, board view mode, dismissed setup banner, and who was
  marked as notified in a schedule's changes); the authoritative theme and
  Welcome Guide settings live in SQLite `app_settings`. A person's notified mark
  clears when their changes differ from the ones they were told about.
  A new identifier means a new, empty data folder. The product name, program
  file name, and install folder do not affect it.
- **File names:** `shift-happens.sqlite` (`DATABASE_FILENAME` in
  `src-tauri/src/database.rs`), `shift-happens.lock`, and the
  `migration-backups`, `restore-backups`, and `restore-staging` folders next to
  it. Debug builds use a `development` subfolder instead.
- **Installer:** The uninstaller never deletes app data (see
  [Installer configuration](#installer-configuration)), and the release script
  fails if the generated installer script could.
- **Migrations:** Only add new numbered files to `src-tauri/migrations/`. Never
  edit, renumber, or remove a shipped one: startup compares each applied
  migration with the embedded copies and blocks on a checksum mismatch or an
  unknown version, which also means a database from a newer version is never
  opened (there is no downgrade). Before new migrations run on an older
  database, startup saves a verified copy to `migration-backups/`; if that copy
  fails, nothing is migrated.

---

## Desktop security

### Capabilities and IPC

- Only the `main` capability is enabled, scoped to the local Windows main
  window.
- `src-tauri/command_list.rs` supplies names to the build and handlers to
  `src-tauri/src/commands.rs`. Standard entries specify request and response
  types, a service, and an optional clock. Bare names have explicit handlers
  in `commands.rs`. `src/lib/ipc.ts` mirrors the tagged `CommandResult` contract.
  A successful command whose name starts with a write verb (create, update,
  save, stage, apply and so on) clears the shared read cache, so a write named
  with a new verb needs that verb added there.
- `build.rs` generates per-command ACL files in
  `src-tauri/permissions/autogenerated/`. These stay tracked in Git so command
  changes appear in review diffs and release builds fail if they are out of sync.
- The dialog plugin grants only `dialog:allow-save` (backups and exports) and
  `dialog:allow-open` (restore source). The frontend has **no** direct filesystem
  permissions.
- Unknown, read-only, and schedule-owned settings cannot be written over IPC.

### Content Security Policy (CSP)

- **Production:** Allows only bundled assets and Tauri's `ipc:` /
  `http://ipc.localhost` custom protocol. Remote assets, inline scripts/styles,
  `eval`, frames, and network connections are blocked. DevTools are disabled in
  release builds.
  `connect-src 'self'` lets the app fetch only its own bundled files, such as
  the license notices.
- **Development:** Adds only the exact `127.0.0.1:1420` Vite HTTP/WebSocket
  endpoint and inline styles for CSS hot reload.

### Unencrypted local storage (accepted risk)

Shift Happens does not encrypt its SQLite database, backups, or exports:

- The live database lives in the user's `%LOCALAPPDATA%` profile folder. Windows
  account isolation keeps other accounts out, and full-disk encryption
  (BitLocker) protects a powered-off or stolen device.
- Wrapping a database key with DPAPI would not stop malware running under the
  same Windows user, and would break restoring backups on another PC or after a
  Windows profile reset without adding recovery-key management.
- Adding SQLCipher would introduce OpenSSL into the Windows cross-build and
  replace the bundled SQLite engine checked at startup.
- Excel and PDF exports are meant to be shared and printed, so they remain
  standard files.

Because backups can leave the user profile, the **Backup** screen instructs
managers to store them on an access-controlled network drive or a
BitLocker-encrypted removable drive.

**When to revisit:** If the app ever stores health/accommodation details, runs
on shared/kiosk Windows accounts or unencrypted drives, routinely moves backups
off-machine (in which case add optional passphrase-encrypted backups), or falls
under a policy requiring application-level encryption.

---

## Dates, times, and text

- **No JS `Date` or UTC for schedules:** Frontend (`src/lib/localDate.ts`,
  `localTime.ts`, `localDateTime.ts`) and backend
  (`src-tauri/src/local_values.rs`) use validated, immutable local civil types:
  - Date: `YYYY-MM-DD` (`0001-01-01` through `9999-12-31`)
  - Time: `HHMM` (HTML `<input type="time">` converts explicitly to/from `HH:MM`)
  - Datetime: `YYYY-MM-DDTHH:MM:SS` (no timezone suffix)
- **Wall-clock minutes:** All shift lengths, paid hours, and rest gaps use
  wall-clock minutes with no daylight-saving adjustments.
- **Intervals:** Half-open `[start, end)`. Adjacent intervals do not overlap.
  Use `displayShiftInterval` from `localDateTime.ts` for actual shift times.
  It includes the end date whenever a shift crosses midnight.
- **Two-week periods:** Anchored to the configured two-week pay period start
  date; dates before the anchor use floor division.
- **Hours by period:** Weekly and two-week hours count each shift in full in
  the workweek and pay period of its operational date, so a shift crossing
  midnight at the end of a week counts in that week.
- **Text & ordering (`text.rs`):** Normalizes notes, enforces Unicode length
  limits, and sorts by NFC lowercase with stable ID tiebreakers.
- **Record metadata (`metadata.rs`):** Uses canonical UTC RFC 3339 timestamps
  (9 fractional digits) and precision-preserving instant comparisons for history
  and audit timestamps. Revisions must be positive integers that JavaScript
  can represent exactly. Use `next_revision` to check the limit before a write.

---

## Database and startup safety

### Storage locations

- **Installed:** `%LOCALAPPDATA%\com.diddymoe.shifthappens\shift-happens.sqlite`
- **Development:** `%LOCALAPPDATA%\com.diddymoe.shifthappens\development\shift-happens.sqlite`
- There is no working-directory, install-directory, or temp-directory fallback.
- Changing the Tauri identifier selects a new data folder. To move data across
  identifiers, back up from the old build and restore in the new build.

### Single instance

On a second desktop launch, `tauri-plugin-single-instance` focuses the existing
window. A command-line operation claims the same Windows mutex directly so
the plugin cannot forward a command and exit with a false success. If another
instance holds it, the command reports `database_busy` and exits with code 1.
A desktop launch during a command exits without opening a window. During
simultaneous starts, only the process that owns the plugin's forwarding
window proceeds. Setup also takes an exclusive OS lock on
`shift-happens.lock` in the database directory (waiting up to 10 seconds so a
restarting app's predecessor can exit cleanly). The main window is created only
after the lock is acquired.

### Startup stages and blocking rules

`startup.rs` and `database.rs` run the same guarded sequence for both installed
and development launches:

1. Resolve paths and create app-owned folders (`migration-backups`,
   `restore-backups`, `restore-staging`).
2. Apply any pending restore marker (see [Backup and restore](#backup-and-restore)).
3. Verify the bundled SQLite engine version and confirm it includes SQLite's
   [WAL-reset fix](https://www.sqlite.org/wal.html#walresetbug).
4. Inspect the existing file set read-only (with file creation disabled) and
   classify it as: `new_database`, `uninitialized_empty_database`, `current`,
   `pending`, or a blocking error.
   - **Blocking classifications** (deterministic precedence): inconsistent file
     set, access error, integrity/foreign-key failure, dirty/non-prefix
     migration history, checksum mismatch, newer/unknown migration, or missing
     migration metadata.
   - Existing databases run `PRAGMA quick_check` and `foreign_key_check`.
     Pending upgrades also run the full `integrity_check` in the same read
     transaction.
5. **New database:** On first launch in the GUI, no database is created until
   the manager clicks **Start new** (`create_database`). It builds the database
   under a private `.new-database-<id>.sqlite` name in the same folder, migrates
   it there, then moves it to the main path without replacing anything. If this
   is interrupted, no main file is left and the next startup removes the
   leftovers. **Restore backup** on the same screen
   installs a backup file instead (see
   [Backup and restore](#backup-and-restore)). Theme previews on this screen
   last for the current session. **Start new** saves the chosen theme in the
   new workspace. A restored workspace keeps its own theme. CLI development
   initialization creates the database directly.
6. **Pending upgrade:** Creates a verified pre-migration backup in
   `migration-backups/` (`pre_migration_strict`: full integrity, zero
   foreign-key violations, fsynced, read-back verified) before running embedded
   SQLx migrations. If backup fails, migration is aborted. A full disk, an
   unwritable folder or a busy database during migration has its own message.
   Old backups are never deleted.
7. **Open pool & initialize:** Sets WAL mode only when needed; opens a 4-connection
   pool verifying `WAL`, `foreign_keys = ON`, `synchronous = FULL`, and a
   5,000 ms busy timeout. Runs the single post-schema initializer transaction:
   seeds settings, 13 built-in shift templates, 11 positions, 7 weekday coverage
   templates (47 items), and 8 holidays, then validates all retained invariants
   and commits once. Existing manager edits, inactive records, and archives are
   always preserved. A built-in line added by a newer release is skipped while
   its day's built-in template is retired or SQLite would refuse it.

### When startup is blocked

The app opens a minimal recovery screen showing the reason, version, and path.
**Copy IT support info** copies those details, with any error, recovery path and
pre-migration backup path, as plain text for IT support. Domain commands remain
disabled. No automatic repair, continue, or downgrade is offered. Instead, the
manager can:

- **Save a preservation backup** (when the file is physically readable), using
  `manual_preserve` (retains foreign-key issues with a warning).
- **Restore from a backup**, replacing the blocked files after moving them aside
  into `restore-backups/`.
- **Restart and retry opening workspace** after resolving a temporary problem
  such as another program holding the database open. Startup checks run again
  in a fresh process.

### Migrations

| #    | File                                     | Tables / changes                                                                                                 |
| ---- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 0001 | `0001_app_settings.sql`                  | `app_settings`                                                                                                   |
| 0002 | `0002_employees.sql`                     | `employees`, `employee_restrictions`                                                                             |
| 0003 | `0003_shift_templates.sql`               | `shift_templates`, `employee_shift_template_restrictions`                                                        |
| 0004 | `0004_positions_coverage.sql`            | `shift_positions`, `coverage_templates`, `coverage_template_items`, `employee_position_restrictions`             |
| 0005 | `0005_availability_pto.sql`              | `availability_entries`, `pto_entries`                                                                            |
| 0006 | `0006_holidays.sql`                      | `holidays`                                                                                                       |
| 0007 | `0007_schedule_storage.sql`              | `schedules`, `schedule_assignments`                                                                              |
| 0008 | `0008_backup_runs.sql`                   | `backup_runs`                                                                                                    |
| 0009 | `0009_schedule_deletion.sql`             | `schedules.finalized_once` and triggers protecting finalized records                                             |
| 0010 | `0010_employee_shift_kinds.sql`          | `employees.can_work_day_shift`, `can_work_evening_shift`, `can_work_weekdays` (PRN backfilled off)               |
| 0011 | `0011_reopened_roster.sql`               | `reopened_roster` stores the last final revision and employee labels per slot at reopening                       |
| 0012 | `0012_availability_series.sql`           | `availability_entries.series_id` groups recurring availability dates                                             |
| 0013 | `0013_roster_publication.sql`            | `roster_publication` stores the current publication date                                                         |
| 0014 | `0014_published_roster.sql`              | `published_roster` and `published_slots` retain the last shared schedule                                         |
| 0015 | `0015_date_coverage.sql`                 | `date_coverage` stores headcounts that differ from the resolved template for a specific date                     |
| 0016 | `0016_set_schedules.sql`                 | `set_schedules` and `set_schedule_shifts` store each employee's weekly or two-week set schedule                  |
| 0017 | `0017_extra_shifts_and_import_names.sql` | Extra shifts with no coverage line; saved rosters keep shift facts; `import_name_links` remembers imported names |
| 0018 | `0018_position_codes.sql`                | Built-in Buyer, Midnight / Night Shift, Project and ORTHO & OR get the display labels B, M, P and OR             |
| 0019 | `0019_accepted_findings.sql`             | Warnings accepted for one schedule, each with an optional note; deleted with the schedule                        |
| 0020 | `0020_removed_shift_positions.sql`       | `published_slots` and `reopened_roster` retain the position ID and name of a removed extra shift                 |

### Settings

Eight settings are editable by the manager (each guarded by optimistic-locking
revision checks):

1. `workweek_start_weekday` (default `sunday`)
2. `two_week_period_anchor_date` defaults to `null`. Generation requires it
   when any active employee has a two-week minimum, maximum or set schedule.
   If the date falls on a different weekday from the workweek start, two-week
   limits and weekly overtime do not line up. Rules warns but allows the save.
3. `max_consecutive_workdays` (default `5`, range `1–31`)
4. `quick_turnaround_rule_enabled` (default `true`)
5. `minimum_rest_minutes_between_shifts` (default `600` = 10 h, range `0–2880`)
6. `theme_preference` (default `dark`; 19 supported themes: `system`, `dark`,
   `light`, `clinical-calm`, `paper-sepia`, `catppuccin-latte`,
   `rose-pine-dawn`, `solarized-light`, `everforest-light`, `nord`,
   `catppuccin-mocha`, `tokyo-night`, `gruvbox-dark`, `rose-pine`,
   `solarized-dark`, `dracula`, `high-contrast-dark`, `high-contrast-light`, and
   `colorblind-safe`)
7. `welcome_completed` (default `false`; opens the Welcome Guide automatically
   on first launch until dismissed or toggled in Appearance)
8. `publication_lead_days` (default `null` = no reminders, range `0–365`; how
   many days before a schedule starts it should be finalized. It only drives
   reminders and never blocks finalization)

Read-only settings expose the holiday rotation start year (`2026`), weekly
overtime threshold (`2400` min = 40 h), wall-clock date/time policies and the
selected schedule (`current_schedule_id`).

---

## Employees and restrictions

`records.rs` defines shared record IDs, revision requests and status filters.
For updates and archives, `mutate_record` accepts the normalized input before
opening a SQLite write transaction. Each service checks revisions and its
own dependencies inside that transaction. `Change::Saved` commits and
`Change::Unchanged` rolls back. Schedule edits use `schedule_write.rs`
separately to coordinate history and restore.

**Import roster** reads the first visible worksheet of an unencrypted XLSX
workbook, a UTF-8 CSV or TSV file, or pasted spreadsheet rows. The limit is
1,000 employees and 2 MB. Before a workbook is read, `workbook.rs` unpacks each
of its zip entries once, keeping nothing, and refuses one with more than 1,000
entries or more than 100 MB unpacked. Use text values with the header shown
below. The workbook reader converts whole numbers to text and rejects
formulas, dates, decimals, TRUE/FALSE and error values.

```csv
First name,Last name,Display name,Employment type,Holiday group
```

Leave display name blank to use the full name. Employment type accepts Full-time,
Part-time or PRN. The last column accepts A, B or None and may be omitted.
Preview checks both full and display names, including archived employees and
earlier valid rows. Decide each match explicitly. Invalid rows are skipped.
Returning to the same source keeps corrections and checks for matches again.
Edits still awaiting **Re-validate edits** block import until they are checked.
The commit rechecks names inside a single immediate transaction, uses the same
defaults as manual creation, and only adds active profiles. Check eligibility
and hour rules before generating.

- **Employment defaults:**
  - **Full-time:** 40 h (2,400 paid min) per workweek; explicit availability not
    required.
  - **Part-time:** 40 h (2,400 paid min) per two-week pay period; explicit
    availability not required.
  - **PRN:** No default minimum and no blanket availability requirement. New
    PRN employees start without **Weekdays** (see below).
- **Can be scheduled for:** Day, evening, and night shifts (matched against the
  template's time of day; night means the template's night flag), weekdays,
  weekends, holidays, and ORTHO & OR. A missing shift-kind, weekend, holiday, or
  ORTHO & OR capability is a hard exclusion. Without **Weekdays**, automatic
  scheduling only assigns the employee on ordinary non-holiday weekdays when
  entered availability covers the full shift; weekend and holiday rotations
  work as usual. Migration 10 starts every existing employee with day and
  evening shifts and weekdays on, except PRN employees, who start with weekdays
  off so they're scheduled exactly as before.
- **Staff** and the schedule use **D** for Day, **E** for Evening and
  **M** for Midnight. `lib/timeOfDay.ts` supplies the letters and their
  tooltips. The **M** tooltip reads **Midnight**. A shift's separate night
  flag determines whether it counts in night totals.
- **Staff** compares hours or shift counts with each complete week or
  two-week period in the current schedule. Excess in one period cannot
  cancel a shortfall in another. Staff marks minimums it could not check,
  including two-week minimums without an anchor date. The usual-week grid
  groups assignments by shift category for restrictions. A day shift with
  the night flag still counts toward nights and requires night capability.
- Changing an existing employee's type preserves their current hour rules; use
  **Reset to defaults…** to preview and apply the new type's minimum and
  availability defaults (blocked if a retained maximum would conflict).
- **Weekend rotation:** Picking a Sunday normalizes to the preceding Saturday;
  weekdays are rejected. Every-other-weekend parity works before and after the
  selected weekend.
- **Restrictions:** Employees can have shift-type (`day`/`evening`/`night`) and
  recurring weekday/time blocks (an end time earlier than start time runs into
  the next day), plus shift-template and position exclusions. The full-day
  weekday setting is stored as `0000–2359` and ends at midnight, including
  the last minute. Other end times remain exclusive. The weekly matrix
  compares active weekday blocks with the active shift templates of each type,
  using the scheduler's overlap rule, and shows each day as **Open**, **Partly
  blocked** or **Blocked**. Capacity excludes shift types and weekends that
  the employee cannot work. The slot count includes only open slots. The
  warning counts days with at least one open or partly blocked slot.
  Clearing a block that has a note makes it inactive instead of archiving it.
  The position grids exclude staff without ORTHO & OR training from that
  position. The shift grid checks the time category and night flag. Counts
  also exclude explicit blocks for the position or shift. Dates, hours and
  the other scheduling rules are checked when assigning an actual shift.
- **Archiving:** Archiving sets a record inactive permanently (no unarchive) and
  keeps historical references intact. All mutations require the expected
  revision; normalized no-change saves keep metadata unchanged.
- **Deleting an employee (`delete_employee`):** Permanently removes an employee
  (active, inactive, or archived) who is on no schedule, together with their
  availability, PTO, restrictions, set schedule and saved import names.
  The preview (`confirmed: false`) counts these records. Anyone on a schedule
  that was ever finalized is retained
  (`finalized_schedule_retained`; archive instead), matching schedule deletion.
  This includes employees still listed in the saved final or published
  roster after reassignment, and schedules predating migration 9.
  Anyone on a never-finalized draft is blocked with the draft names (`active_dependencies`)
  until they are taken off it or the draft is deleted. Shift rows keep their
  `ON DELETE RESTRICT` foreign key. The deletion transaction also checks the
  saved rosters, whose historical employee IDs have no foreign key.

---

## Shift templates and paid time

- `shift_time.rs` is the authoritative calculator (with matching SQLite check
  constraints):
  - Start and end times are `HHMM` and must differ; end before start crosses
    midnight once (elapsed range `1–1,439` minutes).
  - **Lunch rule:** Shifts of 8 hours (`480` min) or longer deduct exactly 30
    unpaid lunch minutes; shorter shifts deduct 0. An 8-hour shift therefore has
    7.5 paid hours (`450` min).
  - **Double shifts:** Time that two of a person's shifts share is paid once
    (`paid_once`). The later shift, or the shorter on a tied start, loses the
    shared minutes; each shift keeps its own lunch, and a shift inside another
    adds nothing. A T3 (0900–1730) and T4 (1500–2330) double is 14.5 hours on
    site, less two lunches: 13.5 paid hours. A T1 (0645–1515) and T4 double
    is 15.75. Every hours total applies this rule, including generation,
    editor analysis, validation, the board, fairness, Fairness history,
    Compare drafts, the boundary review and the dashboard's employee list.
    Fairness and individual print calendars include a day on each clipped
    edge of a schedule when calculating shared pay. Those adjacent shifts
    do not appear in the selected dates or add to their totals. A shift's
    own label still shows its full paid hours.
- Thirteen built-in shift templates are seeded with immutable `seed_key` values;
  manager edits, inactive flags, and archives are preserved across startups.
- Board colors are decorative; shift category and flags always have text labels.
- Retiring a shift template, position, or coverage template checks active
  coverage dependencies in one transaction and blocks if active items depend on
  it.

---

## Positions and coverage

The app calls a coverage template a **coverage plan** and a shift template a
**shift**. The code, the database and this reference keep the original names.

- **Built-in defaults:** Eleven department positions and seven default weekday
  coverage templates (47 items total across Monday through Sunday, including
  weekday, weekend, and overnight coverage). Buyer (0700–1530, 8 paid hours)
  is covered Monday through Friday. Project (0900–1730) is selectable but has
  no default coverage. Positions with longer names carry the department
  schedule's codes as display labels: B (Buyer), M (Midnight),
  P (Project) and OR (ORTHO & OR). Migration 0018 adds them to existing
  positions that still have the built-in name and no label. Startup adds missing
  positions and keeps saved names and labels, including blank labels. A blank
  label on an unchanged built-in position uses its default code in setup,
  Quick Add, previews and the schedule. Renamed positions use their new name
  when the label is blank. The board, exports, coverage history and undo
  messages apply the same rule to the names saved with earlier shifts.
  When positions share a label, the board and reports use the position
  names to distinguish them. Short labels never replace the position ID
  when matching records.
  Exports otherwise keep the wording each shift was saved with. Overnight shifts
  record explicit day offsets so shifts crossing midnight or starting just
  after midnight stay linked to their operational day.
- **Day offsets:** Each coverage item stores explicit start/end day offsets
  (`0, 0` same day, `0, 1` ends next day, `1, 1` starts next day), sort order,
  and required count (`1–100`). Elapsed time must match the linked shift
  template.
- **Weekday defaults:** Exactly one active, populated default template must
  exist for each of the 7 weekdays. Manager-created alternatives start as
  non-default; **Set as default** swaps defaults atomically. You cannot empty,
  deactivate, or archive a weekday's active default until another populated
  template replaces it. In **Weekly needs**, saving a shift taken down to zero
  asks for confirmation before permanently archiving that line.
- **Holiday custom templates:** Used only when explicitly linked by a holiday;
  they never become normal weekday defaults.
- **Change one date** shows the holiday and the template that applies to an operational
  date. Set any existing line to 0–100 staff by typing or with its − and +
  buttons; changed lines are highlighted and tagged default → new. Zero omits
  that line, and the day must retain at least one required shift. **Show only
  changes** filters the table and **Restore default** removes the exception. A
  line edited while the filter is on stays listed, even back at its default,
  until the filter is turned off or the edits are reset or discarded.
  New drafts and week copies use the adjusted counts. Existing rosters retain
  their snapshots.
  If a changed line, its shift, the resolved template or the holiday identity
  changes, generation stops for that date. Review the new default, restore it
  and reapply any counts that still belong. Edits that cannot change what a
  count means keep the exception: a shift's name, label, colour or notes, and
  a line's label, notes or order.

---

## Availability and PTO

- The calendar shows 1, 2, 4 or 6 weeks for everyone, with time off and
  availability on the same rows. The kind is chosen for each new entry, both
  after dragging across days and in the list. **Hard block** remains a separate
  choice for availability.
  A link with `employee=<id>&start=<YYYY-MM-DD>` opens the calendar at that day
  for that person, even if the page is already open. Adding `end=<YYYY-MM-DD>`
  fills in the date range for **+ Add time off**. Inbox links use
  `request=<id>` to distinguish requests starting on the same day. A request
  takes precedence over the end date. The page removes `start`, `end` and
  `request` from the address after reading them.
- Requests beside the calendar, rows in the list and the Inbox all offer
  **Approve** and **Deny**, and **Undo** restores the request. An answered
  request keeps its **Undo** until you leave the page or switch to the list.
  The calendar merges saved answers into the dates on screen. For requests
  separated by long gaps, calendar and Inbox reads can specify ordered,
  disjoint `date_ranges`. Each range includes both dates. An overnight entry
  ending at midnight does not extend into that day. The paged list reads
  one continuous range at a time.
- On the calendar, arrows move between people and days. Shift with Left or Right
  selects dates for one person. Enter adds an entry for the selected days. F2
  focuses existing entries, Up and Down switch entries and Escape returns to
  the cell. Staff names share the grid's single tab stop: Left from the first
  date reaches the name, and Enter there opens the employee.
- New availability entries can repeat on selected weekdays in a range of up to
  370 days. Uncheck exceptions before saving. The command writes each date as
  an independent record in one transaction, so the schedule engine, backups
  and single-date edits all use the existing entry model.
  `availability_pto/series.rs` handles creation, preview and edits to the
  remaining dates. Saving rechecks the preview's ordered IDs, dates and
  revisions under the write lock. A changed series splits at the edited date.
- **Details** opens the PTO form. Affected shifts are read from
  non-archived drafts and finals for the selected employee. The query includes
  prior-night starts and checks actual, half-open civil intervals. A shift
  ending when PTO starts does not conflict. Closing an edited form or opening
  an affected shift prompts before discarding changes. Approval leaves
  assignments intact. The Inbox names the affected shifts and their dates but
  offers no replacements, so it calls `get_pto_impact` with `countOnly`, which skips the replacement
  options.
- **Approve the N with nothing to move** takes only requests with no shift to
  move that overlap neither approved leave nor each other. The calendar and
  Inbox flag requests that overlap the same person's approved time off.
  **Move here** excludes those intervals, including overnight spillover, and
  rechecks the person's shifts and approved leave before moving a request.
  Each approved or denied card keeps its own **Undo**.
- PTO review lists shifts with no eligible replacement first. Each roster is
  evaluated separately. The count includes candidates who may need manager
  confirmation and excludes employees already working an overlapping shift.
  When moving leave to another employee, the preview excludes the saved
  version of that entry so it can consider the original employee for cover.
  Expand a shift to see up to eight names. **Shared** means another affected
  shift overlaps and lists the same person. Locked shifts and incomplete
  calculations are labeled separately. **Cover…** rechecks the options
  before assignment.

- Separate tables (`availability_entries`, `pto_entries`) and UI sections.
- Full-day entries have no times. Partial-day entries repeat the same clock
  window on every date in the range; an end time before start time runs into the
  next day.
- **How entries affect scheduling:**
  - **Blocks (hard):** Approved PTO, Unavailable, Hard block. Positive
    availability never overrides a hard block.
  - **Soft warning:** Requested PTO.
  - **Soft preference:** Preferred (evaluated on the actual civil days touched).
  - **Coverage:** Available (back-to-back windows coalesce before checking full
    shift coverage).
  - **No effect:** Denied or canceled PTO.
- `entry_intervals.rs` expands only bounded source-date windows (including
  prior-day overnight carry-in) and shares the 250,000-interval expansion budget
  and 250,000-row source budget with `RestrictionIndex`. Exceeding a limit fails
  closed with no partial result.
- `availability_rules.rs` uses the parsed intervals from `availability_pto.rs`.
  It checks duplicate IDs within each table before filtering inactive entries.

---

## Holidays

- Supports four date rules: fixed annual date, 1st–4th weekday of a month, last
  weekday of a month, and one-time exact date. Annual February 29 is rejected
  (use a one-time date instead). Observed/substitute days are not generated.
- The timeline and holiday matrix request up to two following years from
  `list_holidays`. The scheduler resolves all dates from the same saved rules.
  The matrix stops at 9999 and shows no group in years without an occurrence.
  Inactive and archived dates have no assigned group. The links under the
  rotation show the active staff counted in each group.
- **Built-in seeds (8):**
  - **Set A:** Memorial Day, Labor Day, Christmas Eve, New Year's Day
  - **Set B:** July 4th, Thanksgiving, New Year's Eve, Christmas Day
- **Rotation:** Employee groups A and B swap Set A / Set B each year relative to
  `holiday_rotation_start_year` (2026), by the holiday's calendar year. The
  groups swap on January 1, so with the built-in sets one group works both New
  Year's Eve and the New Year's Day after it; putting both in the same set
  splits them. Holidays with no set have no group requirement; employees with
  no group match neither set.
- **Collisions:** Two active holidays landing on the same date are allowed to be
  saved (and flagged in the collision preview and the month strip), but **block
  schedule generation** until resolved.
- Active holidays using custom coverage block retirement of their linked
  holiday-custom template.

---

## Schedules, editing, and finalization

### Storage and snapshots

- Schedules store an immutable date range and a version-1 generation settings
  snapshot (generator version, settings/revisions, per-day coverage selection,
  and `expected_assignment_count` in `1..=100,000`).
- Each assignment row snapshots its coverage, position, shift times/policy,
  holiday info, and assigned employee display name so historical schedules
  remain readable even if source records are later renamed or archived.
- `list_schedule_assignments` checks `expected_revision` when supplied. It
  reads the full schedule or accepts one filter. `employee_id` returns that
  person's shifts in start-time order. `carry_in_date` returns shifts on the
  preceding active final's last schedule day that end after midnight,
  including openings. `date_range` takes two inclusive operational dates.
  `dates` takes up to 370 operational dates, which can be disjoint. Both
  return rows in board order. Time off and **Where you stopped** use
  `listAssignmentsOn` to request the dates they need once per schedule.
- Shared position codes resolve across the whole schedule, including open
  shifts. A nonempty partial result uses one extra query for distinct
  position snapshots. `roster_position_label` supplies the name when
  different positions share a code, with a number if names still match.
- All schedule writes serialize through one process-wide async coordinator and
  `BEGIN IMMEDIATE` transactions (`schedule_write.rs`).

### Cross-schedule review

Finalize offers a separate advisory check for active final rosters that end
the day before this schedule or start the day after it. A unique match is
preselected. Multiple matches require a choice for that side to be included.
Each read checks the final roster revision and retrieves up to seven days
of shifts. If a person worked all seven days, a second read checks how far
their run extends. The review compares actual intervals and rest gaps, labels manual
overrides and adds paid minutes by operational workweek. A split week shows
draft, final and combined hours separately. Missing days may leave incomplete
totals. These checks leave generation, existing warnings and blockers unchanged.

### Replacement, comparison and reuse

- `loadReviewedAssignments` in `lib/validation.ts` pairs revision-checked
  assignments with a separate validation read for Compare drafts and the
  previous final in On Duty. It rechecks the schedule after both reads so
  a changed or archived schedule cannot supply the combined result.
- **Assignment candidates** include every applicable rule label and eligibility
  decision. The list includes up to 1,000 detailed findings. When a candidate's
  details exceed the remaining space, expanding that candidate loads their
  evidence separately. Review checks unlocked open shifts together against
  one roster and schedule revision. Each shift is evaluated independently.
  A group covers at most 1,000 shifts and 1,000 shift/employee pairs, or
  a single shift for a larger roster.
  Saving always evaluates the assignment again.
- **Cover a call-off** finds shifts whose actual intervals overlap the selected
  employee's absence, including overnight work. **Whole day** and **3 days**
  count shifts that start in those days. A link from time off checks that the
  shift still belongs to that person. The clock shows who is working without
  the missing person. **Yes** saves through the assignment editor and accepts
  the warnings shown beside the name. A new warning is asked about. Recording
  sick time off saves the approval and the shift change together. With that
  option selected, whole days include shifts that started the night before
  and overlap the approval. Inactive employees' shifts can still be covered,
  but recording new approved leave requires an active employee. Undo affects
  only the shift and cannot put someone back during approved time off.
  Locked shifts must be unlocked and final schedules reopened.
  The list shows 50 people at a time. Who said **No** or **No answer** is kept
  in memory only, and cleared when the shift is filled, the call-off is closed
  (including Escape or its toolbar button) or the app closes. Projected hours and rest cover the open schedule. Check
  adjacent rosters during finalization.
- **Compare drafts** accepts two active drafts with identical date ranges.
  It reads assignments and current validation for each, then checks revisions.
  Applying a change refreshes the affected draft and the view behind the dialog.
  Multi-slot shifts show their slot number. Identical extra shifts match one
  for one across drafts. Other extras for the same employee, time, position
  and template appear side by side. A changed position name or shift color
  counts as a difference even when the short code stays the same. Differences
  in saved notes count as changes. The comparison links to the shift for the note text.
  **To check** matches the Issues panel. It leaves out accepted warnings,
  warnings that time off explains, and open shifts, which have their own count.
  Uncovered hours count missing people multiplied by the interval duration.
  An employee counts once per interval. Incomplete validation produces
  provisional totals. Shift links open a draft without setting it as current.
- **Fairness history** reads daily totals by employee from selected final
  rosters, including archived finals when selected. Both the UI and backend
  reject overlapping selections. The window is a 4-, 8- or 12-week preset
  or a custom range; the UI and `history_ranges` both cap it at 366 days,
  which also bounds the number of finals. Coverage history uses the same
  window. Missing dates are listed for the selected window. Hours represent
  scheduled paid time; time a person's shifts share is paid once, also where
  finals meet. Peer filters use current
  eligibility and employment type. There is no adjustment for contracted hours.
- **Copy a week** creates a separate seven-day draft starting on the same
  weekday as the source week. It appears in a schedule's menu when the
  schedule spans at least seven days and uses that schedule as the source.
  The destination uses current coverage, including
  holidays. Matching uses day offset, coverage item and slot index, then checks
  position, shift template, times and offsets. The generator rechecks each
  assignee against work already copied. Hard conflicts and requested or
  approved PTO leave slots open. The preview lists warnings and exceptions.
  If the name on the new roster differs from the source, the preview shows
  both labels and includes the change in the confirmation token.
  Notes, locks and time-off records stay behind. `create_week_copy` recomputes
  the plan under the schedule write gate and checks the source revision and
  preview token before saving. The current schedule selection stays unchanged.

### Schedule import (`schedule_import.rs`)

**Import a schedule** on All schedules turns an Excel grid into a new draft.
The grid has one row per person, one column per date and position codes in
the cells. The size check unpacks and discards each part of the workbook.
The importer uses cell values, merged cells and fill colours. It ignores
comments and notes.

- **Reading the workbook** requires an unencrypted XLSX of at most 2 MB with
  up to 20 visible worksheets and the same zip limits as roster import.
  Each sheet can have up to 200,000 cells. Formatted blanks count even
  outside the grid. Values beyond row 300 or column 128 disqualify that
  sheet. The importer skips hidden sheets and chart sheets.
  Unless the manager picks a sheet, the importer tries each visible
  worksheet in order and uses the first valid grid. If none qualifies, it
  reports the first error in a recognized grid. If no sheet has a recognized
  grid, a read or size error takes priority over a missing header.
- **Dates** must run consecutively. The header is the longest run of at least
  seven days in the top 30 rows. Excel must save the calculated values of
  date formulas. A full date in the header fixes the calendar for every
  column, even if the sheet title suggests another year. A gap, repeated
  date or conflicting day number in that run disqualifies the grid. The
  importer treats Excel dates through 1904 as day numbers.
  Headers containing day numbers must agree with the month labels and rows
  of three or more weekday labels in the three rows above them.
  For a header of day numbers alone, a year the sheet mentions wins.
  Next come dates and then weekday labels in the row below the header,
  a stored Excel date above it, then a date in a caption or sheet name.
  Captions can use `M/D/YY`, `M-D-YYYY` or `YYYY-MM-DD`. Without month
  labels over the days, the importer then looks for a month named
  in the sheet name, the cell before the first day or a title. Ties
  favour matching month and year pairs, then a weekday such as Mon above
  the first day. Across New Year, matching both years beats matching one.
  The last tie goes to the dates nearest the local day the sheet was read.
  Review and creation reuse that reference date even after midnight.
- **Names** come from the nearest column to the left of the dates headed
  Name, Full name, Employee, Staff, Employee name or Staff name. Without
  one, the importer uses the column just before the first day.
  Days merged along a row all hold its value. Repeated date and weekday
  headings do not count as people or blank rows. A different month or year
  above the names or day columns starts a separate schedule even if its day
  numbers repeat. The names end at "Open", at a label with `=`, at two rows
  without a name or at a row of other dates. Up to "Open" or the `=` label,
  the dialog lists skipped rows containing a position or PTO code by number.
- **Cells:** A code is a position name or display label, or a short code:
  B (Buyer), P (Project), M (Midnight) and OR (ORTHO & OR).
  Renaming a built-in position drops its original short code unless the
  display label still supplies it. A code
  ending in T, such as T1T, is that position. A cell with several codes is a
  double (or more), with each shift at its own time: any combination works,
  such as `T1/T4`, `T2/T5`, `T3/T4` or `T3/T5`. `/`, `\`, `+`, `,`, `&` and
  `;` part codes. Spaces and hyphens do too (`T3 T5`, `T3-T5`), but only
  when every word is a code, so a note such as "T1 per Jane" is listed as
  unknown. The longest run that names a code wins, so a name holding a
  separator, such as "ORTHO & OR" or "T1+", still matches. For example,
  `T1+/T4` keeps the plus on the first code. A code written twice in
  one cell is one shift. Codes ignore case and spaces. A code that more than
  one position goes by matches neither and imports nothing. The dialog names
  it, even as one word of a cell such as `T3 T5`, so a position can be
  renamed. Codes come first, then the fill: blue is a day off and grey is
  unavailable. Other colours and very pale tints are decoration. So is a pale
  blue or grey along most of a day's column or most of a row. Most means
  three quarters. A column counts the rows that hold a fill or letters, so
  not totals. A row leaves out shaded columns and stronger fills, and keeps
  its days off when all its codes stand outside the shade. A row left with
  nothing but shading is not listed. OFF and blank cells import nothing
  unless a blue or grey fill marks time off or unavailability.
  PTO marks a day off. A position that also uses OFF or PTO makes that
  code ambiguous. Review flags it and skips it, including the cell fill.
  Dates, times, Boolean values and errors are always unknown, even if the
  displayed text matches a position. A row holding only those values is
  skipped. A day cell longer than 120 characters after whitespace cleanup is
  also unknown. No part of that cell becomes a shift. Shared names and short
  codes are flagged before trying shorter matches or using the fill.
- **Matching names:** Labels can have up to 120 characters. A remembered
  name wins, then one active employee whose
  first, display or full name equals the label. Otherwise the dialog suggests
  up to five people: first a name that matches once notes in parentheses and
  a suffix such as `-PRN` are dropped, then initials, name prefix or
  Jaro-Winkler similarity (0.9 or more). Saved and same-name matches start
  connected; every other name waits for a decision. Staff who share a display
  name are told apart as on the board. The manager can split a
  row's dates between people, connect dates to a new employee, or skip them.
  Changing the sheet or the file asks before discarding matches made by hand.
- **Placing shifts:** Each shift fills a free coverage slot for its position
  and date first. Project days always become extra shifts, and so does a
  shift with no free coverage line. An extra shift is timed by that day's
  coverage for the position, else the position's most common coverage shift,
  else a shift template named after it. Coverage timing includes its start day,
  so an extra Wednesday Midnight starts on Thursday. A day with no coverage slots cannot
  take an extra shift. Days off become approved PTO and unavailable days
  become availability entries, except days that requested or approved PTO or
  a full-day unavailable entry already covers. When an imported shift covers
  part of the day, only the rest is recorded, and nothing if the day already
  holds any time off, so importing a sheet again adds nothing twice. A shift
  in the middle of the day leaves two entries that count as one day, and a
  shift the review blocks does not shorten the day. When two
  rows connected to one person both mark a day off or unavailable, the
  first row's mark is recorded once. Slots nobody fills stay open.
- **Review:** `preview_schedule_import` runs the whole import in a
  transaction, checks every imported shift as a manual edit would and rolls
  back. It lists the counts, each person's shifts and each issue: not
  imported, no shift time, no coverage, unknown or shared code, or a rule warning.
  An issue on a row split between people names whose day it is. Review omits
  overlap and same-day warnings between shifts in a single cell. It still
  reports conflicts with shifts in other cells, including on another row
  for the same person. The editor shows all conflicts. Blocked coverage shifts stay open and
  blocked extra shifts are dropped. Like generation, the import needs the
  two-week pay period start when an active employee has a two-week rule or
  set schedule.
- **Saving:** `create_schedule_import` repeats the import under the schedule
  write gate and refuses a result that differs from the preview token. The
  preview includes each matched employee's current first, last and display
  names. Changing any of them requires another review.
  Imported shifts are saved as manual shifts, so the editor checks them as
  the review did. New employees start with weekdays on, without explicit
  availability. Placing a new employee in the built-in Midnight or ORTHO & OR
  position enables the corresponding eligibility. A shift marked as a night
  shift also enables nights. Position names alone never grant either.
  The importer saves a row label in `import_name_links` when the label
  alone would not identify the chosen employee. Skipped rows and dates
  do not affect saved links. Connecting a remembered name to someone else
  replaces the link, even when that person's own name matches. A split row
  keeps its saved link only if the original employee still receives dates.
  A name used on several rows for different people loses its link. Review
  lists the links to remove. If a saved match changes before confirmation,
  the manager must review the import again. The employee profile lists
  saved names and **Forget** removes one (`list_import_names`,
  `remove_import_name`). A forgotten label still connects automatically
  if it matches exactly one active employee.

### Lifecycle rules

- **Draft:** Editable. Can be renamed, edited, finalized, archived, or (if never
  finalized) deleted.
- **Final:** Read-only. Requires explicit confirmation to reopen as draft.
  Reopening replaces the previous comparison baseline in the same transaction.
  **More schedule actions → Changes since last final** lists removals,
  additions and newly open shifts. It remains available after finalizing
  again. Like **Changes since publication**, it compares employee IDs by
  assignment slot and ignores notes and locks. Both reports match people
  and openings one for one across equivalent numbered slots on the same
  coverage line and date. Moving between those slots leaves staffing
  unchanged. So does removing and adding back an extra shift with the same
  person, times and position ID. The reports show changes to position labels
  and staff copy names or numbers separately. Adding a second position
  called B can change the original B to Buyer on the staff copy. Messages
  distinguish positions across both schedules. For extras removed before
  migration 0020, the position ID is unknown. Both reports keep the removal
  and addition visible even if their labels match and explain why they
  cannot verify the original position labels.
  Only the most recent reopening is retained. Older history cannot be
  reconstructed for schedules already reopened before migration 0011.
- **Archived:** Permanently read-only (can still be viewed, validated, printed,
  and exported). Archiving the current schedule clears the current selection in
  the same transaction.
- **Deletion (`delete_schedule`):** Only drafts that were **never finalized**
  (`finalized_once = 0`) can be deleted, preserving finalized schedules as
  payroll/hours records (29 CFR 516). Drafts created before migration 9 are
  treated as `finalized_once = 1` conservatively. Database triggers enforce this
  rule in storage.

Lifecycle changes in `schedules.rs` use `commit_lifecycle` to clear undo
history after a successful commit while the schedule write guard is held.
Canceled, failed and unchanged operations keep the existing history.
Saving a name or schedule notes updates the board from the returned schedule.
The shift list and validation results stay current because neither field
changes a shift or a rule input.

### Manual editor (`schedule_editor.rs`)

- `editor_analysis/findings.rs` lists the warnings for incoming employees.
  Shortfall and PTO previews check that list without building detailed evidence.
  Swap analysis checks both incoming employees against the vacated workload
  before considering the net change for each outgoing employee. The hours
  shown from before the swap still include the shift the person gives up.
  When both shifts belonged to one person, the editor compares the original
  workload with the result of removing both shifts together.
- The swap picker uses the selected shift's candidate list to check incoming
  staff. For a staffed shift, `get_swap_target_blockers` checks the current
  holder against the return shifts in one roster read. Hard restrictions
  appear separately from overlaps and other warnings. If that read fails,
  the picker explains which check is missing. Saving rechecks both shifts.
- Supports assign, mark open, note, lock, unlock and swap. The editor and
  writer use `EditableTarget::changes` to distinguish unchanged values from
  edits that require an unlock. A swap checks both assignment revisions and
  advances the schedule revision once in the same transaction.
- A domino swap uses `edit_schedule_assignment_pair` to assign two unlocked
  shifts to two different employees the same way, with one confirmation.
  Suggestions include moves that would resolve a short rest. They subtract
  the shift being covered before checking rest, overtime,
  consecutive workdays and the weekly or anchored two-week hour limit.
  The editor checks the covering employee separately before showing the move.
- When estimating a minimum shortfall after a swap, the replacement shift
  earns credit only in its own minimum period. If it overlaps a retained shift
  in the vacated period, the estimate also accounts for any paid minutes that
  shift loses. An assignment-count minimum still counts shifts by schedule date.
  Removing a shift can restore pay to another shift. The editor checks for
  increased overtime or hours above a maximum in each affected period.
  Adding a shift can reduce pay in another period and worsen a shortfall.
- **Hard blockers (cannot override):** Approved PTO, unavailable/hard blocks,
  missing blanket explicit availability, employee/shift/position restrictions,
  missing day/evening/night/ORTHO & OR/weekend/holiday capability, locked
  shift, or inactive/archived employee.
- **Confirmable warnings:** Requested PTO, preferences, off-rotation weekends,
  holiday group mismatch, missing weekday availability (employees without
  **Weekdays**), worsened previous employee minimum shortfall, overtime,
  exceeding maximum paid hours, second shift on the same day,
  consecutive-workday limit, and overlapping shifts (double shifts).
- **Extra shifts:** `add_schedule_shift` adds a one-off shift to a draft day,
  open or for one employee, with the usual warning confirmation. It has no
  coverage line and copies the day's coverage and holiday facts from that
  day's slots. With `starts_next_day`, the whole shift falls on the day after
  its schedule day (offsets `1, 1`), like a 0015–0700 Midnight; a shift that
  runs past midnight is refused. The form offers this choice as **Timing** and
  starts with the choice the roster already uses for that shift: the one on
  that day, or else the first one in the roster, preferring the same position.
  In **Quick add**, full names and position codes take precedence over
  shift display labels. A remaining AM or PM limits the start to before noon
  or noon and later. Morning and afternoon also exclude night shifts.
  Explicit times must fit the shift, including both ends
  of a time range. `+0d` selects the schedule day and `+1d` selects the
  following day. An overnight shift cannot start on the following day.
  Conflicting dates or a shift that cannot be identified
  leave the corresponding field empty until the user clarifies the text
  or picks a value.
  Generation never makes one and Copy a week leaves it out.
  `remove_schedule_shift` deletes only these shifts; coverage slots are marked
  open instead. Both restart the undo history.
- **Rest and recovery:** Managers can assign shifts by hand to cover call-offs
  without a rest or recovery check. Validation measures rest between generated
  shifts, skipping manual assignments (`assignment_source = 'manual'`).
  Overlapping generated shifts form one stretch of work. Rest runs from its
  latest end to the next shift. Back-to-back shifts have zero minutes of rest.
- **Two-step confirmation:** The first warning-bearing attempt writes nothing
  and returns exact material-fact warning IDs (SHA-256 over relevant facts,
  excluding display names/notes). Confirming submits those exact IDs and
  revisions; if underlying facts changed, fresh confirmation is required.
- **Editor writes** use `confirmed` for blocking findings and warning IDs.
  The write updates the verified schedule's revision and timestamp in place.
  `finish_write` checks whether the people it replaced are archived or deleted
  inside the transaction and updates session history only after commit.
  A no-change write rolls back
  and returns the existing history. Single, paired and group lock edits
  compare shifts already verified in that transaction with the saved
  history and read only the remaining tracked shifts. Undo and Redo verify the tracked shifts
  and keep the rows for the requested step. After checking for removed staff,
  replay confirms that the step still heads the history, checks the schedule
  revision and uses those rows in their original order in the same transaction.
- **Undo / Redo:** Session-only in memory, up to 100 actions per schedule.
  When restoring a previous employee would break a hard rule, the result bar
  explains the block and omits the Undo shortcut. Replay checks current rules,
  so a manager can correct the restriction or absence and then use Undo.
  A shift note that has not saved yet is saved first, so Undo reverts that
  note. A timeline jump or pin clicked during the save waits for it to finish.
  The inspector reuses eligibility decisions across local note saves only.
  Staffing edits and changes to availability or rules require a fresh check.
  Undo or Redo does not lock a shift whose note cannot be saved.
  Each history step identifies every shift it would lock, including when
  undoing a snapshot restore. Timeline jumps stop before locking a shift
  with an unsaved note and report how many steps succeeded. Removing an
  added shift also waits for its note to save.
  A swap or domino swap occupies one history entry. Replay checks both saved
  assignments and applies both changes together. A selection locked or unlocked
  together also takes one entry. `edit_schedule_assignment` checks the schedule
  and primary shift revisions and each additional shift in `other_lock_revisions`
  before writing the group. Undo restores each shift's previous lock and
  manual-edit flag. A rebuild is also one entry,
  however many shifts it changed. Undo restores each shift exactly as it was,
  and is refused while one of them is locked. When undoing or redoing
  a rebuild or snapshot restore, the editor reports current conflicts on
  restored shifts. A missing pay-period start leaves a two-week maximum
  unchecked. The editor still checks time off and other applicable rules.
  History clears on restart, metadata or lifecycle changes, or live database drift.
  A step that would put an archived or deleted employee back on a shift is
  dropped, along with the steps behind it, when the history is read and after
  each edit. Steps for an inactive employee stay, because that employee can be
  made active again.

### Finalization (`finalize_schedule`)

- **Review and finalize** previews eight shifts. Longer lists expand to show
  50 shifts per page. Candidate checks run for the visible openings. Acceptance
  applies to the whole group, even when only one page is visible.
- **Schedules before and after** compares the draft with selected, immediately adjacent
  final rosters. It shows rest, overlaps, weekly totals and consecutive runs
  crossing a boundary. Each operational day counts once per employee and type.
  Nights use the saved night flag. Long shifts span at least 12 hours including
  breaks. Only workdays are compared with `max_consecutive_workdays`. Missing
  dates are unknown. This cross-roster review is advisory.
- Runs full validation inside a `BEGIN IMMEDIATE` transaction.
- Any error, incomplete check, or truncated finding list blocks finalization.
- Warnings and open shifts require acknowledging the exact current warning IDs.
  A warning can be accepted while the schedule is still a draft, with a note
  (`accepted_findings.rs`). The entry names that exact finding, so it no longer
  counts once the people, hours or dates behind the warning change. Filling an
  opening or removing an extra opening clears its acceptance and note.
  Issues and Review share draft notes for the same set of warning IDs.
  Reopening a group combines its saved notes with the note on any warnings
  still open in that group. Accepting or reopening a
  warning checks the schedule revision in the same transaction as the change.
  **Accept all** counts individual warnings and saves the groups and their
  notes in one transaction.
- Marks `status = 'final'` and `finalized_once = 1`, increments revision, and
  clears editor history. Accepted warnings and their notes stay in
  `accepted_findings`. The board uses the validation returned by Finalize
  to show only the notes retained with that schedule. Later validation still
  checks current rules, and a
  warning whose facts change is open again.

---

## Schedule generation

**Staffing capacity** checks two limits against active headcount. The generator
assigns each employee at most once per operational date. The preview adds up
each date's excess shifts to show the minimum number that must stay open.
It also shows peak simultaneous demand and links each peak shortage to the
contributing operational dates, including overnight work. A shift ending when
another starts does not overlap it. Both limits can flag the same shifts, so
the preview keeps the two counts separate. Eligibility, leave and rest rules
can leave additional shifts open. The preview counts each dated coverage line
using its adjusted headcount. Only generation and week copying expand those
lines into individual openings.

`generation_inputs.rs` loads bounded, note-free inputs. After checking the
pay-period anchor, `select_coverage` resolves each date's holiday, template
and headcount overrides. `coverage_bounds` uses those same overrides to
determine which actual working dates need rule data. Generation runs these
checks inside one `BEGIN IMMEDIATE` transaction.

`schedule_sources.rs` reads and verifies the active staff for generation and
editing, in binary ID order for ranking and lookups. Validation also reads
the former employees still holding shifts. These people count toward the
assignment and source limits but do not take up active staff places.
Generation and editor analysis call `load_rule_sources` for restrictions,
availability, PTO, template blocks and position blocks. Each caller supplies
its date window, relevant IDs and read budget. Validation selects the same
employee rule fields with fixed placeholders for names and classifies
malformed source rows separately.

`generation.rs` runs deterministic greedy assignment in memory before
inserting all slots at revision 1. Any error rolls back completely.

`generation/workload.rs` tracks assigned intervals, runs of workdays and paid
totals. `generation/candidate.rs` combines these with eligibility checks.
The declaration order of `Rank` and its enums sets the comparison order.
Generation, week copying and manual edits read named fields for their warnings.
`LocalDateRange::complete_in` compares a pay period's exclusive end with the
schedule's inclusive last day across preflight, ranking, editing and validation.

### Hard exclusions during generation

Generation never assigns an employee who:

- Has any manual-editor hard blocker (PTO, restrictions, capabilities, etc.)
- Would exceed their maximum paid hours
- Already has a shift on that operational date or overlaps another shift
- Would violate minimum rest or post-shift recovery
- Would exceed the consecutive-workday limit
- Is off weekend rotation, wrong holiday group, or (without **Weekdays**, on
  ordinary weekdays) lacks full entered availability

If no qualifying employee remains at that step, the slot stays open.

### Fill order

Shifts are filled one operational day at a time. Within each day, the generator
assigns the most constrained shifts first—those with the fewest eligible staff
based on skills, restrictions, PTO, and availability. That ensures specialized
roles (such as ORTHO & OR) claim qualified staff before general shifts assign
them elsewhere. Ties follow the planned coverage order.

### Candidate ranking (priority order)

Because hard exclusions already filter out rest, recovery, and consecutive-day
violations before ranking, eligible candidates are compared in this priority
order:

1. Avoids requested PTO overlap, then set schedule (the employee's set shift
   for that day first; staff whose set shift that day is a different planned
   shift last), then lowest projected weekly overtime
2. Minimum target status (unmet complete period first, then no minimum or
   partial period, then already met)
3. Preferred availability match, then preferred time of day match
4. Lowest projected share of the minimum, capped at 100%. The planner
   preserves the order of distinct shares even when their displayed
   percentages would round to the same value.
5. Lowest projected workweek paid minutes, schedule paid minutes, and shift
   count
6. Soft-rule completeness, display name (alphabetical), and employee ID

Preferences therefore outrank hour balancing and yield only to requested PTO,
set schedules, overtime, and staff who still need shifts to reach their minimum
target.

### Rebuilding a draft

`generation/rebuild.rs` plans a saved draft again around its locked shifts and
changes as little as it can. It uses the hard exclusions and the ranking above,
with the finished roster in view, so locked shifts count on every date.

- The planner checks rest against the surrounding work, including retained
  manual shifts. With **marked shifts only**, it also looks past unmarked
  manual cover so a new generated assignment respects recovery after the
  preceding generated shift. A newly filled or reassigned shift becomes
  generated. A shift returned to its original holder keeps its source.
- The fill order counts people who qualify for each shift before considering
  workload. When that count is zero, the planner skips direct and trade
  searches for that shift. The shift still counts toward hours, problems
  and open-shift warnings.
- An open shift, or one whose holder the rules no longer allow, goes to the
  generator's first choice. A shift whose holder only has too much work around
  it comes after the others, because their moves may already cure that. If
  nobody can take a shift, one other unlocked shift may change hands to free
  someone.
- A holder the rules allow gives way only to someone who avoids requested time
  off, a break with a set schedule, overtime or a shortfall in minimum hours.
  Preferences and even shares alone never move a shift.
- A rebuild never opens a filled shift. If the new plan would be worse, the
  draft stays as it is. A second rebuild finds nothing left to do.
- `rebuild_schedule` returns every changed shift with its reason, and the filled
  shifts that still break a rule, each with the person who holds it after the
  rebuild. One undo takes the whole rebuild back.
- `restore_draft_snapshot` checks the draft revision and each proposed change
  against current eligibility rules. Blocked shifts keep their holders and
  locks. The remaining changes commit together and share one history entry.
  Timeline pins reference the IDs of retained states, including the state
  before the earliest edit.
- A call-off can include an optional `call_off` interval on a single assignment
  or a pair. The approved PTO and staffing change share a transaction. The end
  is exclusive. A continuous absence can require partial days around a range
  of whole days. Undo changes staffing only.

`generation/ingredients.rs` adds up what goes into a new schedule before it is
built: shifts and paid hours for each week, average weekly minimums, night
staff, rules, time off and the last schedule before it. Time off counts if it
touches a chosen date or overlaps a shift extending into the following day.
Leave starting exactly when the last overnight shift ends is outside the plan.
Each two-week minimum contributes half to the weekly average. Review uses
actual complete periods to check for shortages.

### Set schedules

`set_schedules.rs` stores one optional pattern per employee that repeats every
week or every two weeks. Each day names one shift template or none. Pattern
weeks run Sunday to Saturday. Week 1 of a two-week pattern is the week that
holds the two-week pay period start in Rules, so generation readiness
requires that date while an active employee has one. A
set schedule is a ranking preference only: every hard exclusion above still
applies. A new schedule plans active shift templates only, so an inactive or
archived one in a pattern has no effect there. A draft that already holds its
shifts still matches them, in the editor and when it is rebuilt. Clearing a
set schedule keeps it as an empty weekly pattern whose revision keeps counting,
so a save read before the clear is refused. Deleting an employee deletes their
set schedule.

### Bounds

| Resource                 | Limit                        |
| ------------------------ | ---------------------------- |
| Date range               | 370 days                     |
| Planned slots            | 100,000                      |
| Active employees         | 1,000                        |
| Filtered source rows     | 250,000                      |
| Expanded intervals       | 250,000                      |
| Slot/employee pairs      | 2,000,000 at preflight       |
| Returned warning details | 9,999 (+1 truncation marker) |

A rebuild can evaluate the same pair again as assignments change. The diagnostic
count includes those repeat checks. The trade search stops when the remaining
budget cannot cover another staff comparison.

### Scope limits

- Generation, editing and validation use the selected schedule. They check
  maximum hours and weekly overtime even in a partial period. Minimums
  apply only to complete periods.
- The separate cross-schedule review checks selected adjacent final schedules
  for overlaps, short rest, long runs and weekly overtime. Work recorded
  outside Shift Happens is unavailable to these checks.

---

## Schedule validation

`validation_snapshot.rs` reads any schedule (draft, final, or archived) on a
dedicated read-only SQLite connection and closes it before CPU analysis.
Finalization loads the same facts inside its write transaction.
`validation.rs` coordinates both evaluations without modifying saved data.

- `validation/assignments.rs` resolves legacy fields, checks intervals and
  paid time, and detects duplicate or missing slots.
- `validation/rules.rs` checks employee eligibility and reuses the results
  when emitting warnings. Invalid sources limit which conclusions it can draw.
- `validation/workload.rs` counts paid periods, sweeps for overlapping
  shifts, and checks workdays and rest. The sweep emits pairs directly in
  employee and assignment order and stops when the findings budget runs out.
  Approved time off explains a missed minimum when working the days off
  would have met it, or when the absence left no other day the person
  could work. Only active, unarchived, full-day approvals count. The person
  must have worked no shift on that schedule date. At least one shift on
  that date must start the same day, with approved leave as its only
  exclusion. A shift starting the next day cannot qualify.
  Each eligible day counts once, as one missed assignment or a shift of
  median paid length. The median uses the full paid length of every slot
  in the schedule, including openings and repeated slots. With an even
  count, it averages the two middle lengths. Worked hours count overlapping
  time once. When leave explains the shortfall, the combined minimums
  count only the hours that person has. To find shortages
  that changing assignments cannot resolve, compare all paid shift hours
  (including openings) with all complete minimums inside each date range.
  Review shows the specific dates, including when a two-week pay period
  starts partway through a workweek. Overlapping shortages are not added.
  **Add shifts** in Review opens on the first day of a short period.

Validation reads the five rule sources separately so it can report malformed
rows as findings. Only malformed rows require a second read for their raw
diagnostic facts. The reader retrieves up to 256 IDs at a time within the
same transaction and checks their identity and order. Validation passes
usable rows through `CheckedRuleSources` to `RuleIndexes::build` in
`scheduling_rules.rs`. Generation and editor analysis use the same indexes.

- Uses captured shift/coverage/position/holiday snapshots alongside **current**
  employee rules and workplace settings.
- Emits all error passes before warning passes.
- Rest and recovery checks consider generated shifts. Overlapping generated
  shifts form one continuous stretch. Manual cover between generated shifts
  leaves their rest check intact. The adjacent-roster review also shows
  manual overrides.
- Same input limits as generation; retains up to 9,999 ordinary findings plus a
  blocking truncation marker in slot 10,000.
- Findings sort by: errors before warnings → operational date → actual datetime
  → code → assignment ID → counterpart ID → finding ID (nulls last).

---

## Backup and restore

### Safe file output (`safe_destination.rs`)

Manual backups, migration and restore copies, Excel and PDF exports,
history CSVs and phone calendars share the same file writer.

- Rejects symlinks/reparse points, device names, alternate data streams, and
  attempts to overwrite the live database or its sidecars.
- Writes to a create-new temporary file in the destination folder, fsyncs it,
  closes all handles, verifies the destination hasn't changed, and publishes
  under a shared lock.
- Replacing an existing file requires a one-time in-memory overwrite token tied
  to the exact observed file state. On Windows, replacement first checks that
  the file is not read-only and can be opened for deletion, so a file that is
  open in Excel fails without leaving a recovery file behind. It then creates a
  recovery hard link and uses `MoveFileExW` with `MOVEFILE_WRITE_THROUGH`. The
  link sets the file's archive attribute; any other change still stops the
  replacement.
- Owned temporary files keep a directory handle so cleanup still succeeds if the
  parent folder is renamed (if the filesystem cannot resolve the moved folder, a
  cleanup warning is reported with the path).

### Manual backup (`backup.rs`, `backup_sqlite.rs`)

- Uses SQLite's online backup API (`sqlite3_backup_init/step/finish`) through
  the same bundled `libsqlite3-sys` linkage as SQLx, copying 128 pages per step
  with a 5-second busy timeout and 60-second total budget. A full drive has its
  own message, here and wherever a restore or an upgrade makes a copy.
- The copy includes committed WAL data. After publishing it, the running
  app records the result in the source database's `backup_runs` table.
  The copy contains earlier history and has no entry for its own creation.
  The CLI records history only for a current WAL database with no pending
  restore. Preserving a copy while startup is blocked skips this step.
  A history write failure produces a warning and leaves the saved copy intact.
- `write_verified_copy` owns the SQLite handles. The outer backup operation
  handles cleanup, publication and the final receipt after those handles close.
- Writes into a new temporary file (using `MEMORY` journal + exclusive locking
  for the empty temp only, then normalizing to `DELETE` journal mode), fsyncs,
  and re-opens read-only to verify SQLite header, journal mode, full integrity,
  foreign keys, and absence of sidecars before publishing.
- `manual_preserve` preserves physically valid files even with foreign-key
  violations (reporting a schema-only warning); `pre_migration_strict` rejects
  foreign-key violations. A saved copy larger than 1 GiB includes a warning
  that it exceeds the restore limit. A later failed save leaves this
  warning visible for the most recent successful backup.
- The suggested file name uses this computer's local time. Copies made before a
  restore or migration, and preserved databases, are named in UTC.
- Never logs notes, employee names, or row contents.

### Restore from a backup (`restore.rs`)

Restore is staged and applied on the next startup so the active database pool is
never swapped in place:

1. **Check (`stage_database_restore`):** Validates the chosen file (regular
   file, ≤ 1 GiB, not the live DB, 2-minute overall timeout with SQLite progress
   interruption), copies it into `restore-staging/` with `pre_migration_strict`,
   and verifies it has a current or upgradeable Shift Happens migration history.
   The preview reuses the copy's integrity and foreign-key checks. It verifies
   the file identity, size, timestamps, parent and sidecars before inspecting
   migration history and again after computing the digest. The comparison
   counts active staff and non-archived schedules and shows the latest end
   date, when available. Both sides use the same aggregate queries. The
   preview also indicates whether the backup needs an upgrade.
   Canceling or leaving the page releases the matching unconfirmed copy. Each
   confirmation has its own ID so a late cancel cannot remove a newer preview.
2. **Confirm (`apply_database_restore`):** Rechecks the staged file's size and
   SHA-256, closes the database pool, saves a safety copy of the live database
   to `restore-backups/shift-happens-before-restore-<time>.sqlite` (skipped on
   first launch and blocked startup, where there is no pool), writes
   `restore-pending.json`, and restarts the app. If the safety copy or the
   marker cannot be written once the pool is closed, nothing is restored: a
   dialog gives the reason for about 10 seconds, then the app restarts with the
   existing data.
3. **Apply (on startup):** Moves the live database and sidecars into
   `restore-backups/replaced-<time>/` (retrying ~10 s for Windows file locks),
   moves the staged file into place, verifies its SHA-256, and removes the
   marker. Normal startup classification then runs (upgrading older backups if
   needed). On first launch there are no files to move, so the empty `replaced-`
   folder is removed and no saved data is reported. No file in
   `restore-backups/` is ever deleted automatically. If
   the marker cannot be read and no live database is present, startup stays
   blocked and names `restore-pending.json` as the file to remove once
   `restore-backups/` has been copied. After applying or setting aside a
   restore, startup warns if it can identify the safety copy and its size
   exceeds the 1 GiB restore limit.

---

## Exports and printing

Excel and PDF exports check the destination before reading the schedule.
If the file exists, confirmation starts a fresh read and checks the preview
revision or page digest before writing. The SQLite read transaction closes
before the app generates or writes the document.

Excel, the summary and detail PDFs, **Weekly grid** and **Summary & log**
use the same snapshot reader (`export_snapshot.rs`). The size preflight and
batched reads share one ordering. `export_snapshot/row.rs` checks each
captured shift before building its cells. An incomplete historical employee
name triggers a diagnostic and a size-checked lookup of the current profile.

Interactive file export defaults to **Staff copy**. The backend omits internal
IDs, notes and editing history. Staff Excel uses 14 columns and staff PDF uses
a nine-column summary without assignment detail pages. The dialog shows up
to eight shifts and checks the reviewed schedule revision on export. PDF
preview lays out the full document to count its pages before sending the
sample to the dialog. The table below describes **Manager detail**, also
used by the CLI. Both audiences share the file limits. Even a short preview
resolves shared position codes against the full schedule.
Print defaults to **Wall page**.

On the desktop, history CSV and calendar (`.ics`) exports must contain
1 byte to 4 MiB of UTF-8 text. The app prepares the text after the manager
chooses a destination and reuses it for an overwrite confirmation. Before
publishing, the desktop reads the temporary file back and compares every
byte with the prepared text.

The phone calendar and the changes report use the same format for QR codes and
calendar files. The Apple option uses floating local times. The Google and
Outlook option converts from the computer's time zone to UTC. If that would
move an endpoint through a daylight saving gap or reverse an interval, both
endpoints stay in local time. The QR code and time zone hint refresh together
when the window regains focus and at the next minute tick. If the time zone
changes while preparing a UTC calendar file, the app asks you to save again.

`print_pages.rs` reads **Wall page** and **Each person** in a
separate transaction, with a limit of 10,000 shifts across the dates shown.
The preview, printer and saved PDF use the same layout for 1, 2, 4 or 6
weeks on landscape Letter or A4. The preview starts with the selected
schedule alone. For an unarchived schedule, a longer period can add dates
from unarchived schedules that do not overlap it. Position labels account
for the full schedules contributing dates, including shifts outside the
printed weeks. The reader fetches distinct position snapshots for all
partly shown schedules in one query.

Each page repeats the header. For a mix of draft and final dates, the header
shows the date spans for each status or "Draft and final" if they do not
fit. Accessible page labels include all the spans. The wall schedule
repeats its shift key on each page unless the key needs more than 30% of
the page height. A longer key gets its own pages. A dashed outline marks
an open shift. Shading indicates the time of day. Day shifts are white,
evenings gray and nights dark.

Individual calendars keep names distinct even when a title must be shortened.
Both layouts reserve the staff copy's numbers for duplicate display names
across the entire open schedule, even when only one week is printed. Staff
without shifts and people added from neighboring schedules get any remaining
numbers.
The calendars' save receipt counts only the selected people's shifts. Time
off is not printed. If a name uses characters outside the bundled font, PDF
export stops. The manager can check the name in the system print preview.
The app suggests Excel only when it can export the corresponding shifts.

Switching between **Weekly grid** and the two **Summary & log** options
requests a fresh snapshot. **Weekly grid** groups shifts by the first row
number for each employee in the snapshot, so identical names stay separate
and a mid-roster rename preserves weekly totals. A dashed box marks an
open shift. The grid and **Summary** omit manager notes and assignment
details. **Full log** includes both. The compact manager PDF still includes
its exceptions and notes appendix.

| Format          | Row limit                 | Text limit | Notes                                                                                                                                                                                                                                                    |
| --------------- | ------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Excel (`.xlsx`) | 100,000                   | 64 MiB     | One `Schedule` sheet, 6 metadata rows, 20 columns, frozen header, literal strings only (no formulas), preserves all Unicode (32,767 UTF-16 units/cell max).                                                                                              |
| PDF (`.pdf`)    | 10,000 (max 25,000 pages) | 64 MiB     | Letter landscape, 10-column summary table + full assignment details. Uses bundled `NotoSans-Regular.ttf` (OFL). Supports ASCII, Latin (`U+00A0–024F`, `U+1E00–1EFF`), and listed common punctuation. Unsupported text returns `pdf_text_not_renderable`. |
| Print preview   | 10,000                    | 64 MiB     | **Weekly grid** and **Summary & log** use the system print dialog (`window.print()`). They create no hidden files.                                                                                                                                       |

- **Independent read-back:** Every `.xlsx` is re-parsed with `calamine` (verifying
  sheet, headers, cell values/order, and zero formulas) and every `.pdf` is
  re-parsed with `lopdf` (verifying page count, content streams, and detail
  order) before publication.
- **Rust export libraries:** `rust_xlsxwriter` (`constant_memory`), `calamine`,
  `pdf-writer`, `lopdf`, `skrifa` (`std`), `unicode-script` — pure Rust,
  MIT/Apache-2.0, no external office or system-font dependency.

### Command-line utilities

The Windows executable exposes five local CLI operations (plus a debug-only
development database initializer). Close Shift Happens first: a command that
finds it or another command running reports `database_busy` and does nothing.

```powershell
$app = "$env:LOCALAPPDATA\Shift Happens\ShiftHappens.exe"

# Inspect bundled SQLite linkage and migration checksums (opens no user data)
& $app --sqlite-engine-info | Out-Host

# Read-only validation report for one schedule
& $app --validate-schedule 'C:\path\shift-happens.sqlite' SCHEDULE_ID | Out-Host

# Manual consistent backup (prompts to type REPLACE if destination exists)
& $app --backup-database 'C:\path\shift-happens.sqlite' 'C:\Backups\backup.sqlite' | Out-Host

# Export schedule to xlsx, pdf (with assignment details) or pdf-summary (the
# compact manager PDF). Prompts to type REPLACE if destination exists.
& $app --export-schedule 'C:\path\shift-happens.sqlite' SCHEDULE_ID xlsx 'C:\Exports\schedule.xlsx' | Out-Host

# Generation diagnostic (creates a draft in an existing dev DB and prints timing/counts)
& $app --generation-diagnostic 'C:\path\development\shift-happens.sqlite' '{\"name\":\"Diag\",\"start_date\":\"2026-10-01\",\"end_date\":\"2026-10-31\",\"make_current\":false,\"expected_current_setting_revision\":null}' | Out-Host

# The result of the last command: 0 when it worked
$LASTEXITCODE
```

- **Waiting for the command:** Release builds are Windows GUI programs. They
  attach to the terminal that started them, but PowerShell waits for one, and
  sets `$LASTEXITCODE`, only when its output goes through a pipe. Without
  `| Out-Host` the prompt returns at once and the next command may find this
  one still running. To save the output, use `| Out-File`, not `>`. A cmd batch
  file waits without a pipe.
- **Streams:** Results are JSON on standard output. The overwrite prompt and
  some errors go to standard error.
- **Schedule ID:** `SCHEDULE_ID` is the UUID in the `id` column of the
  `schedules` table.
- **Quotes in JSON:** Windows PowerShell 5.1 and PowerShell 7.2 or older drop
  double quotes inside an argument unless each has a backslash before it, as
  above. PowerShell 7.3 and newer pass the argument unchanged, so leave the
  backslashes out there.

For `--validate-schedule`, exit code 0 means the command produced a report.
Even an incomplete or truncated check, or one with errors, can return 0.
Check `data.complete`, `data.truncated` and `data.error_count`. The report
also includes the schedule ID, warning count, counts by code and finding IDs.

Backup and export exit with code 0 only after saving the file. Declining
an overwrite or reaching the end of input prints a `canceled` result and
returns exit code 1. The command retries an approved overwrite only once.

In debug builds only, `--initialize-development` initializes a new disposable
database in a `development` folder. It refuses existing files and pending
restores. Omit the flag to generate a draft in an existing current database
in WAL mode. The diagnostic refuses to write during a pending restore.
A manual backup can still preserve readable data. The command skips history
writes during a pending restore and warns if it cannot access history.
It leaves rollback-journal databases in their original journal mode.

---

## Windows installer and local release

### Installer configuration

- **Bundler:** NSIS (`currentUser`), installing by default to
  `%LOCALAPPDATA%\Shift Happens` with Start Menu and desktop shortcuts.
- **WebView2** uses silent `embedBootstrapper`. Tauri includes Microsoft's
  setup program in the installer. Only computers missing WebView2 need
  internet access during installation.
- **File names:** The installer is `ShiftHappens_<version>_x64-setup.exe` and
  installs the program as `ShiftHappens.exe` (`mainBinaryName`). Tauri 2.12
  names the installer after the product name (`Shift Happens_…`) and has no
  setting for it, so `npm run tauri:installer` runs
  `scripts/build-installer.mjs`, which builds it and renames it in its
  `bundle/nsis/` folder. The release script builds through the same command
  and the release workflow uploads the file as it is, so local builds and
  GitHub releases use the same name.
- **Installer template:** `src-tauri/installer/installer.nsi` is Tauri CLI
  2.12.2's stock template with local patches. Rebase them when upgrading
  the Tauri CLI.
  - **Data preservation on uninstall:** The **Delete the application data**
    uninstaller checkbox and its deletion block are removed, so uninstalling
    never removes the database or backups.
  - **Required files:** A WebView2 version of `0.0.0.0` counts as missing.
    Setup checks that the runtime installer started and exited successfully.
    A failed extraction stops setup. If uninstall cannot delete program files
    it stops before removing the Windows uninstall entry. During a clean
    install the previous uninstaller runs in place, so setup removes its
    registered executable after the process exits.
  - **Finding the previous install:** To remove the previous version, the
    installer runs its uninstaller from the folder recorded in the app's
    uninstall entry, which is named after the product. The stock template took
    that folder from a registry key named after the publisher, which is missing
    after a publisher change (such as the one in 0.1.1), so removing the old
    version failed. When that key is missing, the installer also uses the
    uninstall entry's folder as the default install location.
  - **Already Installed page:** For the same version, **Uninstall** starts
    the registered uninstaller and exits setup. Reinstall and overwrite
    reuse the existing folder. Passive, silent and updater launches replace
    an existing NSIS install without prompting for a maintenance choice.
    Silent setup uses `/D` only for a fresh install.
    When upgrading or downgrading, the choices read
    **Clean install (remove previous version first)** and **Overwrite existing
    installation (keep settings and data)**. A red note under the first says it
    removes the program, its shortcuts, and taskbar pins, but keeps schedules
    and backups. If the previous version can't be removed, a Windows dialog asks
    you to close the app or uninstall it through Windows Settings.
  - **Open windows** keep their unsaved edits. Before replacing or removing
    program files, setup asks Windows Restart Manager whether the installed
    app is in use. If so, save your work, close the app and try again.
    Silent, passive and update modes stop with exit code 2.
  - **Overwrite upgrades** also check whether the old `shift-happens.exe` is
    running. Setup copies `ShiftHappens.exe`, removes the old executable and
    redirects existing desktop shortcuts and taskbar pins that targeted it.
    The finish page offers a desktop shortcut. Silent and passive installs
    create one unless `/NS` or `/UPDATE` suppresses it. A migration from WiX
    always creates the shortcut in silent or passive mode.

### Local release build (`scripts/release-windows.ps1`)

Use a local Windows drive, Node.js 22.22.0 or newer and the exact npm
version in `package.json` (`packageManager`, currently `npm@11.19.0`).
The build requires the native `x86_64-pc-windows-msvc` Rust toolchain,
Windows SDK, WebView2, `cargo-deny` 0.20.2 and the full 7-Zip CLI (`7z.exe`).
Close Shift Happens and run this command from a clean Git checkout.

```powershell
npm run release:windows
```

The release script sets `CARGO_TARGET_DIR` to the checkout's
`src-tauri/target` for the build. This keeps compilation, installer packaging,
inspection and release uploads in the same location even with a user-level
Cargo configuration. It restores the previous environment on exit.

The script runs fail-fast:

1. Verifies clean Git state (or an explicit `-SourceManifest` snapshot captured
   via `-CaptureSourceManifest` when Git metadata isn't available).
2. Checks frontend formatting, runs `npm run build` (both TypeScript checks
   and Vite) and runs ESLint. Release Clippy and the installer use this same
   build. The release script passes `scripts/prebuilt-frontend.json` to Tauri
   to avoid repeating the build. Standalone installers still run it themselves.
3. Runs Rust `fmt`, debug + release `clippy`, and `cargo-deny` against the
   Windows release dependency graph (`src-tauri/deny.toml`, zero ignored
   advisories; Unix-only `Cargo.lock` entries for Tauri's GTK stack are outside
   the Windows target graph).
4. Builds the release executable and NSIS installer (through
   `npm run tauri:installer`), extracts the shipped executable from the
   installer to `release/payload/` (Tauri stamps the `UNK` → `NSS` marker inside
   the NSIS payload), verifies `--sqlite-engine-info` and migration checksums,
   checks that the generated uninstaller never deletes app data, and writes
   `SHA256SUMS.txt` and `SOURCE-IDENTITY.json`.

**Optional code signing:** Pass an external JSON overlay with
`-SigningConfig C:\secure\signing.json` (allowed keys: `bundle.publisher` and
`bundle.windows` signing fields only). Without it, artifacts are unsigned
(**NotSigned**).

### Output artifacts

Located under `src-tauri/target/x86_64-pc-windows-msvc/release/`:

- `ShiftHappens.exe` (build executable)
- `payload/ShiftHappens.exe` (exact executable extracted from the installer)
- `bundle/nsis/ShiftHappens_<version>_x64-setup.exe` (NSIS installer)
- `SHA256SUMS.txt` and `SOURCE-IDENTITY.json`
- `SOURCE-INVENTORY.json` for a `-SourceManifest` build only. A Git build
  removes any previous inventory copy from the release directory. The
  reviewed source inventory stays outside the checkout.

### GitHub Releases

`.github/workflows/release.yml` triggers on `v<version>` tags matching
`package.json`. On a Windows runner it checks out with LF line endings, runs
`scripts/release-windows.ps1` unsigned, and publishes the installer under the
name the build gave it, `ShiftHappens_<version>_x64-setup.exe`, and
`ShiftHappens_<version>_x64-portable.exe` (a copy of the extracted payload) with
SHA-256 checksums.
