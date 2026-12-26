//! One page as plain shapes. The screen, the printer and the PDF draw the same
//! ones, so what is shown is what comes out.
use super::{Band, Detail, Facts};
use crate::{
    export_pdf::Face,
    local_values::{LocalDate, Weekday},
};
use serde::Serialize;
use std::collections::BTreeSet;

/// Text on paper is never smaller than this, in points.
pub(super) const SMALLEST: f32 = 6.5;
/// The space left empty around a page. Printers cannot reach the very edge.
pub(super) const SIDE: f32 = 25.5;
pub(super) fn title_width(width: f32) -> f32 {
    (width - 2. * SIDE) * 0.55
}
pub(super) const TOP: f32 = 22.5;
pub(super) const BOTTOM: f32 = 19.5;
/// The height of the title line, with the gap below it.
pub(super) const TITLE: f32 = 26.;
pub(super) const FACT_SIZE: f32 = 9.75;
/// How much of a letter's size a capital or a digit is high.
const CAPITAL: f32 = 0.714;
/// How thick the outline of bold text is, for its size.
pub(super) const BOLD: f32 = 0.035;
/// Names are a little lighter than the codes beside them.
pub(super) const SEMIBOLD: f32 = 0.022;

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Ink {
    Black,
    White,
}
/// Everything is in points, from the top left corner of the page. Grays go from
/// 0, black, to 1, white.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Mark {
    Fill {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        gray: f32,
    },
    Outline {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        gray: f32,
        line: f32,
        dash: Vec<f32>,
    },
    /// `y` is the line the letters stand on. `bold` is the thickness of an
    /// outline around them, because only one weight of the font is bundled.
    Text {
        x: f32,
        y: f32,
        size: f32,
        bold: f32,
        ink: Ink,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        clip: Option<[f32; 4]>,
    },
}
#[derive(Serialize)]
pub struct Sheet {
    /// What the page is, for people who cannot see it.
    pub label: String,
    pub marks: Vec<Mark>,
}

#[derive(Clone, Copy)]
pub(super) struct Area {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}
#[derive(Clone, Copy)]
pub(super) struct Type {
    pub size: f32,
    pub weight: f32,
    pub ink: Ink,
}
pub(super) const fn plain(size: f32) -> Type {
    Type {
        size,
        weight: 0.,
        ink: Ink::Black,
    }
}
pub(super) const fn bold(size: f32) -> Type {
    Type {
        size,
        weight: BOLD,
        ink: Ink::Black,
    }
}

pub(super) struct Canvas<'a> {
    pub face: &'a Face,
    marks: Vec<Mark>,
}
impl<'a> Canvas<'a> {
    pub fn new(face: &'a Face) -> Self {
        Self {
            face,
            marks: Vec::new(),
        }
    }
    pub fn finish(self, label: String) -> Sheet {
        Sheet {
            label,
            marks: self.marks,
        }
    }
    pub fn fill(&mut self, area: Area, gray: f32) {
        self.marks.push(Mark::Fill {
            x: area.x,
            y: area.y,
            w: area.w,
            h: area.h,
            r: 0.,
            gray,
        });
    }
    /// A line `thick` points wide with its middle at `y`.
    pub fn across(&mut self, x: f32, y: f32, w: f32, thick: f32, gray: f32) {
        self.fill(
            Area {
                x,
                y: y - thick / 2.,
                w,
                h: thick,
            },
            gray,
        );
    }
    /// A line `thick` points wide with its middle at `x`.
    pub fn down(&mut self, x: f32, y: f32, h: f32, thick: f32, gray: f32) {
        self.fill(
            Area {
                x: x - thick / 2.,
                y,
                w: thick,
                h,
            },
            gray,
        );
    }
    pub fn frame(&mut self, area: Area, line: f32, gray: f32) {
        self.marks.push(Mark::Outline {
            x: area.x,
            y: area.y,
            w: area.w,
            h: area.h,
            r: 0.,
            gray,
            line,
            dash: Vec::new(),
        });
    }
    /// The box a shift is in, and the color of the text on it. Nights are solid,
    /// evenings gray, days outlined and open shifts dashed, so that a black and
    /// white copy still reads.
    pub fn shift_box(&mut self, area: Area, band: Band, open: bool) -> Ink {
        let r = (area.h / 5.).min(2.25);
        let (gray, ink) = match band {
            Band::Day => (1., Ink::Black),
            Band::Evening => (0.81, Ink::Black),
            Band::Night => (0.07, Ink::White),
        };
        let line = if open { 1.2 } else { 0.75 };
        let inside = Area {
            x: area.x + line / 2.,
            y: area.y + line / 2.,
            w: area.w - line,
            h: area.h - line,
        };
        // Weekends are shaded, so an outlined box needs its own white.
        let filled = if band == Band::Day { inside } else { area };
        self.marks.push(Mark::Fill {
            x: filled.x,
            y: filled.y,
            w: filled.w,
            h: filled.h,
            r,
            gray,
        });
        if open || band == Band::Day {
            self.marks.push(Mark::Outline {
                x: inside.x,
                y: inside.y,
                w: inside.w,
                h: inside.h,
                r,
                gray: match (open, ink) {
                    (false, _) => 0.45,
                    (true, Ink::Black) => 0.,
                    // Black dashes would not show on a night.
                    (true, Ink::White) => 1.,
                },
                line,
                dash: if open { vec![3., 2.] } else { Vec::new() },
            });
        }
        ink
    }
    /// Text from `x`, standing on `y`.
    pub fn text(&mut self, x: f32, y: f32, style: Type, text: &str) {
        if text.is_empty() {
            return;
        }
        self.marks.push(Mark::Text {
            x,
            y,
            size: style.size,
            bold: style.size * style.weight,
            ink: style.ink,
            text: text.to_owned(),
            clip: None,
        });
    }
    /// Text from `x`, standing on `y`, clipped within `clip`.
    pub fn text_clipped(&mut self, x: f32, y: f32, style: Type, text: &str, clip: Area) {
        if text.is_empty() || clip.w <= 0. || clip.h <= 0. {
            return;
        }
        self.marks.push(Mark::Text {
            x,
            y,
            size: style.size,
            bold: style.size * style.weight,
            ink: style.ink,
            text: text.to_owned(),
            clip: Some([clip.x, clip.y, clip.w, clip.h]),
        });
    }
    /// Text in the middle of an area. Returns the size it got: it shrinks to
    /// the area's width, but not below what can be read.
    pub fn centered(&mut self, area: Area, style: Type, text: &str) -> f32 {
        let size = fit(self.face, text, style.size, area.w);
        let width = self.face.width(text, size);
        self.text(
            area.x + (area.w - width) / 2.,
            stand(area.y + area.h / 2., size),
            Type { size, ..style },
            text,
        );
        size
    }
    /// The title is a date range or a name already fitted by `short_names`.
    /// Both sides are clipped so long text never collides across the header.
    pub fn title(&mut self, width: f32, size: f32, title: &str, facts: &Facts, page: &str) {
        let y = TOP + 15.;
        let max_left = title_width(width);
        let title_text = if self.face.width(title, size) > max_left {
            shorten(self.face, title, size, max_left)
        } else {
            title.to_owned()
        };
        let title_w = self.face.width(&title_text, size).min(max_left);
        self.text_clipped(
            SIDE,
            y,
            bold(size),
            &title_text,
            Area {
                x: SIDE,
                y: TOP,
                w: title_w + 2.,
                h: TITLE,
            },
        );
        let max_right = (width - 2. * SIDE - title_w - 18.).max(0.);
        let fixed_right = self.face.width(&facts.lead, FACT_SIZE)
            + self.face.width(&facts.end, FACT_SIZE)
            + self.face.width(page, FACT_SIZE);
        let room = (max_right - fixed_right).max(0.);
        let mut right = facts.lead.clone();
        let mut omitted_name = false;
        match &facts.detail {
            Detail::Name(name) if name.is_empty() => {}
            Detail::Name(name) if room > self.face.width("…", FACT_SIZE) => {
                right.push_str(&shorten(self.face, name, FACT_SIZE, room));
            }
            Detail::Name(_) => {
                omitted_name = true;
            }
            Detail::Mixed { spans, width } if *width <= room => right.push_str(spans),
            // Archived schedules never include neighboring days.
            Detail::Mixed { .. } => right.push_str("Draft and final"),
        }
        if omitted_name {
            right.push_str(facts.end.strip_prefix(". ").unwrap_or(&facts.end));
        } else {
            right.push_str(&facts.end);
        }
        right.push_str(page);
        let right_w = self.face.width(&right, FACT_SIZE);
        let right_x = (width - SIDE - right_w).max(SIDE + title_w + 14.);
        self.text_clipped(
            right_x,
            y,
            plain(FACT_SIZE),
            &right,
            Area {
                x: SIDE + title_w + 14.,
                y: TOP,
                w: max_right + 4.,
                h: TITLE,
            },
        );
    }
}

/// Where text of this size stands to have its capitals centered on `middle`.
pub(super) fn stand(middle: f32, size: f32) -> f32 {
    middle + size * CAPITAL / 2.
}
/// The largest size up to `size` at which the text is no wider than `width`,
/// but not below what can be read.
pub(super) fn fit(face: &Face, text: &str, size: f32, width: f32) -> f32 {
    let wide = face.width(text, size);
    if wide <= width {
        size
    } else {
        (size * width / wide).max(SMALLEST).min(size)
    }
}
/// The text, or as much of it as fits before "…".
pub(super) fn shorten(face: &Face, text: &str, size: f32, width: f32) -> String {
    if face.width(text, size) <= width {
        return text.to_owned();
    }
    elide(text, "", |s| face.width(s, size) <= width).unwrap_or_else(|| "…".to_owned())
}
fn elide(text: &str, ending: &str, fits: impl Fn(&str) -> bool) -> Option<String> {
    text.char_indices()
        .rev()
        .map(|(i, _)| format!("{}…{ending}", text[..i].trim_end()))
        .find(|candidate| fits(candidate))
}
fn split_number(name: &str) -> (&str, &str) {
    match name.rsplit_once(" #") {
        Some((base, digits))
            if !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit()) =>
        {
            name.split_at(base.len())
        }
        _ => (name, ""),
    }
}
/// Names that fit a column. A long one keeps the first name and the start of
/// the last, or an initial and more of the last, or also the initials between
/// them: the first that can only mean that person.
pub(super) fn short_names(face: &Face, names: &[&str], size: f32, width: f32) -> Vec<String> {
    let fits = |text: &str| face.width(text, size) <= width;
    let mut long = Vec::new();
    let mut labels = Vec::with_capacity(names.len());
    for (i, &name) in names.iter().enumerate() {
        if fits(name) {
            labels.push(name.to_owned());
        } else {
            long.push(i);
            labels.push(String::new());
        }
    }
    if long.is_empty() {
        return labels;
    }
    let people: Vec<Name> = names.iter().map(|name| Name::new(name)).collect();
    let mut used: BTreeSet<String> = labels.iter().cloned().collect();
    let mut markers = 1..=names.len();
    for i in long {
        let name = names[i];
        let person = &people[i];
        let mut best = None;
        for shown in person.ways() {
            let text = person.text(&shown);
            if text == name || !fits(&text) || used.contains(&text) {
                continue;
            }
            // Prefer an unambiguous abbreviation, keeping the first free one in reserve.
            if !people
                .iter()
                .enumerate()
                .any(|(j, other)| i != j && person.could_be(&shown, other))
            {
                best = Some(text);
                break;
            }
            best.get_or_insert(text);
        }
        let short = best.unwrap_or_else(|| {
            // Long credentials may leave no room for even initials.
            // Keep the roster number. A literal # followed by many
            // digits can itself be too wide, so then cut it as text.
            let (base, number) = split_number(name);
            std::iter::once(String::new())
                .chain(markers.by_ref().map(|n| format!(" ({n})")))
                .filter_map(|mark| {
                    elide(base, &format!("{mark}{number}"), fits)
                        .or_else(|| elide(name, &mark, fits))
                })
                .find(|text| !used.contains(text))
                // Even “…” plus the marker fits either layout. Each
                // marker used or skipped belongs to a different row.
                .expect("one fitting marker per person")
        });
        used.insert(short.clone());
        labels[i] = short;
    }
    labels
}
struct Name {
    /// Written with the last name first: "Johnson, Christopher".
    turned: bool,
    first: Vec<char>,
    /// The initials of the names between the first and the last.
    middle: Vec<char>,
    last: Vec<char>,
    /// Ordinary abbreviations keep endings like " Jr.", ", RN" and the
    /// " #2" that tells two people with the same name apart.
    ending: String,
}
/// How many letters show: of the first name, and from the start and the end of
/// the last. And whether the initials between them do.
struct Shown {
    first: usize,
    middle: bool,
    start: usize,
    end: usize,
}
impl Name {
    fn new(name: &str) -> Self {
        let (mut person, number) = split_number(name);
        let mut ending = number.to_owned();
        // A first and a last name stay in front of the ending.
        while let Some((before, word)) = person.rsplit_once(' ')
            && before.contains(' ')
            && is_ending(word, before.ends_with(','), name)
        {
            let before = before.trim_end_matches(',');
            ending = format!("{}{ending}", &person[before.len()..]);
            person = before;
        }
        let turned = person.rsplit_once(", ");
        let mut words = turned.map_or(person, |(_, given)| given).split_whitespace();
        let last = match turned {
            Some((last, _)) => last,
            None => words.next_back().unwrap_or(""),
        };
        let first = words.next().unwrap_or("");
        Self {
            turned: turned.is_some(),
            first: first.chars().collect(),
            middle: words
                .filter_map(|word| word.chars().find(|c| c.is_alphanumeric()))
                .collect(),
            last: last.chars().collect(),
            ending,
        }
    }
    /// The ways to cut this name, best first.
    fn ways(&self) -> impl Iterator<Item = Shown> {
        const LEAST: usize = 3;
        let last = self.last.len();
        let first = self.first.len();
        let firsts = || std::iter::once(first).chain((first > 1).then_some(1));
        let starts = |middle| {
            firsts().flat_map(move |first| {
                (LEAST.min(last)..=last).rev().map(move |start| Shown {
                    first,
                    middle,
                    start,
                    end: 0,
                })
            })
        };
        let ends = firsts().flat_map(move |first| {
            (2 * LEAST..last).rev().flat_map(move |letters| {
                (LEAST..=letters - LEAST).map(move |end| Shown {
                    first,
                    middle: false,
                    start: letters - end,
                    end,
                })
            })
        });
        // "Montgomery …" says no more than "Montgomery…".
        starts(false)
            .chain(ends)
            .chain(starts(true))
            .filter(move |shown| shown.start == 0 || self.last[shown.start - 1] != ' ')
    }
    fn text(&self, shown: &Shown) -> String {
        let mut first: String = self.first[..shown.first].iter().collect();
        if shown.first < self.first.len() {
            first.push('.');
        }
        if shown.middle {
            for initial in &self.middle {
                first.extend([' ', *initial, '.']);
            }
        }
        let mut last: String = self.last[..shown.start].iter().collect();
        if self.cuts(shown) {
            last.push('…');
            last.extend(&self.last[self.last.len() - shown.end..]);
        }
        let ending = &self.ending;
        if first.is_empty() {
            format!("{last}{ending}")
        } else if self.turned {
            format!("{last}, {first}{ending}")
        } else {
            format!("{first} {last}{ending}")
        }
    }
    fn cuts(&self, shown: &Shown) -> bool {
        shown.start + shown.end < self.last.len()
    }
    /// Whether the letters that show also fit the other person's name.
    fn could_be(&self, shown: &Shown, other: &Self) -> bool {
        let same = |a: &[char], b: &[char]| {
            a.iter()
                .flat_map(|c| c.to_lowercase())
                .eq(b.iter().flat_map(|c| c.to_lowercase()))
        };
        let (first, last) = (&other.first, &other.last);
        let first = if shown.first < self.first.len() {
            first.len() >= shown.first && same(&first[..shown.first], &self.first[..shown.first])
        } else {
            same(first, &self.first)
        };
        let last = if self.cuts(shown) {
            last.len() >= shown.start + shown.end
                && same(&last[..shown.start], &self.last[..shown.start])
                && same(
                    &last[last.len() - shown.end..],
                    &self.last[self.last.len() - shown.end..],
                )
        } else {
            same(last, &self.last)
        };
        first
            && last
            && (!shown.middle || same(&other.middle, &self.middle))
            && (self.ending.is_empty() || self.ending == other.ending)
    }
}
/// Whether the last word of a name is "Jr." or "III", or what the person is:
/// "RN", or "PharmD" after a comma. In a name that is all in capitals, only a
/// short word after a comma is one: "LOPEZ, CHRISTOPHER" ends in a first name.
fn is_ending(word: &str, after_comma: bool, name: &str) -> bool {
    let letters: String = word.chars().filter(|c| c.is_alphabetic()).collect();
    let count = letters.chars().count();
    let capitals = letters.chars().filter(|c| c.is_uppercase()).count();
    let short = capitals == count && count <= 4;
    let mixed = name.chars().any(char::is_lowercase);
    ["JR", "SR", "II", "III", "IV", "PHARMD"].contains(&&*letters.to_uppercase())
        || (capitals > 1
            && if mixed {
                after_comma || short
            } else {
                after_comma && short
            })
}

pub(super) fn short_weekday(day: Weekday, letters: usize) -> &'static str {
    &day.english_label()[..letters]
}
pub(super) fn day(date: LocalDate) -> String {
    format!("{} {}", MONTHS[date.month() as usize - 1], date.day())
}
pub(super) fn day_in_year(date: LocalDate) -> String {
    format!("{}, {}", day(date), date.year())
}
/// "Jan 3 – 9", or "Dec 27 – Jan 2".
pub(super) fn short_range(first: LocalDate, last: LocalDate) -> String {
    if first == last {
        day(first)
    } else if (first.year(), first.month()) == (last.year(), last.month()) {
        format!("{} – {}", day(first), last.day())
    } else {
        format!("{} – {}", day(first), day(last))
    }
}
/// "Jan 3 – Jan 30, 2027", or "Dec 20, 2026 – Jan 30, 2027".
pub(super) fn long_range(first: LocalDate, last: LocalDate) -> String {
    if first == last {
        day_in_year(first)
    } else if first.year() == last.year() {
        format!("{} – {}", day(first), day_in_year(last))
    } else {
        format!("{} – {}", day_in_year(first), day_in_year(last))
    }
}
