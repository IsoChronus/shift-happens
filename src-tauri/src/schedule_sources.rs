//! Bounded, note-free source reads shared by generation, editing and validation.
//! Only the scheduling services decide which dates and staff are in scope.
use crate::{
    availability_pto::{AvailabilityEntry, PtoEntry},
    employee_restrictions::EmployeeRestriction,
    employees::{self, Employee},
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::{add, arithmetic_error},
    local_values::{ANALYSIS_EMPLOYEE_LIMIT, LocalDate, SourceRowBudget, input_limit_error},
    position_restrictions::PositionRestriction,
    scheduling_rules::RuleSources,
    template_restrictions::TemplateRestriction,
};
use futures_util::TryStreamExt;
use sqlx::{FromRow, QueryBuilder, Row, Sqlite, Transaction, sqlite::SqliteRow};
use std::collections::BTreeSet;

// The roster and validation use identical rule fields. Choose the name
// expressions at compile time so validation never needs to fetch names.
macro_rules! employee_columns {
    ($names:literal) => {
        concat!("id,", $names, ",",
            "employment_type,active_status,holiday_group,can_work_day_shift,can_work_evening_shift,",
            "can_work_night_shift,can_work_weekdays,can_work_weekends,can_work_holidays,can_work_ortho_or,",
            "preferred_time_of_day,requires_explicit_availability,minimum_paid_minutes,minimum_assignment_count,",
            "minimum_period,maximum_paid_minutes,maximum_period,weekend_rotation_pattern,",
            "weekend_rotation_anchor_date,NULL AS notes,created_at,updated_at,archived_at,",
            "revision",
        )
    };
}
pub(crate) const EMPLOYEE_COLUMNS: &str = employee_columns!("first_name,last_name,display_name");
const VALIDATION_EMPLOYEE_COLUMNS: &str = employee_columns!(
    "'Employee' AS first_name,'Record' AS last_name,'Employee Record' AS display_name"
);

pub(crate) const TEMPLATE_BLOCK_COLUMNS: &str = "id,employee_id,shift_template_id,restriction_type,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const POSITION_BLOCK_COLUMNS: &str = "id,employee_id,shift_position_id,restriction_type,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";

pub(crate) const RESTRICTION_COLUMNS: &str = "id,employee_id,restriction_kind,time_of_day,weekday,start_time,end_time,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const AVAILABILITY_COLUMNS: &str = "id,employee_id,start_date,end_date,is_full_day,start_time,end_time,entry_type,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const PTO_COLUMNS: &str = "id,employee_id,start_date,end_date,is_full_day,start_time,end_time,status,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const ACTIVE_STAFF: &str = "active_status='active' AND archived_at IS NULL";
// Malformed active hard-rule rows must reach the authoritative shape validators;
// a lexical range/kind filter cannot silently make them appear irrelevant.
// Only active staff: generation never places former staff, and the editor
// blocks them as ineligible before any rule check, so their rows could not
// change a finding. Validation reads them for every assigned employee.
const RESTRICTION_FILTER: &str = "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL) AND (restriction_kind='time_of_day_block' OR weekday IN (SELECT value FROM json_each(?3)) OR restriction_kind IS NULL OR restriction_kind NOT IN ('time_of_day_block','recurring_day_time_block') OR weekday IS NULL OR weekday NOT IN ('sunday','monday','tuesday','wednesday','thursday','friday','saturday'))";
pub(crate) const AVAILABILITY_FILTER: &str = "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT value FROM json_each(?3)) AND (start_date<=?2 AND end_date>=?1 OR date(start_date,'+0 days') IS NULL OR date(end_date,'+0 days') IS NULL OR date(start_date,'+0 days')<>start_date OR date(end_date,'+0 days')<>end_date OR start_date>end_date)";
pub(crate) const PTO_FILTER: &str = "active_status='active' AND archived_at IS NULL AND (status IN ('requested','approved') OR status IS NULL OR status NOT IN ('denied','canceled')) AND employee_id IN (SELECT value FROM json_each(?3)) AND (start_date<=?2 AND end_date>=?1 OR date(start_date,'+0 days') IS NULL OR date(end_date,'+0 days') IS NULL OR date(start_date,'+0 days')<>start_date OR date(end_date,'+0 days')<>end_date OR start_date>end_date)";
// Generation and replacement analysis use the same source-activity boundary.
// Historical assignments keep their snapshots after a source is retired, while
// current source-specific restrictions stop applying until it is active again.
const TEMPLATE_BLOCK_FILTER: &str = "active_status='active' AND archived_at IS NULL AND shift_template_id IN (SELECT value FROM json_each(?3)) AND shift_template_id IN (SELECT id FROM shift_templates WHERE active_status='active' AND archived_at IS NULL) AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL)";
const POSITION_BLOCK_FILTER: &str = "active_status='active' AND archived_at IS NULL AND shift_position_id IN (SELECT value FROM json_each(?3)) AND shift_position_id IN (SELECT id FROM shift_positions WHERE active_status='active' AND archived_at IS NULL) AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL)";

/// Raw numeric shapes a typed read cannot see: sqlx decodes any SQLite integer as
/// `bool` with `!= 0`, so an externally stored 2 would read as `true`. Generation and
/// the editor reject a row they rely on that fails this; validation classifies it.
pub(crate) fn numeric_valid(table: &str) -> &'static str {
    match table {
        "employees" => {
            "typeof(can_work_day_shift)='integer' AND can_work_day_shift IN (0,1) AND typeof(can_work_evening_shift)='integer' AND can_work_evening_shift IN (0,1) AND typeof(can_work_weekdays)='integer' AND can_work_weekdays IN (0,1) AND typeof(can_work_weekends)='integer' AND can_work_weekends IN (0,1) AND typeof(can_work_holidays)='integer' AND can_work_holidays IN (0,1) AND typeof(can_work_night_shift)='integer' AND can_work_night_shift IN (0,1) AND typeof(can_work_ortho_or)='integer' AND can_work_ortho_or IN (0,1) AND typeof(requires_explicit_availability)='integer' AND requires_explicit_availability IN (0,1) AND (minimum_paid_minutes IS NULL OR typeof(minimum_paid_minutes)='integer') AND (minimum_assignment_count IS NULL OR typeof(minimum_assignment_count)='integer') AND (maximum_paid_minutes IS NULL OR typeof(maximum_paid_minutes)='integer')"
        }
        "availability_entries" | "pto_entries" => {
            "typeof(is_full_day)='integer' AND is_full_day IN (0,1)"
        }
        _ => "1",
    }
}
pub(crate) enum EmployeeRows {
    Loaded(Vec<SqliteRow>),
    OverLimit(usize),
}

fn employee_query(columns: &str) -> QueryBuilder<Sqlite> {
    let mut sql = QueryBuilder::new("SELECT ");
    sql.push(columns)
        .push(",")
        .push(numeric_valid("employees"))
        .push(" AS numeric_valid FROM employees WHERE ");
    sql
}

/// The limit is on active staff. Stop after one extra row and only run a
/// separate count when the caller needs an overflow diagnostic.
async fn active_employee_rows(
    tx: &mut Transaction<'_, Sqlite>,
    columns: &str,
    limit: usize,
) -> AppResult<EmployeeRows> {
    let mut sql = employee_query(columns);
    sql.push(ACTIVE_STAFF)
        .push(" LIMIT ")
        .push(limit.saturating_add(1).min(i64::MAX as usize));
    let rows = sql.build().fetch_all(&mut **tx).await?;
    if rows.len() <= limit {
        return Ok(EmployeeRows::Loaded(rows));
    }
    let mut sql = QueryBuilder::<Sqlite>::new("SELECT count(*) FROM employees WHERE ");
    sql.push(ACTIVE_STAFF);
    let count = sql.build_query_scalar::<i64>().fetch_one(&mut **tx).await?;
    Ok(EmployeeRows::OverLimit(count as usize))
}

/// Generation and the editor share the same candidates, verified once and
/// sorted by binary ID for deterministic tie-breaking and employee lookups.
/// Keep the profiles immutable so assignment snapshots can reuse the checks.
pub(crate) struct ActiveEmployees(Vec<Employee>);

impl std::ops::Deref for ActiveEmployees {
    type Target = [Employee];
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl ActiveEmployees {
    pub(crate) fn index_of(&self, id: &str) -> Option<usize> {
        self.binary_search_by(|e| e.id.as_str().cmp(id)).ok()
    }
}

pub(crate) fn verified_employee(row: &SqliteRow) -> AppResult<Employee> {
    let employee = Employee::from_row(row)?;
    if row.try_get::<i64, _>("numeric_valid").ok() != Some(1) {
        return Err(employees::stored_employee_error());
    }
    employees::verify_employee(&employee)?;
    Ok(employee)
}

pub(crate) async fn active_employees(
    tx: &mut Transaction<'_, Sqlite>,
) -> AppResult<ActiveEmployees> {
    let rows = match active_employee_rows(tx, EMPLOYEE_COLUMNS, ANALYSIS_EMPLOYEE_LIMIT).await? {
        EmployeeRows::Loaded(rows) => rows,
        EmployeeRows::OverLimit(count) => {
            return Err(input_limit_error(
                "employee_rows",
                ANALYSIS_EMPLOYEE_LIMIT,
                count,
            ));
        }
    };
    let mut employees = Vec::with_capacity(rows.len());
    for row in rows {
        employees.push(verified_employee(&row)?);
    }
    employees.sort_unstable_by(|a, b| a.id.cmp(&b.id));
    Ok(ActiveEmployees(employees))
}

/// Check the active staff limit before validation reads the roster.
pub(crate) async fn active_validation_rows(
    tx: &mut Transaction<'_, Sqlite>,
    limit: usize,
) -> AppResult<EmployeeRows> {
    active_employee_rows(tx, VALIDATION_EMPLOYEE_COLUMNS, limit).await
}

/// Former staff can still be owed pay. Only read rules for assigned IDs
/// missing from the active roster, without loading names or notes.
pub(crate) async fn former_assignees(
    tx: &mut Transaction<'_, Sqlite>,
    missing: BTreeSet<&str>,
) -> AppResult<Vec<SqliteRow>> {
    if missing.is_empty() {
        return Ok(Vec::new());
    }
    let mut sql = employee_query(VALIDATION_EMPLOYEE_COLUMNS);
    sql.push("id IN (SELECT value FROM json_each(")
        .push_bind(json_ids(missing)?)
        .push("))");
    Ok(sql.build().fetch_all(&mut **tx).await?)
}
pub(crate) fn json_ids<'a>(ids: impl IntoIterator<Item = &'a str>) -> AppResult<String> {
    serde_json::to_string(&ids.into_iter().collect::<BTreeSet<_>>()).map_err(|_| arithmetic_error())
}

// Seven consecutive dates cover every weekday, even for a multi-month
// schedule or an unusually wide envelope of actual assignment dates.
pub(crate) fn restriction_weekdays(first: LocalDate, last: LocalDate) -> AppResult<String> {
    let mut weekdays = Vec::with_capacity(7);
    for offset in 0..=last.days_since(first).min(6) {
        weekdays.push(first.add_days(offset)?.weekday().as_str());
    }
    json_ids(weekdays)
}
/// All callers pass repository-owned SQL fragments, never manager text.
/// Stream in stable ID order, allowing one extra row to detect overflow
/// without repeating the source filters in a separate count query.
pub(crate) async fn load_counted<T>(
    tx: &mut Transaction<'_, Sqlite>,
    budget: &mut SourceRowBudget,
    sql_reads: &mut i64,
    source: (&'static str, &'static str, &'static str),
    window: (&str, &str, &str),
) -> AppResult<Vec<T>>
where
    T: for<'r> FromRow<'r, SqliteRow> + Send + Unpin,
{
    *sql_reads = add(*sql_reads, 1)?;
    let (table, columns, filter) = source;
    let (first, last, ids) = window;
    let remaining = budget.limit - budget.count;
    let mut query = QueryBuilder::<Sqlite>::new("SELECT ");
    query
        .push(columns)
        .push(",")
        .push(numeric_valid(table))
        .push(" AS numeric_valid,length(cast(id AS BLOB)) AS id_bytes FROM ")
        .push(table)
        .push(" WHERE ")
        .push(filter)
        .push(" AND ?1<=?2 AND ?3 IS NOT NULL ORDER BY id LIMIT ?4");
    let mut rows = query
        .build()
        .bind(first)
        .bind(last)
        .bind(ids)
        .bind(remaining as i64 + 1)
        .fetch(&mut **tx);
    let invalid = || {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "A generation source has unsupported or corrupt fields; nothing was created.",
        )
    };
    let mut result = Vec::new();
    while let Some(row) = rows.try_next().await? {
        budget.reserve(1)?;
        if row.try_get::<i64, _>("id_bytes")? > crate::error::DIAGNOSTIC_SOURCE_ID_BYTES as i64 {
            return Err(AppError::new(
                ErrorCode::ConfigurationInvalid,
                "A generation source ID exceeds the supported diagnostic byte limit.",
            ));
        }
        if row.try_get::<i64, _>("numeric_valid").ok() != Some(1) {
            return Err(invalid());
        }
        result.push(T::from_row(&row).map_err(|_| invalid())?);
    }
    Ok(result)
}

/// JSON arrays bound to SQLite's json_each. Callers select the relevant roster
/// and slots, then read the same five kinds of evidence in the same order.
pub(crate) struct RuleSourceIds<'a> {
    pub employees: &'a str,
    pub templates: &'a str,
    pub positions: &'a str,
}

pub(crate) async fn load_rule_sources(
    tx: &mut Transaction<'_, Sqlite>,
    budget: &mut SourceRowBudget,
    sql_reads: &mut i64,
    actual_first: LocalDate,
    actual_last: LocalDate,
    ids: RuleSourceIds<'_>,
) -> AppResult<RuleSources> {
    let source_first = actual_first.format();
    let source_last = actual_last.format();
    let restriction_days = restriction_weekdays(actual_first, actual_last)?;
    let restrictions: Vec<EmployeeRestriction> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "employee_restrictions",
            RESTRICTION_COLUMNS,
            RESTRICTION_FILTER,
        ),
        (&source_first, &source_last, &restriction_days),
    )
    .await?;
    let availability: Vec<AvailabilityEntry> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "availability_entries",
            AVAILABILITY_COLUMNS,
            AVAILABILITY_FILTER,
        ),
        (&source_first, &source_last, ids.employees),
    )
    .await?;
    let pto: Vec<PtoEntry> = load_counted(
        tx,
        budget,
        sql_reads,
        ("pto_entries", PTO_COLUMNS, PTO_FILTER),
        (&source_first, &source_last, ids.employees),
    )
    .await?;
    let template_restrictions: Vec<TemplateRestriction> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "employee_shift_template_restrictions",
            TEMPLATE_BLOCK_COLUMNS,
            TEMPLATE_BLOCK_FILTER,
        ),
        (&source_first, &source_last, ids.templates),
    )
    .await?;
    let position_restrictions: Vec<PositionRestriction> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "employee_position_restrictions",
            POSITION_BLOCK_COLUMNS,
            POSITION_BLOCK_FILTER,
        ),
        (&source_first, &source_last, ids.positions),
    )
    .await?;
    *sql_reads = add(*sql_reads, 1)?;
    let set_shifts = crate::set_schedules::load(tx, budget, ids.employees).await?;
    Ok(RuleSources {
        restrictions,
        availability,
        pto,
        template_blocks: template_restrictions,
        position_blocks: position_restrictions,
        set_shifts,
    })
}
