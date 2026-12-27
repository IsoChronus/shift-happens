//! Landscape Weekly Grid PDF sheet layout matching `PrintPreview.tsx`'s
//! `WallGridPreview`: one or more landscape sheets per week aligned to
//! `week_start`, staff-copy only (no notes or internal IDs), with `Standard`,
//! `Large`, or `Fit` sizing on US Letter or A4. Oversized rows split cleanly
//! at whole-shift boundaries across continuation sheets so no mark overflows
//! the printable page area.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    export_pdf::{Face, PAGE_LIMIT},
    export_snapshot::{ExportRow, ExportSnapshot},
    local_values::{LocalDate, LocalInterval, Weekday},
    print_pages::{Ink, Mark, Paper, Sheet},
    shift_time::paid_once,
    text::stable_text_order_key,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

const MARGIN_X: f32 = 32.;
const MARGIN_TOP: f32 = 28.;
const MARGIN_BOTTOM: f32 = 24.;
const FOOTER_BAND_H: f32 = 16.;
const BOLD_STROKE: f32 = 0.032;
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const SUNDAY_FIRST: [Weekday; 7] = [
    Weekday::Sunday,
    Weekday::Monday,
    Weekday::Tuesday,
    Weekday::Wednesday,
    Weekday::Thursday,
    Weekday::Friday,
    Weekday::Saturday,
];

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeeklyGridSize {
    Standard,
    Large,
    Fit,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WeeklyGridOptions {
    pub week_start: Weekday,
    pub size: WeeklyGridSize,
}

struct GridShift {
    is_open: bool,
    position: String,
    time: String,
}

struct GridRow {
    /// `None` for the pinned "Open shifts" row, `Some(group_id)` for a person.
    id: Option<String>,
    name: String,
    total_minutes: i64,
    by_day: [Vec<GridShift>; 7],
}

struct DayCol {
    weekday: Weekday,
    /// `None` only when outside-roster padding falls outside 0001-01-01..=9999-12-31.
    date: Option<LocalDate>,
    in_range: bool,
    is_weekend: bool,
}

struct WeekSlice {
    index: usize,
    days: Vec<DayCol>,
    rows: Vec<GridRow>,
    filled_by_day: [usize; 7],
    open_by_day: [usize; 7],
    /// Overlap-adjusted paid minutes summed across assigned staff rows only.
    assigned_week_minutes: i64,
}

struct RowSlice {
    row_idx: usize,
    shift_start: usize,
    shift_end: usize,
    is_continuation: bool,
    height: f32,
}

#[derive(Clone, Copy)]
struct Metrics {
    title_size: f32,
    sub_size: f32,
    head_size: f32,
    staff_size: f32,
    code_size: f32,
    time_size: f32,
    foot_size: f32,
    header_h: f32,
    thead_h: f32,
    tfoot_h: f32,
    cell_pad_y: f32,
    shift_pad_y: f32,
    shift_gap: f32,
    min_row_h: f32,
}

impl Metrics {
    fn for_size(size: WeeklyGridSize) -> Self {
        match size {
            WeeklyGridSize::Large => Self {
                title_size: 13.5,
                sub_size: 9.2,
                head_size: 8.8,
                staff_size: 9.6,
                code_size: 9.0,
                time_size: 7.8,
                foot_size: 8.4,
                header_h: 34.,
                thead_h: 22.,
                tfoot_h: 20.,
                cell_pad_y: 4.,
                shift_pad_y: 2.5,
                shift_gap: 2.5,
                min_row_h: 24.,
            },
            WeeklyGridSize::Standard | WeeklyGridSize::Fit => Self {
                title_size: 12.5,
                sub_size: 8.5,
                head_size: 8.0,
                staff_size: 8.5,
                code_size: 8.0,
                time_size: 6.8,
                foot_size: 7.8,
                header_h: 31.,
                thead_h: 20.,
                tfoot_h: 18.,
                cell_pad_y: 3.,
                shift_pad_y: 2.,
                shift_gap: 2.,
                min_row_h: 21.,
            },
        }
    }

    fn scaled(self, factor: f32) -> Self {
        Self {
            title_size: self.title_size * factor,
            sub_size: self.sub_size * factor,
            head_size: self.head_size * factor,
            staff_size: self.staff_size * factor,
            code_size: self.code_size * factor,
            time_size: self.time_size * factor,
            foot_size: self.foot_size * factor,
            header_h: self.header_h * factor,
            thead_h: self.thead_h * factor,
            tfoot_h: self.tfoot_h * factor,
            cell_pad_y: self.cell_pad_y * factor,
            shift_pad_y: self.shift_pad_y * factor,
            shift_gap: self.shift_gap * factor,
            min_row_h: self.min_row_h * factor,
        }
    }

    fn shift_box_h(self) -> f32 {
        self.code_size * 1.15 + self.time_size * 1.15 + self.shift_pad_y * 2.
    }
}

fn page_limit(snapshot: &ExportSnapshot) -> AppError {
    let mut error = AppError::new(
        ErrorCode::ExportTooLargeForFormat,
        "This schedule's weekly grid PDF would exceed the PDF page limit. No output was created.",
    );
    error.context.limit_kind = Some("pdf_pages");
    error.context.observed_count = Some(PAGE_LIMIT + 1);
    error.context.limit = Some(PAGE_LIMIT);
    error.context.diagnostics =
        Some(serde_json::json!({"format":"pdf","xlsx_alternative":snapshot.xlsx_available}));
    error
}

fn weekday_index(day: Weekday) -> i64 {
    match day {
        Weekday::Sunday => 0,
        Weekday::Monday => 1,
        Weekday::Tuesday => 2,
        Weekday::Wednesday => 3,
        Weekday::Thursday => 4,
        Weekday::Friday => 5,
        Weekday::Saturday => 6,
    }
}

fn weekday_at(start: Weekday, offset: i64) -> Weekday {
    let idx = (weekday_index(start) + offset).rem_euclid(7) as usize;
    SUNDAY_FIRST[idx]
}

fn short_weekday(day: Weekday) -> &'static str {
    match day {
        Weekday::Sunday => "Sun",
        Weekday::Monday => "Mon",
        Weekday::Tuesday => "Tue",
        Weekday::Wednesday => "Wed",
        Weekday::Thursday => "Thu",
        Weekday::Friday => "Fri",
        Weekday::Saturday => "Sat",
    }
}

fn short_month(date: LocalDate) -> &'static str {
    MONTHS[(date.month() - 1) as usize]
}

fn format_range(first: LocalDate, last: LocalDate) -> String {
    if first == last {
        format!("{} {}, {}", short_month(first), first.day(), first.year())
    } else if first.year() == last.year() && first.month() == last.month() {
        format!(
            "{} {}–{}, {}",
            short_month(first),
            first.day(),
            last.day(),
            first.year()
        )
    } else if first.year() == last.year() {
        format!(
            "{} {} – {} {}, {}",
            short_month(first),
            first.day(),
            short_month(last),
            last.day(),
            first.year()
        )
    } else {
        format!(
            "{} {}, {} – {} {}, {}",
            short_month(first),
            first.day(),
            first.year(),
            short_month(last),
            last.day(),
            last.year()
        )
    }
}

/// Formats whole minutes matching `src/lib/duration.ts`'s `formatHours`:
/// `0 -> "0 h"`, `480 -> "8 h"`, `450 -> "7.5 h"`, `505 -> "8.42 h"`.
fn format_hours_value(minutes: i64) -> String {
    if minutes <= 0 {
        return "0 h".to_owned();
    }
    let whole = minutes / 60;
    let rem = minutes % 60;
    if rem == 0 {
        format!("{whole} h")
    } else {
        let text = format!("{:.2}", minutes as f64 / 60.);
        format!("{} h", text.trim_end_matches('0').trim_end_matches('.'))
    }
}

/// Formats a staff or open-shifts row cell, using `"—"` for zero minutes to
/// match `PrintPreview.tsx`'s `r.totalMinutes > 0 ? formatHours(...) : "—"`.
fn format_row_hours(minutes: i64) -> String {
    if minutes <= 0 {
        "—".to_owned()
    } else {
        format_hours_value(minutes)
    }
}

fn clock_hhmm(iso: &str) -> String {
    if iso.len() >= 16 {
        format!("{}{}", &iso[11..13], &iso[14..16])
    } else {
        iso.to_owned()
    }
}

fn cell_str(row: &ExportRow, idx: usize) -> String {
    row.cells[idx].text().into_owned()
}

fn build_weeks(snapshot: &ExportSnapshot, week_start: Weekday) -> AppResult<Vec<WeekSlice>> {
    let start = LocalDate::parse(&snapshot.start_date)?;
    let end = LocalDate::parse(&snapshot.end_date)?;
    let back = (weekday_index(start.weekday()) - weekday_index(week_start)).rem_euclid(7);
    let span = end.days_since(start);

    struct RawWeek {
        index: usize,
        days: Vec<DayCol>,
        staff: BTreeMap<Option<String>, GridRow>,
        filled_by_day: [usize; 7],
        open_by_day: [usize; 7],
    }

    let mut raw_weeks: Vec<RawWeek> = Vec::new();
    let mut day_lookup: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    let mut offset = -back;
    while offset <= span {
        let w_idx = raw_weeks.len();
        let mut days = Vec::with_capacity(7);
        for d in 0..7 {
            let cur_offset = offset + d;
            let in_range = cur_offset >= 0 && cur_offset <= span;
            let weekday = weekday_at(week_start, d);
            // Every in-range schedule date is guaranteed valid because `start`
            // and `end` are valid `LocalDate`s. Outside-roster padding beyond
            // year 1 or year 9999 becomes `None` instead of failing the export.
            let date = if in_range {
                Some(start.add_days(cur_offset)?)
            } else {
                start.add_days(cur_offset).ok()
            };
            let is_weekend = matches!(weekday, Weekday::Saturday | Weekday::Sunday);
            if in_range && let Some(valid_date) = date {
                day_lookup.insert(valid_date.format(), (w_idx, d as usize));
            }
            days.push(DayCol {
                weekday,
                date,
                in_range,
                is_weekend,
            });
        }
        raw_weeks.push(RawWeek {
            index: w_idx,
            days,
            staff: BTreeMap::new(),
            filled_by_day: [0; 7],
            open_by_day: [0; 7],
        });
        offset += 7;
    }

    let mut names: BTreeMap<Option<String>, BTreeSet<String>> = BTreeMap::new();
    struct PayRecord {
        week_idx: usize,
        id: Option<String>,
        interval: Option<LocalInterval>,
        captured_minutes: i64,
    }
    let mut pay_records: Vec<PayRecord> = Vec::new();

    for row in &snapshot.rows {
        let date = cell_str(row, 0);
        let Some(&(w_idx, day_idx)) = day_lookup.get(&date) else {
            continue;
        };
        let is_open = cell_str(row, 12) == "Open";
        let id = if is_open {
            None
        } else {
            Some(
                row.print_group
                    .map_or_else(|| row.detail_key.clone(), |g| g.to_string()),
            )
        };
        let name = if is_open {
            "Open shifts".to_owned()
        } else {
            cell_str(row, 11)
        };
        names.entry(id.clone()).or_default().insert(name.clone());

        let week = &mut raw_weeks[w_idx];
        if is_open {
            week.open_by_day[day_idx] += 1;
        } else {
            week.filled_by_day[day_idx] += 1;
        }
        let person = week.staff.entry(id.clone()).or_insert_with(|| GridRow {
            id: id.clone(),
            name,
            total_minutes: 0,
            by_day: std::array::from_fn(|_| Vec::new()),
        });

        let from = cell_str(row, 9);
        let to = cell_str(row, 10);
        let starts_tomorrow = from.len() >= 10 && from[..10] > date[..];
        let time = format!(
            "{}{}–{}",
            if starts_tomorrow { "+1d " } else { "" },
            clock_hhmm(&from),
            clock_hhmm(&to)
        );
        person.by_day[day_idx].push(GridShift {
            is_open,
            position: cell_str(row, 6),
            time,
        });

        let captured_minutes = match row.cells[13] {
            crate::export_snapshot::ExportCell::Integer(v) => v,
            crate::export_snapshot::ExportCell::Text(ref t) => t.parse::<i64>().unwrap_or(0),
        };
        let interval = LocalInterval::parse(&from, &to).ok();
        pay_records.push(PayRecord {
            week_idx: w_idx,
            id,
            interval,
            captured_minutes,
        });
    }

    // Deduplicate overlapping shift minutes per person across the schedule.
    let mut by_person: BTreeMap<Option<String>, Vec<usize>> = BTreeMap::new();
    for (idx, rec) in pay_records.iter().enumerate() {
        by_person.entry(rec.id.clone()).or_default().push(idx);
    }
    for (id, indices) in by_person {
        if id.is_none() {
            for idx in indices {
                let rec = &pay_records[idx];
                if let Some(row) = raw_weeks[rec.week_idx].staff.get_mut(&None) {
                    row.total_minutes += rec.captured_minutes;
                }
            }
            continue;
        }
        let mut with_interval = Vec::new();
        let mut interval_indices = Vec::new();
        for idx in indices {
            let rec = &pay_records[idx];
            if let Some(interval) = rec.interval {
                with_interval.push((interval, rec.captured_minutes));
                interval_indices.push(idx);
            } else if let Some(row) = raw_weeks[rec.week_idx].staff.get_mut(&rec.id) {
                row.total_minutes += rec.captured_minutes;
            }
        }
        let paid = paid_once(&with_interval);
        for (idx, minutes) in interval_indices.into_iter().zip(paid) {
            let rec = &pay_records[idx];
            if let Some(row) = raw_weeks[rec.week_idx].staff.get_mut(&rec.id) {
                row.total_minutes += minutes;
            }
        }
    }

    let mut ordered: Vec<(Option<String>, String)> = names
        .into_iter()
        .map(|(id, captured)| {
            let label = captured.into_iter().collect::<Vec<_>>().join(" / ");
            (id, label)
        })
        .collect();
    ordered.sort_by(|(a_id, a_name), (b_id, b_name)| match (a_id, b_id) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Less,
        (Some(_), None) => std::cmp::Ordering::Greater,
        (Some(a), Some(b)) => stable_text_order_key(a_name)
            .cmp(&stable_text_order_key(b_name))
            .then_with(|| a.cmp(b)),
    });

    let sparse = ordered.len().saturating_mul(raw_weeks.len()) > 10_000;
    let labels: BTreeMap<Option<String>, String> = ordered.iter().cloned().collect();
    let order_pos: BTreeMap<Option<String>, usize> = ordered
        .iter()
        .enumerate()
        .map(|(i, (id, _))| (id.clone(), i))
        .collect();

    let mut result = Vec::with_capacity(raw_weeks.len());
    for mut raw in raw_weeks {
        for person in raw.staff.values_mut() {
            if let Some(label) = labels.get(&person.id) {
                person.name.clone_from(label);
            }
        }
        let rows: Vec<GridRow> = if sparse {
            let mut list: Vec<GridRow> = raw.staff.into_values().collect();
            list.sort_by_key(|r| order_pos.get(&r.id).copied().unwrap_or(usize::MAX));
            list
        } else {
            ordered
                .iter()
                .map(|(id, label)| {
                    raw.staff.remove(id).unwrap_or_else(|| GridRow {
                        id: id.clone(),
                        name: label.clone(),
                        total_minutes: 0,
                        by_day: std::array::from_fn(|_| Vec::new()),
                    })
                })
                .collect()
        };
        let assigned_week_minutes = rows
            .iter()
            .filter(|r| r.id.is_some())
            .map(|r| r.total_minutes)
            .sum();
        result.push(WeekSlice {
            index: raw.index,
            days: raw.days,
            rows,
            filled_by_day: raw.filled_by_day,
            open_by_day: raw.open_by_day,
            assigned_week_minutes,
        });
    }
    Ok(result)
}

fn ellipsize(face: &Face, text: &str, size: f32, max_w: f32) -> String {
    if max_w <= 2. || text.is_empty() {
        return String::new();
    }
    if face.width(text, size) <= max_w {
        return text.to_owned();
    }
    let ellipsis = "…";
    let ell_w = face.width(ellipsis, size);
    let mut out = String::new();
    let mut used = 0.;
    for ch in text.chars() {
        let mut buf = [0u8; 4];
        let w = face.width(ch.encode_utf8(&mut buf), size);
        if used + w + ell_w > max_w {
            break;
        }
        out.push(ch);
        used += w;
    }
    out.push('…');
    out
}

fn wrap_name(face: &Face, text: &str, size: f32, max_w: f32) -> Vec<String> {
    if text.is_empty() {
        return vec![String::new()];
    }
    if face.width(text, size) <= max_w {
        return vec![text.to_owned()];
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() <= 1 {
        return vec![ellipsize(face, text, size, max_w)];
    }
    let mut line1 = String::new();
    let mut split = 0;
    for (idx, word) in words.iter().enumerate() {
        let candidate = if line1.is_empty() {
            (*word).to_owned()
        } else {
            format!("{line1} {word}")
        };
        if !line1.is_empty() && face.width(&candidate, size) > max_w {
            break;
        }
        line1 = candidate;
        split = idx + 1;
    }
    if split >= words.len() {
        return vec![ellipsize(face, &line1, size, max_w)];
    }
    let rest = words[split..].join(" ");
    vec![
        ellipsize(face, &line1, size, max_w),
        ellipsize(face, &rest, size, max_w),
    ]
}

fn name_height(face: &Face, label: &str, staff_w: f32, m: Metrics) -> f32 {
    let lines = wrap_name(face, label, m.staff_size, staff_w - 8.).len();
    lines as f32 * (m.staff_size * 1.25) + m.cell_pad_y * 2.
}

fn slice_height_from_name(name_h: f32, shift_count: usize, m: Metrics) -> f32 {
    let shifts_h = if shift_count == 0 {
        0.
    } else {
        shift_count as f32 * m.shift_box_h()
            + (shift_count - 1) as f32 * m.shift_gap
            + m.cell_pad_y * 2.
    };
    name_h.max(shifts_h).max(m.min_row_h)
}

fn row_label(row: &GridRow, is_continuation: bool) -> String {
    if is_continuation {
        format!("{} (cont.)", row.name)
    } else {
        row.name.clone()
    }
}

fn full_row_height(face: &Face, row: &GridRow, staff_w: f32, m: Metrics) -> f32 {
    let max_shifts = row.by_day.iter().map(Vec::len).max().unwrap_or(0);
    let nh = name_height(face, &row.name, staff_w, m);
    slice_height_from_name(nh, max_shifts, m)
}

/// Largest whole-shift count `k >= 0` whose rendered slice fits strictly
/// within `avail_h`.
fn max_shifts_fitting(avail_h: f32, name_h: f32, m: Metrics) -> usize {
    if avail_h < name_h.max(m.min_row_h) {
        return 0;
    }
    let usable = avail_h - m.cell_pad_y * 2.;
    let box_h = m.shift_box_h();
    if usable < box_h {
        return 0;
    }
    let mut k = ((usable + m.shift_gap) / (box_h + m.shift_gap)).floor() as usize;
    while k > 0 && slice_height_from_name(name_h, k, m) > avail_h {
        k -= 1;
    }
    k
}

/// Packs one week's rows into page slices such that every page's body height
/// stays `<= body_avail_no_foot` and the final page leaves at least `m.tfoot_h`
/// for the `Shifts filled` footer row. Oversized rows split strictly on
/// whole-shift boundaries so every shift renders exactly once.
fn paginate_week(
    face: &Face,
    rows: &[GridRow],
    staff_w: f32,
    m: Metrics,
    body_avail_no_foot: f32,
) -> Vec<Vec<RowSlice>> {
    if rows.is_empty() {
        return vec![Vec::new()];
    }
    let mut pages: Vec<Vec<RowSlice>> = Vec::new();
    let mut cur: Vec<RowSlice> = Vec::new();
    let mut used = 0.;

    for (r_idx, row) in rows.iter().enumerate() {
        let max_shifts = row.by_day.iter().map(Vec::len).max().unwrap_or(0);
        let full_h = full_row_height(face, row, staff_w, m);

        if full_h <= body_avail_no_foot {
            if !cur.is_empty() && used + full_h > body_avail_no_foot {
                pages.push(std::mem::take(&mut cur));
                used = 0.;
            }
            cur.push(RowSlice {
                row_idx: r_idx,
                shift_start: 0,
                shift_end: max_shifts,
                is_continuation: false,
                height: full_h,
            });
            used += full_h;
            continue;
        }

        // Oversized row: flush the previous page unless at least 3 shifts fit.
        if !cur.is_empty() {
            let nh = name_height(face, &row.name, staff_w, m);
            if max_shifts_fitting(body_avail_no_foot - used, nh, m) < 3 {
                pages.push(std::mem::take(&mut cur));
                used = 0.;
            }
        }

        let mut offset = 0usize;
        while offset < max_shifts {
            let is_cont = offset > 0;
            let label = row_label(row, is_cont);
            let nh = name_height(face, &label, staff_w, m);
            let avail = body_avail_no_foot - used;
            let fit = max_shifts_fitting(avail, nh, m);
            if fit == 0 && !cur.is_empty() {
                pages.push(std::mem::take(&mut cur));
                used = 0.;
                continue;
            }
            let take = fit.max(1).min(max_shifts - offset);
            let sh = slice_height_from_name(nh, take, m);
            cur.push(RowSlice {
                row_idx: r_idx,
                shift_start: offset,
                shift_end: offset + take,
                is_continuation: is_cont,
                height: sh,
            });
            used += sh;
            offset += take;
            if offset < max_shifts {
                pages.push(std::mem::take(&mut cur));
                used = 0.;
            }
        }
    }

    if !cur.is_empty() || pages.is_empty() {
        pages.push(cur);
    }

    // Reserve room on the final page of the week for the `Shifts filled` footer.
    let last_used: f32 = pages
        .last()
        .map(|p| p.iter().map(|s| s.height).sum())
        .unwrap_or(0.);
    if last_used + m.tfoot_h > body_avail_no_foot {
        let last_len = pages.last().map_or(0, Vec::len);
        if last_len > 1 {
            let tail = pages
                .last_mut()
                .expect("last page exists")
                .pop()
                .expect("tail slice exists");
            if tail.height + m.tfoot_h <= body_avail_no_foot {
                pages.push(vec![tail]);
            } else {
                // Tail itself nearly fills a page: split its final shift onto
                // a clean continuation page with room for `tfoot`.
                let count = tail.shift_end.saturating_sub(tail.shift_start);
                if count > 1 {
                    let row = &rows[tail.row_idx];
                    let head_label = row_label(row, tail.is_continuation);
                    let head_h = slice_height_from_name(
                        name_height(face, &head_label, staff_w, m),
                        count - 1,
                        m,
                    );
                    let cont_label = row_label(row, true);
                    let cont_h =
                        slice_height_from_name(name_height(face, &cont_label, staff_w, m), 1, m);
                    pages.push(vec![RowSlice {
                        row_idx: tail.row_idx,
                        shift_start: tail.shift_start,
                        shift_end: tail.shift_end - 1,
                        is_continuation: tail.is_continuation,
                        height: head_h,
                    }]);
                    pages.push(vec![RowSlice {
                        row_idx: tail.row_idx,
                        shift_start: tail.shift_end - 1,
                        shift_end: tail.shift_end,
                        is_continuation: true,
                        height: cont_h,
                    }]);
                } else {
                    pages.push(vec![tail]);
                    pages.push(Vec::new());
                }
            }
        } else if last_len == 1 {
            let only = pages
                .last_mut()
                .expect("last page exists")
                .last_mut()
                .expect("single slice exists");
            let count = only.shift_end.saturating_sub(only.shift_start);
            if count > 1 {
                let row = &rows[only.row_idx];
                only.shift_end -= 1;
                let head_label = row_label(row, only.is_continuation);
                only.height = slice_height_from_name(
                    name_height(face, &head_label, staff_w, m),
                    count - 1,
                    m,
                );
                let cont_label = row_label(row, true);
                let cont_h =
                    slice_height_from_name(name_height(face, &cont_label, staff_w, m), 1, m);
                let tail_start = only.shift_end;
                let tail_row_idx = only.row_idx;
                pages.push(vec![RowSlice {
                    row_idx: tail_row_idx,
                    shift_start: tail_start,
                    shift_end: tail_start + 1,
                    is_continuation: true,
                    height: cont_h,
                }]);
            } else {
                pages.push(Vec::new());
            }
        }
    }

    pages
}

fn push_text(
    marks: &mut Vec<Mark>,
    x: f32,
    y: f32,
    size: f32,
    bold: bool,
    text: String,
    clip: Option<[f32; 4]>,
) {
    if text.trim().is_empty() {
        return;
    }
    marks.push(Mark::Text {
        x,
        y,
        size,
        bold: if bold { size * BOLD_STROKE } else { 0. },
        ink: Ink::Black,
        text,
        clip,
    });
}

/// Builds landscape Weekly Grid PDF sheets matching the reviewed `WallGridPreview`.
pub fn build_sheets(
    snapshot: &ExportSnapshot,
    paper: Paper,
    options: WeeklyGridOptions,
) -> AppResult<Vec<Sheet>> {
    let face = Face::open()?;
    let (page_w, page_h) = paper.size();
    let paper_label = match paper {
        Paper::Letter => "Letter",
        Paper::A4 => "A4",
    };
    let usable_w = page_w - 2. * MARGIN_X;
    let staff_w = (usable_w * 0.19).clamp(112., 152.);
    let hours_w = 52.;
    let day_w = (usable_w - staff_w - hours_w) / 7.;
    let content_bottom = page_h - MARGIN_BOTTOM - FOOTER_BAND_H;
    let body_h_total = content_bottom - MARGIN_TOP;
    let footer_baseline = page_h - MARGIN_BOTTOM - 2.;
    let weeks = build_weeks(snapshot, options.week_start)?;
    let status_word = if snapshot.status == "final" {
        "Final"
    } else {
        "Draft"
    };
    let archived_tag = if snapshot.archived_at.is_some() {
        " (Archived)"
    } else {
        ""
    };
    let title_line = format!(
        "{} · {}{}",
        snapshot.schedule_name, status_word, archived_tag
    );
    let prepared = snapshot.exported_at_utc.replace('T', " ");
    let prepared = prepared.strip_suffix('Z').unwrap_or(&prepared);

    struct PendingSheet {
        label: String,
        marks: Vec<Mark>,
    }
    let mut pending: Vec<PendingSheet> = Vec::new();

    for week in &weeks {
        let base_m = Metrics::for_size(options.size);
        let natural_rows_h: f32 = if week.rows.is_empty() {
            base_m.min_row_h
        } else {
            week.rows
                .iter()
                .map(|r| full_row_height(&face, r, staff_w, base_m))
                .sum()
        };
        let natural_h = base_m.header_h + base_m.thead_h + natural_rows_h + base_m.tfoot_h;
        let m = if matches!(options.size, WeeklyGridSize::Fit) && natural_h > body_h_total {
            base_m.scaled((body_h_total / natural_h).clamp(0.75, 1.0))
        } else {
            base_m
        };

        let body_avail_no_foot = (body_h_total - m.header_h - m.thead_h).max(m.min_row_h);
        let page_slices = paginate_week(&face, &week.rows, staff_w, m, body_avail_no_foot);

        let covered: Vec<LocalDate> = week
            .days
            .iter()
            .filter(|d| d.in_range)
            .filter_map(|d| d.date)
            .collect();
        let range_label = match (covered.first(), covered.last()) {
            (Some(&a), Some(&b)) => format_range(a, b),
            _ => format!("{} – {}", snapshot.start_date, snapshot.end_date),
        };
        let partial_tag = if covered.len() < 7 { " (partial)" } else { "" };

        let chunk_count = page_slices.len();
        for (chunk_idx, slices) in page_slices.into_iter().enumerate() {
            if pending.len() >= PAGE_LIMIT {
                return Err(page_limit(snapshot));
            }
            let mut marks: Vec<Mark> = Vec::new();
            let mut y = MARGIN_TOP;

            // Header
            let cont = if chunk_count > 1 {
                format!(" · Part {} of {}", chunk_idx + 1, chunk_count)
            } else {
                String::new()
            };
            push_text(
                &mut marks,
                MARGIN_X,
                y + m.title_size,
                m.title_size,
                true,
                ellipsize(&face, &title_line, m.title_size, usable_w),
                Some([MARGIN_X, y, usable_w, m.title_size + 4.]),
            );
            let sub = format!(
                "Week {}{} · {} · Prepared {} UTC{}",
                week.index + 1,
                partial_tag,
                range_label,
                prepared,
                cont
            );
            push_text(
                &mut marks,
                MARGIN_X,
                y + m.title_size + m.sub_size + 3.5,
                m.sub_size,
                false,
                ellipsize(&face, &sub, m.sub_size, usable_w),
                Some([MARGIN_X, y + m.title_size, usable_w, m.sub_size + 6.]),
            );
            y += m.header_h;

            // Table header (repeated on every continuation sheet)
            marks.push(Mark::Fill {
                x: MARGIN_X,
                y,
                w: usable_w,
                h: m.thead_h,
                r: 0.,
                gray: 0.92,
            });
            marks.push(Mark::Outline {
                x: MARGIN_X,
                y,
                w: usable_w,
                h: m.thead_h,
                r: 0.,
                gray: 0.35,
                line: 0.75,
                dash: Vec::new(),
            });
            let th_baseline = y + m.thead_h * 0.68;
            push_text(
                &mut marks,
                MARGIN_X + 4.,
                th_baseline,
                m.head_size,
                true,
                "Staff".to_owned(),
                Some([MARGIN_X + 2., y, staff_w - 4., m.thead_h]),
            );
            for (d_idx, day) in week.days.iter().enumerate() {
                let col_x = MARGIN_X + staff_w + d_idx as f32 * day_w;
                if day.is_weekend {
                    marks.push(Mark::Fill {
                        x: col_x,
                        y,
                        w: day_w,
                        h: m.thead_h,
                        r: 0.,
                        gray: 0.87,
                    });
                }
                marks.push(Mark::Outline {
                    x: col_x,
                    y,
                    w: day_w,
                    h: m.thead_h,
                    r: 0.,
                    gray: 0.45,
                    line: 0.5,
                    dash: Vec::new(),
                });
                let label = match day.date {
                    Some(d) => format!(
                        "{} {} {}",
                        short_weekday(d.weekday()),
                        short_month(d),
                        d.day()
                    ),
                    None => short_weekday(day.weekday).to_owned(),
                };
                push_text(
                    &mut marks,
                    col_x + 4.,
                    th_baseline,
                    m.head_size,
                    day.in_range,
                    ellipsize(&face, &label, m.head_size, day_w - 6.),
                    Some([col_x + 2., y, day_w - 4., m.thead_h]),
                );
            }
            let hrs_x = MARGIN_X + staff_w + 7. * day_w;
            push_text(
                &mut marks,
                hrs_x + 4.,
                th_baseline,
                m.head_size,
                true,
                "Hours".to_owned(),
                Some([hrs_x + 2., y, hours_w - 4., m.thead_h]),
            );
            y += m.thead_h;

            // Body rows
            if week.rows.is_empty() {
                marks.push(Mark::Outline {
                    x: MARGIN_X,
                    y,
                    w: usable_w,
                    h: m.min_row_h,
                    r: 0.,
                    gray: 0.65,
                    line: 0.5,
                    dash: Vec::new(),
                });
                push_text(
                    &mut marks,
                    MARGIN_X + 6.,
                    y + m.min_row_h * 0.65,
                    m.staff_size,
                    false,
                    "No shifts scheduled for this week.".to_owned(),
                    Some([MARGIN_X + 4., y, usable_w - 8., m.min_row_h]),
                );
                y += m.min_row_h;
            } else {
                let box_h = m.shift_box_h();
                for slice in slices {
                    let row = &week.rows[slice.row_idx];
                    let rh = slice.height;
                    let is_open_row = row.id.is_none();
                    if is_open_row {
                        marks.push(Mark::Fill {
                            x: MARGIN_X,
                            y,
                            w: usable_w,
                            h: rh,
                            r: 0.,
                            gray: 0.96,
                        });
                    }
                    // Staff cell
                    marks.push(Mark::Outline {
                        x: MARGIN_X,
                        y,
                        w: staff_w,
                        h: rh,
                        r: 0.,
                        gray: 0.65,
                        line: 0.5,
                        dash: Vec::new(),
                    });
                    let label = row_label(row, slice.is_continuation);
                    let name_lines = wrap_name(&face, &label, m.staff_size, staff_w - 8.);
                    for (li, line) in name_lines.into_iter().enumerate() {
                        let ly =
                            y + m.cell_pad_y + m.staff_size + li as f32 * (m.staff_size * 1.25);
                        push_text(
                            &mut marks,
                            MARGIN_X + 4.,
                            ly,
                            m.staff_size,
                            is_open_row,
                            line,
                            Some([MARGIN_X + 2., y, staff_w - 4., rh]),
                        );
                    }

                    // 7 day cells (only this slice's shift index range)
                    for (d_idx, day) in week.days.iter().enumerate() {
                        let col_x = MARGIN_X + staff_w + d_idx as f32 * day_w;
                        if !day.in_range {
                            marks.push(Mark::Fill {
                                x: col_x,
                                y,
                                w: day_w,
                                h: rh,
                                r: 0.,
                                gray: 0.94,
                            });
                        } else if day.is_weekend && !is_open_row {
                            marks.push(Mark::Fill {
                                x: col_x,
                                y,
                                w: day_w,
                                h: rh,
                                r: 0.,
                                gray: 0.97,
                            });
                        }
                        marks.push(Mark::Outline {
                            x: col_x,
                            y,
                            w: day_w,
                            h: rh,
                            r: 0.,
                            gray: 0.7,
                            line: 0.45,
                            dash: Vec::new(),
                        });
                        if !day.in_range {
                            if !slice.is_continuation {
                                push_text(
                                    &mut marks,
                                    col_x + 4.,
                                    y + m.cell_pad_y + m.staff_size,
                                    m.staff_size,
                                    false,
                                    "—".to_owned(),
                                    Some([col_x + 2., y, day_w - 4., rh]),
                                );
                            }
                            continue;
                        }
                        let day_shifts = &row.by_day[d_idx];
                        let s_start = slice.shift_start.min(day_shifts.len());
                        let s_end = slice.shift_end.min(day_shifts.len());
                        for (local_idx, shift) in day_shifts[s_start..s_end].iter().enumerate() {
                            let sx = col_x + 2.5;
                            let sw = day_w - 5.;
                            let sy = y + m.cell_pad_y + local_idx as f32 * (box_h + m.shift_gap);
                            marks.push(Mark::Fill {
                                x: sx,
                                y: sy,
                                w: sw,
                                h: box_h,
                                r: 1.5,
                                gray: if shift.is_open { 1.0 } else { 0.93 },
                            });
                            marks.push(Mark::Outline {
                                x: sx,
                                y: sy,
                                w: sw,
                                h: box_h,
                                r: 1.5,
                                gray: if shift.is_open { 0.25 } else { 0.45 },
                                line: if shift.is_open { 0.85 } else { 0.55 },
                                dash: if shift.is_open {
                                    vec![2.5, 2.0]
                                } else {
                                    Vec::new()
                                },
                            });
                            push_text(
                                &mut marks,
                                sx + 3.,
                                sy + m.shift_pad_y + m.code_size * 0.92,
                                m.code_size,
                                true,
                                ellipsize(&face, &shift.position, m.code_size, sw - 5.),
                                Some([sx + 1., sy, sw - 2., box_h]),
                            );
                            push_text(
                                &mut marks,
                                sx + 3.,
                                sy + m.shift_pad_y + m.code_size * 1.15 + m.time_size * 0.95,
                                m.time_size,
                                false,
                                ellipsize(&face, &shift.time, m.time_size, sw - 5.),
                                Some([sx + 1., sy, sw - 2., box_h]),
                            );
                        }
                    }

                    // Hours cell: report weekly total once on the row's first slice.
                    marks.push(Mark::Outline {
                        x: hrs_x,
                        y,
                        w: hours_w,
                        h: rh,
                        r: 0.,
                        gray: 0.65,
                        line: 0.5,
                        dash: Vec::new(),
                    });
                    if !slice.is_continuation {
                        let hrs = format_row_hours(row.total_minutes);
                        push_text(
                            &mut marks,
                            hrs_x + 4.,
                            y + m.cell_pad_y + m.staff_size,
                            m.staff_size,
                            false,
                            ellipsize(&face, &hrs, m.staff_size, hours_w - 6.),
                            Some([hrs_x + 2., y, hours_w - 4., rh]),
                        );
                    }
                    y += rh;
                }
            }

            // Footer totals row on the final sheet of each week
            if chunk_idx + 1 == chunk_count {
                marks.push(Mark::Fill {
                    x: MARGIN_X,
                    y,
                    w: usable_w,
                    h: m.tfoot_h,
                    r: 0.,
                    gray: 0.94,
                });
                marks.push(Mark::Outline {
                    x: MARGIN_X,
                    y,
                    w: usable_w,
                    h: m.tfoot_h,
                    r: 0.,
                    gray: 0.35,
                    line: 0.75,
                    dash: Vec::new(),
                });
                let tf_base = y + m.tfoot_h * 0.68;
                push_text(
                    &mut marks,
                    MARGIN_X + 4.,
                    tf_base,
                    m.foot_size,
                    true,
                    "Shifts filled".to_owned(),
                    Some([MARGIN_X + 2., y, staff_w - 4., m.tfoot_h]),
                );
                for (d_idx, day) in week.days.iter().enumerate() {
                    let col_x = MARGIN_X + staff_w + d_idx as f32 * day_w;
                    marks.push(Mark::Outline {
                        x: col_x,
                        y,
                        w: day_w,
                        h: m.tfoot_h,
                        r: 0.,
                        gray: 0.55,
                        line: 0.5,
                        dash: Vec::new(),
                    });
                    let text = if !day.in_range {
                        "—".to_owned()
                    } else {
                        let filled = week.filled_by_day[d_idx];
                        let open = week.open_by_day[d_idx];
                        format!("{}/{}", filled, filled + open)
                    };
                    push_text(
                        &mut marks,
                        col_x + 4.,
                        tf_base,
                        m.foot_size,
                        day.in_range,
                        ellipsize(&face, &text, m.foot_size, day_w - 6.),
                        Some([col_x + 2., y, day_w - 4., m.tfoot_h]),
                    );
                }
                let week_hours_text = format_hours_value(week.assigned_week_minutes);
                push_text(
                    &mut marks,
                    hrs_x + 4.,
                    tf_base,
                    m.foot_size,
                    true,
                    ellipsize(&face, &week_hours_text, m.foot_size, hours_w - 6.),
                    Some([hrs_x + 2., y, hours_w - 4., m.tfoot_h]),
                );
            }

            pending.push(PendingSheet {
                label: format!("Week {} · {}", week.index + 1, range_label),
                marks,
            });
        }
    }

    if pending.is_empty() {
        let mut marks = Vec::new();
        push_text(
            &mut marks,
            MARGIN_X,
            MARGIN_TOP + 14.,
            12.,
            true,
            ellipsize(&face, &title_line, 12., usable_w),
            None,
        );
        push_text(
            &mut marks,
            MARGIN_X,
            MARGIN_TOP + 34.,
            9.,
            false,
            "No assignments in this schedule.".to_owned(),
            None,
        );
        pending.push(PendingSheet {
            label: title_line,
            marks,
        });
    }

    let total_pages = pending.len();
    let foot_size = 7.0;
    let legend_note = format!(
        "+1d Starts the following day · Dashed box: Open shift · Landscape {paper_label} · Staff copy · Planned hours (not payroll)"
    );
    let sheets = pending
        .into_iter()
        .enumerate()
        .map(|(i, mut page)| {
            let page_num = format!("Page {} of {}", i + 1, total_pages);
            let num_w = face.width(&page_num, foot_size);
            let legend_max_w = (usable_w - num_w - 12.).max(60.);
            push_text(
                &mut page.marks,
                MARGIN_X,
                footer_baseline,
                foot_size,
                false,
                ellipsize(&face, &legend_note, foot_size, legend_max_w),
                Some([MARGIN_X, content_bottom, legend_max_w, FOOTER_BAND_H]),
            );
            push_text(
                &mut page.marks,
                page_w - MARGIN_X - num_w,
                footer_baseline,
                foot_size,
                false,
                page_num,
                Some([
                    page_w - MARGIN_X - num_w - 2.,
                    content_bottom,
                    num_w + 4.,
                    FOOTER_BAND_H,
                ]),
            );
            Sheet {
                label: page.label,
                marks: page.marks,
            }
        })
        .collect();
    Ok(sheets)
}
