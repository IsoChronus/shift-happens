use crate::{
    error::{AppError, AppResult, ErrorCode},
    local_values::{LocalDateTime, LocalInterval, LocalTime, whole_minutes_between},
};
use serde::{Deserialize, Serialize};
use std::{cmp::Reverse, collections::BTreeMap};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ShiftTimeCalculation {
    pub elapsed_minutes: i64,
    pub unpaid_lunch_minutes: i64,
    pub paid_minutes: i64,
    pub overnight: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewShiftTimeRequest {
    pub start_time: String,
    pub end_time: String,
}

fn invalid() -> AppError {
    AppError::new(
        ErrorCode::InvalidShiftTemplate,
        "Use distinct start and end times less than 24 hours apart.",
    )
}

pub(crate) fn required_lunch_minutes(elapsed: i64) -> i64 {
    if elapsed >= 480 { 30 } else { 0 }
}

/// Credit the earlier start first, then the longer shift. Identical
/// intervals keep schedule order, including across a workweek boundary.
pub(crate) fn paid_order(
    interval: LocalInterval,
    index: usize,
) -> (LocalDateTime, Reverse<LocalDateTime>, usize) {
    (interval.start(), Reverse(interval.end()), index)
}

/// Time already covered by earlier shifts in pay order.
#[derive(Clone, Copy, Default)]
pub(crate) struct PaidTime {
    reach: Option<LocalDateTime>,
}
impl PaidTime {
    pub(crate) fn include(&mut self, interval: LocalInterval) {
        self.reach = self.reach.max(Some(interval.end()));
    }
    pub(crate) fn record(&mut self, interval: LocalInterval, minutes: i64) -> i64 {
        let paid = match self.reach {
            Some(end) if end > interval.start() => {
                let shared = whole_minutes_between(interval.start(), end.min(interval.end()));
                minutes.saturating_sub(shared).max(0)
            }
            _ => minutes,
        };
        self.include(interval);
        paid
    }
}

/// With no out-of-order or overlapping pair, each shift keeps its own
/// minutes. Adjacent shifts still need the ordinary zero-rest check.
pub(crate) fn ordered_and_disjoint(times: impl Iterator<Item = Option<LocalInterval>>) -> bool {
    times.is_sorted_by(|a, b| matches!((a, b), (Some(a), Some(b)) if a.end() <= b.start()))
}

/// Paid minutes for each of one person's shifts, paying any time two of
/// them share once, as in a double shift. The later shift, or the shorter
/// on a tied start, loses the shared minutes; each shift keeps its own
/// unpaid lunch. A shift inside another adds nothing. Results follow the
/// input order.
pub(crate) fn paid_once(shifts: &[(LocalInterval, i64)]) -> Vec<i64> {
    let mut order: Vec<usize> = (0..shifts.len()).collect();
    order.sort_unstable_by_key(|&i| paid_order(shifts[i].0, i));
    let mut paid = vec![0; shifts.len()];
    let mut time = PaidTime::default();
    for i in order {
        let (interval, minutes) = shifts[i];
        paid[i] = time.record(interval, minutes);
    }
    paid
}

/// Apply the same pay order to a report containing several employees.
/// Keep the captured minutes on legacy rows without readable intervals.
pub(crate) fn paid_by_employee<'a>(
    rows: impl Iterator<Item = (&'a str, &'a str, &'a str, i64)>,
) -> Vec<i64> {
    let mut paid = Vec::new();
    let mut groups = BTreeMap::<&str, Vec<(usize, LocalInterval)>>::new();
    for (id, start, end, minutes) in rows {
        if let Ok(interval) = LocalInterval::parse(start, end) {
            groups.entry(id).or_default().push((paid.len(), interval));
        }
        paid.push(minutes);
    }
    for group in groups.values_mut().filter(|g| g.len() > 1) {
        if ordered_and_disjoint(group.iter().map(|&(_, interval)| Some(interval))) {
            continue;
        }
        group.sort_unstable_by_key(|&(i, interval)| paid_order(interval, i));
        let mut time = PaidTime::default();
        for &(i, interval) in group.iter() {
            paid[i] = time.record(interval, paid[i]);
        }
    }
    paid
}

/// Template duration only. Operational coverage supplies its own explicit offsets.
/// All paid-time consumers reuse this calculation; no DST/UTC conversion occurs.
pub fn calculate_shift_time(start: &str, end: &str) -> AppResult<ShiftTimeCalculation> {
    calculate_parsed(LocalTime::parse(start)?, LocalTime::parse(end)?)
}

pub(crate) fn calculate_parsed(
    start: LocalTime,
    end: LocalTime,
) -> AppResult<ShiftTimeCalculation> {
    if start == end {
        return Err(invalid());
    }
    let overnight = end < start;
    let elapsed_minutes = end
        .minutes_since_midnight()
        .checked_sub(start.minutes_since_midnight())
        .and_then(|v| v.checked_add(if overnight { 1440 } else { 0 }))
        .filter(|v| (1..=1439).contains(v))
        .ok_or_else(invalid)?;
    let unpaid_lunch_minutes = required_lunch_minutes(elapsed_minutes);
    let paid_minutes = elapsed_minutes
        .checked_sub(unpaid_lunch_minutes)
        .filter(|v| (1..=1439).contains(v))
        .ok_or_else(invalid)?;
    Ok(ShiftTimeCalculation {
        elapsed_minutes,
        unpaid_lunch_minutes,
        paid_minutes,
        overnight,
    })
}

pub fn normalize_color(value: Option<String>) -> AppResult<Option<String>> {
    value
        .map(|v| {
            let bytes = v.as_bytes();
            // Do not trim: whitespace is not part of an accepted color shape.
            if bytes.len() != 7 || bytes[0] != b'#' || !bytes[1..].iter().all(u8::is_ascii_hexdigit)
            {
                return Err(AppError::new(
                    ErrorCode::InvalidColor,
                    "Use a six-digit hex color such as #DBEAFE, or leave color empty.",
                ));
            }
            Ok(v.to_ascii_uppercase())
        })
        .transpose()
}
