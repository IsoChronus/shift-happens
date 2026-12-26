//! Explicit schedule actions; all eligibility authorization happens in the committing view.
use crate::{
    editor_analysis::{self, Analysis, CandidateStatus},
    editor_history::{self, Direction, HistoryState, stale_head},
    error::{AppError, AppResult, CommandResult, DIAGNOSTIC_LIMIT, ErrorCode},
    generation::{RestoredProblem, restored_problems},
    metadata::{MetadataClock, check_revision},
    schedule_assignments::{
        self, Assignment, AssignmentView, EditableAssignmentState, EditableTarget, EmployeeTarget,
        PairWriteContext,
    },
    schedule_write::SCHEDULE_WRITES,
    schedules::{self, Schedule},
    text::{optional_notes, stable_text_order_key, trimmed_required_text},
};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    Assign,
    Open,
    Note,
    Lock,
    Unlock,
    Swap,
    AssignPair,
    /// Everyone but the locked shifts, planned again in one step.
    Rebuild,
}
impl ActionKind {
    pub(crate) fn is_lock(self) -> bool {
        matches!(self, Self::Lock | Self::Unlock)
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum EditorAction {
    Assign { employee_id: String },
    Open,
    Note { notes: Option<String> },
    Lock,
    Unlock,
}
impl EditorAction {
    fn kind(&self) -> ActionKind {
        match self {
            Self::Assign { .. } => ActionKind::Assign,
            Self::Open => ActionKind::Open,
            Self::Note { .. } => ActionKind::Note,
            Self::Lock => ActionKind::Lock,
            Self::Unlock => ActionKind::Unlock,
        }
    }
    fn target(&self) -> AppResult<EditableTarget> {
        Ok(match self {
            Self::Assign { employee_id } => {
                require_employee_id(employee_id)?;
                EditableTarget::Employee(EmployeeTarget::Assign(employee_id.clone()))
            }
            Self::Open => EditableTarget::Employee(EmployeeTarget::Open),
            Self::Note { notes } => EditableTarget::Note(optional_notes(notes.as_deref())?),
            Self::Lock => EditableTarget::Lock(true),
            Self::Unlock => EditableTarget::Lock(false),
        })
    }
}
fn require_employee_id(employee_id: &str) -> AppResult<()> {
    if trimmed_required_text(employee_id)? != employee_id {
        return Err(AppError::new(
            ErrorCode::InvalidEmployee,
            "Choose an employee from the candidate list.",
        ));
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ActionRequest {
    pub call_off: Option<crate::availability_pto::CallOff>,
    pub schedule_id: String,
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub action: EditorAction,
    /// A selection locked or unlocked together with the primary shift.
    #[serde(default)]
    pub other_lock_revisions: BTreeMap<String, i64>,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SwapRequest {
    pub schedule_id: String,
    pub first_assignment_id: String,
    pub second_assignment_id: String,
    pub expected_first_assignment_revision: i64,
    pub expected_second_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairLeg {
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub employee_id: String,
}
/// Assigns two shifts as one change, such as a domino chain: one employee
/// takes `first` and another takes the shift the first one leaves.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PairRequest {
    pub call_off: Option<crate::availability_pto::CallOff>,
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
    pub first: PairLeg,
    pub second: PairLeg,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayRequest {
    pub schedule_id: String,
    pub assignment_id: String,
    pub entry_id: String,
    pub direction: Direction,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    #[serde(default)]
    pub secondary_assignment_id: Option<String>,
    #[serde(default)]
    pub expected_secondary_assignment_revision: Option<i64>,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CandidatesRequest {
    pub schedule_id: String,
    pub assignment_id: String,
    pub employee_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OpenCandidatesRequest {
    pub schedule_id: String,
    pub expected_revision: i64,
    pub assignment_ids: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SwapTargetsRequest {
    pub schedule_id: String,
    pub expected_revision: i64,
    pub assignment_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryRequest {
    pub schedule_id: String,
}
#[derive(Serialize)]
pub struct EditorSnapshot {
    pub schedule: Schedule,
    #[serde(flatten)]
    pub history: HistoryState,
}
#[derive(Serialize)]
pub struct Candidate {
    pub employee_id: String,
    pub display_name: String,
    pub details_deferred: bool,
    #[serde(flatten)]
    pub analysis: Analysis,
}
#[derive(Serialize)]
pub struct Candidates {
    pub schedule_id: String,
    pub assignment_id: String,
    pub assignment_revision: i64,
    pub schedule_revision: i64,
    pub setting_revisions: BTreeMap<String, i64>,
    pub candidates: Vec<Candidate>,
    pub open: Analysis,
}
#[derive(Serialize)]
pub struct EditorOutcome<A = Assignment> {
    pub schedule: Schedule,
    pub assignment: A,
    pub secondary_assignment: Option<Assignment>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    other_locks: Vec<LockUpdate>,
    pub history: HistoryState,
    pub analysis: Analysis,
    pub action: Option<EditorAction>,
    pub replay: Option<ReplayContext>,
}
// A lock never changes who works the shift, its notes or the shift definition.
// Return only the fields the board needs to update for the rest of the group.
#[derive(Serialize)]
struct LockUpdate {
    id: String,
    locked: bool,
    manually_edited: bool,
    revision: i64,
    updated_at: String,
}

#[derive(Serialize)]
pub struct ReplayContext {
    pub entry_id: String,
    pub direction: Direction,
    pub target_employee_id: Option<String>,
    pub target_open: bool,
    pub expected_assignment_revision: i64,
    pub expected_schedule_revision: i64,
    pub secondary_assignment_id: Option<String>,
    pub expected_secondary_assignment_revision: Option<i64>,
    /// Only a step through a rebuild sets this.
    pub rebuild: Option<RebuildReplay>,
}
#[derive(Serialize)]
pub struct RebuildReplay {
    /// The other shifts put back, as saved.
    pub other_assignments: Vec<Assignment>,
    /// How many shifts are open because their person is archived or deleted.
    pub left_open_count: usize,
    pub problems: Vec<RestoredProblem>,
}
pub(crate) fn acknowledgement(ids: Option<Vec<String>>, limit: usize) -> AppResult<Vec<String>> {
    let mut ids = ids.unwrap_or_default();
    if ids.len() > limit
        || ids
            .iter()
            .any(|id| id.len() > crate::error::DIAGNOSTIC_SOURCE_ID_BYTES)
    {
        return Err(AppError::new(
            ErrorCode::InvalidAcknowledgement,
            "Supply the exact current warning IDs.",
        ));
    }
    ids.sort_unstable();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(AppError::new(
            ErrorCode::InvalidAcknowledgement,
            "Duplicate warning acknowledgements are invalid.",
        ));
    }
    Ok(ids)
}
fn confirmed(analysis: &Analysis, supplied: &[String]) -> AppResult<bool> {
    if matches!(analysis.status, CandidateStatus::Blocked) {
        return Err(blocked(analysis));
    }
    let mut required: Vec<_> = analysis
        .warnings
        .iter()
        .map(|w| w.warning_id.as_str())
        .collect();
    required.sort_unstable();
    Ok(required == supplied)
}
fn response(outcome: EditorOutcome, changed: bool) -> CommandResult<EditorOutcome> {
    if changed {
        let warnings = if outcome.history.unavailable {
            vec![editor_history::unavailable_warning()]
        } else {
            Vec::new()
        };
        CommandResult::Success {
            data: outcome,
            warnings,
        }
    } else {
        CommandResult::NoChange { data: outcome }
    }
}
fn blocked(analysis: &Analysis) -> AppError {
    let mut error = AppError::new(
        ErrorCode::EmployeeIneligible,
        "This assignment change is blocked.",
    );
    error.context.dependency_ids = Some(
        analysis
            .blockers
            .iter()
            .take(crate::error::DIAGNOSTIC_SOURCE_ID_LIMIT)
            .map(|f| f.code.clone())
            .collect(),
    );
    error.context.dependency_count = Some(analysis.blockers.len() as i64);
    error.context.diagnostics = serde_json::to_value(analysis).ok();
    error
}
pub async fn candidates(pool: &SqlitePool, request: CandidatesRequest) -> AppResult<Candidates> {
    let mut tx = pool.begin().await?;
    let schedule = schedules::read_schedule(&mut tx, &request.schedule_id).await?;
    schedules::require_draft(&schedule)?;
    schedule_assignments::exact_text(&request.assignment_id)?;
    let sources = editor_analysis::load_change(&mut tx, &schedule, &request.assignment_id, None)
        .await
        .map_err(editor_analysis::editor_error)?;
    // rollback consumes the pooled transaction and releases its connection. The
    // pure candidate loop and interval expansion own data only, on a blocking worker.
    tx.rollback().await?;
    analyze_candidates(move || {
        let revision = sources.target_revision()?;
        let employee = request.employee_id.as_deref();
        let replacement = match employee {
            Some(id) => sources.build_change(&schedule, Some(id), None)?,
            None => sources.build(&schedule)?,
        };
        candidate_list(
            &replacement,
            &schedule,
            request.assignment_id,
            revision,
            employee,
        )
    })
    .await
}

pub async fn open_candidates(
    pool: &SqlitePool,
    request: OpenCandidatesRequest,
) -> AppResult<Vec<Candidates>> {
    let count = request.assignment_ids.len();
    // Bound even an empty roster. map_openings also caps the number of
    // shift/employee pairs once the active staff are known.
    if !(1..=DIAGNOSTIC_LIMIT).contains(&count) {
        return Err(AppError::new(
            ErrorCode::InvalidAssignment,
            "Choose between 1 and 1,000 open shifts.",
        ));
    }
    let mut tx = pool.begin().await?;
    let schedule = read_draft(&mut tx, &request.schedule_id, request.expected_revision).await?;
    let ids = request.assignment_ids.into_iter().collect();
    let sources = editor_analysis::load_selected(&mut tx, &schedule, &ids)
        .await
        .map_err(editor_analysis::editor_error)?;
    tx.rollback().await?;
    analyze_candidates(move || {
        sources.map_openings(&schedule, count, |review, id, revision| {
            candidate_list(review, &schedule, id, revision, None)
        })
    })
    .await
}

/// The selected shift's candidate list already checks who may take it.
/// For its current holder, check the other direction once across the roster.
pub async fn swap_target_blockers(
    pool: &SqlitePool,
    request: SwapTargetsRequest,
) -> AppResult<BTreeMap<String, String>> {
    let mut tx = pool.begin().await?;
    let schedule = read_draft(&mut tx, &request.schedule_id, request.expected_revision).await?;
    let sources = editor_analysis::load_roster(&mut tx, &schedule)
        .await
        .map_err(editor_analysis::editor_error)?;
    tx.rollback().await?;
    analyze_candidates(move || {
        sources
            .build(&schedule)?
            .swap_target_blockers(&request.assignment_id)
    })
    .await
}

async fn analyze_candidates<T: Send + 'static>(
    analyze: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(analyze)
        .await
        .map_err(|_| {
            AppError::new(
                ErrorCode::ConfigurationInvalid,
                "Candidate analysis could not complete.",
            )
        })?
        .map_err(editor_analysis::editor_error)
}

fn candidate_list(
    replacement: &editor_analysis::Replacement,
    schedule: &Schedule,
    assignment_id: String,
    assignment_revision: i64,
    employee_id: Option<&str>,
) -> AppResult<Candidates> {
    let mut candidates = Vec::new();
    let open = replacement.evaluate(None, "replace_assignment", None)?;
    let mut details_left = DIAGNOSTIC_LIMIT - open.blockers.len() - open.warnings.len();
    for e in replacement
        .rules
        .employees
        .iter()
        .filter(|e| employee_id.is_none_or(|id| id == e.id))
    {
        let mut analysis = replacement.evaluate(Some(&e.id), "replace_assignment", Some(&open))?;
        // A common rule can apply to hundreds of people. Keep every decision,
        // code and warning ID, but defer bulky evidence for whole candidates
        // once the list budget is spent. A single-person read gets all details.
        let count = analysis.blockers.len() + analysis.warnings.len();
        let details_deferred = employee_id.is_none() && count > details_left;
        if details_deferred {
            for finding in analysis.blockers.iter_mut().chain(&mut analysis.warnings) {
                finding.context = serde_json::json!({});
                finding.omitted_source_id_count += finding.source_ids.len();
                finding.source_ids = Vec::new();
            }
        } else {
            details_left = details_left.saturating_sub(count);
        }
        candidates.push(Candidate {
            employee_id: e.id.clone(),
            display_name: e.data.display_name.clone(),
            details_deferred,
            analysis,
        });
    }
    // Stable sort preserves the query's ID order for identical names.
    candidates.sort_by_cached_key(|c| stable_text_order_key(&c.display_name));
    Ok(Candidates {
        schedule_id: schedule.id.clone(),
        assignment_id,
        assignment_revision,
        schedule_revision: schedule.revision,
        setting_revisions: replacement.settings_revisions.clone(),
        candidates,
        open,
    })
}
pub async fn history(pool: &SqlitePool, request: HistoryRequest) -> AppResult<EditorSnapshot> {
    let _guard = SCHEDULE_WRITES.lock().await;
    let mut tx = pool.begin().await?;
    let schedule = schedules::read_schedule(&mut tx, &request.schedule_id).await?;
    editor_history::verify_live(&mut tx, &schedule, []).await?;
    let history = editor_history::state(&schedule.id);
    tx.rollback().await?;
    Ok(EditorSnapshot { schedule, history })
}
// Single and paired writes must evaluate the same targets when replayed.
// An absent partner is distinct from a second shift being made open.
async fn analyze_change(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    first: &Assignment,
    target: Option<&str>,
    partner: Option<(&Assignment, Option<&str>)>,
    operation: String,
) -> AppResult<Analysis> {
    let sources = editor_analysis::load_change(
        tx,
        schedule,
        &first.id,
        partner.map(|(row, _)| row.id.as_str()),
    )
    .await?;
    analyze_loaded_change(
        sources,
        schedule,
        target,
        partner.map(|(_, employee)| employee),
        operation,
    )
    .await
}

async fn analyze_loaded_change(
    sources: editor_analysis::Sources,
    schedule: &Schedule,
    target: Option<&str>,
    partner: Option<Option<&str>>,
    operation: String,
) -> AppResult<Analysis> {
    let schedule = schedule.clone();
    let target = target.map(str::to_owned);
    let partner = partner.map(|employee| employee.map(str::to_owned));
    tauri::async_runtime::spawn_blocking(move || {
        let replacement = sources.build_change(
            &schedule,
            target.as_deref(),
            partner.as_ref().and_then(Option::as_deref),
        )?;
        let undo_blocker = replacement.undo_blocker()?;
        let mut analysis = if let Some(second_target) = partner {
            replacement.evaluate_pair_targets(
                target.as_deref(),
                second_target.as_deref(),
                &operation,
            )?
        } else {
            replacement.evaluate(target.as_deref(), &operation, None)?
        };
        analysis.undo_blocker = undo_blocker;
        Ok(analysis)
    })
    .await
    .map_err(|_| {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Assignment analysis could not complete.",
        )
    })?
}

// The caller holds SCHEDULE_WRITES until this returns. The guarded write
// has advanced the verified schedule's revision and timestamp in place.
// Only advance history after a durable commit.
// `before` holds the rows as they were. The next step back restores the people
// on them, and is not offered for someone who has since been archived.
async fn finish_write(
    mut tx: Transaction<'_, Sqlite>,
    mut outcome: EditorOutcome,
    changed: bool,
    before: &[&Assignment],
    record: impl FnOnce(&EditorOutcome),
) -> AppResult<CommandResult<EditorOutcome>> {
    if changed {
        let replaced = before
            .iter()
            .filter_map(|row| row.editable.assigned_employee_id.as_deref());
        let gone = editor_history::gone_employees(&mut tx, replaced).await?;
        tx.commit().await?;
        record(&outcome);
        editor_history::do_without(&outcome.schedule.id, &gone);
    } else {
        tx.rollback().await?;
    }
    outcome.history = editor_history::state(&outcome.schedule.id);
    Ok(response(outcome, changed))
}

pub(crate) async fn read_draft(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    expected_revision: i64,
) -> AppResult<Schedule> {
    let schedule = schedules::read_schedule(tx, id).await?;
    check_revision(&schedule.id, schedule.revision, expected_revision)?;
    schedules::require_draft(&schedule)?;
    Ok(schedule)
}

/// A single lock selection has one schedule revision and one undo step, even
/// if the number of shifts exceeds the number of entries history retains.
async fn save_locks(
    mut tx: Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    mut schedule: Schedule,
    before: &[Assignment],
    after: &mut [Assignment],
    replay: Option<ReplayContext>,
) -> AppResult<CommandResult<EditorOutcome>> {
    schedule_assignments::write_locks(&mut tx, clock, &mut schedule, after).await?;
    let (first, others) = after.split_first().ok_or_else(stale_head)?;
    let action = if first.editable.locked {
        EditorAction::Lock
    } else {
        EditorAction::Unlock
    };
    let kind = action.kind();
    let outcome = EditorOutcome {
        schedule,
        assignment: first.clone(),
        secondary_assignment: None,
        other_locks: others
            .iter()
            .map(|row| LockUpdate {
                id: row.id.clone(),
                locked: row.editable.locked,
                manually_edited: row.editable.manually_edited,
                revision: row.revision,
                updated_at: row.updated_at.clone(),
            })
            .collect(),
        history: HistoryState::default(),
        analysis: Analysis::default(),
        action: replay.is_none().then_some(action),
        replay,
    };
    // No person is replaced by a lock or unlock.
    finish_write(tx, outcome, true, &[], |outcome| {
        if let Some(replay) = &outcome.replay {
            editor_history::replay_after_commit(
                &outcome.schedule,
                first,
                others,
                replay.direction,
                &replay.entry_id,
            );
        } else {
            editor_history::record_group_after_commit(&outcome.schedule, before, after, kind, None);
        }
    })
    .await
}

pub async fn edit(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: ActionRequest,
) -> CommandResult<EditorOutcome> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: ActionRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let others = &request.other_lock_revisions;
        if !others.is_empty() {
            let limit = crate::generation_snapshot::ASSIGNMENT_LIMIT;
            if others.len() >= limit {
                return Err(crate::local_values::input_limit_error(
                    "assignments",
                    limit,
                    others.len() + 1,
                ));
            }
            if !request.action.kind().is_lock()
                || !ids.is_empty()
                || request.call_off.is_some()
                || others.contains_key(&request.assignment_id)
            {
                return Err(AppError::new(
                    ErrorCode::InvalidAssignment,
                    "Select each shift once for a lock or unlock.",
                ));
            }
        }
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        if !others.is_empty() {
            let selected: Vec<_> = std::iter::once(request.assignment_id.as_str())
                .chain(others.keys().map(String::as_str))
                .collect();
            let before =
                schedule_assignments::read_assignments(&mut tx, &schedule, &selected).await?;
            let revisions = std::iter::once(request.expected_assignment_revision)
                .chain(others.values().copied());
            let mut after = Vec::with_capacity(before.len());
            for (row, revision) in before.iter().zip(revisions) {
                check_revision(&row.id, row.revision, revision)?;
                let edited = row.edited(&mut tx, request.action.target()?).await?;
                if edited.editable.locked == row.editable.locked {
                    return Err(AppError::new(
                        ErrorCode::InvalidAssignment,
                        "Select only shifts that need this lock change.",
                    ));
                }
                after.push(edited);
            }
            schedule_assignments::verify_retained_links(&mut tx, &before).await?;
            editor_history::verify_live(&mut tx, &schedule, &before).await?;
            return save_locks(tx, clock, schedule, &before, &mut after, None).await;
        }
        let row = schedule_assignments::read_assignment(&mut tx, &schedule, &request.assignment_id)
            .await?;
        check_revision(&row.id, row.revision, request.expected_assignment_revision)?;
        editor_history::verify_live(&mut tx, &schedule, [&row]).await?;
        let target = request.action.target()?;
        if !target.changes(&row.editable)? {
            tx.rollback().await?;
            return Ok(response(
                EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: row,
                    secondary_assignment: None,
                    other_locks: Vec::new(),
                    analysis: Analysis::default(),
                    action: Some(request.action),
                    replay: None,
                },
                false,
            ));
        }
        let analysis = if let EditableTarget::Employee(employee) = &target {
            if let Some(absence) = request.call_off {
                absence.record(&mut tx, clock, &row).await?;
            }
            let replacement = match employee {
                EmployeeTarget::Assign(id) => Some(id.as_str()),
                EmployeeTarget::Open => None,
            };
            analyze_change(
                &mut tx,
                &schedule,
                &row,
                replacement,
                None,
                "replace_assignment".into(),
            )
            .await?
        } else {
            Analysis::default()
        };
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: row,
                    secondary_assignment: None,
                    other_locks: Vec::new(),
                    analysis,
                    action: Some(request.action),
                    replay: None,
                },
            });
        }
        let mut after = row.edited(&mut tx, target).await?;
        let kind = request.action.kind();
        let rows = std::slice::from_mut(&mut after);
        if kind.is_lock() {
            return save_locks(tx, clock, schedule, std::slice::from_ref(&row), rows, None).await;
        }
        schedule_assignments::write_rows(&mut tx, clock, &mut schedule, rows).await?;
        let outcome = EditorOutcome {
            schedule,
            assignment: after,
            secondary_assignment: None,
            other_locks: Vec::new(),
            history: HistoryState::default(),
            analysis,
            action: Some(request.action),
            replay: None,
        };
        finish_write(tx, outcome, true, &[&row], |outcome| {
            editor_history::record_after_commit(
                &outcome.schedule,
                &row,
                &outcome.assignment,
                kind,
                None,
            )
        })
        .await
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
pub async fn swap(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SwapRequest,
) -> CommandResult<EditorOutcome> {
    let ctx = PairWriteContext {
        schedule_id: &request.schedule_id,
        expected_schedule_revision: request.expected_schedule_revision,
        first_assignment_id: &request.first_assignment_id,
        second_assignment_id: &request.second_assignment_id,
        expected_first_revision: request.expected_first_assignment_revision,
        expected_second_revision: request.expected_second_assignment_revision,
    };
    edit_two(
        pool,
        clock,
        ctx,
        PairChange::Swap,
        request.acknowledged_warning_ids,
    )
    .await
}

pub async fn edit_pair(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: PairRequest,
) -> CommandResult<EditorOutcome> {
    let ctx = PairWriteContext {
        schedule_id: &request.schedule_id,
        expected_schedule_revision: request.expected_schedule_revision,
        first_assignment_id: &request.first.assignment_id,
        second_assignment_id: &request.second.assignment_id,
        expected_first_revision: request.first.expected_assignment_revision,
        expected_second_revision: request.second.expected_assignment_revision,
    };
    let change = PairChange::Assign {
        first: &request.first.employee_id,
        second: &request.second.employee_id,
        call_off: request.call_off,
    };
    edit_two(pool, clock, ctx, change, request.acknowledged_warning_ids).await
}

enum PairChange<'a> {
    Swap,
    Assign {
        first: &'a str,
        second: &'a str,
        call_off: Option<crate::availability_pto::CallOff>,
    },
}

/// Both changes are authorized and written against the same two rows in
/// one immediate transaction. A warning rolls back any call-off approval too.
async fn edit_two(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    ctx: PairWriteContext<'_>,
    change: PairChange<'_>,
    acknowledged: Option<Vec<String>>,
) -> CommandResult<EditorOutcome> {
    let apply = async {
        if ctx.first_assignment_id == ctx.second_assignment_id {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "Choose two different shifts.",
            ));
        }
        if let PairChange::Assign { first, second, .. } = &change {
            require_employee_id(first)?;
            require_employee_id(second)?;
            // Each leg is evaluated with both outgoing shifts vacated.
            if first == second {
                return Err(AppError::new(
                    ErrorCode::InvalidAssignment,
                    "Choose a different employee for each shift.",
                ));
            }
        }
        let ids = acknowledgement(acknowledged, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let (mut schedule, first, second) =
            schedule_assignments::editable_pair(&mut tx, ctx).await?;
        editor_history::verify_live(&mut tx, &schedule, [&first, &second]).await?;
        let old_first = first.editable.assigned_employee_id.as_deref();
        let old_second = second.editable.assigned_employee_id.as_deref();
        let (left, right, kind, operation, call_off) = match change {
            PairChange::Swap => (
                old_second,
                old_first,
                ActionKind::Swap,
                "swap_assignments",
                None,
            ),
            PairChange::Assign {
                first,
                second,
                call_off,
            } => (
                Some(first),
                Some(second),
                ActionKind::AssignPair,
                "assign_pair",
                call_off,
            ),
        };
        match (left == old_first, right == old_second) {
            (true, true) => {
                tx.rollback().await?;
                return Ok(response(
                    EditorOutcome {
                        history: editor_history::state(&schedule.id),
                        schedule,
                        assignment: first,
                        secondary_assignment: Some(second),
                        other_locks: Vec::new(),
                        analysis: Analysis::default(),
                        action: None,
                        replay: None,
                    },
                    false,
                ));
            }
            (true, false) | (false, true) => {
                return Err(AppError::new(
                    ErrorCode::InvalidAssignment,
                    "One of these shifts already has that employee. Assign the other shift on its own.",
                ));
            }
            (false, false) => {}
        }
        if first.editable.locked || second.editable.locked {
            return Err(AppError::new(
                ErrorCode::AssignmentLocked,
                "Unlock both assignments before changing them.",
            ));
        }
        if let Some(absence) = call_off {
            absence.record(&mut tx, clock, &first).await?;
        }
        let analysis = analyze_change(
            &mut tx,
            &schedule,
            &first,
            left,
            Some((&second, right)),
            operation.into(),
        )
        .await?;
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: first,
                    secondary_assignment: Some(second),
                    other_locks: Vec::new(),
                    analysis,
                    action: None,
                    replay: None,
                },
            });
        }
        let target = |id: Option<&str>| {
            EditableTarget::Employee(id.map_or(EmployeeTarget::Open, |id| {
                EmployeeTarget::Assign(id.to_owned())
            }))
        };
        let mut after = [
            first.edited(&mut tx, target(left)).await?,
            second.edited(&mut tx, target(right)).await?,
        ];
        schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut after).await?;
        let [assignment, partner] = after;
        let outcome = EditorOutcome {
            schedule,
            assignment,
            secondary_assignment: Some(partner),
            other_locks: Vec::new(),
            history: HistoryState::default(),
            analysis,
            action: None,
            replay: None,
        };
        finish_write(tx, outcome, true, &[&first, &second], |outcome| {
            editor_history::record_after_commit(
                &outcome.schedule,
                &first,
                &outcome.assignment,
                kind,
                outcome
                    .secondary_assignment
                    .as_ref()
                    .map(|after| (&second, after)),
            )
        })
        .await
    };
    match apply.await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
fn replay_target(
    row: Assignment,
    change: &editor_history::Change,
    direction: Direction,
    expected_revision: i64,
) -> AppResult<(Assignment, &EditableAssignmentState)> {
    check_revision(&row.id, row.revision, expected_revision)?;
    let (expected, target) = change.transition(direction);
    if &row.editable != expected.state() {
        editor_history::invalidate_after_commit(&row.schedule_id);
        return Err(AppError::new(
            ErrorCode::HistoryStale,
            "The current editable state differs from this history. Undo and redo were cleared.",
        ));
    }
    Ok((row, target))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SnapshotRequest {
    schedule_id: String,
    expected_schedule_revision: i64,
    assignments: BTreeMap<String, Option<String>>,
}

#[derive(Serialize)]
pub struct SnapshotResult {
    pub applied: usize,
    pub skipped: usize,
    pub history: HistoryState,
}

/// Restore the reviewed differences as one durable edit. The schedule
/// revision protects the entire set, including locks confirmed in the UI.
pub async fn restore_snapshot(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SnapshotRequest,
) -> CommandResult<SnapshotResult> {
    match apply_snapshot(pool, clock, request).await {
        Ok(data) if data.applied == 0 => CommandResult::NoChange { data },
        result => result.into(),
    }
}

async fn apply_snapshot(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SnapshotRequest,
) -> AppResult<SnapshotResult> {
    let total = request.assignments.len();
    let limit = crate::generation_snapshot::ASSIGNMENT_LIMIT;
    if total > limit {
        return Err(crate::local_values::input_limit_error(
            "assignments",
            limit,
            total,
        ));
    }
    let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
    let mut schedule = read_draft(
        &mut tx,
        &request.schedule_id,
        request.expected_schedule_revision,
    )
    .await?;
    editor_history::verify_live(&mut tx, &schedule, []).await?;
    let sources = editor_analysis::load_roster(&mut tx, &schedule).await?;
    let read = schedule.clone();
    let changes = tauri::async_runtime::spawn_blocking(move || {
        sources.plan_snapshot(&read, request.assignments)
    })
    .await
    .map_err(|_| {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "Snapshot analysis could not complete.",
        )
    })??;
    let applied = changes.len();
    if applied == 0 {
        tx.rollback().await?;
    } else {
        let mut before = Vec::with_capacity(applied);
        let mut after = Vec::with_capacity(applied);
        for (original, employee) in changes {
            let mut row = original.clone();
            row.editable.set_employee(employee);
            row.editable.locked = false;
            row.editable.manually_edited = true;
            row.editable.assignment_source = schedule_assignments::AssignmentSource::Manual;
            before.push(original);
            after.push(row);
        }
        schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut after).await?;
        let replaced = before
            .iter()
            .filter_map(|row| row.editable.assigned_employee_id.as_deref());
        let gone = editor_history::gone_employees(&mut tx, replaced).await?;
        tx.commit().await?;
        editor_history::record_group_after_commit(
            &schedule,
            &before,
            &after,
            ActionKind::Rebuild,
            Some("Restore draft snapshot".into()),
        );
        editor_history::do_without(&schedule.id, &gone);
    }
    Ok(SnapshotResult {
        applied,
        skipped: total - applied,
        history: editor_history::state(&schedule.id),
    })
}

/// Step through a group of locks or a rebuild. A rebuild restores the saved state,
/// except for people who are gone, whose shifts stay open. It asks nothing and
/// reports the shifts that break a rule by now.
async fn replay_group(
    mut tx: Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    mut schedule: Schedule,
    entry: &editor_history::Entry,
    before: Vec<Assignment>,
    direction: Direction,
    expected_assignment_revision: i64,
) -> AppResult<CommandResult<EditorOutcome>> {
    let first = before.first().ok_or_else(stale_head)?;
    check_revision(&first.id, first.revision, expected_assignment_revision)?;
    // A snapshot can restore a lock on Undo. Redo may release that exact
    // captured lock, but never one applied outside this history.
    for (row, change) in before.iter().zip(entry.changes()) {
        let (expected, _) = change.transition(direction);
        if &row.editable != expected.state() {
            return Err(stale_head());
        }
    }
    let mut after = Vec::with_capacity(before.len());
    let mut left_open_count = 0;
    for (row, change) in before.iter().zip(entry.changes()) {
        let (_, target) = change.transition(direction);
        if entry.kind.is_lock() {
            after.push(row.replayed(target, true)?);
        } else {
            let mut restored = row.clone();
            restored.restore(target)?;
            left_open_count += usize::from(target.left_open);
            after.push(restored);
        }
    }
    let mut context = ReplayContext {
        entry_id: entry.id.clone(),
        direction,
        target_employee_id: after[0].editable.assigned_employee_id.clone(),
        target_open: after[0].editable.open_shift,
        expected_assignment_revision: first.revision,
        expected_schedule_revision: schedule.revision,
        secondary_assignment_id: None,
        expected_secondary_assignment_revision: None,
        rebuild: None,
    };
    if entry.kind.is_lock() {
        return save_locks(tx, clock, schedule, &before, &mut after, Some(context)).await;
    }
    schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut after).await?;
    let problems = restored_problems(&mut tx, &schedule, &after).await?;
    context.rebuild = Some(RebuildReplay {
        left_open_count,
        problems,
        other_assignments: after.split_off(1),
    });
    let outcome = EditorOutcome {
        schedule,
        assignment: after.remove(0),
        secondary_assignment: None,
        other_locks: Vec::new(),
        history: HistoryState::default(),
        analysis: Analysis::default(),
        action: None,
        replay: Some(context),
    };
    let before: Vec<_> = before.iter().collect();
    finish_write(tx, outcome, true, &before, |outcome| {
        editor_history::replay_after_commit(
            &outcome.schedule,
            &outcome.assignment,
            outcome
                .replay
                .iter()
                .filter_map(|r| r.rebuild.as_ref())
                .flat_map(|r| &r.other_assignments),
            direction,
            &entry.id,
        )
    })
    .await
}

pub async fn replay(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: ReplayRequest,
) -> CommandResult<EditorOutcome> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: ReplayRequest,
    ) -> AppResult<CommandResult<EditorOutcome>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = schedules::read_schedule(&mut tx, &request.schedule_id).await?;
        schedules::require_draft(&schedule)?;
        let (entry, before) =
            editor_history::read_replay(&mut tx, &schedule, request.direction, &request.entry_id)
                .await?;
        check_revision(
            &schedule.id,
            schedule.revision,
            request.expected_schedule_revision,
        )?;
        if entry.primary.assignment_id != request.assignment_id
            || entry.secondary.as_ref().map(|s| &s.assignment_id)
                != request.secondary_assignment_id.as_ref()
            || entry.secondary.is_some() != request.expected_secondary_assignment_revision.is_some()
        {
            return Err(stale_head());
        }
        if matches!(entry.kind, ActionKind::Rebuild) || !entry.others.is_empty() {
            return replay_group(
                tx,
                clock,
                schedule,
                &entry,
                before,
                request.direction,
                request.expected_assignment_revision,
            )
            .await;
        }
        let mut before = before.into_iter();
        let (row, target) = replay_target(
            before.next().ok_or_else(stale_head)?,
            &entry.primary,
            request.direction,
            request.expected_assignment_revision,
        )?;
        let partner = if let Some(change) = &entry.secondary {
            let second = replay_target(
                before.next().ok_or_else(stale_head)?,
                change,
                request.direction,
                request
                    .expected_secondary_assignment_revision
                    .ok_or_else(stale_head)?,
            )?;
            if row.editable.locked || second.0.editable.locked {
                return Err(AppError::new(
                    ErrorCode::AssignmentLocked,
                    "Unlock both assignments before replaying this change.",
                ));
            }
            Some(second)
        } else {
            if row.editable.locked && !entry.kind.is_lock() {
                return Err(AppError::new(
                    ErrorCode::AssignmentLocked,
                    "Unlock this assignment before replaying this action.",
                ));
            }
            None
        };
        let context = ReplayContext {
            entry_id: entry.id.clone(),
            direction: request.direction,
            target_employee_id: target.state().assigned_employee_id.clone(),
            target_open: target.state().open_shift,
            expected_assignment_revision: row.revision,
            expected_schedule_revision: schedule.revision,
            secondary_assignment_id: partner.as_ref().map(|(row, _)| row.id.clone()),
            expected_secondary_assignment_revision: partner.as_ref().map(|(row, _)| row.revision),
            rebuild: None,
        };
        let changes_employee = row.editable.assigned_employee_id != context.target_employee_id
            || row.editable.open_shift != context.target_open;
        let analysis = if partner.is_some() || changes_employee {
            analyze_change(
                &mut tx,
                &schedule,
                &row,
                context.target_employee_id.as_deref(),
                partner
                    .as_ref()
                    .map(|(other, state)| (other, state.state().assigned_employee_id.as_deref())),
                format!("replay:{}:{}", entry.id, request.direction.as_str()),
            )
            .await?
        } else {
            Analysis::default()
        };
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment: row,
                    secondary_assignment: partner.map(|(other, _)| other),
                    other_locks: Vec::new(),
                    analysis,
                    action: None,
                    replay: Some(context),
                },
            });
        }
        let mut after = row.replayed(target, entry.kind.is_lock())?;
        let mut changed = after.editable != row.editable;
        let secondary_assignment = if let Some((other, other_target)) = &partner {
            let second = other.replayed(other_target, false)?;
            changed |= second.editable != other.editable;
            let mut pair = [after, second];
            if changed {
                schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut pair).await?;
            }
            let [first, second] = pair;
            after = first;
            Some(second)
        } else {
            if changed {
                let rows = std::slice::from_mut(&mut after);
                if entry.kind.is_lock() {
                    return save_locks(
                        tx,
                        clock,
                        schedule,
                        std::slice::from_ref(&row),
                        rows,
                        Some(context),
                    )
                    .await;
                }
                schedule_assignments::write_rows(&mut tx, clock, &mut schedule, rows).await?;
            }
            None
        };
        let outcome = EditorOutcome {
            schedule,
            assignment: after,
            secondary_assignment,
            other_locks: Vec::new(),
            history: HistoryState::default(),
            analysis,
            action: None,
            replay: Some(context),
        };
        let before: Vec<_> = std::iter::once(&row)
            .chain(partner.as_ref().map(|(other, _)| other))
            .collect();
        finish_write(tx, outcome, changed, &before, |outcome| {
            editor_history::replay_after_commit(
                &outcome.schedule,
                &outcome.assignment,
                outcome.secondary_assignment.as_ref(),
                request.direction,
                &entry.id,
            )
        })
        .await
    }
    let schedule_id = request.schedule_id.clone();
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(mut error) => {
            error.context.history = serde_json::to_value(editor_history::state(&schedule_id)).ok();
            Err(editor_analysis::editor_error(error)).into()
        }
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddShiftRequest {
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
    /// A new lowercase UUID from the caller. Resending it after a warning
    /// keeps the warning IDs the same.
    pub assignment_id: String,
    pub schedule_date: String,
    pub shift_position_id: String,
    pub shift_template_id: String,
    /// The whole shift falls on the day after `schedule_date`, such as
    /// 0015–0700 at the end of that day's night.
    pub starts_next_day: bool,
    pub employee_id: Option<String>,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoveShiftRequest {
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
    pub assignment_id: String,
    pub expected_assignment_revision: i64,
    pub acknowledged_warning_ids: Option<Vec<String>>,
}
#[derive(Serialize)]
pub struct RemovedShift {
    pub schedule: Schedule,
    pub assignment_id: String,
    pub history: HistoryState,
    pub pay_warnings: Vec<editor_analysis::Finding>,
}
/// Undo and redo hold per-shift edits. Adding or removing a shift changes the
/// schedule's structure, so the history starts over.
fn restart_history(schedule_id: &str) -> (HistoryState, Vec<AppError>) {
    let warning = editor_history::invalidate_after_commit(schedule_id);
    (
        editor_history::state(schedule_id),
        warning.into_iter().collect(),
    )
}
pub type AddedShift = EditorOutcome<AssignmentView>;

/// Add a one-off shift to a day of a draft, open or for one employee. It is
/// the draft's own: generation never makes one and a week copy leaves it out.
pub async fn add_shift(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: AddShiftRequest,
) -> CommandResult<AddedShift> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: AddShiftRequest,
    ) -> AppResult<CommandResult<AddedShift>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        if uuid::Uuid::parse_str(&request.assignment_id)
            .map(|id| id.hyphenated().to_string())
            .ok()
            .as_deref()
            != Some(request.assignment_id.as_str())
        {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "A new shift needs a new lowercase UUID.",
            ));
        }
        let employee = match request.employee_id.as_deref() {
            Some(id) if trimmed_required_text(id)? != id => {
                return Err(AppError::new(
                    ErrorCode::InvalidEmployee,
                    "Choose an employee from the list.",
                ));
            }
            other => other,
        };
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        editor_history::verify_live(&mut tx, &schedule, []).await?;
        let date = crate::local_values::LocalDate::parse(&request.schedule_date)?;
        // Removed extras still identify distinct shifts in the two rosters.
        // Reusing their IDs would hide a removal and a new shift in comparisons.
        let (count, used): (i64, bool) = sqlx::query_as(
            "SELECT count(*),
                    EXISTS(SELECT 1 FROM schedule_assignments WHERE id=?2)
                 OR EXISTS(SELECT 1 FROM published_slots WHERE schedule_id=?1 AND assignment_id=?2)
                 OR EXISTS(SELECT 1 FROM reopened_roster WHERE schedule_id=?1 AND assignment_id=?2)
             FROM schedule_assignments WHERE schedule_id=?1",
        )
        .bind(&schedule.id)
        .bind(&request.assignment_id)
        .fetch_one(&mut *tx)
        .await?;
        if used {
            return Err(AppError::new(
                ErrorCode::InvalidAssignment,
                "This shift ID is already in use. Start a new shift to get a new ID.",
            ));
        }
        if count >= crate::generation_snapshot::ASSIGNMENT_LIMIT as i64 {
            return Err(AppError::new(
                ErrorCode::InvalidSchedule,
                "This schedule has as many shifts as it can hold.",
            ));
        }
        // Any coverage slot of the day carries the day's coverage and holiday.
        let base = sqlx::query_as::<_, Assignment>(
            "SELECT * FROM schedule_assignments
             WHERE schedule_id=? AND schedule_date=? AND coverage_item_id IS NOT NULL
             ORDER BY coverage_sort_order_snapshot,coverage_slot_index_snapshot,id LIMIT 1",
        )
        .bind(&schedule.id)
        .bind(date.format())
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| {
            let day = date.format();
            let inside = schedule.start_date <= day && day <= schedule.end_date;
            AppError::new(
                ErrorCode::InvalidDate,
                if inside {
                    "This day has no coverage, so a shift cannot be added to it."
                } else {
                    "Choose a date inside this schedule."
                },
            )
        })?;
        let (base, ..) =
            schedule_assignments::ValidatedCoverageSlot::from_assignment(base, &schedule)?;
        let position = crate::positions::read_position(&mut tx, &request.shift_position_id).await?;
        let shift =
            crate::shift_templates::read_template(&mut tx, &request.shift_template_id).await?;
        let (slot, _) = schedule_assignments::ValidatedCoverageSlot::extra(
            &base,
            &position,
            &shift,
            i64::from(request.starts_next_day),
        )
        .map_err(|error| {
            AppError::new(
                ErrorCode::InvalidAssignment,
                if matches!(error.code, ErrorCode::InvalidCoverageOffset) {
                    "This shift runs past midnight, so it cannot start on the next day."
                } else {
                    "Choose an active position and shift."
                },
            )
        })?;
        // A rolled-back attempt must answer with the schedule as it is saved.
        let saved = schedule.clone();
        let row = schedule_assignments::insert_extra(
            &mut tx,
            clock,
            &mut schedule,
            request.assignment_id,
            slot,
        )
        .await?;
        let Some(employee) = employee else {
            let added = AssignmentView::added_open(&mut tx, row, date).await?;
            tx.commit().await?;
            let (history, warnings) = restart_history(&schedule.id);
            return Ok(CommandResult::Success {
                data: EditorOutcome {
                    schedule,
                    assignment: added,
                    secondary_assignment: None,
                    other_locks: Vec::new(),
                    history,
                    analysis: Analysis::default(),
                    action: None,
                    replay: None,
                },
                warnings,
            });
        };
        // Eligibility already needs the whole roster, including this new shift.
        let sources = editor_analysis::load_change(&mut tx, &schedule, &row.id, None).await?;
        let mut added = AssignmentView::added(row, date, sources.positions());
        let analysis = analyze_loaded_change(
            sources,
            &schedule,
            Some(employee),
            None,
            "replace_assignment".into(),
        )
        .await?;
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: EditorOutcome {
                    history: editor_history::state(&saved.id),
                    schedule: saved,
                    assignment: added,
                    secondary_assignment: None,
                    other_locks: Vec::new(),
                    analysis,
                    action: None,
                    replay: None,
                },
            });
        }
        added.assignment = added
            .assignment
            .edited(
                &mut tx,
                EditableTarget::Employee(EmployeeTarget::Assign(employee.to_owned())),
            )
            .await?;
        schedule_assignments::write_rows(
            &mut tx,
            clock,
            &mut schedule,
            std::slice::from_mut(&mut added.assignment),
        )
        .await?;
        tx.commit().await?;
        let (history, warnings) = restart_history(&schedule.id);
        Ok(CommandResult::Success {
            data: EditorOutcome {
                schedule,
                assignment: added,
                secondary_assignment: None,
                other_locks: Vec::new(),
                history,
                analysis,
                action: None,
                replay: None,
            },
            warnings,
        })
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
/// Remove a shift that was added to a draft. Coverage slots stay; mark one
/// open instead.
pub async fn remove_shift(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RemoveShiftRequest,
) -> CommandResult<RemovedShift> {
    async fn apply(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: RemoveShiftRequest,
    ) -> AppResult<CommandResult<RemovedShift>> {
        let ids = acknowledgement(request.acknowledged_warning_ids, DIAGNOSTIC_LIMIT)?;
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        let row = schedule_assignments::read_assignment(&mut tx, &schedule, &request.assignment_id)
            .await?;
        check_revision(&row.id, row.revision, request.expected_assignment_revision)?;
        schedule_assignments::require_removable_extra(&row)?;
        // Losing this assignment has the same effect on pay as opening it.
        // Repeat the preview under the write lock before clearing history.
        let analysis = if row.editable.assigned_employee_id.is_some() {
            analyze_change(
                &mut tx,
                &schedule,
                &row,
                None,
                None,
                "replace_assignment".into(),
            )
            .await?
        } else {
            Analysis::default()
        };
        if !confirmed(&analysis, &ids)? {
            tx.rollback().await?;
            return Ok(CommandResult::RequiresConfirmation {
                data: RemovedShift {
                    history: editor_history::state(&schedule.id),
                    schedule,
                    assignment_id: row.id,
                    pay_warnings: analysis.warnings,
                },
            });
        }
        schedule_assignments::delete_extra(&mut tx, clock, &mut schedule, &row).await?;
        tx.commit().await?;
        let (history, warnings) = restart_history(&schedule.id);
        Ok(CommandResult::Success {
            data: RemovedShift {
                schedule,
                assignment_id: row.id,
                history,
                pay_warnings: analysis.warnings,
            },
            warnings,
        })
    }
    match apply(pool, clock, request).await {
        Ok(result) => result,
        Err(error) => Err(editor_analysis::editor_error(error)).into(),
    }
}
