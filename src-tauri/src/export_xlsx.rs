use crate::{
    error::{AppError, AppResult, ErrorCode},
    export_snapshot::{ExportCell, ExportSnapshot, HEADERS},
    safe_destination::{self, OwnedTemporary},
};
use calamine::{DataRef, DataType, Reader, Xlsx};
use rust_xlsxwriter::{Format, FormatAlign, Workbook};

pub const TABLE_HEADER_ROW: u32 = 7;
pub fn generation_error() -> AppError {
    AppError::new(
        ErrorCode::ExportGenerationFailed,
        "The local document could not be generated. No output was published.",
    )
}
pub fn validation_error() -> AppError {
    AppError::new(
        ErrorCode::ExportValidationFailed,
        "Independent document validation failed. No output was published.",
    )
}
pub fn preflight(snapshot: &ExportSnapshot) -> AppResult<()> {
    if !snapshot.xlsx_available {
        return Err(AppError::new(
            ErrorCode::XlsxTextLimitExceeded,
            "One of the notes or fields in this schedule is too long for an Excel cell (over 32,767 characters). Shorten the longest note before exporting to Excel.",
        ));
    }
    Ok(())
}
pub fn write(snapshot: &ExportSnapshot, temporary: &OwnedTemporary) -> AppResult<()> {
    let mut workbook = Workbook::new();
    // Constant memory scratch is backend-only, owned by tempfile and closed by
    // Workbook drop. Keep it in the selected folder rather than a shared temp dir.
    workbook
        .set_tempdir(temporary.path.parent().ok_or_else(generation_error)?)
        .map_err(|_| generation_error())?;
    let worksheet = workbook
        .add_worksheet_with_constant_memory()
        .map_err(|_| generation_error())?;
    worksheet
        .set_name("Schedule")
        .map_err(|_| generation_error())?;
    let normal = Format::new().set_text_wrap().set_align(FormatAlign::Top);
    let heading = Format::new()
        .set_bold()
        .set_text_wrap()
        .set_background_color("#E2E8F0")
        .set_font_color("#000000");
    // Keep the frozen metadata to six lines. Wrapped text in the narrow
    // date column can otherwise push the scrolling rows off a laptop screen.
    for (row, value) in snapshot.metadata().iter().enumerate() {
        worksheet
            .write_string(row as u32, 0, value)
            .map_err(|_| generation_error())?;
    }
    for (column, &idx) in snapshot.workbook_columns().iter().enumerate() {
        let value = &HEADERS[idx];
        worksheet
            .write_string_with_format(TABLE_HEADER_ROW, column as u16, *value, &heading)
            .map_err(|_| generation_error())?;
    }
    worksheet
        .set_row_height(TABLE_HEADER_ROW, 32)
        .map_err(|_| generation_error())?;
    worksheet
        .set_freeze_panes(TABLE_HEADER_ROW + 1, 0)
        .map_err(|_| generation_error())?;
    worksheet.set_landscape();
    worksheet.set_print_fit_to_pages(1, 0);
    worksheet
        .set_repeat_rows(TABLE_HEADER_ROW, TABLE_HEADER_ROW)
        .map_err(|_| generation_error())?;
    let last_col = snapshot.workbook_columns().len().saturating_sub(1) as u16;
    let last_row = TABLE_HEADER_ROW + snapshot.rows.len() as u32;
    worksheet
        .autofilter(TABLE_HEADER_ROW, 0, last_row, last_col)
        .map_err(|_| generation_error())?;
    let widths = [
        14, 16, 24, 14, 26, 12, 24, 36, 15, 24, 24, 28, 12, 16, 14, 16, 10, 14, 18, 60,
    ];
    for (column, &idx) in snapshot.workbook_columns().iter().enumerate() {
        let width = &widths[idx];
        worksheet
            .set_column_width(column as u16, *width)
            .map_err(|_| generation_error())?;
    }
    for (index, row) in snapshot.rows.iter().enumerate() {
        let row_number = TABLE_HEADER_ROW + 1 + index as u32;
        for (column, &idx) in snapshot.workbook_columns().iter().enumerate() {
            let cell = &row.cells[idx];
            // Explicit literal string API never recognizes formulas or URLs.
            match cell {
                ExportCell::Text(value) => {
                    worksheet
                        .write_string_with_format(row_number, column as u16, value, &normal)
                        .map_err(|_| generation_error())?;
                }
                ExportCell::Integer(value) => {
                    worksheet
                        .write_number_with_format(row_number, column as u16, *value as f64, &normal)
                        .map_err(|_| generation_error())?;
                }
            }
        }
    }
    let has_notes_sheet = !snapshot.staff_copy && !snapshot.schedule_notes.trim().is_empty();
    if has_notes_sheet {
        let notes_sheet = workbook.add_worksheet();
        notes_sheet
            .set_name("Notes")
            .map_err(|_| generation_error())?;
        notes_sheet.set_landscape();
        notes_sheet.set_print_fit_to_pages(1, 0);
        notes_sheet
            .set_column_width(0, 96)
            .map_err(|_| generation_error())?;
        notes_sheet
            .write_string_with_format(0, 0, "Schedule notes", &heading)
            .map_err(|_| generation_error())?;
        notes_sheet
            .write_string_with_format(1, 0, &snapshot.schedule_notes, &normal)
            .map_err(|_| generation_error())?;
    }
    let file = temporary.open_writer()?;
    workbook
        .save_to_writer(file)
        .map_err(|_| generation_error())?;
    // save_to_writer finalizes the ZIP and closes its owned file. Drop scratch
    // streams before the caller's exact-file sync and independent validation.
    drop(workbook);
    Ok(())
}
pub fn validate(snapshot: &ExportSnapshot, temporary: &OwnedTemporary) -> AppResult<()> {
    temporary.verify()?;
    let file =
        safe_destination::open_narrow(&temporary.path, false).map_err(|_| validation_error())?;
    let mut reader = Xlsx::new(file).map_err(|_| validation_error())?;
    let has_notes_sheet = !snapshot.staff_copy && !snapshot.schedule_notes.trim().is_empty();
    let expected_sheets: &[&str] = if has_notes_sheet {
        &["Schedule", "Notes"]
    } else {
        &["Schedule"]
    };
    if reader.sheet_names() != expected_sheets {
        return Err(validation_error());
    }
    // Read the literal value and formula in one pass. The writer emits
    // cells in row order, including a formatted blank for each empty field.
    {
        let mut cells = reader
            .worksheet_cells_reader("Schedule")
            .map_err(|_| validation_error())?;
        let mut read = |row: u32, column: usize| {
            let cell = cells
                .next_cell_with_formula_metadata()
                .map_err(|_| validation_error())?
                .ok_or_else(validation_error)?;
            if cell.pos != (row, column as u32) || cell.formula.is_some() {
                return Err(validation_error());
            }
            Ok(cell.value)
        };
        for (row, value) in snapshot.metadata().iter().enumerate() {
            if read(row as u32, 0)?.get_string() != Some(value.as_str()) {
                return Err(validation_error());
            }
        }
        let columns = snapshot.workbook_columns();
        for (column, &idx) in columns.iter().enumerate() {
            if read(TABLE_HEADER_ROW, column)?.get_string() != Some(HEADERS[idx]) {
                return Err(validation_error());
            }
        }
        for (index, row) in snapshot.rows.iter().enumerate() {
            for (column, &idx) in columns.iter().enumerate() {
                let observed = read(TABLE_HEADER_ROW + 1 + index as u32, column)?;
                let matches = match &row.cells[idx] {
                    ExportCell::Text(value) => {
                        observed.get_string() == Some(value.as_str())
                            || (value.is_empty() && observed.is_empty())
                    }
                    ExportCell::Integer(value) => {
                        observed == DataRef::Int(*value)
                            || observed == DataRef::Float(*value as f64)
                    }
                };
                if !matches {
                    return Err(validation_error());
                }
            }
        }
        if cells
            .next_cell_with_formula_metadata()
            .map_err(|_| validation_error())?
            .is_some()
        {
            return Err(validation_error());
        }
    }
    if has_notes_sheet {
        let mut notes_cells = reader
            .worksheet_cells_reader("Notes")
            .map_err(|_| validation_error())?;
        let mut read_note = |row: u32| {
            let cell = notes_cells
                .next_cell_with_formula_metadata()
                .map_err(|_| validation_error())?
                .ok_or_else(validation_error)?;
            if cell.pos != (row, 0) || cell.formula.is_some() {
                return Err(validation_error());
            }
            Ok(cell.value)
        };
        if read_note(0)?.get_string() != Some("Schedule notes")
            || read_note(1)?.get_string() != Some(snapshot.schedule_notes.as_str())
        {
            return Err(validation_error());
        }
        if notes_cells
            .next_cell_with_formula_metadata()
            .map_err(|_| validation_error())?
            .is_some()
        {
            return Err(validation_error());
        }
    }
    Ok(())
}
