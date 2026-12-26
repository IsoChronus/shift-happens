//! Owned, note-free validation input. SQL here is SELECT-only and accepts the caller's transaction.
use crate::{
    availability_pto::{AvailabilityEntry, PtoEntry},
    availability_rules::CheckedEntry,
    database::{self, DatabasePaths},
    employee_restrictions::EmployeeRestriction,
    employees::{Employee, RulePeriod},
    entry_intervals::touched_days,
    error::{AppError, AppResult, ErrorCode},
    generation_snapshot::SNAPSHOT_SETTINGS,
    local_values::{LocalDate, LocalInterval, SourceRowBudget},
    metadata::validate_revision,
    position_restrictions::PositionRestriction,
    schedule_sources,
    scheduling_rules::{CheckedBlock, CheckedRuleSources},
    settings::{REGISTRY, SettingValue, SettingView},
    template_restrictions::TemplateRestriction,
    validation::{ValidationLimits, ValidationResult, validate_snapshot},
};
use futures_util::TryStreamExt;
use serde_json::Value;
use sqlx::{Connection, FromRow, Row, Sqlite, Transaction, sqlite::SqliteRow};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone)]
pub(crate) struct Facts(pub Value);
impl Facts {
    fn read(row: &SqliteRow) -> AppResult<Self> {
        let text: &str = row.try_get(0)?;
        serde_json::from_str(text).map(Self).map_err(|_| {
            AppError::new(
                ErrorCode::ConfigurationInvalid,
                "Stored validation facts could not be read.",
            )
        })
    }
    pub fn s(&self, key: &str) -> Option<&str> {
        self.0.get(key)?.as_str()
    }
    pub fn n(&self, key: &str) -> Option<i64> {
        self.0.get(key)?.as_i64()
    }
    pub fn b(&self, key: &str) -> Option<bool> {
        match self.n(key)? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }
    pub fn absent(&self, key: &str) -> bool {
        self.0.get(key).is_none_or(Value::is_null)
    }
    pub fn id(&self) -> &str {
        self.s("id").unwrap_or("invalid_id")
    }
}
pub(crate) struct SourceProblem {
    pub employee: String,
    pub id: String,
    pub kind: &'static str,
    pub hard: bool,
    pub material: Value,
}
pub struct ValidationSnapshot {
    pub(crate) schedule_id: String,
    pub(crate) header: Option<Facts>,
    pub(crate) rows: Vec<Facts>,
    pub(crate) fallback: BTreeMap<&'static str, BTreeMap<String, Facts>>,
    pub(crate) employees: BTreeMap<String, Employee>,
    pub(crate) employee_states: BTreeMap<String, bool>,
    pub(crate) employee_bad: BTreeMap<String, Vec<String>>,
    pub(crate) settings: Vec<SettingView>,
    pub(crate) settings_bad: Vec<String>,
    pub(crate) rule_sources: CheckedRuleSources,
    pub(crate) source_problems: Vec<SourceProblem>,
    /// Whole approved days off within the schedule's dates, also for employees
    /// with no shifts. They explain a low total and never enter a rule.
    pub(crate) time_off: Vec<(String, LocalDate, LocalDate)>,
    pub(crate) stopped: Option<(&'static str, usize, usize)>,
    pub(crate) limits: ValidationLimits,
}
fn empty(id: &str, limits: ValidationLimits) -> ValidationSnapshot {
    ValidationSnapshot {
        schedule_id: id.to_owned(),
        header: None,
        rows: Vec::new(),
        fallback: BTreeMap::new(),
        employees: BTreeMap::new(),
        employee_states: BTreeMap::new(),
        employee_bad: BTreeMap::new(),
        settings: Vec::new(),
        settings_bad: Vec::new(),
        rule_sources: Default::default(),
        source_problems: Vec::new(),
        time_off: Vec::new(),
        stopped: None,
        limits,
    }
}
// Repository-owned identifiers only. JSON retains actual SQLite numeric types;
// malformed bools/floats/nulls never turn into a valid typed assignment by coercion.
fn projection(columns: &[&str], computed: &str) -> String {
    let mut result = String::from("json_object(");
    for (i, column) in columns.iter().enumerate() {
        if i != 0 {
            result.push(',');
        }
        result.push_str(&format!(
            "'{column}',CASE WHEN typeof({column})='blob' THEN NULL ELSE {column} END"
        ));
    }
    result.push_str(computed);
    result.push(')');
    result
}
async fn facts(
    tx: &mut Transaction<'_, Sqlite>,
    table: &str,
    columns: &[&str],
    filter: &str,
    ids: &str,
) -> AppResult<Vec<Facts>> {
    let mut query = sqlx::QueryBuilder::<Sqlite>::new("SELECT ");
    query
        .push(projection(columns, ""))
        .push(" FROM ")
        .push(table)
        .push(" WHERE ")
        .push(filter);
    let mut rows = query.build().bind(ids).fetch(&mut **tx);
    let mut result = Vec::new();
    while let Some(row) = rows.try_next().await? {
        result.push(Facts::read(&row)?);
    }
    Ok(result)
}

async fn assignment_facts(
    tx: &mut Transaction<'_, Sqlite>,
    schedule_id: &str,
    count: usize,
) -> AppResult<(Vec<Facts>, bool)> {
    // Keep name presence checks on the same row as the assignment facts.
    // No names or notes enter the validation snapshot.
    let computed = ", 'first_present', employee_first_name_snapshot IS NOT NULL,
           'last_present', employee_last_name_snapshot IS NOT NULL,
           'display_present', employee_display_name_snapshot IS NOT NULL,
           'names_valid', length(trim(employee_first_name_snapshot))>0
                       AND length(trim(employee_last_name_snapshot))>0
                       AND length(trim(employee_display_name_snapshot))>0,
           'shift_name_valid', length(trim(shift_name_snapshot))>0,
           'position_name_valid', length(trim(position_name_snapshot))>0,
           'coverage_name_valid', length(trim(coverage_template_name_snapshot))>0,
           'holiday_name_valid', length(trim(holiday_name_snapshot))>0,
           'holiday_name_present', holiday_name_snapshot IS NOT NULL";
    // Check for SQL NULL before JSON maps malformed blobs to null too.
    // Validation orders checked assignments later, so no SQL sort is needed.
    let missing = FALLBACKS.map(|(_, _, _, condition)| condition).join(" OR ");
    let mut query = sqlx::QueryBuilder::<Sqlite>::new("SELECT ");
    query
        .push(projection(ASSIGNMENT_FACTS, computed))
        .push(", (")
        .push(missing)
        .push(") FROM schedule_assignments WHERE schedule_id=?");
    let mut rows = query.build().bind(schedule_id).fetch(&mut **tx);
    let mut result = Vec::with_capacity(count);
    let mut needs_fallback = false;
    while let Some(row) = rows.try_next().await? {
        result.push(Facts::read(&row)?);
        needs_fallback = needs_fallback || row.try_get::<bool, _>(1)?;
    }
    Ok((result, needs_fallback))
}
const ASSIGNMENT_FACTS: &[&str] = &[
    "id",
    "schedule_date",
    "actual_start_datetime",
    "actual_end_datetime",
    "coverage_template_id",
    "coverage_item_id",
    "shift_position_id",
    "shift_template_id",
    "coverage_day_type_snapshot",
    "coverage_sort_order_snapshot",
    "coverage_required_count_snapshot",
    "coverage_slot_index_snapshot",
    "coverage_start_offset_snapshot",
    "coverage_end_offset_snapshot",
    "position_seed_key_snapshot",
    "shift_start_snapshot",
    "shift_end_snapshot",
    "shift_category_snapshot",
    "shift_color_snapshot",
    "shift_lunch_minutes_snapshot",
    "shift_paid_minutes_snapshot",
    "shift_recovery_snapshot",
    "shift_night_snapshot",
    "holiday_id",
    "holiday_seed_key_snapshot",
    "holiday_set_snapshot",
    "holiday_coverage_behavior_snapshot",
    "assigned_employee_id",
    "open_shift",
    "locked",
    "manually_edited",
    "assignment_source",
];

// Only absent snapshots can use legacy fallback. Use the same predicates
// when reading assignments and selecting individual source rows.
const FALLBACKS: [(&str, &str, &[&str], &str); 5] = [
    (
        "shift_templates",
        "shift_template_id",
        &[
            "id",
            "start_time",
            "end_time",
            "time_of_day",
            "unpaid_lunch_minutes",
            "paid_minutes",
            "requires_recovery_after_shift",
            "is_night_shift",
        ],
        "shift_start_snapshot IS NULL OR shift_end_snapshot IS NULL OR shift_category_snapshot IS NULL OR shift_paid_minutes_snapshot IS NULL OR shift_lunch_minutes_snapshot IS NULL OR shift_recovery_snapshot IS NULL OR shift_night_snapshot IS NULL",
    ),
    (
        "coverage_template_items",
        "coverage_item_id",
        &[
            "id",
            "required_count",
            "actual_start_day_offset",
            "actual_end_day_offset",
            "sort_order",
        ],
        "coverage_required_count_snapshot IS NULL OR coverage_start_offset_snapshot IS NULL OR coverage_end_offset_snapshot IS NULL OR coverage_sort_order_snapshot IS NULL",
    ),
    (
        "coverage_templates",
        "coverage_template_id",
        &["id", "day_type"],
        "coverage_day_type_snapshot IS NULL",
    ),
    (
        "shift_positions",
        "shift_position_id",
        &["id", "seed_key"],
        "position_name_snapshot IS NULL",
    ),
    (
        "holidays",
        "holiday_id",
        &["id", "holiday_set", "coverage_behavior"],
        "holiday_id IS NOT NULL AND (holiday_set_snapshot IS NULL OR holiday_coverage_behavior_snapshot IS NULL)",
    ),
];

// Canonical local timestamps sort in calendar order. For the source query
// only the earliest start and latest end matter. Validation still checks
// every stored interval, including those inside these bounds.
fn source_days(rows: &[Facts], check_leave: bool) -> Option<(LocalDate, LocalDate)> {
    let times = rows
        .iter()
        .filter(|r| check_leave || r.s("assigned_employee_id").is_some())
        .filter_map(|r| Some((r.s("actual_start_datetime")?, r.s("actual_end_datetime")?)));
    let mut scan = times.clone();
    let mut first = scan.next()?;
    let mut last = first;
    for pair in scan {
        if pair.0 < first.0 {
            first = pair;
        }
        if pair.1 > last.1 {
            last = pair;
        }
    }
    let days = |(start, end): (&str, &str)| {
        let interval = LocalInterval::parse(start, end).ok()?;
        let duration =
            crate::local_values::wall_clock_minutes(interval.start(), interval.end()).ok()?;
        if !(1..=1439).contains(&duration) {
            return None;
        }
        touched_days(interval).ok()
    };
    if let Some((start, end)) = days(first) {
        if first == last {
            return Some((start, end));
        }
        if let Some((_, end)) = days(last) {
            return Some((start, end));
        }
    }
    // A malformed outer interval must neither widen the query nor hide
    // a valid one. Recover the bounds from all readable, bounded shifts.
    times
        .filter_map(days)
        .reduce(|(first, last), (a, b)| (first.min(a), last.max(b)))
}

pub async fn load_validation_snapshot(
    tx: &mut Transaction<'_, Sqlite>,
    schedule_id: &str,
    limits: ValidationLimits,
) -> AppResult<ValidationSnapshot> {
    let mut snapshot = empty(schedule_id, limits);
    let mut headers = facts(
        tx,
        "schedules",
        &[
            "id",
            "revision",
            "start_date",
            "end_date",
            "status",
            "generation_settings_snapshot",
        ],
        "id=?1",
        schedule_id,
    )
    .await?;
    snapshot.header = headers.pop();
    let Some(header) = &snapshot.header else {
        return Ok(snapshot);
    };
    let start = header
        .s("start_date")
        .and_then(|v| LocalDate::parse(v).ok());
    let end = header.s("end_date").and_then(|v| LocalDate::parse(v).ok());
    let (Some(start), Some(end)) = (start, end) else {
        return Ok(snapshot);
    };
    if start > end || !matches!(header.s("status"), Some("draft" | "final")) {
        return Ok(snapshot);
    }
    let days = usize::try_from(end.days_since(start))
        .ok()
        .and_then(|v| v.checked_add(1))
        .unwrap_or(usize::MAX);
    if days > limits.schedule_days {
        snapshot.stopped = Some(("schedule_days", limits.schedule_days, days));
        return Ok(snapshot);
    }
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM schedule_assignments WHERE schedule_id=?")
            .bind(schedule_id)
            .fetch_one(&mut **tx)
            .await?;
    let count = usize::try_from(count).unwrap_or(usize::MAX);
    if count > limits.assignments {
        snapshot.stopped = Some(("assignments", limits.assignments, count));
        return Ok(snapshot);
    }
    let mut rows = match schedule_sources::active_validation_rows(tx, limits.employees).await? {
        schedule_sources::EmployeeRows::Loaded(rows) => rows,
        schedule_sources::EmployeeRows::OverLimit(count) => {
            snapshot.stopped = Some(("employee_rows", limits.employees, count));
            return Ok(snapshot);
        }
    };
    let (assignments, needs_fallback) = assignment_facts(tx, schedule_id, count).await?;
    snapshot.rows = assignments;
    let assigned: BTreeSet<_> = snapshot
        .rows
        .iter()
        .filter_map(|r| r.s("assigned_employee_id"))
        .collect();
    let mut former = assigned.clone();
    for row in &rows {
        if former.is_empty() {
            break;
        }
        former.remove(row.try_get::<&str, _>("id")?);
    }
    rows.extend(schedule_sources::former_assignees(tx, former).await?);
    for row in rows {
        let id: String = row.try_get("id")?;
        let active = row.try_get::<String, _>("active_status").ok().as_deref() == Some("active")
            && row.try_get::<Option<String>, _>("archived_at").ok() == Some(None);
        snapshot.employee_states.insert(id.clone(), active);
        let employee = Employee::from_row(&row).ok().filter(|e| {
            row.try_get::<i64, _>("numeric_valid").ok() == Some(1)
                && e.data.clone().normalized().is_ok_and(|v| v == e.data)
        });
        match employee {
            Some(e) => {
                snapshot.employees.insert(id, e);
            }
            None => {
                snapshot
                    .employee_bad
                    .insert(id, vec!["employee_rules_or_capabilities".to_owned()]);
            }
        }
    }
    let keys = schedule_sources::json_ids(SNAPSHOT_SETTINGS)?;
    let setting_rows = sqlx::query(
        "SELECT key,value,value_type,revision,typeof(revision)='integer' AS integer_revision
         FROM app_settings WHERE key IN (SELECT value FROM json_each(?))",
    )
    .bind(keys)
    .fetch_all(&mut **tx)
    .await?;
    for def in REGISTRY
        .iter()
        .filter(|d| SNAPSHOT_SETTINGS.contains(&d.key))
    {
        let row = setting_rows
            .iter()
            .find(|r| r.try_get::<&str, _>("key").ok() == Some(def.key));
        let view = row.and_then(|r| {
            let value: Option<String> = r.try_get("value").ok()?;
            let revision: i64 = r.try_get("revision").ok()?;
            if r.try_get::<String, _>("value_type").ok()?.as_str() != def.value_type.as_str()
                || r.try_get::<i64, _>("integer_revision").ok() != Some(1)
                || validate_revision(revision).is_err()
            {
                return None;
            }
            Some(SettingView {
                key: def.key,
                value_type: def.value_type,
                value: def.parse(value.as_deref()).ok()?,
                default_value: None,
                nullable: def.nullable,
                editable: def.editable,
                owner: def.owner,
                description: def.description,
                revision,
            })
        });
        match view {
            Some(v) => snapshot.settings.push(v),
            None => snapshot.settings_bad.push(def.key.to_owned()),
        }
    }
    // Leave can explain a minimum only in a whole period. Rule previews
    // can change its alignment after loading, but never its length.
    let minimum_staff = schedule_sources::json_ids(
        snapshot
            .employees
            .iter()
            .filter(|(id, employee)| {
                snapshot.employee_states.get(*id) == Some(&true)
                    && match employee.data.minimum_period {
                        RulePeriod::None => false,
                        RulePeriod::Week => days >= 7 || !snapshot.settings_bad.is_empty(),
                        RulePeriod::TwoWeek => days >= 14 || !snapshot.settings_bad.is_empty(),
                    }
            })
            .map(|(id, _)| id.as_str()),
    )?;
    snapshot.time_off = approved_days_off(tx, start, end, minimum_staff).await?;
    // Also check whether someone on leave could have worked a shift that
    // day. That can affect minimums even for a person with no assignments.
    let check_leave = !snapshot.time_off.is_empty();
    let rule_ids = assigned
        .into_iter()
        .chain(snapshot.time_off.iter().map(|(id, _, _)| id.as_str()));
    let ids = schedule_sources::json_ids(rule_ids)?;
    // Use the same roster snapshot for both restriction lookups. Include
    // targets from open slots too, as the schedule-wide SQL lookups did.
    let targets = if ids == "[]" {
        &[][..]
    } else {
        &snapshot.rows[..]
    };
    let target_ids =
        |column: &str| schedule_sources::json_ids(targets.iter().filter_map(|r| r.s(column)));
    let template_ids = target_ids("shift_template_id")?;
    let position_ids = target_ids("shift_position_id")?;
    let (first, last) = source_days(targets, check_leave).unwrap_or((start, end));
    let first = first.carry_in_start();
    let restriction_days = schedule_sources::restriction_weekdays(first, last)?;
    let first = first.format();
    let last = last.format();
    let mut budget = SourceRowBudget {
        count: 0,
        limit: limits.sources,
    };
    macro_rules! sources {
        ($table:literal,$cols:expr,$filter:expr,$keys:expr,$type:ty,$target:ident,$check:expr,$hard:expr) => {{
            let first_problem = snapshot.source_problems.len();
            let result = load_rows(
                tx,
                &mut budget,
                ($table, $cols, $filter),
                (&first, &last, &ids, $keys),
                |r| {
                    let id: &str = r.try_get("id")?;
                    let numeric_valid =
                        r.try_get::<i64, _>("validation_numeric_valid").ok() == Some(1);
                    let checked = <$type>::from_row(r)
                        .ok()
                        .filter(|_| {
                            numeric_valid && id.len() <= crate::error::DIAGNOSTIC_SOURCE_ID_BYTES
                        })
                        .and_then($check);
                    match checked {
                        Some(v) => snapshot.rule_sources.$target.push(v),
                        None => snapshot.source_problems.push(SourceProblem {
                            employee: r.try_get("employee_id")?,
                            id: id.to_owned(),
                            kind: $table,
                            hard: ($hard)(r),
                            material: Value::Null,
                        }),
                    }
                    Ok(())
                },
            )
            .await;
            match result {
                Err(e) if matches!(e.code, ErrorCode::InputLimitExceeded) => {
                    snapshot.stopped = Some((
                        e.context.limit_kind.unwrap_or("source_rows"),
                        e.context.limit.unwrap_or(limits.sources),
                        e.context.observed_count.unwrap_or(usize::MAX),
                    ));
                    return Ok(snapshot);
                }
                Err(e) => return Err(e),
                Ok(()) => {
                    load_problem_material(
                        tx,
                        $table,
                        &mut snapshot.source_problems[first_problem..],
                    )
                    .await?;
                }
            }
        }};
    }
    sources!(
        "employee_restrictions",
        schedule_sources::RESTRICTION_COLUMNS,
        "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT value FROM json_each(?3)) AND (restriction_kind='time_of_day_block' OR weekday IN (SELECT value FROM json_each(?4)) OR restriction_kind IS NULL OR restriction_kind NOT IN ('time_of_day_block','recurring_day_time_block') OR weekday IS NULL OR weekday NOT IN ('sunday','monday','tuesday','wednesday','thursday','friday','saturday'))",
        &restriction_days,
        EmployeeRestriction,
        restrictions,
        |r: EmployeeRestriction| {
            r.data
                .clone()
                .normalized()
                .is_ok_and(|v| v == r.data)
                .then_some(r)
        },
        |_: &SqliteRow| true
    );
    sources!(
        "availability_entries",
        schedule_sources::AVAILABILITY_COLUMNS,
        schedule_sources::AVAILABILITY_FILTER,
        "[]",
        AvailabilityEntry,
        availability,
        |row| CheckedEntry::availability(row).ok(),
        |r: &SqliteRow| match r.try_get::<String, _>("entry_type").ok().as_deref() {
            Some("preferred") => false,
            Some("available") => r
                .try_get::<String, _>("employee_id")
                .ok()
                .and_then(|id| snapshot.employees.get(&id))
                .is_none_or(|e| {
                    e.data.requires_explicit_availability || !e.data.can_work_weekdays
                }),
            _ => true,
        }
    );
    sources!(
        "pto_entries",
        schedule_sources::PTO_COLUMNS,
        schedule_sources::PTO_FILTER,
        "[]",
        PtoEntry,
        pto,
        |row| CheckedEntry::pto(row).ok(),
        |r: &SqliteRow| r.try_get::<String, _>("status").ok().as_deref() != Some("requested")
    );
    sources!(
        "employee_shift_template_restrictions",
        schedule_sources::TEMPLATE_BLOCK_COLUMNS,
        "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT value FROM json_each(?3)) AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL) AND shift_template_id IN (SELECT value FROM json_each(?4)) AND shift_template_id IN (SELECT id FROM shift_templates WHERE active_status='active' AND archived_at IS NULL)",
        &template_ids,
        TemplateRestriction,
        template_blocks,
        |row| CheckedBlock::template(row).ok(),
        |_: &SqliteRow| true
    );
    sources!(
        "employee_position_restrictions",
        schedule_sources::POSITION_BLOCK_COLUMNS,
        "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT value FROM json_each(?3)) AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL) AND shift_position_id IN (SELECT value FROM json_each(?4)) AND shift_position_id IN (SELECT id FROM shift_positions WHERE active_status='active' AND archived_at IS NULL)",
        &position_ids,
        PositionRestriction,
        position_blocks,
        |row| CheckedBlock::position(row).ok(),
        |_: &SqliteRow| true
    );
    if !needs_fallback {
        return Ok(snapshot);
    }
    for (table, key, columns, missing) in FALLBACKS {
        let filter = format!(
            "id IN (SELECT {key} FROM schedule_assignments WHERE schedule_id=?1 AND ({missing}))"
        );
        let count_sql = format!("SELECT count(*) FROM {table} WHERE {filter}");
        let count: i64 = sqlx::QueryBuilder::<Sqlite>::new("")
            .push(&count_sql)
            .build_query_scalar()
            .bind(schedule_id)
            .fetch_one(&mut **tx)
            .await?;
        if let Err(e) = budget.reserve(count) {
            snapshot.stopped = Some((
                "source_rows",
                limits.sources,
                e.context.observed_count.unwrap_or(usize::MAX),
            ));
            return Ok(snapshot);
        }
        if count == 0 {
            continue;
        }
        snapshot.fallback.insert(
            table,
            facts(tx, table, columns, &filter, schedule_id)
                .await?
                .into_iter()
                .map(|r| (r.id().to_owned(), r))
                .collect(),
        );
    }
    Ok(snapshot)
}
async fn approved_days_off(
    tx: &mut Transaction<'_, Sqlite>,
    start: LocalDate,
    end: LocalDate,
    minimum_staff: String,
) -> AppResult<Vec<(String, LocalDate, LocalDate)>> {
    // Merge before expanding. Even repeated approvals can contribute at
    // most one day per active employee per schedule date.
    let mut days: Vec<(String, LocalDate, LocalDate)> = Vec::new();
    if minimum_staff == "[]" {
        return Ok(days);
    }
    let mut rows = sqlx::query_as::<_, (String, String, String)>(
        "SELECT employee_id,start_date,end_date FROM pto_entries
         WHERE status='approved' AND active_status='active' AND archived_at IS NULL
           AND is_full_day=1 AND start_date<=?2 AND end_date>=?1
           AND employee_id IN (SELECT value FROM json_each(?3))
         ORDER BY employee_id,start_date",
    )
    .bind(start.format())
    .bind(end.format())
    .bind(minimum_staff)
    .fetch(&mut **tx);
    while let Some((id, first, last)) = rows.try_next().await? {
        // Unreadable dates are reported where they matter, with the shifts.
        let (Ok(first), Ok(last)) = (LocalDate::parse(&first), LocalDate::parse(&last)) else {
            continue;
        };
        let (first, last) = (first.max(start), last.min(end));
        if first > last {
            continue;
        }
        if let Some((employee, _, through)) = days.last_mut()
            && *employee == id
            && first.days_since(*through) <= 1
        {
            *through = (*through).max(last);
        } else {
            days.push((id, first, last));
        }
    }
    Ok(days)
}
async fn load_rows(
    tx: &mut Transaction<'_, Sqlite>,
    budget: &mut SourceRowBudget,
    source: (&str, &str, &str),
    window: (&str, &str, &str, &str),
    mut consume: impl FnMut(&SqliteRow) -> AppResult<()>,
) -> AppResult<()> {
    let (table, columns, filter) = source;
    let (first, last, ids, source_keys) = window;
    if ids == "[]" {
        return Ok(());
    }
    let numeric = schedule_sources::numeric_valid(table);
    // Decode directly into the snapshot. Only an overflow needs a second
    // pass to report the exact count for the entire source.
    let scope =
        format!("FROM {table} WHERE ({filter}) AND ?1<=?2 AND ?3 IS NOT NULL AND ?4 IS NOT NULL");
    let remaining = budget.limit - budget.count;
    let sql = format!(
        "SELECT {columns}, {numeric} AS validation_numeric_valid {scope} ORDER BY id LIMIT ?5"
    );
    let mut query = sqlx::QueryBuilder::<Sqlite>::new("");
    let mut rows = query
        .push(&sql)
        .build()
        .bind(first)
        .bind(last)
        .bind(ids)
        .bind(source_keys)
        .bind(remaining as i64 + 1)
        .fetch(&mut **tx);
    let mut count = 0;
    while let Some(row) = rows.try_next().await? {
        if count == remaining {
            drop(rows);
            let total: i64 = sqlx::QueryBuilder::<Sqlite>::new("SELECT count(*) ")
                .push(&scope)
                .build_query_scalar()
                .bind(first)
                .bind(last)
                .bind(ids)
                .bind(source_keys)
                .fetch_one(&mut **tx)
                .await?;
            return budget.reserve(total);
        }
        consume(&row)?;
        count += 1;
    }
    budget.reserve(count as i64)
}

// Only malformed sources need raw facts for finding fingerprints. Read those
// IDs in bounded groups in the same transaction, preserving SQLite value types.
async fn load_problem_material(
    tx: &mut Transaction<'_, Sqlite>,
    table: &str,
    problems: &mut [SourceProblem],
) -> AppResult<()> {
    let material_columns: &[&str] = match table {
        "employee_restrictions" => &[
            "id",
            "employee_id",
            "restriction_kind",
            "time_of_day",
            "weekday",
            "start_time",
            "end_time",
        ],
        "availability_entries" => &[
            "id",
            "employee_id",
            "entry_type",
            "start_date",
            "end_date",
            "is_full_day",
            "start_time",
            "end_time",
        ],
        "pto_entries" => &[
            "id",
            "employee_id",
            "status",
            "start_date",
            "end_date",
            "is_full_day",
            "start_time",
            "end_time",
        ],
        "employee_shift_template_restrictions" => {
            &["id", "employee_id", "shift_template_id", "restriction_type"]
        }
        "employee_position_restrictions" => {
            &["id", "employee_id", "shift_position_id", "restriction_type"]
        }
        _ => &[],
    };
    let unreadable = || {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Stored rule facts could not be read.",
        )
    };
    for batch in problems.chunks_mut(256) {
        let ids = serde_json::to_string(&batch.iter().map(|p| &p.id).collect::<Vec<_>>())
            .map_err(|_| unreadable())?;
        let rows = facts(
            tx,
            table,
            material_columns,
            "id IN (SELECT value FROM json_each(?1)) ORDER BY id",
            &ids,
        )
        .await?;
        if rows.len() != batch.len() {
            return Err(unreadable());
        }
        for (problem, row) in batch.iter_mut().zip(rows) {
            if row.s("id") != Some(problem.id.as_str()) {
                return Err(unreadable());
            }
            problem.material = row.0;
        }
    }
    Ok(())
}

pub async fn validate_schedule(
    paths: &DatabasePaths,
    schedule_id: &str,
) -> AppResult<ValidationResult> {
    validate_with(paths, schedule_id, Vec::new()).await
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleChange {
    key: String,
    value: Option<SettingValue>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RulePreviewRequest {
    id: String,
    changes: Vec<RuleChange>,
}

/// Validates a schedule as if `changes` had been saved. Nothing is written.
pub async fn preview_rule_changes(
    paths: &DatabasePaths,
    request: RulePreviewRequest,
) -> AppResult<ValidationResult> {
    let mut changes = Vec::with_capacity(request.changes.len());
    for change in request.changes {
        let def = REGISTRY
            .iter()
            .find(|def| {
                def.key == change.key && def.editable && SNAPSHOT_SETTINGS.contains(&def.key)
            })
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::InvalidSetting,
                    "This setting is not a scheduling rule.",
                )
            })?;
        def.validate(change.value.as_ref())?;
        changes.push((def.key, change.value));
    }
    validate_with(paths, &request.id, changes).await
}

async fn validate_with(
    paths: &DatabasePaths,
    schedule_id: &str,
    changes: Vec<(&'static str, Option<SettingValue>)>,
) -> AppResult<ValidationResult> {
    crate::text::normalize_required_text(schedule_id)?;
    let mut connection = database::open_validation_reader(paths).await?;
    // Every exit (including failed loads) ends the read transaction and closes
    // this dedicated connection before any CPU validation or result is returned.
    let loaded = async {
        let mut tx = connection.begin().await?;
        let result =
            load_validation_snapshot(&mut tx, schedule_id, ValidationLimits::default()).await;
        tx.rollback().await?;
        result
    }
    .await;
    let mut snapshot = database::close_after(connection, loaded).await?;
    for (key, value) in changes {
        if let Some(setting) = snapshot.settings.iter_mut().find(|s| s.key == key) {
            setting.value = value;
        }
    }
    tauri::async_runtime::spawn_blocking(move || validate_snapshot(snapshot))
        .await
        .map_err(|_| {
            AppError::new(
                ErrorCode::ConfigurationInvalid,
                "Schedule validation could not complete.",
            )
        })?
}
