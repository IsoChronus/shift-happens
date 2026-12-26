//! Staff documents can use only the captured display name. Disambiguate
//! matches across the whole roster, including when rendering a short sample.
use crate::{
    error::AppResult,
    generation_snapshot::ASSIGNMENT_LIMIT,
    local_values::input_limit_error,
    positions::{position_label, position_name},
    text::name_key,
};
use sqlx::{FromRow, Sqlite, Transaction};
use std::collections::{BTreeMap, BTreeSet};

pub enum Source {
    Assignments,
    Published,
    Reopened,
}

#[derive(FromRow)]
pub(crate) struct CapturedPosition {
    shift_position_id: String,
    position_name_snapshot: String,
    position_display_snapshot: Option<String>,
    position_seed_key_snapshot: Option<String>,
}
impl CapturedPosition {
    pub(crate) const SELECT: &str = "SELECT DISTINCT a.shift_position_id,a.position_name_snapshot,
        a.position_display_snapshot,a.position_seed_key_snapshot";
    pub(crate) const BOUNDS: &str = "
        AND length(CAST(a.shift_position_id AS BLOB)) BETWEEN 1 AND 480
        AND length(CAST(a.position_name_snapshot AS BLOB)) BETWEEN 1 AND 480
        AND coalesce(length(CAST(a.position_display_snapshot AS BLOB)),0)<=480
        AND coalesce(length(CAST(a.position_seed_key_snapshot AS BLOB)),0)<=480";

    /// Include open shifts and positions outside a partial read. At most one
    /// schedule per printed day can contribute. Leave oversized legacy fields
    /// to the usual row preflight and diagnostics.
    pub(crate) async fn read(
        tx: &mut Transaction<'_, Sqlite>,
        schedules: &[&str],
    ) -> AppResult<Vec<Self>> {
        if schedules.is_empty() {
            return Ok(Vec::new());
        }
        let mut query = sqlx::QueryBuilder::<Sqlite>::new(Self::SELECT);
        query.push(" FROM schedule_assignments a WHERE a.schedule_id IN (");
        let mut ids = query.separated(",");
        for &id in schedules {
            ids.push_bind(id);
        }
        ids.push_unseparated(")");
        let rows = query
            .push(Self::BOUNDS)
            .push(" LIMIT ")
            .push_bind(ASSIGNMENT_LIMIT as i64 + 1)
            .build_query_as::<Self>()
            .fetch_all(&mut **tx)
            .await?;
        if rows.len() > ASSIGNMENT_LIMIT {
            let mut error = input_limit_error("position_labels", ASSIGNMENT_LIMIT, rows.len());
            error.message = "Too many distinct position labels across these schedules. Choose a shorter period.";
            return Err(error);
        }
        Ok(rows)
    }

    pub(crate) fn key(&self) -> PositionKey<'_> {
        position_key(
            &self.shift_position_id,
            &self.position_name_snapshot,
            self.position_seed_key_snapshot.as_deref(),
            self.position_display_snapshot.as_deref(),
        )
    }
}

/// Captured identity, full display name and short label before disambiguation.
pub(crate) type PositionKey<'a> = (&'a str, &'a str, &'a str);
pub(crate) type PositionLabels<'a> = BTreeMap<PositionKey<'a>, String>;

pub(crate) fn position_key<'a>(
    id: &'a str,
    name: &'a str,
    seed_key: Option<&str>,
    display: Option<&'a str>,
) -> PositionKey<'a> {
    let label = position_label(seed_key, name, display.filter(|s| !s.trim().is_empty()));
    (id, position_name(seed_key, name), label)
}

/// A position can have a different name or code on a neighboring schedule.
/// Resolve each captured spelling once, independently of its shifts' bands.
pub(crate) fn position_labels<'a>(
    rows: impl IntoIterator<Item = PositionKey<'a>>,
    render: fn(&str) -> String,
) -> PositionLabels<'a> {
    let mut names = BTreeMap::new();
    let mut positions = BTreeMap::<_, BTreeSet<_>>::new();
    for (id, name, label) in rows {
        names.entry((id, name, label)).or_insert_with(|| {
            let text = render(label);
            positions.entry(name_key(&text)).or_default().insert(id);
            text
        });
    }
    if positions.values().any(|ids| ids.len() > 1) {
        for ((_, name, _), text) in &mut names {
            if positions[&name_key(text)].len() > 1 {
                *text = render(name);
            }
        }
        // A name can match another name, or another position's short label.
        let labels = Labels::from_names(
            names
                .iter()
                .map(|((id, _, _), text)| ((*id).to_owned(), text.clone())),
        );
        for ((id, _, _), text) in &mut names {
            labels.apply(id, text);
        }
    }
    names
}

#[derive(PartialEq)]
pub struct Labels(BTreeMap<String, BTreeMap<String, usize>>);

impl Labels {
    pub async fn read(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        source: Source,
    ) -> AppResult<Self> {
        Ok(Self::from_names(Self::read_names(tx, id, source).await?))
    }

    pub(crate) async fn read_names(
        tx: &mut Transaction<'_, Sqlite>,
        id: &str,
        source: Source,
    ) -> AppResult<Vec<(String, String)>> {
        // A name is at most 120 Unicode scalars. Keep oversized legacy text
        // out of this lookup and leave it to the normal export budget checks.
        let sql = match source {
            Source::Assignments => "SELECT DISTINCT assigned_employee_id,employee_display_name_snapshot
                FROM schedule_assignments WHERE schedule_id=? AND open_shift=0 AND assigned_employee_id IS NOT NULL
                AND length(CAST(assigned_employee_id AS BLOB)) BETWEEN 1 AND 480
                AND length(CAST(employee_display_name_snapshot AS BLOB)) BETWEEN 1 AND 480",
            Source::Published => "SELECT DISTINCT employee_id,employee_name FROM published_slots
                WHERE schedule_id=? AND employee_id IS NOT NULL AND employee_name IS NOT NULL",
            Source::Reopened => "SELECT DISTINCT employee_id,employee_name FROM reopened_roster
                WHERE schedule_id=? AND employee_id IS NOT NULL AND employee_name IS NOT NULL",
        };
        Ok(sqlx::query_as(sql).bind(id).fetch_all(&mut **tx).await?)
    }

    pub fn from_names(names: impl IntoIterator<Item = (String, String)>) -> Self {
        Self::with_additions(names, &BTreeMap::new())
    }

    /// Number the captured roster first. Other active staff and people from
    /// neighboring schedules cannot take a label used by that staff copy.
    pub(crate) fn with_additions(
        names: impl IntoIterator<Item = (String, String)>,
        people: &BTreeMap<String, String>,
    ) -> Self {
        let mut groups = BTreeMap::<String, BTreeSet<String>>::new();
        for (id, name) in names {
            groups.entry(name_key(&name)).or_default().insert(id);
        }
        let mut extra = BTreeMap::<String, BTreeSet<String>>::new();
        for (id, name) in people {
            let key = name_key(name);
            if !groups.get(&key).is_some_and(|ids| ids.contains(id)) {
                extra.entry(key).or_default().insert(id.clone());
            }
        }
        let mut used: BTreeSet<_> = groups.keys().cloned().collect();
        let mut labels = Self(BTreeMap::new());
        groups.retain(|_, ids| ids.len() > 1);
        labels.number(groups, &mut used);
        // Reserve original spellings before numbering any remaining matches,
        // including a literal name like "Sam #1" that is itself a roster label.
        let spellings: Vec<_> = extra.keys().cloned().collect();
        extra.retain(|name, ids| ids.len() > 1 || used.contains(name));
        used.extend(spellings);
        labels.number(extra, &mut used);
        labels
    }

    fn number(&mut self, groups: BTreeMap<String, BTreeSet<String>>, used: &mut BTreeSet<String>) {
        for (name, ids) in groups {
            let mut number = 0;
            let people = self.0.entry(name.clone()).or_default();
            for id in ids {
                loop {
                    number += 1;
                    if used.insert(format!("{name} #{number}")) {
                        break;
                    }
                }
                people.insert(id, number);
            }
        }
    }

    pub fn apply(&self, id: &str, name: &mut String) {
        if !self.0.is_empty()
            && let Some(n) = self
                .0
                .get(&name_key(name))
                .and_then(|people| people.get(id))
        {
            name.push_str(&format!(" #{n}"));
        }
    }
}
