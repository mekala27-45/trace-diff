use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
};
use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
};
use tower::ServiceExt;
use trace_diff::{server, MAX_BYTES};

const SAMPLE: &str = include_str!("../examples/checkout.json");

async fn post(body: &str, content_type: &str) -> (StatusCode, Value) {
    let req = Request::post("/api/diff")
        .header("content-type", content_type)
        .body(Body::from(body.to_owned()))
        .unwrap();
    let response = server::api().oneshot(req).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), MAX_BYTES).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

fn cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_trace-diff"))
}

#[tokio::test]
async fn http_cli_and_stdin_return_the_same_report() {
    let (status, report) = post(SAMPLE, "application/json").await;
    assert_eq!(status, StatusCode::OK);
    let file = cli()
        .args(["compare", "examples/checkout.json"])
        .output()
        .unwrap();
    assert!(file.status.success());
    assert_eq!(
        report,
        serde_json::from_slice::<Value>(&file.stdout).unwrap()
    );
    let mut child = cli()
        .args(["compare", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(SAMPLE.as_bytes())
        .unwrap();
    let pipe = child.wait_with_output().unwrap();
    assert!(pipe.status.success());
    assert_eq!(pipe.stdout, file.stdout);
}

#[tokio::test]
async fn rejects_wrong_media_type_syntax_and_oversized_bodies() {
    assert_eq!(post(SAMPLE, "text/plain").await.0.as_u16(), 415);
    assert_eq!(post("{", "application/json").await.0.as_u16(), 400);
    assert_eq!(
        post(&" ".repeat(MAX_BYTES + 1), "application/json")
            .await
            .0
            .as_u16(),
        413
    );
}

#[tokio::test]
async fn input_errors_do_not_echo_tool_payloads() {
    let mut req: Value = serde_json::from_str(SAMPLE).unwrap();
    req["baseline"][0]["tool"] = json!(" private name ");
    let (status, err) = post(&req.to_string(), "application/json").await;
    assert_eq!(status.as_u16(), 422);
    assert!(err["error"].as_str().unwrap().contains("baseline[0]"));
    assert!(!err.to_string().contains("private"));
    req["candidate"][0]["status"] = json!("private-status");
    let (status, err) = post(&req.to_string(), "application/json").await;
    assert_eq!(status.as_u16(), 422);
    assert!(!err.to_string().contains("private-status"));
}

#[tokio::test]
async fn strict_schema_rejects_unknown_fields_negative_values_and_bad_modes() {
    for invalid in [
        json!({"baseline":[],"candidate":[],"extra":false}),
        json!({"baseline":[],"candidate":[],"mode":"positional"}),
        json!({"baseline":[],"candidate":[],"threshold_ms":-1}),
        json!({"baseline":[]}),
    ] {
        assert_eq!(
            post(&invalid.to_string(), "application/json")
                .await
                .0
                .as_u16(),
            422
        );
    }
}

#[tokio::test]
async fn defaults_preserve_empty_traces() {
    let (status, report) = post(r#"{"baseline":[],"candidate":[]}"#, "application/json").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["mode"], "tool");
    assert_eq!(report["threshold_ms"], 250);
    assert_eq!(report["rows"], json!([]));
}

#[test]
fn server_accepts_only_loopback_addresses() {
    for addr in ["0.0.0.0:8088", "host:80", "[::]:8088", "x"] {
        assert!(server::address(addr).is_err());
    }
    assert!(server::address("127.0.0.1:0").is_ok());
    assert!(server::address("[::1]:8088").is_ok());
}

#[test]
fn cli_rejects_bad_arguments_missing_files_and_oversized_stdin() {
    for args in [
        vec!["compare"],
        vec!["compare", "absent.json"],
        vec!["serve", "bad"],
        vec!["unknown"],
    ] {
        let result = cli().args(args).output().unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
    }
    let mut child = cli()
        .args(["compare", "-"])
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&vec![b' '; MAX_BYTES + 1])
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("1 MiB"));
}
