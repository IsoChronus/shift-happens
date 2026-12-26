//! Coverage-derived schedule storage only (no IPC commands registered here).
//! Schedule generation supplies an eligible slot plan; the manual editor
//! authorizes individual edits and undo/redo replay.
use crate::{
    coverage::{self, DayType},
    employees::{self, ActiveStatus, TimeOfDay},
    error::{AppError, AppResult, ErrorCode},
    generation_snapshot::{ASSIGNMENT_LIMIT, GenerationSettingsSnapshot},
    holidays::{self, CoverageBehavior, HolidaySet},
    local_values::{LocalDate, LocalInterval, SCHEDULE_DAY_LIMIT, input_limit_error},
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, clock_timestamp, next_revision,
        validate_sort_order, verify_metadata,
    },
    positions,
    roster_labels::{CapturedPosition, PositionKey, position_key, position_labels},
    schedule_sources::{ActiveEmployees, json_ids},
    schedules::{self, Schedule},
    shift_templates,
    shift_time::normalize_color,
    text::{
        canonical_notes, normalize_optional_notes, normalize_required_text, trimmed_required_text,
    },
};
use futures_util::TryStreamExt;
use serde::Serialize;
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum AssignmentSource {
    Generated,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, FromRow)]
pub struct AssignmentStructure {
    pub schedule_date: String,
    pub actual_start_datetime: String,
    pub actual_end_datetime: String,
    pub coverage_template_id: String,
    /// None for an extra shift: one a manager put on a day that no coverage
    /// line calls for. It is a single slot with no coverage line snapshots.
    pub coverage_item_id: Option<String>,
    pub shift_position_id: String,
    pub shift_template_id: String,
    pub coverage_template_seed_key_snapshot: Option<String>,
    pub coverage_template_name_snapshot: String,
    pub coverage_day_type_snapshot: DayType,
    pub coverage_item_seed_key_snapshot: Option<String>,
    pub coverage_item_display_snapshot: Option<String>,
    pub coverage_sort_order_snapshot: i64,
    pub coverage_required_count_snapshot: i64,
    pub coverage_slot_index_snapshot: i64,
    pub coverage_start_offset_snapshot: i64,
    pub coverage_end_offset_snapshot: i64,
    pub position_seed_key_snapshot: Option<String>,
    pub position_name_snapshot: String,
    pub position_display_snapshot: Option<String>,
    pub shift_seed_key_snapshot: Option<String>,
    pub shift_name_snapshot: String,
    pub shift_display_snapshot: Option<String>,
    pub shift_start_snapshot: String,
    pub shift_end_snapshot: String,
    pub shift_category_snapshot: TimeOfDay,
    pub shift_color_snapshot: Option<String>,
    pub shift_lunch_minutes_snapshot: i64,
    pub shift_paid_minutes_snapshot: i64,
    pub shift_recovery_snapshot: bool,
    pub shift_night_snapshot: bool,
    pub holiday_id: Option<String>,
    pub holiday_seed_key_snapshot: Option<String>,
    pub holiday_name_snapshot: Option<String>,
    pub holiday_set_snapshot: Option<HolidaySet>,
    pub holiday_coverage_behavior_snapshot: Option<CoverageBehavior>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, FromRow)]
pub struct AssignmentEditable {
    pub assigned_employee_id: Option<String>,
    pub employee_first_name_snapshot: Option<String>,
    pub employee_last_name_snapshot: Option<String>,
    pub employee_display_name_snapshot: Option<String>,
    pub locked: bool,
    pub open_shift: bool,
    pub manually_edited: bool,
    pub assignment_source: AssignmentSource,
    pub notes: Option<String>,
}
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Assignment {
    pub id: String,
    pub schedule_id: String,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub structure: AssignmentStructure,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub editable: AssignmentEditable,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}
#[derive(Debug, Serialize)]
pub struct AssignmentView {
    #[serde(flatten)]
    pub assignment: Assignment,
    pub operational_day_label: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roster_position_label: Option<String>,
}
impl AssignmentView {
    fn new(assignment: Assignment, date: LocalDate) -> Self {
        Self {
            assignment,
            operational_day_label: date.weekday().english_label(),
            roster_position_label: None,
        }
    }

    pub(crate) async fn added_open(
        tx: &mut Transaction<'_, Sqlite>,
        assignment: Assignment,
        date: LocalDate,
    ) -> AppResult<Self> {
        let captured = CapturedPosition::read(tx, &[&assignment.schedule_id]).await?;
        Ok(Self::added(
            assignment,
            date,
            captured.iter().map(CapturedPosition::key),
        ))
    }

    /// Resolve a shared short code against the roster including the new shift.
    pub(crate) fn added<'a>(
        assignment: Assignment,
        date: LocalDate,
        positions: impl Iterator<Item = PositionKey<'a>>,
    ) -> Self {
        let key = assignment.structure.position();
        let roster_position_label = position_labels(positions, str::to_owned)
            .get(&key)
            .filter(|label| label.as_str() != key.2)
            .cloned();
        Self {
            roster_position_label,
            ..Self::new(assignment, date)
        }
    }

    fn position(&self) -> PositionKey<'_> {
        self.assignment.structure.position()
    }
}
fn invalid() -> AppError {
    AppError::new(
        ErrorCode::InvalidAssignment,
        "The assignment's stored slot, interval, or snapshots are invalid; no data was changed.",
    )
}
fn stored_invalid() -> AppError {
    AppError::new(
        ErrorCode::ConfigurationInvalid,
        "A stored assignment has missing or corrupt structural data; it has not been repaired.",
    )
}
pub(crate) fn exact_text(value: &str) -> AppResult<()> {
    if trimmed_required_text(value)? != value {
        return Err(invalid());
    }
    Ok(())
}
fn exact_optional(value: &Option<String>) -> AppResult<()> {
    if let Some(value) = value {
        if value.trim().is_empty() {
            return Err(invalid());
        }
        exact_text(value)?;
    }
    Ok(())
}
impl AssignmentStructure {
    pub(crate) fn position(&self) -> PositionKey<'_> {
        position_key(
            &self.shift_position_id,
            &self.position_name_snapshot,
            self.position_seed_key_snapshot.as_deref(),
            self.position_display_snapshot.as_deref(),
        )
    }

    fn verified_times(&self, schedule: &Schedule) -> AppResult<(LocalDate, LocalInterval)> {
        let date = LocalDate::parse(&self.schedule_date)?;
        // The schedule read (or generation) already validated both bounds.
        // Canonical YYYY-MM-DD dates sort in calendar order.
        if self.schedule_date < schedule.start_date
            || self.schedule_date > schedule.end_date
            || !(1..=100).contains(&self.coverage_required_count_snapshot)
            || !(1..=self.coverage_required_count_snapshot)
                .contains(&self.coverage_slot_index_snapshot)
            || (self.coverage_item_id.is_none()
                && (self.coverage_required_count_snapshot != 1
                    || self.coverage_slot_index_snapshot != 1
                    || self.coverage_item_seed_key_snapshot.is_some()
                    || self.coverage_item_display_snapshot.is_some()))
        {
            return Err(invalid());
        }
        for value in [
            &self.coverage_template_id,
            &self.shift_position_id,
            &self.shift_template_id,
            &self.coverage_template_name_snapshot,
            &self.position_name_snapshot,
            &self.shift_name_snapshot,
        ] {
            exact_text(value)?;
        }
        for value in [
            &self.coverage_item_id,
            &self.coverage_template_seed_key_snapshot,
            &self.coverage_item_seed_key_snapshot,
            &self.coverage_item_display_snapshot,
            &self.position_seed_key_snapshot,
            &self.position_display_snapshot,
            &self.shift_seed_key_snapshot,
            &self.shift_display_snapshot,
            &self.holiday_seed_key_snapshot,
            &self.holiday_name_snapshot,
        ] {
            exact_optional(value)?;
        }
        validate_sort_order(self.coverage_sort_order_snapshot)?;
        if normalize_color(self.shift_color_snapshot.clone())? != self.shift_color_snapshot {
            return Err(invalid());
        }
        let (interval, calculated) = coverage::shift_interval(
            date,
            &self.shift_start_snapshot,
            &self.shift_end_snapshot,
            self.coverage_start_offset_snapshot,
            self.coverage_end_offset_snapshot,
        )?;
        if LocalInterval::parse(&self.actual_start_datetime, &self.actual_end_datetime)
            .map_err(|_| invalid())?
            != interval
            || calculated.unpaid_lunch_minutes != self.shift_lunch_minutes_snapshot
            || calculated.paid_minutes != self.shift_paid_minutes_snapshot
        {
            return Err(invalid());
        }
        match &self.holiday_id {
            None if self.holiday_seed_key_snapshot.is_none()
                && self.holiday_name_snapshot.is_none()
                && self.holiday_set_snapshot.is_none()
                && self.holiday_coverage_behavior_snapshot.is_none() => {}
            Some(id)
                if self.holiday_name_snapshot.is_some()
                    && self.holiday_set_snapshot.is_some()
                    && self.holiday_coverage_behavior_snapshot.is_some() =>
            {
                exact_text(id)?;
            }
            _ => return Err(invalid()),
        }
        let custom = self.holiday_coverage_behavior_snapshot == Some(CoverageBehavior::Custom);
        if (custom && self.coverage_day_type_snapshot != DayType::HolidayCustom)
            || (!custom && self.coverage_day_type_snapshot.as_str() != date.weekday().as_str())
        {
            return Err(invalid());
        }
        Ok((date, interval))
    }
}
impl AssignmentEditable {
    /// The ID, captured names and open flag always change together.
    pub(crate) fn set_employee(&mut self, employee: Option<GeneratedEmployee>) {
        self.open_shift = employee.is_none();
        if let Some(employee) = employee {
            self.assigned_employee_id = Some(employee.id);
            self.employee_first_name_snapshot = Some(employee.first_name);
            self.employee_last_name_snapshot = Some(employee.last_name);
            self.employee_display_name_snapshot = Some(employee.display_name);
        } else {
            self.assigned_employee_id = None;
            self.employee_first_name_snapshot = None;
            self.employee_last_name_snapshot = None;
            self.employee_display_name_snapshot = None;
        }
    }

    fn verify(&self) -> AppResult<()> {
        let names = [
            &self.employee_first_name_snapshot,
            &self.employee_last_name_snapshot,
            &self.employee_display_name_snapshot,
        ];
        if self.open_shift {
            if self.assigned_employee_id.is_some() || names.iter().any(|n| n.is_some()) {
                return Err(invalid());
            }
        } else {
            exact_text(self.assigned_employee_id.as_deref().ok_or_else(invalid)?)?;
            for name in names {
                exact_text(name.as_deref().ok_or_else(invalid)?)?;
            }
        }
        if !canonical_notes(self.notes.as_deref())? {
            return Err(invalid());
        }
        Ok(())
    }
}
pub fn verify_assignment(row: &Assignment, schedule: &Schedule) -> AppResult<()> {
    verified_assignment_times(row, schedule).map(|_| ())
}
fn verified_assignment_times(
    row: &Assignment,
    schedule: &Schedule,
) -> AppResult<(LocalDate, LocalInterval)> {
    exact_text(&row.id)?;
    if row.schedule_id != schedule.id {
        return Err(invalid());
    }
    let times = row.structure.verified_times(schedule)?;
    row.editable.verify()?;
    verify_metadata(&row.created_at, &row.updated_at, &None, row.revision)?;
    Ok(times)
}
// Only source identities are retained. Names, clocks and relationships come
// from each slot's immutable snapshots, even after a source is archived.
pub(crate) async fn verify_retained_links(
    tx: &mut Transaction<'_, Sqlite>,
    rows: &[Assignment],
) -> AppResult<()> {
    let missing: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM json_each(?) j LEFT JOIN coverage_templates t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN coverage_template_items t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN shift_positions t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN shift_templates t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN holidays t ON t.id=j.value WHERE t.id IS NULL
            UNION ALL
            SELECT 1 FROM json_each(?) j LEFT JOIN employees t ON t.id=j.value WHERE t.id IS NULL
        )",
    )
    .bind(json_ids(rows.iter().map(|r| r.structure.coverage_template_id.as_str()))?)
    .bind(json_ids(rows.iter().filter_map(|r| r.structure.coverage_item_id.as_deref()))?)
    .bind(json_ids(rows.iter().map(|r| r.structure.shift_position_id.as_str()))?)
    .bind(json_ids(rows.iter().map(|r| r.structure.shift_template_id.as_str()))?)
    .bind(json_ids(rows.iter().filter_map(|r| r.structure.holiday_id.as_deref()))?)
    .bind(json_ids(rows.iter().filter_map(|r| r.editable.assigned_employee_id.as_deref()))?)
    .fetch_one(&mut **tx)
    .await?;
    if missing {
        return Err(AppError::new(
            ErrorCode::InvalidAssignment,
            "An assignment's retained source is missing.",
        ));
    }
    Ok(())
}
pub async fn read_assignment(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    id: &str,
) -> AppResult<Assignment> {
    exact_text(id)?;
    let row = sqlx::query_as::<_, Assignment>(
        "SELECT * FROM schedule_assignments WHERE schedule_id=? AND id=?",
    )
    .bind(&schedule.id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| {
        AppError::new(
            ErrorCode::NotFound,
            "The schedule assignment could not be found.",
        )
    })?;
    verify_assignment(&row, schedule).map_err(|_| stored_invalid())?;
    verify_retained_links(tx, std::slice::from_ref(&row))
        .await
        .map_err(|_| stored_invalid())?;
    Ok(row)
}
/// These shifts of one schedule, in the order asked for.
pub(crate) async fn read_assignments(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    ids: &[&str],
) -> AppResult<Vec<Assignment>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query_as::<_, Assignment>(
        "SELECT a.* FROM json_each(?) ids CROSS JOIN schedule_assignments a
         WHERE a.id = ids.value AND a.schedule_id = ?",
    )
    .bind(json_ids(ids.iter().copied())?)
    .bind(&schedule.id)
    .fetch_all(&mut **tx)
    .await?;
    let mut rows: std::collections::BTreeMap<_, _> =
        rows.into_iter().map(|row| (row.id.clone(), row)).collect();
    ids.iter()
        .map(|id| {
            let row = rows.remove(*id).ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotFound,
                    "The schedule assignment could not be found.",
                )
            })?;
            verify_assignment(&row, schedule).map_err(|_| stored_invalid())?;
            Ok(row)
        })
        .collect()
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AssignmentListRequest {
    id: String,
    carry_in_date: Option<String>,
    employee_id: Option<String>,
    /// Inclusive operational dates for a partial board.
    date_range: Option<[String; 2]>,
    /// Disjoint operational dates from the same schedule.
    dates: Option<Vec<String>>,
    expected_revision: Option<i64>,
}

pub async fn list_assignments(
    pool: &SqlitePool,
    request: AssignmentListRequest,
) -> AppResult<Vec<AssignmentView>> {
    let mut tx = pool.begin().await?;
    let schedule = schedules::read_schedule(&mut tx, &request.id).await?;
    if let Some(expected) = request.expected_revision {
        check_revision(&schedule.id, schedule.revision, expected)?;
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
            .bind(&schedule.id)
            .fetch_one(&mut *tx)
            .await?;
    if count > ASSIGNMENT_LIMIT as i64 {
        return Err(input_limit_error(
            "assignments",
            ASSIGNMENT_LIMIT,
            count as usize,
        ));
    }
    // Only the full board has a known result size. Stream each assignment
    // into its view without retaining a second roster-sized allocation.
    let by_employee = request.employee_id.is_some();
    let partial = by_employee
        || request.carry_in_date.is_some()
        || request.date_range.is_some()
        || request.dates.is_some();
    let mut views = if partial {
        Vec::new()
    } else {
        Vec::with_capacity(count as usize)
    };
    let mut query =
        sqlx::QueryBuilder::<Sqlite>::new("SELECT * FROM schedule_assignments WHERE schedule_id=");
    query.push_bind(&schedule.id);
    match (
        request.employee_id,
        request.carry_in_date,
        request.date_range,
        request.dates,
    ) {
        (Some(employee), None, None, None) => {
            exact_text(&employee)?;
            query
                .push(" AND assigned_employee_id=")
                .push_bind(employee)
                .push(
                    " AND open_shift=0 ORDER BY actual_start_datetime, schedule_date,
                  coverage_sort_order_snapshot, coverage_slot_index_snapshot, id",
                );
        }
        (None, Some(date), None, None) => {
            // Include unfilled positions and shifts starting after midnight,
            // excluding exact midnight ends.
            if LocalDate::parse(&date)?.subtract_days(1)?.format() != schedule.end_date
                || schedule.status != schedules::ScheduleStatus::Final
                || schedule.archived_at.is_some()
            {
                return Err(AppError::new(
                    ErrorCode::StaleRevision,
                    "Choose an adjacent final schedule.",
                ));
            }
            query
                .push(" AND schedule_date=")
                .push_bind(&schedule.end_date)
                .push(" AND actual_end_datetime>")
                .push_bind(format!("{date}T00:00:00"));
        }
        (None, None, Some([first, last]), None) => {
            if LocalDate::parse(&first)? > LocalDate::parse(&last)? {
                return Err(invalid());
            }
            query
                .push(" AND schedule_date BETWEEN ")
                .push_bind(first)
                .push(" AND ")
                .push_bind(last);
        }
        (None, None, None, Some(dates)) => {
            if dates.len() > SCHEDULE_DAY_LIMIT {
                return Err(input_limit_error(
                    "schedule_days",
                    SCHEDULE_DAY_LIMIT,
                    dates.len(),
                ));
            }
            for date in &dates {
                LocalDate::parse(date)?;
            }
            query
                .push(" AND schedule_date IN (SELECT value FROM json_each(")
                .push_bind(json_ids(dates.iter().map(String::as_str))?)
                .push("))");
        }
        (None, None, None, None) => {}
        _ => return Err(invalid()),
    }
    if !by_employee {
        query.push(" ORDER BY schedule_date,coverage_sort_order_snapshot,coverage_slot_index_snapshot,actual_start_datetime,id");
    }
    let mut rows = query.build_query_as::<Assignment>().fetch(&mut *tx);
    while let Some(row) = rows.try_next().await? {
        let (date, _) = verified_assignment_times(&row, &schedule).map_err(|_| stored_invalid())?;
        views.push(AssignmentView::new(row, date));
    }
    drop(rows);
    // Even one person's shift needs the same code as on the full roster.
    // Read only distinct position snapshots when some shifts weren't returned.
    let captured = if !views.is_empty() && views.len() < count as usize {
        CapturedPosition::read(&mut tx, &[&schedule.id]).await?
    } else {
        Vec::new()
    };
    tx.rollback().await?;
    label_positions(&mut views, &captured);
    Ok(views)
}

fn label_positions(views: &mut [AssignmentView], captured: &[CapturedPosition]) {
    let mut labels = position_labels(
        views
            .iter()
            .map(AssignmentView::position)
            .chain(captured.iter().map(CapturedPosition::key)),
        str::to_owned,
    );
    labels.retain(|(_, _, code), name| *code != name.as_str());
    if !labels.is_empty() {
        let changes: Vec<_> = views
            .iter()
            .enumerate()
            .filter_map(|(index, view)| {
                labels
                    .get(&view.position())
                    .map(|name| (index, name.clone()))
            })
            .collect();
        for (index, label) in changes {
            views[index].roster_position_label = Some(label);
        }
    }
}

/// Mutable facts needed alongside an immutable slot during replacement review.
pub(crate) struct ReviewAssignment {
    pub id: String,
    pub assigned_employee_id: Option<String>,
    pub locked: bool,
    pub manual: bool,
}

/// Cannot be constructed from IPC or a raw snapshot. Sources are loaded and
/// validated in the caller's consistent transaction before a slot is trusted.
#[derive(Clone)]
pub struct ValidatedCoverageSlot {
    structure: AssignmentStructure,
    coverage_revision: i64,
}
impl ValidatedCoverageSlot {
    /// Retained structural snapshots are authoritative after generation. Current
    /// source activity, clocks and labels cannot rewrite an existing slot.
    pub(crate) fn from_assignment(
        row: Assignment,
        schedule: &Schedule,
    ) -> AppResult<(Self, LocalDate, LocalInterval, ReviewAssignment)> {
        let (date, interval) = verified_assignment_times(&row, schedule)?;
        Ok((
            Self {
                structure: row.structure,
                coverage_revision: 0,
            },
            date,
            interval,
            ReviewAssignment {
                id: row.id,
                assigned_employee_id: row.editable.assigned_employee_id,
                locked: row.editable.locked,
                manual: row.editable.assignment_source == AssignmentSource::Manual,
            },
        ))
    }
    /// Validate one dated coverage line. Its headcount shares all structural
    /// facts except the one-based slot index.
    pub(crate) fn from_sources(
        operational_date: LocalDate,
        item: &coverage::CoverageItem,
        coverage: &coverage::CoverageTemplate,
        position: &positions::Position,
        shift: &shift_templates::ShiftTemplate,
        holiday: Option<&holidays::Holiday>,
    ) -> AppResult<(Self, LocalInterval)> {
        coverage::verify_item(item)?;
        coverage::verify_template(coverage)?;
        positions::verify_position(position)?;
        shift_templates::verify_template(shift)?;
        for (active, archived) in [
            (item.data.active_status, &item.archived_at),
            (coverage.data.active_status, &coverage.archived_at),
            (position.data.active_status, &position.archived_at),
            (shift.data.active_status, &shift.archived_at),
        ] {
            if active != ActiveStatus::Active || archived.is_some() {
                return Err(invalid());
            }
        }
        if item.data.coverage_template_id != coverage.id
            || item.data.shift_position_id != position.id
            || item.data.shift_template_id != shift.id
        {
            return Err(invalid());
        }
        if let Some(h) = holiday {
            holidays::verify_holiday(h)?;
        }
        let custom = holiday.is_some_and(|h| h.data.coverage_behavior == CoverageBehavior::Custom);
        if (custom && coverage.data.day_type != DayType::HolidayCustom)
            || (!custom
                && (coverage.data.day_type.as_str() != operational_date.weekday().as_str()
                    || !coverage.is_default))
        {
            return Err(invalid());
        }
        if let Some(h) = holiday
            && (h.archived_at.is_some()
                || h.data.active_status != ActiveStatus::Active
                || holidays::resolve_date(&h.data, operational_date.year())?
                    != Some(operational_date)
                || (h.data.coverage_behavior == CoverageBehavior::Custom
                    && h.data.custom_coverage_template_id.as_deref() != Some(&coverage.id)))
        {
            return Err(invalid());
        }
        let (interval, _) = coverage::shift_interval(
            operational_date,
            &shift.data.start_time,
            &shift.data.end_time,
            item.data.actual_start_day_offset,
            item.data.actual_end_day_offset,
        )?;
        let structure = AssignmentStructure {
            schedule_date: operational_date.format(),
            actual_start_datetime: interval.start().format(),
            actual_end_datetime: interval.end().format(),
            coverage_template_id: coverage.id.clone(),
            coverage_item_id: Some(item.id.clone()),
            shift_position_id: position.id.clone(),
            shift_template_id: shift.id.clone(),
            coverage_template_seed_key_snapshot: coverage.seed_key.clone(),
            coverage_template_name_snapshot: coverage.data.name.clone(),
            coverage_day_type_snapshot: coverage.data.day_type,
            coverage_item_seed_key_snapshot: item.seed_key.clone(),
            coverage_item_display_snapshot: item.data.display_label.clone(),
            coverage_sort_order_snapshot: item.data.sort_order,
            coverage_required_count_snapshot: item.data.required_count,
            coverage_slot_index_snapshot: 1,
            coverage_start_offset_snapshot: item.data.actual_start_day_offset,
            coverage_end_offset_snapshot: item.data.actual_end_day_offset,
            position_seed_key_snapshot: position.seed_key.clone(),
            position_name_snapshot: position.data.name.clone(),
            position_display_snapshot: position.data.display_label.clone(),
            shift_seed_key_snapshot: shift.seed_key.clone(),
            shift_name_snapshot: shift.data.name.clone(),
            shift_display_snapshot: shift.data.display_label.clone(),
            shift_start_snapshot: shift.data.start_time.clone(),
            shift_end_snapshot: shift.data.end_time.clone(),
            shift_category_snapshot: shift.data.time_of_day,
            shift_color_snapshot: shift.data.color_hex.clone(),
            shift_lunch_minutes_snapshot: shift.unpaid_lunch_minutes,
            shift_paid_minutes_snapshot: shift.paid_minutes,
            shift_recovery_snapshot: shift.data.requires_recovery_after_shift,
            shift_night_snapshot: shift.data.is_night_shift,
            holiday_id: holiday.as_ref().map(|h| h.id.clone()),
            holiday_seed_key_snapshot: holiday.as_ref().and_then(|h| h.seed_key.clone()),
            holiday_name_snapshot: holiday.as_ref().map(|h| h.data.name.clone()),
            holiday_set_snapshot: holiday.as_ref().map(|h| h.data.holiday_set),
            holiday_coverage_behavior_snapshot: holiday.as_ref().map(|h| h.data.coverage_behavior),
        };
        Ok((
            Self {
                structure,
                coverage_revision: coverage.revision,
            },
            interval,
        ))
    }
    /// Repeat a checked, nonholiday line of this preflight's weekday plan.
    /// Each date still needs a valid interval, including any overnight offset.
    pub(crate) fn repeat_on(
        &self,
        date: LocalDate,
        coverage: &coverage::CoverageTemplate,
    ) -> AppResult<(Self, LocalInterval)> {
        let s = &self.structure;
        if self.coverage_revision == 0
            || self.coverage_revision != coverage.revision
            || s.coverage_template_id != coverage.id
            || !coverage.is_default
            || s.coverage_day_type_snapshot.as_str() != date.weekday().as_str()
            || s.coverage_item_id.is_none()
            || s.coverage_slot_index_snapshot != 1
            || s.holiday_id.is_some()
        {
            return Err(invalid());
        }
        let (interval, _) = coverage::shift_interval(
            date,
            &s.shift_start_snapshot,
            &s.shift_end_snapshot,
            s.coverage_start_offset_snapshot,
            s.coverage_end_offset_snapshot,
        )?;
        let mut line = self.clone();
        line.structure.schedule_date = date.format();
        line.structure.actual_start_datetime = interval.start().format();
        line.structure.actual_end_datetime = interval.end().format();
        Ok((line, interval))
    }
    pub(crate) fn next_slot(&self) -> Option<Self> {
        let s = &self.structure;
        (s.coverage_slot_index_snapshot < s.coverage_required_count_snapshot).then(|| {
            let mut structure = s.clone();
            structure.coverage_slot_index_snapshot += 1;
            Self {
                structure,
                coverage_revision: self.coverage_revision,
            }
        })
    }
    /// An extra shift on the same day as `base`, a slot of that day's
    /// coverage. It keeps the day's coverage and holiday facts and takes its
    /// position and clocks from current active sources. A start offset of 1
    /// puts the whole shift on the next day. With 0, an end at or before the
    /// start finishes the next morning.
    pub(crate) fn extra(
        base: &Self,
        position: &positions::Position,
        shift: &shift_templates::ShiftTemplate,
        start_offset: i64,
    ) -> AppResult<(Self, LocalInterval)> {
        positions::verify_position(position)?;
        shift_templates::verify_template(shift)?;
        if [
            (position.data.active_status, &position.archived_at),
            (shift.data.active_status, &shift.archived_at),
        ]
        .iter()
        .any(|(active, archived)| *active != ActiveStatus::Active || archived.is_some())
        {
            return Err(invalid());
        }
        let b = &base.structure;
        let date = LocalDate::parse(&b.schedule_date)?;
        let (start, end) = (&shift.data.start_time, &shift.data.end_time);
        let timed =
            |end_offset| coverage::shift_interval(date, start, end, start_offset, end_offset);
        let (end_offset, (interval, _)) = match timed(start_offset) {
            Ok(found) => (start_offset, found),
            Err(_) => (1, timed(1)?),
        };
        let structure = AssignmentStructure {
            schedule_date: b.schedule_date.clone(),
            actual_start_datetime: interval.start().format(),
            actual_end_datetime: interval.end().format(),
            coverage_template_id: b.coverage_template_id.clone(),
            coverage_item_id: None,
            shift_position_id: position.id.clone(),
            shift_template_id: shift.id.clone(),
            coverage_template_seed_key_snapshot: b.coverage_template_seed_key_snapshot.clone(),
            coverage_template_name_snapshot: b.coverage_template_name_snapshot.clone(),
            coverage_day_type_snapshot: b.coverage_day_type_snapshot,
            coverage_item_seed_key_snapshot: None,
            coverage_item_display_snapshot: None,
            coverage_sort_order_snapshot: EXTRA_SORT_ORDER,
            coverage_required_count_snapshot: 1,
            coverage_slot_index_snapshot: 1,
            coverage_start_offset_snapshot: start_offset,
            coverage_end_offset_snapshot: end_offset,
            position_seed_key_snapshot: position.seed_key.clone(),
            position_name_snapshot: position.data.name.clone(),
            position_display_snapshot: position.data.display_label.clone(),
            shift_seed_key_snapshot: shift.seed_key.clone(),
            shift_name_snapshot: shift.data.name.clone(),
            shift_display_snapshot: shift.data.display_label.clone(),
            shift_start_snapshot: shift.data.start_time.clone(),
            shift_end_snapshot: shift.data.end_time.clone(),
            shift_category_snapshot: shift.data.time_of_day,
            shift_color_snapshot: shift.data.color_hex.clone(),
            shift_lunch_minutes_snapshot: shift.unpaid_lunch_minutes,
            shift_paid_minutes_snapshot: shift.paid_minutes,
            shift_recovery_snapshot: shift.data.requires_recovery_after_shift,
            shift_night_snapshot: shift.data.is_night_shift,
            holiday_id: b.holiday_id.clone(),
            holiday_seed_key_snapshot: b.holiday_seed_key_snapshot.clone(),
            holiday_name_snapshot: b.holiday_name_snapshot.clone(),
            holiday_set_snapshot: b.holiday_set_snapshot,
            holiday_coverage_behavior_snapshot: b.holiday_coverage_behavior_snapshot,
        };
        Ok((
            Self {
                structure,
                coverage_revision: base.coverage_revision,
            },
            interval,
        ))
    }
    pub fn structure(&self) -> &AssignmentStructure {
        &self.structure
    }
}
/// Extra shifts list after every coverage line of their day.
pub const EXTRA_SORT_ORDER: i64 = 1_000_000;
pub struct GeneratedEmployee {
    id: String,
    first_name: String,
    last_name: String,
    display_name: String,
}
impl GeneratedEmployee {
    pub(crate) fn from_active(employees: &ActiveEmployees, index: usize) -> AppResult<Self> {
        let employee = employees.get(index).ok_or_else(invalid)?;
        if employee.data.active_status != ActiveStatus::Active || employee.archived_at.is_some() {
            return Err(invalid());
        }
        Ok(Self {
            id: employee.id.clone(),
            first_name: employee.data.first_name.clone(),
            last_name: employee.data.last_name.clone(),
            display_name: employee.data.display_name.clone(),
        })
    }
}
pub(crate) enum EmployeeTarget {
    Open,
    Assign(String),
}
pub(crate) enum EditableTarget {
    Employee(EmployeeTarget),
    Note(Option<String>),
    Lock(bool),
}
impl EditableTarget {
    /// Analysis and persistence must agree on no-ops, even for a locked row.
    pub(crate) fn changes(&self, current: &AssignmentEditable) -> AppResult<bool> {
        let changed = match self {
            Self::Employee(EmployeeTarget::Open) => !current.open_shift,
            Self::Employee(EmployeeTarget::Assign(id)) => {
                current.assigned_employee_id.as_ref() != Some(id)
            }
            Self::Note(notes) => current.notes != *notes,
            Self::Lock(locked) => current.locked != *locked,
        };
        if changed && current.locked && !matches!(self, Self::Lock(false)) {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock this assignment before changing it.",
            ));
        }
        Ok(changed)
    }
}
/// Private backend-captured state, bound to the row from which history was read.
/// Later history authorization owns whether this capture may be replayed.
#[derive(Clone)]
pub(crate) struct EditableAssignmentState {
    schedule_id: String,
    assignment_id: String,
    state: AssignmentEditable,
    /// Only this side of a history entry lost its person. The other side
    /// might already have been open by choice.
    pub(crate) left_open: bool,
}
impl EditableAssignmentState {
    pub(crate) fn capture(row: &Assignment) -> Self {
        Self {
            schedule_id: row.schedule_id.clone(),
            assignment_id: row.id.clone(),
            state: row.editable.clone(),
            left_open: false,
        }
    }
    pub(crate) fn state(&self) -> &AssignmentEditable {
        &self.state
    }
    /// The same shift without its person.
    pub(crate) fn open(&mut self) {
        self.left_open = true;
        let row = &mut self.state;
        row.set_employee(None);
        row.manually_edited = true;
        row.assignment_source = AssignmentSource::Manual;
    }
}
impl Assignment {
    /// Give the shift to the person a rebuild chose. Its note stays with the
    /// shift, as it does when a manager reassigns it.
    pub(crate) fn rebuild_for(&mut self, employee: GeneratedEmployee) -> AppResult<()> {
        if self.editable.locked {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock this assignment before changing it.",
            ));
        }
        let row = &mut self.editable;
        row.set_employee(Some(employee));
        row.assignment_source = AssignmentSource::Generated;
        row.manually_edited = row.notes.is_some();
        Ok(())
    }
    /// Put back exactly what history captured for this shift.
    pub(crate) fn restore(&mut self, captured: &EditableAssignmentState) -> AppResult<()> {
        if captured.schedule_id != self.schedule_id || captured.assignment_id != self.id {
            return Err(invalid());
        }
        self.editable = captured.state.clone();
        Ok(())
    }
}
async fn employee_state(
    tx: &mut Transaction<'_, Sqlite>,
    target: EmployeeTarget,
    state: &mut AssignmentEditable,
) -> AppResult<()> {
    match target {
        EmployeeTarget::Open => state.set_employee(None),
        EmployeeTarget::Assign(id) => {
            let employee = employees::read_employee(tx, &id).await?;
            if employee.archived_at.is_some() || employee.data.active_status != ActiveStatus::Active
            {
                return Err(AppError::new(
                    ErrorCode::InvalidEmployee,
                    "Choose an active, non-archived employee.",
                ));
            }
            state.set_employee(Some(GeneratedEmployee {
                id: employee.id,
                first_name: employee.data.first_name,
                last_name: employee.data.last_name,
                display_name: employee.data.display_name,
            }));
        }
    }
    Ok(())
}
impl Assignment {
    /// The caller read and checked the row in this write transaction. Keep
    /// the original for history and apply the approved action to a copy.
    pub(crate) async fn edited(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        target: EditableTarget,
    ) -> AppResult<Self> {
        let mut row = self.clone();
        if !target.changes(&row.editable)? {
            return Ok(row);
        }
        match target {
            EditableTarget::Employee(employee) => {
                employee_state(tx, employee, &mut row.editable).await?;
                row.editable.assignment_source = AssignmentSource::Manual;
            }
            EditableTarget::Note(notes) => row.editable.notes = notes,
            EditableTarget::Lock(locked) => row.editable.locked = locked,
        }
        row.editable.manually_edited = true;
        Ok(row)
    }

    pub(crate) fn replayed(
        &self,
        captured: &EditableAssignmentState,
        lock_transition: bool,
    ) -> AppResult<Self> {
        if self.editable.locked && !lock_transition {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock this assignment before replaying this action.",
            ));
        }
        if lock_transition
            && (self.editable.assigned_employee_id != captured.state.assigned_employee_id
                || self.editable.open_shift != captured.state.open_shift
                || self.editable.notes != captured.state.notes)
        {
            return Err(invalid());
        }
        let mut row = self.clone();
        row.restore(captured)?;
        Ok(row)
    }
}
// One transaction, timestamp and schedule revision for a single edit, a swap or
// a rebuild.
pub(crate) async fn write_rows(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    rows: &mut [Assignment],
) -> AppResult<()> {
    write_changes(tx, clock, schedule, rows, false).await
}

/// Lock edits and their replays change neither staffing nor notes.
/// The edit or replay read verified the retained links in this transaction.
pub(crate) async fn write_locks(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    rows: &mut [Assignment],
) -> AppResult<()> {
    write_changes(tx, clock, schedule, rows, true).await
}

async fn write_changes(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    rows: &mut [Assignment],
    locks_only: bool,
) -> AppResult<()> {
    schedules::require_draft(schedule)?;
    if !locks_only {
        verify_retained_links(tx, rows).await?;
    }
    let previous_schedule = schedule.revision;
    advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
    let mut filled = Vec::new();
    for row in rows.iter_mut() {
        if row.schedule_id != schedule.id {
            return Err(invalid());
        }
        row.editable.verify()?;
        row.revision = next_revision(row.revision)?;
        row.updated_at.clone_from(&schedule.updated_at);
        if !locks_only && !row.editable.open_shift {
            filled.push(crate::validation::open_shift_finding(row)?);
        }
    }

    // Four or eleven binds per row and two per batch, within 999 variables.
    // Each assignment must still have the revision just advanced above.
    let batch_size = if locks_only { 240 } else { 90 };
    for batch in rows.chunks(batch_size) {
        let mut query = sqlx::QueryBuilder::<Sqlite>::new("WITH edits(id,rev,is_locked,manual");
        if !locks_only {
            query.push(",employee,first_name,last_name,display_name,is_open,source,note");
        }
        query.push(") AS (");
        query.push_values(batch, |mut binds, row| {
            let edit = &row.editable;
            binds
                .push_bind(&row.id)
                .push_bind(row.revision)
                .push_bind(edit.locked)
                .push_bind(edit.manually_edited);
            if !locks_only {
                binds
                    .push_bind(&edit.assigned_employee_id)
                    .push_bind(&edit.employee_first_name_snapshot)
                    .push_bind(&edit.employee_last_name_snapshot)
                    .push_bind(&edit.employee_display_name_snapshot)
                    .push_bind(edit.open_shift)
                    .push_bind(edit.assignment_source)
                    .push_bind(&edit.notes);
            }
        });
        query
            .push(
                ") UPDATE schedule_assignments AS a SET revision=e.rev,
             locked=e.is_locked,manually_edited=e.manual,updated_at=",
            )
            .push_bind(&schedule.updated_at);
        if !locks_only {
            query.push(",assigned_employee_id=e.employee,employee_first_name_snapshot=e.first_name,
                 employee_last_name_snapshot=e.last_name,employee_display_name_snapshot=e.display_name,
                 open_shift=e.is_open,assignment_source=e.source,notes=e.note");
        }
        query
            .push(" FROM edits AS e WHERE a.id=e.id AND a.revision=e.rev-1 AND a.schedule_id=")
            .push_bind(&schedule.id);
        let result = query
            .build()
            .persistent(batch.len() == batch_size || batch.len() <= 2)
            .execute(&mut **tx)
            .await?;
        if result.rows_affected() != batch.len() as u64 {
            return Err(AppError::new(
                ErrorCode::StaleRevision,
                "Reload the assignment before editing.",
            ));
        }
    }
    crate::accepted_findings::delete_ids(tx, &schedule.id, &filled).await?;
    touch_schedule(tx, schedule, previous_schedule).await
}
// Store the schedule's advanced revision, only if no other write moved it.
async fn touch_schedule(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    previous_revision: i64,
) -> AppResult<()> {
    let result = sqlx::query(
        "UPDATE schedules SET updated_at=?,revision=?
         WHERE id=? AND revision=? AND status='draft' AND archived_at IS NULL",
    )
    .bind(&schedule.updated_at)
    .bind(schedule.revision)
    .bind(&schedule.id)
    .bind(previous_revision)
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the schedule before editing.",
        ));
    }
    Ok(())
}
/// Add one open extra shift to a draft whose revision the caller checked,
/// inside the caller's coordinator and transaction.
pub(crate) async fn insert_extra(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    id: String,
    slot: ValidatedCoverageSlot,
) -> AppResult<Assignment> {
    if slot.structure.coverage_item_id.is_some() {
        return Err(invalid());
    }
    let previous = schedule.revision;
    advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
    let row = Assignment {
        id,
        schedule_id: schedule.id.clone(),
        structure: slot.structure,
        editable: AssignmentEditable {
            assigned_employee_id: None,
            employee_first_name_snapshot: None,
            employee_last_name_snapshot: None,
            employee_display_name_snapshot: None,
            locked: false,
            open_shift: true,
            manually_edited: true,
            assignment_source: AssignmentSource::Manual,
            notes: None,
        },
        created_at: schedule.updated_at.clone(),
        updated_at: schedule.updated_at.clone(),
        revision: 1,
    };
    verify_assignment(&row, schedule)?;
    insert_assignments(tx, std::slice::from_ref(&row)).await?;
    touch_schedule(tx, schedule, previous).await?;
    Ok(row)
}
/// Check eligibility for removal before reviewing the holder's hours.
pub(crate) fn require_removable_extra(row: &Assignment) -> AppResult<()> {
    if row.structure.coverage_item_id.is_some() {
        return Err(AppError::new(
            ErrorCode::InvalidAssignment,
            "Only an added shift can be removed.",
        ));
    }
    if row.editable.locked {
        return Err(AppError::new(
            ErrorCode::AssignmentLocked,
            "Unlock this shift before removing it.",
        ));
    }
    Ok(())
}

/// Remove one unlocked extra from a draft whose revision the caller checked.
pub(crate) async fn delete_extra(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    schedule: &mut Schedule,
    row: &Assignment,
) -> AppResult<()> {
    // The captured position is immutable. Copy it only for removed extras,
    // within this transaction, including those on a pre-upgrade final.
    // Preserve the full display name here since the baseline has no seed key.
    if schedule.finalized_once {
        let (id, name, code) = row.structure.position();
        for table in ["published_slots", "reopened_roster"] {
            sqlx::QueryBuilder::<Sqlite>::new("UPDATE ")
                .push(table)
                .push(
                    " SET removed_position_id=?,removed_position_name=?,position=?
                        WHERE schedule_id=? AND assignment_id=?",
                )
                .build()
                .bind(id)
                .bind(name)
                .bind(code)
                .bind(&schedule.id)
                .bind(&row.id)
                .execute(&mut **tx)
                .await?;
        }
    }
    let previous = schedule.revision;
    advance_source_metadata(&mut schedule.revision, &mut schedule.updated_at, clock)?;
    let result = sqlx::query(
        "DELETE FROM schedule_assignments
         WHERE id=? AND schedule_id=? AND revision=? AND coverage_item_id IS NULL",
    )
    .bind(&row.id)
    .bind(&schedule.id)
    .bind(row.revision)
    .execute(&mut **tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the assignment before editing.",
        ));
    }
    // A removed opening cannot recur. Retire its decision and note just as
    // write_rows does when someone takes the shift.
    if row.editable.open_shift {
        let finding = crate::validation::open_shift_finding(row)?;
        crate::accepted_findings::delete_ids(tx, &schedule.id, &[finding]).await?;
    }
    touch_schedule(tx, schedule, previous).await
}

pub(crate) struct PairWriteContext<'a> {
    pub schedule_id: &'a str,
    pub first_assignment_id: &'a str,
    pub second_assignment_id: &'a str,
    pub expected_schedule_revision: i64,
    pub expected_first_revision: i64,
    pub expected_second_revision: i64,
}

pub(crate) async fn editable_pair(
    tx: &mut Transaction<'_, Sqlite>,
    ctx: PairWriteContext<'_>,
) -> AppResult<(Schedule, Assignment, Assignment)> {
    if ctx.first_assignment_id == ctx.second_assignment_id {
        return Err(invalid());
    }
    let schedule = schedules::read_schedule(tx, ctx.schedule_id).await?;
    check_revision(
        &schedule.id,
        schedule.revision,
        ctx.expected_schedule_revision,
    )?;
    schedules::require_draft(&schedule)?;
    let first = read_assignment(tx, &schedule, ctx.first_assignment_id).await?;
    check_revision(&first.id, first.revision, ctx.expected_first_revision)?;
    let second = read_assignment(tx, &schedule, ctx.second_assignment_id).await?;
    check_revision(&second.id, second.revision, ctx.expected_second_revision)?;

    Ok((schedule, first, second))
}

fn generated_row(
    schedule: &Schedule,
    assignment: PlannedAssignment,
    source: AssignmentSource,
) -> AppResult<Assignment> {
    let PlannedAssignment { slot, employee } = assignment;
    let mut state = AssignmentEditable {
        assigned_employee_id: None,
        employee_first_name_snapshot: None,
        employee_last_name_snapshot: None,
        employee_display_name_snapshot: None,
        locked: false,
        open_shift: true,
        manually_edited: false,
        assignment_source: AssignmentSource::Generated,
        notes: None,
    };
    state.set_employee(employee);
    if !state.open_shift {
        state.assignment_source = source;
    }
    let row = Assignment {
        id: uuid::Uuid::new_v4().to_string(),
        schedule_id: schedule.id.clone(),
        structure: slot.structure,
        editable: state,
        created_at: schedule.created_at.clone(),
        updated_at: schedule.created_at.clone(),
        revision: 1,
    };
    verify_assignment(&row, schedule)?;
    Ok(row)
}

// 50 parameters per assignment. Keep even a full batch below 999 binds,
// while avoiding a round trip to the SQLite worker for every shift.
const INSERT_BATCH: usize = 16;
async fn insert_assignments(
    tx: &mut Transaction<'_, Sqlite>,
    rows: &[Assignment],
) -> AppResult<()> {
    let mut query = sqlx::QueryBuilder::<Sqlite>::new(
        "INSERT INTO schedule_assignments (id,schedule_id,schedule_date,actual_start_datetime,actual_end_datetime,coverage_template_id,coverage_item_id,shift_position_id,shift_template_id,coverage_template_seed_key_snapshot,coverage_template_name_snapshot,coverage_day_type_snapshot,coverage_item_seed_key_snapshot,coverage_item_display_snapshot,coverage_sort_order_snapshot,coverage_required_count_snapshot,coverage_slot_index_snapshot,coverage_start_offset_snapshot,coverage_end_offset_snapshot,position_seed_key_snapshot,position_name_snapshot,position_display_snapshot,shift_seed_key_snapshot,shift_name_snapshot,shift_display_snapshot,shift_start_snapshot,shift_end_snapshot,shift_category_snapshot,shift_color_snapshot,shift_lunch_minutes_snapshot,shift_paid_minutes_snapshot,shift_recovery_snapshot,shift_night_snapshot,holiday_id,holiday_seed_key_snapshot,holiday_name_snapshot,holiday_set_snapshot,holiday_coverage_behavior_snapshot,assigned_employee_id,employee_first_name_snapshot,employee_last_name_snapshot,employee_display_name_snapshot,locked,open_shift,manually_edited,assignment_source,notes,created_at,updated_at,revision) ",
    );
    query.push_values(rows, |mut values, row| {
        values
            .push_bind(&row.id)
            .push_bind(&row.schedule_id)
            .push_bind(&row.structure.schedule_date)
            .push_bind(&row.structure.actual_start_datetime)
            .push_bind(&row.structure.actual_end_datetime)
            .push_bind(&row.structure.coverage_template_id)
            .push_bind(&row.structure.coverage_item_id)
            .push_bind(&row.structure.shift_position_id)
            .push_bind(&row.structure.shift_template_id)
            .push_bind(&row.structure.coverage_template_seed_key_snapshot)
            .push_bind(&row.structure.coverage_template_name_snapshot)
            .push_bind(row.structure.coverage_day_type_snapshot)
            .push_bind(&row.structure.coverage_item_seed_key_snapshot)
            .push_bind(&row.structure.coverage_item_display_snapshot)
            .push_bind(row.structure.coverage_sort_order_snapshot)
            .push_bind(row.structure.coverage_required_count_snapshot)
            .push_bind(row.structure.coverage_slot_index_snapshot)
            .push_bind(row.structure.coverage_start_offset_snapshot)
            .push_bind(row.structure.coverage_end_offset_snapshot)
            .push_bind(&row.structure.position_seed_key_snapshot)
            .push_bind(&row.structure.position_name_snapshot)
            .push_bind(&row.structure.position_display_snapshot)
            .push_bind(&row.structure.shift_seed_key_snapshot)
            .push_bind(&row.structure.shift_name_snapshot)
            .push_bind(&row.structure.shift_display_snapshot)
            .push_bind(&row.structure.shift_start_snapshot)
            .push_bind(&row.structure.shift_end_snapshot)
            .push_bind(row.structure.shift_category_snapshot)
            .push_bind(&row.structure.shift_color_snapshot)
            .push_bind(row.structure.shift_lunch_minutes_snapshot)
            .push_bind(row.structure.shift_paid_minutes_snapshot)
            .push_bind(row.structure.shift_recovery_snapshot)
            .push_bind(row.structure.shift_night_snapshot)
            .push_bind(&row.structure.holiday_id)
            .push_bind(&row.structure.holiday_seed_key_snapshot)
            .push_bind(&row.structure.holiday_name_snapshot)
            .push_bind(row.structure.holiday_set_snapshot)
            .push_bind(row.structure.holiday_coverage_behavior_snapshot)
            .push_bind(&row.editable.assigned_employee_id)
            .push_bind(&row.editable.employee_first_name_snapshot)
            .push_bind(&row.editable.employee_last_name_snapshot)
            .push_bind(&row.editable.employee_display_name_snapshot)
            .push_bind(row.editable.locked)
            .push_bind(row.editable.open_shift)
            .push_bind(row.editable.manually_edited)
            .push_bind(row.editable.assignment_source)
            .push_bind(&row.editable.notes)
            .push_bind(&row.created_at)
            .push_bind(&row.updated_at)
            .push_bind(row.revision);
    });
    query.build().execute(&mut **tx).await?;
    Ok(())
}

pub struct PlannedAssignment {
    pub slot: ValidatedCoverageSlot,
    pub employee: Option<GeneratedEmployee>,
}
pub struct GeneratedSchedulePlan {
    pub name: String,
    pub start_date: String,
    pub end_date: String,
    pub notes: Option<String>,
    pub snapshot: GenerationSettingsSnapshot,
    pub assignments: Vec<PlannedAssignment>,
    /// Extra shifts beyond the coverage plan, such as imported Project days.
    pub extras: Vec<PlannedAssignment>,
}
/// Internal storage seam for schedule generation (not a public empty-schedule creator).
/// The caller holds the process gate and immediate transaction. Persist the whole
/// preflighted plan, verify count, and leave the single commit to that caller.
pub async fn store_generated_plan(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    plan: GeneratedSchedulePlan,
) -> AppResult<Schedule> {
    store_plan(tx, clock, plan, AssignmentSource::Generated).await
}

/// The import checks its shifts as manual edits, so filled shifts are stored
/// as manual. Open slots stay generated.
pub(crate) async fn store_imported_plan(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    plan: GeneratedSchedulePlan,
) -> AppResult<Schedule> {
    store_plan(tx, clock, plan, AssignmentSource::Manual).await
}

pub(crate) fn check_plan_size(count: usize) -> AppResult<()> {
    if count <= ASSIGNMENT_LIMIT {
        return Ok(());
    }
    let mut error = AppError::new(
        ErrorCode::InvalidSchedule,
        "A schedule can hold up to 100,000 shifts, including open and extra shifts. Choose fewer dates or reduce the number of shifts.",
    );
    error.context.limit_kind = Some("assignments");
    error.context.limit = Some(ASSIGNMENT_LIMIT);
    error.context.observed_count = Some(count);
    Err(error)
}

async fn store_plan(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    plan: GeneratedSchedulePlan,
    source: AssignmentSource,
) -> AppResult<Schedule> {
    let name = normalize_required_text(&plan.name)?;
    let notes = normalize_optional_notes(plan.notes)?;
    let start = LocalDate::parse(&plan.start_date)?;
    let end = LocalDate::parse(&plan.end_date)?;
    if start > end
        || end.days_since(start) >= crate::local_values::SCHEDULE_DAY_LIMIT as i64
        || plan.assignments.is_empty()
        || plan.assignments.len() != plan.snapshot.expected_assignment_count as usize
    {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "A schedule requires a complete nonempty coverage plan matching its captured slot count and at most 370 days.",
        ));
    }
    let expected = plan.assignments.len() + plan.extras.len();
    check_plan_size(expected)?;
    let timestamp = clock_timestamp(clock)?;
    let schedule = Schedule {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        start_date: start.format(),
        end_date: end.format(),
        status: schedules::ScheduleStatus::Draft,
        notes,
        generation_settings_snapshot: plan.snapshot.canonical_json()?,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        archived_at: None,
        revision: 1,
        finalized_once: false,
        published_on: None,
        has_published_roster: false,
    };
    let mut dates = BTreeSet::new();
    let mut groups = std::collections::BTreeMap::<(&str, &str), (i64, BTreeSet<i64>)>::new();
    for assignment in plan.assignments.iter().chain(&plan.extras) {
        let s = &assignment.slot.structure;
        let selected = plan
            .snapshot
            .selected_coverage_by_date
            .get(&s.schedule_date)
            .ok_or_else(invalid)?;
        if selected.id != s.coverage_template_id
            || selected.seed_key != s.coverage_template_seed_key_snapshot
            || selected.revision != assignment.slot.coverage_revision
        {
            return Err(invalid());
        }
        let Some(item) = &s.coverage_item_id else {
            continue;
        };
        dates.insert(s.schedule_date.as_str());
        let group = groups
            .entry((&s.schedule_date, item))
            .or_insert((s.coverage_required_count_snapshot, BTreeSet::new()));
        if group.0 != s.coverage_required_count_snapshot
            || !group.1.insert(s.coverage_slot_index_snapshot)
        {
            return Err(invalid());
        }
    }
    if dates.len() as i64 != end.days_since(start) + 1
        || plan.snapshot.selected_coverage_by_date.len() != dates.len()
        || plan
            .assignments
            .iter()
            .any(|a| a.slot.structure.coverage_item_id.is_none())
        || plan
            .extras
            .iter()
            .any(|a| a.slot.structure.coverage_item_id.is_some())
        || groups
            .values()
            .any(|(count, slots)| slots.len() as i64 != *count)
    {
        return Err(invalid());
    }
    sqlx::query("INSERT INTO schedules (id,name,start_date,end_date,status,notes,generation_settings_snapshot,created_at,updated_at,revision) VALUES (?,?,?,?,'draft',?,?,?,?,1)")
        .bind(&schedule.id).bind(&schedule.name).bind(&schedule.start_date).bind(&schedule.end_date).bind(&schedule.notes)
        .bind(&schedule.generation_settings_snapshot).bind(&schedule.created_at).bind(&schedule.updated_at).execute(&mut **tx).await?;
    // generated_row validates every complete row before its batch is written.
    // A failure in any batch rolls back the schedule with the caller's transaction.
    let mut batch = Vec::with_capacity(INSERT_BATCH);
    for assignment in plan.assignments.into_iter().chain(plan.extras) {
        batch.push(generated_row(&schedule, assignment, source)?);
        if batch.len() == INSERT_BATCH {
            insert_assignments(tx, &batch).await?;
            batch.clear();
        }
    }
    if !batch.is_empty() {
        insert_assignments(tx, &batch).await?;
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
            .bind(&schedule.id)
            .fetch_one(&mut **tx)
            .await?;
    if count != expected as i64 {
        return Err(invalid());
    }
    Ok(schedule)
}
