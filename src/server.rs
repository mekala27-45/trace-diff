use crate::{compare, Report, Request, MAX_BYTES};
use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{net::SocketAddr, path::Path, sync::Arc};
use tokio::sync::Semaphore;

type Failure = (StatusCode, Json<Value>);

fn fail(code: StatusCode, message: &str) -> Failure {
    (code, Json(json!({ "error": message })))
}

async fn diff(
    State(slots): State<Arc<Semaphore>>,
    input: Result<Json<Request>, JsonRejection>,
) -> Result<Json<Report>, Failure> {
    let Json(req) = input.map_err(|err| {
        let message = match err.status() {
            StatusCode::PAYLOAD_TOO_LARGE => "Request exceeds 1 MiB",
            StatusCode::UNSUPPORTED_MEDIA_TYPE => "Expected Content-Type application/json",
            StatusCode::BAD_REQUEST => "Invalid JSON syntax",
            _ => "Invalid trace schema. Check fields, status values and unsigned integers",
        };
        fail(err.status(), message)
    })?;
    let permit = slots.try_acquire_owned().map_err(|_| {
        fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "All comparison slots are busy",
        )
    })?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        compare(&req)
    })
    .await
    .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "Comparison failed"))?
    .map(Json)
    .map_err(|message| fail(StatusCode::UNPROCESSABLE_ENTITY, &message))
}

pub fn api() -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/api/diff", post(diff))
        .layer(DefaultBodyLimit::max(MAX_BYTES))
        .with_state(Arc::new(Semaphore::new(4)))
}

pub fn address(value: &str) -> Result<SocketAddr, &'static str> {
    let addr: SocketAddr = value
        .parse()
        .map_err(|_| "Expected a numeric IP and port")?;
    if !addr.ip().is_loopback() {
        return Err("TRACE_DIFF_ADDR must use loopback");
    }
    Ok(addr)
}

fn asset(bytes: Arc<str>, mime: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            ),
        ],
        bytes.to_string(),
    )
        .into_response()
}

/// Only these three paths are exposed. User input never reaches filesystem APIs.
pub fn with_ui(root: &Path) -> std::io::Result<Router> {
    let mut router = api();
    for (route, name, mime) in [
        ("/", "index.html", "text/html; charset=utf-8"),
        ("/app.js", "app.js", "text/javascript; charset=utf-8"),
        ("/app.css", "app.css", "text/css; charset=utf-8"),
    ] {
        let data: Arc<str> = std::fs::read_to_string(root.join(name))?.into();
        router = router.route(route, get(move || async move { asset(data, mime) }));
    }
    Ok(router)
}
