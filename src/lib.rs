//! Deterministic comparison of two ordered traces. The engine never invokes tools.

mod align;
pub mod server;

use serde::{Deserialize, Serialize};

pub const MAX_STEPS: usize = 1_000;
pub const MAX_BYTES: usize = 1_048_576;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ok,
    Error,
    Timeout,
    Skipped,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub index: u32,
    pub tool: String,
    pub latency_ms: u32,
    pub status: Status,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Index,
    #[default]
    Tool,
}

fn default_threshold() -> u32 {
    250
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub baseline: Vec<Step>,
    pub candidate: Vec<Step>,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default = "default_threshold")]
    pub threshold_ms: u32,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Added,
    Removed,
    Changed,
    Unchanged,
}

#[derive(Debug, Serialize)]
pub struct Row {
    pub baseline: Option<Step>,
    pub candidate: Option<Step>,
    pub kind: Kind,
    pub latency_delta_ms: Option<i64>,
    pub tool_changed: bool,
    pub status_changed: bool,
    pub regression: bool,
}

impl Row {
    fn new(left: Option<&Step>, right: Option<&Step>, limit: u32) -> Self {
        let mut row = Self {
            baseline: left.cloned(),
            candidate: right.cloned(),
            kind: if left.is_some() {
                Kind::Removed
            } else {
                Kind::Added
            },
            latency_delta_ms: None,
            tool_changed: false,
            status_changed: false,
            regression: false,
        };
        if let (Some(a), Some(b)) = (left, right) {
            let delta = i64::from(b.latency_ms) - i64::from(a.latency_ms);
            row.latency_delta_ms = Some(delta);
            row.tool_changed = a.tool != b.tool;
            row.status_changed = a.status != b.status;
            row.regression =
                (a.status == Status::Ok && b.status != Status::Ok) || delta > i64::from(limit);
            row.kind = if row.tool_changed || row.status_changed || delta != 0 {
                Kind::Changed
            } else {
                Kind::Unchanged
            };
        }
        row
    }
}

#[derive(Debug, Serialize)]
pub struct Summary {
    pub matched: usize,
    pub changed: usize,
    pub added: usize,
    pub removed: usize,
    pub regressions: usize,
    pub baseline_ms: i64,
    pub candidate_ms: i64,
    pub delta_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub mode: Mode,
    pub threshold_ms: u32,
    pub summary: Summary,
    pub rows: Vec<Row>,
}

fn validate(steps: &[Step], side: &str) -> Result<(), String> {
    if steps.len() > MAX_STEPS {
        return Err(format!("{side} exceeds {MAX_STEPS} steps"));
    }
    for (i, s) in steps.iter().enumerate() {
        if i > 0 && steps[i - 1].index >= s.index {
            return Err(format!("{side}[{i}].index must strictly increase"));
        }
        if s.tool.is_empty()
            || s.tool.len() > 128
            || s.tool.trim() != s.tool
            || s.tool.chars().any(char::is_control)
        {
            return Err(format!(
                "{side}[{i}].tool must be 1-128 bytes without padding or control characters"
            ));
        }
    }
    Ok(())
}

pub fn compare(req: &Request) -> Result<Report, String> {
    validate(&req.baseline, "baseline")?;
    validate(&req.candidate, "candidate")?;
    let rows = align::pairs(&req.baseline, &req.candidate, req.mode)
        .into_iter()
        .map(|(a, b)| Row::new(a, b, req.threshold_ms))
        .collect::<Vec<_>>();
    let total = |steps: &[Step]| steps.iter().map(|s| i64::from(s.latency_ms)).sum::<i64>();
    let baseline_ms = total(&req.baseline);
    let candidate_ms = total(&req.candidate);
    let count = |kind: Kind| rows.iter().filter(|row| row.kind == kind).count();
    let changed = count(Kind::Changed);
    let summary = Summary {
        matched: changed + count(Kind::Unchanged),
        changed,
        added: count(Kind::Added),
        removed: count(Kind::Removed),
        regressions: rows.iter().filter(|row| row.regression).count(),
        baseline_ms,
        candidate_ms,
        delta_ms: candidate_ms - baseline_ms,
    };
    Ok(Report {
        mode: req.mode,
        threshold_ms: req.threshold_ms,
        summary,
        rows,
    })
}
