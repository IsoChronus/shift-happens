//! Incremental period totals, workday runs and interval indexes shared by
//! generation, week copying and manual replacement analysis.
use crate::{
    employees::RulePeriod,
    error::AppResult,
    generation_inputs::{PlannedSlot, add, arithmetic_error},
    local_values::{LocalDate, LocalDateTime, LocalInterval},
    shift_time::{PaidTime, ordered_and_disjoint, paid_once, paid_order},
};
use std::collections::BTreeMap;

#[derive(Default, Clone, Copy)]
pub(crate) struct Totals {
    pub paid: i64,
    pub assignments: i64,
}
impl Totals {
    pub(crate) fn projected(self, paid: i64) -> AppResult<Self> {
        Ok(Self {
            paid: add(self.paid, paid)?,
            assignments: add(self.assignments, 1)?,
        })
    }
    fn less(self, paid: i64, assignments: i64) -> AppResult<Self> {
        Ok(Self {
            paid: self.paid.checked_sub(paid).ok_or_else(arithmetic_error)?,
            assignments: self
                .assignments
                .checked_sub(assignments)
                .ok_or_else(arithmetic_error)?,
        })
    }
}
/// What adding a slot does to a person's paid minutes: for the whole
/// schedule, and for the slot's own workweek and two-week period. Time the
/// slot takes from another shift is taken off that shift's periods.
#[derive(Clone, Copy)]
pub(crate) struct Added {
    pub whole: i64,
    pub week: i64,
    pub two_week: i64,
}
impl Added {
    pub(super) fn full(slot: &PlannedSlot) -> Self {
        let minutes = slot.slot.structure().shift_paid_minutes_snapshot;
        Self {
            whole: minutes,
            week: minutes,
            two_week: minutes,
        }
    }
    pub(crate) fn of(self, period: RulePeriod) -> i64 {
        match period {
            RulePeriod::Week => self.week,
            RulePeriod::TwoWeek => self.two_week,
            RulePeriod::None => self.whole,
        }
    }
}
struct SelectedInterval {
    interval: LocalInterval,
    recovery: bool,
    slot: usize,
    minutes: i64,
    week: LocalDate,
    two_week: Option<LocalDate>,
}
/// A change to one shift's paid minutes, in that shift's own periods.
struct Change {
    week: LocalDate,
    two_week: Option<LocalDate>,
    minutes: i64,
}
#[derive(Default)]
pub(crate) struct Workload {
    weeks: BTreeMap<LocalDate, Totals>,
    two_weeks: BTreeMap<LocalDate, Totals>,
    pub whole: Totals,
    intervals: BTreeMap<(LocalDateTime, usize), SelectedInterval>,
    has_overlapping_intervals: bool,
    // Disjoint maximal inclusive runs, so bridge lookup is logarithmic.
    runs: BTreeMap<LocalDate, LocalDate>,
    // Selected slots by operational date.
    days: BTreeMap<LocalDate, Vec<usize>>,
}
impl Workload {
    pub(crate) fn same_day(&self, date: LocalDate) -> &[usize] {
        self.days.get(&date).map_or(&[], Vec::as_slice)
    }
    pub(crate) fn total(&self, slot: &PlannedSlot, period: RulePeriod) -> AppResult<Totals> {
        match period {
            RulePeriod::Week => Ok(self
                .weeks
                .get(&slot.week.start)
                .copied()
                .unwrap_or_default()),
            RulePeriod::TwoWeek => Ok(self
                .two_weeks
                .get(&slot.two_week.as_ref().ok_or_else(arithmetic_error)?.start)
                .copied()
                .unwrap_or_default()),
            RulePeriod::None => Ok(Totals::default()),
        }
    }
    fn overlapping(&self, interval: LocalInterval) -> impl Iterator<Item = &SelectedInterval> {
        // Validated shifts last less than a day, including overnight shifts.
        self.intervals
            .range(..(interval.end(), 0))
            .rev()
            .take_while(move |((start, _), _)| {
                interval.start().date().days_since(start.date()) <= 1
            })
            .filter_map(move |(_, other)| {
                (other.interval.end() > interval.start()).then_some(other)
            })
    }
    /// The workload already excludes the edited slot (or both swap legs).
    /// Keep source order because warning IDs include the ordered context.
    pub(crate) fn overlapping_slots(&self, interval: LocalInterval) -> Vec<usize> {
        let mut hits: Vec<_> = self.overlapping(interval).map(|s| s.slot).collect();
        hits.sort_unstable();
        hits
    }

    fn latest_end<'a>(
        &self,
        mut earlier: impl Iterator<Item = &'a SelectedInterval>,
    ) -> Option<&'a SelectedInterval> {
        let mut latest = earlier.next()?;
        // A shorter manual shift can sit inside a longer one. Rest starts
        // at the latest end, including recovery on a tie. No shift starting
        // two calendar dates before that end can reach it.
        if self.has_overlapping_intervals {
            for other in earlier {
                if latest
                    .interval
                    .end()
                    .date()
                    .days_since(other.interval.start().date())
                    > 1
                {
                    break;
                }
                if (other.interval.end(), other.recovery) > (latest.interval.end(), latest.recovery)
                {
                    latest = other;
                }
            }
        }
        Some(latest)
    }
    pub(super) fn generated_before(
        &self,
        interval: LocalInterval,
        manual: impl Fn(usize) -> bool,
    ) -> Option<usize> {
        // Rest is at most 48 hours. An overnight shift can start three
        // calendar dates back and still end inside that window.
        let earlier = self
            .intervals
            .range(..(interval.start(), 0))
            .rev()
            .take_while(|((start, _), _)| interval.start().date().days_since(start.date()) <= 3)
            .filter_map(|(_, other)| (!manual(other.slot)).then_some(other));
        self.latest_end(earlier).map(|p| p.slot)
    }
    pub(crate) fn neighbors(
        &self,
        interval: LocalInterval,
    ) -> (Option<usize>, Option<usize>, bool) {
        let earlier = self.intervals.range(..(interval.start(), 0)).rev();
        let prior = self.latest_end(earlier.map(|(_, p)| p));
        let next = self.intervals.range((interval.start(), 0)..).next();
        let prior_overlap = prior.is_some_and(|p| p.interval.end() > interval.start());
        let overlap = prior_overlap || next.is_some_and(|(start, _)| start.0 < interval.end());
        (prior.map(|p| p.slot), next.map(|(_, p)| p.slot), overlap)
    }
    pub(super) fn projected_run(&self, date: LocalDate) -> (LocalDate, LocalDate) {
        let prior = self.runs.range(..=date).next_back();
        if let Some((&first, &last)) = prior
            && date <= last
        {
            return (first, last);
        }
        let first = prior
            .filter(|(_, last)| date.days_since(**last) == 1)
            .map_or(date, |(first, _)| *first);
        let last = self
            .runs
            .range(date..)
            .next()
            .filter(|(first, _)| first.days_since(date) == 1)
            .map_or(date, |(_, last)| *last);
        (first, last)
    }
    /// Paid-minute changes from adding the slot, its own first. Time two of
    /// a person's shifts share is paid once, by the same rule as every other
    /// hours total: see `shift_time::paid_once`.
    fn changes(&self, slot: &PlannedSlot, index: usize) -> (Change, Vec<Change>, bool) {
        let mut own = Change {
            week: slot.week.start,
            two_week: slot.two_week.as_ref().map(|period| period.start),
            minutes: slot.slot.structure().shift_paid_minutes_snapshot,
        };
        // Earlier shifts keep their pay. Only their latest end can affect
        // this shift or one that follows it. A shift outside this interval
        // can neither lose minutes nor change any of those shared minutes.
        let mut before = PaidTime::default();
        let mut later = Vec::new();
        let mut overlaps = false;
        let order = paid_order(slot.interval, index);
        for other in self.overlapping(slot.interval) {
            if other.slot == index {
                continue;
            }
            overlaps = true;
            if paid_order(other.interval, other.slot) < order {
                before.include(other.interval);
            } else {
                later.push(other);
            }
        }
        let mut after = before;
        own.minutes = after.record(slot.interval, own.minutes);
        later.sort_unstable_by_key(|s| paid_order(s.interval, s.slot));
        let mut changes = Vec::new();
        for other in later {
            let was = before.record(other.interval, other.minutes);
            let now = after.record(other.interval, other.minutes);
            if now != was {
                changes.push(Change {
                    week: other.week,
                    two_week: other.two_week,
                    minutes: now - was,
                });
            }
        }
        (own, changes, overlaps)
    }
    /// What the slot adds to the person's paid minutes. `index` names the
    /// slot, which a workload that already holds it skips.
    pub(crate) fn paid(&self, slot: &PlannedSlot, index: usize) -> AppResult<Added> {
        self.paid_for(slot, index, slot)
    }
    /// Measure the change in the workweek and pay period of `basis`.
    /// A shift on the other side of a period boundary can displace minutes
    /// from a retained shift here, even though its own hours belong there.
    pub(crate) fn paid_for(
        &self,
        slot: &PlannedSlot,
        index: usize,
        basis: &PlannedSlot,
    ) -> AppResult<Added> {
        let (own, changes, _) = self.changes(slot, index);
        let week = basis.week.start;
        let two_week = basis.two_week.as_ref().map(|p| p.start);
        let mut added = Added {
            whole: own.minutes,
            week: if own.week == week { own.minutes } else { 0 },
            two_week: if own.two_week == two_week {
                own.minutes
            } else {
                0
            },
        };
        for change in changes {
            added.whole = add(added.whole, change.minutes)?;
            if change.week == week {
                added.week = add(added.week, change.minutes)?;
            }
            if change.two_week == two_week {
                added.two_week = add(added.two_week, change.minutes)?;
            }
        }
        Ok(added)
    }
    /// Build an existing roster in schedule order. Settle all overlaps once
    /// instead of repricing the same double shifts after every insertion.
    pub(crate) fn from_slots<'a>(
        slots: &[PlannedSlot],
        indices: impl IntoIterator<Item = &'a usize> + Copy,
    ) -> AppResult<Self> {
        let mut state = Self::default();
        if ordered_and_disjoint(indices.into_iter().map(|&i| Some(slots[i].interval))) {
            for &index in indices {
                let slot = &slots[index];
                state.insert(
                    slot,
                    index,
                    slot.slot.structure().shift_paid_minutes_snapshot,
                )?;
            }
            return Ok(state);
        }
        let shifts: Vec<_> = indices
            .into_iter()
            .map(|&i| {
                let slot = &slots[i];
                (
                    slot.interval,
                    slot.slot.structure().shift_paid_minutes_snapshot,
                )
            })
            .collect();
        for (&index, paid) in indices.into_iter().zip(paid_once(&shifts)) {
            if !state.has_overlapping_intervals {
                state.has_overlapping_intervals = state.neighbors(slots[index].interval).2;
            }
            state.insert(&slots[index], index, paid)?;
        }
        Ok(state)
    }
    pub(crate) fn select(&mut self, slot: &PlannedSlot, index: usize) -> AppResult<()> {
        let (own, changes, overlaps) = self.changes(slot, index);
        self.has_overlapping_intervals |= overlaps;
        self.insert(slot, index, own.minutes)?;
        // A shift that starts later gives up the time it shares.
        for change in changes {
            let week = self.weeks.entry(change.week).or_default();
            week.paid = add(week.paid, change.minutes)?;
            if let Some(start) = change.two_week {
                let total = self.two_weeks.entry(start).or_default();
                total.paid = add(total.paid, change.minutes)?;
            }
            self.whole.paid = add(self.whole.paid, change.minutes)?;
        }
        Ok(())
    }
    fn insert(&mut self, slot: &PlannedSlot, index: usize, paid: i64) -> AppResult<()> {
        let week = self.weeks.entry(slot.week.start).or_default();
        *week = week.projected(paid)?;
        if let Some(period) = &slot.two_week {
            let total = self.two_weeks.entry(period.start).or_default();
            *total = total.projected(paid)?;
        }
        self.whole = self.whole.projected(paid)?;
        let day = self.days.entry(slot.date).or_default();
        day.push(index);
        if day.len() == 1 {
            // Extending the preceding run keeps its key. A merged run
            // on the right always used to begin on the following day.
            let (first, last) = self.projected_run(slot.date);
            if last > slot.date {
                self.runs.remove(&slot.date.add_days(1)?);
            }
            self.runs.insert(first, last);
        }
        self.intervals.insert(
            (slot.interval.start(), index),
            SelectedInterval {
                interval: slot.interval,
                recovery: slot.slot.structure().shift_recovery_snapshot,
                slot: index,
                minutes: slot.slot.structure().shift_paid_minutes_snapshot,
                week: slot.week.start,
                two_week: slot.two_week.as_ref().map(|period| period.start),
            },
        );
        Ok(())
    }
    /// Takes a selected slot out again, leaving every total and run as if it
    /// had never been selected.
    pub(crate) fn unselect(&mut self, slot: &PlannedSlot, index: usize) -> AppResult<()> {
        self.intervals.remove(&(slot.interval.start(), index));
        // What the slot adds to the others is what they lose with it.
        let (slot_change, others, _) = self.changes(slot, index);
        for (place, change) in std::iter::once(slot_change).chain(others).enumerate() {
            let own = i64::from(place == 0);
            let week = self.weeks.entry(change.week).or_default();
            *week = week.less(change.minutes, own)?;
            if let Some(start) = change.two_week {
                let total = self.two_weeks.entry(start).or_default();
                *total = total.less(change.minutes, own)?;
            }
            self.whole = self.whole.less(change.minutes, own)?;
        }
        let day = self.days.entry(slot.date).or_default();
        day.retain(|other| *other != index);
        if !day.is_empty() {
            return Ok(());
        }
        self.days.remove(&slot.date);
        let run = self.runs.range(..=slot.date).next_back();
        if let Some((&first, &last)) = run {
            self.runs.remove(&first);
            if first < slot.date {
                self.runs.insert(first, slot.date.subtract_days(1)?);
            }
            if last > slot.date {
                self.runs.insert(slot.date.add_days(1)?, last);
            }
        }
        Ok(())
    }
}
