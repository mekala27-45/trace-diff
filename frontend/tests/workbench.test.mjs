import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../", import.meta.url));
const errors = [];
let server, browser, page, url;

before(async () => {
  const bin = process.platform === "win32" ? "trace-diff.exe" : "trace-diff";
  server = spawn(root + "target/debug/" + bin, ["serve"], {
    cwd: root, env: { ...process.env, TRACE_DIFF_ADDR: "127.0.0.1:0" }
  });
  url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server startup timeout")), 10000);
    server.once("error", reject);
    server.once("exit", code => reject(new Error("Server exited with " + code)));
    createInterface({ input: server.stderr }).on("line", line => {
      clearTimeout(timer);
      if (line.startsWith("Listening on ")) resolve(line.slice(13));
      else reject(new Error(line));
    });
  });
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
});

after(async () => {
  await browser?.close();
  server?.kill();
  assert.deepEqual(errors, []);
});

const button = name => page.getByRole("button", { name, exact: true });
const rows = () => page.locator(".step");
const current = () => page.locator(".step[aria-pressed=true]");
const inspector = () => page.getByRole("complementary", { name: "Step details" });
const filter = value => page.getByLabel("Filter steps").selectOption(value);
async function open() {
  await page.goto(url);
  await current().waitFor();
}
async function submit(input) {
  await button("Import traces").click();
  await page.getByLabel("Trace JSON").fill(JSON.stringify(input));
  await button("Compare traces").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
}

test("the built app renders the checkout fixture and exports its actual report", async () => {
  await open();
  assert.equal(await rows().count(), 8);
  assert.match(await current().innerText(), /inventory.check/);
  assert.match(await inspector().innerText(), /698 ms/);
  assert.match(await page.locator(".totals").innerText(), /1,077 ms/);
  if (process.env.TRACE_SCREENSHOT) await page.screenshot({ path: process.env.TRACE_SCREENSHOT, type: "jpeg", quality: 88, fullPage: true });
  const pending = page.waitForEvent("download");
  await button("Export JSON").click();
  const saved = await pending;
  const report = JSON.parse(await readFile(await saved.path(), "utf8"));
  assert.equal(saved.suggestedFilename(), "trace-diff.json");
  assert.equal(report.summary.regressions, 2);
  assert.equal(report.rows.length, 8);
});

test("replay advances through filtered results and stops at the last row", async () => {
  await open();
  await filter("regression");
  assert.equal(await rows().count(), 2);
  await button("Replay").click();
  await button("Pause").waitFor();
  await button("Replay").waitFor();
  assert.match(await current().innerText(), /shipping.quote/);
  assert.equal(await button("Next step").isDisabled(), true);
  await button("Previous step").click();
  assert.match(await current().innerText(), /inventory.check/);
});

test("a missing side stays absent in the inspector", async () => {
  await open();
  await filter("added");
  assert.equal(await inspector().locator("tbody tr").first().locator("td").first().innerText(), "–");
  await filter("removed");
  assert.equal(await inspector().locator("tbody tr").first().locator("td").last().innerText(), "–");
  assert.equal(await button("Replay").isDisabled(), true);
});

test("invalid JSON and server validation errors preserve the previous comparison", async () => {
  await open();
  await button("Import traces").click();
  await page.getByLabel("Trace JSON").fill("{");
  await button("Compare traces").click();
  await page.getByText(/Invalid JSON/).waitFor();
  await page.getByLabel("Trace JSON").fill('{"baseline":[]}');
  await button("Compare traces").click();
  await page.getByText(/Invalid trace schema/).waitFor();
  await button("Close").click();
  assert.equal(await rows().count(), 8);
});

test("switching modes resets the cursor and resolves repeated names deterministically", async () => {
  await open();
  const step = (index, latency_ms) => ({ index, tool: "read", status: "ok", latency_ms });
  await submit({ baseline: [step(1, 90), step(2, 10)], candidate: [step(2, 12)] });
  await page.getByText("-78 ms", { exact: true }).waitFor();
  await button("Next step").click();
  await page.getByLabel("Alignment").selectOption("index");
  await rows().nth(1).getByText("+2 ms").waitFor();
  assert.equal(await button("Previous step").isDisabled(), true);
  await page.getByLabel("Alignment").selectOption("tool");
  await current().getByText("-78 ms").waitFor();
});

test("changing the threshold recalculates flags without changing total time", async () => {
  await open();
  await page.getByLabel("Latency threshold").fill("320");
  await button("Apply").click();
  await page.locator(".reg strong").getByText("1", { exact: true }).waitFor();
  assert.match(await page.locator(".totals").innerText(), /1,077 ms/);
});

test("file import rejects oversized input and accepts a valid replacement", async () => {
  await open();
  await button("Import traces").click();
  const picker = page.getByLabel("Choose JSON file");
  await picker.setInputFiles({ name: "large.json", mimeType: "application/json", buffer: Buffer.alloc(1048577) });
  await page.getByText(/Choose a JSON file of 1 MiB or less/).waitFor();
  await picker.setInputFiles(root + "examples/checkout.json");
  await page.getByText(/Choose a JSON file of 1 MiB or less/).waitFor({ state: "hidden" });
  await button("Compare traces").click();
  await page.getByRole("heading", { name: "Imported traces" }).waitFor();
  assert.equal(await rows().count(), 8);
  await button("Load example").click();
  await page.getByRole("heading", { name: "Checkout flow" }).waitFor();
});

test("the live server exposes only the UI assets and API routes", async () => {
  const health = await page.request.get(url + "/health");
  assert.equal(await health.text(), "ok");
  const index = await page.request.get(url);
  assert.equal(index.headers()["cache-control"], "no-store");
  assert.match(index.headers()["content-security-policy"], /frame-ancestors 'none'/);
  const source = await page.request.get(url + "/src/main.rs");
  assert.equal(source.status(), 404);
  const wrongMethod = await page.request.get(url + "/api/diff");
  assert.equal(wrongMethod.status(), 405);
});

test("empty traces and untrusted names render as data on a narrow screen", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await submit({ baseline: [], candidate: [] });
  await page.getByText("Both traces are empty.").waitFor();
  assert.equal(await inspector().count(), 0);
  await submit({ baseline: [{ index: 2, tool: "<svg onload=alert(1)>", latency_ms: 1, status: "ok" }], candidate: [] });
  assert.equal(await page.locator(".tool svg").count(), 0);
  assert.match(await current().innerText(), /<svg onload=/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
