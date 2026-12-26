//! Candidate eligibility and ordering shared by generation and the editor.
use super::{Added, ExclusionReason, Workload, workload::Totals};
use crate::{
    availability_rules::AvailabilityAssessment,
    employees::{EMPLOYEE_RULE_LIMIT, RulePeriod},
    error::AppResult,
    generation_inputs::{PlannedSlot, RuleInputs, add, arithmetic_error},
    local_values::LocalDate,
    schedule_assignments::ReviewAssignment,
    scheduling_rules::{self, ORTHO_OR_POSITION_SEED, SlotRules},
};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Preference {
    Match,
    Unspecified,
    Mismatch,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum MinimumStatus {
    Below,
    NotApplicable,
    Met,
}

// Field and enum declaration order define the scheduling priority. Lower
// wins, followed by display name and ID in select(). Rest, recovery and
// consecutive-day limits already exclude candidates before ranking.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Rank {
    pub requested_pto: bool,
    // The employee's set schedule names this shift (Match) or another shift
    // needed that date (Mismatch). Hard rules already excluded candidates.
    pub set_shift: Preference,
    pub overtime: i64,
    minimum: MinimumStatus,
    pub availability: Preference,
    pub time: Preference,
    completion: i64,
    pub week_paid: i64,
    whole_paid: i64,
    whole_assignments: i64,
    pub minimum_incomplete: bool,
}
impl Rank {
    /// Without this shift the person is short of their minimum hours or shifts.
    pub(super) fn below_minimum(&self) -> bool {
        self.minimum == MinimumStatus::Below
    }
}

pub(crate) struct Candidate {
    pub rank: Rank,
    pub consecutive_excess: i64,
    pub employee: usize,
    pub run: (LocalDate, LocalDate),
    // The employee's other slots on this operational date.
    pub same_day: Vec<usize>,
    pub overrides: Vec<ExclusionReason>,
    pub exclusions: Vec<ExclusionReason>,
}
pub(super) fn slot_rules(slot: &PlannedSlot) -> SlotRules<'_> {
    let s = slot.slot.structure();
    SlotRules {
        date: slot.date,
        interval: slot.interval,
        category: s.shift_category_snapshot,
        shift_id: &s.shift_template_id,
        position_id: &s.shift_position_id,
        night: s.shift_night_snapshot,
        ortho: s.position_seed_key_snapshot.as_deref() == Some(ORTHO_OR_POSITION_SEED),
        is_holiday: s.holiday_id.is_some(),
        holiday_group: slot.holiday_group,
    }
}
#[derive(Clone, Copy)]
pub(crate) enum EvaluationMode<'a> {
    Generate,
    Rebuild(&'a [ReviewAssignment]),
    /// The editor also uses this exact change for hours and minimums.
    Manual(Added),
}
impl EvaluationMode<'_> {
    /// Keep the generator's checks against all work. With quick turnaround
    /// off, unmarked manual cover can also hide a recovery gap that validation
    /// measures between generated shifts.
    pub(super) fn hidden_recovery(
        self,
        inputs: &RuleInputs,
        state: &Workload,
        employee_id: &str,
        index: usize,
        prior: Option<usize>,
    ) -> AppResult<Option<usize>> {
        let (Self::Rebuild(rows), Some(prior)) = (self, prior) else {
            return Ok(None);
        };
        // Only net changes of holder are saved as generated, including
        // after trades. A shift returned to its original holder keeps its source.
        let manual = |i: usize| {
            rows[i].manual && rows[i].assigned_employee_id.as_deref() == Some(employee_id)
        };
        if inputs.policy.quick
            || inputs.policy.rest == 0
            || !manual(prior)
            || inputs.slots[prior].slot.structure().shift_recovery_snapshot
            || manual(index)
        {
            return Ok(None);
        }
        let interval = inputs.slots[index].interval;
        let Some(previous) = state.generated_before(interval, manual) else {
            return Ok(None);
        };
        let slot = &inputs.slots[previous];
        Ok(scheduling_rules::rest_violation(
            slot.interval,
            interval,
            slot.slot.structure().shift_recovery_snapshot,
            &inputs.policy,
        )?
        .map(|_| previous))
    }
}

fn maximum_needs_anchor(inputs: &RuleInputs, employee_index: usize) -> bool {
    let employee = &inputs.employees[employee_index].data;
    employee.maximum_paid_minutes.is_some()
        && employee.maximum_period == RulePeriod::TwoWeek
        && inputs.policy.anchor.is_none()
}

fn manual_override(reason: ExclusionReason) -> bool {
    matches!(
        reason,
        ExclusionReason::WeekendOffRotation
            | ExclusionReason::HolidayGroupMismatch
            | ExclusionReason::WeekdayAvailabilityMissing
            | ExclusionReason::MaximumPaidMinutesExceeded
            | ExclusionReason::EmployeeAssignmentOverlap
    )
}

fn eligibility(
    inputs: &RuleInputs,
    slot_index: usize,
    employee_index: usize,
) -> AppResult<Eligibility> {
    scheduling_rules::evaluate_slot(
        slot_rules(&inputs.slots[slot_index]),
        &inputs.employees[employee_index],
        &inputs.indexes,
    )
}

/// Manual workload limits are warnings. A hard rule on the former holder
/// can block undo even when the new holder is eligible.
pub(crate) fn manual_blocker(
    inputs: &RuleInputs,
    slot_index: usize,
    employee_index: usize,
) -> AppResult<Option<ExclusionReason>> {
    let (reasons, _) = eligibility(inputs, slot_index, employee_index)?;
    Ok(reasons
        .into_iter()
        .find(|&reason| !manual_override(reason))
        .or_else(|| {
            maximum_needs_anchor(inputs, employee_index)
                .then_some(ExclusionReason::CandidateEligibilityDataIncomplete)
        }))
}

pub(crate) fn evaluate(
    inputs: &RuleInputs,
    state: &Workload,
    slot_index: usize,
    employee_index: usize,
    start: LocalDate,
    end: LocalDate,
    mode: EvaluationMode<'_>,
) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
    let eligibility = eligibility(inputs, slot_index, employee_index)?;
    evaluate_workload(
        inputs,
        state,
        slot_index,
        employee_index,
        (start, end),
        mode,
        eligibility,
    )
}

pub(super) type Eligibility = (Vec<ExclusionReason>, AvailabilityAssessment);

pub(super) fn evaluate_workload(
    inputs: &RuleInputs,
    state: &Workload,
    slot_index: usize,
    employee_index: usize,
    (start, end): (LocalDate, LocalDate),
    mode: EvaluationMode<'_>,
    (mut exclusions, availability): Eligibility,
) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
    let slot = &inputs.slots[slot_index];
    let s = slot.slot.structure();
    let e = &inputs.employees[employee_index].data;
    let manual = matches!(mode, EvaluationMode::Manual(_));
    // A replay can restore a shift after the pay period start was cleared.
    // Keep checking the other rules even when its maximum is unknown.
    let maximum_incomplete = maximum_needs_anchor(inputs, employee_index);
    if maximum_incomplete {
        exclusions.push(ExclusionReason::CandidateEligibilityDataIncomplete);
    }
    let maximum = e.maximum_paid_minutes.filter(|_| !maximum_incomplete);
    // Maximum, overtime and minimum rules often use the same period.
    // Look up and project each period only when a rule needs it. Time the
    // shift shares with another of the person's shifts is paid once.
    let (prior, next, overlap) = state.neighbors(slot.interval);
    let added = match mode {
        EvaluationMode::Manual(added) => added,
        // An overlap excludes the candidate before ranking. Only a maximum
        // can need the shared minutes to report another exclusion.
        _ if overlap && maximum.is_some() => state.paid(slot, slot_index)?,
        _ => Added::full(slot),
    };
    let mut week_totals = None;
    let mut two_week_totals = None;
    let mut project = |period| -> AppResult<(Totals, Totals)> {
        let cached = match period {
            RulePeriod::Week => &mut week_totals,
            RulePeriod::TwoWeek => &mut two_week_totals,
            RulePeriod::None => return Err(arithmetic_error()),
        };
        if let Some(totals) = *cached {
            return Ok(totals);
        }
        let current = state.total(slot, period)?;
        let totals = (current, current.projected(added.of(period))?);
        *cached = Some(totals);
        Ok(totals)
    };
    if let Some(maximum) = maximum
        && project(e.maximum_period)?.1.paid > maximum
    {
        exclusions.push(ExclusionReason::MaximumPaidMinutesExceeded);
    }
    if overlap {
        exclusions.push(ExclusionReason::EmployeeAssignmentOverlap);
    }
    let mut recovery_violation = mode
        .hidden_recovery(
            inputs,
            state,
            &inputs.employees[employee_index].id,
            slot_index,
            prior,
        )?
        .is_some();
    let mut rest_violation = false;
    // Manual replacements check overlap, but rest and recovery are
    // generation constraints only. They cannot affect a manual decision.
    if !manual {
        for (a, b) in [
            prior.map(|p| (p, slot_index)),
            next.map(|n| (slot_index, n)),
        ]
        .into_iter()
        .flatten()
        {
            let prior = &inputs.slots[a];
            let recovery = prior.slot.structure().shift_recovery_snapshot;
            if scheduling_rules::rest_violation(
                prior.interval,
                inputs.slots[b].interval,
                recovery,
                &inputs.policy,
            )?
            .is_some()
            {
                recovery_violation |= recovery;
                rest_violation |= !recovery;
            }
        }
    }
    let run = state.projected_run(slot.date);
    let consecutive_excess = add(run.1.days_since(run.0), 1)?
        .checked_sub(inputs.policy.consecutive)
        .ok_or_else(arithmetic_error)?
        .max(0);
    let same_day = state.same_day(slot.date);
    let mut overrides = Vec::new();
    if manual {
        exclusions.retain(|reason| {
            if manual_override(*reason) {
                overrides.push(*reason);
                false
            } else {
                true
            }
        });
    } else {
        for (breaks, reason) in [
            (!same_day.is_empty(), ExclusionReason::SameDayAssignment),
            (recovery_violation, ExclusionReason::RecoveryNotMet),
            (rest_violation, ExclusionReason::MinimumRestNotMet),
            (
                consecutive_excess > 0,
                ExclusionReason::ConsecutiveWorkdayLimit,
            ),
        ] {
            if breaks {
                exclusions.push(reason);
            }
        }
        if !exclusions.is_empty() {
            return Ok(Err(exclusions));
        }
    }
    let (_, week) = project(RulePeriod::Week)?;
    let whole = state.whole.projected(added.whole)?;
    // A partial or missing minimum has no authoritative completion ratio.
    let mut minimum = MinimumStatus::NotApplicable;
    // Distinct fractions with denominators up to L differ by at least
    // 1/L². Scaling by L² keeps their exact order. Cap the numerator
    // first so the largest product is L³, at most 10^18.
    const FULL_COMPLETION: i64 = EMPLOYEE_RULE_LIMIT * EMPLOYEE_RULE_LIMIT;
    let mut completion = FULL_COMPLETION;
    let minimum_incomplete =
        e.minimum_period == RulePeriod::TwoWeek && inputs.policy.anchor.is_none();
    // A manual edit reports its own before/after minimum. Only generation
    // compares candidates by completion and by set shift.
    if !manual && !minimum_incomplete && e.minimum_period != RulePeriod::None {
        let period = slot.period(e.minimum_period)?;
        if period.complete_in(start, end) {
            let (current, projected) = project(e.minimum_period)?;
            let (current, projected, required) = if let Some(required) = e.minimum_paid_minutes {
                (current.paid, projected.paid, required)
            } else {
                (
                    current.assignments,
                    projected.assignments,
                    e.minimum_assignment_count.ok_or_else(arithmetic_error)?,
                )
            };
            minimum = if current < required {
                MinimumStatus::Below
            } else {
                MinimumStatus::Met
            };
            completion = projected
                .min(required)
                .checked_mul(FULL_COMPLETION)
                .ok_or_else(arithmetic_error)?
                .checked_div(required)
                .ok_or_else(arithmetic_error)?;
        }
    }
    let availability_preference = if availability.facts.has_preferred_overlap {
        Preference::Match
    } else if availability.facts.has_relevant_preferred_entries {
        Preference::Mismatch
    } else {
        Preference::Unspecified
    };
    let time = match e.preferred_time_of_day {
        Some(p) if p == s.shift_category_snapshot => Preference::Match,
        Some(_) => Preference::Mismatch,
        None => Preference::Unspecified,
    };
    let set_shift = if manual {
        Preference::Unspecified
    } else {
        match inputs.indexes.set_shifts.matches(
            &inputs.employees[employee_index].id,
            slot.date,
            &s.shift_template_id,
            inputs.policy.anchor,
        ) {
            Some(true) => Preference::Match,
            Some(false) => Preference::Mismatch,
            None => Preference::Unspecified,
        }
    };
    Ok(Ok(Candidate {
        rank: Rank {
            requested_pto: availability.requested_pto,
            set_shift,
            overtime: week
                .paid
                .checked_sub(inputs.policy.overtime)
                .ok_or_else(arithmetic_error)?
                .max(0),
            minimum,
            availability: availability_preference,
            time,
            completion,
            week_paid: week.paid,
            whole_paid: whole.paid,
            whole_assignments: whole.assignments,
            minimum_incomplete,
        },
        consecutive_excess,
        employee: employee_index,
        run,
        same_day: same_day.to_vec(),
        overrides,
        exclusions,
    }))
}
