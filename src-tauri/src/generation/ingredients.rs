//! What goes into a new schedule, counted before anything is generated.
//! Every figure is read or added up from the same sources generation uses;
//! nothing here ranks a person or fills a shift.
use crate::{
    availability_pto::CARRIES_OVER,
    employees::{Employee, RulePeriod},
    entry_intervals::coalesce,
    error::AppResult,
    generation_inputs::{PlannedSlot, Policy, add, arithmetic_error},
    local_values::{LocalDate, Weekday},
    text::stable_text_order_key,
};
use serde::Serialize;
use sqlx::{FromRow, Sqlite, Transaction};
use std::collections::BTreeMap;

#[derive(Serialize)]
pub struct Ingredients {
    weeks: Vec<WeekSupply>,
    weekly_minimums: WeeklyMinimums,
    night_shift_count: i64,
    night_employees: Vec<Person>,
    rules: Rules,
    #[serde(flatten)]
    surroundings: Surroundings,
}

/// The planned openings of one workweek, limited to the chosen dates.
#[derive(Serialize)]
struct WeekSupply {
    start_date: String,
    end_exclusive: String,
    /// Every day of the week lies inside the chosen dates.
    complete: bool,
    shift_count: i64,
    paid_minutes: i64,
}

/// What the active employees' minimums add up to in one week.
#[derive(Default, Serialize)]
struct WeeklyMinimums {
    /// Display average only. An odd two-week minimum contributes a half minute.
    paid_minutes: f64,
    employee_count: usize,
    /// People whose minimum is a number of shifts, which no hours can show.
    shift_minimum_employee_count: usize,
}

#[derive(Serialize)]
struct Person {
    id: String,
    display_name: String,
}
/// Each person once, by name.
fn people<'a>(named: impl Iterator<Item = (&'a String, &'a String)>) -> Vec<Person> {
    let ordered: BTreeMap<_, _> = named
        .map(|(id, name)| ((stable_text_order_key(name), id), name))
        .collect();
    ordered
        .into_iter()
        .map(|((_, id), name)| Person {
            id: id.clone(),
            display_name: name.clone(),
        })
        .collect()
}

#[derive(Serialize)]
struct Rules {
    workweek_start_weekday: Weekday,
    max_consecutive_workdays: i64,
    quick_turnaround_rule_enabled: bool,
    minimum_rest_minutes_between_shifts: i64,
    weekly_overtime_threshold_minutes: i64,
}

/// Records beside the plan: time off, and the schedule it follows.
#[derive(Serialize)]
pub(crate) struct Surroundings {
    /// Approved time off touching the chosen dates or a shift that runs past them.
    approved_time_off: TimeOff,
    /// Pending requests touching those dates or shifts. Generation
    /// works around them where it can, but they block nothing.
    requested_time_off: TimeOff,
    /// Waiting requests outside the plan.
    requested_time_off_elsewhere: TimeOff,
    previous_schedule: Option<PreviousSchedule>,
}

#[derive(Default, Serialize)]
struct TimeOff {
    entry_count: i64,
    /// First and last date of these entries, as they were entered.
    start_date: Option<String>,
    end_date: Option<String>,
    employees: Vec<Person>,
}

/// The unarchived schedule that ends last before the chosen dates begin.
/// Generation starts everyone's hours and rest from zero and does not read it.
#[derive(Serialize)]
struct PreviousSchedule {
    id: String,
    name: String,
    status: String,
    start_date: String,
    end_date: String,
    /// Days left without a schedule in between. Zero follows on directly.
    gap_days: i64,
    /// Its assigned shifts that run into the first chosen date.
    late_shift_count: i64,
}

#[derive(FromRow)]
struct TimeOffRow {
    entry_count: i64,
    in_window: bool,
    status: String,
    start_date: String,
    end_date: String,
    employee_id: String,
    display_name: String,
}

#[derive(FromRow)]
struct PreviousRow {
    id: String,
    name: String,
    status: String,
    start_date: String,
    end_date: String,
    late_shift_count: i64,
}

impl TimeOff {
    fn collect<'a>(rows: impl Iterator<Item = &'a TimeOffRow> + Clone) -> Self {
        let mut found = Self {
            employees: people(rows.clone().map(|r| (&r.employee_id, &r.display_name))),
            ..Self::default()
        };
        for row in rows {
            found.entry_count += row.entry_count;
            // ISO dates sort as text.
            if found
                .start_date
                .as_ref()
                .is_none_or(|d| row.start_date < *d)
            {
                found.start_date = Some(row.start_date.clone());
            }
            if found.end_date.as_ref().is_none_or(|d| row.end_date > *d) {
                found.end_date = Some(row.end_date.clone());
            }
        }
        found
    }
}

/// Reads time off and the schedule before `start` in the caller's transaction.
pub(crate) async fn read_surroundings(
    tx: &mut Transaction<'_, Sqlite>,
    start: LocalDate,
    end: LocalDate,
    final_day: &[PlannedSlot],
) -> AppResult<Surroundings> {
    let first = start.format();
    let last = end.format();
    // Only the last day's shifts can reach the next date. A shift can also
    // start there, so preserve any gaps instead of counting the entire morning.
    let late = coalesce(
        final_day
            .iter()
            .map(|s| s.interval)
            .filter(|i| i.end().date() > end && i.end() > i.end().date().midnight())
            .collect(),
    )?;
    let next: Vec<_> = late
        .iter()
        .map(|i| {
            (
                i.start().max(i.end().date().midnight()).hhmm(),
                i.end().hhmm(),
            )
        })
        .collect();
    let next = serde_json::to_string(&next).map_err(|_| arithmetic_error())?;
    // A long request history needs only one name and date span per employee
    // in each of the three summaries. Keep the count of individual entries.
    let time_off = sqlx::QueryBuilder::<Sqlite>::new("")
        .push(format!(
            "WITH leave AS (
           SELECT status, start_date, end_date, employee_id,
             CASE WHEN start_date <= ?2 THEN end_date >= ?1 OR
                    (end_date = date(?1,'-1 day') AND {CARRIES_OVER})
                  WHEN start_date = date(?2,'+1 day') THEN EXISTS (
                    SELECT 1 FROM json_each(?3) AS shift
                    WHERE start_time IS NULL OR
                      (start_time < shift.value ->> 1 AND
                       (end_time < start_time OR end_time > shift.value ->> 0)))
                  ELSE 0 END AS in_window
           FROM pto_entries WHERE active_status = 'active' AND archived_at IS NULL
         )
         SELECT p.employee_id, e.display_name, p.status, p.in_window,
                COUNT(*) AS entry_count, MIN(p.start_date) AS start_date, MAX(p.end_date) AS end_date
         FROM leave p JOIN employees e ON e.id = p.employee_id
         WHERE e.active_status = 'active' AND e.archived_at IS NULL
           AND (p.status = 'requested' OR (p.status = 'approved' AND p.in_window))
         GROUP BY p.employee_id, p.status, p.in_window"
        ))
        .build_query_as::<TimeOffRow>()
        .bind(&first)
        .bind(&last)
        .bind(next)
        .fetch_all(&mut **tx)
        .await?;
    // Picks the schedule first, so that only its shifts are counted. Beside the
    // sort, SQLite would count the shifts of every earlier schedule.
    // Only its last operational day can carry into the next schedule.
    let previous: Option<PreviousRow> = sqlx::query_as(
        "SELECT s.id, s.name, s.status, s.start_date, s.end_date,
            (SELECT COUNT(*) FROM schedule_assignments a
             WHERE a.schedule_id = s.id AND a.schedule_date = s.end_date AND a.open_shift = 0
               AND a.actual_end_datetime > ?1 || 'T00:00:00') AS late_shift_count
         FROM (SELECT id, name, status, start_date, end_date FROM schedules
               WHERE archived_at IS NULL AND end_date < ?1
               ORDER BY end_date DESC, status = 'final' DESC, created_at DESC, id DESC
               LIMIT 1) s",
    )
    .bind(&first)
    .fetch_optional(&mut **tx)
    .await?;
    let requested = || time_off.iter().filter(|row| row.status == "requested");
    Ok(Surroundings {
        approved_time_off: TimeOff::collect(time_off.iter().filter(|row| row.status == "approved")),
        requested_time_off: TimeOff::collect(requested().filter(|row| row.in_window)),
        requested_time_off_elsewhere: TimeOff::collect(requested().filter(|row| !row.in_window)),
        previous_schedule: previous
            .map(|row| {
                let ended = LocalDate::parse(&row.end_date)?;
                AppResult::Ok(PreviousSchedule {
                    gap_days: start.days_since(ended) - 1,
                    id: row.id,
                    name: row.name,
                    status: row.status,
                    start_date: row.start_date,
                    end_date: row.end_date,
                    late_shift_count: row.late_shift_count,
                })
            })
            .transpose()?,
    })
}

impl Ingredients {
    /// `lines` hold one planned line for all of its openings, in date order.
    pub(crate) fn count(
        lines: &[PlannedSlot],
        employees: &[Employee],
        policy: &Policy,
        start: LocalDate,
        end: LocalDate,
        surroundings: Surroundings,
    ) -> AppResult<Self> {
        let mut weeks = Vec::new();
        let mut night_shift_count = 0;
        for week in lines.chunk_by(|a, b| a.week.start == b.week.start) {
            let mut supply = WeekSupply {
                start_date: week[0].week.start.format(),
                end_exclusive: week[0].week.end_exclusive.format(),
                complete: week[0].week.complete_in(start, end),
                shift_count: 0,
                paid_minutes: 0,
            };
            for line in week {
                let line = line.slot.structure();
                let openings = line.coverage_required_count_snapshot;
                supply.shift_count = add(supply.shift_count, openings)?;
                supply.paid_minutes = add(
                    supply.paid_minutes,
                    line.shift_paid_minutes_snapshot
                        .checked_mul(openings)
                        .ok_or_else(arithmetic_error)?,
                )?;
                if line.shift_night_snapshot {
                    night_shift_count = add(night_shift_count, openings)?;
                }
            }
            weeks.push(supply);
        }
        let mut weekly_minimums = WeeklyMinimums::default();
        for employee in employees {
            let rules = &employee.data;
            if rules.minimum_period == RulePeriod::None {
                continue;
            }
            if let Some(minutes) = rules.minimum_paid_minutes {
                weekly_minimums.employee_count += 1;
                // At most 1,000 people with at most 1,000,000 minutes each.
                // Both whole and half minutes are exact at that scale.
                let weeks = if rules.minimum_period == RulePeriod::Week {
                    1.0
                } else {
                    2.0
                };
                weekly_minimums.paid_minutes += minutes as f64 / weeks;
            }
            if rules.minimum_assignment_count.is_some() {
                weekly_minimums.shift_minimum_employee_count += 1;
            }
        }
        Ok(Self {
            weeks,
            weekly_minimums,
            night_shift_count,
            night_employees: people(
                employees
                    .iter()
                    .filter(|e| e.data.can_work_night_shift)
                    .map(|e| (&e.id, &e.data.display_name)),
            ),
            rules: Rules {
                workweek_start_weekday: policy.workweek,
                max_consecutive_workdays: policy.consecutive,
                quick_turnaround_rule_enabled: policy.quick,
                minimum_rest_minutes_between_shifts: policy.rest,
                weekly_overtime_threshold_minutes: policy.overtime,
            },
            surroundings,
        })
    }
}
