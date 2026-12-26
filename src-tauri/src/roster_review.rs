//! Review data and publication dates. None of these operations modify assignments.
use crate::{
    availability_pto::PtoData,
    error::{AppResult, ErrorCode},
    local_values::{LocalDate, LocalInterval},
    roster_labels::{
        CapturedPosition, Labels, PositionKey, PositionLabels, Source, position_key,
        position_labels,
    },
    schedule_assignments::{Assignment, verify_assignment},
    schedules::ScheduleStatus,
};
use futures_util::TryStreamExt;
use serde::Serialize;
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use std::collections::{BTreeMap, BTreeSet};

#[derive(FromRow)]
struct SlotCounts {
    expected: i64,
    coverage: i64,
    paired_coverage: i64,
    total: i64,
    paired: i64,
    saved: i64,
    changed: i64,
}

#[derive(FromRow)]
struct ChangedAssignment {
    employee_id: Option<String>,
    employee_name: Option<String>,
    added: bool,
    #[sqlx(flatten)]
    current: Assignment,
}

#[derive(Serialize)]
struct ShiftChange {
    assignment_id: String,
    // Extras removed before migration 0020 have no recoverable position ID.
    shift_position_id: Option<String>,
    // Only slots of the same coverage item on the same operational date
    // are interchangeable. Overnight shifts can share a clock date.
    #[serde(skip_serializing_if = "Option::is_none")]
    slot_group: Option<(String, String)>,
    employee_id: Option<String>,
    employee_name: Option<String>,
    current_id: Option<String>,
    current_name: Option<String>,
    actual_start_datetime: String,
    actual_end_datetime: String,
    // Outreach distinguishes positions across both rosters. A staff copy
    // resolves just its own roster, so equivalent slots can have other labels.
    position: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_title: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    position_after: Option<String>,
    /// Set for an extra shift added or removed since the baseline.
    #[serde(skip_serializing_if = "Option::is_none")]
    change: Option<&'static str>,
}

/// An extra shift in the baseline that is no longer on the schedule.
#[derive(FromRow)]
struct RemovedShift {
    assignment_id: String,
    employee_id: Option<String>,
    employee_name: Option<String>,
    actual_start_datetime: String,
    actual_end_datetime: String,
    position: String,
    removed_position_id: Option<String>,
    removed_position_name: Option<String>,
    removed_position_seed_key: Option<String>,
}
impl RemovedShift {
    fn position_key(&self) -> Option<PositionKey<'_>> {
        Some((
            self.removed_position_id.as_deref()?,
            self.removed_position_name.as_deref()?,
            &self.position,
        ))
    }
}

#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct LabelChange {
    before: String,
    after: String,
    employee_id: String,
}

#[derive(FromRow)]
struct CurrentPosition {
    #[sqlx(flatten)]
    position: CapturedPosition,
    existed: bool,
    kept: bool,
}

/// Only keep staff-copy labels that differ from the combined roster's.
fn copy_labels<'a>(
    keys: impl Iterator<Item = PositionKey<'a>>,
    combined: &PositionLabels<'a>,
) -> PositionLabels<'a> {
    let mut labels = position_labels(keys, str::to_owned);
    labels.retain(|key, label| combined[key] != *label);
    labels
}

#[derive(Serialize)]
pub struct RosterChanges {
    current_date: Option<String>,
    published_on: Option<String>,
    final_revision: Option<i64>,
    changes: Vec<ShiftChange>,
    label_changes: BTreeSet<LabelChange>,
    // An older removal with no position ID makes historical labels uncertain.
    position_changes: Option<BTreeSet<(String, String)>>,
}

#[derive(Clone, Copy)]
pub enum Baseline {
    Published,
    Reopened,
}

/// Read the comparison and its shift details at one revision. Only changed
/// assignments need full validation and only printable fields leave Rust.
pub async fn compare(
    pool: &SqlitePool,
    request: crate::employees::RevisionRequest,
    baseline: Baseline,
) -> AppResult<RosterChanges> {
    let mut tx = pool.begin().await?;
    let row = crate::schedules::read_schedule(&mut tx, &request.id).await?;
    crate::metadata::check_revision(&row.id, row.revision, request.expected_revision)?;
    let (table, source, published_on, final_revision) = match baseline {
        Baseline::Published => {
            let saved = sqlx::query_as::<_, (String, i64)>(
                "SELECT published_on, final_revision FROM published_roster WHERE schedule_id=?",
            )
            .bind(&row.id)
            .fetch_optional(&mut *tx)
            .await?;
            let (date, revision) = saved.unzip();
            ("published_slots", Source::Published, date, revision)
        }
        Baseline::Reopened => {
            let revision = sqlx::query_scalar::<_, i64>(
                "SELECT final_revision FROM reopened_roster WHERE schedule_id=? LIMIT 1",
            )
            .bind(&row.id)
            .fetch_optional(&mut *tx)
            .await?;
            ("reopened_roster", Source::Reopened, None, revision)
        }
    };
    let mut report = RosterChanges {
        current_date: row.published_on.clone(),
        published_on,
        final_revision,
        changes: Vec::new(),
        label_changes: BTreeSet::new(),
        position_changes: Some(BTreeSet::new()),
    };
    if final_revision.is_none() {
        tx.rollback().await?;
        return Ok(report);
    }
    // Coverage slots cannot be added, removed or moved after generation.
    // Refuse a partial comparison if the stored baseline is missing any of
    // them. Extra shifts can be added and removed, so they are compared
    // as additions and removals.
    let join = format!(
        "FROM schedule_assignments a LEFT JOIN {table} p
        ON p.schedule_id=a.schedule_id AND p.assignment_id=a.id WHERE a.schedule_id=?1"
    );
    // IS NOT includes newly open shifts and openings filled since publication.
    // An added extra shift has no baseline row, even when it is open.
    let differs = "p.assignment_id IS NULL OR p.employee_id IS NOT a.assigned_employee_id OR p.employee_name IS NOT a.employee_display_name_snapshot";
    // Both baselines key slots by (schedule_id, assignment_id), and current
    // assignment IDs are unique. Each match accounts for one slot on each side.
    let counts = sqlx::QueryBuilder::<Sqlite>::new("")
        .push(format!(
            "SELECT (SELECT json_extract(generation_settings_snapshot,'$.expected_assignment_count') FROM schedules WHERE id=?1) AS expected,
            count(*) FILTER (WHERE a.coverage_item_id IS NOT NULL) AS coverage,
            count(p.assignment_id) FILTER (WHERE a.coverage_item_id IS NOT NULL) AS paired_coverage,
            count(*) AS total, count(p.assignment_id) AS paired,
            (SELECT count(*) FROM {table} WHERE schedule_id=?1) AS saved,
            count(*) FILTER (WHERE {differs}) AS changed {join}"
        ))
        .build_query_as::<SlotCounts>()
        .bind(&row.id)
        .fetch_one(&mut *tx)
        .await?;
    let removed = if counts.paired == counts.saved {
        Vec::new()
    } else {
        // Only the immutable seed comes from the position. A later rename
        // must leave the name and code captured at removal alone.
        sqlx::QueryBuilder::<Sqlite>::new("")
            .push(format!(
                "SELECT p.assignment_id,p.employee_id,p.employee_name,p.actual_start_datetime,
                p.actual_end_datetime,p.position,p.removed_position_id,p.removed_position_name,
                s.seed_key AS removed_position_seed_key
                FROM {table} p LEFT JOIN shift_positions s ON s.id=p.removed_position_id
                WHERE p.schedule_id=?
                AND NOT EXISTS (SELECT 1 FROM schedule_assignments a
                    WHERE a.schedule_id=p.schedule_id AND a.id=p.assignment_id)
                ORDER BY p.actual_start_datetime,p.assignment_id"
            ))
            .build_query_as::<RemovedShift>()
            .bind(&row.id)
            .fetch_all(&mut *tx)
            .await?
    };
    if counts.coverage != counts.expected || counts.paired_coverage != counts.expected {
        return Err(crate::error::AppError::new(
            ErrorCode::InvalidSchedule,
            "The saved roster and current schedule have different shifts. Check the schedule before sharing.",
        ));
    }

    if counts.changed > 0 || !removed.is_empty() {
        let before = Labels::read(&mut tx, &row.id, source).await?;
        let after = Labels::read(&mut tx, &row.id, Source::Assignments).await?;
        // A colleague joining or leaving can renumber a retained employee.
        // Show the label transition once, without counting a reassignment.
        if before != after {
            let sql = format!("SELECT DISTINCT p.employee_id,p.employee_name {join}
                AND p.employee_id=a.assigned_employee_id AND p.employee_name=a.employee_display_name_snapshot");
            let retained = sqlx::QueryBuilder::<Sqlite>::new("")
                .push(&sql)
                .build_query_as::<(String, String)>()
                .bind(&row.id)
                .fetch_all(&mut *tx)
                .await?;
            for (id, mut name) in retained {
                let mut current = name.clone();
                before.apply(&id, &mut name);
                after.apply(&id, &mut current);
                if name != current {
                    report.label_changes.insert(LabelChange {
                        before: name,
                        after: current,
                        employee_id: id,
                    });
                }
            }
        }
        // Include unchanged positions too. A single change to B can refer to
        // either Buyer or Break relief, even if one has since been removed.
        let captured;
        let current_positions;
        let mut printed_before = PositionLabels::new();
        let mut printed_after = PositionLabels::new();
        // Keep the original query for oversized legacy data. The shared
        // position lookup limits the number of distinct snapshots it reads.
        let positions = if counts.paired == counts.total
            && counts.paired == counts.saved
            && counts.total <= crate::generation_snapshot::ASSIGNMENT_LIMIT as i64
        {
            // Identical slot IDs imply identical immutable position snapshots.
            // The same labels apply to both copies regardless of who works.
            captured = CapturedPosition::read(&mut tx, &[&row.id]).await?;
            position_labels(captured.iter().map(CapturedPosition::key), str::to_owned)
        } else {
            current_positions = sqlx::QueryBuilder::<Sqlite>::new(CapturedPosition::SELECT)
                .push(
                    ",p.assignment_id IS NOT NULL AS existed,
                    p.assignment_id IS NOT NULL AND p.employee_id IS a.assigned_employee_id AS kept ",
                )
                .push(&join)
                .push(CapturedPosition::BOUNDS)
                .build_query_as::<CurrentPosition>()
                .bind(&row.id)
                .fetch_all(&mut *tx)
                .await?;
            let current_keys = current_positions.iter().map(|p| p.position.key());
            let removed_keys = removed.iter().filter_map(RemovedShift::position_key);
            let positions = position_labels(
                current_keys.clone().chain(removed_keys.clone()),
                str::to_owned,
            );
            if removed.iter().any(|r| r.position_key().is_none()) {
                report.position_changes = None;
            } else if positions
                .iter()
                .any(|((_, _, code), label)| *code != label.as_str())
            {
                // Only a position present on just one side can change other labels.
                if current_positions.iter().any(|p| !p.existed) {
                    let retained = current_positions
                        .iter()
                        .filter(|p| p.existed)
                        .map(|p| p.position.key());
                    printed_before = copy_labels(retained.chain(removed_keys), &positions);
                }
                if !removed.is_empty() {
                    printed_after = copy_labels(current_keys, &positions);
                }
                let mut changes = BTreeSet::new();
                for p in current_positions.iter().filter(|p| p.kept) {
                    let key = p.position.key();
                    let common = &positions[&key];
                    let old = printed_before.get(&key).unwrap_or(common);
                    let new = printed_after.get(&key).unwrap_or(common);
                    if old != new {
                        changes.insert((old.clone(), new.clone()));
                    }
                }
                report.position_changes = Some(changes);
            }
            positions
        };
        // Removing extras alone leaves no current shifts to read.
        if counts.changed > 0 {
            // Use the board's indexed slot order. Stream full rows so even a
            // large revision retains only the small printable fields per change.
            let sql = format!(
                "SELECT p.employee_id,p.employee_name,p.assignment_id IS NULL AS added,a.* {join}
            AND ({differs}) ORDER BY a.schedule_date,a.coverage_sort_order_snapshot,
            a.coverage_slot_index_snapshot,a.actual_start_datetime,a.id"
            );
            let mut query = sqlx::QueryBuilder::<Sqlite>::new("");
            let mut rows = query
                .push(&sql)
                .build_query_as::<ChangedAssignment>()
                .bind(&row.id)
                .fetch(&mut *tx);
            while let Some(item) = rows.try_next().await? {
                let a = item.current;
                verify_assignment(&a, &row)?;
                let mut old = item.employee_name;
                let mut new = a.editable.employee_display_name_snapshot;
                if let (Some(id), Some(name)) = (&item.employee_id, &mut old) {
                    before.apply(id, name);
                }
                if let (Some(id), Some(name)) = (&a.editable.assigned_employee_id, &mut new) {
                    after.apply(id, name);
                }
                if !item.added && item.employee_id == a.editable.assigned_employee_id {
                    if let (Some(employee_id), Some(old), Some(new)) = (item.employee_id, old, new)
                        && old != new
                    {
                        report.label_changes.insert(LabelChange {
                            before: old,
                            after: new,
                            employee_id,
                        });
                    }
                    continue;
                }
                let added = item.added.then_some("added");
                let key = a.structure.position();
                let position = positions
                    .get(&key)
                    .cloned()
                    .unwrap_or_else(|| key.2.to_owned());
                let position_title = crate::positions::position_title(
                    a.structure.position_seed_key_snapshot.as_deref(),
                    key.1,
                    &position,
                );
                let numbered = a.structure.coverage_required_count_snapshot > 1;
                let position_before = printed_before.get(&key).filter(|_| numbered).cloned();
                let position_after = printed_after
                    .get(&key)
                    .filter(|_| numbered || item.added)
                    .cloned();
                report.changes.push(ShiftChange {
                    assignment_id: a.id,
                    shift_position_id: Some(a.structure.shift_position_id),
                    slot_group: a
                        .structure
                        .coverage_item_id
                        .filter(|_| numbered)
                        .map(|item| (a.structure.schedule_date, item)),
                    employee_id: item.employee_id,
                    employee_name: old,
                    current_id: a.editable.assigned_employee_id,
                    current_name: new,
                    actual_start_datetime: a.structure.actual_start_datetime,
                    actual_end_datetime: a.structure.actual_end_datetime,
                    position,
                    position_title,
                    position_before,
                    position_after,
                    change: added,
                });
            }
        }
        let removed_labels: Vec<_> = removed
            .iter()
            .map(|r| {
                let Some(key) = r.position_key() else {
                    return (None, None);
                };
                let label = &positions[&key];
                (
                    (label != &r.position).then(|| label.clone()),
                    printed_before.get(&key).cloned(),
                )
            })
            .collect();
        for (r, (label, position_before)) in removed.into_iter().zip(removed_labels) {
            let mut name = r.employee_name;
            if let (Some(id), Some(name)) = (&r.employee_id, &mut name) {
                before.apply(id, name);
            }
            let position = label.unwrap_or(r.position);
            let position_title = r.removed_position_name.as_deref().and_then(|captured| {
                crate::positions::position_title(
                    r.removed_position_seed_key.as_deref(),
                    captured,
                    &position,
                )
            });
            report.changes.push(ShiftChange {
                assignment_id: r.assignment_id,
                shift_position_id: r.removed_position_id,
                slot_group: None,
                employee_id: r.employee_id,
                employee_name: name,
                current_id: None,
                current_name: None,
                actual_start_datetime: r.actual_start_datetime,
                actual_end_datetime: r.actual_end_datetime,
                position,
                position_title,
                position_before,
                position_after: None,
                change: Some("removed"),
            });
        }
    }
    tx.rollback().await?;
    Ok(report)
}

#[derive(Serialize)]
pub struct ImpactReview {
    shifts: Vec<Impact>,
    plans: Vec<ImpactPlan>,
}

#[derive(Serialize, FromRow)]
struct ImpactPlan {
    id: String,
    name: String,
    start_date: String,
    end_date: String,
    created_at: String,
    revision: i64,
    status: ScheduleStatus,
}

#[derive(Serialize, FromRow)]
struct Impact {
    schedule_id: String,
    id: String,
    #[serde(skip)]
    shift_position_id: String,
    position_seed_key_snapshot: Option<String>,
    position_name_snapshot: String,
    position_display_snapshot: Option<String>,
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Option::is_none")]
    roster_position_label: Option<String>,
    coverage_required_count_snapshot: i64,
    coverage_slot_index_snapshot: i64,
    actual_start_datetime: String,
    actual_end_datetime: String,
    locked: bool,
    #[sqlx(skip)]
    replacements: Option<ReplacementSummary>,
}

impl Impact {
    fn position(&self) -> crate::roster_labels::PositionKey<'_> {
        position_key(
            &self.shift_position_id,
            &self.position_name_snapshot,
            self.position_seed_key_snapshot.as_deref(),
            self.position_display_snapshot.as_deref(),
        )
    }
}

impl ImpactReview {
    fn new(mut shifts: Vec<Impact>, plans: Vec<ImpactPlan>) -> Self {
        // Resolve only the affected shifts, including those on other rosters.
        // The Inbox and the full review use the same labels.
        if shifts.len() > 1 {
            let mut labels = position_labels(shifts.iter().map(Impact::position), str::to_owned);
            labels.retain(|(_, _, code), label| *code != label.as_str());
            if !labels.is_empty() {
                let changes: Vec<_> = shifts
                    .iter()
                    .enumerate()
                    .filter_map(|(i, row)| {
                        labels.get(&row.position()).map(|name| (i, name.clone()))
                    })
                    .collect();
                for (i, label) in changes {
                    shifts[i].roster_position_label = Some(label);
                }
            }
        }
        Self { shifts, plans }
    }
}

#[derive(Serialize)]
struct ReplacementSummary {
    count: usize,
    shared: usize,
    preview: Vec<ReplacementName>,
}

#[derive(Serialize)]
struct ReplacementName {
    employee_id: String,
    review: bool,
    shared: bool,
}

/// The shifts this time off would affect. With `count_only`, the schedules and
/// the replacement choices are left out.
pub async fn impact(
    pool: &SqlitePool,
    entry: PtoData,
    edited_id: Option<String>,
    count_only: bool,
) -> AppResult<ImpactReview> {
    let shape = entry.shape()?;
    let first = LocalDate::parse(&entry.start_date)?;
    let last = LocalDate::parse(&entry.end_date)?;
    let start = shape.on_date(first)?.start();
    let end = shape.on_date(last)?.end();
    // The employee/actual-start index also covers prior-night assignments.
    // A shift is shorter than a civil day, so bound the scan on both sides.
    let earliest_day = first.carry_in_start().format();
    let mut tx = pool.begin().await?;
    let rows = sqlx::query_as::<_, Impact>(
        "SELECT a.schedule_id,a.id,a.locked,a.shift_position_id,
         a.position_seed_key_snapshot,a.position_name_snapshot,a.position_display_snapshot,
         a.coverage_required_count_snapshot,a.coverage_slot_index_snapshot,
         a.actual_start_datetime,a.actual_end_datetime
         FROM schedule_assignments a JOIN schedules s ON a.schedule_id=s.id
         WHERE a.assigned_employee_id=? AND s.archived_at IS NULL
         AND a.actual_start_datetime>=? AND a.actual_start_datetime<? AND a.actual_end_datetime>?
         ORDER BY a.actual_start_datetime,s.name,a.id",
    )
    .bind(entry.employee_id)
    .bind(&earliest_day)
    .bind(end.format())
    .bind(start.format())
    .fetch_all(&mut *tx)
    .await?;
    let mut hits = Vec::new();
    for row in rows {
        let shift = LocalInterval::parse(&row.actual_start_datetime, &row.actual_end_datetime)?;
        let mut date = first.max(shift.start().date().carry_in_start());
        let to = shift.end();
        while date <= last && date <= to.date() {
            if shape.on_date(date)?.overlaps(shift) {
                hits.push(row);
                break;
            }
            if date == last || date == to.date() {
                break;
            }
            date = date.add_days(1)?;
        }
    }
    if count_only {
        tx.rollback().await?;
        return Ok(ImpactReview::new(hits, Vec::new()));
    }
    // Number same-name copies even when only one has an affected shift.
    // Use the same read view as the shifts and omit notes and generation
    // snapshots. Operational dates can precede actual times by one day.
    let plans = if hits.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as::<_, ImpactPlan>(
            "SELECT id,name,start_date,end_date,created_at,revision,status
             FROM schedules WHERE archived_at IS NULL AND end_date>=? AND start_date<=?",
        )
        .bind(earliest_day)
        .bind(end.date().format())
        .fetch_all(&mut *tx)
        .await?
    };
    let mut targets = BTreeMap::<String, BTreeSet<String>>::new();
    for row in &hits {
        if !row.locked {
            targets
                .entry(row.schedule_id.clone())
                .or_default()
                .insert(row.id.clone());
        }
    }
    let mut options = BTreeMap::new();
    let mut remaining = crate::local_values::GENERATION_CANDIDATE_LIMIT;
    let mut minimum_staff = 1;
    for (id, slots) in targets {
        if remaining < minimum_staff {
            break;
        }
        if slots.len().saturating_mul(minimum_staff) > remaining {
            continue;
        }
        let schedule = crate::schedules::read_schedule(&mut tx, &id).await?;
        // Replacement suggestions are advisory. A roster beyond the editor's
        // analysis limits must still be visible when reviewing leave.
        let sources = match crate::editor_analysis::load_selected(&mut tx, &schedule, &slots).await
        {
            Err(e) if matches!(e.code, ErrorCode::InputLimitExceeded) => continue,
            result => result?,
        };
        let Some(left) = remaining.checked_sub(sources.pto_cost()) else {
            // A smaller roster can still fit. Every roster includes at least
            // the active staff, plus any inactive assignees on that roster.
            minimum_staff = sources.active_staff_count().max(1);
            continue;
        };
        remaining = left;
        let edited_id = edited_id.clone();
        let choices = tauri::async_runtime::spawn_blocking(move || {
            sources.pto_options(&schedule, edited_id.as_deref())
        })
        .await
        .map_err(|_| crate::generation_inputs::arithmetic_error())?;
        match choices {
            Err(e) if matches!(e.code, ErrorCode::InputLimitExceeded) => continue,
            result => options.extend(result?),
        }
    }
    tx.rollback().await?;
    // Rows are ordered by actual start. The farthest prior end is enough to
    // flag both sides of every overlap, even across alternate rosters.
    // Each employee occurs once in a shift's options. Mark the option in
    // place by index instead of building another tree of names for every hit.
    let mut latest = BTreeMap::<&str, (usize, usize)>::new();
    let mut shared = Vec::with_capacity(hits.len());
    for (index, row) in hits.iter().enumerate() {
        let choices = options.get(&row.id).map_or(&[][..], Vec::as_slice);
        shared.push(vec![false; choices.len()]);
        for (choice, (id, _)) in choices.iter().enumerate() {
            if let Some(&(prior, prior_choice)) = latest.get(id.as_ref()) {
                let end = &hits[prior].actual_end_datetime;
                if end > &row.actual_start_datetime {
                    shared[index][choice] = true;
                    shared[prior][prior_choice] = true;
                }
                if end >= &row.actual_end_datetime {
                    continue;
                }
            }
            latest.insert(id.as_ref(), (index, choice));
        }
    }
    for (row, shared) in hits.iter_mut().zip(shared) {
        let Some(choices) = options.get(&row.id) else {
            continue;
        };
        let flagged = choices.iter().zip(&shared);
        let preview = flagged
            .clone()
            .filter(|((_, review), _)| !review)
            .chain(flagged.filter(|((_, review), _)| *review))
            .take(8)
            .map(|((id, review), shared)| ReplacementName {
                employee_id: id.to_string(),
                review: *review,
                shared: *shared,
            })
            .collect();
        row.replacements = Some(ReplacementSummary {
            count: choices.len(),
            shared: shared.into_iter().filter(|flag| *flag).count(),
            preview,
        });
    }
    hits.sort_by_key(|row| match &row.replacements {
        Some(summary) if summary.count == 0 => (0, 0),
        None => (1, 0),
        Some(summary) => (2, summary.count),
    });
    Ok(ImpactReview::new(hits, plans))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoundaryRequest {
    schedule: crate::employees::RevisionRequest,
    previous: bool,
}
#[derive(Serialize, FromRow)]
pub struct BoundaryShift {
    schedule_id: String,
    assigned_employee_id: String,
    employee_display_name_snapshot: Option<String>,
    employee_first_name_snapshot: Option<String>,
    employee_last_name_snapshot: Option<String>,
    #[serde(skip)]
    distance: i64,
    #[serde(skip)]
    night: bool,
    #[serde(skip)]
    long: bool,
    schedule_date: String,
    actual_start_datetime: String,
    actual_end_datetime: String,
    shift_paid_minutes_snapshot: i64,
    shift_recovery_snapshot: bool,
    assignment_source: String,
}

#[derive(Default, Serialize)]
struct EdgeRun {
    work: i64,
    night: i64,
    long: i64,
}

impl EdgeRun {
    // Dates arrive in order from the edge. Multiple shifts on the same
    // date count once, even if only the last is a night or a long shift.
    fn include(&mut self, distance: i64, night: bool, long: bool) {
        if self.work == distance {
            self.work += 1;
        }
        if night && self.night == distance {
            self.night += 1;
        }
        if long && self.long == distance {
            self.long += 1;
        }
    }
}

#[derive(Serialize)]
pub struct Boundary {
    shifts: Vec<BoundaryShift>,
    runs: BTreeMap<String, EdgeRun>,
}

/// Rest and weekly hours need one week of detail. For longer runs return
/// only consecutive day counts from the selected final's adjoining edge.
pub async fn boundary(pool: &SqlitePool, request: BoundaryRequest) -> AppResult<Boundary> {
    let mut tx = pool.begin().await?;
    let row = crate::schedules::read_schedule(&mut tx, &request.schedule.id).await?;
    crate::metadata::check_revision(&row.id, row.revision, request.schedule.expected_revision)?;
    if row.archived_at.is_some() || row.status != ScheduleStatus::Final {
        return Err(crate::error::AppError::new(
            crate::error::ErrorCode::StaleRevision,
            "Reopen the review to choose an active final schedule.",
        ));
    }
    let first = LocalDate::parse(&row.start_date)?;
    let last = LocalDate::parse(&row.end_date)?;
    let (a, b) = if request.previous {
        (last.subtract_days(6).unwrap_or(first), last)
    } else {
        (first, first.add_days(6).unwrap_or(last))
    };
    let edge = if request.previous { last } else { first };
    let shifts = sqlx::query_as::<_, BoundaryShift>(
        "SELECT schedule_id, assigned_employee_id, employee_display_name_snapshot,
         employee_first_name_snapshot, employee_last_name_snapshot,
         schedule_date, actual_start_datetime, actual_end_datetime, shift_paid_minutes_snapshot,
         shift_recovery_snapshot, assignment_source, shift_night_snapshot AS night,
         unixepoch(actual_end_datetime)-unixepoch(actual_start_datetime) >= 43200 AS long,
         CAST(abs(julianday(schedule_date)-julianday(?)) AS INTEGER) AS distance
         FROM schedule_assignments
         WHERE schedule_id=? AND schedule_date BETWEEN ? AND ? AND open_shift=0
         ORDER BY distance, actual_start_datetime, id",
    )
    .bind(edge.format())
    .bind(&row.id)
    .bind(a.format())
    .bind(b.format())
    .fetch_all(&mut *tx)
    .await?;
    let mut runs = BTreeMap::<String, EdgeRun>::new();
    for shift in &shifts {
        let id = &shift.assigned_employee_id;
        if shift.distance == 0 {
            runs.entry(id.clone()).or_default();
        }
        if let Some(run) = runs.get_mut(id) {
            run.include(shift.distance, shift.night, shift.long);
        }
    }
    // Only staff working all seven dates can have a run extending beyond
    // the detail already loaded. Most reviews need no older history at all.
    if last.days_since(first) >= 7 && runs.values().any(|run| run.work == 7) {
        let ids = crate::schedule_sources::json_ids(
            runs.iter()
                .filter(|(_, run)| run.work == 7)
                .map(|(id, _)| id.as_str()),
        )?;
        let mut days = sqlx::query_as::<_, (String, i64, bool, bool)>(
            "SELECT assigned_employee_id, CAST(abs(julianday(schedule_date)-julianday(?)) AS INTEGER) AS distance,
             max(shift_night_snapshot), max(unixepoch(actual_end_datetime)-unixepoch(actual_start_datetime) >= 43200)
             FROM schedule_assignments WHERE schedule_id=? AND open_shift=0
             AND assigned_employee_id IN (SELECT value FROM json_each(?))
             AND schedule_date NOT BETWEEN ? AND ?
             GROUP BY assigned_employee_id,schedule_date ORDER BY distance",
        )
        .bind(edge.format())
        .bind(&row.id)
        .bind(ids)
        .bind(a.format())
        .bind(b.format())
        .fetch(&mut *tx);
        while let Some((id, distance, night, long)) = days.try_next().await? {
            if let Some(run) = runs.get_mut(&id) {
                run.include(distance, night, long);
            }
        }
    }
    tx.commit().await?;
    Ok(Boundary { shifts, runs })
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryRequest {
    schedules: Vec<crate::employees::RevisionRequest>,
    start: String,
    end: String,
}

#[derive(Serialize, FromRow)]
pub struct DailyWork {
    pub employee_id: String,
    pub name: Option<String>,
    pub date: String,
    pub minutes: i64,
    pub shifts: i64,
    pub nights: i64,
    pub holidays: i64,
}

#[derive(Serialize)]
struct HistoryRange {
    id: String,
    first: String,
    last: String,
}

struct HistorySelection {
    windows: String,
    publications: BTreeMap<String, String>,
}

/// Longest history window, in days. Each selected final must cover a day of
/// its own, so this also bounds the number of finals.
const HISTORY_DAY_LIMIT: usize = 366;

// Both reports use the same revision, window and overlap checks within
// the transaction that reads the aggregates.
async fn history_ranges(
    tx: &mut Transaction<'_, Sqlite>,
    request: HistoryRequest,
) -> AppResult<HistorySelection> {
    use crate::error::{AppError, ErrorCode};
    let start = LocalDate::parse(&request.start)?;
    let end = LocalDate::parse(&request.end)?;
    if end < start
        || end.days_since(start) >= HISTORY_DAY_LIMIT as i64
        || request.schedules.is_empty()
        || request.schedules.len() > HISTORY_DAY_LIMIT
    {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "Choose final schedules within a one-year window.",
        ));
    }
    let mut dates = std::collections::BTreeSet::new();
    let mut ranges = Vec::new();
    let schedules = crate::schedules::read_history_schedules(tx, &request.schedules).await?;
    for selected in request.schedules {
        let row = schedules.get(&selected.id).ok_or_else(|| {
            AppError::new(ErrorCode::NotFound, "The schedule could not be found.")
        })?;
        crate::metadata::check_revision(&row.id, row.revision, selected.expected_revision)?;
        let first = start.max(LocalDate::parse(&row.start_date)?);
        let last = end.min(LocalDate::parse(&row.end_date)?);
        if row.status != ScheduleStatus::Final || last < first {
            return Err(AppError::new(
                ErrorCode::InvalidSchedule,
                "Choose final schedules covering the selected dates.",
            ));
        }
        for offset in 0..=last.days_since(first) {
            if !dates.insert(first.add_days(offset)?) {
                return Err(AppError::new(
                    ErrorCode::InvalidSchedule,
                    "Choose one final schedule for overlapping dates.",
                ));
            }
        }
        ranges.push(HistoryRange {
            id: selected.id,
            first: first.format(),
            last: last.format(),
        });
    }
    // Bind the validated windows together to drive the assignment index once
    // per range without a database round trip for each selected final.
    let windows = serde_json::to_string(&ranges).map_err(|_| {
        AppError::new(
            ErrorCode::InvalidSchedule,
            "Could not prepare the history window.",
        )
    })?;
    // The schedule read already fetched and validated each publication date.
    let publications = schedules
        .into_iter()
        .filter_map(|(id, row)| row.published_on.map(|date| (id, date)))
        .collect();
    Ok(HistorySelection {
        windows,
        publications,
    })
}

#[derive(FromRow)]
struct HistoryShift {
    range_key: i64,
    in_window: bool,
    employee_id: String,
    name: Option<String>,
    date: String,
    start_at: String,
    end_at: String,
    paid: i64,
    night: i64,
    holiday: i64,
}

/// Retain only daily totals, so reviewing a few weeks doesn't transfer whole
/// years of assignment details or notes. Time a person's shifts share, as in
/// a double, is paid once, including across adjacent finals. A shift can
/// start the day after its operational date. Read one day on either side
/// within each selected roster so clipping a report cannot restore minutes
/// already paid on another date.
pub async fn history(pool: &SqlitePool, request: HistoryRequest) -> AppResult<Vec<DailyWork>> {
    let mut tx = pool.begin().await?;
    let HistorySelection { windows, .. } = history_ranges(&mut tx, request).await?;
    let mut rows = sqlx::query_as::<_, HistoryShift>(
        "SELECT w.key AS range_key, a.assigned_employee_id AS employee_id,
         a.schedule_date BETWEEN (w.value->>'first') AND (w.value->>'last') AS in_window,
         a.employee_display_name_snapshot AS name, a.schedule_date AS date,
         a.actual_start_datetime AS start_at, a.actual_end_datetime AS end_at,
         a.shift_paid_minutes_snapshot AS paid, a.shift_night_snapshot AS night,
         a.holiday_id IS NOT NULL AS holiday
         FROM json_each(?) AS w CROSS JOIN schedule_assignments AS a
         WHERE a.schedule_id=(w.value->>'id')
           AND a.schedule_date BETWEEN date(w.value->>'first','-1 day')
               AND coalesce(date(w.value->>'last','+1 day'),w.value->>'last')
           AND a.assigned_employee_id IS NOT NULL AND a.open_shift=0
         LIMIT 100001",
    )
    .bind(windows)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    if rows.len() > 100000 {
        return Err(crate::local_values::input_limit_error(
            "assignments",
            100000,
            rows.len(),
        ));
    }
    // Stop reading an oversized request before sorting. For identical
    // intervals the earlier operational date earns the pay. Keep the
    // schedule order within a date and let the daily map order the report.
    rows.sort_by(|a, b| a.date.cmp(&b.date));
    let paid = crate::shift_time::paid_by_employee(rows.iter().map(|row| {
        (
            row.employee_id.as_str(),
            row.start_at.as_str(),
            row.end_at.as_str(),
            row.paid,
        )
    }));
    let mut days = BTreeMap::<(i64, String, String), DailyWork>::new();
    for (row, minutes) in rows.into_iter().zip(paid) {
        if !row.in_window {
            continue;
        }
        let day = days
            .entry((row.range_key, row.date.clone(), row.employee_id.clone()))
            .or_insert_with(|| DailyWork {
                employee_id: row.employee_id,
                name: None,
                date: row.date,
                minutes: 0,
                shifts: 0,
                nights: 0,
                holidays: 0,
            });
        day.name = day.name.take().max(row.name);
        day.minutes += minutes;
        day.shifts += 1;
        day.nights += row.night;
        day.holidays += row.holiday;
    }
    Ok(days.into_values().collect())
}

#[derive(Serialize, FromRow)]
pub struct PositionDay {
    date: String,
    position_id: String,
    #[serde(skip)]
    position: String,
    #[serde(skip)]
    code: Option<String>,
    #[serde(skip)]
    seed_key: Option<String>,
    slots: i64,
    open_slots: i64,
    edited: i64,
}

#[derive(Serialize)]
struct HistoryPosition {
    name: String,
    title: String,
}

#[derive(Serialize)]
pub struct CoverageHistory {
    days: Vec<PositionDay>,
    positions: BTreeMap<String, HistoryPosition>,
    publications: BTreeMap<String, String>,
}

pub async fn coverage_history(
    pool: &SqlitePool,
    request: HistoryRequest,
) -> AppResult<CoverageHistory> {
    let mut tx = pool.begin().await?;
    let HistorySelection {
        windows,
        publications,
    } = history_ranges(&mut tx, request).await?;
    // A later extra may use a renamed position. With one unique MAX, SQLite
    // takes all three bare columns from the same shift. The app writes UTC
    // timestamps at fixed precision. The assignment ID breaks creation ties.
    let days = sqlx::query_as::<_, PositionDay>(
        "SELECT a.schedule_date AS date, a.shift_position_id AS position_id,
         max(a.created_at || a.id) AS latest_shift,
         a.position_name_snapshot AS position,
         a.position_display_snapshot AS code,
         a.position_seed_key_snapshot AS seed_key,
         count(*) AS slots, sum(a.open_shift) AS open_slots, sum(a.manually_edited) AS edited
         FROM json_each(?) AS w CROSS JOIN schedule_assignments AS a
         WHERE a.schedule_id=(w.value->>'id')
           AND a.schedule_date BETWEEN (w.value->>'first') AND (w.value->>'last')
         GROUP BY a.schedule_date,a.shift_position_id LIMIT 100001",
    )
    .bind(&windows)
    .fetch_all(&mut *tx)
    .await?;
    if days.len() > 100000 {
        return Err(crate::local_values::input_limit_error(
            "position_days",
            100000,
            days.len(),
        ));
    }
    tx.commit().await?;
    // Send just one label per position, using its latest captured name in
    // this window. The same disambiguation is used on printed schedules.
    let mut latest = BTreeMap::<&str, &PositionDay>::new();
    for day in &days {
        let seen = latest.entry(&day.position_id).or_insert(day);
        if day.date > seen.date {
            *seen = day;
        }
    }
    let labels = position_labels(
        latest.values().map(|day| {
            position_key(
                &day.position_id,
                &day.position,
                day.seed_key.as_deref(),
                day.code.as_deref(),
            )
        }),
        str::to_owned,
    );
    let positions = labels
        .into_iter()
        .map(|((id, original, _), name)| {
            let title =
                crate::positions::position_title(latest[id].seed_key.as_deref(), original, &name);
            (
                id.to_owned(),
                HistoryPosition {
                    title: title.map_or_else(|| name.clone(), str::to_owned),
                    name,
                },
            )
        })
        .collect();
    Ok(CoverageHistory {
        days,
        positions,
        publications,
    })
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublicationRequest {
    schedule_id: String,
    expected_revision: i64,
    expected_date: Option<String>,
    published_on: Option<String>,
}

pub async fn update_publication(
    pool: &SqlitePool,
    request: PublicationRequest,
) -> AppResult<Option<String>> {
    use crate::error::{AppError, ErrorCode};
    let (_guard, mut tx) = crate::schedule_write::SCHEDULE_WRITES.begin(pool).await?;
    let row = crate::schedules::read_schedule(&mut tx, &request.schedule_id).await?;
    crate::metadata::check_revision(&row.id, row.revision, request.expected_revision)?;
    crate::employees::require_not_archived(&row.archived_at)?;
    if row.status != ScheduleStatus::Final {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "Select an active final roster.",
        ));
    }
    let previous = row.published_on;
    if previous != request.expected_date {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "This date changed. Reopen coverage history before editing it.",
        ));
    }
    if let Some(date) = &request.published_on {
        LocalDate::parse(date)?;
        let today: String = sqlx::query_scalar("SELECT date('now','localtime')")
            .fetch_one(&mut *tx)
            .await?;
        if date > &today {
            return Err(AppError::new(
                ErrorCode::InvalidSchedule,
                "Publication cannot be in the future.",
            ));
        }
        if previous.is_some() {
            // Correcting a date does not require copying the roster again.
            sqlx::query("UPDATE published_roster SET published_on=? WHERE schedule_id=?")
                .bind(date)
                .bind(&row.id)
                .execute(&mut *tx)
                .await?;
        } else {
            sqlx::query("DELETE FROM published_roster WHERE schedule_id=?")
                .bind(&row.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO published_roster (schedule_id, published_on, final_revision) VALUES (?, ?, ?)")
                .bind(&row.id)
                .bind(date)
                .bind(row.revision)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query(
            "INSERT INTO roster_publication (schedule_id, published_on) VALUES (?, ?)
            ON CONFLICT(schedule_id) DO UPDATE SET published_on=excluded.published_on",
        )
        .bind(&row.id)
        .bind(date)
        .execute(&mut *tx)
        .await?;
    } else if previous.is_some() {
        // Explicitly retracting a mistaken publication also retracts its
        // comparison. The automatic date reset on reopen leaves it intact.
        sqlx::query("DELETE FROM published_roster WHERE schedule_id=?")
            .bind(&row.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM roster_publication WHERE schedule_id=?")
            .bind(&row.id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(request.published_on)
}
