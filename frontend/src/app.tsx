import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import sample from "../../examples/checkout.json";
import { compare, download, explain, format, include, maxBytes, signed, stepName } from "./diff";
import type { Filter, Input, Mode, Report, Row, Step } from "./diff";
import "./app.css";

const paths = {
  import: "M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
  export: "M12 3v13m-5-5 5 5 5-5M4 15v5h16v-5",
  play: "M6 4v16l13-8z",
  pause: "M8 5v14M16 5v14",
  back: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
  close: "M6 6l12 12M18 6 6 18",
  reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
  alert: "m12 3 10 17H2zM12 9v4m0 3v.3",
  arrow: "M3 12h17m-6-6 6 6-6 6",
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

const message = (e: unknown) => e instanceof Error ? e.message : "Unexpected error";
const padded = (n: number) => String(n).padStart(2, "0");

function ImportDialog({ input, onClose, onSubmit }: {
  input: Input;
  onClose: () => void;
  onSubmit: (input: Input) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(JSON.stringify(input, null, 2));
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function readFile(file?: File) {
    if (!file) return;
    setError("");
    setWaiting(true);
    try {
      if (file.size > maxBytes) throw new Error("Choose a JSON file of 1 MiB or less.");
      setSource(await file.text());
    } catch (err) {
      setError(message(err));
    } finally {
      setWaiting(false);
    }
  }

  async function submit() {
    setWaiting(true);
    setError("");
    try {
      if (new Blob([source]).size > maxBytes) throw new Error("Input exceeds 1 MiB.");
      const data: unknown = JSON.parse(source);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a trace pair object.");
      await onSubmit(data as Input);
    } catch (err) {
      setError(err instanceof SyntaxError ? "Invalid JSON. Check brackets, commas and double quotes." : message(err));
    } finally {
      setWaiting(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="import-title" onCancel={e => {
    e.preventDefault();
    if (!waiting) onClose();
  }}>
    <div className="line"><h2 id="import-title">Import traces</h2>
      <button disabled={waiting} onClick={onClose} aria-label="Close"><Icon name="close" /></button>
    </div>
    <p>Paste a pair of JSON arrays under <code>baseline</code> and <code>candidate</code>.
      Each accepts up to 1,000 steps. Only include tool names, indices, statuses and latency.</p>
    <input type="file" accept=".json,application/json" aria-label="Choose JSON file"
      disabled={waiting} onChange={e => void readFile(e.currentTarget.files?.[0])} />
    <textarea aria-label="Trace JSON" spellCheck={false} value={source} disabled={waiting}
      onChange={e => { setSource(e.target.value); setError(""); }} />
    {error && <p role="alert">{error}</p>}
    <div className="line"><button disabled={waiting} onClick={() => {
      setSource(JSON.stringify(sample, null, 2)); setError("");
    }}>Use example JSON</button>
      <button className="primary" disabled={waiting} onClick={() => void submit()}>Compare traces</button>
    </div>
  </dialog>;
}

function Summary({ report }: { report: Report }) {
  const s = report.summary;
  return <section className="summary" aria-label="Comparison totals">
    <div className="totals">
      <span>Summed latency</span>
      <div className="group">
        <strong>{format(s.baseline_ms)}<small> ms</small></strong><Icon name="arrow" />
        <strong>{format(s.candidate_ms)}<small> ms</small></strong>
        <b className={s.delta_ms > 0 ? "slower" : s.delta_ms < 0 ? "faster" : ""}>{signed(s.delta_ms)} ms</b>
      </div>
    </div>
    <div className="reg"><span>Regressions</span><strong>{s.regressions}</strong></div>
    <div><span>Matched</span><strong>{s.matched}</strong></div>
    <div><span>Added</span><strong>{s.added}</strong></div>
    <div><span>Removed</span><strong>{s.removed}</strong></div>
  </section>;
}

function Inspector({ row, number, threshold }: { row: Row; number: number; threshold: number }) {
  const value = (step: Step | null, field: keyof Step) => {
    if (!step) return <span aria-label="Absent">–</span>;
    if (field === "latency_ms") return format(step.latency_ms) + " ms";
    if (field === "status") return <span className={"status " + step.status}>{step.status}</span>;
    return step[field];
  };
  const fields = [["index", "Step ID"], ["tool", "Tool"], ["status", "Status"], ["latency_ms", "Latency"]] as const;
  return <aside aria-label="Step details" className="panel inspector">
    <div className="line"><h2>Step details</h2><code>{padded(number)}</code></div>
    <div className="detail">
      <div className="line"><h3>{stepName(row)}</h3>
        <span className={"badge " + (row.regression ? "regression" : row.kind)}>
          {row.regression ? "regression" : row.kind}
        </span>
      </div>
      <table>
        <thead><tr><th>Field</th><th><i className="dot base" />Baseline</th><th><i className="dot cand" />Candidate</th></tr></thead>
        <tbody>{fields.map(([key, label]) =>
          <tr key={key}><th scope="row">{label}</th>
            <td>{value(row.baseline, key)}</td><td>{value(row.candidate, key)}</td></tr>)}</tbody>
      </table>
      <div className={"note" + (row.regression ? " flagged" : "")}>
        <b>{row.regression && <Icon name="alert" />}{row.regression ? "Why it was flagged" : "Comparison"}</b>
        <p>{explain(row, threshold)}</p>
      </div>
    </div>
  </aside>;
}

function Bars({ row, max }: { row: Row; max: number }) {
  return <svg className="bars" width="100%" height="24" aria-hidden="true">
    {[row.baseline, row.candidate].map((s, i) => s &&
      <rect key={i} x="0" y={i ? 13 : 3} width={100 * s.latency_ms / max + "%"} height="7" rx="2"
        className={i ? "cand" : "base"}><title>{format(s.latency_ms)} ms</title></rect>)}
  </svg>;
}

const filters: [Filter, string][] = [["all", "All steps"], ["regression", "Regressions"],
  ["changed", "Changed"], ["unchanged", "Unchanged"], ["added", "Added"], ["removed", "Removed"]];

function Workbench({ report, paused }: { report: Report; paused: boolean }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [playing, setPlaying] = useState(false);
  const [cursor, setCursor] = useState(() => Math.max(0, report.rows.findIndex(r => r.regression)));
  const rows = report.rows.map((row, i) => ({ row, number: i + 1 })).filter(x => include(x.row, filter));
  const selected = rows[cursor];
  const max = Math.max(1, ...report.rows.flatMap(r => [r.baseline?.latency_ms ?? 0, r.candidate?.latency_ms ?? 0]));
  const active = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!playing) return;
    if (paused || cursor >= rows.length - 1) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setCursor(n => n + 1), 1050);
    return () => window.clearTimeout(timer);
  }, [playing, paused, cursor, rows.length]);

  useEffect(() => {
    const button = active.current;
    const list = button?.parentElement;
    if (!button || !list) return;
    if (button.offsetTop < list.scrollTop || button.offsetTop + button.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = button.offsetTop - list.clientHeight / 2;
    }
  }, [cursor, filter]);

  function select(i: number) { setPlaying(false); setCursor(i); }
  return <div className="workspace">
    <section className="panel steps" aria-label="Step comparison">
      <div className="line toolbar">
        <div className="group"><h2>Steps</h2>
          <select aria-label="Filter steps" value={filter} onChange={e => {
            setFilter(e.target.value as Filter); select(0);
          }}>{filters.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        </div>
        <div className="group playback">
          <output aria-label="Replay position">{selected ? cursor + 1 : 0} / {rows.length}</output>
          <button aria-label="Previous step" onClick={() => select(cursor - 1)} disabled={!cursor}><Icon name="back" /></button>
          <button aria-label="Next step" onClick={() => select(cursor + 1)} disabled={cursor + 1 >= rows.length}><Icon name="next" /></button>
          <button className="replay" disabled={rows.length < 2 || paused} onClick={() => {
            if (!playing && cursor === rows.length - 1) setCursor(0);
            setPlaying(!playing);
          }}><Icon name={playing ? "pause" : "play"} />{playing ? "Pause" : "Replay"}</button>
        </div>
      </div>
      <div className="grid labels"><span>#</span><span>Tool call</span><span className="scale">Latency <small>{format(max)} ms</small></span><span>Delta</span></div>
      <div className="list">{rows.map(({ row, number }, i) => {
        const delta = row.latency_delta_ms;
        return <button key={number} ref={i === cursor ? active : undefined} className="grid step"
          aria-pressed={cursor === i} onClick={() => select(i)}>
          <span className="num">{padded(number)}</span>
          <span className="tool">{row.regression && <span className="warn" aria-label="Regression"><Icon name="alert" /></span>}
            <span>{stepName(row)}</span></span>
          <Bars row={row} max={max} />
          {delta === null ? <span className={"badge " + row.kind}>{row.kind}</span> :
            <span className={"delta " + (delta < 0 ? "gain" : delta > 0 ? "loss" : "")}>{signed(delta)} ms</span>}
        </button>;
      })}
      {!rows.length && <p className="empty">{report.rows.length ? "No steps match this filter." : "Both traces are empty."}</p>}</div>
    </section>
    {selected && <Inspector {...selected} threshold={report.threshold_ms} />}
  </div>;
}

const example = sample as Input;
function App() {
  const [input, setInput] = useState<Input>(example);
  const [report, setReport] = useState<Report>();
  const [limit, setLimit] = useState("250");
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);

  async function load(next: Input, importing = false) {
    setBusy(true);
    setError("");
    try {
      const result = await compare(next);
      setInput(next);
      setLimit(String(result.threshold_ms));
      setReport(result);
      setVersion(v => v + 1);
      setDialog(false);
    } catch (err) {
      if (importing) throw err;
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(example); }, []);
  const isExample = input.baseline === example.baseline;
  const dirty = !!report && limit !== String(report.threshold_ms);
  return <>
    <header><div className="shell line">
      <div className="brand">
        <svg viewBox="0 0 36 36" width="34" height="34" aria-hidden="true">
          <rect width="36" height="36" rx="10" fill="#19251f"/>
          <path d="M8 10h7l6 8h7M8 26h7l6-8" stroke="#e5fd92" strokeWidth="3" fill="none" strokeLinejoin="round"/>
          <circle cx="27" cy="18" r="3" fill="#e5fd92"/>
        </svg>Trace Diff
      </div>
      <div className="group actions">
        <button disabled={!report || busy} onClick={() => report && download(report)}><Icon name="export" />Export JSON</button>
        <button className="primary" disabled={busy} onClick={() => setDialog(true)}><Icon name="import" />Import traces</button>
      </div>
    </div></header>
    <main className="shell">
      <div className="line intro">
        <div><div className="group title"><h1>{isExample ? "Checkout flow" : "Imported traces"}</h1>
          {isExample ? <span className="sample">Example</span> :
            <button disabled={busy} onClick={() => void load(example)}><Icon name="reset" />Load example</button>}</div>
          <div className="legend group">
            <span><i className="dot base" />Baseline <b>{input.baseline.length}</b></span>
            <span><i className="dot cand" />Candidate <b>{input.candidate.length}</b></span>
          </div>
        </div>
        {report && <form className="group settings" onSubmit={e => {
          e.preventDefault();
          if (!busy && dirty) void load({ ...input, threshold_ms: Number(limit) });
        }}>
          <label>Align by<select aria-label="Alignment" value={report.mode} disabled={busy || dirty}
            onChange={e => void load({ ...input, mode: e.target.value as Mode })}>
            <option value="tool">Tool order</option><option value="index">Step ID</option>
          </select></label>
          <label>Latency increase above
            <span className="limit"><input type="number" aria-label="Latency threshold" min="0" max="4294967295" step="1"
              required disabled={busy} value={limit} onChange={e => setLimit(e.target.value)} />ms</span>
          </label>
          {dirty && <button className="primary" disabled={busy}>Apply</button>}
        </form>}
      </div>
      {error && <p role="alert">{error} <button onClick={() => void load(input)}>Reload last input</button></p>}
      {busy && !report && <p role="status">Comparing traces…</p>}
      {report && <>
        <Summary report={report} />
        <Workbench report={report} key={version} paused={dialog || busy} />
        <footer>Replay steps through recorded calls. No tools are executed.</footer>
      </>}
    </main>
    {dialog && <ImportDialog input={input} onClose={() => setDialog(false)} onSubmit={next => load(next, true)} />}
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);
