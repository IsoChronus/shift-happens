//! Interpret one captured assignment before selecting document fields.
use super::{
    DetailField, Diagnostics, ExportCell, ExportDiagnosticCode, ExportRow, RowContext, TextBudget,
    integer, normalized, paid_h_mm, raw, structural,
};
use crate::{
    error::AppResult,
    local_values::{LocalDate, LocalInterval, Weekday},
    roster_labels::position_key,
};
use sqlx::{Row, Sqlite, Transaction, sqlite::SqliteRow};
use std::borrow::Cow;

fn boolean(row: &SqliteRow, field: &str) -> AppResult<bool> {
    match integer(row, field)? {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(structural()),
    }
}
fn usable(value: &str) -> bool {
    !value.trim().is_empty()
}

struct CapturedShift<'a> {
    assigned: Option<&'a str>,
    weekday: Weekday,
    start: &'a str,
    end: &'a str,
    start_offset: i64,
    end_offset: i64,
    actual_start: &'a str,
    actual_end: &'a str,
    paid: i64,
    lunch: i64,
    required: i64,
    slot: i64,
    source: &'a str,
}

fn read_shift<'a>(r: &'a SqliteRow, context: &RowContext<'_>) -> AppResult<CapturedShift<'a>> {
    if integer(r, "numeric_valid")? != 1 {
        return Err(structural());
    }
    let open = boolean(r, "open_shift")?;
    let assigned: Option<&str> = r
        .try_get("assigned_employee_id")
        .map_err(|_| structural())?;
    if open != assigned.is_none()
        || assigned.is_some_and(|v| !usable(v))
        || (open
            && [
                "employee_display_name_snapshot",
                "employee_first_name_snapshot",
                "employee_last_name_snapshot",
            ]
            .iter()
            .any(|f| r.try_get::<Option<&str>, _>(*f).ok().flatten().is_some()))
    {
        return Err(structural());
    }
    let date = LocalDate::parse(raw(r, "schedule_date")?).map_err(|_| structural())?;
    if date < context.first || date > context.last {
        return Err(structural());
    }
    let start = raw(r, "shift_start_snapshot")?;
    let end = raw(r, "shift_end_snapshot")?;
    let start_offset = integer(r, "coverage_start_offset_snapshot")?;
    let end_offset = integer(r, "coverage_end_offset_snapshot")?;
    let actual_start = raw(r, "actual_start_datetime")?;
    let actual_end = raw(r, "actual_end_datetime")?;
    let paid = integer(r, "shift_paid_minutes_snapshot")?;
    let lunch = integer(r, "shift_lunch_minutes_snapshot")?;
    let (interval, shift_time) =
        crate::coverage::shift_interval(date, start, end, start_offset, end_offset)
            .map_err(|_| structural())?;
    let weekday = date.weekday();
    let required = integer(r, "coverage_required_count_snapshot")?;
    let slot = integer(r, "coverage_slot_index_snapshot")?;
    if !(1..=100).contains(&required)
        || !(1..=required).contains(&slot)
        || LocalInterval::parse(actual_start, actual_end).map_err(|_| structural())? != interval
        || paid != shift_time.paid_minutes
        || lunch != shift_time.unpaid_lunch_minutes
    {
        return Err(structural());
    }
    let source = raw(r, "assignment_source")?;
    let category = raw(r, "shift_category_snapshot")?;
    crate::metadata::validate_sort_order(integer(r, "coverage_sort_order_snapshot")?)
        .map_err(|_| structural())?;
    if !matches!(source, "generated" | "manual") || !matches!(category, "day" | "evening" | "night")
    {
        return Err(structural());
    }
    let holiday_id: Option<&str> = r.try_get("holiday_id").map_err(|_| structural())?;
    let has_text = |field: &str| {
        r.try_get::<Option<&str>, _>(field)
            .map(|value| value.is_some())
            .map_err(|_| structural())
    };
    if holiday_id.is_none()
        && (has_text("holiday_name_snapshot")?
            || has_text("holiday_set_snapshot")?
            || has_text("holiday_coverage_behavior_snapshot")?)
    {
        return Err(structural());
    }
    if holiday_id.is_some()
        && (!usable(raw(r, "holiday_name_snapshot")?)
            || !matches!(raw(r, "holiday_set_snapshot")?, "a" | "b" | "none")
            || !matches!(
                raw(r, "holiday_coverage_behavior_snapshot")?,
                "normal" | "custom"
            ))
    {
        return Err(structural());
    }
    Ok(CapturedShift {
        assigned,
        weekday,
        start,
        end,
        start_offset,
        end_offset,
        actual_start,
        actual_end,
        paid,
        lunch,
        required,
        slot,
        source,
    })
}

fn employee_name(display: &str, first: &str, last: &str) -> Option<String> {
    if usable(display) {
        Some(display.to_owned())
    } else if usable(first) && usable(last) {
        Some(format!("{first} {last}"))
    } else {
        None
    }
}

// Consult the current profile only for an incomplete historical name. Check
// its raw size before loading text, then charge the final label once in build_row.
async fn fallback_name(
    tx: &mut Transaction<'_, Sqlite>,
    employee_id: &str,
    index: usize,
    budget: &TextBudget,
    diagnostics: &mut Diagnostics,
) -> AppResult<String> {
    diagnostics.push(
        ExportDiagnosticCode::IncompleteEmployeeSnapshot,
        Some(index),
        "employee",
    );
    let size: Option<i64> = sqlx::query_scalar(
        "SELECT coalesce(length(CAST(display_name AS BLOB)),0)
              + coalesce(length(CAST(first_name AS BLOB)),0)
              + coalesce(length(CAST(last_name AS BLOB)),0)
         FROM employees WHERE id=?",
    )
    .bind(employee_id)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(size) = size {
        budget.measured(usize::try_from(size).map_err(|_| structural())?)?;
        let current =
            sqlx::query("SELECT display_name,first_name,last_name FROM employees WHERE id=?")
                .bind(employee_id)
                .fetch_optional(&mut **tx)
                .await?;
        if let Some(current) = current
            && let Some(name) = employee_name(
                raw(&current, "display_name")?,
                raw(&current, "first_name")?,
                raw(&current, "last_name")?,
            )
        {
            return Ok(name);
        }
    }
    diagnostics.push(
        ExportDiagnosticCode::UnknownAssignedEmployee,
        Some(index),
        "employee",
    );
    Ok("Unknown employee (incomplete data)".to_owned())
}

pub(super) async fn build_row(
    tx: &mut Transaction<'_, Sqlite>,
    r: &SqliteRow,
    index: usize,
    context: &RowContext<'_>,
    budget: &mut TextBudget,
    diagnostics: &mut Diagnostics,
) -> AppResult<ExportRow> {
    let CapturedShift {
        assigned,
        weekday,
        start,
        end,
        start_offset,
        end_offset,
        actual_start,
        actual_end,
        paid,
        lunch,
        required,
        slot,
        source,
    } = read_shift(r, context)?;
    let open = assigned.is_none();
    let mut employee = if let Some(id) = assigned {
        match employee_name(
            raw(r, "employee_display_name_snapshot")?,
            raw(r, "employee_first_name_snapshot")?,
            raw(r, "employee_last_name_snapshot")?,
        ) {
            Some(name) => name,
            None => fallback_name(tx, id, index, budget, diagnostics).await?,
        }
    } else {
        "Open shift".to_owned()
    };
    if let Some(id) = assigned {
        context.labels.apply(id, &mut employee);
    }
    let locked = boolean(r, "locked")?;
    let edited = boolean(r, "manually_edited")?;
    let recovery = boolean(r, "shift_recovery_snapshot")?;
    let night = boolean(r, "shift_night_snapshot")?;
    let mut norm = |field: &str| {
        normalized(
            budget,
            diagnostics,
            raw(r, field)?.into(),
            Some(index),
            field,
        )
    };
    let assignment_id = norm("id")?;
    let holiday_id = norm("holiday_id")?;
    let employee_id = norm("assigned_employee_id")?;
    let first_snapshot = norm("employee_first_name_snapshot")?;
    let last_snapshot = norm("employee_last_name_snapshot")?;
    let display_snapshot = norm("employee_display_name_snapshot")?;
    let date = norm("schedule_date")?;
    let holiday = norm("holiday_name_snapshot")?;
    let holiday_set = norm("holiday_set_snapshot")?;
    let holiday_behavior = norm("holiday_coverage_behavior_snapshot")?;
    let coverage = norm("coverage_template_name_snapshot")?;
    let position_seed_key = norm("position_seed_key_snapshot")?;
    let position_name = norm("position_name_snapshot")?;
    let position_label = norm("position_display_snapshot")?;
    let shift_name = norm("shift_name_snapshot")?;
    let shift_label = norm("shift_display_snapshot")?;
    let category = norm("shift_category_snapshot")?;
    let color = norm("shift_color_snapshot")?;
    let item = norm("coverage_item_display_snapshot")?;
    let item_key = norm("coverage_item_seed_key_snapshot")?;
    let item_id = norm("coverage_item_id")?;
    let day_type = norm("coverage_day_type_snapshot")?;
    let notes = if context.include_notes {
        norm("notes")?
    } else {
        Cow::Borrowed("")
    };
    // Match the canonical slot interpretation using captured facts alone.
    // Current source edits must never change the historical coverage meaning.
    let custom_holiday = holiday_behavior == "custom";
    if [
        &assignment_id,
        &item_id,
        &employee_id,
        &holiday_id,
        &item_key,
    ]
    .iter()
    .any(|id| id.len() > crate::error::DIAGNOSTIC_SOURCE_ID_BYTES)
        || !usable(&coverage)
        || !usable(&position_name)
        || !usable(&shift_name)
        || (custom_holiday && day_type != "holiday_custom")
        || (!custom_holiday && day_type != weekday.as_str())
    {
        return Err(structural());
    }
    let employee = normalized(
        budget,
        diagnostics,
        employee.into(),
        Some(index),
        "employee",
    )?
    .into_owned();
    let position_id = if context.positions.is_empty() {
        ""
    } else {
        r.try_get::<Option<&str>, _>("shift_position_id")
            .map_err(|_| structural())?
            .unwrap_or_default()
    };
    let key = position_key(
        position_id,
        &position_name,
        Some(&position_seed_key),
        Some(&position_label),
    );
    let position = budget.copy(context.positions.get(&key).map_or(key.2, String::as_str))?;
    let position_title =
        crate::positions::position_title(Some(&position_seed_key), key.1, &position);
    let shift = budget.copy(if usable(&shift_label) {
        &shift_label
    } else {
        &shift_name
    })?;
    let day = budget.copy(weekday.english_label())?;
    let time = budget.derived(format!("{start}–{end}"))?;
    let slot_text = if item_id.is_empty() {
        budget.copy("Extra shift")?
    } else {
        budget.derived(format!("{slot} of {required}"))?
    };
    let actual_start = budget.copy(actual_start)?;
    let actual_end = budget.copy(actual_end)?;
    let state = budget.copy(if open { "Open" } else { "Assigned" })?;
    let paid_text = budget.derived(paid_h_mm(paid)?)?;
    let locked_text = if locked { "Yes" } else { "No" };
    let manual_text = if edited { "Yes" } else { "No" };
    // Charge the same derived text even when a staff copy omits the cells.
    for value in [locked_text, manual_text, source] {
        budget.reserve(value.len())?;
    }
    let flags = if context.staff_copy || !context.compact {
        String::new()
    } else {
        budget.derived(
            [
                if locked { "locked" } else { "" },
                source,
                if edited && source == "generated" {
                    "edited"
                } else {
                    ""
                },
                if open { "open" } else { "" },
            ]
            .into_iter()
            .filter(|v| !v.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        )?
    };
    let mut cell = |lines: &[&str]| budget.compact_cell(context.compact, lines);
    let compact: [String; 10] = [
        cell(&[&date])?,
        cell(&[&day])?,
        cell(&[&holiday])?,
        cell(&[&slot_text])?,
        cell(&[&position])?,
        cell(&[&shift, &time])?,
        cell(&[&actual_start[..16], &actual_end[..16]])?.replace('T', " "),
        cell(&[&employee, &state])?,
        cell(&[&paid_text])?,
        flags,
    ];
    let (detail_key, details) = if context.appendix {
        // Extra shifts have no coverage item and all use slot 1, so key
        // them by assignment to keep same-date extras distinct.
        let detail_key = budget.derived(
            serde_json::to_string(&(
                &date,
                if usable(&item_key) {
                    &item_key
                } else if !item_id.is_empty() {
                    &item_id
                } else {
                    &assignment_id
                },
                slot,
            ))
            .map_err(|_| structural())?,
        )?;
        let fields = [
            ("Assignment ID", assignment_id),
            ("Coverage item ID", item_id),
            ("Coverage item seed", item_key),
            ("Holiday ID", holiday_id),
            ("Assigned employee ID", employee_id),
            ("Employee first-name snapshot", first_snapshot),
            ("Employee last-name snapshot", last_snapshot),
            ("Employee display-name snapshot", display_snapshot),
            ("Coverage item", item),
            ("Coverage day type", day_type),
            (
                "Coverage start-day offset",
                budget.derived(start_offset.to_string())?.into(),
            ),
            (
                "Coverage end-day offset",
                budget.derived(end_offset.to_string())?.into(),
            ),
            ("Holiday coverage behavior", holiday_behavior),
            ("Position name", position_name),
            ("Position label", position_label),
            ("Shift name", shift_name),
            ("Shift label", shift_label),
            ("Shift category", category),
            ("Shift color", color),
            (
                "Recovery required",
                budget.copy(if recovery { "Yes" } else { "No" })?.into(),
            ),
            (
                "Night shift",
                budget.copy(if night { "Yes" } else { "No" })?.into(),
            ),
        ];
        (
            detail_key,
            fields
                .into_iter()
                .map(|(label, value)| DetailField {
                    label,
                    value: value.into_owned(),
                })
                .collect(),
        )
    } else {
        (String::new(), Vec::new())
    };
    let manager_cell = |value: Cow<'_, str>| {
        ExportCell::Text(if context.staff_copy {
            String::new()
        } else {
            value.into_owned()
        })
    };
    let cells = [
        ExportCell::Text(date.into_owned()),
        ExportCell::Text(day),
        ExportCell::Text(holiday.into_owned()),
        manager_cell(holiday_set),
        manager_cell(coverage),
        ExportCell::Text(slot_text),
        ExportCell::Text(position),
        ExportCell::Text(shift),
        ExportCell::Text(time),
        ExportCell::Text(actual_start),
        ExportCell::Text(actual_end),
        ExportCell::Text(employee),
        ExportCell::Text(state),
        ExportCell::Integer(paid),
        ExportCell::Text(paid_text),
        ExportCell::Integer(lunch),
        manager_cell(locked_text.into()),
        manager_cell(source.into()),
        manager_cell(manual_text.into()),
        manager_cell(notes),
    ];
    Ok(ExportRow {
        detail_key,
        print_group: None,
        position_title,
        cells,
        compact: if context.compact {
            compact.into()
        } else {
            Vec::new()
        },
        details,
    })
}
