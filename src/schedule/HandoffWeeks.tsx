import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useAnnouncement } from "../lib/announce";
import {
  boardShiftClock,
  employeeLabel,
  positionDescriptionWithSlot,
  positionLabel,
  weekSpanLabel,
} from "../lib/board";
import { shortWeekdays } from "../lib/calendar";
import { firstEscape } from "../lib/dialogFocus";
import {
  dayTitle,
  handoffTicks,
  placeAxisLabels,
  type ClockDay,
  type ClockShift,
  type ClockWeek,
  type HandoffWeeksModel,
} from "../lib/handoffWeeks";
import { clockWithDay } from "../lib/localTime";
import type { PeriodWeeks } from "../lib/periods";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { AssignmentIssue } from "../lib/validation";

type Issues = ReadonlyMap<string, AssignmentIssue> | undefined;

const enabled = "button:enabled";

/** Every shift of the shown weeks on one clock, a day at a time. */
export function HandoffWeeks({
  model,
  modeSwitch,
  weeks,
  date,
  startDate,
  issues,
  selectedId,
  focusRequest,
  onOpenDay,
  onSelect,
}: {
  model: HandoffWeeksModel;
  modeSwitch?: ReactNode;
  weeks: PeriodWeeks;
  /** The day the board is on. */
  date: string;
  startDate: string;
  issues: Issues;
  selectedId: string;
  focusRequest: number;
  onOpenDay: (date: string) => void;
  onSelect: ((assignment: Assignment) => void) | undefined;
}) {
  const [personId, setPersonId] = useState<string | null>(null);
  const [axisTrackWidth, setAxisTrackWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const showEveryone = useRef<HTMLButtonElement>(null);
  const stop = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const scroller = box.current;
    if (!scroller) return;
    const measure = () => {
      const weekEl = scroller.querySelector<HTMLElement>(".hw-week");
      const weekWidth = weekEl ? weekEl.clientWidth : scroller.clientWidth;
      const rootEl = scroller.closest<HTMLElement>(".handoff-weeks");
      const gutterRaw = rootEl
        ? getComputedStyle(rootEl).getPropertyValue("--hw-gutter")
        : "";
      const gutter = Number.parseFloat(gutterRaw) || 84;
      const next = Math.max(0, Math.round(weekWidth - gutter));
      setAxisTrackWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    const grid = scroller.querySelector<HTMLElement>(".hw-grid");
    if (grid) observer.observe(grid);
    const weekEl = scroller.querySelector<HTMLElement>(".hw-week");
    if (weekEl) observer.observe(weekEl);
    return () => observer.disconnect();
  }, [weeks, model.weeks.length]);
  const ticks = useMemo(() => {
    const raw = handoffTicks(model, weeks === 1 ? 120 : 240).filter(
      (tick) => tick.minute >= 0,
    );
    const width = axisTrackWidth > 0 ? axisTrackWidth : 480;
    return placeAxisLabels(
      raw.map((tick) => ({
        minute: tick.minute,
        text: clockWithDay(tick.minute),
        priority: tick.handoff ? 2 : 1,
      })),
      model.start,
      model.end,
      width,
      "center",
    );
  }, [model, weeks, axisTrackWidth]);
  const { people, peopleOptions } = useMemo(() => {
    const people = new Map<
      string,
      { name: string; shifts: number; own: boolean }
    >();
    for (const week of model.weeks)
      for (const day of week.days)
        for (const { assignment, open } of day.shifts) {
          const id = assignment.assigned_employee_id;
          if (open || !id) continue;
          // A neighboring shift can carry a former name. Prefer the first
          // name on this schedule for both the option and the highlight.
          const person = people.get(id);
          if (person && (person.own || !day.inRange)) person.shifts++;
          else
            people.set(id, {
              name: employeeLabel(assignment),
              shifts: (person?.shifts ?? 0) + 1,
              own: day.inRange,
            });
        }
    const peopleOptions = [...people].sort((a, b) =>
      a[1].name.localeCompare(b[1].name),
    );
    return { people, peopleOptions };
  }, [model]);
  const person = personId ? people.get(personId) : undefined;
  // Their last shift here can be moved, or another period shown.
  const shownPerson = person ? personId : null;

  useAnnouncement(
    person
      ? `Only ${person.name}'s shifts stand out, ${plural(person.shifts, "shift")}.`
      : null,
    "polite",
    shownPerson,
  );

  // One Tab stop for the whole calendar. It moves on the button itself, so
  // the arrow keys do not draw several hundred bars again. Restore focus if
  // the focused bar unmounts while active.
  useLayoutEffect(() => {
    const prev = stop.current;
    if (prev?.isConnected && prev.matches(enabled)) return;
    const lost = prev !== null && document.activeElement === document.body;
    const next = box.current?.querySelector<HTMLButtonElement>(enabled) ?? null;
    markStop(next);
    if (lost) next?.focus({ preventScroll: true });
  });
  function markStop(button: HTMLButtonElement | null) {
    if (stop.current && stop.current !== button) stop.current.tabIndex = -1;
    if (button) button.tabIndex = 0;
    stop.current = button;
  }

  // Bring the board's day into view when the weeks or that day change. A day
  // that is already unobscured stays where it is. Account for sticky headings,
  // container reflows (rail/dock resize across 1200px/1900px), outer scrolling,
  // and bottom overlays without misclassifying layout clamping as user scroll.
  const firstShown = model.weeks[0]?.first;
  const placed = useRef("");
  const userScrolled = useRef(false);
  const autoScrollTarget = useRef<number | null>(null);
  const outerAutoScrollTarget = useRef<number | null>(null);
  const selectedIdRef = useRef(selectedId);
  const lastPlacementShiftIdRef = useRef<string | null>(null);
  const lastUserIntentAt = useRef(0);
  const lastOuterIntentAt = useRef(0);
  const pointerDownInRoot = useRef(false);
  const pointerDownInOuter = useRef(false);
  useLayoutEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  // Retire the remembered placement shift immediately when a board render
  // removes it (even if container dimensions and style stay unchanged), so a
  // later reappearance of the same ID cannot revive the old placement anchor.
  useLayoutEffect(() => {
    const remembered = lastPlacementShiftIdRef.current;
    if (!remembered) return;
    const root = box.current;
    if (
      !root ||
      !root.querySelector(`[data-shift="${CSS.escape(remembered)}"]`)
    ) {
      lastPlacementShiftIdRef.current = null;
    }
  }, [model]);
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    const shown = `${firstShown} ${weeks}`;
    const opening = placed.current !== shown;
    placed.current = shown;
    userScrolled.current = false;
    lastPlacementShiftIdRef.current = null;
    autoScrollTarget.current = null;
    outerAutoScrollTarget.current = null;
    let lastMaxScrollTop = Math.max(0, root.scrollHeight - root.clientHeight);
    let lastShrinkAt = 0;
    const outer = root.closest(".main-content");
    const outerScrollEl = outer instanceof HTMLElement ? outer : null;
    let lastOuterMaxScrollTop = outerScrollEl
      ? Math.max(0, outerScrollEl.scrollHeight - outerScrollEl.clientHeight)
      : 0;
    let lastOuterShrinkAt = 0;

    const visibleBounds = (frame: DOMRect) => {
      const outerRect = outerScrollEl?.getBoundingClientRect() ?? null;
      const outerTop =
        outerRect && outerScrollEl
          ? Math.max(outerRect.top + outerScrollEl.clientTop, 0)
          : 0;
      const outerBottom =
        outerRect && outerScrollEl
          ? Math.min(
              outerRect.top +
                outerScrollEl.clientTop +
                outerScrollEl.clientHeight,
              window.innerHeight,
            )
          : window.innerHeight;
      return {
        scrollportTop: Math.max(frame.top + root.clientTop, outerTop),
        scrollportBottom: Math.min(
          frame.top + root.clientTop + root.clientHeight,
          outerBottom,
        ),
      };
    };

    const readOverlayAllowance = (
      frame: DOMRect,
      scrollportTop: number,
      scrollportBottom: number,
    ) => {
      const cssVar = Number.parseFloat(
        root.style.getPropertyValue("--sb-overlay-h") ||
          getComputedStyle(root).getPropertyValue("--sb-overlay-h"),
      );
      let clearance = Number.isFinite(cssVar) && cssVar > 0 ? cssVar : 0;
      // On lazy first mount before useOverlayClearance's microtask runs, check
      // active workspace overlays directly so the day does not land behind them.
      const workspace = root.closest(".page-workspace");
      if (workspace) {
        const overlays = workspace.querySelectorAll(
          ".board-floating-dock:is(.is-batch, .is-swap), .type-it, .ws-result-bar:not(.in-sheet)",
        );
        for (const el of overlays) {
          const rect = el.getBoundingClientRect();
          if (
            rect.height <= 0 ||
            rect.width <= 0 ||
            rect.right <= frame.left ||
            rect.left >= frame.right ||
            rect.bottom <= scrollportTop ||
            rect.top >= scrollportBottom
          )
            continue;
          const overlap = scrollportBottom - rect.top;
          if (overlap > 0)
            clearance = Math.max(clearance, Math.ceil(overlap) + 8);
        }
      }
      return clearance;
    };

    const placeDate = (forceTop: boolean, allowOuterNudge: boolean) => {
      // During layout/overlay reconciliation, keep a keyboard-focused control
      // (even on a different day) or an externally selected shift in view
      // instead of snapping back to the top of the day anchor.
      const focusedEl =
        !forceTop &&
        document.activeElement instanceof HTMLElement &&
        root.contains(document.activeElement)
          ? document.activeElement
          : null;
      const selectedShiftEl =
        !forceTop && !focusedEl && selectedIdRef.current
          ? root.querySelector<HTMLElement>(
              `[data-shift="${CSS.escape(selectedIdRef.current)}"]`,
            )
          : null;
      let placementShiftEl: HTMLElement | null = null;
      if (
        !forceTop &&
        !focusedEl &&
        !selectedShiftEl &&
        !selectedIdRef.current &&
        !userScrolled.current &&
        lastPlacementShiftIdRef.current
      ) {
        placementShiftEl = root.querySelector<HTMLElement>(
          `[data-shift="${CSS.escape(lastPlacementShiftIdRef.current)}"]`,
        );
        if (!placementShiftEl) lastPlacementShiftIdRef.current = null;
      }
      const targetEl = focusedEl ?? selectedShiftEl ?? placementShiftEl;
      const day =
        targetEl?.closest<HTMLElement>("[data-day]") ??
        root.querySelector<HTMLElement>(`[data-day="${date}"]`);
      const days = day?.closest<HTMLElement>(".hw-days");
      const week = day?.closest<HTMLElement>("[data-week]");
      if (!day || !days || !week) return;
      const frame = root.getBoundingClientRect();
      const { scrollportTop, scrollportBottom } = visibleBounds(frame);
      if (scrollportBottom <= scrollportTop) return;
      const place = (targetEl ?? day).getBoundingClientRect();
      const weekTop = week.getBoundingClientRect().top;
      // The week's heading and clock stay over the top of the box.
      const stickyOffset = Math.max(
        0,
        days.getBoundingClientRect().top - weekTop,
      );
      const top = Math.max(scrollportTop, frame.top) + stickyOffset;
      const bottom = Math.max(
        top + 24,
        scrollportBottom -
          readOverlayAllowance(frame, scrollportTop, scrollportBottom),
      );
      if (
        forceTop ||
        place.top < top ||
        place.bottom <= top ||
        place.bottom > bottom ||
        place.top >= bottom
      ) {
        const delta = Math.max(
          weekTop - frame.top,
          Math.min(place.bottom - bottom, place.top - top),
        );
        if (Math.abs(delta) >= 1) {
          const before = root.scrollTop;
          root.scrollTop = before + delta;
          if (root.scrollTop !== before)
            autoScrollTarget.current = root.scrollTop;
          // If inner scroll hit its ceiling while outer .main-content clipped
          // the bottom (e.g., short window with .handoff-shell.is-weeks
          // min-height: 380px + notices), nudge outer scroll only during
          // automatic layout reconciliation.
          const applied = root.scrollTop - before;
          const remaining = delta - applied;
          if (allowOuterNudge && remaining > 1 && outerScrollEl) {
            const outerBefore = outerScrollEl.scrollTop;
            const outerCan = Math.max(
              0,
              outerScrollEl.scrollHeight -
                outerScrollEl.clientHeight -
                outerBefore,
            );
            if (outerCan > 0) {
              outerScrollEl.scrollTop =
                outerBefore + Math.min(remaining, outerCan);
              if (outerScrollEl.scrollTop !== outerBefore)
                outerAutoScrollTarget.current = outerScrollEl.scrollTop;
            }
          }
        }
      }
      const nextMax = Math.max(0, root.scrollHeight - root.clientHeight);
      if (nextMax < lastMaxScrollTop) lastShrinkAt = performance.now();
      lastMaxScrollTop = nextMax;
      if (outerScrollEl) {
        const nextOuterMax = Math.max(
          0,
          outerScrollEl.scrollHeight - outerScrollEl.clientHeight,
        );
        if (nextOuterMax < lastOuterMaxScrollTop)
          lastOuterShrinkAt = performance.now();
        lastOuterMaxScrollTop = nextOuterMax;
      }
    };

    placeDate(opening, true);

    const markUserIntent = () => {
      lastUserIntentAt.current = performance.now();
    };
    const markOuterIntent = () => {
      lastOuterIntentAt.current = performance.now();
    };
    const onPointerDown = (event: PointerEvent) => {
      // Only scrollbar interaction on the scroll container itself counts as
      // manual scroll intent; clicking a shift button inside the grid does not.
      if (event.target !== root) return;
      pointerDownInRoot.current = true;
      markUserIntent();
    };
    const onOuterPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && root.contains(event.target)) return;
      pointerDownInOuter.current = true;
      markOuterIntent();
    };
    const onPointerUp = () => {
      pointerDownInRoot.current = false;
      pointerDownInOuter.current = false;
    };
    const isManualScrollKey = (key: string) =>
      key === "PageUp" || key === "PageDown" || key === " ";
    const isOuterScrollKey = (key: string) =>
      isManualScrollKey(key) ||
      key === "ArrowUp" ||
      key === "ArrowDown" ||
      key === "Home" ||
      key === "End";
    const onKeyIntent = (event: globalThis.KeyboardEvent) => {
      if (isManualScrollKey(event.key)) markUserIntent();
    };
    const onOuterKeyIntent = (event: globalThis.KeyboardEvent) => {
      if (
        !isOuterScrollKey(event.key) ||
        (event.target instanceof Node && root.contains(event.target))
      )
        return;
      markOuterIntent();
    };
    const onScroll = () => {
      const prevMax = lastMaxScrollTop;
      const currentMax = Math.max(0, root.scrollHeight - root.clientHeight);
      if (currentMax < prevMax) lastShrinkAt = performance.now();
      lastMaxScrollTop = currentMax;
      if (
        autoScrollTarget.current !== null &&
        Math.abs(root.scrollTop - autoScrollTarget.current) < 2
      ) {
        autoScrollTarget.current = null;
        return;
      }
      autoScrollTarget.current = null;
      const now = performance.now();
      const recentIntent =
        pointerDownInRoot.current || now - lastUserIntentAt.current < 450;
      // Ignore browser-driven scroll clamping when overlay spacer or grid height shrinks.
      const clampedByShrink =
        !recentIntent &&
        (currentMax < prevMax || now - lastShrinkAt < 200) &&
        root.scrollTop >= currentMax - 2;
      if (clampedByShrink) return;
      if (recentIntent || currentMax === prevMax) {
        userScrolled.current = true;
        lastPlacementShiftIdRef.current = null;
      }
    };
    const onOuterScroll = () => {
      if (!outerScrollEl) return;
      const prevOuterMax = lastOuterMaxScrollTop;
      const currentOuterMax = Math.max(
        0,
        outerScrollEl.scrollHeight - outerScrollEl.clientHeight,
      );
      if (currentOuterMax < prevOuterMax) lastOuterShrinkAt = performance.now();
      lastOuterMaxScrollTop = currentOuterMax;
      if (
        outerAutoScrollTarget.current !== null &&
        Math.abs(outerScrollEl.scrollTop - outerAutoScrollTarget.current) < 2
      ) {
        outerAutoScrollTarget.current = null;
        return;
      }
      outerAutoScrollTarget.current = null;
      const now = performance.now();
      const recentOuterIntent =
        pointerDownInOuter.current || now - lastOuterIntentAt.current < 450;
      const outerClampedByShrink =
        !recentOuterIntent &&
        (currentOuterMax < prevOuterMax || now - lastOuterShrinkAt < 200) &&
        outerScrollEl.scrollTop >= currentOuterMax - 2;
      if (outerClampedByShrink) {
        if (!userScrolled.current) placeDate(false, false);
        return;
      }
      // Deliberate manual outer scrolling (wheel outside the grid, scrollbar
      // drag, or scroll keys) yields automatic inner placement instead of
      // fighting the user's scroll position.
      if (recentOuterIntent || currentOuterMax === prevOuterMax) {
        userScrolled.current = true;
        lastPlacementShiftIdRef.current = null;
      }
    };
    const reconcileLayout = () => {
      const nextMax = Math.max(0, root.scrollHeight - root.clientHeight);
      if (nextMax < lastMaxScrollTop) lastShrinkAt = performance.now();
      if (!userScrolled.current) placeDate(false, true);
      else lastMaxScrollTop = nextMax;
    };

    root.addEventListener("wheel", markUserIntent, { passive: true });
    root.addEventListener("touchstart", markUserIntent, { passive: true });
    root.addEventListener("pointerdown", onPointerDown, { passive: true });
    outerScrollEl?.addEventListener("wheel", markOuterIntent, {
      passive: true,
    });
    outerScrollEl?.addEventListener("touchstart", markOuterIntent, {
      passive: true,
    });
    outerScrollEl?.addEventListener("pointerdown", onOuterPointerDown, {
      passive: true,
    });
    outerScrollEl?.addEventListener("keydown", onOuterKeyIntent, {
      passive: true,
    });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    root.addEventListener("keydown", onKeyIntent, { passive: true });
    root.addEventListener("scroll", onScroll, { passive: true });
    outerScrollEl?.addEventListener("scroll", onOuterScroll, {
      passive: true,
    });
    const styleMo = new MutationObserver(reconcileLayout);
    styleMo.observe(root, { attributes: true, attributeFilter: ["style"] });
    const ro = new ResizeObserver(reconcileLayout);
    ro.observe(root);
    if (root.firstElementChild) ro.observe(root.firstElementChild);
    window.addEventListener("resize", reconcileLayout);
    return () => {
      root.removeEventListener("wheel", markUserIntent);
      root.removeEventListener("touchstart", markUserIntent);
      root.removeEventListener("pointerdown", onPointerDown);
      outerScrollEl?.removeEventListener("wheel", markOuterIntent);
      outerScrollEl?.removeEventListener("touchstart", markOuterIntent);
      outerScrollEl?.removeEventListener("pointerdown", onOuterPointerDown);
      outerScrollEl?.removeEventListener("keydown", onOuterKeyIntent);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      root.removeEventListener("keydown", onKeyIntent);
      root.removeEventListener("scroll", onScroll);
      outerScrollEl?.removeEventListener("scroll", onOuterScroll);
      styleMo.disconnect();
      ro.disconnect();
      window.removeEventListener("resize", reconcileLayout);
    };
  }, [date, firstShown, weeks]);

  // Follow a shift chosen elsewhere, such as the next one to check. Confirm
  // the target is mounted before adopting it or overriding manual scroll, and
  // track the resulting programmatic scroll so it does not lock out placement.
  useEffect(() => {
    const root = box.current;
    if (!selectedId || !root) return;
    const target = root.querySelector<HTMLElement>(
      `[data-shift="${CSS.escape(selectedId)}"]`,
    );
    if (!target) {
      lastPlacementShiftIdRef.current = null;
      return;
    }
    userScrolled.current = false;
    lastUserIntentAt.current = 0;
    lastOuterIntentAt.current = 0;
    lastPlacementShiftIdRef.current = selectedId;
    const outer = root.closest(".main-content");
    const outerScrollEl = outer instanceof HTMLElement ? outer : null;
    const beforeInner = root.scrollTop;
    const beforeOuter = outerScrollEl?.scrollTop ?? 0;
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (root.scrollTop !== beforeInner)
      autoScrollTarget.current = root.scrollTop;
    if (outerScrollEl && outerScrollEl.scrollTop !== beforeOuter)
      outerAutoScrollTarget.current = outerScrollEl.scrollTop;
  }, [selectedId, focusRequest]);

  // On the document, so this comes before the workspace's Escape, which
  // closes the panel.
  useEffect(() => {
    if (!shownPerson) return;
    function escape(event: globalThis.KeyboardEvent) {
      if (
        !firstEscape(event) ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      if (document.activeElement === showEveryone.current)
        stop.current?.focus();
      setPersonId(null);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [shownPerson]);

  function onFocus(event: FocusEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLButtonElement) {
      markStop(event.target);
      const shiftId = event.target.dataset.shift || null;
      if (shiftId || event.target.classList.contains("hw-day-open")) {
        lastPlacementShiftIdRef.current = shiftId;
      }
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      !(event.target instanceof HTMLButtonElement)
    )
      return;
    const row = event.target.closest("[data-row]");
    if (!row) return;
    const inRow = (of: Element | null | undefined) =>
      of ? [...of.querySelectorAll<HTMLButtonElement>(enabled)] : [];
    const at = inRow(row).indexOf(event.target);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End": {
        const rows = [
          ...event.currentTarget.querySelectorAll("[data-row]"),
        ].filter((r) => r.querySelector(enabled));
        const index = rows.indexOf(row);
        const target =
          event.key === "Home"
            ? rows[0]
            : event.key === "End"
              ? rows.at(-1)
              : rows[index + (event.key === "ArrowDown" ? 1 : -1)];
        const buttons = inRow(target);
        next = buttons[Math.min(at, buttons.length - 1)];
        break;
      }
      case "ArrowRight":
        next =
          inRow(row)[at + 1] ??
          (row.matches("h3") ? inRow(row.closest("[data-day]"))[1] : undefined);
        break;
      case "ArrowLeft": {
        if (at > 0) {
          next = inRow(row)[at - 1];
        } else {
          const dayHeader = inRow(
            row.closest("[data-day]")?.querySelector("h3"),
          )[0];
          if (dayHeader && dayHeader !== event.target) {
            next = dayHeader;
          } else {
            const allButtons = [
              ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                enabled,
              ),
            ];
            const idx = allButtons.indexOf(event.target);
            if (idx > 0) next = allButtons[idx - 1];
          }
        }
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    if (!next) return;
    userScrolled.current = false;
    lastUserIntentAt.current = 0;
    lastOuterIntentAt.current = 0;
    lastPlacementShiftIdRef.current = next.dataset.shift || null;
    const root = box.current;
    const outer = root?.closest(".main-content");
    const outerScrollEl = outer instanceof HTMLElement ? outer : null;
    const beforeInner = root?.scrollTop ?? 0;
    const beforeOuter = outerScrollEl?.scrollTop ?? 0;
    next.focus();
    if (root && root.scrollTop !== beforeInner)
      autoScrollTarget.current = root.scrollTop;
    if (outerScrollEl && outerScrollEl.scrollTop !== beforeOuter)
      outerAutoScrollTarget.current = outerScrollEl.scrollTop;
  }

  const axisStyle = (minute: number) =>
    ({
      "--at": (minute - model.start) / (model.end - model.start),
    }) as CSSProperties;

  return (
    <div className="handoff-weeks" data-weeks={weeks}>
      <div className="hw-toolbar">
        {modeSwitch}
        {peopleOptions.length > 0 && (
          <>
            <label className="hw-person-filter">
              <span>Highlight</span>
              <select
                aria-label="Highlight one person's shifts"
                value={shownPerson ?? ""}
                onChange={(e) => setPersonId(e.target.value || null)}
              >
                <option value="">Everyone ({peopleOptions.length})</option>
                {peopleOptions.map(([id, { name }]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {person && (
              <button
                ref={showEveryone}
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => {
                  setPersonId(null);
                  stop.current?.focus();
                }}
              >
                Clear ({plural(person.shifts, "shift")})
              </button>
            )}
          </>
        )}
      </div>
      <p id="handoff-weeks-keys" className="visually-hidden">
        Use the arrow keys to move between shifts and days. Press Enter to open
        a shift or day.
      </p>
      <div
        ref={box}
        className="hw-scroll"
        role="group"
        aria-label="Shifts by time of day"
        aria-describedby="handoff-weeks-keys"
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      >
        <div className="hw-grid">
          {model.weeks.map((week) => (
            <section
              key={week.first}
              className="hw-week"
              data-week={week.first}
              aria-label={weekSpanLabel(week.first, week.last)}
            >
              {weeks > 1 && <WeekHead week={week} startDate={startDate} />}
              <div className="hw-axis" aria-hidden="true">
                {ticks.map((tick) => (
                  <span
                    key={tick.minute}
                    className={[
                      tick.priority > 1 ? "is-handoff" : "",
                      tick.align === "start"
                        ? "is-start"
                        : tick.align === "end"
                          ? "is-end"
                          : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={axisStyle(tick.minute)}
                  >
                    {tick.text}
                  </span>
                ))}
              </div>
              <div className="hw-days">
                {model.handoffs.map((minute) => (
                  <i
                    key={minute}
                    className="hw-line"
                    aria-hidden="true"
                    style={axisStyle(minute)}
                  />
                ))}
                {week.days.map((day) => (
                  <Day
                    key={day.date}
                    day={day}
                    start={model.start}
                    end={model.end}
                    issues={issues}
                    selectedId={
                      day.shifts.some((s) => s.assignment.id === selectedId)
                        ? selectedId
                        : ""
                    }
                    personId={shownPerson}
                    onOpenDay={onOpenDay}
                    onSelect={onSelect}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

function isPerson({ open, assignment }: ClockShift, personId: string) {
  return !open && assignment.assigned_employee_id === personId;
}

function WeekHead({ week, startDate }: { week: ClockWeek; startDate: string }) {
  const outside = week.days.every((day) => !day.inRange);
  const short = week.filled < week.needed;
  return (
    <div className="hw-week-head">
      <h2>{weekSpanLabel(week.first, week.last)}</h2>
      {outside && week.needed > 0 && (
        <span>
          {week.last < startDate ? "Previous schedule" : "Next schedule"}
        </span>
      )}
      {week.needed > 0 && (
        <span
          className={`hw-week-total${short ? " is-short" : ""}`}
          title={`${week.filled} of ${plural(week.needed, "shift")} filled`}
        >
          {week.filled}/{week.needed} filled
        </span>
      )}
    </div>
  );
}

const Day = memo(function Day({
  day,
  start,
  end,
  issues,
  selectedId,
  personId,
  onOpenDay,
  onSelect,
}: {
  day: ClockDay;
  start: number;
  end: number;
  issues: Issues;
  selectedId: string;
  personId: string | null;
  onOpenDay: (date: string) => void;
  onSelect: ((assignment: Assignment) => void) | undefined;
}) {
  const needed = day.shifts.length;
  const open = needed - day.filled;
  const title = dayTitle(day.date);
  return (
    <section
      className={[
        "hw-day",
        day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
        day.inRange ? "" : "is-outside",
      ]
        .filter(Boolean)
        .join(" ")}
      data-day={day.date}
      aria-label={title}
    >
      <h3 data-row="">
        <button
          type="button"
          tabIndex={-1}
          className="hw-day-open"
          disabled={!day.inRange}
          title={day.inRange ? `Open ${title} hour by hour` : undefined}
          aria-label={`${title}, ${
            needed ? `${day.filled} of ${needed} filled` : "no shifts"
          }${open ? `, ${open} open` : ""}. Open the day`}
          onClick={() => onOpenDay(day.date)}
        >
          <b>
            {shortWeekdays[day.weekday]} {Number(day.date.slice(-2))}
          </b>
          {needed > 0 && (
            <span className={open ? "is-short" : undefined}>
              {day.filled}/{needed} filled
            </span>
          )}
          {open > 0 && <span className="is-short">{open} open</span>}
        </button>
      </h3>
      {needed ? (
        <ul>
          {day.shifts.map((shift) => (
            <Bar
              key={shift.assignment.id}
              shift={shift}
              start={start}
              end={end}
              issue={issues?.get(shift.assignment.id)}
              selected={shift.assignment.id === selectedId}
              personId={personId}
              onSelect={day.inRange ? onSelect : undefined}
            />
          ))}
        </ul>
      ) : (
        <p className="hw-none">
          {day.inRange ? "No shifts" : "Not in this schedule"}
        </p>
      )}
    </section>
  );
});

function Bar({
  shift,
  start,
  end,
  issue,
  selected,
  personId,
  onSelect,
}: {
  shift: ClockShift;
  start: number;
  end: number;
  issue: AssignmentIssue | undefined;
  selected: boolean;
  personId: string | null;
  onSelect: ((assignment: Assignment) => void) | undefined;
}) {
  const { assignment: a, open } = shift;
  const name = open ? "Open" : employeeLabel(a);
  const theirs = personId !== null && isPerson(shift, personId);
  const label = [
    `${positionDescriptionWithSlot(a)} ${boardShiftClock(a)}`,
    name,
    a.locked ? "Locked" : "",
    ...(issue?.messages ?? []),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <li data-row="">
      <button
        type="button"
        tabIndex={-1}
        data-shift={a.id}
        className={[
          "hw-bar",
          open ? "is-open" : timeOfDayClass[timeOfDayOf(a)],
          issue ? `is-${issue.severity}` : "",
          selected ? "is-selected" : "",
          personId !== null && !theirs ? "is-dim" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{
          left: `${((shift.start - start) / (end - start)) * 100}%`,
          width: `${((shift.end - shift.start) / (end - start)) * 100}%`,
        }}
        title={label}
        aria-label={label}
        aria-pressed={selected}
        disabled={!onSelect}
        onClick={() => onSelect?.(a)}
      >
        <b className="hw-bar-pos">{positionLabel(a)}</b>
        <span className="hw-bar-name">{open ? "Open" : name}</span>
        {issue && !open && (
          <span className="hw-issue" aria-hidden="true">
            {issue.severity === "error" ? "!" : "▲"}
          </span>
        )}
      </button>
    </li>
  );
}
