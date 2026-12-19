use std::{
    env,
    error::Error,
    fs::File,
    io::{self, Read},
    path::PathBuf,
};
use trace_diff::{compare, server, MAX_BYTES};

const USAGE: &str = "trace-diff [serve | api | compare <path|-> | --help]";

fn read_trace(reader: impl Read) -> Result<(), Box<dyn Error>> {
    let mut bytes = Vec::new();
    reader.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err("Input exceeds 1 MiB".into());
    }
    let req = serde_json::from_slice(&bytes).map_err(|err| {
        format!(
            "Invalid trace at line {}, column {}",
            err.line(),
            err.column()
        )
    })?;
    let report = compare(&req)?;
    serde_json::to_writer_pretty(io::stdout().lock(), &report)?;
    println!();
    Ok(())
}

async fn run() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let cmd = args.next().unwrap_or_else(|| "serve".into());
    let file = args.next();
    if args.next().is_some() {
        return Err(USAGE.into());
    }
    let ui = match (cmd.as_str(), file.as_deref()) {
        ("compare", Some("-")) => return read_trace(io::stdin().lock()),
        ("compare", Some(path)) => return read_trace(File::open(path)?),
        ("--help" | "-h", None) => {
            println!("{USAGE}");
            return Ok(());
        }
        ("serve", None) => true,
        ("api", None) => false,
        _ => return Err(USAGE.into()),
    };
    let raw = match env::var("TRACE_DIFF_ADDR") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => "127.0.0.1:8088".to_owned(),
        Err(err) => return Err(err.into()),
    };
    let addr = server::address(&raw)?;
    let app = if ui {
        let dir = env::var_os("TRACE_DIFF_UI")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("frontend/dist"));
        server::with_ui(&dir).map_err(|err| {
            format!(
                "Cannot load {} ({err}). Run npm --prefix frontend run build",
                dir.display()
            )
        })?
    } else {
        server::api()
    };
    let listener = tokio::net::TcpListener::bind(addr).await?;
    eprintln!("Listening on http://{}", listener.local_addr()?);
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    if let Err(err) = run().await {
        eprintln!("{err}");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
