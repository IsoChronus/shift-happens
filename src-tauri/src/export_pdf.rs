//! Landscape PDF exports (US Letter or A4) with locally embedded Noto Sans.
//! Supports any non-control, left-to-right NFC glyph present in the bundled
//! Noto Sans font. Right-to-left scripts, residual combining marks, bidi
//! controls, variation selectors and missing glyphs fail preflight with exact
//! offending locations.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    export_snapshot::{COMPACT_HEADERS, ExportCell, ExportSnapshot, HEADERS},
    export_xlsx::{generation_error, validation_error},
    print_pages::{Ink, Mark, Paper, Sheet},
    safe_destination::{self, OwnedTemporary},
};
use pdf_writer::{
    Content, Filter, Finish, Name, Pdf, Rect, Ref, Str, TextStr,
    types::{CidFontType, FontFlags, LineJoinStyle, SystemInfo, TextRenderingMode, UnicodeCmap},
    writers,
};
use skrifa::{
    FontRef, MetadataProvider,
    charmap::Charmap,
    instance::{LocationRef, Size},
    metrics::{GlyphMetrics, Metrics},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write as _,
    io::Write,
};
use unicode_normalization::UnicodeNormalization;
use unicode_script::{Script, UnicodeScript};

const FONT: &[u8] = include_bytes!("../assets/fonts/NotoSans-Regular.ttf");
const FONT_NAME: &[u8] = b"F1";
const WIDTHS: [f32; 10] = [60., 57., 70., 42., 63., 115., 85., 101., 40., 87.];
fn widths(snapshot: &ExportSnapshot) -> &'static [f32] {
    if snapshot.staff_copy {
        &[62., 57., 70., 43., 77., 105., 106., 150., 50.]
    } else {
        &WIDTHS
    }
}
const MARGIN: f32 = 36.;
const BODY_BOTTOM: f32 = 60.;
const LINE: f32 = 14.;
const SIZE: f32 = 10.;
// Source limits bound text bytes, not layout: accepted notes may hold thousands
// of one-character lines, each a retained run. Every page holds a bounded number
// of runs, so admitting pages bounds retained runs, PDF content and readback work.
pub(crate) const PAGE_LIMIT: usize = 25_000;
pub const SUPPORT: &str = "Left-to-right NFC characters supported by the bundled Noto Sans font (Latin, Greek, clinical symbols, arrows, math and common punctuation). Right-to-left scripts, remaining combining marks, and glyphs absent from Noto Sans are unsupported.";

fn supported(c: char) -> bool {
    if matches!(c, '\n' | '\t') {
        return true;
    }
    if c.is_control() {
        return false;
    }
    let code = u32::from(c);
    // Reject bidi/format controls, variation selectors, and uncomposed combining marks.
    if matches!(
        code,
        0x0300..=0x036F
            | 0x061C
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x200B..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x206F
            | 0x20D0..=0x20FF
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
            | 0xFEFF
            | 0xE0100..=0xE01EF
    ) {
        return false;
    }
    !matches!(
        c.script(),
        Script::Arabic
            | Script::Hebrew
            | Script::Syriac
            | Script::Thaana
            | Script::Nko
            | Script::Adlam
            | Script::Mandaic
            | Script::Samaritan
    )
}
pub struct PdfFont {
    metrics: Metrics,
    // Distinct Unicode scalars have distinct CIDs even if the font shares a
    // glyph (e.g. spaces). Thus ToUnicode never silently loses text identity.
    chars: BTreeMap<char, PdfGlyph>,
}
struct PdfGlyph {
    cid: u16,
    glyph_id: u16,
    advance: f32,
}
impl PdfFont {
    fn advance(&self, c: char, size: f32) -> f32 {
        self.chars.get(&c).map_or(0., |glyph| glyph.advance) * size
            / f32::from(self.metrics.units_per_em)
    }
    fn width(&self, text: &str, size: f32) -> f32 {
        text.chars().map(|c| self.advance(c, size)).sum()
    }
    fn bytes(&self, text: &str) -> AppResult<Vec<u8>> {
        let mut bytes = Vec::with_capacity(text.len() * 2);
        for c in text.chars() {
            let glyph = self.chars.get(&c).ok_or_else(generation_error)?;
            bytes.extend_from_slice(&glyph.cid.to_be_bytes());
        }
        Ok(bytes)
    }
}
/// The bundled, static font: its nominal glyphs and unscaled metrics, without
/// loading system fonts or shaping machinery.
pub struct Face {
    charmap: Charmap<'static>,
    glyphs: GlyphMetrics<'static>,
    metrics: Metrics,
}
impl Face {
    pub fn open() -> AppResult<Self> {
        let font = FontRef::new(FONT).map_err(|_| generation_error())?;
        let face = Self {
            charmap: font.charmap(),
            glyphs: font.glyph_metrics(Size::unscaled(), LocationRef::default()),
            metrics: font.metrics(Size::unscaled(), LocationRef::default()),
        };
        if !face.charmap.has_map()
            || face.metrics.units_per_em == 0
            || face.metrics.bounds.is_none()
        {
            return Err(generation_error());
        }
        Ok(face)
    }
    /// The width a line takes. A character the font lacks counts as a wide
    /// letter, so that a page can still be shown in the screen's own font.
    pub fn width(&self, text: &str, size: f32) -> f32 {
        let units = f32::from(self.metrics.units_per_em);
        text.chars()
            .map(|c| {
                self.charmap
                    .map(c)
                    .and_then(|glyph| self.glyphs.advance_width(glyph))
                    .map_or(size, |advance| advance * size / units)
            })
            .sum()
    }
}
/// Collects the characters a document uses, then verifies each one. Layout and
/// PDF embedding both use the verified advances.
struct Preflight {
    face: Face,
    chars: BTreeSet<char>,
    unsupported: BTreeSet<char>,
    script_counts: BTreeMap<&'static str, usize>,
    examples: Vec<serde_json::Value>,
    unsupported_count: usize,
    run_count: usize,
}
impl Preflight {
    fn new() -> AppResult<Self> {
        Ok(Self {
            face: Face::open()?,
            chars: BTreeSet::new(),
            unsupported: BTreeSet::new(),
            script_counts: BTreeMap::new(),
            examples: Vec::new(),
            unsupported_count: 0,
            run_count: 0,
        })
    }
    fn inspect(&mut self, text: &str, row: Option<usize>, field: &str) {
        let mut bad = false;
        for c in text.nfc() {
            if self.chars.contains(&c) {
                continue;
            }
            if !supported(c)
                || (!matches!(c, '\n' | '\t')
                    && self.face.charmap.map(c).is_none_or(|glyph| {
                        glyph.to_u32() == 0 || self.face.glyphs.advance_width(glyph).is_none()
                    }))
            {
                self.unsupported.insert(c);
                self.unsupported_count += 1;
                *self
                    .script_counts
                    .entry(c.script().short_name())
                    .or_default() += 1;
                if self.examples.len() < 5 {
                    let entry = serde_json::json!({
                        "row": row,
                        "field": field,
                        "char": c.to_string(),
                        "codepoint": format!("U+{:04X}", u32::from(c)),
                    });
                    if !self.examples.contains(&entry) {
                        self.examples.push(entry);
                    }
                }
                bad = true;
            } else if !matches!(c, '\n' | '\t') {
                self.chars.insert(c);
            }
        }
        if bad {
            self.run_count += 1;
        }
    }
    fn finish(self, xlsx_available: bool) -> AppResult<PdfFont> {
        if self.unsupported_count > 0 {
            let mut error = AppError::new(
                ErrorCode::PdfTextNotRenderable,
                "This schedule contains characters that the bundled PDF font cannot display. Replace them or export to Excel instead. No PDF was created.",
            );
            error.context.diagnostics = Some(serde_json::json!({
                "support": SUPPORT,
                "unsupported_code_point_count": self.unsupported_count,
                "distinct_unsupported_code_point_count": self.unsupported.len(),
                "unsupported_run_count": self.run_count,
                "script_counts": self.script_counts,
                "unrenderable": self.examples,
                "xlsx_alternative": xlsx_available
            }));
            return Err(error);
        }
        let chars = self
            .chars
            .into_iter()
            .enumerate()
            .map(|(i, c)| {
                let glyph = self.face.charmap.map(c).ok_or_else(generation_error)?;
                Ok((
                    c,
                    PdfGlyph {
                        cid: u16::try_from(i + 1).map_err(|_| generation_error())?,
                        glyph_id: u16::try_from(glyph.to_u32()).map_err(|_| generation_error())?,
                        advance: self
                            .face
                            .glyphs
                            .advance_width(glyph)
                            .ok_or_else(generation_error)?,
                    },
                ))
            })
            .collect::<AppResult<_>>()?;
        Ok(PdfFont {
            metrics: self.face.metrics,
            chars,
        })
    }
}
/// The font for wall and calendar pages, or why their text cannot be saved.
pub fn preflight_sheets(sheets: &[Sheet]) -> AppResult<PdfFont> {
    preflight_sheets_for(sheets, false)
}

/// Validates sheet text against the bundled font, reporting whether an Excel
/// workbook alternative is available.
pub fn preflight_sheets_for(sheets: &[Sheet], xlsx_available: bool) -> AppResult<PdfFont> {
    let mut preflight = Preflight::new()?;
    for mark in sheets.iter().flat_map(|sheet| &sheet.marks) {
        if let Mark::Text { text, .. } = mark {
            preflight.inspect(text, None, "name");
        }
    }
    preflight.finish(xlsx_available)
}
const COMPACT_FIELDS: [&str; 10] = [
    "date", "date", "holiday", "coverage", "position", "shift", "date", "employee", "shift",
    "shift",
];
pub fn preflight(snapshot: &ExportSnapshot) -> AppResult<PdfFont> {
    let mut preflight = Preflight::new()?;
    // Include every possible generated label/footer and visible truncation mark.
    preflight.inspect(
        "0123456789 Page of Assignment details Schedule metadata Notes Detail No assignments Exceptions and notes - / : | …",
        None,
        "name",
    );
    for header in HEADERS.into_iter().chain(COMPACT_HEADERS) {
        preflight.inspect(header, None, "name");
    }
    for value in snapshot.metadata() {
        preflight.inspect(&value, None, "name");
    }
    if !snapshot.omit_notes {
        preflight.inspect(&snapshot.schedule_notes, None, "notes");
    }
    for (row_index, row) in snapshot.rows.iter().enumerate() {
        let row_number = Some(row_index + 1);
        for (col_index, value) in row.compact.iter().enumerate() {
            let field = COMPACT_FIELDS.get(col_index).copied().unwrap_or("shift");
            preflight.inspect(value, row_number, field);
        }
        if snapshot.staff_copy {
            continue;
        }
        if snapshot.compact_manager {
            if !snapshot.omit_notes
                && let ExportCell::Text(note) = &row.cells[19]
            {
                preflight.inspect(note, row_number, "notes");
            }
            continue;
        }
        for (col_index, cell) in row.cells.iter().enumerate() {
            if let ExportCell::Text(v) = cell {
                let field = if col_index == 19 {
                    "notes"
                } else if col_index == 11 {
                    "employee"
                } else if col_index == 6 {
                    "position"
                } else {
                    "shift"
                };
                preflight.inspect(v, row_number, field);
            }
        }
        for field in &row.details {
            preflight.inspect(field.label, row_number, "shift");
            preflight.inspect(&field.value, row_number, "shift");
        }
    }
    preflight.finish(snapshot.xlsx_available)
}
struct Run {
    x: f32,
    y: f32,
    size: f32,
    bold: bool,
    text: String,
}
struct Page {
    runs: Vec<Run>,
    rules: Vec<f32>,
    header_band: Option<[f32; 4]>,
    detail_keys: Vec<String>,
}
fn run(page: &mut Page, x: f32, y: f32, size: f32, bold: bool, text: String) {
    page.runs.push(Run {
        x,
        y,
        size,
        bold,
        text,
    });
}
fn page_limit(snapshot: &ExportSnapshot) -> AppError {
    let mut error = AppError::new(
        ErrorCode::ExportTooLargeForFormat,
        "This schedule's complete PDF would exceed the PDF page limit, usually because of notes with many lines. No output was created.",
    );
    // Layout stops at the first page past the limit, so the observed count is a
    // violating lower bound, as with the assignment row limit.
    error.context.limit_kind = Some("pdf_pages");
    error.context.observed_count = Some(PAGE_LIMIT + 1);
    error.context.limit = Some(PAGE_LIMIT);
    error.context.diagnostics =
        Some(serde_json::json!({"format":"pdf","xlsx_alternative":snapshot.xlsx_available}));
    error
}
// Wrap by actual embedded font advances; split long unbroken words and preserve
// all characters. Only tab layout expands to four spaces; NFC is canonically
// equivalent rendering and never changes the DTO/XLSX text.
fn take_wrapped_line(line: &mut String) -> String {
    let remainder = match line.rfind(' ').filter(|index| *index > 0) {
        Some(index) => line.split_off(index + 1),
        None => String::new(),
    };
    std::mem::replace(line, remainder)
}
fn wrapped(font: &PdfFont, text: &str, width: f32, size: f32) -> Vec<String> {
    let mut lines = Vec::new();
    let mut line = String::new();
    let mut measured = 0.;
    for c in text.nfc().flat_map(|c| {
        let (c, count) = if c == '\t' { (' ', 4) } else { (c, 1) };
        std::iter::repeat_n(c, count)
    }) {
        if c == '\n' {
            lines.push(std::mem::take(&mut line));
            measured = 0.;
            continue;
        }
        let advance = font.advance(c, size);
        if measured + advance > width && !line.is_empty() {
            lines.push(take_wrapped_line(&mut line));
            measured = font.width(&line, size);
            if measured + advance > width && !line.is_empty() {
                lines.push(std::mem::take(&mut line));
                measured = 0.;
            }
        }
        line.push(c);
        measured += advance;
    }
    lines.push(line);
    lines
}
fn compact_lines_single(
    font: &PdfFont,
    text: &str,
    width: f32,
    size: f32,
    max: usize,
) -> Vec<String> {
    // Bound the table height. The full manager layout also prints original
    // values in its assignment detail section.
    let mut lines = Vec::new();
    let mut line = String::new();
    let mut measured = 0.;
    let mut truncated = false;
    for c in text.nfc() {
        let c = if c == '\t' { ' ' } else { c };
        let advance = if c == '\n' { 0. } else { font.advance(c, size) };
        if c == '\n' || measured + advance > width {
            if lines.len() + 1 == max {
                truncated = true;
                break;
            }
            lines.push(if c == '\n' {
                std::mem::take(&mut line)
            } else {
                take_wrapped_line(&mut line)
            });
            measured = font.width(&line, size);
            if c == '\n' {
                continue;
            }
            if measured + advance > width {
                // A long unbroken remainder has no earlier word boundary.
                // Revisit this character on the last display line by truncating
                // visibly rather than creating an extra table line.
                if lines.len() + 1 == max {
                    truncated = true;
                    break;
                }
                lines.push(std::mem::take(&mut line));
                measured = 0.;
            }
        }
        line.push(c);
        measured += advance;
    }
    if truncated {
        while font.width(&line, size) + font.advance('…', size) > width {
            if line.pop().is_none() {
                break;
            }
        }
        line.push('…');
    }
    lines.push(line);
    lines
}
fn compact_lines(font: &PdfFont, text: &str, width: f32, size: f32, max: usize) -> Vec<String> {
    // Reserve the trailing line for explicit two-part cells (Shift/time,
    // Actual start/end, Employee/state) so a wrapped line 1 never erases line 2.
    if max >= 2
        && let Some((head, tail)) = text.rsplit_once('\n')
    {
        let mut lines = compact_lines_single(font, head, width, size, max - 1);
        lines.extend(compact_lines_single(font, tail, width, size, 1));
        return lines;
    }
    compact_lines_single(font, text, width, size, max)
}
fn new_page(
    snapshot: &ExportSnapshot,
    font: &PdfFont,
    table: bool,
    (page_w, page_h): (f32, f32),
    col_widths: &[f32],
) -> (Page, f32) {
    let mut page = Page {
        runs: Vec::new(),
        rules: Vec::new(),
        header_band: None,
        detail_keys: Vec::new(),
    };
    let usable_w = page_w - 2. * MARGIN;
    let mut y = page_h - 46.;
    for (index, text) in snapshot.metadata().iter().enumerate() {
        let (size, bold, max_lines, step) = if index == 0 {
            (10.5, true, 2, 13.)
        } else {
            (9.5, false, 1, 12.5)
        };
        for line in compact_lines(font, text, usable_w, size, max_lines) {
            run(&mut page, MARGIN, y, size, bold, line);
            y -= step;
        }
    }
    let body_top = if table {
        let band_top = y - 2.;
        let header_row1 = band_top - 12.;
        let header_row2 = header_row1 - 11.;
        let rule_y = header_row2 - 7.;
        page.header_band = Some([MARGIN, rule_y, usable_w, band_top - rule_y]);
        let mut x = MARGIN;
        for (header, &width) in COMPACT_HEADERS.iter().zip(col_widths) {
            for (index, text) in compact_lines(font, header, width - 6., 9., 2)
                .into_iter()
                .enumerate()
            {
                run(
                    &mut page,
                    x + 3.,
                    header_row1 - index as f32 * 11.,
                    9.,
                    true,
                    text,
                );
            }
            x += width;
        }
        page.rules.push(rule_y);
        rule_y - 14.
    } else {
        let heading_y = y - 10.;
        run(
            &mut page,
            MARGIN,
            heading_y,
            12.,
            true,
            if snapshot.compact_manager {
                "Exceptions and notes"
            } else {
                "Assignment details"
            }
            .to_owned(),
        );
        page.rules.push(heading_y - 6.);
        heading_y - 20.
    };
    (page, body_top)
}
// The only way pages are added, so no layout retains more than PAGE_LIMIT.
fn add_page(
    pages: &mut Vec<Page>,
    snapshot: &ExportSnapshot,
    font: &PdfFont,
    table: bool,
    page_size: (f32, f32),
    col_widths: &[f32],
) -> AppResult<f32> {
    if pages.len() >= PAGE_LIMIT {
        return Err(page_limit(snapshot));
    }
    let (page, body_top) = new_page(snapshot, font, table, page_size, col_widths);
    pages.push(page);
    Ok(body_top)
}
fn append_field(text: &mut String, label: &str, value: impl std::fmt::Display) {
    if !text.is_empty() {
        text.push_str(" | ");
    }
    write!(text, "{label}: {value}").expect("writing to a String cannot fail");
}
#[allow(clippy::too_many_arguments)]
fn detail_text(
    pages: &mut Vec<Page>,
    snapshot: &ExportSnapshot,
    font: &PdfFont,
    y: &mut f32,
    page_size: (f32, f32),
    col_widths: &[f32],
    bold: bool,
    text: &str,
) -> AppResult<()> {
    let usable_w = page_size.0 - 2. * MARGIN;
    for text in wrapped(font, text, usable_w, SIZE) {
        if *y < BODY_BOTTOM {
            *y = add_page(pages, snapshot, font, false, page_size, col_widths)?;
        }
        run(
            pages.last_mut().expect("a detail page exists"),
            MARGIN,
            *y,
            SIZE,
            bold,
            text,
        );
        *y -= LINE;
    }
    Ok(())
}
pub struct PdfLayout {
    pages: Vec<Page>,
    roster_pages: usize,
    page_size: (f32, f32),
    title: String,
}
impl PdfLayout {
    pub fn counts(&self) -> crate::export_snapshot::PdfPages {
        crate::export_snapshot::PdfPages {
            roster: self.roster_pages,
            appendix: self.pages.len() - self.roster_pages,
        }
    }
}
pub fn layout(snapshot: &ExportSnapshot, font: &PdfFont, paper: Paper) -> AppResult<PdfLayout> {
    let page_size = paper.size();
    let usable_w = page_size.0 - 2. * MARGIN;
    let scale = usable_w / 720.;
    let col_widths: Vec<f32> = widths(snapshot).iter().map(|w| w * scale).collect();
    let mut pages = Vec::new();
    let mut y = add_page(&mut pages, snapshot, font, true, page_size, &col_widths)?;
    if snapshot.rows.is_empty() {
        run(
            &mut pages[0],
            MARGIN,
            y,
            10.,
            false,
            "No assignments".to_owned(),
        );
    }
    for row in &snapshot.rows {
        let cells = row
            .compact
            .iter()
            .zip(&col_widths)
            .map(|(text, &width)| {
                compact_lines(
                    font,
                    text,
                    width - 6.,
                    9.,
                    if snapshot.staff_copy || snapshot.compact_manager {
                        30
                    } else {
                        6
                    },
                )
            })
            .collect::<Vec<_>>();
        let height = (cells.iter().map(Vec::len).max().unwrap_or(2).max(2) as f32 + 1.) * 12.;
        if y - height + 4. < BODY_BOTTOM {
            y = add_page(&mut pages, snapshot, font, true, page_size, &col_widths)?;
        }
        let page = pages.last_mut().expect("a main page exists");
        let mut x = MARGIN;
        for (lines, &width) in cells.into_iter().zip(&col_widths) {
            for (index, text) in lines.into_iter().enumerate() {
                run(page, x + 3., y - index as f32 * 12., 9., false, text);
            }
            x += width;
        }
        y -= height;
        page.rules.push(y + 10.);
    }
    let roster_pages = pages.len();
    if snapshot.compact_manager {
        if !snapshot.omit_notes {
            // The compact table already includes every shift. Keep full notes and
            // identify exceptions without repeating the entire source record.
            let mut started = false;
            if !snapshot.schedule_notes.trim().is_empty() {
                y = add_page(&mut pages, snapshot, font, false, page_size, &col_widths)?;
                started = true;
                detail_text(
                    &mut pages,
                    snapshot,
                    font,
                    &mut y,
                    page_size,
                    &col_widths,
                    true,
                    "Schedule Notes:",
                )?;
                detail_text(
                    &mut pages,
                    snapshot,
                    font,
                    &mut y,
                    page_size,
                    &col_widths,
                    false,
                    &snapshot.schedule_notes,
                )?;
                y -= 8.;
            }
            for row in &snapshot.rows {
                let note = row.cells[19].text();
                let flags = &row.compact[9];
                if note.is_empty()
                    && row.cells[12].text() != "Open"
                    && row.cells[16].text() != "Yes"
                    && row.cells[18].text() != "Yes"
                {
                    continue;
                }
                // Require at least two lines of room so a shift heading is never
                // orphaned from its note at the bottom of a page.
                let min_room = if note.is_empty() { LINE } else { 2. * LINE };
                if !started || y < BODY_BOTTOM + min_room {
                    y = add_page(&mut pages, snapshot, font, false, page_size, &col_widths)?;
                    started = true;
                }
                let line = format!(
                    "{} | {} | {} | {} | {} | {}",
                    row.compact[0],
                    row.compact[4],
                    row.compact[3],
                    row.compact[6].replace('\n', " - "),
                    row.cells[11].text(),
                    flags
                );
                detail_text(
                    &mut pages,
                    snapshot,
                    font,
                    &mut y,
                    page_size,
                    &col_widths,
                    true,
                    &line,
                )?;
                if !note.is_empty() {
                    detail_text(
                        &mut pages,
                        snapshot,
                        font,
                        &mut y,
                        page_size,
                        &col_widths,
                        false,
                        &format!("Notes: {note}"),
                    )?;
                }
                y -= 6.;
            }
        }
    } else if !snapshot.staff_copy {
        y = add_page(&mut pages, snapshot, font, false, page_size, &col_widths)?;
        detail_text(
            &mut pages,
            snapshot,
            font,
            &mut y,
            page_size,
            &col_widths,
            true,
            "Schedule metadata",
        )?;
        for value in snapshot.metadata() {
            detail_text(
                &mut pages,
                snapshot,
                font,
                &mut y,
                page_size,
                &col_widths,
                false,
                &value,
            )?;
        }
        detail_text(
            &mut pages,
            snapshot,
            font,
            &mut y,
            page_size,
            &col_widths,
            true,
            "Schedule Notes:",
        )?;
        detail_text(
            &mut pages,
            snapshot,
            font,
            &mut y,
            page_size,
            &col_widths,
            false,
            &snapshot.schedule_notes,
        )?;
        let mut paragraph = String::new();
        for (index, row) in snapshot.rows.iter().enumerate() {
            if y < BODY_BOTTOM + 3. * LINE {
                y = add_page(&mut pages, snapshot, font, false, page_size, &col_widths)?;
            }
            y -= LINE;
            pages
                .last_mut()
                .expect("a detail page exists")
                .detail_keys
                .push(row.detail_key.clone());
            let label = format!(
                "Detail {} - {} / {} / {}",
                index + 1,
                row.cells[0].text(),
                row.cells[4].text(),
                row.cells[5].text()
            );
            detail_text(
                &mut pages,
                snapshot,
                font,
                &mut y,
                page_size,
                &col_widths,
                true,
                &label,
            )?;
            // Short facts share a wrapped paragraph; full notes get their own block.
            // This keeps ordinary schedules practical to print without discarding
            // any secondary field or any visibly truncated main-table value.
            paragraph.clear();
            for (header, cell) in HEADERS[..19].iter().zip(&row.cells[..19]) {
                append_field(&mut paragraph, header, cell);
            }
            detail_text(
                &mut pages,
                snapshot,
                font,
                &mut y,
                page_size,
                &col_widths,
                false,
                &paragraph,
            )?;
            paragraph.clear();
            for field in &row.details {
                append_field(&mut paragraph, field.label, &field.value);
            }
            detail_text(
                &mut pages,
                snapshot,
                font,
                &mut y,
                page_size,
                &col_widths,
                false,
                &paragraph,
            )?;
            detail_text(
                &mut pages,
                snapshot,
                font,
                &mut y,
                page_size,
                &col_widths,
                true,
                "Notes:",
            )?;
            detail_text(
                &mut pages,
                snapshot,
                font,
                &mut y,
                page_size,
                &col_widths,
                false,
                &row.cells[19].text(),
            )?;
        }
    }
    let total = pages.len();
    for (index, page) in pages.iter_mut().enumerate() {
        run(
            page,
            MARGIN,
            36.,
            9.,
            false,
            format!("Page {} of {total}", index + 1),
        );
    }
    Ok(PdfLayout {
        pages,
        roster_pages,
        page_size,
        title: snapshot.schedule_name.clone(),
    })
}
fn system_info() -> SystemInfo<'static> {
    SystemInfo {
        registry: Str(b"Adobe"),
        ordering: Str(b"Identity"),
        supplement: 0,
    }
}
fn flate_compress(data: &[u8]) -> Option<Vec<u8>> {
    let mut stream = lopdf::Stream::new(lopdf::Dictionary::new(), data.to_vec());
    stream.compress().ok()?;
    stream.dict.get(b"Filter").ok()?;
    Some(stream.content)
}
/// One document of equal pages. `draw` fills each page and its content.
fn document(
    font: &PdfFont,
    count: usize,
    (width, height): (f32, f32),
    title: &str,
    mut draw: impl FnMut(usize, &mut writers::Page, &mut Content) -> AppResult<()>,
) -> AppResult<Vec<u8>> {
    let mut pdf = Pdf::new();
    pdf.catalog(Ref::new(1)).pages(Ref::new(2));
    let pages = (0..count)
        .map(|i| Ref::new(10 + i as i32 * 2))
        .collect::<Vec<_>>();
    pdf.pages(Ref::new(2))
        .kids(pages.iter().copied())
        .count(i32::try_from(pages.len()).map_err(|_| generation_error())?);
    let font_id = Ref::new(3);
    pdf.type0_font(font_id)
        .base_font(Name(b"NotoSans-Regular"))
        .encoding_predefined(Name(b"Identity-H"))
        .descendant_font(Ref::new(4))
        .to_unicode(Ref::new(7));
    let mut descendant = pdf.cid_font(Ref::new(4));
    descendant
        .subtype(CidFontType::Type2)
        .base_font(Name(b"NotoSans-Regular"))
        .system_info(system_info())
        .font_descriptor(Ref::new(5))
        .cid_to_gid_map_stream(Ref::new(8));
    let scale = 1000. / f32::from(font.metrics.units_per_em);
    let mut glyph_map = vec![0u8; (font.chars.len() + 1) * 2];
    let mut cmap = UnicodeCmap::new(Name(b"ShiftHappensUnicode"), system_info());
    let mut widths = descendant.widths();
    for (&c, glyph) in &font.chars {
        let cid = glyph.cid;
        glyph_map[usize::from(cid) * 2..usize::from(cid) * 2 + 2]
            .copy_from_slice(&glyph.glyph_id.to_be_bytes());
        widths.same(cid, cid, glyph.advance * scale);
        cmap.pair(cid, c);
    }
    widths.finish();
    descendant.finish();
    let bbox = font.metrics.bounds.ok_or_else(generation_error)?;
    pdf.font_descriptor(Ref::new(5))
        .name(Name(b"NotoSans-Regular"))
        .flags(FontFlags::NON_SYMBOLIC)
        .bbox(Rect::new(
            bbox.x_min * scale,
            bbox.y_min * scale,
            bbox.x_max * scale,
            bbox.y_max * scale,
        ))
        .italic_angle(0.)
        .ascent(font.metrics.ascent * scale)
        .descent(font.metrics.descent * scale)
        .cap_height(font.metrics.cap_height.unwrap_or(font.metrics.ascent) * scale)
        .stem_v(80.)
        .font_file2(Ref::new(6));
    if let Some(compressed) = flate_compress(FONT) {
        pdf.stream(Ref::new(6), &compressed)
            .filter(Filter::FlateDecode)
            .pair(Name(b"Length1"), FONT.len() as i32);
    } else {
        pdf.stream(Ref::new(6), FONT)
            .pair(Name(b"Length1"), FONT.len() as i32);
    }
    pdf.stream(Ref::new(7), &cmap.finish());
    pdf.stream(Ref::new(8), &glyph_map);
    pdf.document_info(Ref::new(9))
        .title(TextStr(if title.trim().is_empty() {
            "Schedule"
        } else {
            title
        }))
        .creator(TextStr("Shift Happens"));
    for (index, &page_id) in pages.iter().enumerate() {
        let content_id = Ref::new(page_id.get() + 1);
        let mut page = pdf.page(page_id);
        page.parent(Ref::new(2))
            .media_box(Rect::new(0., 0., width, height))
            .contents(content_id);
        page.resources().fonts().pair(Name(FONT_NAME), font_id);
        let mut content = Content::new();
        draw(index, &mut page, &mut content)?;
        page.finish();
        let raw = content.finish();
        if let Some(compressed) = flate_compress(&raw) {
            pdf.stream(content_id, &compressed)
                .filter(Filter::FlateDecode);
        } else {
            pdf.stream(content_id, &raw);
        }
    }
    Ok(pdf.finish())
}
fn store(bytes: &[u8], temporary: &OwnedTemporary) -> AppResult<()> {
    let mut file = temporary.open_writer()?;
    file.write_all(bytes)
        .and_then(|_| file.flush())
        .map_err(|_| generation_error())
}
fn show(
    content: &mut Content,
    font: &PdfFont,
    (x, y): (f32, f32),
    size: f32,
    text: &str,
) -> AppResult<()> {
    content
        .begin_text()
        .set_font(Name(FONT_NAME), size)
        .set_text_matrix([1., 0., 0., 1., x, y])
        .show(Str(&font.bytes(text)?))
        .end_text();
    Ok(())
}
pub fn write(font: &PdfFont, layout: &PdfLayout, temporary: &OwnedTemporary) -> AppResult<()> {
    let (page_w, _) = layout.page_size;
    let bytes = document(
        font,
        layout.pages.len(),
        layout.page_size,
        &layout.title,
        |index, page, content| {
            let source = &layout.pages[index];
            // Structural detail identities are inert metadata, with no annotations,
            // actions, hyperlinks or executable content.
            page.insert(Name(b"ShiftHappensDetailKeys"))
                .array()
                .items(source.detail_keys.iter().map(|s| Str(s.as_bytes())));
            if let Some([rx, ry, rw, rh]) = source.header_band {
                content
                    .set_fill_gray(0.93)
                    .rect(rx, ry, rw, rh)
                    .fill_nonzero();
            }
            content.set_fill_gray(0.);
            for run in &source.runs {
                if run.bold {
                    content
                        .set_stroke_gray(0.)
                        .set_line_width(run.size * 0.032)
                        .set_text_rendering_mode(TextRenderingMode::FillStroke);
                } else {
                    content.set_text_rendering_mode(TextRenderingMode::Fill);
                }
                show(content, font, (run.x, run.y), run.size, &run.text)?;
            }
            content.set_stroke_gray(0.65).set_line_width(0.3);
            for &y in &source.rules {
                content
                    .move_to(MARGIN, y)
                    .line_to(page_w - MARGIN, y)
                    .stroke();
            }
            Ok(())
        },
    )?;
    store(&bytes, temporary)
}
// A rectangle with round corners, from its top left corner and clockwise, as SVG
// draws one. Dashes then start at the same place on paper and on the screen.
fn round_box(content: &mut Content, [x, y, w, h]: [f32; 4], radius: f32) {
    // How far a curve's control points sit from the corner for a quarter circle.
    let bend = radius * 0.447_715;
    let (right, bottom) = (x + w, y - h);
    content
        .move_to(x + radius, y)
        .line_to(right - radius, y)
        .cubic_to(right - bend, y, right, y - bend, right, y - radius)
        .line_to(right, bottom + radius)
        .cubic_to(
            right,
            bottom + bend,
            right - bend,
            bottom,
            right - radius,
            bottom,
        )
        .line_to(x + radius, bottom)
        .cubic_to(x + bend, bottom, x, bottom + bend, x, bottom + radius)
        .line_to(x, y - radius)
        .cubic_to(x, y - bend, x + bend, y, x + radius, y)
        .close_path();
}
/// Draws the shapes the screen shows. Sheets measure down from the top left
/// corner, and a PDF page measures up from the bottom.
pub fn write_sheets(
    font: &PdfFont,
    sheets: &[Sheet],
    (width, height): (f32, f32),
    title: &str,
    temporary: &OwnedTemporary,
) -> AppResult<()> {
    let bytes = document(
        font,
        sheets.len(),
        (width, height),
        title,
        |index, _, content| {
            content.set_line_join(LineJoinStyle::RoundJoin);
            for mark in &sheets[index].marks {
                match mark {
                    Mark::Fill {
                        x,
                        y,
                        w,
                        h,
                        r,
                        gray,
                    } => {
                        content.set_fill_gray(*gray);
                        round_box(content, [*x, height - y, *w, *h], *r);
                        content.fill_nonzero();
                    }
                    Mark::Outline {
                        x,
                        y,
                        w,
                        h,
                        r,
                        gray,
                        line,
                        dash,
                    } => {
                        content.set_stroke_gray(*gray).set_line_width(*line);
                        content.set_dash_pattern(dash.iter().copied(), 0.);
                        round_box(content, [*x, height - y, *w, *h], *r);
                        content.stroke();
                    }
                    Mark::Text {
                        x,
                        y,
                        size,
                        bold,
                        ink,
                        text,
                        clip,
                    } => {
                        if let Some([cx, cy, cw, ch]) = clip {
                            content
                                .save_state()
                                .rect(*cx, height - cy - ch, *cw, *ch)
                                .clip_nonzero()
                                .end_path();
                        }
                        let gray = match ink {
                            Ink::Black => 0.,
                            Ink::White => 1.,
                        };
                        content.set_fill_gray(gray);
                        // Only the regular font is bundled. An outline of the same
                        // width as on the screen makes it bold.
                        if *bold > 0. {
                            content
                                .set_stroke_gray(gray)
                                .set_line_width(*bold)
                                .set_dash_pattern([], 0.)
                                .set_text_rendering_mode(TextRenderingMode::FillStroke);
                        } else {
                            content.set_text_rendering_mode(TextRenderingMode::Fill);
                        }
                        show(content, font, (*x, height - y), *size, text)?;
                        if clip.is_some() {
                            content.restore_state();
                        }
                    }
                }
            }
            Ok(())
        },
    )?;
    store(&bytes, temporary)
}
// One page's text as lopdf's `extract_text` reports it, up to whitespace, for
// the operators this writer emits: lopdf decodes each Tj string through the
// page's own font resources and embedded ToUnicode CMap, and each text object
// ends with LF. Other text-showing operators and unresolved fonts are invalid.
// `extract_text` itself rebuilds the whole page map on every call, which would
// make page-by-page validation quadratic in the page count.
fn page_text(font: &lopdf::Encoding<'_>, content: &[u8]) -> Option<String> {
    let mut text = String::new();
    let mut encoding = None;
    for operation in lopdf::content::Content::decode(content).ok()?.operations {
        match operation.operator.as_str() {
            "Tf" => {
                if operation.operands.first()?.as_name().ok()? != FONT_NAME {
                    return None;
                }
                encoding = Some(font);
            }
            "Tj" => {
                for operand in &operation.operands {
                    encoding?
                        .write_to_string(operand.as_str().ok()?, &mut text)
                        .ok()?;
                }
            }
            "ET" => {
                encoding = None;
                text.push('\n');
            }
            "TJ" | "'" | "\"" => return None,
            _ => {}
        }
    }
    Some(text)
}
// Reads a finished file back. `check` gets each page's words and dictionary.
fn read_back(
    temporary: &OwnedTemporary,
    count: usize,
    check: impl Fn(usize, std::str::SplitWhitespace<'_>, &lopdf::Dictionary) -> Option<bool>,
) -> AppResult<()> {
    temporary.verify()?;
    let file =
        safe_destination::open_narrow(&temporary.path, false).map_err(|_| validation_error())?;
    let document = lopdf::Document::load_from(file).map_err(|_| validation_error())?;
    // Enumerate the page tree once; pages are then checked in document order.
    let pages = document.get_pages();
    if pages.is_empty() || pages.len() != count {
        return Err(validation_error());
    }
    let mut shared_font = None;
    for (index, id) in pages.values().enumerate() {
        // Both writers embed one font. Resolve it on every page but parse its
        // ToUnicode map once, checking identity in the immutable document.
        let fonts = document
            .get_page_fonts(*id)
            .map_err(|_| validation_error())?;
        let font = *fonts.get(FONT_NAME).ok_or_else(validation_error)?;
        let (expected, encoding) = match &shared_font {
            Some(shared) => shared,
            None => shared_font.insert((
                font,
                font.get_font_encoding(&document)
                    .map_err(|_| validation_error())?,
            )),
        };
        if fonts.len() != 1 || !std::ptr::eq(*expected, font) {
            return Err(validation_error());
        }
        let content = document.get_page_content(*id);
        if content.is_empty() {
            return Err(validation_error());
        }
        let text = page_text(encoding, &content).ok_or_else(validation_error)?;
        let page = document
            .get_dictionary(*id)
            .map_err(|_| validation_error())?;
        if check(index, text.split_whitespace(), page) != Some(true) {
            return Err(validation_error());
        }
    }
    // All document/parser state and its consumed input handle drop on return.
    Ok(())
}
pub fn validate(layout: &PdfLayout, temporary: &OwnedTemporary) -> AppResult<()> {
    read_back(temporary, layout.pages.len(), |index, words, page| {
        let expected = &layout.pages[index];
        // Require the exact rendered text runs, in order, with every page footer.
        // Text objects are separated with LF; collapse only layout whitespace.
        let same = words.eq(expected.runs.iter().flat_map(|r| r.text.split_whitespace()));
        let keys = page.get(b"ShiftHappensDetailKeys").ok()?.as_array().ok()?;
        let keys = keys
            .iter()
            .map(|key| key.as_str().ok())
            .collect::<Option<Vec<_>>>()?;
        Some(
            same && keys
                .into_iter()
                .eq(expected.detail_keys.iter().map(|k| k.as_bytes())),
        )
    })
}
pub fn validate_sheets(sheets: &[Sheet], temporary: &OwnedTemporary) -> AppResult<()> {
    read_back(temporary, sheets.len(), |index, words, _| {
        let expected = sheets[index].marks.iter().filter_map(|mark| match mark {
            Mark::Text { text, .. } => Some(text.split_whitespace()),
            Mark::Fill { .. } | Mark::Outline { .. } => None,
        });
        Some(words.eq(expected.flatten()))
    })
}
