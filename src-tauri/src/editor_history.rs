//! Non-authoritative, process-only history; the coordinator orders commits and maintenance.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    schedule_assignments::{
        Assignment, AssignmentEditable, EditableAssignmentState, verify_assignment,
    },
    schedule_editor::ActionKind,
    schedules::Schedule,
};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, Transaction};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

const HISTORY_LIMIT: usize = 100;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Undo,
    Redo,
}
impl Direction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Undo => "undo",
            Self::Redo => "redo",
        }
    }
}
#[derive(Clone)]
pub(crate) struct Change {
    pub assignment_id: String,
    pub before: EditableAssignmentState,
    pub after: EditableAssignmentState,
}
impl Change {
    fn capture(before: &Assignment, after: &Assignment) -> Self {
        Self {
            assignment_id: after.id.clone(),
            before: EditableAssignmentState::capture(before),
            after: EditableAssignmentState::capture(after),
        }
    }
    pub(crate) fn transition(
        &self,
        direction: Direction,
    ) -> (&EditableAssignmentState, &EditableAssignmentState) {
        match direction {
            Direction::Undo => (&self.after, &self.before),
            Direction::Redo => (&self.before, &self.after),
        }
    }
    /// Whether replaying this puts one of these employees back on the shift.
    fn restores(&self, direction: Direction, employees: &BTreeSet<String>) -> bool {
        let (from, to) = self.transition(direction);
        let target = &to.state().assigned_employee_id;
        *target != from.state().assigned_employee_id
            && target.as_ref().is_some_and(|id| employees.contains(id))
    }
}
/// The board resolves people and shifts against the same roster as its
/// cards. A position's code, name and even its hours can all be shared.
#[derive(Clone, Serialize)]
#[serde(untagged)]
pub enum Summary {
    Text(String),
    Parts(Vec<SummaryPart>),
}
#[derive(Clone, Serialize)]
#[serde(untagged)]
pub enum SummaryPart {
    Text(String),
    Slot {
        assignment_id: String,
    },
    Employee {
        assigned_employee_id: String,
        employee_display_name_snapshot: String,
        employee_first_name_snapshot: String,
        employee_last_name_snapshot: String,
    },
}
#[derive(Clone)]
pub(crate) struct Entry {
    pub id: String,
    pub kind: ActionKind,
    pub primary: Change,
    pub secondary: Option<Change>,
    /// The remaining shifts of a rebuild, snapshot restore or group of locks.
    pub others: Vec<Change>,
    pub summary: Option<Summary>,
}
impl Entry {
    pub(crate) fn changes(&self) -> impl Iterator<Item = &Change> {
        std::iter::once(&self.primary)
            .chain(&self.secondary)
            .chain(&self.others)
    }
    /// Make this step do without these employees. False when it can't be taken
    /// any more. A rebuild leaves their shifts open and puts back the rest.
    /// `opened` collects those shifts, whose older steps no longer fit.
    fn do_without(
        &mut self,
        direction: Direction,
        employees: &BTreeSet<String>,
        opened: &mut BTreeSet<String>,
    ) -> bool {
        if self.changes().any(|c| opened.contains(&c.assignment_id)) {
            return false;
        }
        if !self.changes().any(|c| c.restores(direction, employees)) {
            return true;
        }
        if !matches!(self.kind, ActionKind::Rebuild) {
            return false;
        }
        for change in std::iter::once(&mut self.primary).chain(&mut self.others) {
            if !change.restores(direction, employees) {
                continue;
            }
            match direction {
                Direction::Undo => change.before.open(),
                Direction::Redo => change.after.open(),
            }
            opened.insert(change.assignment_id.clone());
        }
        self.changes().any(|c| c.before.state() != c.after.state())
    }
}
#[derive(Clone)]
struct Baseline {
    revision: i64,
    state: AssignmentEditable,
}
impl Baseline {
    fn matches(&self, row: &Assignment) -> bool {
        row.revision == self.revision && row.editable == self.state
    }
}
#[derive(Default)]
struct History {
    // The state before the first retained edit moves when older edits expire.
    base_id: Option<String>,
    entries: Vec<Entry>,
    cursor: usize,
    schedule_revision: i64,
    // Verification can read a full group of edits outside the history
    // mutex without copying every tracked name and note.
    rows: Arc<BTreeMap<String, Baseline>>,
}
#[derive(Clone, Serialize)]
pub struct Head {
    pub entry_id: String,
    /// Used by the editor to protect notes that have not yet saved.
    pub locking_ids: Vec<String>,
    pub direction: Direction,
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub action: ActionKind,
    pub secondary_assignment_id: Option<String>,
    pub expected_secondary_assignment_revision: Option<i64>,
    pub summary: Option<Summary>,
}
#[derive(Clone, Default, Serialize)]
pub struct HistoryState {
    pub undo: Option<Head>,
    pub redo: Option<Head>,
    pub step_ids: Vec<String>,
    pub undo_count: usize,
    pub redo_count: usize,
    pub unavailable: bool,
}
impl History {
    fn entry(&self, direction: Direction) -> Option<&Entry> {
        let index = match direction {
            Direction::Undo => self.cursor.checked_sub(1)?,
            Direction::Redo => self.cursor,
        };
        self.entries.get(index)
    }
    fn track(&mut self, row: &Assignment) {
        Arc::make_mut(&mut self.rows).insert(
            row.id.clone(),
            Baseline {
                revision: row.revision,
                state: row.editable.clone(),
            },
        );
    }
    /// Add the newest step, in place of any that were undone.
    fn push(&mut self, schedule: &Schedule, entry: Entry) {
        self.base_id
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
        let dropped_redo = self.cursor < self.entries.len();
        self.entries.truncate(self.cursor);
        self.entries.push(entry);
        let dropped_oldest = self.entries.len() > HISTORY_LIMIT;
        if dropped_oldest {
            self.base_id = Some(self.entries.remove(0).id);
        }
        // A straight append can only add tracked rows.
        if dropped_redo || dropped_oldest {
            self.forget_unused_rows();
        }
        self.cursor = self.entries.len();
        self.schedule_revision = schedule.revision;
    }
    fn forget_unused_rows(&mut self) {
        let used: BTreeSet<_> = self
            .entries
            .iter()
            .flat_map(Entry::changes)
            .map(|change| &change.assignment_id)
            .collect();
        Arc::make_mut(&mut self.rows).retain(|id, _| used.contains(id));
    }
    /// Leave out these employees, who are gone for good. A rebuild keeps their
    /// shifts open. Any other step that would put one of them back is dropped,
    /// with the steps that can only be reached through it.
    fn do_without(&mut self, employees: &BTreeSet<String>) {
        let (done, undone) = self.entries.split_at_mut(self.cursor);
        let mut opened = BTreeSet::new();
        let first = done
            .iter_mut()
            .rposition(|e| !e.do_without(Direction::Undo, employees, &mut opened))
            .map_or(0, |i| i + 1);
        opened.clear();
        let redos = undone
            .iter_mut()
            .position(|e| !e.do_without(Direction::Redo, employees, &mut opened))
            .unwrap_or(undone.len());
        self.entries.truncate(self.cursor + redos);
        if first > 0 {
            self.base_id = Some(self.entries[first - 1].id.clone());
            self.entries.drain(..first);
        }
        self.cursor -= first;
        self.forget_unused_rows();
    }
    // Replay needs the same tracked rows as the displayed head, but does
    // not need to collect the IDs of every shift it would lock.
    fn tracked_entry(&self, direction: Direction) -> Option<(&Entry, i64, Option<i64>)> {
        let entry = self.entry(direction)?;
        let primary = self.rows.get(&entry.primary.assignment_id)?.revision;
        let secondary = if let Some(change) = &entry.secondary {
            Some(self.rows.get(&change.assignment_id)?.revision)
        } else {
            None
        };
        Some((entry, primary, secondary))
    }
    fn head(&self, direction: Direction) -> Option<Head> {
        let (entry, expected_assignment_revision, expected_secondary_assignment_revision) =
            self.tracked_entry(direction)?;
        Some(Head {
            entry_id: entry.id.clone(),
            locking_ids: entry
                .changes()
                .filter(|change| {
                    let (from, to) = change.transition(direction);
                    !from.state().locked && to.state().locked
                })
                .map(|change| change.assignment_id.clone())
                .collect(),
            direction,
            assignment_id: entry.primary.assignment_id.clone(),
            expected_assignment_revision,
            expected_schedule_revision: self.schedule_revision,
            action: entry.kind,
            secondary_assignment_id: entry.secondary.as_ref().map(|c| c.assignment_id.clone()),
            expected_secondary_assignment_revision,
            summary: entry.summary.clone(),
        })
    }
    fn state(&self) -> HistoryState {
        HistoryState {
            undo: self.head(Direction::Undo),
            redo: self.head(Direction::Redo),
            step_ids: self
                .base_id
                .iter()
                .chain(self.entries.iter().map(|e| &e.id))
                .cloned()
                .collect(),
            undo_count: self.cursor,
            redo_count: self.entries.len() - self.cursor,
            unavailable: false,
        }
    }
}
pub struct EditorHistoryStore {
    data: Mutex<BTreeMap<String, History>>,
    disabled: AtomicBool,
}
static STORE: EditorHistoryStore = EditorHistoryStore {
    data: Mutex::new(BTreeMap::new()),
    disabled: AtomicBool::new(false),
};
pub(crate) fn unavailable_warning() -> AppError {
    AppError::new(
        ErrorCode::HistoryUnavailable,
        "The database change was saved. Undo and redo are unavailable; reload the schedule.",
    )
}
fn disabled() -> HistoryState {
    HistoryState {
        unavailable: true,
        ..HistoryState::default()
    }
}
impl EditorHistoryStore {
    // A poisoned mutex/panic makes the entire store unreachable without ever
    // turning an already committed write into an error response. No DB await here.
    fn maintain<R>(
        &self,
        operation: impl FnOnce(&mut BTreeMap<String, History>) -> R,
    ) -> Option<R> {
        if self.disabled.load(Ordering::SeqCst) {
            return None;
        }
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut data = self.data.lock().ok()?;
            Some(operation(&mut data))
        }));
        match outcome {
            Ok(Some(result)) => Some(result),
            _ => {
                self.disabled.store(true, Ordering::SeqCst);
                None
            }
        }
    }
}
pub(crate) fn invalidate_after_commit(schedule_id: &str) -> Option<AppError> {
    STORE
        .maintain(|data| {
            data.remove(schedule_id);
        })
        .is_none()
        .then(unavailable_warning)
}
pub(crate) fn state(schedule_id: &str) -> HistoryState {
    STORE
        .maintain(|data| {
            data.get(schedule_id)
                .map(History::state)
                .unwrap_or_default()
        })
        .unwrap_or_else(disabled)
}
/// `checked` contains unedited rows read in this transaction, with their
/// assignment data and retained links already verified.
pub(crate) async fn verify_live<'a>(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    checked: impl IntoIterator<Item = &'a Assignment>,
) -> AppResult<()> {
    read_live(tx, schedule, checked, None).await?;
    Ok(())
}

/// Verify every tracked row under the write coordinator. Keep only the rows
/// needed for the requested step so replay need not read them a second time.
/// A caller's outdated expectation never invalidates otherwise valid history.
async fn read_live<'a>(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    checked: impl IntoIterator<Item = &'a Assignment>,
    replay: Option<(Direction, &str)>,
) -> AppResult<Option<BTreeMap<String, Assignment>>> {
    let mut wanted = BTreeSet::new();
    let mut selected = BTreeMap::new();
    let saved = STORE
        .maintain(|data| {
            let history = data.get(&schedule.id)?;
            if let Some((direction, id)) = replay
                && let Some(step) = history.entry(direction)
                && step.id == id
            {
                wanted.extend(step.changes().map(|c| c.assignment_id.clone()));
            }
            let employees: BTreeSet<_> = history
                .entries
                .iter()
                .flat_map(Entry::changes)
                .flat_map(|change| [&change.before, &change.after])
                .filter_map(|side| side.state().assigned_employee_id.as_deref())
                .collect();
            Some((
                history.schedule_revision,
                Arc::clone(&history.rows),
                employees.into_iter().map(str::to_owned).collect::<Vec<_>>(),
            ))
        })
        .flatten();
    let Some((revision, rows, employees)) = saved else {
        return Ok(Some(selected));
    };
    // A group edit often covers every tracked assignment. Compare it here
    // and fetch only the rest, including all tracked rows during replay.
    let mut verified = BTreeSet::new();
    let mut current = revision == schedule.revision
        && checked.into_iter().all(|row| {
            rows.get(&row.id)
                .is_none_or(|baseline| !verified.insert(row.id.as_str()) || baseline.matches(row))
        });
    let mut count = verified.len();
    let pending = if current && count < rows.len() {
        Some(crate::schedule_sources::json_ids(
            rows.keys()
                .map(String::as_str)
                .filter(|id| !verified.contains(*id)),
        )?)
    } else {
        None
    };
    drop(verified);
    if let Some(ids) = pending {
        // Drive primary-key lookups from the bounded list of tracked IDs.
        // A missing row or retained link invalidates history. A failed query
        // must leave it intact so the caller can retry.
        let mut live = sqlx::query_as::<_, Assignment>(
            "SELECT a.* FROM json_each(?) ids CROSS JOIN schedule_assignments a
             WHERE a.id = ids.value AND a.schedule_id = ?
               AND EXISTS (SELECT 1 FROM coverage_templates WHERE id = a.coverage_template_id)
               AND (a.coverage_item_id IS NULL OR EXISTS (SELECT 1 FROM coverage_template_items WHERE id = a.coverage_item_id))
               AND EXISTS (SELECT 1 FROM shift_positions WHERE id = a.shift_position_id)
               AND EXISTS (SELECT 1 FROM shift_templates WHERE id = a.shift_template_id)
               AND (a.holiday_id IS NULL OR EXISTS (SELECT 1 FROM holidays WHERE id = a.holiday_id))
               AND (a.assigned_employee_id IS NULL OR EXISTS (SELECT 1 FROM employees WHERE id = a.assigned_employee_id))",
        )
        .bind(ids)
        .bind(&schedule.id)
        .fetch(&mut **tx);
        let mut matches = true;
        // Finish reading even after a mismatch so query errors still propagate.
        while let Some(row) = live.try_next().await? {
            count += 1;
            matches = matches
                && verify_assignment(&row, schedule).is_ok()
                && rows
                    .get(&row.id)
                    .is_some_and(|baseline| baseline.matches(&row));
            if let Some(id) = wanted.take(&row.id) {
                selected.insert(id, row);
            }
        }
        current = matches && count == rows.len();
    }
    // Let staff removals and subsequent writes update the map in place.
    drop(rows);
    if !current {
        invalidate_after_commit(&schedule.id);
        return Ok(None);
    }
    let gone = gone_employees(tx, employees.iter().map(String::as_str)).await?;
    do_without(&schedule.id, &gone);
    Ok(Some(selected))
}
/// The ones who were deleted or archived. Both are permanent, so no step can put
/// that person back. An inactive employee can be made active again, so their
/// steps stay as they are.
pub(crate) async fn gone_employees(
    tx: &mut Transaction<'_, Sqlite>,
    employees: impl Iterator<Item = &str>,
) -> AppResult<BTreeSet<String>> {
    let ids = crate::schedule_sources::json_ids(employees)?;
    if ids == "[]" {
        return Ok(BTreeSet::new());
    }
    Ok(sqlx::query_scalar(
        "SELECT ids.value FROM json_each(?) ids
         WHERE NOT EXISTS (SELECT 1 FROM employees WHERE id = ids.value AND archived_at IS NULL)",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect())
}
pub(crate) fn do_without(schedule_id: &str, gone: &BTreeSet<String>) {
    if gone.is_empty() {
        return;
    }
    STORE.maintain(|data| {
        if let Some(history) = data.get_mut(schedule_id) {
            history.do_without(gone);
        }
    });
}
pub(crate) fn stale_head() -> AppError {
    AppError::new(ErrorCode::HistoryStale, "Reload the current history head.")
}

pub(crate) async fn read_replay(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    direction: Direction,
    entry_id: &str,
) -> AppResult<(Entry, Vec<Assignment>)> {
    let Some(mut selected) = read_live(tx, schedule, [], Some((direction, entry_id))).await? else {
        return Err(AppError::new(
            ErrorCode::HistoryStale,
            "The saved schedule changed outside this history. Undo and redo were cleared.",
        ));
    };
    // Checking for removed staff can trim or amend the head. Only the
    // resulting entry can authorize replay, in its original shift order.
    let entry = STORE
        .maintain(|data| {
            let (entry, ..) = data.get(&schedule.id)?.tracked_entry(direction)?;
            (entry.id == entry_id).then(|| entry.clone())
        })
        .flatten();
    let entry = entry.ok_or_else(|| {
        if STORE.disabled.load(Ordering::SeqCst) {
            AppError::new(
                ErrorCode::HistoryUnavailable,
                "Undo and redo are unavailable. Reload the schedule.",
            )
        } else {
            AppError::new(
                ErrorCode::HistoryStale,
                "This step can no longer be undone or redone. Its employee may have been archived or deleted. Reload the schedule to refresh Undo and Redo.",
            )
        }
    })?;
    let rows = entry
        .changes()
        .map(|c| selected.remove(&c.assignment_id))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(stale_head)?;
    Ok((entry, rows))
}
fn slot(row: &Assignment) -> SummaryPart {
    SummaryPart::Slot {
        assignment_id: row.id.clone(),
    }
}
fn assignee(row: &Assignment) -> SummaryPart {
    // Verified shifts have all four fields together, or none when open.
    let AssignmentEditable {
        assigned_employee_id: Some(id),
        employee_display_name_snapshot: Some(display),
        employee_first_name_snapshot: Some(first),
        employee_last_name_snapshot: Some(last),
        ..
    } = &row.editable
    else {
        return SummaryPart::Text("Open shift".into());
    };
    SummaryPart::Employee {
        assigned_employee_id: id.clone(),
        employee_display_name_snapshot: display.clone(),
        employee_first_name_snapshot: first.clone(),
        employee_last_name_snapshot: last.clone(),
    }
}
fn single_summary(kind: ActionKind, after: &Assignment) -> Summary {
    use SummaryPart::Text;
    let verb = match kind {
        ActionKind::Assign | ActionKind::AssignPair => {
            return Summary::Parts(vec![
                Text("Assign ".into()),
                assignee(after),
                Text(" to ".into()),
                slot(after),
            ]);
        }
        ActionKind::Open => {
            return Summary::Parts(vec![
                Text("Mark ".into()),
                slot(after),
                Text(" open".into()),
            ]);
        }
        ActionKind::Note => "Update note on ",
        ActionKind::Lock => "Lock ",
        ActionKind::Unlock => "Unlock ",
        ActionKind::Swap => "Swap ",
        ActionKind::Rebuild => "Rebuild ",
    };
    Summary::Parts(vec![Text(verb.into()), slot(after)])
}
fn pair_summary(first: &Assignment, second: &Assignment) -> Summary {
    use SummaryPart::Text;
    Summary::Parts(vec![
        Text("Assign ".into()),
        assignee(first),
        Text(" to ".into()),
        slot(first),
        Text(" and ".into()),
        assignee(second),
        Text(" to ".into()),
        slot(second),
    ])
}
fn swap_summary(first: &Assignment, second: &Assignment) -> Summary {
    use SummaryPart::Text;
    Summary::Parts(vec![
        Text("Swap ".into()),
        slot(first),
        Text(" (".into()),
        assignee(first),
        Text(") with ".into()),
        slot(second),
        Text(" (".into()),
        assignee(second),
        Text(")".into()),
    ])
}
pub(crate) fn record_after_commit(
    schedule: &Schedule,
    before: &Assignment,
    after: &Assignment,
    kind: ActionKind,
    partner: Option<(&Assignment, &Assignment)>,
) {
    STORE.maintain(|data| {
        let history = data.entry(schedule.id.clone()).or_default();
        history.push(
            schedule,
            Entry {
                id: uuid::Uuid::new_v4().to_string(),
                kind,
                primary: Change::capture(before, after),
                secondary: partner.map(|(before, after)| Change::capture(before, after)),
                others: Vec::new(),
                summary: Some(match partner {
                    Some((_, other_after)) if matches!(kind, ActionKind::AssignPair) => {
                        pair_summary(after, other_after)
                    }
                    Some((other, _)) => swap_summary(before, other),
                    None => single_summary(kind, after),
                }),
            },
        );
        history.track(after);
        if let Some((_, other)) = partner {
            history.track(other);
        }
    });
}
/// One history entry for a group of shifts, in the same order on both sides.
pub(crate) fn record_group_after_commit(
    schedule: &Schedule,
    before: &[Assignment],
    after: &[Assignment],
    kind: ActionKind,
    summary: Option<String>,
) {
    let mut changes = before.iter().zip(after).map(|(b, a)| Change::capture(b, a));
    let Some(primary) = changes.next() else {
        return;
    };
    let others: Vec<_> = changes.collect();
    let summary = summary.map(Summary::Text).unwrap_or_else(|| match after {
        [only] => single_summary(kind, only),
        _ => {
            let verb = match kind {
                ActionKind::Lock => "Lock",
                ActionKind::Unlock => "Unlock",
                _ => "Rebuild",
            };
            Summary::Text(format!("{verb} {} shifts", after.len()))
        }
    });
    STORE.maintain(|data| {
        let history = data.entry(schedule.id.clone()).or_default();
        history.push(
            schedule,
            Entry {
                id: uuid::Uuid::new_v4().to_string(),
                kind,
                primary,
                secondary: None,
                others,
                summary: Some(summary),
            },
        );
        for row in after {
            history.track(row);
        }
    });
}
pub(crate) fn replay_after_commit<'a>(
    schedule: &Schedule,
    after: &Assignment,
    others: impl IntoIterator<Item = &'a Assignment>,
    direction: Direction,
    entry_id: &str,
) {
    STORE.maintain(|data| {
        let Some(history) = data.get_mut(&schedule.id) else {
            return;
        };
        if history
            .tracked_entry(direction)
            .is_none_or(|(entry, ..)| entry.id != entry_id)
        {
            data.remove(&schedule.id);
            return;
        }
        match direction {
            Direction::Undo => history.cursor -= 1,
            Direction::Redo => history.cursor += 1,
        }
        history.schedule_revision = schedule.revision;
        history.track(after);
        for other in others {
            history.track(other);
        }
    });
}
