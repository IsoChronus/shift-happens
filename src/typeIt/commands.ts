import { useMemo } from "react";
import { useLocation, useNavigate } from "react-router";
import { useCommandQuery } from "../hooks/useCommandQuery";
import {
  howTo,
  importScheduleRoute,
  managerRoutes,
  type ManagerRouteKey,
} from "../lib/appManifest";
import {
  employmentLabels,
  listEmployees,
  type Employee,
} from "../lib/employees";
import { displayLocalDate } from "../lib/localDate";
import { readPreference, writePreference } from "../lib/preferences";
import { isActive } from "../lib/records";
import {
  listSchedules,
  planChoiceDetails,
  scheduleHref,
  type Schedule,
} from "../lib/schedules";
import { staffLabels } from "../lib/staffLabels";
import { THEMES } from "../lib/themes";
import type { CommandActions } from "./commandActions";
import { displayedDraftId, hasTypeIt, openTypeIt } from "./opener";
import { fold } from "./words";

/** Earlier screen names and other words people search for. */
const screenKeywords: Partial<Record<ManagerRouteKey, string>> = {
  inbox: "attention triage pto overdue publish morning home",
  employees: "employees people roster staff",
  availability_pto: "availability pto vacation leave time off",
  shift_templates: "shift templates setup clock",
  positions_coverage: "positions coverage staffing weekly needs setup",
  settings: "rules settings rest consecutive days pay period setup",
  holidays: "setup rotation",
  backup: "restore sqlite safety copy",
  appearance: "theme color contrast sidebar rail lighting",
  about: "version license health database",
};

const RECENTS_KEY = "shifthappens.cmdk.recents";

export function readRecents(): string[] {
  try {
    const raw = readPreference(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

export function recordRecent(id: string) {
  const prev = readRecents().filter((x) => x !== id);
  writePreference(RECENTS_KEY, JSON.stringify([id, ...prev].slice(0, 6)));
}

export interface CommandItem {
  readonly id: string;
  readonly recent?: boolean;
  readonly group:
    "Quick actions" | "People" | "Schedules" | "Screens" | "Help answers";
  readonly label: string;
  readonly detail: string;
  readonly keywords: string;
  readonly shortcut?: string | undefined;
  readonly previewParagraphs?: readonly string[] | undefined;
  readonly run: () => void;
}

const noEmployees: readonly Employee[] = [];
const noSchedules: readonly Schedule[] = [];

/** Both search fields load their destinations when they open. */
export function useCommandItems(
  {
    onNavigate,
    onOpenWelcome,
    onOpenHelp,
    onOpenTheme,
    onOpenShortcuts,
    onToggleRail,
  }: CommandActions,
  availableSchedules?: readonly Schedule[],
) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const scheduleId =
    pathname === "/" ? new URLSearchParams(search).get("id") : null;
  // The board already lists every active draft and final. People still
  // need the full directory to distinguish names shared with former staff.
  const people = useCommandQuery("people", () =>
    listEmployees("all", null, "", { omit_notes: true }),
  );
  const plans = useCommandQuery(availableSchedules ? null : "schedules", () =>
    listSchedules("non_archived"),
  );
  const employees = people.currentData ?? noEmployees;
  const schedules = availableSchedules ?? plans.currentData ?? noSchedules;

  const items = useMemo<readonly CommandItem[]>(() => {
    const visit = (path: string) => {
      const targetPathname = path.split("?")[0] || "/";
      onNavigate();
      void navigate(path, { replace: targetPathname === pathname });
    };
    const go = (path: string) => () => visit(path);
    const scheduleAction = (open: string) => () => {
      const id = scheduleId ?? displayedDraftId();
      const params = new URLSearchParams(id ? { id, open } : { open });
      visit("/?" + params.toString());
    };
    const quickActions: CommandItem[] = [
      ...(hasTypeIt()
        ? [
            {
              id: "action-quick-edit",
              group: "Quick actions" as const,
              label: "Quick edit shifts on this board",
              detail:
                "Type shift assignments, swaps, locks, or opens on the active schedule",
              keywords:
                "type edit quick shift assign swap lock open command bar",
              shortcut: "Ctrl+Shift+K",
              run: () => {
                onNavigate();
                window.setTimeout(() => {
                  openTypeIt();
                }, 0);
              },
            },
          ]
        : []),
      {
        id: "action-calloff",
        group: "Quick actions",
        label: "Cover a call-off…",
        detail: "Someone cannot come in: find who can take the shift",
        keywords: "sick absent replace coverage emergency callout call off",
        run: scheduleAction("calloff"),
      },
      {
        id: "action-generate",
        group: "Quick actions",
        label: "Build a draft schedule…",
        detail: "Choose the dates, see what goes in, then build it",
        keywords: "new draft schedule create generate",
        run: go("/?open=generate"),
      },
      {
        id: "action-issues",
        group: "Quick actions",
        label: "Open the schedule check",
        detail: "Problems and warnings on the schedule, grouped by cause",
        keywords: "issues validation errors warnings review rules",
        run: scheduleAction("issues"),
      },
      {
        id: "action-import-schedule",
        group: "Quick actions",
        label: "Import schedule…",
        detail: "Bring an Excel workbook schedule in as a draft",
        keywords: "import excel xlsx workbook upload schedule",
        run: go(importScheduleRoute.path),
      },
      {
        id: "action-compare-drafts",
        group: "Quick actions",
        label: "Compare drafts…",
        detail: "Compare two active drafts covering the same dates",
        keywords: "compare diff drafts alternatives side by side",
        run: go("/schedules?tool=compare"),
      },
      {
        id: "action-copy-week",
        group: "Quick actions",
        label: "Copy a week…",
        detail: "Reuse seven days of assignments in a new draft",
        keywords: "copy clone duplicate week template schedule",
        run: go("/schedules?tool=copy"),
      },
      {
        id: "action-history",
        group: "Quick actions",
        label: "History & analytics…",
        detail: "Review fairness, coverage gaps, and publication lead times",
        keywords: "history analytics fairness coverage publications report csv",
        run: go("/schedules?tool=history"),
      },
      {
        id: "action-rail",
        group: "Quick actions",
        label: "Toggle sidebar width",
        detail: "Switch between compact and expanded navigation sidebar",
        keywords: "sidebar rail collapse expand width",
        shortcut: "Ctrl+B",
        run: onToggleRail,
      },
      {
        id: "action-theme-dialog",
        group: "Quick actions",
        label: "Change color theme…",
        detail: `Choose from ${THEMES.length} themes including High Contrast and Colorblind Safe`,
        keywords:
          "theme palette appearance color dark light contrast colorblind warm paper",
        run: onOpenTheme,
      },
      {
        id: "action-shortcuts",
        group: "Quick actions",
        label: "Keyboard shortcuts",
        detail: "View every keyboard shortcut in Shift Happens",
        keywords: "keys hotkeys keyboard ?",
        shortcut: "?",
        run: onOpenShortcuts,
      },
      {
        id: "action-welcome",
        group: "Quick actions",
        label: "Open welcome guide",
        detail: "Replay the workspace tour and setup checklist",
        keywords: "onboarding intro walkthrough first time",
        run: onOpenWelcome,
      },
      {
        id: "action-help",
        group: "Quick actions",
        label: "Open help & quick reference",
        detail: "How-to guides, shortcuts, and printable cheat sheet",
        keywords: "docs manual f1 shortcuts ?",
        shortcut: "F1",
        run: () => onOpenHelp(),
      },
    ];

    const { label } = staffLabels(employees);
    const peopleItems: CommandItem[] = employees
      .filter(isActive)
      .map((emp) => ({
        id: `emp-${emp.id}`,
        group: "People",
        label: label(emp.id, emp.display_name),
        detail: `${emp.first_name} ${emp.last_name} · ${employmentLabels[emp.employment_type]}`,
        keywords: `staff employee person ${emp.display_name} ${emp.first_name} ${emp.last_name} ${emp.employment_type}`,
        run: go(`/employees?employee=${encodeURIComponent(emp.id)}`),
      }));

    const details = planChoiceDetails(schedules);
    const scheduleItems: CommandItem[] = schedules.map((s) => ({
      id: `plan-${s.id}`,
      group: "Schedules",
      label: s.name,
      detail: [
        s.status === "final" ? "Final" : "Draft",
        details.get(s.id),
        `${displayLocalDate(s.start_date)} to ${displayLocalDate(s.end_date)}`,
      ]
        .filter(Boolean)
        .join(" · "),
      keywords: `schedule roster plan ${s.name} ${s.status} ${s.start_date}`,
      run: go(scheduleHref(s.id)),
    }));

    const screenItems: CommandItem[] = managerRoutes.map((route) => ({
      id: `route-${route.key}`,
      group: "Screens",
      label: route.label,
      detail: route.detail,
      keywords: `open go to show ${route.label} ${route.path} ${screenKeywords[route.key] ?? ""}`,
      shortcut: route.key === "inbox" ? "Ctrl+I" : undefined,
      run: go(route.path),
    }));

    const helpItems: CommandItem[] = howTo.map((guide, index) => ({
      id: `help-${index}`,
      group: "Help answers",
      label: `Help: ${guide.title}`,
      detail: guide.text[0] ?? "",
      previewParagraphs: guide.text,
      keywords: `? help how to guide ${guide.title} ${guide.text.join(" ")}`,
      run: () => onOpenHelp(guide.title),
    }));

    return [
      ...quickActions,
      ...peopleItems,
      ...scheduleItems,
      ...screenItems,
      ...helpItems,
    ];
  }, [
    employees,
    schedules,
    navigate,
    onToggleRail,
    onNavigate,
    onOpenHelp,
    onOpenShortcuts,
    onOpenTheme,
    onOpenWelcome,
    pathname,
    scheduleId,
  ]);

  return {
    items,
    schedules,
    isLoading: people.loading || plans.loading,
    hasFailed: !!(people.error || plans.error),
  };
}

/** Strip list prefixes like "Help: " or "Theme: " before prefix scoring. */
export const stripCommandPrefix = (label: string) =>
  label.replace(/^(?:help|theme):\s*/iu, "");

/** Whether every word in `query` matches a whole word on the item. */
export const hasWord = (item: CommandItem, query: string) => {
  const words = fold(query)
    .split(/[^\p{L}\d]+/u)
    .filter(Boolean);
  if (words.length === 0) return false;
  const hayWords = new Set(
    fold(`${item.label} ${item.keywords}`).split(/[^\p{L}\d]+/u),
  );
  return words.every((word) => hayWords.has(word));
};

export const isHelpQuery = (query: string) => query.trimStart().startsWith("?");

/** The items that match, best first. Without a query, the usual ones. */
export function searchCommands(
  items: readonly CommandItem[],
  query: string,
  recentIds: readonly string[],
): readonly CommandItem[] {
  const trimmed = fold(query.trim());
  if (!trimmed) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const recents = recentIds
      .flatMap((id) => byId.get(id) ?? [])
      .slice(0, 4)
      .map((item): CommandItem => ({ ...item, recent: true }));
    const recentSet = new Set(recents.map((r) => r.id));
    const firstSchedules = new Set(
      items.filter(({ group }) => group === "Schedules").slice(0, 4),
    );
    const rest = items.filter(
      (item) =>
        !recentSet.has(item.id) &&
        (item.group === "Quick actions" ||
          item.group === "Screens" ||
          firstSchedules.has(item)),
    );
    return [...recents, ...rest];
  }
  const helpMode = isHelpQuery(trimmed);
  const cleaned = helpMode ? trimmed.slice(1).trim() : trimmed;
  const terms = cleaned ? cleaned.split(/\s+/) : [];
  const scored: { item: CommandItem; score: number }[] = [];
  for (const item of items) {
    if (helpMode && item.group !== "Help answers") continue;
    const labelFolded = fold(item.label);
    const coreLabel = fold(stripCommandPrefix(item.label));
    const hay = fold(`${item.label} ${item.detail} ${item.keywords}`);
    if (terms.length > 0 && !terms.every((term) => hay.includes(term)))
      continue;
    let score = recentIds.includes(item.id) ? 15 : 0;
    if (!helpMode && item.group === "Help answers") score -= 12;
    if (cleaned && (labelFolded === cleaned || coreLabel === cleaned))
      score += 100;
    else if (
      cleaned &&
      (labelFolded.startsWith(cleaned) || coreLabel.startsWith(cleaned))
    )
      score += 60;
    else if (
      terms.length > 0 &&
      terms.every((term) => labelFolded.includes(term))
    )
      score += 30;
    else if (cleaned && item.group === "Screens" && hasWord(item, cleaned))
      score += 20;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.item);
}
