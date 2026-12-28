import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useBlocker, useLocation, useSearchParams } from "react-router";
import { SearchIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { PeopleTabs } from "../components/PeopleTabs";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useDraftSwitch } from "../hooks/useDraftSwitch";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { useRecordMutation } from "../hooks/useRecordMutation";
import {
  hasPendingWrite,
  pendingDrafts,
  useDraftSave,
  usePendingDrafts,
  useWindowDraft,
  useWriteGuard,
} from "../hooks/useWindowDraft";
import { useAnnouncement } from "../lib/announce";
import { rangeWithYear } from "../lib/calendar";
import {
  archiveEmployee,
  deleteEmployee,
  getEmployee,
  listEmployees,
  previewEmploymentDefaults,
  resetEmploymentDefaults,
  type Employee,
  type EmployeeDeletion,
  type ResetPreview,
} from "../lib/employees";
import { getSettings, readCommandResult } from "../lib/ipc";
import { policyFromSettings, staffMinimums } from "../lib/schedulingPolicy";
import { listPositions } from "../lib/positionsCoverage";
import { errorText, mutationFeedback } from "../lib/recordFeedback";
import { isActive, matchesFilter, type RecordFilter } from "../lib/records";
import { getScheduleDashboard } from "../lib/schedules";
import { listShiftTemplates } from "../lib/shiftTemplates";
import { staffLabels, staffSearchIndex } from "../lib/staffLabels";
import { plural } from "../lib/text";
import { useStableHandler } from "../schedule/useStableHandler";
import {
  Confirmation,
  DirtySwitchDialog,
  LoadError,
  RecordFeedback,
} from "../RecordControls";
import { AddPersonDialog } from "./AddPersonDialog";
import type { Fact } from "./facts";
import { minimumDetail } from "./format";
import { PeopleFilterMenu } from "./PeopleFilterMenu";
import {
  activeFilterCount,
  countPeople,
  everyone,
  isFiltered,
  countWords,
  matchesPeople,
  type PeopleFilters,
} from "./peopleFilters";
import { PeopleList } from "./PeopleList";
import { deletionSummary } from "./personRules";
import { PersonSheet, type PersonSheetHandle } from "./PersonSheet";
import { RoleMatrix } from "./RoleMatrix";
import { RosterImport } from "./RosterImport";
import { availabilitySentence, typeWords } from "./sentences";

/** What the `tab` of a link opens on the sheet. */
const linkedFacts: Readonly<Record<string, Fact>> = {
  restrictions: "never",
  eligibility: "works",
};

function parseGroupParam(
  value: string | null,
): PeopleFilters["holidayGroup"] | null {
  return value === "a" || value === "b" || value === "none" ? value : null;
}

function parseStatusParam(value: string | null): RecordFilter | null {
  return value === "active" ||
    value === "inactive" ||
    value === "archived" ||
    value === "all"
    ? value
    : null;
}

function compatibleStatus(
  employee: Employee | null,
  status: RecordFilter,
): RecordFilter {
  if (!employee || matchesFilter(employee, status)) return status;
  return matchesFilter(employee, everyone.status) ? everyone.status : "all";
}

function compatibleFiltersFor(
  employee: Employee,
  current: PeopleFilters,
): PeopleFilters {
  const nextStatus = compatibleStatus(employee, current.status);
  const nextGroup =
    current.holidayGroup !== "all" &&
    employee.holiday_group !== current.holidayGroup
      ? "all"
      : current.holidayGroup;
  if (nextStatus === current.status && nextGroup === current.holidayGroup) {
    return current;
  }
  return { ...current, status: nextStatus, holidayGroup: nextGroup };
}

function matchesUrlFilters(
  employee: Employee,
  targetFilters: PeopleFilters,
  inMatrix: boolean,
): boolean {
  if (
    targetFilters.holidayGroup !== "all" &&
    employee.holiday_group !== targetFilters.holidayGroup
  ) {
    return false;
  }
  return inMatrix || matchesFilter(employee, targetFilters.status);
}

interface Selection {
  readonly employee: Employee;
  /** A narrow window shows the sheet only once a person was chosen. */
  readonly chosen: boolean;
  readonly opened: Fact | null;
  readonly showShifts: boolean;
}

interface UnresolvedRequest {
  readonly query: string;
  readonly pendingEpoch: boolean;
  /** True when the user deliberately changed Show or Holiday group after this
   * link arrived, so the newer filter takes precedence over an incompatible or
   * missing linked employee once fresh directory data arrives. */
  readonly statusOverridden: boolean;
  readonly groupOverridden: boolean;
}

function isExcludedByOverriddenFilter(
  employee: Employee,
  targetFilters: PeopleFilters,
  request: UnresolvedRequest,
): boolean {
  if (
    request.statusOverridden &&
    !matchesFilter(employee, targetFilters.status)
  ) {
    return true;
  }
  if (
    request.groupOverridden &&
    targetFilters.holidayGroup !== "all" &&
    employee.holiday_group !== targetFilters.holidayGroup
  ) {
    return true;
  }
  return false;
}

type Question =
  | { kind: "archive"; employee: Employee }
  | { kind: "delete"; employee: Employee; preview: EmployeeDeletion }
  | { kind: "reset"; employee: Employee; preview: ResetPreview };

export function Employees() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const state: unknown = location.state;
  const localSyncToken =
    state &&
    typeof state === "object" &&
    "localUrlSync" in state &&
    typeof (state as { localUrlSync?: unknown }).localUrlSync === "string"
      ? (state as { localUrlSync: string }).localUrlSync
      : null;
  return (
    <People
      searchParams={params}
      setSearchParams={setParams}
      locationKey={location.key}
      localSyncToken={localSyncToken}
    />
  );
}

function People({
  searchParams,
  setSearchParams,
  locationKey,
  localSyncToken,
}: {
  searchParams: URLSearchParams;
  setSearchParams: ReturnType<typeof useSearchParams>[1];
  locationKey: string;
  localSyncToken: string | null;
}) {
  const dashboard = useCommandQuery("schedule", () =>
    getScheduleDashboard("staff"),
  );
  const schedule = dashboard.data?.shown?.schedule ?? null;
  const minutes =
    !dashboard.loading && !dashboard.error
      ? (dashboard.data?.employee_minutes ?? null)
      : null;
  const templates = useCommandQuery("templates", () =>
    listShiftTemplates("all"),
  );
  const positions = useCommandQuery("positions", () => listPositions("all"));
  const settings = useCommandQuery("people-settings", () => getSettings());
  const policy = useMemo(
    () =>
      settings.currentData ? policyFromSettings(settings.currentData) : null,
    [settings.currentData],
  );

  const [view, setView] = useState<"people" | "matrix">(() =>
    searchParams.get("view") === "matrix" ? "matrix" : "people",
  );
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"name" | "shortfall" | "type">("name");
  const [filters, setFilters] = useState<PeopleFilters>(() => ({
    ...everyone,
    holidayGroup:
      parseGroupParam(searchParams.get("group")) ?? everyone.holidayGroup,
    status: parseStatusParam(searchParams.get("show")) ?? everyone.status,
  }));
  const inMatrix = view === "matrix";
  const effectiveSortBy = inMatrix && sortBy === "shortfall" ? "name" : sortBy;
  const applied = inMatrix ? { ...filters, status: everyone.status } : filters;
  const listFilter = inMatrix ? "active" : filters.status;
  // Resolve names across the directory before applying a status filter.
  // Both editors save the complete record, including notes.
  const list = useCommandQuery("all", () => listEmployees("all", null, ""));
  const [savedPeople, setSavedPeople] = useState<ReadonlyMap<string, Employee>>(
    () => new Map(),
  );
  const remember = useCallback((saved: Employee) => {
    setSavedPeople((previous) => {
      if ((previous.get(saved.id)?.revision ?? 0) >= saved.revision)
        return previous;
      return new Map(previous).set(saved.id, saved);
    });
  }, []);
  const directory = useMemo(() => {
    if (!list.data || !savedPeople.size) return list.data;
    return list.data.map((person) => {
      const saved = savedPeople.get(person.id);
      return saved && saved.revision > person.revision ? saved : person;
    });
  }, [list.data, savedPeople]);
  const employees = useMemo(
    () =>
      listFilter === "all"
        ? directory
        : (directory?.filter((person) => matchesFilter(person, listFilter)) ??
          null),
    [directory, listFilter],
  );

  const [selection, setSelection] = useState<Selection | null>(null);
  const [missingEmployeeId, setMissingEmployeeId] = useState<string | null>(
    null,
  );
  const selected = selection?.employee;
  const selectedId = selected?.id ?? null;
  const latest = useMemo(
    () =>
      selectedId
        ? directory?.find((person) => person.id === selectedId)
        : undefined,
    [directory, selectedId],
  );
  // A new profile or an open edit may differ from the last directory read.
  const extra =
    selected && latest?.revision !== selected.revision ? selected : null;
  const profiles = useMemo(() => {
    const people = directory ?? [];
    return extra ? [...people, extra] : people;
  }, [directory, extra]);
  const days = dashboard.currentData?.employee_days;
  const showMinimums = !inMatrix;
  const minimums = useMemo(() => {
    if (!showMinimums || !days || !schedule || !policy) return null;
    return staffMinimums(profiles, schedule, policy, days);
  }, [showMinimums, days, schedule, policy, profiles]);
  const { label } = useMemo(() => staffLabels(profiles), [profiles]);
  const find = useMemo(
    () => staffSearchIndex(employees ?? [], label),
    [employees, label],
  );
  const visible = useMemo(() => {
    const filtered = find(search).filter((person) =>
      matchesPeople(person, filters),
    );
    if (effectiveSortBy === "name") return filtered;
    const typeOrder = { full_time: 0, part_time: 1, prn: 2 };
    return [...filtered].sort((a, b) => {
      if (effectiveSortBy === "type") {
        return (
          typeOrder[a.employment_type] - typeOrder[b.employment_type] ||
          label(a.id, a.display_name).localeCompare(label(b.id, b.display_name))
        );
      }
      const gap = (p: Employee) => {
        const minimum = minimums?.get(p.id);
        return minimum?.hours ? minimum.shortfall : 0;
      };
      return (
        gap(b) - gap(a) ||
        label(a.id, a.display_name).localeCompare(label(b.id, b.display_name))
      );
    });
  }, [find, search, filters, effectiveSortBy, minimums, label]);
  const counts = useMemo(
    () => (employees ? countPeople(employees) : null),
    [employees],
  );
  // A save that finishes after you left and came back shows in the list.
  useOtherScreenChanges(() => {
    list.reload();
    dashboard.reload();
    settings.reload();
    templates.reload();
    positions.reload();
  });

  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(0);
  const importedNotice =
    imported > 0
      ? `Imported ${plural(imported, "person", "people")}. Check their hours and what they can work before you build a schedule.`
      : "";
  useAnnouncement(importedNotice);
  const [question, setQuestion] = useState<Question | null>(null);
  const mutation = useRecordMutation();
  const { feedback, setFeedback, run } = mutation;
  const [reading, setReading] = useState(false);
  const busy = mutation.busy || reading;

  const sheet = useRef<PersonSheetHandle>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLElement>(null);
  const focusAfterRender = useFocusAfterRender();

  // A fact being changed on the sheet, or a restriction or set schedule.
  const [factDirty, setFactDirty] = useState(false);
  const edits = useDraftSwitch();
  const dirty = factDirty || edits.dirty;
  const { saving: pageWritePending } = useDraftSave();
  const sheetProtected =
    dirty || edits.saving || pageWritePending || hasPendingWrite();
  const selectedName = selection
    ? label(selection.employee.id, selection.employee.display_name)
    : "";
  const details = `the details of ${selectedName}`;
  useWriteGuard(mutation.busy, details, feedback?.failed);
  useWindowDraft(
    dirty,
    edits.dirty ? `a restriction or set schedule for ${selectedName}` : details,
  );
  /** What waits for an answer about unsaved edits. */
  const [held, setHeld] = useState<(() => void) | null>(null);
  const awaitingAnswer = useRef(false);
  const allowingLocalUrlRef = useRef<string | null>(null);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const nextSync =
      nextLocation.state &&
      typeof nextLocation.state === "object" &&
      "localUrlSync" in nextLocation.state
        ? (nextLocation.state as { localUrlSync?: unknown }).localUrlSync
        : undefined;
    if (
      currentLocation.pathname === nextLocation.pathname &&
      allowingLocalUrlRef.current !== null &&
      nextSync === allowingLocalUrlRef.current
    ) {
      return false;
    }
    const block =
      !!pendingDrafts() &&
      (currentLocation.pathname !== nextLocation.pathname ||
        nextLocation.search !== currentLocation.search ||
        // The same link to a person again replaces the sheet too.
        new URLSearchParams(nextLocation.search).has("employee"));
    awaitingAnswer.current = block || held !== null;
    return block;
  });
  const blocked = blocker.state === "blocked";
  const canSaveFact =
    factDirty && !edits.dirty && !adding && !importing && !question && !busy;

  function leave(action: () => void) {
    if (!dirty && !hasPendingWrite()) return action();
    awaitingAnswer.current = true;
    setHeld(() => action);
  }
  function stay() {
    if (!awaitingAnswer.current) return;
    awaitingAnswer.current = false;
    setHeld(null);
    blocker.reset?.();
  }
  function resume(discard: boolean) {
    if (!awaitingAnswer.current) return;
    awaitingAnswer.current = false;
    setHeld(null);
    if (discard) sheet.current?.reset();
    if (blocked) return blocker.proceed();
    held?.();
  }
  async function saveAndContinue() {
    if (!(await sheet.current?.save())) stay();
  }

  // Track navigation arrivals immediately (even while the directory is loading
  // or after a refresh fails) and resolve the latest effective request once a
  // fresh `list.currentData` response is ready. This keeps local replacements,
  // external links, view switches, and retries on one coherent path.
  const currentQuery = searchParams.toString();
  const linkKey = `${currentQuery}:${searchParams.has("employee") ? locationKey : ""}`;
  const [handledLocation, setHandledLocation] = useState<string | null>(null);
  const [unresolved, setUnresolved] = useState<UnresolvedRequest | null>(null);
  const [pendingRetireUrl, setPendingRetireUrl] = useState<{
    readonly filters: PeopleFilters;
    readonly keepMatrix: boolean;
  } | null>(null);
  const [sheetEpoch, setSheetEpoch] = useState(0);
  const [pendingUrlSync, setPendingUrlSync] = useState<{
    readonly token: string;
    readonly fromKey: string;
    readonly ignored: readonly string[];
    readonly supersededTokens: readonly string[];
    readonly to: string;
  } | null>(null);
  useEffect(() => {
    if (allowingLocalUrlRef.current !== null && pendingUrlSync === null) {
      allowingLocalUrlRef.current = null;
    }
  }, [pendingUrlSync]);

  let currentUnresolved = unresolved;
  let externalArrived = false;
  let selectionUpdated = false;
  if (pendingUrlSync !== null) {
    const isOwnCommit =
      currentQuery === pendingUrlSync.to &&
      localSyncToken === pendingUrlSync.token;
    const isFromKeyRender =
      locationKey === pendingUrlSync.fromKey &&
      pendingUrlSync.ignored.includes(currentQuery);
    const isSupersededCommit =
      localSyncToken !== null &&
      pendingUrlSync.supersededTokens.includes(localSyncToken) &&
      pendingUrlSync.ignored.includes(currentQuery);
    const isPendingIntermediate =
      !isOwnCommit && (isFromKeyRender || isSupersededCommit);
    if (isOwnCommit) {
      setPendingUrlSync(null);
      setHandledLocation(linkKey);
    } else if (!isPendingIntermediate) {
      // An unrelated external navigation arrived while our replacement was in flight.
      setPendingUrlSync(null);
      externalArrived = true;
    }
  } else if (handledLocation !== linkKey) {
    externalArrived = true;
  }

  let effectiveFilters = filters;
  if (externalArrived) {
    const isInitialMount = handledLocation === null;
    const linkedId = searchParams.get("employee");
    const wantsMatrix = searchParams.get("view") === "matrix";
    const nextView: "people" | "matrix" = wantsMatrix ? "matrix" : "people";
    const nextGroup =
      parseGroupParam(searchParams.get("group")) ?? everyone.holidayGroup;
    const nextStatus =
      parseStatusParam(searchParams.get("show")) ?? everyone.status;
    setHandledLocation(linkKey);
    if (pendingRetireUrl !== null) setPendingRetireUrl(null);
    if (nextView !== view) {
      setView(nextView);
    }
    if (nextGroup !== filters.holidayGroup || nextStatus !== filters.status) {
      effectiveFilters = {
        ...filters,
        holidayGroup: nextGroup,
        status: nextStatus,
      };
      setFilters(effectiveFilters);
    }
    // Never keep displaying or acting on a previous employee while a different
    // linked employee or external unlinked view is waiting for fresh directory data.
    setMissingEmployeeId(null);
    if (linkedId !== null) {
      if (selection !== null && selection.employee.id !== linkedId) {
        selectionUpdated = true;
        setSelection(null);
      }
    } else if (selection !== null) {
      selectionUpdated = true;
      setSelection(null);
    }
    const nextRequest: UnresolvedRequest = {
      query: currentQuery,
      pendingEpoch: !isInitialMount && !wantsMatrix && linkedId !== null,
      statusOverridden: false,
      groupOverridden: false,
    };
    currentUnresolved = nextRequest;
    setUnresolved(nextRequest);
  }

  function firstMatchingPerson(
    pool: readonly Employee[] | null,
    targetFilters: PeopleFilters,
    targetMatrix: boolean,
    targetSearch = search,
  ): Employee | null {
    if (!pool) return null;
    const targetListFilter = targetMatrix ? "active" : targetFilters.status;
    const byStatus =
      targetListFilter === "all"
        ? pool
        : pool.filter((person) => matchesFilter(person, targetListFilter));
    const filtered = staffSearchIndex(
      byStatus,
      label,
    )(targetSearch).filter((person) => matchesPeople(person, targetFilters));
    return filtered.find(isActive) ?? filtered[0] ?? null;
  }

  if (directory && list.currentData && currentUnresolved !== null) {
    const targetParams = new URLSearchParams(currentUnresolved.query);
    const linkedId = targetParams.get("employee");
    const tab = targetParams.get("tab");
    const wantsMatrix = targetParams.get("view") === "matrix";
    selectionUpdated = true;
    if (linkedId !== null) {
      const found = directory.find((person) => person.id === linkedId);
      const sameMountedProtected =
        sheetProtected &&
        selection !== null &&
        selection.employee.id === linkedId &&
        !wantsMatrix;
      if (sameMountedProtected) {
        // Protect edits or in-flight writes started on the still-mounted sheet
        // while this same-employee link was waiting for fresh directory data.
        if (found) {
          const compatible = compatibleFiltersFor(found, effectiveFilters);
          if (compatible !== effectiveFilters) {
            effectiveFilters = compatible;
            setFilters(compatible);
          }
          setMissingEmployeeId(null);
          if (!selection.chosen) {
            setSelection((now) => (now ? { ...now, chosen: true } : now));
          }
        } else {
          if (effectiveFilters.status !== "all") {
            effectiveFilters = { ...effectiveFilters, status: "all" };
            setFilters(effectiveFilters);
          }
          setMissingEmployeeId(linkedId);
        }
      } else if (
        found &&
        !isExcludedByOverriddenFilter(
          found,
          effectiveFilters,
          currentUnresolved,
        )
      ) {
        if (!wantsMatrix) {
          const compatible = compatibleFiltersFor(found, effectiveFilters);
          if (compatible !== effectiveFilters) {
            effectiveFilters = compatible;
            setFilters(compatible);
          }
        }
        setMissingEmployeeId(null);
        setSelection({
          employee: found,
          chosen: true,
          opened: (!wantsMatrix && tab && linkedFacts[tab]) || null,
          showShifts: !wantsMatrix && tab === "schedule",
        });
        if (!wantsMatrix && currentUnresolved.pendingEpoch)
          setSheetEpoch((n) => n + 1);
      } else if (
        found ||
        currentUnresolved.statusOverridden ||
        currentUnresolved.groupOverridden
      ) {
        // A newer deliberate filter takes precedence over an older incompatible
        // or missing employee link: keep the filter and retire the link + tab.
        setMissingEmployeeId(null);
        const passive = firstMatchingPerson(
          directory,
          effectiveFilters,
          wantsMatrix,
        );
        setSelection(
          passive
            ? {
                employee: passive,
                chosen: false,
                opened: null,
                showShifts: false,
              }
            : null,
        );
        setPendingRetireUrl({
          filters: effectiveFilters,
          keepMatrix: wantsMatrix,
        });
      } else {
        if (!wantsMatrix && effectiveFilters.status !== "all") {
          effectiveFilters = { ...effectiveFilters, status: "all" };
          setFilters(effectiveFilters);
        }
        setSelection(null);
        setMissingEmployeeId(linkedId);
      }
    } else {
      setMissingEmployeeId(null);
      if (!sheetProtected) {
        const passive = firstMatchingPerson(
          directory,
          effectiveFilters,
          wantsMatrix,
        );
        setSelection(
          passive
            ? {
                employee: passive,
                chosen: false,
                opened: null,
                showShifts: false,
              }
            : null,
        );
      }
    }
    currentUnresolved = null;
    setUnresolved(null);
  }
  const started = handledLocation !== null && currentUnresolved === null;
  const linked = searchParams.has("employee");
  useEffect(() => {
    if (started && linked && document.activeElement === document.body)
      (heading.current ?? pageHeading.current)?.focus({ preventScroll: true });
  }, [started, linked, handledLocation]);
  // Role matrix saves land in the list. A sheet without edits follows them.
  if (
    !externalArrived &&
    !selectionUpdated &&
    currentUnresolved === null &&
    selection &&
    !dirty &&
    latest &&
    latest.revision > selection.employee.revision
  ) {
    setSelection((now) =>
      now &&
      now.employee.id === latest.id &&
      latest.revision > now.employee.revision
        ? { ...now, employee: latest }
        : now,
    );
  }

  function replaceQuery(
    next: URLSearchParams,
    {
      clearsUnresolved = false,
      keepUnresolved = false,
      statusOverridden = false,
      groupOverridden = false,
    }: {
      clearsUnresolved?: boolean;
      keepUnresolved?: boolean;
      statusOverridden?: boolean;
      groupOverridden?: boolean;
    } = {},
  ) {
    const effectiveQuery = pendingUrlSync ? pendingUrlSync.to : currentQuery;
    const nextQuery = next.toString();
    if (pendingRetireUrl !== null) setPendingRetireUrl(null);
    if (keepUnresolved) {
      setUnresolved({
        query: nextQuery,
        pendingEpoch: false,
        statusOverridden: false,
        groupOverridden: false,
      });
    } else if (clearsUnresolved) {
      setUnresolved(null);
    } else if (unresolved !== null) {
      const nextStatusOverridden =
        unresolved.statusOverridden || statusOverridden;
      const nextGroupOverridden = unresolved.groupOverridden || groupOverridden;
      if (
        nextQuery !== unresolved.query ||
        nextStatusOverridden !== unresolved.statusOverridden ||
        nextGroupOverridden !== unresolved.groupOverridden
      ) {
        setUnresolved({
          ...unresolved,
          query: nextQuery,
          statusOverridden: nextStatusOverridden,
          groupOverridden: nextGroupOverridden,
        });
      }
    }
    if (nextQuery === effectiveQuery) return;
    const token = crypto.randomUUID();
    allowingLocalUrlRef.current = token;
    setPendingUrlSync((prev) => ({
      token,
      fromKey: prev ? prev.fromKey : locationKey,
      ignored: prev
        ? [...new Set([...prev.ignored, currentQuery, prev.to])]
        : [currentQuery],
      supersededTokens: prev ? [...prev.supersededTokens, prev.token] : [],
      to: nextQuery,
    }));
    setSearchParams(next, { replace: true, state: { localUrlSync: token } });
  }
  function baseParams() {
    return new URLSearchParams(
      pendingUrlSync ? pendingUrlSync.to : currentQuery,
    );
  }
  function retainedEmployee(base: URLSearchParams): Employee | null {
    return unresolved === null &&
      selected &&
      (selection?.chosen || base.has("employee"))
      ? selected
      : null;
  }
  function applyFilterParams(
    next: URLSearchParams,
    targetFilters: PeopleFilters,
  ) {
    if (
      targetFilters.holidayGroup === "a" ||
      targetFilters.holidayGroup === "b" ||
      targetFilters.holidayGroup === "none"
    ) {
      next.set("group", targetFilters.holidayGroup);
    } else {
      next.delete("group");
    }
    if (targetFilters.status !== everyone.status) {
      next.set("show", targetFilters.status);
    } else {
      next.delete("show");
    }
  }
  function syncFilterUrl(
    targetFilters: PeopleFilters,
    overrides?: { statusOverridden?: boolean; groupOverridden?: boolean },
  ) {
    const next = baseParams();
    applyFilterParams(next, targetFilters);
    replaceQuery(next, overrides);
  }
  function syncStaffFromMatrixUrl(targetFilters: PeopleFilters) {
    const next = baseParams();
    next.delete("view");
    next.delete("tab");
    const keepEmployee = retainedEmployee(next);
    if (keepEmployee) next.set("employee", keepEmployee.id);
    applyFilterParams(next, targetFilters);
    replaceQuery(next);
  }
  function syncMatrixUrl(targetFilters: PeopleFilters) {
    const next = baseParams();
    next.set("view", "matrix");
    next.delete("tab");
    const keepEmployee = retainedEmployee(next);
    if (keepEmployee) next.set("employee", keepEmployee.id);
    applyFilterParams(next, targetFilters);
    replaceQuery(next);
  }
  function clearChosenUrl(
    targetFilters: PeopleFilters,
    {
      keepMatrix = false,
      keepUnresolved = false,
    }: { keepMatrix?: boolean; keepUnresolved?: boolean } = {},
  ) {
    const next = baseParams();
    next.delete("employee");
    next.delete("tab");
    if (keepMatrix) next.set("view", "matrix");
    else next.delete("view");
    applyFilterParams(next, targetFilters);
    replaceQuery(next, {
      clearsUnresolved: !keepUnresolved,
      keepUnresolved,
    });
  }
  const appliedRetireRef = useRef<{
    readonly filters: PeopleFilters;
    readonly keepMatrix: boolean;
  } | null>(null);
  const commitRetireUrl = useEffectEvent(
    (target: {
      readonly filters: PeopleFilters;
      readonly keepMatrix: boolean;
    }) => {
      if (appliedRetireRef.current === target) return;
      appliedRetireRef.current = target;
      clearChosenUrl(target.filters, { keepMatrix: target.keepMatrix });
    },
  );
  useEffect(() => {
    if (pendingRetireUrl) commitRetireUrl(pendingRetireUrl);
  }, [pendingRetireUrl]);
  function syncSelectionUrl(
    employee: Employee,
    targetFilters: PeopleFilters,
    { preserveTab = false }: { preserveTab?: boolean } = {},
  ) {
    const next = baseParams();
    next.delete("view");
    if (!preserveTab) next.delete("tab");
    next.set("employee", employee.id);
    applyFilterParams(next, targetFilters);
    replaceQuery(next, { clearsUnresolved: true });
  }
  function syncAddedUrl(
    employee: Employee,
    keepMatrix: boolean,
    targetFilters: PeopleFilters,
  ) {
    const next = baseParams();
    if (keepMatrix) next.set("view", "matrix");
    else next.delete("view");
    next.delete("tab");
    next.set("employee", employee.id);
    applyFilterParams(next, targetFilters);
    replaceQuery(next, { clearsUnresolved: true });
  }
  function clearDeletedEmployeeUrl(
    deletedId: string,
    targetFilters: PeopleFilters,
  ) {
    const next = baseParams();
    if (next.get("employee") === deletedId) next.delete("employee");
    next.delete("tab");
    applyFilterParams(next, targetFilters);
    replaceQuery(next, { clearsUnresolved: true });
  }

  function open(employee: Employee) {
    setSelection({ employee, chosen: true, opened: null, showShifts: false });
    setMissingEmployeeId(null);
    setUnresolved(null);
    setPendingRetireUrl(null);
    setFeedback(null);
  }
  function choose(employee: Employee) {
    const nextFilters = compatibleFiltersFor(employee, filters);
    if (employee.id === selectedId && unresolved === null) {
      if (nextFilters !== filters) setFilters(nextFilters);
      setSelection((now) => now && { ...now, chosen: true });
      setMissingEmployeeId(null);
      const base = baseParams();
      const sameLinked = base.get("employee") === employee.id;
      syncSelectionUrl(employee, nextFilters, { preserveTab: sameLinked });
      focusAfterRender(() => heading.current, true);
      return;
    }
    leave(() => {
      if (nextFilters !== filters) setFilters(nextFilters);
      open(employee);
      syncSelectionUrl(employee, nextFilters);
      // A narrow window swaps the list for the sheet.
      focusAfterRender(() => heading.current, true);
    });
  }
  // Stable, so typing in the search box draws only the rows that change.
  const onChoose = useStableHandler(choose);
  const show = useCallback((employee: Employee) => {
    setSelection((now) =>
      now?.employee.id === employee.id &&
      now.employee.revision <= employee.revision
        ? { ...now, employee }
        : now,
    );
  }, []);
  function update(employee: Employee) {
    show(employee);
    remember(employee);
    // The desktop orders the directory by display name.
    if (
      selected?.id !== employee.id ||
      selected.display_name !== employee.display_name
    )
      list.reload();
  }
  function back() {
    setSelection(
      (now) =>
        now && { ...now, chosen: false, opened: null, showShifts: false },
    );
    setMissingEmployeeId(null);
    clearChosenUrl(filters);
    focusAfterRender(
      () =>
        pane.current?.querySelector<HTMLElement>(".people-row[aria-current]") ??
        searchBox.current,
    );
  }
  function canRestorePassive() {
    return (
      selection === null &&
      unresolved === null &&
      missingEmployeeId === null &&
      !sheetProtected &&
      Boolean(list.currentData)
    );
  }
  function passiveSelectionFor(
    targetFilters: PeopleFilters,
    targetMatrix: boolean,
    targetSearch: string,
  ): Selection | null {
    const nextPassive = firstMatchingPerson(
      directory,
      targetFilters,
      targetMatrix,
      targetSearch,
    );
    return nextPassive
      ? {
          employee: nextPassive,
          chosen: false,
          opened: null,
          showShifts: false,
        }
      : null;
  }
  function updateSearch(nextSearch: string) {
    setSearch(nextSearch);
    if (!canRestorePassive()) return;
    const nextPassive = passiveSelectionFor(filters, inMatrix, nextSearch);
    if (nextPassive) setSelection(nextPassive);
  }
  function updateFilters(
    nextFilters: PeopleFilters,
    { clearSearch = false }: { clearSearch?: boolean } = {},
  ) {
    const statusChanged = nextFilters.status !== filters.status;
    const groupChanged = nextFilters.holidayGroup !== filters.holidayGroup;
    const urlFiltersChanged = statusChanged || groupChanged;
    const retiresSelection =
      urlFiltersChanged &&
      ((selection !== null &&
        !matchesUrlFilters(selection.employee, nextFilters, inMatrix)) ||
        (unresolved === null && missingEmployeeId !== null));
    const restoresPassive = !retiresSelection && canRestorePassive();
    const apply = () => {
      if (clearSearch) setSearch("");
      setFilters(nextFilters);
      if (retiresSelection) {
        setSelection(
          passiveSelectionFor(nextFilters, inMatrix, clearSearch ? "" : search),
        );
        setMissingEmployeeId(null);
        setFeedback(null);
        clearChosenUrl(nextFilters, {
          keepMatrix: inMatrix,
          keepUnresolved: !list.currentData,
        });
      } else {
        if (restoresPassive) {
          const nextPassive = passiveSelectionFor(
            nextFilters,
            inMatrix,
            clearSearch ? "" : search,
          );
          if (nextPassive) setSelection(nextPassive);
        }
        syncFilterUrl(nextFilters, {
          statusOverridden: statusChanged,
          groupOverridden: groupChanged,
        });
      }
    };
    if (retiresSelection) {
      leave(apply);
    } else {
      apply();
    }
  }
  function clearFilters() {
    // Clearing matrix filters leaves the People status choice intact.
    updateFilters(
      inMatrix ? { ...everyone, status: filters.status } : everyone,
      { clearSearch: true },
    );
  }
  function openMatrix() {
    leave(() => {
      setFeedback(null);
      // The sheet is built again on the way back and would open the same fact.
      setSelection((now) => now && { ...now, opened: null, showShifts: false });
      setSortBy((current) => (current === "shortfall" ? "name" : current));
      setView("matrix");
      syncMatrixUrl(filters);
      focusAfterRender(() => pageHeading.current);
    });
  }
  function openStaffFromMatrix() {
    leave(() => {
      const base = baseParams();
      const keepEmployee = retainedEmployee(base);
      const nextFilters = keepEmployee
        ? compatibleFiltersFor(keepEmployee, filters)
        : missingEmployeeId !== null && filters.status !== "all"
          ? { ...filters, status: "all" as const }
          : filters;
      if (nextFilters !== filters) setFilters(nextFilters);
      if (unresolved === null && !keepEmployee && missingEmployeeId === null) {
        if (
          selection &&
          !matchesUrlFilters(selection.employee, nextFilters, false)
        ) {
          setSelection(passiveSelectionFor(nextFilters, false, search));
        } else if (!selection && !sheetProtected && Boolean(list.currentData)) {
          const nextPassive = passiveSelectionFor(nextFilters, false, search);
          if (nextPassive) setSelection(nextPassive);
        }
      }
      setView("people");
      syncStaffFromMatrixUrl(nextFilters);
      focusAfterRender(() => pageHeading.current);
    });
  }

  // The ⋯ menu closes before its choice runs and gives focus back to its
  // button, which is disabled while the action runs. If focus was lost, return
  // it there, or to the person's name when the button is gone.
  function recoverFocus() {
    focusAfterRender(() => {
      const button = pressed.current;
      if (!button?.checkVisibility() || button.matches(":disabled"))
        return heading.current;
      // A failed action has just scrolled its error into view.
      button.focus({ preventScroll: true });
      return null;
    }, true);
  }
  function closeQuestion() {
    setQuestion(null);
    recoverFocus();
  }
  async function read(action: () => Promise<void>) {
    const active = document.activeElement;
    pressed.current = active instanceof HTMLElement ? active : null;
    setReading(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setFeedback({ message: errorText(error), stale: false, failed: true });
    } finally {
      setReading(false);
      recoverFocus();
    }
  }
  function reloadPerson() {
    if (!selectedId) return;
    void read(async () => {
      update(readCommandResult(await getEmployee(selectedId)));
      setFeedback({
        message: "Loaded the latest saved version.",
        stale: false,
        failed: false,
      });
    });
  }
  function askReset(employee: Employee) {
    void read(async () => {
      const result = await previewEmploymentDefaults(employee);
      if (result.status === "success" || result.status === "no_change")
        setQuestion({ kind: "reset", employee, preview: result.data });
      else mutationFeedback(result, undefined, setFeedback, "");
    });
  }
  function askDelete(employee: Employee) {
    void read(async () => {
      const result = await deleteEmployee(employee, false);
      if (result.status === "requires_confirmation")
        setQuestion({ kind: "delete", employee, preview: result.data });
      else mutationFeedback(result, undefined, setFeedback, "");
    });
  }
  function reset(preview: ResetPreview) {
    void run(() => resetEmploymentDefaults(preview), {
      success: `Reset to ${typeWords[preview.employment_type]} defaults.`,
      onSuccess: (saved) => {
        sheet.current?.reset();
        update(saved);
        closeQuestion();
      },
      onFailure: closeQuestion,
    });
  }
  function archive(employee: Employee) {
    void run(() => archiveEmployee(employee), {
      success: "Employee archived.",
      onSuccess: (saved) => {
        sheet.current?.reset();
        update(saved);
        setQuestion(null);
        focusAfterRender(() => heading.current);
      },
      onFailure: closeQuestion,
    });
  }
  function remove(employee: Employee) {
    void run(() => deleteEmployee(employee, true), {
      success: `${label(employee.id, employee.display_name)} deleted.`,
      onSuccess: () => {
        sheet.current?.reset();
        setQuestion(null);
        setSelection(null);
        setMissingEmployeeId(null);
        clearDeletedEmployeeUrl(employee.id, filters);
        focusAfterRender(() => addButton.current);
        list.reload();
      },
      onFailure: closeQuestion,
    });
  }

  const missingNotice = missingEmployeeId && (
    <p className="notice notice-error">
      The linked person is no longer in the staff list. Choose someone else.
    </p>
  );
  const notice = (
    <>
      {missingNotice}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={reloadPerson}
        reloadLabel="Load the latest version"
      />
    </>
  );
  const pendingLinkedId =
    currentUnresolved !== null
      ? new URLSearchParams(currentUnresolved.query).get("employee")
      : null;
  const pendingLinkExcluded =
    pendingLinkedId !== null &&
    currentUnresolved !== null &&
    (currentUnresolved.statusOverridden || currentUnresolved.groupOverridden) &&
    directory !== null &&
    (() => {
      const match = directory.find((person) => person.id === pendingLinkedId);
      return (
        !match ||
        isExcludedByOverriddenFilter(match, effectiveFilters, currentUnresolved)
      );
    })();
  const tabEmployeeId =
    currentUnresolved !== null
      ? pendingLinkExcluded
        ? null
        : pendingLinkedId
      : selection?.chosen
        ? selectedId
        : null;
  const importNotice = importedNotice && (
    <div className="notice notice-success">
      <p>{importedNotice}</p>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          setImported(0);
          focusAfterRender(() => searchBox.current);
        }}
      >
        Dismiss
      </button>
    </div>
  );
  const finder = (
    <PeopleSearch box={searchBox} value={search} onChange={updateSearch} />
  );
  const filterMenu = (
    <PeopleFilterMenu
      filters={applied}
      counts={counts}
      disabled={busy}
      activeOnly={inMatrix}
      onChange={(next) =>
        updateFilters(inMatrix ? { ...next, status: filters.status } : next)
      }
    />
  );
  const activeFilterChips: {
    key: string;
    label: string;
    next: PeopleFilters;
  }[] = [];
  if (!inMatrix && filters.status !== everyone.status) {
    const statusLabels: Record<typeof filters.status, string> = {
      current: "Current",
      active: "Active",
      inactive: "Inactive",
      archived: "Archived",
      all: "All staff",
    };
    activeFilterChips.push({
      key: "status",
      label: statusLabels[filters.status],
      next: { ...filters, status: everyone.status },
    });
  }
  if (filters.type !== "all") {
    activeFilterChips.push({
      key: "type",
      label: typeWords[filters.type],
      next: { ...filters, type: "all" },
    });
  }
  if (filters.holidayGroup !== "all") {
    activeFilterChips.push({
      key: "holidayGroup",
      label:
        filters.holidayGroup === "none"
          ? "No holiday group"
          : `Group ${filters.holidayGroup.toUpperCase()}`,
      next: { ...filters, holidayGroup: "all" },
    });
  }
  if (filters.nights) {
    activeFilterChips.push({
      key: "nights",
      label: "Works nights",
      next: { ...filters, nights: false },
    });
  }
  if (filters.weekends) {
    activeFilterChips.push({
      key: "weekends",
      label: "Works weekends",
      next: { ...filters, weekends: false },
    });
  }
  if (filters.entered) {
    activeFilterChips.push({
      key: "entered",
      label: "Explicit availability only",
      next: { ...filters, entered: false },
    });
  }
  const narrowed =
    search.trim() !== "" ||
    activeFilterCount(applied, inMatrix) > 0 ||
    isFiltered(applied);
  const status = (
    <p className="people-count">
      <span role="status">
        {counts &&
          (narrowed || counts.total > 0) &&
          countWords(visible.length, counts, applied.status)}
      </span>
      {narrowed && activeFilterChips.length === 0 && (
        <button
          type="button"
          className="btn-link"
          onClick={() => {
            updateSearch("");
            focusAfterRender(() => searchBox.current);
          }}
        >
          Clear search
        </button>
      )}
    </p>
  );
  const listError = list.error && (
    <LoadError
      message={`The staff list couldn’t be loaded. ${list.error}`}
      onRetry={list.reload}
    />
  );

  const rosterEmpty =
    !inMatrix &&
    employees !== null &&
    counts !== null &&
    counts.total === 0 &&
    !narrowed &&
    !list.error;

  return (
    <section
      aria-labelledby="page-title"
      className={view === "matrix" ? "people people-matrix" : "people"}
    >
      {view === "matrix" ? (
        <div className="people-shell">
          <header className="people-header">
            <h1
              id="page-title"
              ref={pageHeading}
              tabIndex={-1}
              className="visually-hidden"
            >
              Role matrix
            </h1>
            <PeopleTabs
              employeeId={tabEmployeeId}
              view="matrix"
              onSelectView={(next) => {
                if (next === "people") openStaffFromMatrix();
              }}
            />
            <span className="push" />
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={busy}
              onClick={() =>
                leave(() => {
                  setImported(0);
                  setImporting(true);
                })
              }
            >
              Import…
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => leave(() => setAdding(true))}
            >
              Add person
            </button>
          </header>
          <div className="people-matrix-body">
            {status}
            {listError}
            {employees !== null ? (
              <RoleMatrix
                employees={visible}
                allEmployees={employees}
                label={label}
                narrowed={narrowed}
                staffControls={
                  <>
                    {finder}
                    {filterMenu}
                  </>
                }
                activeChips={
                  activeFilterChips.length > 0 ? (
                    <div
                      className="pill-row people-active-chips"
                      aria-label="Active staff filters"
                    >
                      {activeFilterChips.map((chip) => (
                        <button
                          key={chip.key}
                          type="button"
                          className="pill is-active"
                          disabled={busy}
                          aria-label={`Remove filter: ${chip.label}`}
                          onClick={() => updateFilters(chip.next)}
                        >
                          {chip.label} ×
                        </button>
                      ))}
                      <button
                        type="button"
                        className="btn-link people-clear-all"
                        disabled={busy}
                        onClick={() => {
                          clearFilters();
                          focusAfterRender(() => searchBox.current);
                        }}
                      >
                        Clear all
                      </button>
                    </div>
                  ) : null
                }
                onClearFilters={() => {
                  clearFilters();
                  focusAfterRender(() => searchBox.current);
                }}
                onAddPerson={() => leave(() => setAdding(true))}
                onSelectEmployee={(employee) =>
                  leave(() => {
                    // The table shows active people whatever the status filter
                    // says, and the list beside the sheet has to hold this one.
                    const nextFilters = compatibleFiltersFor(employee, filters);
                    setView("people");
                    if (nextFilters !== filters) setFilters(nextFilters);
                    open(employee);
                    syncSelectionUrl(employee, nextFilters);
                    focusAfterRender(() => heading.current);
                  })
                }
                positions={positions}
                onEmployeeSaved={remember}
                onReload={list.reload}
                staffReady={!!list.currentData}
              />
            ) : (
              list.loading && <LoadingLine text="Loading people…" />
            )}
          </div>
        </div>
      ) : (
        <div className="people-shell">
          <header className="people-header">
            <h1
              id="page-title"
              ref={pageHeading}
              tabIndex={-1}
              className="visually-hidden"
            >
              People
            </h1>
            <PeopleTabs
              employeeId={tabEmployeeId}
              view="people"
              onSelectView={(next) => {
                if (next === "matrix") openMatrix();
              }}
            />
            <span className="push" />
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              disabled={busy}
              onClick={() =>
                leave(() => {
                  setImported(0);
                  setImporting(true);
                })
              }
            >
              Import…
            </button>
            <button
              ref={addButton}
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => leave(() => setAdding(true))}
            >
              Add person
            </button>
          </header>
          {rosterEmpty ? (
            <div className="people-empty-full">
              {importNotice}
              {notice}
              <div className="empty">
                <h2>No staff added yet</h2>
                <p>
                  Add people one by one, or import a roster spreadsheet to get
                  started.
                </p>
                <div className="cluster" style={{ justifyContent: "center" }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => leave(() => setAdding(true))}
                  >
                    Add person
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      leave(() => {
                        setImported(0);
                        setImporting(true);
                      })
                    }
                  >
                    Import roster…
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              className={`people-panes${selection && (selection.chosen || dirty) ? " has-person" : ""}`}
            >
              <div className="people-pane" ref={pane}>
                <div className="people-controls">
                  {finder}
                  {filterMenu}
                  <label className="people-sort">
                    <span className="visually-hidden">Sort people by</span>
                    <select
                      aria-label="Sort people by"
                      value={sortBy}
                      disabled={busy}
                      onChange={(e) =>
                        setSortBy(
                          e.target.value as "name" | "shortfall" | "type",
                        )
                      }
                    >
                      <option value="name">Sort: Name</option>
                      <option value="shortfall">Sort: Hours short</option>
                      <option value="type">Sort: Type</option>
                    </select>
                  </label>
                </div>
                {activeFilterChips.length > 0 && (
                  <div
                    className="pill-row people-active-chips"
                    aria-label="Active filters"
                  >
                    {activeFilterChips.map((chip) => (
                      <button
                        key={chip.key}
                        type="button"
                        className="pill is-active"
                        disabled={busy}
                        aria-label={`Remove filter: ${chip.label}`}
                        onClick={() => updateFilters(chip.next)}
                      >
                        {chip.label} ×
                      </button>
                    ))}
                    <button
                      type="button"
                      className="btn-link people-clear-all"
                      disabled={busy}
                      onClick={() => {
                        clearFilters();
                        focusAfterRender(() => searchBox.current);
                      }}
                    >
                      Clear all
                    </button>
                  </div>
                )}
                <div className="people-meta-row">{status}</div>
                {importNotice}
                {!selection && notice}
                {listError}
                {dashboard.error && (
                  <LoadError
                    message={`Hours aren’t shown. ${dashboard.error}`}
                    onRetry={dashboard.reload}
                  />
                )}
                {settings.error && (
                  <LoadError
                    message={`Minimums could not be checked. ${settings.error}`}
                    onRetry={settings.reload}
                  />
                )}
                {employees === null ? (
                  list.loading && <LoadingLine text="Loading people…" />
                ) : visible.length > 0 ? (
                  <PeopleList
                    people={visible}
                    label={label}
                    selectedId={selectedId}
                    minimums={minimums}
                    span={
                      schedule
                        ? rangeWithYear(schedule.start_date, schedule.end_date)
                        : ""
                    }
                    minutes={minutes}
                    disabled={busy}
                    onChoose={onChoose}
                  />
                ) : (
                  <p className="people-none">
                    {narrowed
                      ? "Nobody matches."
                      : "Nobody here yet. Add people one by one, or import a roster."}
                  </p>
                )}
              </div>
              {/* A restriction or set schedule has its own revision. While the
                  preview reads its counts, disable child saves, including Ctrl+S. */}
              <fieldset
                className="people-sheet"
                aria-label={selectedName || undefined}
                disabled={reading}
              >
                {selection ? (
                  <PersonSheet
                    key={`${selection.employee.id}:${sheetEpoch}`}
                    ref={sheet}
                    employee={selection.employee}
                    label={selectedName}
                    headingRef={heading}
                    schedule={dashboard.data ? schedule : undefined}
                    minutes={
                      minutes ? (minutes[selection.employee.id] ?? 0) : null
                    }
                    templates={templates}
                    positions={positions}
                    minimum={minimums?.get(selection.employee.id)}
                    policy={policy}
                    opened={selection.opened}
                    showShifts={selection.showShifts}
                    edits={edits}
                    busy={busy || edits.saving}
                    notice={notice}
                    menu={
                      <PersonMenu
                        employee={selection.employee}
                        onReset={() => askReset(selection.employee)}
                        onArchive={() => {
                          pressed.current =
                            document.activeElement instanceof HTMLElement
                              ? document.activeElement
                              : null;
                          setQuestion({
                            kind: "archive",
                            employee: selection.employee,
                          });
                        }}
                        onDelete={() => askDelete(selection.employee)}
                      />
                    }
                    onDirtyChange={setFactDirty}
                    onLeave={leave}
                    onEmployee={update}
                    onBack={back}
                  />
                ) : (
                  started &&
                  counts !== null &&
                  counts.total > 0 && (
                    <p className="people-none">Choose someone from the list.</p>
                  )
                )}
              </fieldset>
            </div>
          )}
        </div>
      )}
      {adding && (
        <AddPersonDialog
          directory={list.loading ? undefined : list.error ? null : directory}
          onClose={() => setAdding(false)}
          onAdded={(employee) => {
            const nextFilters = inMatrix
              ? { ...everyone, status: filters.status }
              : everyone;
            setAdding(false);
            setSearch("");
            setFilters(nextFilters);
            open(employee);
            syncAddedUrl(employee, inMatrix, nextFilters);
            list.reload();
            focusAfterRender(() =>
              inMatrix ? pageHeading.current : heading.current,
            );
          }}
        />
      )}
      {importing && (
        <RosterImport
          onClose={() => setImporting(false)}
          onSaved={(count) => {
            setImporting(false);
            setImported(count);
            clearFilters();
            list.reload();
          }}
        />
      )}
      {question && (
        <PersonQuestion
          question={question}
          name={
            question.kind === "reset"
              ? selectedName
              : label(question.employee.id, question.employee.display_name)
          }
          dirty={dirty}
          busy={busy}
          onArchive={archive}
          onDelete={remove}
          onReset={reset}
          onCancel={closeQuestion}
        />
      )}
      {edits.pending && (
        <DirtySwitchDialog
          subject={`a restriction or set schedule for ${selectedName}`}
          onCancel={edits.cancel}
          onDiscard={edits.discard}
        />
      )}
      {(blocked || held) && (
        <PeopleSwitch
          resume={resume}
          stay={stay}
          save={canSaveFact ? () => void saveAndContinue() : undefined}
        />
      )}
    </section>
  );
}

// A save started on the sheet can finish before the prompt even mounts.
// Resume the latest switch once, whichever button started the save.
function PeopleSwitch({
  resume,
  stay,
  save,
}: {
  resume: (discard: boolean) => void;
  stay: () => void;
  save: (() => void) | undefined;
}) {
  const subject = usePendingDrafts(() => resume(false), stay);
  const { saving, save: draftSave, error } = useDraftSave();
  return subject ? (
    <DirtySwitchDialog
      subject={subject}
      busy={saving}
      error={error}
      onSaveAndContinue={save ?? draftSave}
      onDiscard={() => resume(true)}
      onCancel={stay}
    />
  ) : null;
}

function PeopleSearch({
  box,
  value,
  onChange,
}: {
  box: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (text: string) => void;
}) {
  return (
    <label className="people-search">
      <SearchIcon />
      <span className="visually-hidden">Find a name</span>
      <input
        ref={box}
        type="search"
        placeholder="Find a name"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function PersonMenu({
  employee,
  onReset,
  onArchive,
  onDelete,
}: {
  employee: Employee;
  onReset: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      {employee.archived_at === null && (
        <>
          <button type="button" className="menu-item" onClick={onReset}>
            Reset to {typeWords[employee.employment_type]} defaults…
          </button>
          <button
            type="button"
            className="menu-item is-danger"
            onClick={onArchive}
          >
            Archive…
          </button>
          <hr className="menu-sep" />
        </>
      )}
      <button type="button" className="menu-item is-danger" onClick={onDelete}>
        Delete…
      </button>
    </>
  );
}

function PersonQuestion({
  question,
  name,
  dirty,
  busy,
  onArchive,
  onDelete,
  onReset,
  onCancel,
}: {
  question: Question;
  name: string;
  dirty: boolean;
  busy: boolean;
  onArchive: (employee: Employee) => void;
  onDelete: (employee: Employee) => void;
  onReset: (preview: ResetPreview) => void;
  onCancel: () => void;
}) {
  switch (question.kind) {
    case "archive":
      return (
        <Confirmation
          title={`Archive ${name}?`}
          confirmLabel="Archive"
          busyLabel="Archiving…"
          danger
          busy={busy}
          onConfirm={() => onArchive(question.employee)}
          onCancel={onCancel}
        >
          {dirty && <p>This also discards your unsaved change to them.</p>}
          <p>
            {name} won&rsquo;t be available for new schedules. Archiving
            can&rsquo;t be undone. Past schedules keep their copy.
          </p>
        </Confirmation>
      );
    case "delete":
      return (
        <Confirmation
          title={`Delete ${name}?`}
          confirmLabel="Delete person"
          busyLabel="Deleting…"
          danger
          busy={busy}
          onConfirm={() => onDelete(question.employee)}
          onCancel={onCancel}
        >
          {dirty && <p>This also discards your unsaved change to them.</p>}
          <p>{deletionSummary(question.preview, name)}</p>
        </Confirmation>
      );
    case "reset": {
      const { before, after, employment_type } = question.preview;
      return (
        <Confirmation
          title={`Reset ${name} to ${typeWords[employment_type]} defaults?`}
          confirmLabel="Reset"
          busyLabel="Resetting…"
          busy={busy}
          onConfirm={() => onReset(question.preview)}
          onCancel={onCancel}
        >
          <dl className="facts emp-reset-facts">
            <div>
              <dt>Current minimum</dt>
              <dd>{minimumDetail(before)}</dd>
            </div>
            <div>
              <dt>New minimum</dt>
              <dd>{minimumDetail(after)}</dd>
            </div>
            <div>
              <dt>Current availability rule</dt>
              <dd>
                {availabilitySentence({ ...question.employee, ...before })}
              </dd>
            </div>
            <div>
              <dt>New availability rule</dt>
              <dd>
                {availabilitySentence({ ...question.employee, ...after })}
              </dd>
            </div>
          </dl>
          <p>
            Only the minimum and the availability rule change.
            {dirty && " Your unsaved change to them is discarded."}
          </p>
        </Confirmation>
      );
    }
  }
}
