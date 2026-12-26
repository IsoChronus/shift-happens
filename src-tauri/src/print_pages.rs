//! The pages people hang up or take home: the whole roster on one page, and a
//! calendar for each person. Both are laid out here once, as plain shapes. The
//! screen shows those shapes, the printer prints them and the PDF draws them,
//! so all three are the same page.
use crate::{
    database::{self, DatabasePaths},
    error::{AppError, AppResult, ErrorCode},
    export_pdf::Face,
    export_snapshot::{ExportFormat, PRINT_ROW_LIMIT, row_limit, structural},
    local_values::{LocalDate, LocalDateTime, LocalInterval, Weekday},
    roster_labels::{CapturedPosition, Labels, Source, position_labels},
    text::{NAME_SCALAR_LIMIT, normalize_required_text, stable_text_order_key},
};
use serde::{Deserialize, Serialize};
use sqlx::{Connection, FromRow, Sqlite, Transaction};
use std::{
    collections::{BTreeMap, BTreeSet},
    hash::{DefaultHasher, Hasher},
};
use unicode_normalization::UnicodeNormalization;

mod people;
mod sheet;
mod wall;
pub use sheet::{Ink, Mark, Sheet};
use sheet::{day, day_in_year, long_range, short_range};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PagesKind {
    /// Everyone on one page, a row each.
    Wall,
    /// A calendar page for each person.
    People,
}
#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Paper {
    #[default]
    Letter,
    A4,
}
impl Paper {
    /// Width and height in points. The pages are always landscape.
    pub(crate) fn size(self) -> (f32, f32) {
        match self {
            Self::Letter => (792., 612.),
            Self::A4 => (841.89, 595.28),
        }
    }
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PagesChoice {
    pub kind: PagesKind,
    pub weeks: i64,
    /// One of the ranges the last answer listed, by its id.
    pub range: Option<String>,
    pub paper: Paper,
    pub week_start: Weekday,
    /// Whose calendars to make. Everyone with a shift when left out.
    pub people: Option<BTreeSet<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PagesRequest {
    pub schedule_id: String,
    pub pages: PagesChoice,
}

/// How many weeks can go on a page.
const WEEKS: [i64; 4] = [1, 2, 4, 6];
const WEEK: [Weekday; 7] = [
    Weekday::Monday,
    Weekday::Tuesday,
    Weekday::Wednesday,
    Weekday::Thursday,
    Weekday::Friday,
    Weekday::Saturday,
    Weekday::Sunday,
];

/// Days that can be shown together.
#[derive(Serialize)]
pub struct Range {
    /// Its first and last day. Two ranges can start on the same day.
    pub id: String,
    pub label: String,
    /// Days of other schedules, before and after this one.
    pub days_before: i64,
    pub days_after: i64,
}
#[derive(Serialize)]
pub struct PagePerson {
    pub id: String,
    pub name: String,
    pub shifts: usize,
}
#[derive(Serialize)]
pub struct PrintPages {
    pub schedule_id: String,
    pub schedule_name: String,
    pub revision: i64,
    pub ranges: Vec<Range>,
    /// The chosen range: its place in `ranges`.
    pub range: usize,
    pub people: Vec<PagePerson>,
    pub width: f32,
    pub height: f32,
    pub pages: Vec<Sheet>,
    /// Changes when anything on the pages does.
    pub digest: String,
    #[serde(skip)]
    pub shifts: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Band {
    Day,
    Evening,
    Night,
}
/// A shift's start and end, in minutes from midnight of the day it is listed on.
/// Either can be on the next day.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Timing {
    start: i64,
    end: i64,
}
fn clock(minutes: i64) -> String {
    let minutes = minutes.rem_euclid(1440);
    format!("{:02}{:02}", minutes / 60, minutes % 60)
}
impl Timing {
    fn next_day(self) -> bool {
        self.start >= 1440
    }
    fn text(self) -> String {
        format!("{}–{}", clock(self.start), clock(self.end))
    }
}
struct Shift {
    date: LocalDate,
    /// The person's place in the list, or nobody for an open shift.
    person: Option<usize>,
    /// What the shift is called, as its place in `codes`.
    code: usize,
    timing: Timing,
    start: LocalDateTime,
    end: LocalDateTime,
    paid: i64,
}
impl Shift {
    /// "0645–1515", with the weekday in front when it starts on the next day.
    fn times(&self) -> String {
        if self.timing.next_day() {
            let weekday = sheet::short_weekday(self.start.date().weekday(), 3);
            format!("{weekday} {}", self.timing.text())
        } else {
            self.timing.text()
        }
    }
}
/// What is written in a cell: a position in one part of the day.
struct Code {
    text: String,
    band: Band,
    order: i64,
}
struct Person {
    id: String,
    name: String,
    /// Hidden shifts in the same plan that can share time with a calendar.
    before: Vec<LocalInterval>,
    after: Vec<LocalInterval>,
}
struct Plan {
    id: String,
    name: String,
    first: LocalDate,
    last: LocalDate,
    status: &'static str,
    revision: i64,
}
/// Everything that can be on a page, for the days that were asked for.
struct Roster {
    today: LocalDate,
    week_start: Weekday,
    /// Each day with the schedule it belongs to, if it has one.
    days: Vec<(LocalDate, Option<usize>)>,
    plans: Vec<Plan>,
    people: Vec<Person>,
    codes: Vec<Code>,
    /// By when they start.
    shifts: Vec<Shift>,
}
/// A wall page puts the dates on the left. A calendar puts them after the name.
struct Facts {
    range: String,
    lead: String,
    detail: Detail,
    end: String,
}
enum Detail {
    Name(String),
    Mixed { spans: String, width: f32 },
}
/// Accessible sheet labels have room for every draft and final date span.
impl std::fmt::Display for Facts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.range)?;
        if let Detail::Mixed { spans, .. } = &self.detail {
            write!(f, ". {spans}")?;
        }
        Ok(())
    }
}
impl Roster {
    fn first(&self) -> LocalDate {
        self.days[0].0
    }
    fn last(&self) -> LocalDate {
        self.days[self.days.len() - 1].0
    }
    fn facts(&self, face: &Face, kind: PagesKind) -> Facts {
        let range = long_range(self.first(), self.last());
        let lead = match kind {
            PagesKind::Wall => String::new(),
            PagesKind::People => format!("{range}. "),
        };
        let printed = format!("printed {}", day_in_year(self.today));
        let plan = &self.plans[0];
        // The stretches of days that have one status each.
        let mut parts: Vec<(&str, LocalDate, LocalDate)> = Vec::new();
        for (date, plan) in &self.days {
            let Some(plan) = plan else { continue };
            let status = self.plans[*plan].status;
            match parts.last_mut() {
                Some((other, _, end)) if *other == status && later(*end, 1) == *date => {
                    *end = *date;
                }
                _ => parts.push((status, *date, *date)),
            }
        }
        if parts.iter().any(|(status, ..)| *status != plan.status) {
            // "Final Dec 20 – 26, draft Dec 27 – Jan 30"
            let spans = parts
                .iter()
                .enumerate()
                .map(|(i, (status, first, last))| {
                    let status = if i == 0 {
                        (*status).to_owned()
                    } else {
                        status.to_lowercase()
                    };
                    format!("{status} {}", short_range(*first, *last))
                })
                .collect::<Vec<_>>()
                .join(", ");
            let width = face.width(&spans, sheet::FACT_SIZE);
            return Facts {
                range,
                lead,
                detail: Detail::Mixed { spans, width },
                end: format!(", {printed}"),
            };
        }
        // A schedule is named after its dates unless someone named it.
        let dates = [
            long_range(plan.first, plan.last),
            format!("{} – {}", day(plan.first), day(plan.last)),
            short_range(plan.first, plan.last),
            format!("{} to {}", plan.first.format(), plan.last.format()),
        ];
        let alone = self
            .days
            .iter()
            .all(|(_, plan)| plan.is_none_or(|plan| plan == 0));
        let mut name = String::new();
        if alone && !dates.contains(&plan.name) {
            name.extend(plan.name.chars().take(48));
            if name.len() < plan.name.len() {
                name = format!("{}…", name.trim_end());
            }
        }
        let stop = if name.is_empty() { "" } else { ". " };
        let status = plan.status;
        Facts {
            range,
            lead,
            detail: Detail::Name(name),
            end: format!("{stop}{status}, {printed}"),
        }
    }
}

/// Text as it can stand on one line.
fn clean(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .nfc()
        .take(NAME_SCALAR_LIMIT)
        .collect()
}

#[derive(FromRow)]
struct PlanRow {
    id: String,
    name: String,
    start_date: String,
    end_date: String,
    status: String,
    archived_at: Option<String>,
    revision: i64,
}
impl PlanRow {
    fn read(self) -> AppResult<Plan> {
        let first = LocalDate::parse(&self.start_date)?;
        let last = LocalDate::parse(&self.end_date)?;
        if last < first {
            return Err(structural());
        }
        Ok(Plan {
            id: self.id,
            name: clean(&self.name),
            first,
            last,
            status: match (self.archived_at, self.status.as_str()) {
                (Some(_), _) => "Archived",
                (None, "final") => "Final",
                _ => "Draft",
            },
            revision: self.revision,
        })
    }
}
/// The schedule and those that can fill the days around it. As on the board, a
/// final one goes first, then the nearest, then the newest, and one that shares
/// days with this schedule is left out.
async fn plans(tx: &mut Transaction<'_, Sqlite>, id: &str, days: i64) -> AppResult<Vec<Plan>> {
    let plan = sqlx::query_as::<_, PlanRow>(
        "SELECT id,name,start_date,end_date,status,archived_at,revision FROM schedules WHERE id=?",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| AppError::new(ErrorCode::NotFound, "Select an existing schedule."))?
    .read()?;
    let extra = days - plan.last.days_since(plan.first) - 1;
    let mut plans = vec![plan];
    if extra > 0 && plans[0].status != "Archived" {
        let others = sqlx::query_as::<_, PlanRow>(
            "SELECT id,name,start_date,end_date,status,archived_at,revision FROM schedules
             WHERE id<>?1 AND archived_at IS NULL
                AND ((start_date>?2 AND start_date<=?3) OR (end_date<?4 AND end_date>=?5))
             ORDER BY status='final' DESC,
                CASE WHEN start_date>?2 THEN julianday(start_date)-julianday(?2)
                    ELSE julianday(?4)-julianday(end_date) END,
                created_at DESC,id",
        )
        .bind(id)
        .bind(plans[0].last.format())
        .bind(
            plans[0]
                .last
                .add_days(extra)
                .map_or_else(|_| "9999-12-31".to_owned(), LocalDate::format),
        )
        .bind(plans[0].first.format())
        .bind(
            plans[0]
                .first
                .subtract_days(extra)
                .map_or_else(|_| "0001-01-01".to_owned(), LocalDate::format),
        )
        .fetch_all(&mut **tx)
        .await?;
        for other in others {
            plans.push(other.read()?);
        }
    }
    Ok(plans)
}
/// Move within an already bounded date range.
fn later(date: LocalDate, days: i64) -> LocalDate {
    date.add_days(days).unwrap_or(date)
}
fn range_id((first, last): (LocalDate, LocalDate)) -> String {
    format!("{}/{}", first.format(), last.format())
}
fn covering(plans: &[Plan], date: LocalDate) -> Option<usize> {
    plans
        .iter()
        .position(|plan| (plan.first..=plan.last).contains(&date))
}
/// The stretches of so many days that this schedule can be shown in. A long
/// schedule is cut up. A short one is shown alone, or with the days before or
/// after it when another schedule covers those.
fn ranges(plans: &[Plan], days: i64) -> Vec<(LocalDate, LocalDate)> {
    let plan = &plans[0];
    let length = plan.last.days_since(plan.first) + 1;
    if length > days {
        return (0..length)
            .step_by(days as usize)
            .map(|from| {
                let last = (from + days - 1).min(length - 1);
                (later(plan.first, from), later(plan.first, last))
            })
            .collect();
    }
    let extra = days - length;
    let covered = |date: &LocalDate| covering(plans, *date).is_some();
    let before = (1..=extra)
        .rev()
        .filter_map(|n| plan.first.subtract_days(n).ok())
        .find(covered)
        .map(|first| (first, plan.last));
    let after = (1..=extra)
        .rev()
        .filter_map(|n| plan.last.add_days(n).ok())
        .find(covered)
        .map(|last| (plan.first, last));
    [(plan.first, plan.last)]
        .into_iter()
        .chain(before)
        .chain(after)
        .collect()
}
/// The place of the range to show until one is chosen.
fn first_shown(
    plan: &Plan,
    ranges: &[(LocalDate, LocalDate)],
    weeks: i64,
    today: LocalDate,
) -> usize {
    let length = plan.last.days_since(plan.first) + 1;
    if length > weeks * 7 {
        // The days that are on now.
        return ranges
            .iter()
            .position(|(first, last)| (first..=last).contains(&&today))
            .unwrap_or(0);
    }
    // Someone who asks for more weeks than the schedule needs wants the days
    // around it too: those after it before those that are over, as on the board.
    let enough = WEEKS.iter().find(|weeks| *weeks * 7 >= length);
    if enough == Some(&weeks) {
        0
    } else {
        ranges.len() - 1
    }
}

#[derive(FromRow)]
struct ShiftRow {
    schedule_date: String,
    coverage_sort_order_snapshot: i64,
    #[sqlx(flatten)]
    position: CapturedPosition,
    shift_category_snapshot: String,
    shift_night_snapshot: bool,
    shift_paid_minutes_snapshot: i64,
    assigned_employee_id: Option<String>,
    employee_name: Option<String>,
    open_shift: i64,
    actual_start_datetime: String,
    actual_end_datetime: String,
}

async fn roster(
    tx: &mut Transaction<'_, Sqlite>,
    plans: Vec<Plan>,
    (first, last): (LocalDate, LocalDate),
    today: LocalDate,
    choice: &PagesChoice,
) -> AppResult<Roster> {
    let days: Vec<_> = (0..=last.days_since(first))
        .map(|n| later(first, n))
        .map(|date| (date, covering(&plans, date)))
        .collect();
    // Only the winning roster for each date counts toward the print limit.
    // Keep plan/date order for ties, and use the schedule/date index for each day.
    let mut selected: Vec<_> = days
        .iter()
        .filter_map(|(date, owner)| owner.map(|index| (index, *date)))
        .collect();
    selected.sort_unstable();
    // A visible day can share a code with a position on a hidden day.
    // Count winning dates, since neighbors can overlap one another.
    let partial: Vec<_> = selected
        .chunk_by(|a, b| a.0 == b.0)
        .filter_map(|dates| {
            let plan = &plans[dates[0].0];
            let length = plan.last.days_since(plan.first) + 1;
            (dates.len() as i64 != length).then_some(plan.id.as_str())
        })
        .collect();
    let selected: Vec<_> = selected
        .into_iter()
        .map(|(index, date)| serde_json::json!({"plan": plans[index].id, "date": date.format()}))
        .collect();
    let rows = sqlx::query_as::<_, ShiftRow>(
        "SELECT a.schedule_date,a.coverage_sort_order_snapshot,a.shift_position_id,
            substr(a.position_name_snapshot,1,400) AS position_name_snapshot,
            substr(a.position_display_snapshot,1,400) AS position_display_snapshot,
            a.position_seed_key_snapshot,a.shift_category_snapshot,a.shift_night_snapshot,
            a.shift_paid_minutes_snapshot,a.assigned_employee_id,
            substr(coalesce(nullif(trim(a.employee_display_name_snapshot),''),
                nullif(trim(coalesce(a.employee_first_name_snapshot,'')||' '
                    ||coalesce(a.employee_last_name_snapshot,'')),''),
                e.display_name),1,400) AS employee_name,
            a.open_shift,a.actual_start_datetime,a.actual_end_datetime
         FROM json_each(?) d CROSS JOIN schedule_assignments a
         LEFT JOIN employees e ON e.id=a.assigned_employee_id
         WHERE a.schedule_id=(d.value->>'plan') AND a.schedule_date=(d.value->>'date')
         ORDER BY d.key,a.coverage_sort_order_snapshot,
            a.coverage_slot_index_snapshot,a.actual_start_datetime,a.id LIMIT ?",
    )
    .bind(serde_json::to_string(&selected).map_err(|_| structural())?)
    .bind((PRINT_ROW_LIMIT + 1) as i64)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() > PRINT_ROW_LIMIT {
        return Err(row_limit(ExportFormat::Print, rows.len(), false));
    }
    let (codes, code_ids) = {
        let positions = if rows.is_empty() {
            Vec::new()
        } else {
            CapturedPosition::read(tx, &partial).await?
        };
        position_codes(&rows, &positions)
    };
    let mut roster = Roster {
        today,
        week_start: choice.week_start,
        days,
        plans,
        people: Vec::new(),
        codes,
        shifts: Vec::new(),
    };
    // Someone renamed between two schedules goes by the later name.
    let mut names = BTreeMap::new();
    let primary = roster.plans[0].first..=roster.plans[0].last;
    // Reuse the visible shifts when they cover the entire main schedule.
    let mut captured = (first <= *primary.start() && last >= *primary.end()).then(BTreeSet::new);
    let mut shifts: Vec<(Option<String>, Shift)> = Vec::new();
    for (row, code) in rows.into_iter().zip(code_ids) {
        let date = LocalDate::parse(&row.schedule_date).map_err(|_| structural())?;
        let start = LocalDateTime::parse(&row.actual_start_datetime).map_err(|_| structural())?;
        let end = LocalDateTime::parse(&row.actual_end_datetime).map_err(|_| structural())?;
        let person = match (row.open_shift, row.assigned_employee_id) {
            (0, Some(id)) => {
                let name = clean(row.employee_name.as_deref().unwrap_or(""));
                let name = if name.is_empty() {
                    "Unknown employee".to_owned()
                } else {
                    name
                };
                if let Some(all) = &mut captured
                    && primary.contains(&date)
                {
                    all.insert((id.clone(), name.clone()));
                }
                match names.get(&id) {
                    Some((seen, _)) if *seen > date => {}
                    _ => {
                        names.insert(id.clone(), (date, name));
                    }
                }
                Some(id)
            }
            _ => None,
        };
        let from = date.midnight();
        let shift = Shift {
            date,
            person: None,
            code,
            timing: Timing {
                start: crate::local_values::whole_minutes_between(from, start),
                end: crate::local_values::whole_minutes_between(from, end),
            },
            start,
            end,
            paid: row.shift_paid_minutes_snapshot,
        };
        shifts.push((person, shift));
    }
    let mut people: BTreeMap<String, String> = names
        .into_iter()
        .map(|(id, (_, name))| (id, name))
        .collect();
    // Someone with no shifts is still on a page that is in use, as on the board.
    if last >= today && roster.plans[0].status != "Archived" {
        let staff: Vec<(String, String)> = sqlx::query_as(
            "SELECT id,display_name FROM employees
             WHERE active_status='active' AND archived_at IS NULL",
        )
        .fetch_all(&mut **tx)
        .await?;
        for (id, name) in staff {
            people.entry(id).or_insert_with(|| clean(&name));
        }
    }
    let labels = match captured {
        Some(all) => Labels::with_additions(all, &people),
        None => Labels::with_additions(
            Labels::read_names(tx, &roster.plans[0].id, Source::Assignments).await?,
            &people,
        ),
    };
    roster.people = people
        .into_iter()
        .map(|(id, mut name)| {
            labels.apply(&id, &mut name);
            Person {
                id,
                name,
                before: Vec::new(),
                after: Vec::new(),
            }
        })
        .collect();
    roster
        .people
        .sort_by_cached_key(|person| (stable_text_order_key(&person.name), person.id.clone()));
    let places: BTreeMap<_, _> = roster
        .people
        .iter()
        .enumerate()
        .map(|(i, person)| (person.id.clone(), i))
        .collect();
    roster.shifts = shifts
        .into_iter()
        .map(|(person, shift)| Shift {
            person: person.and_then(|id| places.get(&id).copied()),
            ..shift
        })
        .collect();
    roster.shifts.sort_by_key(|shift| (shift.start, shift.date));
    if matches!(choice.kind, PagesKind::People) {
        // Hidden days affect only shared pay. They must not add names, dates,
        // positions or shifts to the printed selection or its row limit.
        for (edge, before) in [(first, true), (last, false)] {
            let Some(plan) = covering(&roster.plans, edge).map(|i| &roster.plans[i]) else {
                continue;
            };
            let Ok(date) = (if before {
                edge.subtract_days(1)
            } else {
                edge.add_days(1)
            }) else {
                continue;
            };
            if date < plan.first || date > plan.last {
                continue;
            }
            let adjacent: Vec<(String, String, String)> = sqlx::query_as(
                "SELECT assigned_employee_id,actual_start_datetime,actual_end_datetime
                 FROM schedule_assignments WHERE schedule_id=? AND schedule_date=?
                   AND assigned_employee_id IS NOT NULL AND open_shift=0",
            )
            .bind(&plan.id)
            .bind(date.format())
            .fetch_all(&mut **tx)
            .await?;
            for (id, start, end) in adjacent {
                let Some(&index) = places.get(&id) else {
                    continue;
                };
                let interval = LocalInterval::parse(&start, &end).map_err(|_| structural())?;
                if before && interval.end() > first.midnight() {
                    roster.people[index].before.push(interval);
                } else if !before && interval.start().date() == date {
                    roster.people[index].after.push(interval);
                }
            }
        }
    }
    Ok(roster)
}
fn position_codes(rows: &[ShiftRow], captured: &[CapturedPosition]) -> (Vec<Code>, Vec<usize>) {
    let names = position_labels(
        rows.iter()
            .map(|row| row.position.key())
            .chain(captured.iter().map(CapturedPosition::key)),
        clean,
    );

    // Group by the final label, so different snapshots of one position can
    // still share a key entry when they resolve to the same text.
    let mut ids = BTreeMap::new();
    let mut codes = Vec::new();
    let mut indices = Vec::with_capacity(rows.len());
    for row in rows {
        // A shift can count as a night independently of its category.
        let band = match (
            row.shift_night_snapshot,
            row.shift_category_snapshot.as_str(),
        ) {
            (true, _) | (_, "night") => Band::Night,
            (_, "evening") => Band::Evening,
            _ => Band::Day,
        };
        let text = &names[&row.position.key()];
        let order = row.coverage_sort_order_snapshot;
        let index = *ids.entry((band, text)).or_insert_with(|| {
            codes.push(Code {
                text: text.clone(),
                band,
                order,
            });
            codes.len() - 1
        });
        codes[index].order = codes[index].order.min(order);
        indices.push(index);
    }
    (codes, indices)
}

struct Loaded {
    roster: Roster,
    ranges: Vec<(LocalDate, LocalDate)>,
    range: usize,
}
async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    choice: &PagesChoice,
) -> AppResult<Loaded> {
    let today: String = sqlx::query_scalar("SELECT date('now','localtime')")
        .fetch_one(&mut **tx)
        .await?;
    let today = LocalDate::parse(&today)?;
    let days = choice.weeks * 7;
    let plans = plans(tx, id, days).await?;
    let ranges = ranges(&plans, days);
    let range = choice
        .range
        .as_ref()
        .and_then(|id| ranges.iter().position(|range| range_id(*range) == *id))
        .unwrap_or_else(|| first_shown(&plans[0], &ranges, choice.weeks, today));
    let roster = roster(tx, plans, ranges[range], today, choice).await?;
    Ok(Loaded {
        roster,
        ranges,
        range,
    })
}

/// The pages for a schedule, as they come out of the printer.
pub async fn build(paths: &DatabasePaths, request: PagesRequest) -> AppResult<PrintPages> {
    let PagesRequest {
        schedule_id,
        pages: choice,
    } = request;
    normalize_required_text(&schedule_id)?;
    if !WEEKS.contains(&choice.weeks) {
        return Err(AppError::new(
            ErrorCode::OutOfRange,
            "Choose 1, 2, 4 or 6 weeks.",
        ));
    }
    let mut connection = database::open_validation_reader(paths).await?;
    let loaded = async {
        let mut tx = connection.begin().await?;
        let result = load(&mut tx, &schedule_id, &choice).await;
        tx.rollback().await?;
        result
    }
    .await;
    let loaded = database::close_after(connection, loaded).await?;
    tauri::async_runtime::spawn_blocking(move || lay_out(loaded, &choice))
        .await
        .map_err(|_| crate::export_xlsx::generation_error())?
}
fn lay_out(loaded: Loaded, choice: &PagesChoice) -> AppResult<PrintPages> {
    let Loaded {
        roster,
        ranges,
        range,
    } = loaded;
    let face = Face::open()?;
    let (width, height) = choice.paper.size();
    let mut by_person = vec![Vec::new(); roster.people.len()];
    for shift in &roster.shifts {
        if let Some(person) = shift.person {
            by_person[person].push(shift);
        }
    }
    let (pages, shifts) = match choice.kind {
        PagesKind::Wall => (
            wall::pages(&roster, &face, width, height),
            roster.shifts.len(),
        ),
        PagesKind::People => {
            let captions = people::captions(&roster, &face, width);
            let mut shifts = 0;
            let mut pages = Vec::new();
            for (i, person) in roster.people.iter().enumerate() {
                let selected = match &choice.people {
                    Some(chosen) => chosen.contains(&person.id),
                    None => !by_person[i].is_empty(),
                };
                if selected {
                    shifts += by_person[i].len();
                    pages.push(people::page(
                        &roster,
                        &face,
                        i,
                        &captions,
                        &by_person[i],
                        width,
                        height,
                    ));
                }
            }
            (pages, shifts)
        }
    };
    // Hash the JSON array one sheet at a time so previewing many calendars
    // doesn't require another complete copy of the print job.
    let mut digest = DefaultHasher::new();
    let mut buffer = Vec::new();
    digest.write(b"[");
    for (i, page) in pages.iter().enumerate() {
        buffer.clear();
        if i > 0 {
            buffer.push(b',');
        }
        serde_json::to_writer(&mut buffer, page)
            .map_err(|_| crate::export_xlsx::generation_error())?;
        digest.write(&buffer);
    }
    digest.write(b"]");
    let plan = &roster.plans[0];
    Ok(PrintPages {
        schedule_id: plan.id.clone(),
        schedule_name: plan.name.clone(),
        revision: plan.revision,
        shifts,
        ranges: ranges
            .into_iter()
            .map(|(first, last)| Range {
                id: range_id((first, last)),
                label: short_range(first, last),
                days_before: plan.first.days_since(first).max(0),
                days_after: last.days_since(plan.last).max(0),
            })
            .collect(),
        range,
        people: roster
            .people
            .into_iter()
            .zip(by_person.iter().map(Vec::len))
            .map(|(person, shifts)| PagePerson {
                id: person.id,
                name: person.name,
                shifts,
            })
            .collect(),
        width,
        height,
        pages,
        digest: format!("{:016x}", digest.finish()),
    })
}
