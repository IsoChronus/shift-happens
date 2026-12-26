//! Warnings a manager has decided to accept for one schedule, with the reason.
//! An entry names the exact finding. When the people, hours or dates behind a
//! warning change, its identity changes too, so the warning comes back as open.
use crate::{
    error::{AppError, AppResult, ErrorCode},
    metadata::{MetadataClock, check_revision, clock_timestamp},
    schedules::{read_schedule, require_draft},
    text::normalize_optional_notes,
    validation::{Severity, VALIDATION_OUTPUT_LIMIT, ValidationCode},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, FromRow)]
pub struct AcceptedFinding {
    finding_id: String,
    code: String,
    note: Option<String>,
    accepted_at: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct List {
    schedule_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Named {
    id: String,
    code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    findings: Vec<Named>,
    note: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Save {
    Grouped {
        schedule_id: String,
        expected_revision: i64,
        groups: Vec<Decision>,
    },
    Single {
        schedule_id: String,
        expected_revision: i64,
        findings: Vec<Named>,
        note: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Remove {
    schedule_id: String,
    expected_revision: i64,
    finding_ids: Vec<String>,
}

fn invalid() -> AppError {
    AppError::new(
        ErrorCode::InvalidAcknowledgement,
        "Check the schedule again, then accept its warnings.",
    )
}

/// A finding's identity is a version and a SHA-256 digest.
fn check_ids<'a>(mut ids: impl Iterator<Item = &'a String>) -> AppResult<()> {
    let mut seen = BTreeSet::new();
    if ids.all(|id| {
        seen.len() < VALIDATION_OUTPUT_LIMIT
            && id.strip_prefix("v1:").is_some_and(|digest| {
                digest.len() == 64
                    && digest
                        .bytes()
                        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            })
            && seen.insert(id)
    }) && !seen.is_empty()
    {
        return Ok(());
    }
    Err(invalid())
}

pub async fn list(pool: &SqlitePool, request: List) -> AppResult<Vec<AcceptedFinding>> {
    let mut tx = pool.begin().await?;
    let schedule = read_schedule(&mut tx, &request.schedule_id).await?;
    Ok(sqlx::query_as(
        "SELECT finding_id,code,note,accepted_at FROM accepted_findings
         WHERE schedule_id=? ORDER BY accepted_at,finding_id",
    )
    .bind(&schedule.id)
    .fetch_all(&mut *tx)
    .await?)
}

/// Accepting an already accepted warning replaces its note.
pub async fn save(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: Save,
) -> AppResult<Vec<AcceptedFinding>> {
    let (schedule_id, expected_revision, groups) = match request {
        Save::Grouped {
            schedule_id,
            expected_revision,
            groups,
        } => (schedule_id, expected_revision, groups),
        Save::Single {
            schedule_id,
            expected_revision,
            findings,
            note,
        } => (
            schedule_id,
            expected_revision,
            vec![Decision { findings, note }],
        ),
    };
    // Check uniqueness and the output limit across the whole decision.
    check_ids(groups.iter().flat_map(|g| g.findings.iter().map(|f| &f.id)))?;
    let mut by_note: BTreeMap<Option<String>, Vec<Named>> = BTreeMap::new();
    for group in groups {
        // Errors are never acceptable; finalizing refuses them whatever is stored.
        if group.findings.is_empty()
            || group.findings.iter().any(|f| {
                ValidationCode::named(&f.code)
                    .is_none_or(|code| code.severity() != Severity::Warning)
            })
        {
            return Err(invalid());
        }
        let note = normalize_optional_notes(group.note)?;
        by_note.entry(note).or_default().extend(group.findings);
    }
    let (_guard, mut tx) = crate::schedule_write::SCHEDULE_WRITES.begin(pool).await?;
    let schedule = read_schedule(&mut tx, &schedule_id).await?;
    require_draft(&schedule)?;
    check_revision(&schedule.id, schedule.revision, expected_revision)?;
    let accepted_at = clock_timestamp(clock)?;
    let mut saved = Vec::new();
    // One transaction for the entire review, one statement per distinct note.
    for (note, findings) in by_note {
        // WHERE true disambiguates SQLite's INSERT ... SELECT ... ON CONFLICT.
        sqlx::query(
            "INSERT INTO accepted_findings (schedule_id,finding_id,code,note,accepted_at)
             SELECT ?, value->>'id', value->>'code', ?, ? FROM json_each(?) WHERE true
             ON CONFLICT(schedule_id,finding_id) DO UPDATE SET
             code=excluded.code,note=excluded.note,accepted_at=excluded.accepted_at",
        )
        .bind(&schedule.id)
        .bind(&note)
        .bind(&accepted_at)
        .bind(serde_json::to_string(&findings).map_err(|_| invalid())?)
        .execute(&mut *tx)
        .await?;
        saved.extend(
            findings
                .into_iter()
                .map(|Named { id, code }| AcceptedFinding {
                    finding_id: id,
                    code,
                    note: note.clone(),
                    accepted_at: accepted_at.clone(),
                }),
        );
    }
    tx.commit().await?;
    Ok(saved)
}

pub async fn remove(pool: &SqlitePool, request: Remove) -> AppResult<()> {
    check_ids(request.finding_ids.iter())?;
    let (_guard, mut tx) = crate::schedule_write::SCHEDULE_WRITES.begin(pool).await?;
    let schedule = read_schedule(&mut tx, &request.schedule_id).await?;
    require_draft(&schedule)?;
    check_revision(&schedule.id, schedule.revision, request.expected_revision)?;
    delete_ids(&mut tx, &schedule.id, &request.finding_ids).await?;
    tx.commit().await?;
    Ok(())
}

/// Also used when a rebuild fills multiple previously accepted openings.
pub(crate) async fn delete_ids(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    schedule_id: &str,
    finding_ids: &[String],
) -> AppResult<()> {
    if finding_ids.is_empty() {
        return Ok(());
    }
    let ids = crate::schedule_sources::json_ids(finding_ids.iter().map(String::as_str))?;
    sqlx::query(
        "DELETE FROM accepted_findings
         WHERE schedule_id=? AND finding_id IN (SELECT value FROM json_each(?))",
    )
    .bind(schedule_id)
    .bind(ids)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// What a final schedule keeps: the notes on the warnings it was finalized with.
/// Entries for warnings that changed since are dropped.
pub(crate) async fn keep_only(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    schedule_id: &str,
    finding_ids: &[String],
) -> AppResult<()> {
    let ids = crate::schedule_sources::json_ids(finding_ids.iter().map(String::as_str))?;
    sqlx::query(
        "DELETE FROM accepted_findings
         WHERE schedule_id=? AND finding_id NOT IN (SELECT value FROM json_each(?))",
    )
    .bind(schedule_id)
    .bind(ids)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
