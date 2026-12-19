# trace-diff

[![CI](https://github.com/mekala27-45/trace-diff/actions/workflows/ci.yml/badge.svg)](https://github.com/mekala27-45/trace-diff/actions/workflows/ci.yml)

I built this to find the first call that changed between two agent runs. A retry can shift every step after it. Comparing row numbers then makes a single change look like a dozen regressions.

Trace Diff aligns two ordered traces, shows the calls that appeared or disappeared, and lets you replay the comparison one row at a time. The Rust CLI and the React workbench use the same comparison engine. Replay reads recorded metadata and never calls the tools.

![Checkout flow showing a timed-out inventory check, a retry and a missing coupon validation](docs/checkout.jpg)

## Run the example

Use Rust with rustup and Node.js 24 with npm. Clone the project, then run the build from its root.

```sh
git clone https://github.com/mekala27-45/trace-diff.git
cd trace-diff
npm --prefix frontend ci
npm --prefix frontend run build
cargo run --locked -- serve
```

Open [127.0.0.1:8088](http://127.0.0.1:8088). The [checkout example](examples/checkout.json) loads automatically. On Windows PowerShell, use `npm.cmd` if script execution is restricted.

1. Select **Regressions** and press **Replay**. The inventory call times out and the shipping quote takes 320 ms longer.
2. Change the latency threshold to **320** and press **Apply**. Only the inventory failure remains. A delay equal to the threshold passes.
3. Choose **Step ID** to see why the fourth call changes. In this example the retry takes the numeric position previously occupied by coupon validation.

**Import traces** accepts a JSON file or pasted JSON. **Export JSON** saves the complete report, including rows hidden by filters. The input goes to a local HTTP server. The application keeps no database or history. Reports include tool names, so use sanitized labels when sharing them.

## Compare from a terminal

The CLI and API-only mode work without Node.js. Use `-` in place of a file path to read stdin. A successful comparison exits with code 0 even when it finds regressions. Invalid input exits nonzero.

```sh
cargo run --locked --quiet -- compare examples/checkout.json
```

The example produces this `summary` object alongside the aligned rows.

```json
{
  "matched": 6,
  "changed": 4,
  "added": 1,
  "removed": 1,
  "regressions": 2,
  "baseline_ms": 1044,
  "candidate_ms": 2121,
  "delta_ms": 1077
}
```

The totals sum each side independently, including unpaired calls. They measure accumulated step time. Overlapping calls can make that number larger than elapsed time.

## Input and matching rules

```json
{
  "mode": "tool",
  "threshold_ms": 250,
  "baseline": [{"index": 1, "tool": "cart.read", "latency_ms": 118, "status": "ok"}],
  "candidate": [{"index": 2, "tool": "cart.read", "latency_ms": 88, "status": "ok"}]
}
```

| Mode | When to use it | Behavior |
| --- | --- | --- |
| `tool` (default) | Insertions can renumber later calls | Align the longest common subsequence of exact tool names. Equal names match immediately. If two paths tie, emit a removal first. |
| `index` | Step IDs are stable across runs | Merge the sorted IDs. At the same ID, a renamed tool is a change. |

Repeated tool names can be ambiguous. For `[read, read]` against `[read]`, tool mode pairs the first read. Use stable IDs when the distinction matters. A moved tool can appear as a removal and an addition.

- Each side accepts 0 to 1,000 steps. Indices must strictly increase. Gaps are allowed. The request must fit in 1 MiB.
- `index`, `latency_ms` and `threshold_ms` are unsigned 32-bit integers. The default threshold is 250 ms. Tool names are case-sensitive, 1 to 128 UTF-8 bytes, with no surrounding whitespace or control characters.
- Status must be `ok`, `error`, `timeout` or `skipped`. Unknown fields are rejected. Omit prompts, arguments and outputs.
- A matched call is changed if its tool, status or latency differs. It counts as one regression when `ok` becomes another status, or when candidate latency exceeds baseline latency by more than the threshold. An unpaired row has a null latency delta.

## HTTP interface

Start the API alone with `cargo run --locked -- api`. Check `GET /health` or send the same JSON to `POST /api/diff`.

```sh
curl -sS -H "Content-Type: application/json" --data-binary @examples/checkout.json http://127.0.0.1:8088/api/diff
```

Use `curl.exe` in Windows PowerShell. `TRACE_DIFF_ADDR` sets a numeric loopback address and port. `TRACE_DIFF_UI` overrides the default `frontend/dist` asset directory in serve mode.

| HTTP status | Meaning |
| --- | --- |
| 400 / 415 | Malformed JSON or missing JSON content type |
| 413 / 422 | Body too large or invalid trace |
| 503 | All four comparison slots are busy |

## Implementation and checks

[Alignment](src/align.rs) takes O(n + m) time in index mode. Tool mode takes O(nm) time and stores at most 1,002,001 two-byte scores. [Axum](src/server.rs) runs comparisons off the async executor. [React](frontend/src/app.tsx) manages selection, filters and replay. An import or alignment change resets playback.

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo build --locked
npm --prefix frontend ci
npm --prefix frontend run build
npm --prefix frontend test
```

The browser tests use installed Google Chrome and an ephemeral loopback port. The [alignment tests](tests/comparison.rs) enumerate all 961 pairs of traces of length zero through four over two tool names and check the match count against a brute-force oracle. The [transport tests](tests/transport.rs) check the HTTP, file and stdin paths. The [browser tests](frontend/tests/workbench.test.mjs) exercise the compiled server and UI together.
