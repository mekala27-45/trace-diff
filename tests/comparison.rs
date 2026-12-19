use trace_diff::{compare, Kind, Mode, Request, Status, Step, MAX_STEPS};

fn step(index: u32, tool: &str, latency_ms: u32) -> Step {
    Step {
        index,
        tool: tool.to_owned(),
        latency_ms,
        status: Status::Ok,
    }
}

fn request(baseline: Vec<Step>, candidate: Vec<Step>) -> Request {
    Request {
        baseline,
        candidate,
        mode: Mode::Tool,
        threshold_ms: 250,
    }
}

#[test]
fn checkout_fixture_counts_each_regression_once() {
    let req = serde_json::from_str(include_str!("../examples/checkout.json")).unwrap();
    let report = compare(&req).unwrap();
    let s = report.summary;
    assert_eq!((s.matched, s.changed, s.added, s.removed), (6, 4, 1, 1));
    assert_eq!(
        (s.regressions, s.baseline_ms, s.candidate_ms, s.delta_ms),
        (2, 1044, 2121, 1077)
    );
    assert_eq!(report.rows[2].latency_delta_ms, Some(698));
    assert!(report.rows[2].status_changed);
}

#[test]
fn repeated_names_match_first_even_if_the_second_is_faster() {
    let req = request(
        vec![step(1, "read", 90), step(2, "read", 10)],
        vec![step(3, "read", 12)],
    );
    let rows = compare(&req).unwrap().rows;
    assert_eq!(rows[0].latency_delta_ms, Some(-78));
    assert_eq!(rows[1].kind, Kind::Removed);
    assert!(rows[1].candidate.is_none());
}

#[test]
fn stable_indices_recognize_a_renamed_tool_and_preserve_both_tails() {
    let mut req = request(
        vec![step(2, "a", 8), step(4, "b", 9)],
        vec![step(1, "z", 2), step(2, "c", 8)],
    );
    req.mode = Mode::Index;
    let rows = compare(&req).unwrap().rows;
    assert_eq!(rows.len(), 3);
    assert!(rows[1].tool_changed);
    assert_eq!(rows[1].kind, Kind::Changed);
    assert_eq!(rows[0].kind, Kind::Added);
    assert_eq!(rows[2].kind, Kind::Removed);
}

#[test]
fn disjoint_tools_remove_first_and_never_invent_latency() {
    let rows = compare(&request(vec![step(0, "a", 11)], vec![step(0, "b", 999)]))
        .unwrap()
        .rows;
    assert_eq!(rows[0].kind, Kind::Removed);
    assert_eq!(rows[1].kind, Kind::Added);
    assert!(rows
        .iter()
        .all(|r| r.latency_delta_ms.is_none() && !r.regression));
}

#[test]
fn exact_threshold_and_recovery_are_not_regressions() {
    let mut old = step(0, "read", 0);
    old.status = Status::Error;
    let mut req = request(vec![old], vec![step(0, "read", 250)]);
    assert_eq!(compare(&req).unwrap().summary.regressions, 0);
    req.candidate[0].latency_ms += 1;
    assert_eq!(compare(&req).unwrap().summary.regressions, 1);
}

#[test]
fn status_failure_with_zero_delta_is_a_regression() {
    let mut req = request(vec![step(1, "a", 1)], vec![step(1, "a", 1)]);
    req.candidate[0].status = Status::Timeout;
    assert_eq!(compare(&req).unwrap().summary.regressions, 1);
}

#[test]
fn empty_inputs_and_unsigned_extremes_are_safe() {
    let mut req = request(vec![], vec![]);
    assert!(compare(&req).unwrap().rows.is_empty());
    req.baseline.push(step(0, "a", u32::MAX));
    assert_eq!(compare(&req).unwrap().summary.removed, 1);
    req.candidate.push(step(0, "a", 0));
    assert_eq!(
        compare(&req).unwrap().summary.delta_ms,
        -i64::from(u32::MAX)
    );
}

#[test]
fn invalid_traces_fail_before_alignment() {
    for bad in [
        vec![step(2, "a", 0), step(2, "b", 0)],
        vec![step(3, "a", 0), step(0, "b", 0)],
        vec![step(0, " ", 0)],
        vec![step(0, "a\nb", 0)],
        vec![step(0, &"x".repeat(129), 0)],
        vec![step(0, "x", 0); MAX_STEPS + 1],
    ] {
        assert!(compare(&request(vec![], bad))
            .unwrap_err()
            .contains("candidate"));
    }
}

#[test]
fn maximum_trace_is_accepted() {
    let a = (0..MAX_STEPS as u32)
        .map(|i| step(i, "a", u32::MAX))
        .collect::<Vec<_>>();
    let summary = compare(&request(a.clone(), a)).unwrap().summary;
    assert_eq!(summary.matched, MAX_STEPS);
    assert_eq!(summary.delta_ms, 0);
}

fn subsequences(s: &[Step]) -> Vec<Vec<&str>> {
    (0..1 << s.len())
        .map(|mask| {
            s.iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, step)| step.tool.as_str())
                .collect()
        })
        .collect()
}

#[test]
fn exhaustive_small_traces_preserve_both_inputs_and_maximize_matches() {
    let mut inputs = Vec::new();
    for len in 0..=4 {
        for mask in 0..1 << len {
            inputs.push(
                (0..len)
                    .map(|i| step(i, if mask & (1 << i) == 0 { "a" } else { "b" }, i))
                    .collect::<Vec<_>>(),
            );
        }
    }
    for a in &inputs {
        for b in &inputs {
            let right = subsequences(b);
            let best = subsequences(a)
                .into_iter()
                .filter(|s| right.contains(s))
                .map(|s| s.len())
                .max()
                .unwrap();
            let report = compare(&request(a.clone(), b.clone())).unwrap();
            assert_eq!(report.summary.matched, best);
            assert!(report.rows.iter().filter_map(|r| r.baseline.as_ref()).eq(a));
            assert!(report
                .rows
                .iter()
                .filter_map(|r| r.candidate.as_ref())
                .eq(b));
        }
    }
}
