//! Build detailed evidence only for findings the editor needs to display.
//! PTO and shortfall previews use the same warning decisions without the JSON.
use super::{Analysis, Finding, OtherShift, Replacement, WorkChange, reason_code};
use crate::{
    availability_rules::RuleCode,
    employees::{Employee, RulePeriod},
    error::AppResult,
    generation::{Candidate, ExclusionReason, Preference, Workload},
    generation_inputs::arithmetic_error,
    local_values::{LocalInterval, wall_clock_minutes},
    rule_facts::MaterialFacts,
    validation::ValidationCode,
};
use serde_json::{Value, json};

enum TargetWarning {
    Override(ExclusionReason),
    SameDay,
    Incomplete,
    Consecutive,
    RequestedPto,
    Overtime,
    PreferredAvailability,
    PreferredTime,
}

fn target_warnings(candidate: &Candidate) -> impl Iterator<Item = TargetWarning> {
    use TargetWarning::*;
    let rank = &candidate.rank;
    candidate.overrides.iter().copied().map(Override).chain(
        [
            (!candidate.same_day.is_empty()).then_some(SameDay),
            rank.minimum_incomplete.then_some(Incomplete),
            (candidate.consecutive_excess > 0).then_some(Consecutive),
            rank.requested_pto.then_some(RequestedPto),
            (rank.overtime > 0).then_some(Overtime),
            (rank.availability == Preference::Mismatch).then_some(PreferredAvailability),
            (rank.time == Preference::Mismatch).then_some(PreferredTime),
        ]
        .into_iter()
        .flatten(),
    )
}

pub(super) fn needs_confirmation(candidate: &Candidate) -> bool {
    target_warnings(candidate).next().is_some()
}

/// Omit preferences and conflicts within a requested double. A conflict
/// with another cell reports overlap in preference to a same-day warning.
pub(super) fn import_warning_codes(
    candidate: &Candidate,
    state: &Workload,
    interval: LocalInterval,
    other_cell: impl Fn(usize) -> bool,
) -> Vec<&'static str> {
    let overlaps = if candidate
        .overrides
        .contains(&ExclusionReason::EmployeeAssignmentOverlap)
    {
        state.overlapping_slots(interval)
    } else {
        Vec::new()
    };
    let overlap = overlaps.iter().copied().any(&other_cell);
    let same_day = candidate
        .same_day
        .iter()
        .any(|&i| other_cell(i) && overlaps.binary_search(&i).is_err());
    target_warnings(candidate)
        .filter_map(|warning| {
            Some(match warning {
                TargetWarning::Override(reason) => match reason {
                    ExclusionReason::WeekendOffRotation => "weekend_off_rotation",
                    ExclusionReason::HolidayGroupMismatch => "holiday_group_mismatch",
                    ExclusionReason::WeekdayAvailabilityMissing => "weekday_availability_missing",
                    ExclusionReason::MaximumPaidMinutesExceeded => {
                        ValidationCode::MaximumPaidMinutesExceeded.as_str()
                    }
                    ExclusionReason::EmployeeAssignmentOverlap if overlap => {
                        "employee_assignment_overlap"
                    }
                    _ => return None,
                },
                TargetWarning::SameDay if !same_day => return None,
                TargetWarning::SameDay => ValidationCode::MultipleShiftsSameDay.as_str(),
                TargetWarning::Incomplete => ValidationCode::IncompleteData.as_str(),
                TargetWarning::Consecutive => "max_consecutive_workdays",
                TargetWarning::RequestedPto => RuleCode::RequestedPtoOverlap.as_str(),
                TargetWarning::Overtime => "projected_overtime",
                TargetWarning::PreferredAvailability | TargetWarning::PreferredTime => {
                    return None;
                }
            })
        })
        .collect()
}

impl Replacement {
    /// Removing an overlap can restore paid minutes to a retained shift.
    /// Adding one can take them away, even across a workweek boundary.
    /// The incoming shift's own caps and outgoing shift's own minimum are
    /// already checked, so leave those periods to their usual warnings.
    pub(super) fn shared_pay_warnings(
        &self,
        employee: &Employee,
        index: usize,
        change: WorkChange<'_>,
    ) -> AppResult<Vec<(&'static str, Value)>> {
        let mut warnings = Vec::new();
        let Some(state) = self.workloads.get(&employee.id) else {
            return Ok(warnings);
        };
        let e = &employee.data;
        let incoming = matches!(change, WorkChange::Assign { .. });
        if incoming && e.minimum_paid_minutes.is_none() {
            return Ok(warnings);
        }
        let partner = match change {
            WorkChange::Assign {
                other: Some(OtherShift::GivesUp(i)),
                ..
            } => Some(i),
            WorkChange::RemoveVacated { replacement } => replacement,
            _ => None,
        };
        let overlaps = state.overlapping_slots(self.rules.slots[index].interval);
        for rule in [RulePeriod::Week, RulePeriod::TwoWeek] {
            if (rule == RulePeriod::TwoWeek && self.rules.policy.anchor.is_none())
                || (incoming && e.minimum_period != rule)
                || (!incoming && rule != RulePeriod::Week && e.maximum_period != rule)
            {
                continue;
            }
            let mut checked = std::collections::BTreeSet::new();
            if let Some(other) = partner {
                checked.insert(self.rules.slots[other].period(rule)?.start);
            }
            for &i in &overlaps {
                if i == index {
                    continue;
                }
                let period = self.rules.slots[i].period(rule)?;
                if !checked.insert(period.start) {
                    continue;
                }
                let (before, after) =
                    self.period_amounts(employee, index, change, i, rule, true)?;
                let mut warn = |code, threshold: i64| {
                    warnings.push((
                        code,
                        json!({
                            "employee_id": employee.id,
                            "period_start": period.start.format(),
                            "period_end_exclusive": period.end_exclusive.format(),
                            "before_paid_minutes": before,
                            "after_paid_minutes": after,
                            "threshold_minutes": threshold,
                        }),
                    ));
                };
                if incoming {
                    if after < before
                        && period.complete_in(self.start, self.end)
                        && let Some(min) = e.minimum_paid_minutes.filter(|min| after < *min)
                    {
                        warn("employee_minimum_shortfall_worsened", min);
                    }
                } else if after > before {
                    if rule == RulePeriod::Week && after > self.rules.policy.overtime {
                        warn(
                            "source_employee_overtime_increased",
                            self.rules.policy.overtime,
                        );
                    }
                    if rule == e.maximum_period
                        && let Some(max) = e.maximum_paid_minutes.filter(|max| after > *max)
                    {
                        warn("source_employee_maximum_exceeded", max);
                    }
                }
            }
        }
        Ok(warnings)
    }

    pub(super) fn finding(
        &self,
        operation: &str,
        code: &str,
        target: Option<&str>,
        context: Value,
        rule: Option<RuleCode>,
    ) -> AppResult<Finding> {
        let row = &self.rows[self.index];
        let slot = &self.rules.slots[self.index];
        let mut facts = MaterialFacts::new(operation, code);
        facts.text(&self.schedule_id);
        facts.text(&row.id);
        facts.text(target.unwrap_or("open"));
        facts.interval(slot.interval);
        facts.text(&serde_json::to_string(&context).map_err(|_| arithmetic_error())?);
        let (source_ids, omitted_source_id_count) = if let (Some(rule), Some(id)) = (rule, target) {
            self.rules
                .indexes
                .availability
                .material_sources(id, slot.interval, rule, &mut facts)?
        } else {
            (Vec::new(), 0)
        };
        let mut context = context;
        if let (Some(rule), Some(id)) = (rule, target)
            && let Some(object) = context.as_object_mut()
        {
            object.insert(
                "intervals".to_string(),
                self.rules
                    .indexes
                    .availability
                    .display_material(id, slot.interval, rule)?,
            );
        }
        Ok(Finding {
            code: code.to_string(),
            warning_id: facts.finish(),
            context,
            source_ids,
            omitted_source_id_count,
        })
    }
    fn blocker(
        &self,
        operation: &str,
        target: &str,
        employee: &Employee,
        reason: ExclusionReason,
    ) -> AppResult<Finding> {
        let row = &self.rows[self.index];
        let slot = &self.rules.slots[self.index];
        let code = reason_code(reason)?;
        let mut context = json!({"employee_id":target,"assignment_id":row.id,"actual_start":slot.interval.start().format(),"actual_end":slot.interval.end().format()});
        let mut sources = Vec::new();
        let mut omitted = 0;
        let mut facts = MaterialFacts::new(operation, &code);
        facts.text(&self.schedule_id);
        facts.text(&row.id);
        facts.text(target);
        facts.interval(slot.interval);
        match reason {
            ExclusionReason::CandidateEligibilityDataIncomplete => {
                context = json!({"missing_fact": if self.rules.policy.anchor.is_none() && employee.data.maximum_period == RulePeriod::TwoWeek {"two_week_anchor"} else {"positive_availability"}, "hard_safety_unevaluable":true});
            }
            ExclusionReason::EmployeeRestriction => {
                let ids = self.rules.indexes.restrictions.evaluate(
                    target,
                    slot.slot.structure().shift_category_snapshot,
                    slot.interval,
                )?;
                for id in ids {
                    if sources.len() < crate::error::DIAGNOSTIC_SOURCE_ID_LIMIT {
                        sources.push(id.to_string());
                    } else {
                        omitted += 1;
                    }
                }
                self.rules.indexes.restrictions.append_hard_material(
                    target,
                    slot.slot.structure().shift_category_snapshot,
                    slot.interval,
                    &mut facts,
                )?;
            }
            ExclusionReason::ShiftTemplateRestriction | ExclusionReason::PositionRestriction => {
                let (blocks, key) = if reason == ExclusionReason::PositionRestriction {
                    (
                        &self.rules.indexes.position_blocks,
                        &slot.slot.structure().shift_position_id,
                    )
                } else {
                    (
                        &self.rules.indexes.template_blocks,
                        &slot.slot.structure().shift_template_id,
                    )
                };
                if let Some(ids) = blocks.get(target).and_then(|b| b.get(key)) {
                    for id in ids {
                        facts.text(id);
                        facts.text(key);
                        if sources.len() < crate::error::DIAGNOSTIC_SOURCE_ID_LIMIT {
                            sources.push(id.clone());
                        } else {
                            omitted += 1;
                        }
                    }
                }
            }
            ExclusionReason::ApprovedPtoConflict
            | ExclusionReason::AvailabilityHardConflict
            | ExclusionReason::ExplicitAvailabilityMissing => {
                let rule = match reason {
                    ExclusionReason::ApprovedPtoConflict => RuleCode::ApprovedPtoConflict,
                    ExclusionReason::AvailabilityHardConflict => RuleCode::AvailabilityHardConflict,
                    _ => RuleCode::ExplicitAvailabilityMissing,
                };
                context = self.rules.indexes.availability.display_material(
                    target,
                    slot.interval,
                    rule,
                )?;
                self.rules.indexes.availability.append_hard_material(
                    target,
                    slot.interval,
                    employee.data.requires_explicit_availability,
                    &mut facts,
                )?;
            }
            _ => {}
        }
        facts.text(&serde_json::to_string(&context).map_err(|_| arithmetic_error())?);
        Ok(Finding {
            code,
            warning_id: facts.finish(),
            context,
            source_ids: sources,
            omitted_source_id_count: omitted,
        })
    }

    fn override_finding(
        &self,
        operation: &str,
        employee: &Employee,
        change: WorkChange<'_>,
        reason: ExclusionReason,
    ) -> AppResult<Finding> {
        let target = &employee.id;
        let slot = &self.rules.slots[self.index];
        let (code, context) = match reason {
            ExclusionReason::WeekendOffRotation => (
                "weekend_off_rotation",
                json!({"date": slot.date.format(), "pattern": employee.data.weekend_rotation_pattern, "anchor": employee.data.weekend_rotation_anchor_date}),
            ),
            ExclusionReason::HolidayGroupMismatch => (
                "holiday_group_mismatch",
                json!({"date": slot.date.format(), "holiday_set": slot.slot.structure().holiday_set_snapshot, "required_group": slot.holiday_group, "employee_group": employee.data.holiday_group}),
            ),
            ExclusionReason::WeekdayAvailabilityMissing => (
                "weekday_availability_missing",
                json!({"date": slot.date.format(), "full_coverage": false}),
            ),
            ExclusionReason::MaximumPaidMinutesExceeded => {
                let period = slot.period(employee.data.maximum_period)?;
                let (before, after) = self.period_amounts(
                    employee,
                    self.index,
                    change,
                    self.index,
                    employee.data.maximum_period,
                    true,
                )?;
                (
                    ValidationCode::MaximumPaidMinutesExceeded.as_str(),
                    json!({"period_start":period.start.format(),"period_end_exclusive":period.end_exclusive.format(),"maximum_paid_minutes":employee.data.maximum_paid_minutes,"before_paid_minutes":before,"after_paid_minutes":after}),
                )
            }
            _ => return Err(arithmetic_error()),
        };
        let mut finding = self.finding(operation, code, Some(target), context, None)?;
        if reason == ExclusionReason::WeekdayAvailabilityMissing {
            let mut facts = MaterialFacts::new(operation, code);
            facts.text(&finding.warning_id);
            let coverage = self.rules.indexes.availability.positive_material(
                target,
                slot.interval,
                &mut facts,
            )?;
            if let Some(context) = finding.context.as_object_mut() {
                context.insert("coverage".to_string(), coverage);
            }
            finding.warning_id = facts.finish();
        }

        Ok(finding)
    }

    pub(super) fn add_findings(
        &self,
        operation: &str,
        state: &Workload,
        mut candidate: Candidate,
        change: WorkChange<'_>,
        result: &mut Analysis,
    ) -> AppResult<()> {
        let employee = &self.rules.employees[candidate.employee];
        let target = &employee.id;
        let slot = &self.rules.slots[self.index];
        if candidate
            .overrides
            .contains(&ExclusionReason::EmployeeAssignmentOverlap)
        {
            for (code, context) in self.shared_pay_warnings(employee, self.index, change)? {
                result
                    .warnings
                    .push(self.finding(operation, code, Some(target), context, None)?);
            }
        }
        for &reason in &candidate.exclusions {
            result
                .blockers
                .push(self.blocker(operation, target, employee, reason)?);
        }
        // The first restored shift already reports the pair's own overlap
        // and any other shifts on that same operational day.
        let reported = match change {
            WorkChange::Assign {
                other: Some(OtherShift::AlsoGets(i)),
                ..
            } if i == self.targets[0] => Some(i),
            _ => None,
        };
        if reported.is_some_and(|i| self.rules.slots[i].date == slot.date) {
            candidate.same_day.clear();
        }
        candidate.same_day.sort_by_key(|&i| {
            (
                &self.rules.slots[i].slot.structure().actual_start_datetime,
                &self.rows[i].id,
            )
        });
        for warning in target_warnings(&candidate) {
            let (code, context, rule) = match warning {
                TargetWarning::Override(ExclusionReason::EmployeeAssignmentOverlap) => {
                    let mut others = Vec::new();
                    for i in state.overlapping_slots(slot.interval) {
                        if Some(i) == reported {
                            continue;
                        }
                        let other = self.rules.slots[i].slot.structure();
                        let interval = self.rules.slots[i].interval;
                        let minutes = wall_clock_minutes(
                            interval.start().max(slot.interval.start()),
                            interval.end().min(slot.interval.end()),
                        )?;
                        others.push(json!({"assignment_id":self.rows[i].id,"start":other.actual_start_datetime,"end":other.actual_end_datetime,"overlap_minutes":minutes}));
                    }
                    if others.is_empty() {
                        continue;
                    }
                    (
                        "employee_assignment_overlap",
                        json!({"other_assignments":others}),
                        None,
                    )
                }
                TargetWarning::Override(reason) => {
                    result
                        .warnings
                        .push(self.override_finding(operation, employee, change, reason)?);
                    continue;
                }
                TargetWarning::SameDay => {
                    let others: Vec<_> = candidate.same_day.iter().map(|&i| {
                        let other = self.rules.slots[i].slot.structure();
                        json!({"assignment_id":self.rows[i].id, "start":other.actual_start_datetime, "end":other.actual_end_datetime})
                    }).collect();
                    (
                        ValidationCode::MultipleShiftsSameDay.as_str(),
                        json!({"date":slot.date.format(), "other_assignments":others}),
                        None,
                    )
                }
                TargetWarning::Incomplete => (
                    ValidationCode::IncompleteData.as_str(),
                    json!({"missing_fact":"two_week_anchor","rule":"minimum"}),
                    None,
                ),
                TargetWarning::Consecutive => (
                    "max_consecutive_workdays",
                    json!({"run_start":candidate.run.0.format(),"run_end":candidate.run.1.format(),"limit":self.rules.policy.consecutive,"excess":candidate.consecutive_excess}),
                    None,
                ),
                TargetWarning::RequestedPto => (
                    RuleCode::RequestedPtoOverlap.as_str(),
                    json!({"requested_pto_overlap":true}),
                    Some(RuleCode::RequestedPtoOverlap),
                ),
                TargetWarning::Overtime => (
                    "projected_overtime",
                    json!({
                        "period_start":result.workweek_start,
                        "period_end_exclusive":result.workweek_end_exclusive,
                        "before_paid_minutes":self.period_amounts(employee, self.index, change, self.index, RulePeriod::Week, true)?.0,
                        "after_paid_minutes":result.weekly_paid_minutes,
                        "threshold_minutes":self.rules.policy.overtime,
                        "excess_minutes":result.weekly_overtime_minutes
                    }),
                    None,
                ),
                TargetWarning::PreferredAvailability => (
                    RuleCode::PreferredAvailabilityNotMet.as_str(),
                    json!({"has_relevant_preferred_entries":true,"has_preferred_overlap":false}),
                    Some(RuleCode::PreferredAvailabilityNotMet),
                ),
                TargetWarning::PreferredTime => (
                    ValidationCode::PreferredTimeMismatch.as_str(),
                    json!({"preferred_category":employee.data.preferred_time_of_day,"assignment_category":slot.slot.structure().shift_category_snapshot}),
                    None,
                ),
            };
            result
                .warnings
                .push(self.finding(operation, code, Some(target), context, rule)?);
        }
        Ok(())
    }
}
