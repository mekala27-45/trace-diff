export type Mode = "tool" | "index";
export type Kind = "changed" | "unchanged" | "removed" | "added";
export type Filter = "all" | "regression" | Kind;

export interface Step {
  index: number;
  tool: string;
  status: "ok" | "timeout" | "error" | "skipped";
  latency_ms: number;
}

export interface Input {
  baseline: Step[];
  candidate: Step[];
  mode?: Mode;
  threshold_ms?: number;
}

export interface Row {
  baseline: Step | null;
  candidate: Step | null;
  kind: Kind;
  regression: boolean;
  latency_delta_ms: number | null;
  status_changed: boolean;
  tool_changed: boolean;
}

export interface Report {
  rows: Row[];
  mode: Mode;
  threshold_ms: number;
  summary: {
    baseline_ms: number;
    candidate_ms: number;
    delta_ms: number;
    matched: number;
    changed: number;
    added: number;
    removed: number;
    regressions: number;
  };
}

export const maxBytes = 1_048_576;
export const format = (n: number) => n.toLocaleString("en-US");
export const signed = (n: number) => (n > 0 ? "+" : "") + format(n);
export const stepName = (row: Row) => row.candidate?.tool ?? row.baseline!.tool;

export function include(row: Row, filter: Filter) {
  if (filter === "regression") return row.regression;
  return filter === "all" || row.kind === filter;
}

export function explain(row: Row, threshold: number) {
  if (!row.candidate) return "This call appears only in the baseline. There is no paired latency.";
  if (!row.baseline) return "This call appears only in the candidate. It contributes to the run total.";
  const notes: string[] = [];
  const a = row.baseline, b = row.candidate;
  if (row.tool_changed) notes.push("The same step ID now calls a different tool.");
  if (row.status_changed) notes.push("Status changed from " + a.status + " to " + b.status + ".");
  const delta = row.latency_delta_ms!;
  if (delta > threshold) notes.push("Latency increased by " + format(delta) + " ms, above the " + format(threshold) + " ms limit.");
  else if (delta > 0) notes.push("The latency increase is within the configured limit.");
  else if (delta < 0) notes.push("The candidate finished " + format(-delta) + " ms faster.");
  return notes.join(" ") || "Tool, status and latency are identical.";
}

export async function compare(input: Input): Promise<Report> {
  const body = JSON.stringify(input);
  if (new Blob([body]).size > maxBytes) throw new Error("The request must fit in 1 MiB.");
  const response = await fetch("/api/diff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Comparison failed.");
  return data as Report;
}

export function download(report: Report) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "trace-diff.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
