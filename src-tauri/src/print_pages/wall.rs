//! The wall page: a row for each person and a column for each day, with a key to
//! the shift codes. More people than fit continue on a next page, under the same
//! heading.
use super::{
    Band, Code, PRINT_ROW_LIMIT, PagesKind, Roster, Shift, Timing, WEEK, clock,
    sheet::{
        Area, BOLD, BOTTOM, Canvas, Ink, SEMIBOLD, SIDE, SMALLEST, Sheet, TOP, Type, bold, day,
        fit, plain, short_names, short_range, short_weekday, shorten, stand,
    },
};
use crate::{
    export_pdf::Face,
    local_values::{LocalDate, Weekday},
    text::name_key,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

/// The empty space between a box and the lines around its cell.
const PAD: f32 = 1.3;
/// The space between two boxes in one cell.
const GAP: f32 = 1.;
/// More shifts than this in one cell go on another line.
const STACK: usize = 4;
const KEY_SIZE: f32 = 8.25;
const KEY_LINE: f32 = 10.;
const KEY_BOX: f32 = 12.;
const KEY_PAD: f32 = 3.;
const GAP_HEADER: f32 = 9.;
const STACKED_TOTALS: f32 = 24.;
const WEEKDAY_SIZE: f32 = 8.25;
const WEEKDAY_GAP: f32 = 3.;
const TIME_GAP: f32 = 5.;
const MARKS: [&str; 5] = ["*", "†", "‡", "§", "¶"];

#[derive(Clone, Copy, PartialEq)]
enum Times {
    /// Beside the code.
    Beside,
    Under,
    /// Only in the key.
    Key,
}
/// Sizes for a number of days, in points.
struct Look {
    title: f32,
    /// Days side by side. More go in a second table below.
    columns: usize,
    /// The lowest and the highest a row can be.
    row: (f32, f32),
    /// The highest a box can be. A higher row leaves space around it.
    tall_box: f32,
    /// The lowest a box can be when several share a cell.
    small_box: f32,
    head: f32,
    totals: f32,
    name: f32,
    /// How much of the weekday is written.
    letters: usize,
    times: Times,
}
fn look(days: usize) -> Look {
    let four = Look {
        title: 18.75,
        columns: days,
        row: (12., 31.),
        tall_box: 24.,
        small_box: 10.,
        head: 27.,
        totals: 17.,
        name: 9.75,
        letters: 2,
        times: Times::Key,
    };
    match days {
        0..=7 => Look {
            row: (13., 33.),
            small_box: 11.,
            letters: 3,
            times: Times::Beside,
            ..four
        },
        8..=14 => Look {
            row: (21., 34.),
            tall_box: 28.,
            small_box: 18.5,
            letters: 3,
            times: Times::Under,
            ..four
        },
        15..=28 => four,
        _ => Look {
            title: 15.75,
            columns: 21,
            row: (11.5, 16.),
            small_box: 9.,
            head: 14.,
            totals: 13.,
            name: 9.,
            ..four
        },
    }
}

/// One line of the table. Someone with very many shifts in a day has more.
struct Line {
    label: String,
    open: bool,
    first: bool,
    /// The shifts in each column.
    cells: Vec<Vec<usize>>,
    /// The most in one cell.
    stack: usize,
}
impl Line {
    fn height(&self, row: f32, look: &Look) -> f32 {
        if self.stack < 2 {
            return row;
        }
        let boxes = self.stack as f32;
        row.max(boxes * look.small_box + (boxes - 1.) * GAP + 2. * PAD)
    }
}
/// The part of a table that is on one page.
struct Piece {
    table: usize,
    lines: Range<usize>,
    totals: bool,
    y: f32,
}

/// When a code's shifts are, for the key.
struct Hours {
    usual: Timing,
    /// Weekdays that have other times.
    weekdays: Vec<(Weekday, Timing)>,
    /// Times that follow neither, with their exact labels in the cells and key.
    odd: Vec<(Timing, String)>,
}
fn most_common(timings: impl Iterator<Item = Timing>, tied: Option<Timing>) -> Option<Timing> {
    let mut counts = BTreeMap::<Timing, usize>::new();
    for timing in timings {
        *counts.entry(timing).or_default() += 1;
    }
    let most = counts.values().copied().max()?;
    tied.filter(|timing| counts.get(timing) == Some(&most))
        .or_else(|| {
            counts
                .into_iter()
                .find(|(_, count)| *count == most)
                .map(|(timing, _)| timing)
        })
}
impl Hours {
    fn new(shifts: &[&Shift], times: Times, mut label: impl FnMut() -> String) -> Option<Self> {
        let all = || shifts.iter().copied();
        let usual = most_common(all().map(|shift| shift.timing), None)?;
        let weekdays = WEEK
            .into_iter()
            .filter_map(|weekday| {
                let on = all().filter(|shift| shift.date.weekday() == weekday);
                let timing = most_common(on.map(|shift| shift.timing), Some(usual))?;
                (timing != usual).then_some((weekday, timing))
            })
            .collect();
        let mut hours = Self {
            usual,
            weekdays,
            odd: Vec::new(),
        };
        // Where the times are in the cells, they need no explanation.
        if times == Times::Key {
            let odd: BTreeSet<Timing> = all()
                .filter(|shift| shift.timing != hours.expected(shift.date))
                .map(|shift| shift.timing)
                .collect();
            hours.odd = odd.into_iter().map(|time| (time, label())).collect();
        }
        Some(hours)
    }
    fn expected(&self, date: LocalDate) -> Timing {
        self.weekdays
            .iter()
            .find(|(weekday, _)| *weekday == date.weekday())
            .map_or(self.usual, |(_, timing)| *timing)
    }
    fn exception(&self, shift: &Shift) -> Option<&str> {
        if self.odd.is_empty() || shift.timing == self.expected(shift.date) {
            return None;
        }
        let i = self
            .odd
            .binary_search_by_key(&shift.timing, |(time, _)| *time)
            .ok()?;
        Some(&self.odd[i].1)
    }
    /// "1900–0700 (Sat, Sun 1930; Wed 0015 next day)".
    fn text(&self) -> String {
        let next = |timing: Timing| if timing.next_day() { " next day" } else { "" };
        let mut others: Vec<(Vec<&str>, Timing)> = Vec::new();
        for (weekday, timing) in &self.weekdays {
            let name = short_weekday(*weekday, 3);
            match others.iter_mut().find(|(_, other)| other == timing) {
                Some((names, _)) => names.push(name),
                None => others.push((vec![name], *timing)),
            }
        }
        let weekdays = others.into_iter().map(|(names, timing)| {
            let times = if timing.end == self.usual.end {
                clock(timing.start)
            } else {
                timing.text()
            };
            format!("{} {times}{}", names.join(", "), next(timing))
        });
        let odd = self
            .odd
            .iter()
            .map(|(timing, label)| format!("{label} {}{}", timing.text(), next(*timing)));
        let others: Vec<String> = weekdays.chain(odd).collect();
        let usual = format!("{}{}", self.usual.text(), next(self.usual));
        if others.is_empty() {
            usual
        } else {
            format!("{usual} ({})", others.join("; "))
        }
    }
}

/// Codes that fit a cell. A position without a code of its own goes by its
/// first letters, and the key says what they stand for.
pub(super) fn short_codes(face: &Face, codes: &[Code], size: f32, width: f32) -> Vec<String> {
    abbreviations(face, codes, size, |_| width)
}
fn abbreviations(
    face: &Face,
    codes: &[Code],
    size: f32,
    available: impl Fn(&str) -> f32,
) -> Vec<String> {
    let mut used: BTreeSet<String> = codes
        .iter()
        .filter(|code| face.width(&code.text, size) <= available(&code.text))
        .map(|code| name_key(&code.text))
        .collect();
    let mut given = BTreeMap::<&str, String>::new();
    codes
        .iter()
        .map(|code| {
            let width = available(&code.text);
            let fits = |text: &str| face.width(text, size) <= width;
            if fits(&code.text) {
                return code.text.clone();
            }
            given
                .entry(&code.text)
                .or_insert_with(|| {
                    let words: Vec<&str> = code
                        .text
                        .split(|c: char| !c.is_alphanumeric())
                        .filter(|word| !word.is_empty())
                        .collect();
                    let letters: Vec<char> = if words.len() > 1 {
                        words
                            .iter()
                            .filter_map(|word| word.chars().next())
                            .flat_map(char::to_uppercase)
                            .collect()
                    } else {
                        code.text.chars().collect()
                    };
                    let prefix = letters
                        .iter()
                        .copied()
                        .find(|c| c.is_alphabetic())
                        .unwrap_or('P')
                        .to_ascii_uppercase();
                    for number in 1usize..=99 {
                        let end = if number == 1 {
                            String::new()
                        } else {
                            number.to_string()
                        };
                        let start = (1..=letters.len().min(4))
                            .rev()
                            .map(|n| letters[..n].iter().collect::<String>())
                            .find(|start| fits(&format!("{start}{end}")));
                        if let Some(start) = start {
                            let short = format!("{start}{end}");
                            if !short.is_empty() && fits(&short) && used.insert(name_key(&short)) {
                                return short;
                            }
                        }
                    }
                    // Narrow-cell fallback: letter + alphanumeric tag that still fits.
                    let leads = std::iter::once(prefix).chain('A'..='Z');
                    for first in leads {
                        for second in ('1'..='9').chain('A'..='Z') {
                            let short = format!("{first}{second}");
                            if fits(&short) && used.insert(name_key(&short)) {
                                return short;
                            }
                        }
                    }
                    for first in 'A'..='Z' {
                        let short = first.to_string();
                        if fits(&short) && used.insert(name_key(&short)) {
                            return short;
                        }
                    }
                    let mut n = 1usize;
                    loop {
                        let short = format!("{prefix}{n}");
                        if used.insert(name_key(&short)) {
                            break short;
                        }
                        n += 1;
                    }
                })
                .clone()
        })
        .collect()
}

struct Entry {
    code: usize,
    lines: Vec<String>,
}
struct Key {
    /// Each row with its height.
    rows: Vec<(f32, Vec<Entry>)>,
    /// How wide a code's box and a whole entry are.
    code: f32,
    entry: f32,
}
impl Key {
    fn new(
        roster: &Roster,
        face: &Face,
        codes: &[String],
        hours: &[Option<Hours>],
        width: f32,
        height: f32,
    ) -> Self {
        let mut texts: Vec<(usize, String)> = hours
            .iter()
            .enumerate()
            .filter_map(|(i, hours)| {
                let hours = hours.as_ref()?.text();
                let name = &roster.codes[i].text;
                Some((
                    i,
                    if *name == codes[i] {
                        hours
                    } else {
                        format!("{name}, {hours}")
                    },
                ))
            })
            .collect();
        texts.sort_by_key(|(i, _)| {
            let code = &roster.codes[*i];
            (code.order, code.band, &code.text)
        });
        let code = texts
            .iter()
            .map(|(i, _)| face.width(&codes[*i], KEY_SIZE) + 8.)
            .fold(20., f32::max);
        // Keep the full clock and closing punctuation, even in a narrow column.
        let clock_width = face.width("0000–0000)", KEY_SIZE);
        let max_lines = (((height - KEY_PAD) / KEY_LINE) as usize).max(1);
        let mut best: Option<(usize, Self)> = None;
        for columns in 3..=6 {
            let entry = width / columns as f32;
            let space = entry - code - 12.;
            if space < clock_width {
                break;
            }
            let mut entries = Vec::with_capacity(texts.len());
            let mut clipped = 0usize;
            for (i, text) in &texts {
                let code = *i;
                let (lines, splits) = wrap(face, text, KEY_SIZE, space);
                clipped += splits;
                if lines.len() <= max_lines {
                    entries.push(Entry { code, lines });
                } else {
                    // A long list of exceptions continues in the next column
                    // or page, with the same code beside every part.
                    let mut lines = lines.into_iter();
                    while !lines.as_slice().is_empty() {
                        entries.push(Entry {
                            code,
                            lines: lines.by_ref().take(max_lines).collect(),
                        });
                    }
                }
            }
            let mut rows: Vec<(f32, Vec<Entry>)> = Vec::new();
            for entry in entries {
                match rows.last_mut() {
                    Some((_, row)) if row.len() < columns => row.push(entry),
                    _ => rows.push((0., vec![entry])),
                }
            }
            for (height, row) in &mut rows {
                let lines = row.iter().map(|entry| entry.lines.len()).max().unwrap_or(1);
                *height = (lines as f32 * KEY_LINE).max(KEY_BOX) + KEY_PAD;
            }
            let key = Self { rows, code, entry };
            if best.as_ref().is_none_or(|(best_clipped, best_key)| {
                clipped < *best_clipped
                    || (clipped == *best_clipped && key.height() < best_key.height())
            }) {
                best = Some((clipped, key));
            }
        }
        best.map(|(_, key)| key).unwrap_or(Self {
            rows: Vec::new(),
            code,
            entry: width,
        })
    }
    fn height(&self) -> f32 {
        self.rows.iter().map(|(height, _)| height).sum()
    }
}
fn split_delimiters(word: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    for (idx, ch) in word.char_indices() {
        if matches!(ch, '-' | '/' | '–') {
            let end = idx + ch.len_utf8();
            if end < word.len() {
                parts.push(&word[start..end]);
                start = end;
            }
        }
    }
    if start < word.len() {
        parts.push(&word[start..]);
    }
    parts
}

fn wrap(face: &Face, text: &str, size: f32, width: f32) -> (Vec<String>, usize) {
    let mut lines: Vec<String> = Vec::new();
    let mut clipped = 0usize;
    for word in text.split(' ') {
        if let Some(line) = lines.last_mut() {
            let longer = format!("{line} {word}");
            if face.width(&longer, size) <= width {
                *line = longer;
                continue;
            }
        }
        if face.width(word, size) <= width {
            lines.push(word.to_owned());
            continue;
        }
        let segments = split_delimiters(word);
        if segments.len() > 1 {
            let mut current = String::new();
            for segment in segments {
                if !current.is_empty() {
                    let joined = format!("{current}{segment}");
                    if face.width(&joined, size) <= width {
                        current = joined;
                        continue;
                    }
                    lines.push(std::mem::take(&mut current));
                }
                if face.width(segment, size) <= width {
                    current.push_str(segment);
                } else {
                    clipped += 1;
                    lines.push(shorten(face, segment, size, width));
                }
            }
            if !current.is_empty() {
                lines.push(current);
            }
        } else {
            clipped += 1;
            lines.push(shorten(face, word, size, width));
        }
    }
    (lines, clipped)
}

type Cells = BTreeMap<(Option<usize>, LocalDate), Vec<usize>>;

/// The lines of one table: the open shifts first, if it has any, then everyone.
fn lines(found: &Cells, names: &[String], days: &[(LocalDate, Option<usize>)]) -> Vec<Line> {
    let people = names
        .iter()
        .enumerate()
        .map(|(i, name)| (Some(i), name.clone()));
    std::iter::once((None, "Open shifts".to_owned()))
        .chain(people)
        .filter(|(person, _)| {
            person.is_some()
                || days
                    .iter()
                    .any(|(date, _)| found.contains_key(&(None, *date)))
        })
        .flat_map(|(person, label)| {
            let cells: Vec<&[usize]> = days
                .iter()
                .map(|(date, _)| found.get(&(person, *date)).map_or(&[][..], Vec::as_slice))
                .collect();
            let most = cells.iter().map(|cell| cell.len()).max().unwrap_or(0);
            (0..most.div_ceil(STACK).max(1))
                .map(|n| {
                    let cells: Vec<Vec<usize>> = cells
                        .iter()
                        .map(|cell| cell.iter().skip(n * STACK).take(STACK).copied().collect())
                        .collect();
                    Line {
                        label: label.clone(),
                        open: person.is_none(),
                        first: n == 0,
                        stack: cells.iter().map(Vec::len).max().unwrap_or(0),
                        cells,
                    }
                })
                .collect::<Vec<_>>()
        })
        .collect()
}
struct Table {
    lines: Vec<Line>,
    head: f32,
    totals: f32,
}
/// Divides the tables over pages, with rows this high.
fn divide(tables: &[Table], look: &Look, row: f32, top: f32, bottom: f32) -> Vec<Vec<Piece>> {
    let mut pages = vec![Vec::new()];
    let mut y = top;
    for (table, block) in tables.iter().enumerate() {
        let lines = &block.lines;
        let heights: Vec<f32> = lines.iter().map(|line| line.height(row, look)).collect();
        let whole = block.head + heights.iter().sum::<f32>() + block.totals;
        let room = bottom - y;
        let first_need = block.head
            + heights.first().copied().unwrap_or(0.)
            + if lines.len() <= 1 { block.totals } else { 0. };
        // A table that fits on a page of its own is not cut in two, and a
        // stacked table never starts below another table without room for its
        // first row (and totals if it has a single row).
        if y > top
            && whole > room
            && (whole <= bottom - top || room < (block.head + 6. * row).max(first_need))
        {
            pages.push(Vec::new());
            y = top;
        }
        let mut from = 0;
        // A table with no people or open shifts still has dates and totals.
        loop {
            let start = y;
            y += block.head;
            let mut to = from;
            while to < lines.len() {
                // The totals stay with the last line.
                let last = to + 1 == lines.len();
                let need = heights[to] + if last { block.totals } else { 0. };
                if to > from && y + need > bottom + 0.01 {
                    break;
                }
                y += heights[to];
                to += 1;
            }
            let totals = to == lines.len();
            if let Some(page) = pages.last_mut() {
                page.push(Piece {
                    table,
                    lines: from..to,
                    totals,
                    y: start,
                });
            }
            if totals {
                y += block.totals + 8.;
                break;
            }
            pages.push(Vec::new());
            y = top;
            from = to;
        }
    }
    pages
}

struct Wall<'a> {
    roster: &'a Roster,
    look: Look,
    codes: Vec<String>,
    /// Filled and needed shifts by day, starting at the first printed date.
    counts: Vec<(usize, usize)>,
    hours: Vec<Option<Hours>>,
    /// How wide the names and a day are.
    name: f32,
    day: f32,
    row: f32,
}
pub(super) fn pages(roster: &Roster, face: &Face, width: f32, height: f32) -> Vec<Sheet> {
    let look = look(roster.days.len());
    let room = width - 2. * SIDE;
    let full: Vec<&str> = roster.people.iter().map(|person| &*person.name).collect();
    let name = full
        .iter()
        .map(|name| face.width(name, look.name) + 6.)
        .fold(62., f32::max)
        .min(108.);
    // A name gets a little smaller before it is cut.
    let names = short_names(face, &full, 7.5, name - 6.);
    let day = ((room - name) / look.columns as f32).min(110.);
    let mut by_code = vec![Vec::new(); roster.codes.len()];
    let mut cells = Cells::new();
    let mut counts = vec![(0, 0); roster.days.len()];
    let mut next_day = BTreeSet::new();
    for (i, shift) in roster.shifts.iter().enumerate() {
        by_code[shift.code].push(shift);
        cells.entry((shift.person, shift.date)).or_default().push(i);
        let (filled, needed) = &mut counts[shift.date.days_since(roster.first()) as usize];
        *filled += usize::from(shift.person.is_some());
        *needed += 1;
        if look.times != Times::Key && shift.timing.next_day() {
            next_day.insert(roster.codes[shift.code].text.as_str());
        }
    }
    // A code has one spelling across all cells and the key. Allow for the
    // weekday beside it wherever a shift starts the following day.
    let normal = if look.times == Times::Beside {
        day * 0.4
    } else {
        day - 2. * PAD - 6.
    };
    let inside = day - 2. * PAD - 0.6 - 3.;
    let narrow = if next_day.is_empty() {
        normal
    } else {
        let extra = WEEK
            .into_iter()
            .map(|day| {
                let weekday = short_weekday(day, 3);
                if look.times == Times::Beside {
                    TIME_GAP + face.width(&format!("{weekday} 0000–0000"), SMALLEST)
                } else {
                    WEEKDAY_GAP + face.width(weekday, WEEKDAY_SIZE)
                }
            })
            .fold(0., f32::max);
        normal.min(inside - extra)
    };
    let codes = abbreviations(face, &roster.codes, SMALLEST, |text| {
        if next_day.contains(text) {
            narrow
        } else {
            normal
        }
    });
    let filled: usize = counts.iter().map(|(filled, _)| filled).sum();
    // Reserve every printed code, including literal labels such as B*. If a
    // mark won't fit beside a long code, the key can identify it on its own.
    let fits = |label: &String| face.width(label, SMALLEST) <= inside;
    let mut used = if look.times == Times::Key {
        codes.iter().map(|code| name_key(code)).collect()
    } else {
        BTreeSet::new()
    };
    let mut fallback = (1..=PRINT_ROW_LIMIT)
        .map(|n| format!("*{n}"))
        .take_while(fits)
        .chain((0..PRINT_ROW_LIMIT).map(|n| n.to_string()));
    let hours: Vec<Option<Hours>> = by_code
        .iter()
        .zip(&codes)
        .map(|(shifts, code)| {
            let mut labels = MARKS
                .into_iter()
                .map(|mark| format!("{code}{mark}"))
                .filter(fits)
                .chain(
                    (MARKS.len() + 1..=PRINT_ROW_LIMIT)
                        .map(|n| format!("{code}*{n}"))
                        .take_while(fits),
                )
                .chain(fallback.by_ref());
            Hours::new(shifts, look.times, || {
                // Four digits fit the narrowest cell. Each base code and
                // each distinct exception accounts for at least one shift.
                labels
                    .find(|label| used.insert(name_key(label)))
                    .expect("one fitting label per shift")
            })
        })
        .collect();
    let top = TOP + look.title + 7.;
    let key = Key::new(roster, face, &codes, &hours, room, height - BOTTOM - top);
    let tables: Vec<_> = roster
        .days
        .chunks(look.columns)
        .zip(counts.chunks(look.columns))
        .map(|(days, counts)| {
            let gaps = days.iter().any(|(_, plan)| plan.is_none());
            let stacked = counts.iter().any(|(filled, needed)| {
                face.width(&format!("{filled}/{needed}"), SMALLEST) > day - 3.
            });
            Table {
                lines: lines(&cells, &names, days),
                head: look.head + if gaps { GAP_HEADER } else { 0. },
                totals: if stacked { STACKED_TOTALS } else { look.totals },
            }
        })
        .collect();
    // A very long key, or one that leaves no room for a table, gets pages of its own.
    let inline_gap = 9.;
    let min_table = tables
        .iter()
        .map(|t| t.head + look.row.0 + t.totals)
        .fold(0., f32::max);
    let apart = !key.rows.is_empty()
        && (key.height() > height * 0.3
            || height - BOTTOM - top - key.height() - inline_gap < min_table);
    let bottom = height
        - BOTTOM
        - if apart || key.rows.is_empty() {
            0.
        } else {
            key.height() + inline_gap
        };
    // As few pages as the lowest rows give, then rows as high as those allow.
    let (lowest, highest) = look.row;
    let fewest = divide(&tables, &look, lowest, top, bottom).len();
    let mut row = highest;
    while row > lowest && divide(&tables, &look, row, top, bottom).len() > fewest {
        row = (row - 0.25).max(lowest);
    }
    let divided = divide(&tables, &look, row, top, bottom);
    let key_pages: Vec<&[(f32, Vec<Entry>)]> = if apart {
        let mut parts = Vec::new();
        let (mut from, mut y) = (0, top);
        for (i, (high, _)) in key.rows.iter().enumerate() {
            if y + high > bottom && i > from {
                parts.push(&key.rows[from..i]);
                (from, y) = (i, top);
            }
            y += high;
        }
        parts.push(&key.rows[from..]);
        parts
    } else {
        Vec::new()
    };
    let count = divided.len() + key_pages.len();
    let facts = roster.facts(face, PagesKind::Wall);
    let begin = |index: usize, look: &Look| {
        let mut canvas = Canvas::new(face);
        let page = if count > 1 {
            format!(", page {} of {count}", index + 1)
        } else {
            String::new()
        };
        canvas.title(width, look.title, &facts.range, &facts, &page);
        canvas
    };
    let wall = Wall {
        roster,
        look,
        codes,
        counts,
        hours,
        name,
        day,
        row,
    };
    let mut sheets = Vec::new();
    for (index, pieces) in divided.iter().enumerate() {
        let mut canvas = begin(index, &wall.look);
        let mut y = top;
        for piece in pieces {
            y = wall.table(&mut canvas, piece, &tables[piece.table]);
        }
        if !apart && !key.rows.is_empty() {
            wall.key(&mut canvas, &key, &key.rows, y + inline_gap);
        }
        sheets.push(canvas.finish(format!(
            "Wall page {} of {count}, {facts}. {} people, {} of {} shifts filled.",
            index + 1,
            roster.people.len(),
            filled,
            roster.shifts.len(),
        )));
    }
    for (n, rows) in key_pages.into_iter().enumerate() {
        let index = divided.len() + n;
        let mut canvas = begin(index, &wall.look);
        wall.key(&mut canvas, &key, rows, top);
        sheets.push(canvas.finish(format!(
            "Wall page {} of {count}, {facts}. Key to the shift codes.",
            index + 1
        )));
    }
    sheets
}
impl Wall<'_> {
    /// Draws a table, or the part of it that is on this page, and returns where
    /// it ends.
    fn table(&self, canvas: &mut Canvas, piece: &Piece, table: &Table) -> f32 {
        let look = &self.look;
        let from = piece.table * look.columns;
        let days = &self.roster.days[from..(from + look.columns).min(self.roster.days.len())];
        let left = SIDE + self.name;
        let right = left + days.len() as f32 * self.day;
        let lines = &table.lines[piece.lines.clone()];
        let body = piece.y + table.head;
        let end = body
            + lines
                .iter()
                .map(|line| line.height(self.row, look))
                .sum::<f32>();
        let bottom = end + if piece.totals { table.totals } else { 0. };
        let column = |i: usize| left + i as f32 * self.day;
        for (i, (date, _)) in days.iter().enumerate() {
            if matches!(date.weekday(), Weekday::Saturday | Weekday::Sunday) {
                canvas.fill(
                    Area {
                        x: column(i),
                        y: piece.y,
                        w: self.day,
                        h: bottom - piece.y,
                    },
                    0.94,
                );
            }
        }
        for i in 0..=days.len() {
            canvas.down(column(i), piece.y, bottom - piece.y, 0.5, 0.82);
        }
        let mut y = body;
        for (i, line) in lines.iter().enumerate() {
            y += line.height(self.row, look);
            if lines.get(i + 1).is_some_and(|next| next.first) {
                canvas.across(SIDE, y, right - SIDE, 0.6, 0.67);
            }
        }
        canvas.across(SIDE, body, right - SIDE, 1., 0.);
        if !lines.is_empty() {
            canvas.across(SIDE, end, right - SIDE, 1., 0.);
        }
        // A line for each week, and a thicker one where another schedule starts.
        for (i, (date, plan)) in days.iter().enumerate() {
            let place = from + i;
            let other = place > 0 && self.roster.days[place - 1].1 != *plan;
            if other || (i > 0 && date.weekday() == self.roster.week_start) {
                let thick = if other { 2.6 } else { 1.4 };
                canvas.down(column(i), piece.y, bottom - piece.y, thick, 0.);
            }
        }
        self.head(canvas, piece.y, days, from);
        if table.head > look.head {
            let line = stand(body - GAP_HEADER / 2., 7.5);
            canvas.text(SIDE, line, plain(7.5), "No schedule");
            for (i, (_, plan)) in days.iter().enumerate() {
                if plan.is_none() {
                    let x = column(i) + (self.day - canvas.face.width("—", 7.5)) / 2.;
                    canvas.text(x, line, bold(7.5), "—");
                }
            }
        }
        let mut y = body;
        for (i, line) in lines.iter().enumerate() {
            let height = line.height(self.row, look);
            if i == 0 || line.first {
                let style = Type {
                    size: fit(canvas.face, &line.label, look.name, self.name - 6.),
                    weight: if line.open { BOLD } else { SEMIBOLD },
                    ink: Ink::Black,
                };
                // Beside the first box of a cell with several.
                let middle = y + height / 2.;
                canvas.text(SIDE, stand(middle, style.size), style, &line.label);
            }
            for (i, cell) in line.cells.iter().enumerate() {
                self.cell(
                    canvas,
                    Area {
                        x: column(i),
                        y,
                        w: self.day,
                        h: height,
                    },
                    cell,
                );
            }
            y += height;
        }
        if piece.totals {
            self.totals(canvas, y, days, table.totals);
        }
        bottom
    }
    fn head(&self, canvas: &mut Canvas, y: f32, days: &[(LocalDate, Option<usize>)], from: usize) {
        let look = &self.look;
        let one_line = self.roster.days.len() > look.columns;
        if one_line {
            let range = short_range(days[0].0, days[days.len() - 1].0);
            let size = fit(canvas.face, &range, 8.25, self.name - 6.);
            canvas.text(SIDE, stand(y + look.head / 2., size), bold(size), &range);
        }
        for (i, (date, _)) in days.iter().enumerate() {
            let x = SIDE + self.name + i as f32 * self.day;
            let weekday = short_weekday(date.weekday(), look.letters);
            // The month, where one starts. A narrow first day has no room for
            // it, and the title says it.
            let mut text = if date.day() == 1 || (from + i == 0 && self.roster.days.len() <= 14) {
                day(*date)
            } else {
                date.day().to_string()
            };
            if one_line {
                let mut both = format!("{weekday} {text}");
                // Both months also appear on the left of this table.
                if date.day() == 1 && canvas.face.width(&both, SMALLEST) > self.day - 3. {
                    text = date.day().to_string();
                    both = format!("{weekday} {text}");
                }
                let size = fit(canvas.face, &both, 8.25, self.day - 3.);
                let start = x + (self.day - canvas.face.width(&both, size)) / 2.;
                let line = stand(y + look.head / 2., size);
                canvas.text(start, line, plain(size), weekday);
                let after = canvas.face.width(&format!("{weekday} "), size);
                canvas.text(start + after, line, bold(size), &text);
            } else {
                let half = Area {
                    x: x + 1.,
                    y: y + 1.,
                    w: self.day - 2.,
                    h: look.head / 2. - 1.,
                };
                canvas.centered(half, plain(8.25), weekday);
                canvas.centered(
                    Area {
                        y: y + look.head / 2. - 0.5,
                        ..half
                    },
                    bold(9.75),
                    &text,
                );
            }
        }
    }
    fn cell(&self, canvas: &mut Canvas, area: Area, shifts: &[usize]) {
        if shifts.is_empty() {
            return;
        }
        let count = shifts.len() as f32;
        let space = area.h - 2. * PAD - (count - 1.) * GAP;
        let height = (space / count)
            .min(self.row - 2. * PAD)
            .min(self.look.tall_box);
        let used = count * height + (count - 1.) * GAP;
        let mut y = area.y + (area.h - used) / 2.;
        for shift in shifts {
            self.shift(
                canvas,
                Area {
                    x: area.x + PAD + 0.3,
                    y,
                    w: area.w - 2. * PAD - 0.6,
                    h: height,
                },
                &self.roster.shifts[*shift],
            );
            y += height + GAP;
        }
    }
    fn shift(&self, canvas: &mut Canvas, area: Area, shift: &Shift) {
        let open = shift.person.is_none();
        let ink = canvas.shift_box(area, self.roster.codes[shift.code].band, open);
        let inside = Area {
            x: area.x + 1.5,
            w: area.w - 3.,
            ..area
        };
        let code = self.codes[shift.code].as_str();
        let heavy = |size| Type { ink, ..bold(size) };
        let light = |size| Type { ink, ..plain(size) };
        match self.look.times {
            Times::Key => {
                let label = self.hours[shift.code]
                    .as_ref()
                    .and_then(|hours| hours.exception(shift))
                    .unwrap_or(code);
                canvas.centered(inside, heavy((area.h * 0.74).clamp(SMALLEST, 10.5)), label);
            }
            Times::Under => {
                let half = area.h / 2.;
                let upper = Area {
                    y: area.y + area.h * 0.07,
                    h: half,
                    ..inside
                };
                // Beside the code, the weekday it starts on if that is the next.
                let weekday = if shift.timing.next_day() {
                    short_weekday(shift.start.date().weekday(), 3)
                } else {
                    ""
                };
                let size = (area.h * 0.44).min(10.5);
                let small = (area.h * 0.36).clamp(SMALLEST, WEEKDAY_SIZE);
                let after = canvas.face.width(weekday, small);
                let gap = if weekday.is_empty() { 0. } else { WEEKDAY_GAP };
                let size = fit(canvas.face, code, size, inside.w - after - gap);
                let wide = canvas.face.width(code, size);
                let x = inside.x + (inside.w - wide - gap - after) / 2.;
                let line = stand(upper.y + upper.h / 2., size);
                canvas.text(x, line, heavy(size), code);
                canvas.text(x + wide + gap, line, light(small), weekday);
                let lower = Area {
                    y: area.y + half - area.h * 0.05,
                    ..upper
                };
                canvas.centered(lower, light(small), &shift.timing.text());
            }
            Times::Beside => {
                let gap = TIME_GAP;
                let time = shift.times();
                let room =
                    (inside.w * 0.42).min(inside.w - gap - canvas.face.width(&time, SMALLEST));
                let size = (area.h * 0.74).min(10.5);
                let size = fit(canvas.face, code, size, room);
                let wide = canvas.face.width(code, size);
                let small = fit(
                    canvas.face,
                    &time,
                    (area.h * 0.68).min(9.75),
                    inside.w - wide - gap,
                );
                let whole = wide + gap + canvas.face.width(&time, small);
                let x = inside.x + (inside.w - whole) / 2.;
                let line = stand(area.y + area.h / 2., size);
                canvas.text(x, line, heavy(size), code);
                canvas.text(x + wide + gap, line, light(small), &time);
            }
        }
    }
    /// The shifts that have someone, out of all that day needs.
    fn totals(
        &self,
        canvas: &mut Canvas,
        y: f32,
        days: &[(LocalDate, Option<usize>)],
        height: f32,
    ) {
        // When a fraction won't fit, align both numbers across the table.
        let stacked = height > self.look.totals;
        let row = if stacked { height / 2. } else { height };
        let middle = y + row / 2. + 0.5;
        let label = if stacked { "Filled" } else { "Shifts filled" };
        canvas.text(SIDE, stand(middle, 8.25), bold(8.25), label);
        if stacked {
            canvas.text(SIDE, stand(middle + row, 8.25), bold(8.25), "Needed");
        }
        for (i, (date, plan)) in days.iter().enumerate() {
            if plan.is_none() {
                continue;
            }
            let (filled, needed) = self.counts[date.days_since(self.roster.first()) as usize];
            let x = SIDE + self.name + i as f32 * self.day;
            let short = filled < needed;
            let style = if short { bold(8.25) } else { plain(8.25) };
            let area = Area {
                x: x + 1.5,
                y: middle - 5.,
                w: self.day - 3.,
                h: 10.,
            };
            let text = if stacked {
                canvas.centered(
                    Area {
                        y: area.y + row,
                        ..area
                    },
                    plain(8.25),
                    &needed.to_string(),
                );
                filled.to_string()
            } else {
                format!("{filled}/{needed}")
            };
            let size = canvas.centered(area, style, &text);
            if short {
                let wide = canvas.face.width(&text, size);
                canvas.across(
                    x + (self.day - wide) / 2.,
                    stand(middle, size) + 1.6,
                    wide,
                    0.75,
                    0.,
                );
            }
        }
    }
    fn key(&self, canvas: &mut Canvas, key: &Key, rows: &[(f32, Vec<Entry>)], y: f32) {
        let mut y = y;
        for (height, row) in rows {
            for (i, entry) in row.iter().enumerate() {
                let x = SIDE + i as f32 * key.entry;
                let area = Area {
                    x,
                    y,
                    w: key.code,
                    h: KEY_BOX,
                };
                let band: Band = self.roster.codes[entry.code].band;
                let ink = canvas.shift_box(area, band, false);
                let inside = Area {
                    x: x + 1.5,
                    w: key.code - 3.,
                    ..area
                };
                canvas.centered(
                    inside,
                    Type {
                        ink,
                        ..bold(KEY_SIZE)
                    },
                    &self.codes[entry.code],
                );
                for (n, line) in entry.lines.iter().enumerate() {
                    canvas.text(
                        x + key.code + 4.,
                        stand(y + KEY_BOX / 2., KEY_SIZE) + n as f32 * KEY_LINE,
                        plain(KEY_SIZE),
                        line,
                    );
                }
            }
            y += height;
        }
    }
}
