//! Import a schedule kept as an Excel grid: one row per person, one column
//! per date and position codes in the cells. Only cell values and fill
//! colours are read. Comments and notes in the workbook are never opened.
//!
//! Preview runs the whole import in a transaction and rolls it back. Saving
//! runs it again under the schedule write gate and refuses a changed result.
use crate::{
    availability_pto::{
        AvailabilityData, AvailabilityType, CARRIES_OVER, EntryInserts, PtoData, PtoStatus,
    },
    editor_analysis::{self, ImportCheck},
    employees::{
        CreateEmployeeOptions, CreateEmployeeRequest, Employee, EmploymentType, employee_data,
        insert_employees, new_employee,
    },
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::{self, Inputs, arithmetic_error},
    generation_snapshot::GenerationSettingsSnapshot,
    local_values::{ANALYSIS_EMPLOYEE_LIMIT, LocalDate, LocalInterval, Weekday},
    metadata::{MetadataClock, clock_timestamp},
    positions::{self, Position},
    records::ActiveStatus,
    rule_facts::MaterialFacts,
    schedule_assignments::{
        GeneratedEmployee, GeneratedSchedulePlan, PlannedAssignment, ValidatedCoverageSlot,
        check_plan_size, store_imported_plan,
    },
    schedule_sources::ActiveEmployees,
    schedule_write::SCHEDULE_WRITES,
    schedules::Schedule,
    scheduling_rules::ORTHO_OR_POSITION_SEED,
    shift_templates::{self, ShiftTemplate},
    text::{NAME_SCALAR_LIMIT, name_key, normalize_required_text, stable_text_order_key},
    workbook::{self, Refused},
};
use calamine::{DataRef, Dimensions, Reader, SheetType, SheetVisible, Xlsx};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::{
    cell::OnceCell,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
    io::Cursor,
    ops::Range,
};

const CELL_LIMIT: usize = 200_000;
const ROW_LIMIT: u32 = 300;
const COLUMN_LIMIT: u32 = 128;
const HEADER_ROWS: u32 = 30;
const SHEET_LIMIT: usize = 20;
const SUGGESTION_LIMIT: usize = 5;
const PROJECT_SEED: &str = "position_project";
const NIGHT_SEED: &str = "position_midnight_night_shift";
const MONTHS: [&str; 12] = [
    "JANUARY",
    "FEBRUARY",
    "MARCH",
    "APRIL",
    "MAY",
    "JUNE",
    "JULY",
    "AUGUST",
    "SEPTEMBER",
    "OCTOBER",
    "NOVEMBER",
    "DECEMBER",
];

fn import_error(message: &'static str) -> AppError {
    AppError::new(ErrorCode::InvalidSchedule, message)
}
fn unreadable() -> AppError {
    import_error("Could not read this workbook. Choose an unencrypted XLSX file.")
}
fn choices_changed() -> AppError {
    import_error("The name matches no longer fit this sheet. Match the names again.")
}
fn stale() -> AppError {
    AppError::new(
        ErrorCode::StaleRevision,
        "The staff list, positions or schedule settings changed. Review the import again.",
    )
}

// ---------------------------------------------------------------------------
// Reading the grid

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum Fill {
    #[default]
    Plain,
    Blue,
    Grey,
}

#[derive(Clone, Default)]
struct Cell {
    text: String,
    date: Option<LocalDate>,
    /// How a date, time, TRUE or error reads. Excel often made it from a code
    /// such as "7-3", so a day lists it as unknown.
    shown: String,
    fill: Fill,
    /// A light shade, which rows and columns also use as decoration.
    pale: bool,
}
impl Cell {
    /// A day number shown through a date format is dated 1900 or 1904.
    fn real_date(&self) -> Option<LocalDate> {
        self.date.filter(|d| d.year() > 1904)
    }
}

#[derive(Default)]
struct Grid {
    cells: HashMap<(u32, u32), Cell>,
    last_row: u32,
}
impl Grid {
    fn get(&self, row: u32, col: u32) -> Option<&Cell> {
        self.cells.get(&(row, col))
    }
    fn text(&self, row: u32, col: u32) -> &str {
        self.get(row, col).map_or("", |c| c.text.as_str())
    }
}

/// Collapse whitespace and keep one extra character to detect overlong cells.
/// Many cells can refer to the same long string in an Excel workbook.
fn clip(text: &str) -> String {
    let mut out = String::new();
    let mut written = 0;
    let mut space = false;
    for c in text.chars() {
        if c.is_whitespace() {
            space = written > 0;
            continue;
        }
        if space {
            out.push(' ');
            written += 1;
            if written > NAME_SCALAR_LIMIT {
                break;
            }
            space = false;
        }
        out.push(c);
        written += 1;
        if written > NAME_SCALAR_LIMIT {
            break;
        }
    }
    out
}

/// The schedule's colour legend: blue marks a day off, grey marks a day the
/// person is unavailable. Other fills are decoration. True marks a pale shade,
/// such as Excel's BDD7EE and E7E6E6. Purple and paler tints stay decoration.
fn classify_fill(fill: Option<&calamine::Fill>) -> (Fill, bool) {
    let Some(color) = fill.filter(|f| f.is_visible()).and_then(|f| f.get_color()) else {
        return (Fill::Plain, false);
    };
    let (r, g, b) = (
        i32::from(color.red),
        i32::from(color.green),
        i32::from(color.blue),
    );
    let spread = r.max(g).max(b) - r.min(g).min(b);
    let average = (r + g + b) / 3;
    if b > 150 && b > r + 40 && b > g && g >= r {
        (Fill::Blue, b <= r + 60)
    } else if spread < 16 && average > 64 && average < 230 {
        (Fill::Grey, false)
    } else if spread < 4 && (230..=235).contains(&average) {
        (Fill::Grey, true)
    } else {
        (Fill::Plain, false)
    }
}

fn cell_value(value: &DataRef<'_>) -> Cell {
    let text = |text: String| Cell {
        text,
        ..Cell::default()
    };
    let shown = |shown: String| Cell {
        shown,
        ..Cell::default()
    };
    // A slash would part the day and month into two codes.
    let dated = |date: LocalDate| Cell {
        date: Some(date),
        shown: format!("{} {}", &MONTHS[date.month() as usize - 1][..3], date.day()),
        ..Cell::default()
    };
    match value {
        DataRef::String(s) => text(clip(s)),
        DataRef::SharedString(s) => text(clip(s)),
        DataRef::Int(i) => text(i.to_string()),
        DataRef::Float(f) if f.fract() == 0.0 && f.abs() < 1e9 => text((*f as i64).to_string()),
        DataRef::Float(f) => text(clip(&f.to_string())),
        DataRef::DateTime(d) if d.is_datetime() && d.as_f64() >= 1.0 => {
            let (y, m, day, ..) = d.to_ymd_hms_milli();
            LocalDate::from_parts(i64::from(y), i64::from(m), i64::from(day))
                .map_or_else(|_| shown(format!("{y}-{m:02}-{day:02}")), dated)
        }
        // A time of day, or hours and minutes.
        DataRef::DateTime(d) => {
            let minutes = (d.as_f64() * 1440.0).round() as i64;
            shown(format!("{:02}{:02}", minutes / 60, minutes % 60))
        }
        DataRef::DateTimeIso(s) => s
            .get(..10)
            .and_then(|v| LocalDate::parse(v).ok())
            .map_or_else(|| shown(clip(s)), dated),
        DataRef::DurationIso(s) => shown(clip(s)),
        DataRef::Bool(b) => shown(b.to_string().to_uppercase()),
        // The error's own text, such as #N/A, would also part into codes.
        DataRef::Error(_) => shown("Error".to_owned()),
        DataRef::Empty => Cell::default(),
    }
}

type Book<'a> = Xlsx<Cursor<&'a [u8]>>;

fn read_grid(book: &mut Book<'_>, name: &str) -> AppResult<Grid> {
    let mut reader = book
        .worksheet_cells_reader(name)
        .map_err(|_| unreadable())?;
    let fills: Vec<(Fill, bool)> = reader
        .styles()
        .iter()
        .map(|s| classify_fill(s.fill.as_ref()))
        .collect();
    let mut grid = Grid::default();
    let mut seen = 0usize;
    while let Some((cell, style)) = reader.next_cell_with_style_id().map_err(|_| unreadable())? {
        seen += 1;
        if seen > CELL_LIMIT {
            return Err(import_error(
                "This sheet exceeds 200,000 cells, including formatted blanks. Copy just the schedule grid to a new sheet.",
            ));
        }
        let (row, col) = cell.get_position();
        let mut value = cell_value(cell.get_value());
        if row >= ROW_LIMIT || col >= COLUMN_LIMIT {
            // Excel often extends empty formatting well beyond the schedule.
            if value.text.is_empty() && value.shown.is_empty() {
                continue;
            }
            return Err(import_error(
                "Keep the schedule within the first 300 rows and 128 columns. This sheet has values outside that range.",
            ));
        }
        (value.fill, value.pale) = fills.get(style).copied().unwrap_or_default();
        if value.text.is_empty() && value.shown.is_empty() && value.fill == Fill::Plain {
            continue;
        }
        grid.last_row = grid.last_row.max(row);
        grid.cells.insert((row, col), value);
    }
    Ok(grid)
}

struct Day {
    date: LocalDate,
    text: String,
    /// False when the text only shows a date, time, TRUE or error.
    typed: bool,
    fill: Fill,
    pale: bool,
}
impl Day {
    /// A displayed value or a clipped prefix can look exactly like a code.
    fn can_be_code(&self) -> bool {
        self.typed && self.text.chars().count() <= NAME_SCALAR_LIMIT
    }
}
struct Person {
    label: String,
    days: Vec<Day>,
}
struct Parsed {
    sheet: String,
    dates: Vec<LocalDate>,
    people: Vec<Person>,
    /// Rows below the dates that no person was read from, numbered as in Excel.
    left_out: Vec<(u32, Vec<Day>)>,
}

struct Header {
    row: u32,
    first_col: u32,
    days: Vec<i64>,
}
impl Header {
    fn cols(&self) -> Range<u32> {
        self.first_col..self.first_col + self.days.len() as u32
    }
}

fn day_number(cell: &Cell) -> Option<i64> {
    if let Some(date) = cell.date {
        return Some(date.day());
    }
    let text = cell.text.trim();
    if text.is_empty() || text.len() > 2 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok().filter(|d| (1..=31).contains(d))
}

/// The longest run of at least seven day numbers in a row. Keep Excel dates
/// together across typed day numbers so header_dates can reject gaps.
fn day_run(grid: &Grid, row: u32) -> Option<Header> {
    let dated = |col| grid.get(row, col).and_then(Cell::real_date).is_some();
    let mut best: Option<Header> = None;
    let mut col = 0;
    while col < COLUMN_LIMIT {
        let Some(first) = grid.get(row, col).and_then(day_number) else {
            col += 1;
            continue;
        };
        let mut days = vec![first];
        let mut dated_through = col;
        let mut next = col + 1;
        while next < COLUMN_LIMIT {
            let Some(day) = grid.get(row, next).and_then(day_number) else {
                break;
            };
            let previous = days[days.len() - 1];
            if next > dated_through && day != previous + 1 && !(day == 1 && previous >= 28) {
                // Column A can hold a month title above the names. It
                // cannot start a broken run because names must go first.
                if next == 1 {
                    break;
                }
                // A number beside the grid can be a total. Only bridge a
                // break between real dates in this continuous row of days.
                if !(col..next).any(dated) {
                    break;
                }
                let Some(last) = (next..COLUMN_LIMIT)
                    .take_while(|&c| grid.get(row, c).and_then(day_number).is_some())
                    .filter(|&c| dated(c))
                    .last()
                else {
                    break;
                };
                dated_through = last;
            }
            days.push(day);
            next += 1;
        }
        if days.len() >= 7 && best.as_ref().is_none_or(|b| days.len() > b.days.len()) {
            best = Some(Header {
                row,
                first_col: col,
                days,
            });
        }
        col = next;
    }
    best
}

/// The longest run near the top, and the upper one of two as long.
fn find_header(grid: &Grid) -> Option<Header> {
    (0..HEADER_ROWS.min(grid.last_row + 1))
        .rev()
        .filter_map(|row| day_run(grid, row))
        .max_by_key(|h| h.days.len())
}

fn weekday_label(text: &str) -> Option<&'static [Weekday]> {
    use Weekday::{Friday, Monday, Saturday, Sunday, Thursday, Tuesday, Wednesday};
    let label = text.trim().trim_end_matches('.').to_ascii_uppercase();
    let days: &'static [Weekday] = match label.as_str() {
        "SU" | "SUN" | "SUNDAY" => &[Sunday],
        "M" | "MO" | "MON" | "MONDAY" => &[Monday],
        "T" => &[Tuesday, Thursday],
        "TU" | "TUE" | "TUES" | "TUESDAY" => &[Tuesday],
        "W" | "WE" | "WED" | "WEDNESDAY" => &[Wednesday],
        "TH" | "THU" | "THUR" | "THURS" | "THURSDAY" | "R" => &[Thursday],
        "F" | "FR" | "FRI" | "FRIDAY" => &[Friday],
        "S" => &[Saturday, Sunday],
        "SA" | "SAT" | "SATURDAY" => &[Saturday],
        _ => return None,
    };
    Some(days)
}

fn month_label(text: &str) -> Option<i64> {
    let word: String = text
        .trim()
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect::<String>()
        .to_ascii_uppercase();
    if word.len() < 3 {
        return None;
    }
    MONTHS
        .iter()
        .position(|m| m.starts_with(&word))
        .map(|i| i as i64 + 1)
}

/// Months named by a whole word, so "Marlene" is not March, each with the day
/// written after it.
fn named_months(text: &str) -> Vec<(i64, Option<i64>)> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(char::is_alphabetic) {
        let start = &rest[at..];
        let end = start
            .find(|c: char| !c.is_alphabetic())
            .unwrap_or(start.len());
        let word = start[..end].to_uppercase();
        rest = &start[end..];
        let Some(month) = MONTHS
            .iter()
            .position(|m| *m == word || m[..3] == word || (word == "SEPT" && *m == "SEPTEMBER"))
        else {
            continue;
        };
        let day: String = rest
            .trim_start_matches([' ', '.'])
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        let day = day.parse().ok().filter(|d| (1..=31).contains(d));
        found.push((month as i64 + 1, day));
    }
    found
}

fn weekday_heading(label: &str) -> bool {
    let label = label.trim_end_matches(':');
    label.is_empty()
        || name_heading(label)
        || [
            "day",
            "days",
            "date",
            "dates",
            "weekday",
            "weekdays",
            "dow",
            "day of week",
            "days of week",
            "day of the week",
            "days of the week",
        ]
        .iter()
        .any(|heading| label.eq_ignore_ascii_case(heading))
}

/// Find weekday headings above or below the day numbers. A few alike are
/// more likely a person's codes, because M is also the code for Midnight.
fn weekday_row(
    grid: &Grid,
    header: &Header,
    row: u32,
    label_col: u32,
) -> Option<Vec<(usize, &'static [Weekday])>> {
    if !weekday_heading(grid.text(row, label_col)) {
        return None;
    }
    let mut labels = Vec::new();
    let mut texts = BTreeSet::new();
    for (i, col) in header.cols().enumerate() {
        let text = grid.text(row, col);
        if !text.is_empty() {
            labels.push((i, weekday_label(text)?));
            texts.insert(text);
        }
    }
    (labels.len() >= 7 && texts.len() >= 5).then_some(labels)
}

/// Keep the dates that agree with the most of what the sheet says. When it
/// says nothing, every one stays.
fn prefer(fits: &mut Vec<Vec<LocalDate>>, agrees: impl Fn(&[LocalDate]) -> usize) {
    if fits.len() < 2 {
        return;
    }
    let scores: Vec<_> = fits.iter().map(|d| agrees(d)).collect();
    let best = scores.iter().copied().max();
    let mut scores = scores.into_iter();
    fits.retain(|_| scores.next() == best);
}

/// Match a whole date token so an ID or a shift such as 7-3 is not a date.
fn caption_date(word: &str) -> Option<LocalDate> {
    if !(6..=10).contains(&word.len()) {
        return None;
    }
    if word.len() == 10 && word.as_bytes()[4] == b'-' {
        return LocalDate::parse(word).ok();
    }
    let separator = if word.contains('/') { '/' } else { '-' };
    let (month, rest) = word.split_once(separator)?;
    let (day, year) = rest.split_once(separator)?;
    if !(1..=2).contains(&month.len())
        || !(1..=2).contains(&day.len())
        || !matches!(year.len(), 2 | 4)
        || ![month, day, year]
            .iter()
            .all(|s| s.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let year = year.parse::<i64>().ok()? + if year.len() == 2 { 2000 } else { 0 };
    LocalDate::from_parts(year, month.parse().ok()?, day.parse().ok()?).ok()
}

/// Keep 20xx year hints, including compact labels like Jan2026. For a
/// caption with a date range, the first date can identify the grid start.
fn title_hints(text: &str) -> (BTreeSet<i64>, Option<LocalDate>) {
    let mut years = text
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| s.len() == 4 && s.starts_with("20"))
        .filter_map(|s| s.parse().ok())
        .collect::<BTreeSet<_>>();
    let mut first = None;
    for date in text
        .split(|c: char| c.is_whitespace() || matches!(c, '–' | '—'))
        .filter_map(|word| caption_date(word.trim_matches([',', ':', ';', '(', ')', '[', ']'])))
    {
        first.get_or_insert(date);
        if (2000..2100).contains(&date.year()) {
            years.insert(date.year());
        }
    }
    (years, first)
}

/// A caption can span cells or repeat across a merged range.
fn month_year(months: &[(i64, Option<i64>)], years: &BTreeSet<i64>) -> Option<(i64, i64)> {
    let year = *years.first()?;
    let month = months.first()?.0;
    (years.len() == 1 && months.iter().all(|&(m, _)| m == month)).then_some((year, month))
}

fn ends_people(label: &str) -> bool {
    let first_word = label.split(|c: char| !c.is_alphanumeric()).next();
    first_word.is_some_and(|w| w.eq_ignore_ascii_case("open")) || label.contains('=')
}

/// A missing result or an out-of-order date can split a single heading.
/// Check for staff entries that importing just the longer side would drop.
fn split_header(grid: &Grid, header: &Header, label_col: u32) -> bool {
    let cols = header.cols();
    let populated = |col: &u32| {
        grid.get(header.row, *col)
            .is_some_and(|cell| !cell.text.is_empty() || !cell.shown.is_empty())
    };
    let before = (1..cols.start).rev().find(populated);
    let after = (cols.end..COLUMN_LIMIT).find(populated);
    [before, after].into_iter().flatten().any(|col| {
        let Some(date) = grid.get(header.row, col).and_then(Cell::real_date) else {
            return false;
        };
        let edge = col.clamp(cols.start, cols.end - 1);
        let check = if col == cols.end {
            // day_run already includes consecutive dates. A date just
            // before the run, on the other hand, can be a month title.
            col..col + 1
        } else {
            let gap = (col.min(edge) + 1)..col.max(edge);
            let edge_date = grid.get(header.row, edge).and_then(Cell::real_date);
            if gap.is_empty()
                || !date
                    .add_days(i64::from(edge) - i64::from(col))
                    .is_ok_and(|d| {
                        d.day() == header.days[(edge - cols.start) as usize]
                            && edge_date.is_none_or(|known| d == known)
                    })
            {
                return false;
            }
            gap
        };
        // The name column identifies sparse rows too, unless it falls in
        // the gap itself. Then require entries on both sides of the gap.
        let named = label_col < col.min(edge);
        for row in header.row + 1..=grid.last_row {
            let label = grid.text(row, label_col);
            if named && ends_people(label) {
                break;
            }
            let marked = |c| {
                grid.get(row, c).is_some_and(|cell| {
                    !cell.text.is_empty()
                        || (cell.shown.is_empty() && cell.fill != Fill::Plain && !cell.pale)
                })
            };
            if !check.clone().any(marked) {
                continue;
            }
            let staff_row = if named {
                !weekday_heading(label) && label.chars().any(char::is_alphabetic)
            } else {
                marked(col) && cols.clone().any(marked)
            };
            if staff_row {
                return true;
            }
        }
        false
    })
}

/// A real date in the header fixes the calendar for all its columns.
/// Infer the month and year from labels and nearby dates only for a row
/// of day numbers.
fn header_dates(
    grid: &Grid,
    header: &Header,
    label_col: u32,
    sheet: &str,
    today: LocalDate,
) -> AppResult<Vec<LocalDate>> {
    let cols = header.cols();
    if split_header(grid, header, label_col) {
        return Err(import_error(
            "A date is missing or out of order above schedule entries. Check the dates or recalculate the workbook in Excel and save it before importing.",
        ));
    }
    let real_date = |row, col| grid.get(row, col).and_then(Cell::real_date);
    let nonconsecutive = || {
        import_error(
            "The dates in the header are not consecutive. Check the day, month and year in each column.",
        )
    };
    // A header can mix day numbers and real dates. All real dates have
    // to point to the same first day even when numbers fall between them.
    let dates_on = |row| {
        cols.clone()
            .enumerate()
            .filter_map(|(i, col)| Some((i, real_date(row, col)?)))
            .collect::<Vec<_>>()
    };
    let real = dates_on(header.row);
    if let Some(&(offset, first)) = real.first()
        && real
            .iter()
            .any(|&(i, date)| date.days_since(first) != (i - offset) as i64)
    {
        return Err(nonconsecutive());
    }
    if real.len() == header.days.len() {
        return Ok(real.into_iter().map(|(_, date)| date).collect());
    }
    let mut weekdays: Vec<(usize, &'static [Weekday])> = Vec::new();
    let mut months: Vec<(usize, i64)> = Vec::new();
    for row in header.row.saturating_sub(3)..header.row {
        let found: Vec<_> = cols
            .clone()
            .enumerate()
            .filter_map(|(i, c)| Some((i, weekday_label(grid.text(row, c))?)))
            .collect();
        if found.len() >= 3 {
            weekdays.extend(found);
        }
        months.extend(
            cols.clone()
                .enumerate()
                .filter_map(|(i, c)| Some((i, month_label(grid.text(row, c))?))),
        );
    }
    let dates_from = |start: LocalDate| {
        header
            .days
            .iter()
            .enumerate()
            .map(|(i, &day)| start.add_days(i as i64).ok().filter(|d| d.day() == day))
            .collect::<Option<Vec<_>>>()
    };
    let labels_match = |dates: &[LocalDate]| {
        weekdays
            .iter()
            .all(|&(i, allowed)| allowed.contains(&dates[i].weekday()))
            && months.iter().all(|&(i, m)| dates[i].month() == m)
    };
    let wrong_labels = || {
        import_error(
            "Could not work out the dates. Check the month and weekday labels above the day numbers.",
        )
    };
    if let Some(&(offset, first)) = real.first() {
        let dates = first
            .subtract_days(offset as i64)
            .ok()
            .and_then(dates_from)
            .ok_or_else(nonconsecutive)?;
        return labels_match(&dates)
            .then_some(dates)
            .ok_or_else(wrong_labels);
    }
    let mut hints = BTreeSet::new();
    let mut named = Vec::new();
    let mut pairs = BTreeSet::new();
    let mut captions = Vec::new();
    let mut add_title = |text: &str, above: bool| {
        let (years, date) = title_hints(text);
        captions.extend(date);
        // With other words and no year, "May" can be a name.
        if !above || !years.is_empty() || text.chars().all(char::is_alphabetic) {
            let months = named_months(text);
            pairs.extend(month_year(&months, &years));
            if above {
                named.extend(months);
            } else {
                // Any month in the sheet name or the corner counts.
                named.extend(months.into_iter().map(|(month, _)| (month, None)));
            }
        }
        hints.extend(years);
    };
    add_title(sheet, false);
    add_title(grid.text(header.row, header.first_col - 1), false);
    let mut titles = Vec::new();
    titles.extend(real_date(header.row, header.first_col - 1));
    for ((row, _), cell) in &grid.cells {
        if *row < header.row {
            add_title(&cell.text, true);
            titles.extend(cell.real_date());
        }
    }
    // A January label can refer to the end of a December schedule. Each
    // day 1 after the first column gives a possible offset into the grid.
    let month_offsets: Vec<_> = header
        .days
        .iter()
        .enumerate()
        .skip(1)
        .filter_map(|(i, &day)| (day == 1).then_some(i as i64))
        .collect();
    let earlier_starts = |first: LocalDate| {
        month_offsets
            .iter()
            .filter_map(move |&offset| first.subtract_days(offset).ok())
    };
    let mut starts = BTreeSet::new();
    for year in (today.year() - 1..=today.year() + 2).chain(hints.iter().copied()) {
        for month in 1..=12 {
            if let Ok(start) = LocalDate::from_parts(year, month, header.days[0]) {
                starts.insert(start);
            }
        }
    }
    for &year in &hints {
        if let Ok(january) = LocalDate::from_parts(year, 1, 1) {
            starts.extend(earlier_starts(january));
        }
    }
    // Excel stores "March 2027" as the first of that month. Any other title
    // date must match the start. Index only the dates each title can support.
    // Match stored Excel dates before dates written in text.
    let title_matches = [(titles, true), (captions, false)].map(|(dates, stored)| {
        let mut matches = BTreeMap::new();
        for title in dates {
            if title.day() == 1 && (stored || header.days[0] != 1) {
                if let Ok(start) =
                    LocalDate::from_parts(title.year(), title.month(), header.days[0])
                {
                    *matches.entry(start).or_insert(0) += 1;
                }
                for start in earlier_starts(title) {
                    *matches.entry(start).or_insert(0) += 1;
                }
            } else if title.day() == header.days[0] {
                *matches.entry(title).or_insert(0) += 1;
            }
        }
        starts.extend(matches.keys().copied());
        matches
    });
    // A code such as 7-3 on the first person's row can be an Excel date.
    // Accept sparse dates only on a heading, never as that person's shifts.
    let mut below_dates = dates_on(header.row + 1);
    if below_dates.len() < header.days.len()
        && !weekday_heading(grid.text(header.row + 1, label_col))
    {
        below_dates.clear();
    }
    for &(i, date) in &below_dates {
        if let Ok(start) = date.subtract_days(i as i64) {
            starts.insert(start);
        }
    }
    let mut fits: Vec<_> = starts
        .into_iter()
        .filter_map(dates_from)
        .filter(|dates| labels_match(dates))
        .collect();
    let ends = |d: &[LocalDate]| (d[0], d[d.len() - 1]);
    prefer(&mut fits, |d| {
        let (s, e) = ends(d);
        usize::from(hints.contains(&s.year()) || hints.contains(&e.year()))
    });
    if !below_dates.is_empty() {
        prefer(&mut fits, |dates| {
            below_dates
                .iter()
                .filter(|&&(i, date)| dates[i] == date)
                .count()
        });
    }
    if let Some(below) = weekday_row(grid, header, header.row + 1, label_col) {
        prefer(&mut fits, |dates| {
            below
                .iter()
                .filter(|&&(i, allowed)| allowed.contains(&dates[i].weekday()))
                .count()
        });
    }
    for matches in title_matches {
        if !matches.is_empty() {
            prefer(&mut fits, |dates| {
                matches.get(&dates[0]).copied().unwrap_or(0)
            });
        }
    }
    if months.is_empty() {
        prefer(&mut fits, |dates| {
            named
                .iter()
                .filter(|&&(month, day)| match day {
                    Some(day) => (dates[0].month(), dates[0].day()) == (month, day),
                    None => dates.iter().any(|d| d.month() == month),
                })
                .count()
        });
    }
    // Match January 2026 as a pair, even if December is also named.
    // Count each month once, regardless of how many days it covers.
    if !pairs.is_empty() {
        prefer(&mut fits, |dates| {
            dates
                .iter()
                .enumerate()
                .filter(|&(i, d)| {
                    (i == 0 || d.day() == 1) && pairs.contains(&(d.year(), d.month()))
                })
                .count()
        });
    } else if hints.len() == 1 && !named.is_empty() {
        let named_months: BTreeSet<_> = named.iter().map(|&(month, _)| month).collect();
        prefer(&mut fits, |dates| {
            usize::from(
                dates
                    .iter()
                    .any(|d| hints.contains(&d.year()) && named_months.contains(&d.month())),
            )
        });
    }
    // A sheet may store only the first weekday and calculate the rest with
    // formulas that have no cached value. Use that hint after dated labels.
    if let Some(row) = header.row.checked_sub(1) {
        let first = grid.text(row, header.first_col);
        if first.trim_end_matches('.').len() >= 3
            && let Some(allowed) = weekday_label(first)
        {
            prefer(&mut fits, |d| {
                usize::from(allowed.contains(&d[0].weekday()))
            });
        }
    }
    // For "Dec 2020 - Jan 2021", adjacent winters match only one year.
    if hints.len() > 1 {
        prefer(&mut fits, |dates| {
            let (s, e) = ends(dates);
            usize::from(
                s.year() != e.year() && hints.contains(&s.year()) && hints.contains(&e.year()),
            )
        });
    }
    fits.into_iter()
        .min_by_key(|d| {
            let (s, e) = ends(d);
            let distance = if today < s {
                s.days_since(today)
            } else if today > e {
                today.days_since(e)
            } else {
                0
            };
            (distance, s)
        })
        .ok_or_else(wrong_labels)
}

/// Excel keeps the value of merged cells in the first one. Days merged along
/// one row all hold it.
fn fill_merged(grid: &mut Grid, header: &Header, merged: Vec<Dimensions>) {
    let cols = header.cols();
    for range in merged {
        let (row, first) = range.start;
        if row <= header.row || range.end.0 != row || !cols.contains(&first) {
            continue;
        }
        let Some(value) = grid.get(row, first).cloned() else {
            continue;
        };
        for col in first + 1..cols.end.min(range.end.1 + 1) {
            let cell = grid.cells.entry((row, col)).or_default();
            if cell.text.is_empty() && cell.shown.is_empty() {
                cell.text.clone_from(&value.text);
                cell.shown.clone_from(&value.shown);
            }
            if cell.fill == Fill::Plain {
                (cell.fill, cell.pale) = (value.fill, value.pale);
            }
        }
    }
}

/// Whether a row of day numbers below the header, `again`, shows the same
/// dates. Check real dates, adjacent weekday headings and the month and year
/// in the titles above it.
fn same_dates(
    grid: &Grid,
    header: &Header,
    dates: &[LocalDate],
    again: &Header,
    last_group_row: u32,
    label_col: u32,
) -> bool {
    let shown = |month: i64| dates.iter().any(|d| d.month() == month);
    let shown_pair = |pair| dates.iter().any(|d| (d.year(), d.month()) == pair);
    let weekdays_match = |row| {
        weekday_row(grid, header, row, label_col).is_none_or(|labels| {
            labels
                .iter()
                .all(|&(i, allowed)| allowed.contains(&dates[i].weekday()))
        })
    };
    let mut numbered = false;
    again.first_col == header.first_col
        && again.days == header.days
        && header.cols().zip(dates).all(|(col, date)| {
            let stored = grid.get(again.row, col).and_then(Cell::real_date);
            numbered |= stored.is_none();
            stored.is_none_or(|d| d == *date)
        })
        && (!numbered || (weekdays_match(again.row - 1) && weekdays_match(again.row + 1)))
        && (last_group_row + 1..=again.row).all(|row| {
            // Titles can sit above the names or above the day columns. On
            // the repeated header itself the days were checked by position.
            let end = if row == again.row {
                header.first_col
            } else {
                header.cols().end
            };
            let titles = (0..end).filter_map(|col| grid.get(row, col));
            let mut row_months = Vec::new();
            let mut row_years = BTreeSet::new();
            for title in titles {
                let (years, caption) = title_hints(&title.text);
                if let Some(date) = title.real_date().or(caption) {
                    // A long grid can include both July 4 and August 4.
                    // A title naming the start must match the first one.
                    let start =
                        date.day() == dates[0].day() && (caption.is_some() || date.day() != 1);
                    if !shown_pair((date.year(), date.month()))
                        || (numbered && start && date != dates[0])
                    {
                        return false;
                    }
                }
                let months = named_months(&title.text);
                // January 2026 is not in a December 2026 – January 2027 grid.
                if month_year(&months, &years).is_some_and(|pair| !shown_pair(pair)) {
                    return false;
                }
                row_months.extend(months);
                row_years.extend(years);
            }
            row_years
                .iter()
                .all(|year| dates.iter().any(|d| d.year() == *year))
                && row_months.iter().all(|&(month, _)| shown(month))
                && month_year(&row_months, &row_years).is_none_or(shown_pair)
                && (row == again.row
                    || header
                        .cols()
                        .all(|col| month_label(grid.text(row, col)).is_none_or(shown)))
        })
}

fn name_heading(label: &str) -> bool {
    [
        "name",
        "full name",
        "employee name",
        "employee",
        "staff name",
        "staff",
    ]
    .iter()
    .any(|heading| label.eq_ignore_ascii_case(heading))
}

/// A team name beside a date or month and year above another date row is a caption.
/// Keep it in the title range checked by same_dates, even when merged.
fn month_caption(grid: &Grid, header: &Header, row: u32) -> bool {
    let mut previous = "";
    let mut words = 0usize;
    let mut months = Vec::new();
    let mut years = BTreeSet::new();
    let mut dated = false;
    for cell in header.cols().filter_map(|col| grid.get(row, col)) {
        if !cell.shown.is_empty() {
            return false;
        }
        let text = cell.text.as_str();
        if text.is_empty() || text == previous {
            continue;
        }
        if dated || text.len() < 3 {
            return false;
        }
        previous = text;
        // Inside the work columns require a date on its own. A note beside
        // a code can also mention a date.
        if words == 0 && caption_date(text).is_some() {
            dated = true;
            continue;
        }
        // Count letters and numbers separately so Jan2026, Jan 2026 and a
        // month and year in two cells all have exactly two parts.
        words += text
            .split(|c: char| !c.is_alphabetic())
            .chain(text.split(|c: char| !c.is_ascii_digit()))
            .filter(|part| !part.is_empty())
            .count();
        if words > 2 {
            return false;
        }
        years.extend(title_hints(text).0);
        months.extend(named_months(text));
    }
    (dated || (words == 2 && month_year(&months, &years).is_some()))
        && day_run(grid, row + 1).is_some_and(|next| next.first_col == header.first_col)
}

/// A second header can lack a full week when Excel hasn't saved formula
/// results. A lone date without a name heading can just be an annotation.
fn conflicting_dates(
    grid: &Grid,
    header: &Header,
    dates: &[LocalDate],
    row: u32,
    label: &str,
) -> bool {
    if !label.is_empty() && !name_heading(label) {
        return false;
    }
    let mut dated = 0;
    let mut conflict = false;
    for (col, &expected) in header.cols().zip(dates) {
        let Some(cell) = grid.get(row, col) else {
            continue;
        };
        if let Some(date) = cell.real_date() {
            dated += 1;
            conflict |= date != expected;
        } else if (!cell.text.is_empty() || !cell.shown.is_empty()) && day_number(cell).is_none() {
            return false;
        }
    }
    conflict && (dated > 1 || !label.is_empty())
}

/// A row of nothing but times or dates, such as hours, is not a person's.
fn marks_days(days: &[Day]) -> bool {
    days.iter()
        .any(|d| d.typed || (d.text.is_empty() && d.fill != Fill::Plain))
}

/// The days a row fills in.
fn read_days(grid: &Grid, header: &Header, dates: &[LocalDate], row: u32) -> Vec<Day> {
    let days: Vec<Day> = header
        .cols()
        .zip(dates)
        .filter_map(|(col, &date)| {
            let cell = grid.get(row, col)?;
            let typed = !cell.text.is_empty();
            let text = if typed { &cell.text } else { &cell.shown };
            Some(Day {
                date,
                text: text.clone(),
                typed,
                fill: cell.fill,
                pale: cell.pale,
            })
        })
        .collect();
    if marks_days(&days) { days } else { Vec::new() }
}

/// A pale shade is decoration when it runs down most of a column, such as a
/// weekend, or along most of a row, such as every other person's. A few cells
/// can differ: one is highlighted or cleared, or holds a stronger colour.
fn drop_shading(people: &mut Vec<Person>, dates: &[LocalDate]) {
    let most = |part: usize, whole: usize| part * 4 >= whole * 3;
    // Totals, which are numbers without a fill, say nothing about a shade.
    let mut rows = 0;
    let mut columns = BTreeMap::new();
    for person in people.iter() {
        let mut counts = false;
        // read_days yields at most one cell per date in this row.
        for day in &person.days {
            if day.fill != Fill::Plain {
                *columns.entry(day.date).or_default() += 1;
                counts = true;
            } else if !counts && day.typed {
                counts = day.text.contains(char::is_alphabetic);
            }
        }
        rows += usize::from(counts);
    }
    columns.retain(|_, count| rows > 1 && most(*count, rows));
    for person in people.iter_mut() {
        let clear = |day: &mut Day| {
            if day.pale {
                (day.fill, day.pale) = (Fill::Plain, false);
            }
        };
        person
            .days
            .iter_mut()
            .filter(|d| columns.contains_key(&d.date))
            .for_each(clear);
        let days = &person.days;
        let pale = days.iter().filter(|d| d.pale).count();
        let strong = days
            .iter()
            .filter(|d| d.fill != Fill::Plain && !d.pale && !columns.contains_key(&d.date))
            .count();
        let has_code = |pale: bool| {
            days.iter().any(|d| {
                d.pale == pale
                    && d.can_be_code()
                    && !matches!(code_key(&d.text).as_str(), "OFF" | "PTO")
            })
        };
        // Codes that all stand outside the shade mean it marks a long leave.
        if most(pale, dates.len() - columns.len() - strong) && (has_code(true) || !has_code(false))
        {
            person.days.iter_mut().for_each(clear);
        }
        person
            .days
            .retain(|d| !d.text.is_empty() || d.fill != Fill::Plain);
    }
    people.retain(|p| marks_days(&p.days));
}

fn parse_grid(
    book: &mut Book<'_>,
    mut grid: Grid,
    header: Header,
    sheet: &str,
    today: LocalDate,
) -> AppResult<Parsed> {
    if header.first_col == 0 {
        return Err(import_error(
            "Put the names in the column just left of the first day.",
        ));
    }
    // A position or department can sit between the names and the dates.
    // Unlabeled grids put the names immediately to the left of the dates.
    let label_col = (0..header.first_col)
        .rfind(|&col| name_heading(grid.text(header.row, col)))
        .unwrap_or(header.first_col - 1);
    let dates = header_dates(&grid, &header, label_col, sheet, today)?;
    // Finding merged cells scans the worksheet again. Only a usable
    // schedule header needs that second pass.
    let merged = book
        .merge_cells_by_sheet_name(sheet)
        .map_err(|_| unreadable())?;
    fill_merged(&mut grid, &header, merged);
    let mut people = Vec::new();
    let mut left_out = Vec::new();
    let mut blanks = 0;
    let mut ended = false;
    let mut last_group_row = header.row;
    for row in header.row + 1..=grid.last_row {
        let label = grid.text(row, label_col);
        // Open shifts, totals and the colour legend follow the people.
        if ends_people(label) {
            break;
        }
        // The dates again, above another group, or the weekdays below them.
        let again = day_run(&grid, row).filter(|r| header.cols().contains(&r.first_col));
        let header_row = again.is_some() || weekday_row(&grid, &header, row, label_col).is_some();
        if let Some(again) = again {
            if !ended && !same_dates(&grid, &header, &dates, &again, last_group_row, label_col) {
                // Another schedule. Its shifts must not land on these dates.
                ended = true;
            }
            // Excel can turn a run of shift codes into dates too. Keep the
            // boundary, but flag any work codes elsewhere on a named row.
            if ended && !weekday_heading(label) && label.chars().any(char::is_alphabetic) {
                let mut codes = read_days(&grid, &header, &dates, row);
                codes.retain(|d| d.typed && d.text.chars().any(char::is_alphabetic));
                if !codes.is_empty() {
                    left_out.push((row + 1, codes));
                }
            }
            last_group_row = row;
        } else if conflicting_dates(&grid, &header, &dates, row, label) {
            ended = true;
            continue;
        }
        if header_row || month_caption(&grid, &header, row) {
            // A date and weekday heading can both leave the name blank.
            blanks = 0;
            continue;
        }
        if label.is_empty() {
            blanks += 1;
            ended |= blanks == 2;
        } else {
            blanks = 0;
        }
        let mut days = read_days(&grid, &header, &dates, row);
        if days.is_empty() {
            continue;
        }
        if ended
            || label.chars().count() > NAME_SCALAR_LIMIT
            || name_key(label).chars().count() > NAME_SCALAR_LIMIT
            || !label.chars().any(char::is_alphabetic)
        {
            // Totals and legends are coloured too, so only their codes count.
            for day in &mut days {
                day.fill = Fill::Plain;
            }
            left_out.push((row + 1, days));
        } else {
            last_group_row = row;
            people.push(Person {
                label: label.to_owned(),
                days,
            });
        }
    }
    drop_shading(&mut people, &dates);
    if people.is_empty() {
        return Err(import_error("No names were found below the day numbers."));
    }
    Ok(Parsed {
        sheet: sheet.to_owned(),
        dates,
        people,
        left_out,
    })
}

/// Without a sheet name, use the first sheet that reads as a schedule grid.
fn parse_book(
    bytes: &[u8],
    sheet: Option<&str>,
    today: LocalDate,
) -> AppResult<(Vec<String>, Parsed)> {
    workbook::check(bytes).map_err(|refused| match refused {
        Refused::TooLarge => import_error("Choose an Excel file under 2 MB with less in it."),
        Refused::Unreadable => unreadable(),
    })?;
    let mut book: Book<'_> = Xlsx::new(Cursor::new(bytes)).map_err(|_| unreadable())?;
    let sheets: Vec<String> = book
        .sheets_metadata()
        .iter()
        .filter(|s| s.typ == SheetType::WorkSheet && s.visible == SheetVisible::Visible)
        .map(|s| s.name.clone())
        .collect();
    if sheets.len() > SHEET_LIMIT {
        return Err(import_error(
            "This workbook has more than 20 visible sheets. Hide the ones you don't need and choose the file again.",
        ));
    }
    let mut missing_header = false;
    let mut read_error = None;
    let mut grid_error = None;
    for name in &sheets {
        if sheet.is_some_and(|selected| selected != name) {
            continue;
        }
        let grid = match read_grid(&mut book, name) {
            Ok(grid) => grid,
            Err(e) => {
                read_error.get_or_insert((name, e));
                continue;
            }
        };
        let Some(header) = find_header(&grid) else {
            missing_header = true;
            continue;
        };
        match parse_grid(&mut book, grid, header, name, today) {
            Ok(parsed) => return Ok((sheets, parsed)),
            Err(e) => {
                grid_error.get_or_insert((name, e));
            }
        }
    }
    // A cover sheet without dates should not hide a grid or size error.
    let (name, mut error) = if let Some((name, error)) = grid_error.or(read_error) {
        (Some(name.as_str()), error)
    } else if missing_header {
        let error = import_error(if sheet.is_none() && sheets.len() > 1 {
            "No visible sheet has seven consecutive days in a row within the first 30 rows. If the dates use formulas, recalculate the workbook in Excel and save it before importing."
        } else {
            "No row of seven consecutive days was found in the first 30 rows. If the dates use formulas, recalculate the workbook in Excel and save it before importing."
        });
        (sheet, error)
    } else {
        return Err(import_error(if sheet.is_some() {
            "That sheet is not in the workbook. Choose the file again."
        } else {
            "This workbook has no visible worksheets."
        }));
    };
    if let Some(name) = name.filter(|_| sheets.len() > 1) {
        error.context.diagnostics = Some(serde_json::json!({ "sheet": name }));
    }
    Err(error)
}

// ---------------------------------------------------------------------------
// Cell codes

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
enum DayKind {
    Shift,
    DayOff,
    Unavailable,
    Off,
    Unknown,
}

struct Classified {
    kind: DayKind,
    positions: Vec<usize>,
    unknown: Vec<String>,
    shared: Vec<String>,
}

fn usable_position(p: &Position) -> bool {
    p.data.active_status == ActiveStatus::Active && p.archived_at.is_none()
}
fn usable_template(t: &ShiftTemplate) -> bool {
    t.data.active_status == ActiveStatus::Active && t.archived_at.is_none()
}

/// Keep ambiguous codes in the lookup. Removing one would let a shorter
/// match win, for example "OR" inside a shared "ORTHO & OR".
struct Codes {
    positions: HashMap<String, Option<usize>>,
    max_bytes: usize,
}

fn code_map(positions: &[Position]) -> Codes {
    let mut map = HashMap::new();
    for (i, p) in positions.iter().enumerate() {
        if !usable_position(p) {
            continue;
        }
        for name in positions::import_names(p) {
            let entry = map.entry(code_key(name)).or_insert(Some(i));
            if *entry != Some(i) {
                *entry = None;
            }
        }
    }
    // Allow a trailing T and reserve space for OFF and PTO.
    let max_bytes = map.keys().map(String::len).max().unwrap_or(0).max(2) + 1;
    Codes {
        positions: map,
        max_bytes,
    }
}

/// Separators that part codes in a cell, as in "T1/T4".
const SEPARATORS: [char; 6] = ['/', '\\', '+', ',', '&', ';'];

/// Codes compare without case or spaces, so "ortho&or" names "ORTHO & OR".
fn code_key(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(char::to_uppercase)
        .collect()
}

#[derive(Clone, Copy)]
enum Code<'a> {
    Position(usize),
    Shared(&'a str),
    Off,
    Pto,
}

/// Try every possible end before deciding whether a separator is part of
/// the label. In "ORTHO & OR T4" the first code ends after OR, not at &.
fn longest<'a>(text: &str, codes: &'a Codes, key: &mut String) -> Option<(Code<'a>, usize)> {
    key.clear();
    let mut best = None;
    for (at, c) in text.char_indices() {
        if (SEPARATORS.contains(&c) || c.is_whitespace() || c == '-')
            && let Some(code) = read_code(key, codes)
        {
            best = Some((code, at));
        }
        if !c.is_whitespace() {
            key.extend(c.to_uppercase());
        }
        if key.len() > codes.max_bytes {
            return best;
        }
    }
    read_code(key, codes)
        .map(|code| (code, text.len()))
        .or(best)
}

/// A cell can list several codes, as in the doubles "T1/T4", "T2 + T5" or
/// "T3 & T4", and each becomes its own shift. Names that hold a separator,
/// such as "ORTHO & OR", still match. Codes split only by spaces or hyphens,
/// as in "T3-T5", count only when every word is a code, so a note such as
/// "T1 per Jane" is reported, not read as T1. A code ending in T, such as
/// T1T, is that position. Codes come first, then the fill colour, then OFF.
fn classify(day: &Day, codes: &Codes) -> Classified {
    let text = day.text.as_str();
    if !text.is_empty() && !day.can_be_code() {
        return Classified {
            kind: DayKind::Unknown,
            positions: Vec::new(),
            unknown: vec![text.to_uppercase()],
            shared: Vec::new(),
        };
    }
    let mut positions = Vec::new();
    let mut unknown = Vec::new();
    let mut shared = Vec::new();
    let mut pto = false;
    let mut key = String::new();
    let mut found = Vec::new();
    let mut rest = text;
    'parts: while !rest.is_empty() {
        let part = rest;
        found.clear();
        loop {
            if let Some((code, end)) = longest(rest, codes, &mut key) {
                found.push(code);
                rest = &rest[end..];
            }
            let Some(c) = rest.chars().next() else {
                break;
            };
            if SEPARATORS.contains(&c) {
                rest = &rest[c.len_utf8()..];
                break;
            }
            if c.is_whitespace() || c == '-' {
                rest = &rest[c.len_utf8()..];
                continue;
            }
            // Keep "T1 per Jane" together but still read T4 after a slash.
            let (tail, next) = rest.split_once(SEPARATORS).unwrap_or((rest, ""));
            let end = part.len() - rest.len() + tail.len();
            unknown.push(part[..end].trim().to_uppercase());
            rest = next;
            continue 'parts;
        }
        // A space- or hyphen-separated part must resolve as a whole.
        let before = shared.len();
        for code in &found {
            if let Code::Shared(key) = code {
                shared.push((*key).to_owned());
            }
        }
        if shared.len() != before {
            continue;
        }
        for &code in &found {
            match code {
                // A code written twice, as in "T1/T1", is one shift.
                Code::Position(i) if positions.contains(&i) => {}
                Code::Position(i) => positions.push(i),
                Code::Off | Code::Shared(_) => {}
                Code::Pto => pto = true,
            }
        }
    }
    let kind = if !positions.is_empty() {
        DayKind::Shift
    } else if !shared.is_empty() {
        DayKind::Unknown
    } else if pto || day.fill == Fill::Blue {
        DayKind::DayOff
    } else if day.fill == Fill::Grey {
        DayKind::Unavailable
    } else if unknown.is_empty() {
        DayKind::Off
    } else {
        DayKind::Unknown
    };
    if matches!(kind, DayKind::DayOff | DayKind::Unavailable) {
        unknown.clear();
    }
    Classified {
        kind,
        positions,
        unknown,
        shared,
    }
}

fn read_code<'a>(key: &str, codes: &'a Codes) -> Option<Code<'a>> {
    let position = codes.positions.get_key_value(key).or_else(|| {
        key.strip_suffix('T')
            .filter(|k| !k.is_empty())
            .and_then(|k| codes.positions.get_key_value(k))
    });
    match (position, key) {
        // Leave markers and a position with the same code are ambiguous.
        // The manager must resolve them before we schedule work or time off.
        (Some((name, _)), "OFF" | "PTO") => Some(Code::Shared(name)),
        (Some((_, Some(i))), _) => Some(Code::Position(*i)),
        (Some((name, None)), _) => Some(Code::Shared(name)),
        (None, "OFF") => Some(Code::Off),
        (None, "PTO") => Some(Code::Pto),
        _ => None,
    }
}

fn position_label(p: &Position) -> String {
    let label = positions::position_label(
        p.seed_key.as_deref(),
        &p.data.name,
        p.data.display_label.as_deref(),
    );
    positions::code_and_name(
        label,
        positions::position_name(p.seed_key.as_deref(), &p.data.name),
    )
}

// ---------------------------------------------------------------------------
// Name matching

/// Drop notes in parentheses and a short capitalised suffix such as "-PRN".
fn clean_label(label: &str) -> String {
    let mut out = String::new();
    let mut depth = 0u32;
    for c in label.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    let trimmed = out.trim();
    if let Some((name, suffix)) = trimmed.rsplit_once('-') {
        let suffix = suffix.trim();
        if !name.trim().is_empty()
            && (1..=6).contains(&suffix.len())
            && suffix
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            && suffix.chars().any(|c| c.is_ascii_uppercase())
        {
            return name.trim().to_owned();
        }
    }
    trimmed.to_owned()
}

struct Named {
    id: String,
    first: String,
    last: String,
    display: String,
    full: String,
    initials: String,
    fields: OnceCell<Vec<Vec<char>>>,
}
impl Named {
    fn new(id: &str, first: &str, last: &str, display: &str) -> Self {
        let first = name_key(first);
        let last = name_key(last);
        Self {
            id: id.to_owned(),
            initials: first.chars().take(1).chain(last.chars().take(1)).collect(),
            full: format!("{first} {last}"),
            display: name_key(display),
            fields: OnceCell::new(),
            first,
            last,
        }
    }
    // Exact and remembered names skip fuzzy matching entirely. Other rows
    // share the same character arrays, including when display equals full.
    fn fields(&self) -> &[Vec<char>] {
        self.fields.get_or_init(|| {
            let names = [&self.first, &self.display, &self.full, &self.last];
            names
                .iter()
                .enumerate()
                .filter(|(i, name)| !names[..*i].contains(name))
                .map(|(_, name)| name.chars().collect())
                .collect()
        })
    }
    fn same(&self, key: &str) -> bool {
        key == self.first || key == self.display || key == self.full
    }
}

fn label_keys(label: &str) -> Vec<String> {
    let mut keys = vec![name_key(label)];
    let clean = name_key(&clean_label(label));
    if !clean.is_empty() && clean != keys[0] {
        keys.push(clean);
    }
    keys
}

/// The one active employee whose first name, display name or full name is
/// this label, if exactly one is. A cleaned label can cut "MARY-ANN" short.
fn same_name<'a>(key: &str, staff: &'a [Named]) -> Option<&'a str> {
    let mut found = staff.iter().filter(|s| s.same(key));
    let first = found.next()?;
    found.next().is_none().then_some(first.id.as_str())
}

#[derive(Default)]
struct NameComparison {
    used: Vec<bool>,
    matched: Vec<char>,
}
impl NameComparison {
    fn jaro_winkler(&mut self, a: &[char], b: &[char]) -> f64 {
        if a.is_empty() || b.is_empty() {
            return 0.0;
        }
        let window = (a.len().max(b.len()) / 2).saturating_sub(1);
        let used = &mut self.used;
        used.clear();
        used.resize(b.len(), false);
        let a_matches = &mut self.matched;
        a_matches.clear();
        for (i, &ca) in a.iter().enumerate() {
            let low = i.saturating_sub(window);
            let high = (i + window + 1).min(b.len());
            if let Some(j) = (low..high).find(|&j| !used[j] && b[j] == ca) {
                used[j] = true;
                a_matches.push(ca);
            }
        }
        if a_matches.is_empty() {
            return 0.0;
        }
        let b_matches = b
            .iter()
            .zip(used.iter())
            .filter(|(_, u)| **u)
            .map(|(c, _)| *c);
        let half_transpositions = a_matches
            .iter()
            .zip(b_matches)
            .filter(|(x, y)| **x != *y)
            .count();
        let m = a_matches.len() as f64;
        let t = (half_transpositions / 2) as f64;
        let jaro = (m / a.len() as f64 + m / b.len() as f64 + (m - t) / m) / 3.0;
        let prefix = a.iter().zip(b).take(4).take_while(|(x, y)| x == y).count();
        jaro + prefix as f64 * 0.1 * (1.0 - jaro)
    }
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum Reason {
    Saved,
    SameName,
    Initials,
    Prefix,
    Similar,
}
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Tier {
    Saved,
    SameName,
    Suggested,
    Possible,
    None,
}
#[derive(Serialize)]
struct Suggestion {
    employee_id: String,
    reason: Reason,
}
#[derive(Serialize)]
struct Match {
    tier: Tier,
    employee_id: Option<String>,
    suggestions: Vec<Suggestion>,
}

fn match_label(label: &str, staff: &[Named], links: &HashMap<String, String>) -> Match {
    let only = |tier, reason, id: &str| Match {
        tier,
        employee_id: Some(id.to_owned()),
        suggestions: vec![Suggestion {
            employee_id: id.to_owned(),
            reason,
        }],
    };
    let keys = label_keys(label);
    if let Some(id) = links.get(&keys[0])
        && staff.iter().any(|s| s.id == *id)
    {
        return only(Tier::Saved, Reason::Saved, id);
    }
    if let Some(id) = same_name(&keys[0], staff) {
        return only(Tier::SameName, Reason::SameName, id);
    }
    let initials: Vec<String> = keys
        .iter()
        .filter(|k| !k.contains(' '))
        .map(|k| k.chars().filter(|c| c.is_alphabetic()).collect::<String>())
        .filter(|letters| letters.chars().count() == 2)
        .collect();
    let chars: Vec<Vec<char>> = keys.iter().map(|k| k.chars().collect()).collect();
    let mut found: Vec<(Reason, f64, &str)> = Vec::new();
    let mut comparison = NameComparison::default();
    for s in staff {
        let fields = s.fields();
        let mut score = 0.0_f64;
        for key in &chars {
            for field in fields {
                score = score.max(comparison.jaro_winkler(key, field));
            }
        }
        let reason = if keys.iter().any(|k| s.same(k)) {
            Reason::SameName
        } else if initials.contains(&s.initials) {
            Reason::Initials
        } else if chars
            .iter()
            .any(|k| k.len() >= 2 && fields.iter().any(|f| f.starts_with(k)))
        {
            Reason::Prefix
        } else if score >= 0.9 {
            Reason::Similar
        } else {
            continue;
        };
        found.push((reason, score, s.id.as_str()));
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)).then(a.2.cmp(b.2)));
    let tier = match found.len() {
        0 => Tier::None,
        1 => Tier::Suggested,
        _ => Tier::Possible,
    };
    Match {
        tier,
        employee_id: (found.len() == 1).then(|| found[0].2.to_owned()),
        suggestions: found
            .into_iter()
            .take(SUGGESTION_LIMIT)
            .map(|(reason, _, id)| Suggestion {
                employee_id: id.to_owned(),
                reason,
            })
            .collect(),
    }
}

// ---------------------------------------------------------------------------
// Shared reads

async fn today(tx: &mut Transaction<'_, Sqlite>) -> AppResult<LocalDate> {
    let today: String = sqlx::query_scalar("SELECT date('now','localtime')")
        .fetch_one(&mut **tx)
        .await?;
    LocalDate::parse(&today)
}

async fn active_staff(
    tx: &mut Transaction<'_, Sqlite>,
    adding: usize,
) -> AppResult<Vec<EmployeeOut>> {
    let rows = sqlx::query_as::<_, EmployeeOut>(
        "SELECT id,first_name,last_name,display_name FROM employees
         WHERE active_status='active' AND archived_at IS NULL LIMIT ?",
    )
    .bind((ANALYSIS_EMPLOYEE_LIMIT + 1) as i64)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() + adding > ANALYSIS_EMPLOYEE_LIMIT {
        return Err(import_error(
            "This would put more than 1,000 people on the staff list.",
        ));
    }
    Ok(rows)
}

async fn read_links(tx: &mut Transaction<'_, Sqlite>) -> AppResult<HashMap<String, String>> {
    Ok(
        sqlx::query_as::<_, (String, String)>(
            "SELECT label_key,employee_id FROM import_name_links",
        )
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .collect(),
    )
}

// ---------------------------------------------------------------------------
// Reading a workbook for the name matching step

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadRequest {
    workbook: Vec<u8>,
    sheet: Option<String>,
}
#[derive(Serialize)]
pub struct Workbook {
    sheets: Vec<String>,
    sheet: String,
    reference_date: String,
    start_date: String,
    end_date: String,
    people: Vec<PersonOut>,
    unknown_codes: Vec<String>,
    /// Codes on the sheet that more than one position goes by.
    shared_codes: Vec<String>,
    /// Rows with codes that no person was read from, numbered as in Excel.
    unread_rows: Vec<u32>,
    employees: Vec<EmployeeOut>,
}
#[derive(Serialize)]
struct PersonOut {
    label: String,
    days: Vec<DayOut>,
    matched: Match,
}
#[derive(Serialize)]
struct DayOut {
    date: String,
    text: String,
    kind: DayKind,
}
#[derive(Serialize, sqlx::FromRow)]
struct EmployeeOut {
    id: String,
    first_name: String,
    last_name: String,
    display_name: String,
}
impl EmployeeOut {
    fn named(&self) -> Named {
        Named::new(
            &self.id,
            &self.first_name,
            &self.last_name,
            &self.display_name,
        )
    }
}

pub async fn read(pool: &SqlitePool, request: ReadRequest) -> AppResult<Workbook> {
    let mut tx = pool.begin().await?;
    let today = today(&mut tx).await?;
    let positions = positions::validate_positions(&mut tx).await?;
    let staff = active_staff(&mut tx, 0).await?;
    let links = read_links(&mut tx).await?;
    tx.rollback().await?;
    tauri::async_runtime::spawn_blocking(move || {
        read_workbook(request, today, positions, staff, links)
    })
    .await
    .map_err(|_| unreadable())?
}

fn read_workbook(
    request: ReadRequest,
    today: LocalDate,
    positions: Vec<Position>,
    mut staff: Vec<EmployeeOut>,
    links: HashMap<String, String>,
) -> AppResult<Workbook> {
    let (sheets, parsed) = parse_book(&request.workbook, request.sheet.as_deref(), today)?;
    staff.sort_by_cached_key(|e| (stable_text_order_key(&e.display_name), e.id.clone()));
    let codes = code_map(&positions);
    let named: Vec<Named> = staff.iter().map(EmployeeOut::named).collect();
    let mut unknown = BTreeSet::new();
    let mut shared_codes = BTreeSet::new();
    let people = parsed
        .people
        .into_iter()
        .map(|person| PersonOut {
            matched: match_label(&person.label, &named, &links),
            label: person.label,
            days: person
                .days
                .into_iter()
                .map(|day| {
                    let c = classify(&day, &codes);
                    unknown.extend(c.unknown);
                    shared_codes.extend(c.shared);
                    DayOut {
                        date: day.date.format(),
                        text: day.text,
                        kind: c.kind,
                    }
                })
                .collect(),
        })
        .collect();
    let unread_rows = parsed
        .left_out
        .iter()
        .filter(|(_, days)| {
            days.iter().any(|day| {
                let cell = classify(day, &codes);
                matches!(cell.kind, DayKind::Shift | DayKind::DayOff) || !cell.shared.is_empty()
            })
        })
        .map(|&(row, _)| row)
        .collect();
    Ok(Workbook {
        sheets,
        sheet: parsed.sheet,
        reference_date: today.format(),
        start_date: parsed.dates[0].format(),
        end_date: parsed.dates[parsed.dates.len() - 1].format(),
        people,
        shared_codes: shared_codes.into_iter().collect(),
        unknown_codes: unknown.into_iter().collect(),
        unread_rows,
        employees: staff,
    })
}

// ---------------------------------------------------------------------------
// Preview and import

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    #[serde(skip_serializing)]
    workbook: Vec<u8>,
    sheet: String,
    /// Keep day-only headers on the same dates if a review crosses midnight.
    reference_date: String,
    name: String,
    people: Vec<Choice>,
    new_employees: Vec<NewEmployee>,
}
/// The dates of one sheet row, split between the people they belong to.
/// Dates left out are not imported.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Choice {
    person: usize,
    parts: Vec<Part>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Part {
    target: Target,
    dates: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Target {
    Employee(String),
    New(usize),
}
impl Target {
    fn employee_id<'a>(&'a self, new_rows: &'a [Employee]) -> &'a str {
        match self {
            Self::Employee(id) => id,
            Self::New(i) => &new_rows[*i].id,
        }
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NewEmployee {
    first_name: String,
    last_name: String,
    employment_type: EmploymentType,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Confirm {
    request: Request,
    token: String,
}

#[derive(Serialize)]
pub struct Preview {
    token: String,
    matched_employees: Vec<EmployeeOut>,
    start_date: String,
    end_date: String,
    assigned: usize,
    open: usize,
    extras: usize,
    days_off: usize,
    unavailable: usize,
    new_employees: usize,
    people: Vec<PersonSummary>,
    issues: Vec<Issue>,
    remembered: Vec<Remembered>,
    forgotten: Vec<String>,
}
#[derive(Serialize)]
struct PersonSummary {
    person: usize,
    label: String,
    employees: Vec<String>,
    shifts: usize,
    days_off: usize,
    unavailable: usize,
}
#[derive(Clone, Copy, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum IssueKind {
    NotImported,
    NoShiftTime,
    NoCoverage,
    UnknownCode,
    SharedCode,
    Warning,
}
#[derive(Serialize)]
struct Issue {
    person: usize,
    label: String,
    /// Whose day it is, given only when the row is split between people.
    employee: Option<String>,
    date: String,
    text: String,
    kind: IssueKind,
    position: Option<String>,
    codes: Vec<String>,
}
#[derive(Serialize)]
struct Remembered {
    label: String,
    employee: String,
}

struct Job {
    person: usize,
    date: LocalDate,
    employee: String,
    kind: DayKind,
    positions: Vec<usize>,
}
#[derive(Clone, Copy)]
struct Placed {
    employee: usize,
    person: usize,
    date: LocalDate,
    interval: LocalInterval,
}
struct TimeOff {
    employee: usize,
    person: usize,
    kind: DayKind,
    start: LocalDate,
    end: LocalDate,
    /// Partial day: hours left free before or after a shift.
    times: Option<(String, String)>,
    /// A day in two parts counts once, on its first part.
    days: usize,
}
struct Draft {
    start: LocalDate,
    end: LocalDate,
    snapshot: GenerationSettingsSnapshot,
    employees: ActiveEmployees,
    coverage: Vec<(ValidatedCoverageSlot, Option<Placed>)>,
    extras: Vec<(ValidatedCoverageSlot, Placed)>,
    /// Days off and unavailable days, in sheet order: (employee, person,
    /// kind, date).
    marked_days: Vec<(usize, usize, DayKind, LocalDate)>,
    /// Shifts that could not be added: (person, date, position, no coverage).
    no_time: Vec<(usize, LocalDate, String, bool)>,
}

/// Review needs a copy for its savepoint. Confirmation can move the slots.
fn imported_plan(
    name: String,
    (start, end): (LocalDate, LocalDate),
    snapshot: GenerationSettingsSnapshot,
    employees: &ActiveEmployees,
    coverage: impl Iterator<Item = (ValidatedCoverageSlot, Option<Placed>)>,
    extras: impl Iterator<Item = (ValidatedCoverageSlot, Placed)>,
) -> AppResult<GeneratedSchedulePlan> {
    let assign = |slot, placed: Option<Placed>| -> AppResult<PlannedAssignment> {
        Ok(PlannedAssignment {
            slot,
            employee: placed
                .map(|p| GeneratedEmployee::from_active(employees, p.employee))
                .transpose()?,
        })
    };
    Ok(GeneratedSchedulePlan {
        name,
        start_date: start.format(),
        end_date: end.format(),
        notes: None,
        snapshot,
        assignments: coverage
            .map(|(slot, p)| assign(slot, p))
            .collect::<AppResult<_>>()?,
        extras: extras
            .map(|(slot, p)| assign(slot, Some(p)))
            .collect::<AppResult<_>>()?,
    })
}

fn to_json<T: Serialize + ?Sized>(value: &T) -> AppResult<String> {
    serde_json::to_string(value).map_err(|_| arithmetic_error())
}

#[derive(Default)]
struct DayPosition<'a> {
    free: VecDeque<usize>,
    /// The first template and its start day offset, even after it fills.
    shift: Option<(&'a str, i64)>,
    first_extra: Option<usize>,
}

/// Fill coverage shifts first. Project days and shifts with no free coverage
/// line become extra shifts, timed by that day's coverage for the position,
/// else its most common coverage shift, else a shift named after it.
fn place(
    inputs: Inputs,
    jobs: &[Job],
    positions: &[Position],
    templates: &[ShiftTemplate],
    start: LocalDate,
    end: LocalDate,
) -> AppResult<Draft> {
    let Inputs {
        rules: inputs,
        snapshot,
        ..
    } = inputs;
    // Preflight has validated the rule budgets. The review below builds its
    // own indexes for the actual imported shifts, including extra shifts.
    drop(inputs.indexes);
    let staff: HashMap<&str, usize> = inputs
        .employees
        .iter()
        .enumerate()
        .map(|(i, e)| (e.id.as_str(), i))
        .collect();
    let mut lines = BTreeMap::<(LocalDate, &str), DayPosition<'_>>::new();
    let mut first_of_day: BTreeMap<LocalDate, usize> = BTreeMap::new();
    let mut counts: BTreeMap<(&str, (&str, i64)), usize> = BTreeMap::new();
    for (i, slot) in inputs.slots.iter().enumerate() {
        let s = slot.slot.structure();
        let position = s.shift_position_id.as_str();
        let shift = (
            s.shift_template_id.as_str(),
            s.coverage_start_offset_snapshot,
        );
        let line = lines.entry((slot.date, position)).or_default();
        line.free.push_back(i);
        line.shift.get_or_insert(shift);
        first_of_day.entry(slot.date).or_insert(i);
        *counts.entry((position, shift)).or_default() += 1;
    }
    let mut common: BTreeMap<&str, ((&str, i64), usize)> = BTreeMap::new();
    for (&(position, shift), &n) in &counts {
        let best = common.entry(position).or_insert((shift, n));
        if n > best.1 {
            *best = (shift, n);
        }
    }
    let usable: HashMap<_, _> = templates
        .iter()
        .filter(|t| usable_template(t))
        .map(|t| (t.id.as_str(), t))
        .collect();
    // A position with no coverage can recur across the entire sheet.
    // Remember missing matches too, preserving the template list's order.
    let mut by_name = HashMap::new();
    let mut coverage: Vec<Option<Placed>> = vec![None; inputs.slots.len()];
    let mut extras: Vec<(ValidatedCoverageSlot, Placed)> = Vec::new();
    let mut no_time = Vec::new();
    let mut marked_days = Vec::new();
    for job in jobs {
        let employee = *staff.get(job.employee.as_str()).ok_or_else(stale)?;
        match job.kind {
            DayKind::Shift => {
                for &p in &job.positions {
                    let position = &positions[p];
                    let placed = |interval| Placed {
                        employee,
                        person: job.person,
                        date: job.date,
                        interval,
                    };
                    let key = (job.date, position.id.as_str());
                    let line = lines.entry(key).or_default();
                    if position.seed_key.as_deref() != Some(PROJECT_SEED)
                        && let Some(i) = line.free.pop_front()
                    {
                        coverage[i] = Some(placed(inputs.slots[i].interval));
                        continue;
                    }
                    let shift = line
                        .shift
                        .and_then(|(id, offset)| Some((*usable.get(id)?, offset)))
                        .or_else(|| {
                            let &((id, offset), _) = common.get(key.1)?;
                            Some((*usable.get(id)?, offset))
                        })
                        .or_else(|| {
                            *by_name.entry(p).or_insert_with(|| {
                                let name = positions::position_name(
                                    position.seed_key.as_deref(),
                                    &position.data.name,
                                )
                                .to_lowercase();
                                let named = templates.iter().find(|t| {
                                    // T1 must not pick a T10 template.
                                    usable_template(t)
                                        && t.data
                                            .name
                                            .to_lowercase()
                                            .strip_prefix(&name)
                                            .is_some_and(|rest| {
                                                !rest.starts_with(char::is_alphanumeric)
                                            })
                                })?;
                                Some((named, 0))
                            })
                        });
                    let Some((template, start_offset)) = shift else {
                        no_time.push((job.person, job.date, position_label(position), false));
                        continue;
                    };
                    // An extra shift takes the day's coverage facts from a
                    // coverage shift. A day without coverage has none.
                    let Some(base) = first_of_day.get(&job.date) else {
                        no_time.push((job.person, job.date, position_label(position), true));
                        continue;
                    };
                    // The review savepoint includes every extra before rules
                    // can block any of them. Stop at the same limit as storage.
                    check_plan_size(coverage.len() + extras.len() + 1)?;
                    let (slot, interval) = if let Some(i) = line.first_extra {
                        // Timing and snapshots depend only on this date and
                        // position. Each placement still belongs to its own cell.
                        let (slot, prior) = &extras[i];
                        (slot.clone(), prior.interval)
                    } else {
                        line.first_extra = Some(extras.len());
                        ValidatedCoverageSlot::extra(
                            &inputs.slots[*base].slot,
                            position,
                            template,
                            start_offset,
                        )?
                    };
                    extras.push((slot, placed(interval)));
                }
            }
            DayKind::DayOff | DayKind::Unavailable => {
                marked_days.push((employee, job.person, job.kind, job.date));
            }
            DayKind::Off | DayKind::Unknown => {}
        }
    }
    Ok(Draft {
        start,
        end,
        snapshot,
        coverage: inputs
            .slots
            .into_iter()
            .zip(coverage)
            .map(|(slot, placed)| (slot.slot, placed))
            .collect(),
        employees: inputs.employees,
        extras,
        marked_days,
        no_time,
    })
}

// Only dates marked on the sheet can produce new leave. None means no
// existing entry, Some(false) a partial day and Some(true) a whole day.
type MarkedDays<'a> = HashMap<&'a str, BTreeMap<LocalDate, Option<bool>>>;

async fn existing_leave<'a>(
    tx: &mut Transaction<'_, Sqlite>,
    draft: &'a Draft,
) -> AppResult<MarkedDays<'a>> {
    let mut days = MarkedDays::new();
    for &(employee, _, _, date) in &draft.marked_days {
        days.entry(&draft.employees[employee].id)
            .or_default()
            .insert(date, None);
    }
    if days.is_empty() {
        return Ok(days);
    }
    let ids = crate::schedule_sources::json_ids(days.keys().copied())?;
    let mut query = sqlx::QueryBuilder::<Sqlite>::new("");
    let mut rows = query
        .push(format!(
            "SELECT employee_id,start_date,end_date,is_full_day,{CARRIES_OVER} FROM pto_entries
         WHERE archived_at IS NULL AND active_status='active'
           AND employee_id IN (SELECT value FROM json_each(?1))
           AND status IN ('requested','approved') AND start_date<=?2 AND end_date>=?3
         UNION ALL
         SELECT employee_id,start_date,end_date,is_full_day,{CARRIES_OVER} FROM availability_entries
         WHERE archived_at IS NULL AND active_status='active'
           AND employee_id IN (SELECT value FROM json_each(?1))
           AND entry_type IN ('unavailable','hard_block') AND start_date<=?2 AND end_date>=?3"
        ))
        .build_query_as::<(String, String, String, bool, bool)>()
        .bind(ids)
        .bind(draft.end.format())
        .bind(draft.start.carry_in_start().format())
        .fetch(&mut **tx);
    while let Some((employee, from, through, whole, overnight)) = rows.try_next().await? {
        let first = LocalDate::parse(&from)?;
        let last = LocalDate::parse(&through)?.add_days(i64::from(overnight))?;
        if first <= last
            && let Some(marked) = days.get_mut(employee.as_str())
        {
            for (_, held) in marked.range_mut(first..=last) {
                *held = Some(whole || held.unwrap_or(false));
            }
        }
    }
    Ok(days)
}

/// The marked days off and unavailable days, without the hours covered by the
/// shifts that are kept.
fn time_off(
    draft: &Draft,
    kept: &[Placed],
    mut existing: MarkedDays<'_>,
) -> AppResult<Vec<TimeOff>> {
    if existing.is_empty() {
        return Ok(Vec::new());
    }
    let mut busy: HashMap<usize, Vec<LocalInterval>> = HashMap::new();
    for p in kept {
        busy.entry(p.employee).or_default().push(p.interval);
    }
    for shifts in busy.values_mut() {
        shifts.sort_by_key(|s| s.start());
    }
    let mut time_off: Vec<TimeOff> = Vec::new();
    // Two sheet rows connected to one person can both mark the same day.
    // Record it once, from the first row.
    for &(employee, person, kind, date) in &draft.marked_days {
        let Some(held) = existing
            .get_mut(draft.employees[employee].id.as_str())
            .and_then(|dates| dates.remove(&date))
        else {
            continue;
        };
        if held == Some(true) {
            continue;
        }
        // A night shift can run into the morning of a day off. Record only
        // the hours that no imported shift covers.
        let day_start = date.midnight();
        let day_end = date.add_days(1)?.midnight();
        let mut free = Vec::new();
        let mut from = day_start;
        let shifts = busy.get(&employee).map_or(&[][..], Vec::as_slice);
        // Shifts last less than a day. Only yesterday can carry into today.
        let first = shifts.partition_point(|s| date.days_since(s.start().date()) > 1);
        for s in &shifts[first..] {
            if s.start() >= day_end {
                break;
            }
            if s.start() > from {
                free.push((from, s.start()));
            }
            from = from.max(s.end());
        }
        if from < day_end {
            free.push((from, day_end));
        }
        let whole = free == [(day_start, day_end)];
        // Part of a day off, next to a shift, is not added to a day that
        // already holds part of one.
        if held.is_some() && !whole {
            continue;
        }
        if whole
            && let Some(last) = time_off.last_mut().filter(|t| {
                t.employee == employee
                    && t.person == person
                    && t.kind == kind
                    && t.times.is_none()
                    && t.end.add_days(1).ok() == Some(date)
            })
        {
            last.end = date;
            last.days += 1;
            continue;
        }
        for (i, (from, until)) in free.into_iter().enumerate() {
            time_off.push(TimeOff {
                employee,
                person,
                kind,
                start: date,
                end: date,
                times: (!whole).then(|| (from.hhmm(), until.hhmm())),
                days: usize::from(i == 0),
            });
        }
    }
    Ok(time_off)
}

/// Save the whole plan inside a savepoint, check every imported shift the
/// way a manual edit is checked, then undo the save.
async fn review(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    draft: &Draft,
    name: &str,
) -> AppResult<(Vec<ImportCheck>, Vec<ImportCheck>)> {
    let mut coverage: Vec<_> = draft
        .coverage
        .iter()
        .map(|_| ImportCheck::default())
        .collect();
    let mut extras: Vec<_> = draft
        .extras
        .iter()
        .map(|_| ImportCheck::default())
        .collect();
    let placed = draft.coverage.iter().filter(|(_, p)| p.is_some()).count() + draft.extras.len();
    if placed == 0 {
        return Ok((coverage, extras));
    }
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    let plan = imported_plan(
        name.to_owned(),
        (draft.start, draft.end),
        draft.snapshot.clone(),
        &draft.employees,
        draft.coverage.iter().cloned(),
        draft.extras.iter().cloned(),
    )?;
    let schedule = store_imported_plan(&mut savepoint, clock, plan).await?;
    let sources = editor_analysis::load_assigned(&mut savepoint, &schedule).await?;
    savepoint.rollback().await?;

    // Match each staffed assignment to its source cell and result in draft
    // order. Identical extra shifts consume their cells in sheet order.
    let mut slot_of = BTreeMap::new();
    for ((slot, p), result) in draft.coverage.iter().zip(&mut coverage) {
        let Some(p) = p else { continue };
        let s = slot.structure();
        let item = s.coverage_item_id.as_deref().ok_or_else(arithmetic_error)?;
        slot_of.insert(
            (
                s.schedule_date.as_str(),
                item,
                s.coverage_slot_index_snapshot,
            ),
            (p, result),
        );
    }
    let mut extra_of: BTreeMap<_, VecDeque<_>> = BTreeMap::new();
    for ((slot, p), result) in draft.extras.iter().zip(&mut extras) {
        let s = slot.structure();
        extra_of
            .entry((
                s.schedule_date.as_str(),
                s.shift_position_id.as_str(),
                s.shift_template_id.as_str(),
                draft.employees[p.employee].id.as_str(),
            ))
            .or_default()
            .push_back((p, result));
    }
    let mut cells = HashMap::with_capacity(placed);
    let mut results = Vec::with_capacity(placed);
    for (index, row) in sources.import_targets() {
        let s = &row.structure;
        let (p, result) = if let Some(item) = &s.coverage_item_id {
            slot_of.remove(&(
                s.schedule_date.as_str(),
                item.as_str(),
                s.coverage_slot_index_snapshot,
            ))
        } else {
            let employee = row
                .editable
                .assigned_employee_id
                .as_deref()
                .ok_or_else(arithmetic_error)?;
            extra_of
                .get_mut(&(
                    s.schedule_date.as_str(),
                    s.shift_position_id.as_str(),
                    s.shift_template_id.as_str(),
                    employee,
                ))
                .and_then(VecDeque::pop_front)
        }
        .ok_or_else(arithmetic_error)?;
        cells.insert(index, (p.person, p.date));
        results.push(result);
    }
    let checks = tauri::async_runtime::spawn_blocking(move || {
        sources.review_import(&schedule, |a, b| cells[&a] == cells[&b])
    })
    .await
    .map_err(|_| arithmetic_error())??;
    if checks.len() != placed || checks.len() != results.len() {
        return Err(arithmetic_error());
    }
    for (result, check) in results.into_iter().zip(checks) {
        *result = check;
    }
    Ok((coverage, extras))
}

struct Prepared {
    preview: Preview,
    name: String,
    draft: Draft,
    coverage_blocked: Vec<bool>,
    extra_blocked: Vec<bool>,
}
impl Prepared {
    /// A blocked coverage shift stays open. A blocked extra is left out.
    fn into_plan(self) -> AppResult<GeneratedSchedulePlan> {
        let draft = self.draft;
        let coverage = draft
            .coverage
            .into_iter()
            .zip(self.coverage_blocked)
            .map(|((slot, p), blocked)| (slot, p.filter(|_| !blocked)));
        let extras = draft
            .extras
            .into_iter()
            .zip(self.extra_blocked)
            .filter_map(|(extra, blocked)| (!blocked).then_some(extra));
        imported_plan(
            self.name,
            (draft.start, draft.end),
            draft.snapshot,
            &draft.employees,
            coverage,
            extras,
        )
    }
}

async fn prepare(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    mut request: Request,
) -> AppResult<Prepared> {
    let name = normalize_required_text(&request.name)?;
    let reference_date = LocalDate::parse(&request.reference_date)?;
    let mut facts = MaterialFacts::new("create_schedule_import", "preview");
    facts.text(&to_json(&request)?);
    facts.bytes(&request.workbook);
    let bytes = std::mem::take(&mut request.workbook);
    let sheet = request.sheet.clone();
    let (_, parsed) = tauri::async_runtime::spawn_blocking(move || {
        parse_book(&bytes, Some(sheet.as_str()), reference_date)
    })
    .await
    .map_err(|_| unreadable())??;

    let positions = positions::validate_positions(tx).await?;
    let templates = shift_templates::validate_templates(tx).await?;
    let mut staff = active_staff(tx, request.new_employees.len()).await?;
    let mut named: Vec<Named> = staff.iter().map(EmployeeOut::named).collect();
    let links = read_links(tx).await?;
    let codes = code_map(&positions);

    // Check the choices against this sheet and the current staff list.
    let mut chosen = Vec::new();
    let mut people = BTreeSet::new();
    let staff_ids: HashSet<_> = named.iter().map(|e| e.id.as_str()).collect();
    let mut matched_ids = HashSet::new();
    let mut new_used = vec![false; request.new_employees.len()];
    for choice in &request.people {
        let person = parsed
            .people
            .get(choice.person)
            .ok_or_else(choices_changed)?;
        if !people.insert(choice.person) {
            return Err(choices_changed());
        }
        let mut dates = BTreeSet::new();
        for part in &choice.parts {
            match &part.target {
                Target::Employee(id) if !staff_ids.contains(id.as_str()) => {
                    return Err(stale());
                }
                Target::Employee(id) if !part.dates.is_empty() => {
                    matched_ids.insert(id.as_str());
                }
                Target::New(i) if *i >= new_used.len() => return Err(choices_changed()),
                Target::New(i) if !part.dates.is_empty() => new_used[*i] = true,
                _ => {}
            }
            for date in &part.dates {
                let date = LocalDate::parse(date)?;
                let day = person
                    .days
                    .binary_search_by_key(&date, |d| d.date)
                    .map_err(|_| choices_changed())?;
                if !dates.insert(date) {
                    return Err(choices_changed());
                }
                let cell = &person.days[day];
                let classified = classify(cell, &codes);
                chosen.push((choice.person, cell, &part.target, classified));
            }
        }
    }
    if chosen.is_empty() {
        return Err(import_error(
            "Connect at least one name to someone on the staff list.",
        ));
    }
    if new_used.iter().any(|used| !used) {
        return Err(choices_changed());
    }
    // These exact names will be captured on the roster. Bind each person
    // once, independently of query order and edits to unrelated employees.
    staff.retain(|e| matched_ids.contains(e.id.as_str()));
    staff.sort_unstable_by(|a, b| a.id.cmp(&b.id));
    facts.text(&to_json(&staff)?);
    let mut new_rows = Vec::with_capacity(request.new_employees.len());
    if !request.new_employees.is_empty() {
        // Only the people a name can be connected to, so the message below holds.
        let mut full_names: HashSet<(String, String)> = named
            .iter()
            .map(|e| (e.first.clone(), e.last.clone()))
            .collect();
        let mut display_names: HashSet<String> = named.iter().map(|e| e.display.clone()).collect();
        for person in &request.new_employees {
            let data = employee_data(CreateEmployeeRequest {
                first_name: person.first_name.clone(),
                last_name: person.last_name.clone(),
                display_name: format!("{} {}", person.first_name.trim(), person.last_name.trim()),
                employment_type: person.employment_type,
                options: CreateEmployeeOptions {
                    can_work_weekdays: Some(true),
                    requires_explicit_availability: Some(false),
                    ..Default::default()
                },
            })?;
            let row = new_employee(clock, data)?;
            let person = Named::new(
                &row.id,
                &row.data.first_name,
                &row.data.last_name,
                &row.data.display_name,
            );
            if !full_names.insert((person.first.clone(), person.last.clone()))
                || !display_names.insert(person.display.clone())
            {
                return Err(import_error(
                    "A new person has the same name as someone already saved. Connect the name to them instead.",
                ));
            }
            named.push(person);
            new_rows.push(row);
        }
        insert_employees(tx, &new_rows).await?;
    }
    // Each selected cell occurs once. Only the blocking placement job needs
    // its positions and an owned employee ID.
    let mut jobs: Vec<Job> = chosen
        .iter_mut()
        .map(|(person, cell, target, c)| Job {
            person: *person,
            date: cell.date,
            employee: target.employee_id(&new_rows).to_owned(),
            kind: c.kind,
            positions: std::mem::take(&mut c.positions),
        })
        .collect();
    jobs.sort_by_key(|j| (j.person, j.date));

    let start = parsed.dates[0];
    let end = parsed.dates[parsed.dates.len() - 1];
    let inputs = generation_inputs::preflight(tx, start, end, None)
        .await
        .map_err(generation_inputs::generation_error)?;
    let mut draft = tauri::async_runtime::spawn_blocking(move || {
        place(inputs.expand()?, &jobs, &positions, &templates, start, end)
    })
    .await
    .map_err(|_| arithmetic_error())??;
    // Use only shifts placed for new people. A position name can contain
    // words like "night" or "ortho" without requiring either capability.
    if !new_rows.is_empty() {
        let mut skills: HashMap<_, _> = new_rows
            .iter()
            .map(|row| (row.id.as_str(), (false, false)))
            .collect();
        for (slot, p) in draft
            .coverage
            .iter()
            .filter_map(|(slot, p)| Some((slot, (*p)?)))
            .chain(draft.extras.iter().map(|(slot, p)| (slot, *p)))
        {
            let Some((night, ortho)) = skills.get_mut(draft.employees[p.employee].id.as_str())
            else {
                continue;
            };
            let s = slot.structure();
            let seed = s.position_seed_key_snapshot.as_deref();
            *night |= s.shift_night_snapshot || seed == Some(NIGHT_SEED);
            *ortho |= seed == Some(ORTHO_OR_POSITION_SEED);
        }
        skills.retain(|_, (night, ortho)| *night || *ortho);
        if !skills.is_empty() {
            sqlx::query(
                "UPDATE employees AS e SET can_work_night_shift=s.value->>0, can_work_ortho_or=s.value->>1
                 FROM json_each(?) AS s WHERE e.id=s.key",
            )
            .bind(to_json(&skills)?)
            .execute(&mut **tx)
            .await?;
        }
    }

    let (mut coverage_checks, mut extra_checks) = review(tx, clock, &draft, &name).await?;
    let coverage_blocked: Vec<bool> = coverage_checks
        .iter()
        .map(|o| !o.blocked.is_empty())
        .collect();
    let extra_blocked: Vec<bool> = extra_checks.iter().map(|o| !o.blocked.is_empty()).collect();
    let mut kept: Vec<Placed> = draft
        .coverage
        .iter()
        .zip(&coverage_blocked)
        .filter_map(|((_, p), blocked)| p.filter(|_| !blocked))
        .collect();
    let kept_coverage = kept.len();
    kept.extend(
        draft
            .extras
            .iter()
            .zip(&extra_blocked)
            .filter(|(_, blocked)| !**blocked)
            .map(|((_, p), _)| *p),
    );

    // Time off depends on which shifts were kept, so it comes after the checks.
    // It never overlaps a kept shift, so it cannot change their result.
    let existing = existing_leave(tx, &draft).await?;
    let time_off = time_off(&draft, &kept, existing)?;
    let note = Some(format!("Imported with the schedule {name}"));
    let mut inserts = EntryInserts::new(tx, clock, time_off.len());
    for t in &time_off {
        let employee_id = draft.employees[t.employee].id.clone();
        let (start_time, end_time) = t.times.clone().unzip();
        let (start_date, end_date) = (t.start.format(), t.end.format());
        let is_full_day = t.times.is_none();
        if t.kind == DayKind::DayOff {
            inserts
                .insert_pto(PtoData {
                    employee_id,
                    start_date,
                    end_date,
                    is_full_day,
                    start_time,
                    end_time,
                    active_status: ActiveStatus::Active,
                    notes: note.clone(),
                    status: PtoStatus::Approved,
                })
                .await?;
        } else {
            inserts
                .insert_availability(AvailabilityData {
                    employee_id,
                    start_date,
                    end_date,
                    is_full_day,
                    start_time,
                    end_time,
                    active_status: ActiveStatus::Active,
                    notes: note.clone(),
                    entry_type: AvailabilityType::Unavailable,
                })
                .await?;
        }
    }
    drop(inserts);

    // Issues, in sheet order.
    let label = |p: usize| parsed.people[p].label.clone();
    // A split row can generate an issue for every cell. Resolve its source
    // and employee once instead of searching all selected cells per issue.
    let mut cells = BTreeMap::new();
    let mut targets: BTreeMap<usize, BTreeSet<&str>> = BTreeMap::new();
    for &(person, cell, target, _) in &chosen {
        let id = target.employee_id(&new_rows);
        targets.entry(person).or_default().insert(id);
        cells.insert((person, cell.date), (cell, id));
    }
    let names: HashMap<_, _> = draft
        .employees
        .iter()
        .map(|e| (e.id.as_str(), &e.data.display_name))
        .collect();
    let display_of = |id: &str| names.get(id).copied().cloned();
    let issue = |person: usize,
                 date: LocalDate,
                 kind: IssueKind,
                 position: Option<String>,
                 codes: Vec<String>| {
        let (cell, id) = cells[&(person, date)];
        Issue {
            person,
            label: label(person),
            employee: if targets[&person].len() > 1 {
                display_of(id)
            } else {
                None
            },
            date: date.format(),
            text: cell.text.clone(),
            kind,
            position,
            codes,
        }
    };
    let mut issues = Vec::new();
    for (person, cell, _, c) in chosen {
        for (kind, codes) in [
            (IssueKind::UnknownCode, c.unknown),
            (IssueKind::SharedCode, c.shared),
        ] {
            if !codes.is_empty() {
                issues.push(issue(person, cell.date, kind, None, codes));
            }
        }
    }
    for (person, date, position, no_coverage) in std::mem::take(&mut draft.no_time) {
        let kind = if no_coverage {
            IssueKind::NoCoverage
        } else {
            IssueKind::NoShiftTime
        };
        issues.push(issue(person, date, kind, Some(position), Vec::new()));
    }
    let mut warnings: BTreeMap<(usize, LocalDate), BTreeSet<&'static str>> = BTreeMap::new();
    let placed = draft
        .coverage
        .iter()
        .zip(&mut coverage_checks)
        .filter_map(|((slot, p), o)| Some((slot, (*p)?, o)))
        .chain(
            draft
                .extras
                .iter()
                .zip(&mut extra_checks)
                .map(|((slot, p), o)| (slot, *p, o)),
        );
    for (slot, p, outcome) in placed {
        if !outcome.blocked.is_empty() {
            let shift = slot.structure();
            let (_, name, code) = shift.position();
            issues.push(issue(
                p.person,
                p.date,
                IssueKind::NotImported,
                Some(positions::code_and_name(code, name)),
                std::mem::take(&mut outcome.blocked),
            ));
            continue;
        }
        if !outcome.warnings.is_empty() {
            warnings
                .entry((p.person, p.date))
                .or_default()
                .extend(outcome.warnings.iter().copied());
        }
    }
    for ((person, date), codes) in warnings {
        issues.push(issue(
            person,
            date,
            IssueKind::Warning,
            None,
            codes.into_iter().map(str::to_owned).collect(),
        ));
    }
    issues.sort_by(|a, b| (a.person, &a.date, a.kind).cmp(&(b.person, &b.date, b.kind)));

    // Per person totals.
    let mut summaries: BTreeMap<usize, PersonSummary> = BTreeMap::new();
    for choice in &request.people {
        let mut employees: Vec<String> = Vec::new();
        for part in choice.parts.iter().filter(|p| !p.dates.is_empty()) {
            let display = display_of(part.target.employee_id(&new_rows)).ok_or_else(stale)?;
            if !employees.contains(&display) {
                employees.push(display);
            }
        }
        if employees.is_empty() {
            continue;
        }
        summaries.insert(
            choice.person,
            PersonSummary {
                person: choice.person,
                label: label(choice.person),
                employees,
                shifts: 0,
                days_off: 0,
                unavailable: 0,
            },
        );
    }
    for p in &kept {
        if let Some(s) = summaries.get_mut(&p.person) {
            s.shifts += 1;
        }
    }
    let (mut days_off, mut unavailable) = (0, 0);
    for t in &time_off {
        let summary = summaries.get_mut(&t.person);
        if t.kind == DayKind::DayOff {
            days_off += t.days;
            if let Some(s) = summary {
                s.days_off += t.days;
            }
        } else {
            unavailable += t.days;
            if let Some(s) = summary {
                s.unavailable += t.days;
            }
        }
    }

    // Remember a name that would not match the right person on its own: their
    // name differs, or the name is saved for someone else.
    let stamp = clock_timestamp(clock)?;
    let mut remembered = Vec::new();
    let mut forgotten = Vec::new();
    let mut rows_of: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for &row in targets.keys() {
        rows_of
            .entry(name_key(&parsed.people[row].label))
            .or_default()
            .push(row);
    }
    for (key, rows) in rows_of {
        let label = &parsed.people[rows[0]].label;
        let saved = links.get(&key).map(String::as_str);
        // A replaced or removed match may belong to someone outside this import.
        if let Some(owner) = saved {
            facts.text(&key);
            facts.text(owner);
        }
        let ids: BTreeSet<&str> = rows.iter().flat_map(|row| &targets[row]).copied().collect();
        let (Some(&id), 1) = (ids.first(), ids.len()) else {
            // Keep the match for a single row with a temporary substitute
            // only when its saved owner still receives some of the dates.
            if saved.is_some_and(|owner| rows.len() > 1 || !ids.contains(owner)) {
                sqlx::query("DELETE FROM import_name_links WHERE label_key=?")
                    .bind(&key)
                    .execute(&mut **tx)
                    .await?;
                forgotten.push(label.clone());
            }
            continue;
        };
        let known = match saved {
            Some(owner) => owner == id,
            None => same_name(&key, &named) == Some(id),
        };
        if known {
            continue;
        }
        sqlx::query(
            "INSERT INTO import_name_links (label_key,label,employee_id,created_at,updated_at)
             VALUES (?,?,?,?,?)
             ON CONFLICT(label_key) DO UPDATE SET label=excluded.label,
                employee_id=excluded.employee_id, updated_at=excluded.updated_at",
        )
        .bind(&key)
        .bind(label)
        .bind(id)
        .bind(&stamp)
        .bind(&stamp)
        .execute(&mut **tx)
        .await?;
        let employee = display_of(id).ok_or_else(stale)?;
        remembered.push(Remembered {
            label: label.clone(),
            employee,
        });
    }

    // New people get fresh ids on every run. Bind them by their place in
    // the request instead.
    let new_keys: HashMap<_, _> = new_rows
        .iter()
        .enumerate()
        .map(|(i, row)| (row.id.as_str(), format!("new:{i}")))
        .collect();
    let key = |e: usize| {
        let id = &draft.employees[e].id;
        new_keys.get(id.as_str()).unwrap_or(id).as_str()
    };
    facts.text(&draft.snapshot.canonical_json()?);
    for (((slot, placed), blocked), outcome) in draft
        .coverage
        .iter()
        .zip(&coverage_blocked)
        .zip(&coverage_checks)
    {
        facts.text(&to_json(slot.structure())?);
        facts.text(placed.map_or("", |p| key(p.employee)));
        facts.text(&format!("{blocked}{:?}", outcome.warnings));
    }
    for (((slot, placed), blocked), outcome) in
        draft.extras.iter().zip(&extra_blocked).zip(&extra_checks)
    {
        facts.text(&to_json(slot.structure())?);
        facts.text(key(placed.employee));
        facts.text(&format!("{blocked}{:?}", outcome.warnings));
    }
    for t in &time_off {
        facts.text(&format!(
            "{}|{:?}|{}|{}|{:?}",
            key(t.employee),
            t.kind,
            t.start.format(),
            t.end.format(),
            t.times
        ));
    }
    facts.text(&to_json(&issues)?);
    facts.text(&to_json(&remembered)?);
    facts.text(&to_json(&forgotten)?);

    Ok(Prepared {
        preview: Preview {
            token: facts.finish(),
            matched_employees: staff,
            start_date: start.format(),
            end_date: end.format(),
            assigned: kept.len(),
            open: draft.coverage.len() - kept_coverage,
            extras: kept.len() - kept_coverage,
            days_off,
            unavailable,
            new_employees: new_rows.len(),
            people: summaries.into_values().collect(),
            issues,
            remembered,
            forgotten,
        },
        name,
        draft,
        coverage_blocked,
        extra_blocked,
    })
}

pub async fn preview(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: Request,
) -> AppResult<Preview> {
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let preview = prepare(&mut tx, clock, request).await?.preview;
    tx.rollback().await?;
    Ok(preview)
}

pub async fn create(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    confirm: Confirm,
) -> AppResult<Schedule> {
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let prepared = prepare(&mut tx, clock, confirm.request).await?;
    if prepared.preview.token != confirm.token {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Something changed since the preview. Review the import again.",
        ));
    }
    let schedule = store_imported_plan(&mut tx, clock, prepared.into_plan()?).await?;
    tx.commit().await?;
    Ok(schedule)
}

// ---------------------------------------------------------------------------
// Remembered names on an employee record

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NamesRequest {
    employee_id: String,
}
#[derive(Serialize, sqlx::FromRow)]
pub struct NameLink {
    label_key: String,
    label: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoveNameRequest {
    label_key: String,
}

pub async fn list_names(pool: &SqlitePool, request: NamesRequest) -> AppResult<Vec<NameLink>> {
    Ok(sqlx::query_as::<_, NameLink>(
        "SELECT label_key,label FROM import_name_links WHERE employee_id=? ORDER BY label_key",
    )
    .bind(request.employee_id)
    .fetch_all(pool)
    .await?)
}

pub async fn remove_name(pool: &SqlitePool, request: RemoveNameRequest) -> AppResult<()> {
    sqlx::query("DELETE FROM import_name_links WHERE label_key=?")
        .bind(request.label_key)
        .execute(pool)
        .await?;
    Ok(())
}
