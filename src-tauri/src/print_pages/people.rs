//! A calendar page for one person: a row for each week, with their shifts and
//! times.
use super::{
    Facts, PagesKind, Roster, Shift, WEEK,
    sheet::{
        Area, BOTTOM, Canvas, SIDE, SMALLEST, Sheet, TITLE, TOP, Type, bold, day, fit, plain,
        short_names, short_weekday, shorten, stand, title_width,
    },
    wall::short_codes,
};
use crate::{export_pdf::Face, local_values::LocalInterval, shift_time::paid_once};
use std::collections::BTreeSet;

const HEAD: f32 = 17.;
const FOOT: f32 = 20.;
/// The date's own line in a day.
const DATE: f32 = 17.;
/// The highest and the lowest a shift's box is.
const BOX: (f32, f32) = (27., 12.);
const GAP: f32 = 2.;
const NAME_SIZE: f32 = 18.75;
const CODE_SIZE: f32 = 8.;
const TIME_GAP: f32 = 6.;

pub(super) struct Captions {
    facts: Facts,
    titles: Vec<String>,
    compact: Vec<String>,
}

/// Keep names and position labels distinct even on a single calendar.
pub(super) fn captions(roster: &Roster, face: &Face, width: f32) -> Captions {
    let names: Vec<_> = roster
        .people
        .iter()
        .map(|person| person.name.as_str())
        .collect();
    // The day has 4 points on either side of the box and 5 inside it.
    let inside = (width - 2. * SIDE) / 7. - 2. * (4. + 5.);
    let time = WEEK
        .iter()
        .map(|day| face.width(&format!("{} 0000–0000", short_weekday(*day, 3)), 7.))
        .fold(0., f32::max);
    Captions {
        facts: roster.facts(face, PagesKind::People),
        titles: short_names(face, &names, NAME_SIZE, title_width(width)),
        compact: short_codes(face, &roster.codes, CODE_SIZE, inside - TIME_GAP - time),
    }
}

/// "37.75" for 2265 minutes.
fn hours(minutes: i64) -> String {
    let text = format!("{:.2}", minutes as f64 / 60.);
    text.trim_end_matches('0').trim_end_matches('.').to_owned()
}
fn count(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

pub(super) fn page(
    roster: &Roster,
    face: &Face,
    index: usize,
    captions: &Captions,
    shifts: &[&Shift],
    width: f32,
    height: f32,
) -> Sheet {
    let mut canvas = Canvas::new(face);
    let person = &roster.people[index];
    let name = &person.name;
    canvas.title(
        width,
        NAME_SIZE,
        &captions.titles[index],
        &captions.facts,
        "",
    );
    let mut by_day = vec![Vec::new(); roster.days.len()];
    for &shift in shifts {
        by_day[shift.date.days_since(roster.first()) as usize].push(shift);
    }
    // Pad the grid without constructing dates outside the supported calendar.
    let mut headers = WEEK;
    let start = headers
        .iter()
        .position(|day| *day == roster.week_start)
        .unwrap();
    headers.rotate_left(start);
    let padding = headers
        .iter()
        .position(|day| *day == roster.first().weekday())
        .unwrap();
    let weeks = (padding + roster.days.len()).div_ceil(7);
    let grid = Area {
        x: SIDE,
        y: TOP + TITLE,
        w: width - 2. * SIDE,
        h: height - TOP - TITLE - BOTTOM - FOOT,
    };
    let tallest = match weeks {
        1 => 195.,
        2 => 165.,
        _ => f32::INFINITY,
    };
    let row = ((grid.h - HEAD) / weeks as f32).min(tallest);
    let column = grid.w / 7.;
    let end = grid.y + HEAD + weeks as f32 * row;
    for (i, weekday) in headers.into_iter().enumerate() {
        let area = Area {
            x: grid.x + i as f32 * column,
            y: grid.y,
            w: column,
            h: HEAD,
        };
        canvas.centered(area, bold(9.), short_weekday(weekday, 3));
    }
    let mut abbreviated = BTreeSet::new();
    for week in 0..weeks {
        for i in 0..7 {
            let cell = week * 7 + i;
            let area = Area {
                x: grid.x + i as f32 * column,
                y: grid.y + HEAD + week as f32 * row,
                w: column,
                h: row,
            };
            if !(padding..padding + roster.days.len()).contains(&cell) {
                canvas.fill(area, 0.94);
                continue;
            }
            let offset = cell - padding;
            let (date, plan) = roster.days[offset];
            let text = if date == roster.first() || date.day() == 1 {
                day(date)
            } else {
                date.day().to_string()
            };
            canvas.text(area.x + 5., area.y + 13., bold(10.5), &text);
            if plan.is_none() {
                canvas.text(area.x + 5., area.y + 25., plain(7.5), "No schedule");
            }
            list(
                &mut canvas,
                roster,
                captions,
                &mut abbreviated,
                Area {
                    x: area.x + 4.,
                    y: area.y + DATE,
                    w: area.w - 8.,
                    h: area.h - DATE - 4.,
                },
                &by_day[offset],
            );
        }
    }
    for week in 1..weeks {
        canvas.across(grid.x, grid.y + HEAD + week as f32 * row, grid.w, 0.75, 0.6);
    }
    for i in 1..7 {
        canvas.down(grid.x + i as f32 * column, grid.y, end - grid.y, 0.75, 0.6);
    }
    canvas.across(grid.x, grid.y + HEAD, grid.w, 1., 0.);
    canvas.frame(
        Area {
            h: end - grid.y,
            ..grid
        },
        1.2,
        0.,
    );
    // A hidden interval covers time but contributes no pay to this page.
    // Keep operational date order on exact ties, as validation does.
    let visible = shifts.iter().filter_map(|shift| {
        let interval = LocalInterval::new(shift.start, shift.end).ok()?;
        Some((interval, shift.paid))
    });
    let intervals: Vec<_> = person
        .before
        .iter()
        .map(|&interval| (interval, 0))
        .chain(visible)
        .chain(person.after.iter().map(|&interval| (interval, 0)))
        .collect();
    let paid = hours(paid_once(&intervals).iter().sum());
    let total = if shifts.is_empty() {
        "No shifts".to_owned()
    } else {
        format!(
            "{}, {paid} {}",
            count(shifts.len(), "shift", "shifts"),
            if paid == "1" { "hour" } else { "hours" }
        )
    };
    canvas.text(SIDE, end + 14., plain(9.75), &total);
    if !abbreviated.is_empty() {
        let mut pairs: Vec<(i64, &str, &str)> = abbreviated
            .into_iter()
            .filter_map(|code_idx| {
                let full = roster.codes[code_idx].text.as_str();
                let short = captions.compact[code_idx].as_str();
                (short != full).then_some((roster.codes[code_idx].order, short, full))
            })
            .collect();
        pairs.sort_by_key(|(order, short, full)| (*order, *short, *full));
        pairs.dedup_by(|a, b| a.1 == b.1 && a.2 == b.2);
        if !pairs.is_empty() {
            let legend = format!(
                "Key: {}",
                pairs
                    .into_iter()
                    .map(|(_, short, full)| format!("{short} = {full}"))
                    .collect::<Vec<_>>()
                    .join(" · ")
            );
            let total_w = canvas.face.width(&total, 9.75);
            let legend_x = SIDE + total_w + 16.;
            let legend_w = (width - SIDE - legend_x).max(0.);
            if legend_w > 40. {
                let size = fit(canvas.face, &legend, 8., legend_w);
                let text = if canvas.face.width(&legend, size) > legend_w {
                    shorten(canvas.face, &legend, size, legend_w)
                } else {
                    legend
                };
                let text_w = canvas.face.width(&text, size);
                let draw_x = (width - SIDE - text_w).max(legend_x);
                canvas.text_clipped(
                    draw_x,
                    end + 14.,
                    plain(size),
                    &text,
                    Area {
                        x: legend_x,
                        y: end,
                        w: legend_w,
                        h: FOOT,
                    },
                );
            }
        }
    }
    let label = format!("{name}, {}. {total}.", captions.facts);
    canvas.finish(label)
}
/// A day's shifts under each other.
fn list(
    canvas: &mut Canvas,
    roster: &Roster,
    captions: &Captions,
    abbreviated: &mut BTreeSet<usize>,
    area: Area,
    shifts: &[&Shift],
) {
    if shifts.is_empty() {
        return;
    }
    let (highest, lowest) = BOX;
    let most = (((area.h + GAP) / (lowest + GAP)) as usize).max(1);
    // The last line says how many did not fit.
    let shown = if shifts.len() > most {
        most.saturating_sub(1).max(1)
    } else {
        shifts.len()
    };
    let lines = if shown < shifts.len() {
        shown + 1
    } else {
        shown
    } as f32;
    let height = ((area.h - (lines - 1.) * GAP) / lines).min(highest);
    let mut y = area.y;
    for shift in &shifts[..shown] {
        entry(
            canvas,
            roster,
            captions,
            abbreviated,
            Area {
                y,
                h: height,
                ..area
            },
            shift,
        );
        y += height + GAP;
    }
    if shown < shifts.len() {
        let text = format!("+{} more", shifts.len() - shown);
        canvas.text(area.x, stand(y + height / 2., 7.5), bold(7.5), &text);
    }
}
fn entry(
    canvas: &mut Canvas,
    roster: &Roster,
    captions: &Captions,
    abbreviated: &mut BTreeSet<usize>,
    area: Area,
    shift: &Shift,
) {
    let code = &roster.codes[shift.code];
    let ink = canvas.shift_box(area, code.band, false);
    let heavy = |size| Type { ink, ..bold(size) };
    let light = |size| Type { ink, ..plain(size) };
    let inside = Area {
        x: area.x + 5.,
        w: area.w - 10.,
        ..area
    };
    let time = shift.times();
    let size = (area.h * 0.5).clamp(CODE_SIZE, 13.);
    let small = (area.h * 0.38).clamp(7., 10.);
    let room = inside.w - TIME_GAP - canvas.face.width(&time, 7.);
    // A long name goes above the time where there is height for both.
    // Scale or elide down to SMALLEST (6.5pt) before falling back to compact codes.
    let width = canvas.face.width(&code.text, CODE_SIZE);
    let stacked = width > room && area.h >= 20.;
    if stacked {
        let (label, label_size) = if width <= inside.w {
            (code.text.clone(), CODE_SIZE)
        } else if canvas.face.width(&code.text, SMALLEST) <= inside.w {
            (
                code.text.clone(),
                fit(canvas.face, &code.text, CODE_SIZE, inside.w),
            )
        } else {
            let elided = shorten(canvas.face, &code.text, SMALLEST, inside.w);
            let distinct = elided.chars().count() >= 7
                && !roster.codes.iter().enumerate().any(|(j, other)| {
                    j != shift.code
                        && other.text != code.text
                        && shorten(canvas.face, &other.text, SMALLEST, inside.w) == elided
                });
            if distinct {
                (elided, SMALLEST)
            } else {
                abbreviated.insert(shift.code);
                (captions.compact[shift.code].clone(), CODE_SIZE)
            }
        };
        let half = area.h / 2.;
        canvas.text(
            inside.x,
            stand(area.y + half * 0.58, label_size),
            heavy(label_size),
            &label,
        );
        let small = fit(canvas.face, &time, 8., inside.w);
        canvas.text(
            inside.x,
            stand(area.y + half * 1.42, small),
            light(small),
            &time,
        );
        return;
    }
    let (name, min_size) = if width <= room {
        (code.text.as_str(), CODE_SIZE)
    } else if canvas.face.width(&code.text, SMALLEST) <= room {
        (code.text.as_str(), SMALLEST)
    } else {
        abbreviated.insert(shift.code);
        (captions.compact[shift.code].as_str(), SMALLEST)
    };
    let size = fit(canvas.face, name, size, room).max(min_size);
    let wide = canvas.face.width(name, size);
    let small = fit(canvas.face, &time, small, inside.w - TIME_GAP - wide);
    let line = stand(area.y + area.h / 2., size);
    canvas.text(inside.x, line, heavy(size), name);
    canvas.text(inside.x + wide + TIME_GAP, line, light(small), &time);
}
