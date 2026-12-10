import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_ALLOWED_ORIGINS, ROUTES, routeResult, summarize, validateBaseUrl, parseServerTiming } from "./route-performance-sample.mjs";

const script = new URL("./route-performance-sample.mjs", import.meta.url);
const revision = "ab".repeat(20);

test("stage diagnostics retain numeric known timings without arbitrary header contents", () => {
  assert.deepEqual(parseServerTiming('quality;dur=401.2, outcomes;dur=300, projection;dur=101.2, runtime;dur=15, private-path;desc="secret", operations;dur=Infinity, backups;dur=-1'), { quality: 401.2, outcomes: 300, projection: 101.2, runtime: 15 });
  assert.deepEqual(parseServerTiming("overview;dur=88.4"), { overview: 88.4 });
  assert.deepEqual(parseServerTiming(null), {});
  const report = routeResult(ROUTES[3], [{ ok: true, status: 200, durationMs: 500, bodyBytes: 10, serverTimingMs: { quality: 401.2 } }], 1);
  assert.deepEqual(report.samples[0].serverTimingMs, { quality: 401.2 });
});

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected test server address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function runSampler(env) {
  const child = spawn(process.execPath, [fileURLToPath(script)], {
    env: { ...process.env, MFC_PERF_SAMPLES: "3", MFC_PERF_TIMEOUT_MS: "3000", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

test("percentiles use nearest rank and route summaries distinguish incomplete evidence", () => {
  assert.deepEqual(summarize([9, 1, 5]), { p50: 5, p95: 9, max: 9 });
  assert.deepEqual(summarize([]), { p50: null, p95: null, max: null });
  const partial = routeResult(ROUTES[0], [
    { ok: true, status: 200, durationMs: 100, bodyBytes: 40 },
    { ok: false, status: null, durationMs: 3000, bodyBytes: null, error: "timeout" },
  ], 3);
  assert.equal(partial.state, "partial");
  assert.equal(partial.sampleCount, 1);
  assert.equal(partial.failureCount, 1);
  assert.equal(partial.budgetStatus, "unknown");
  assert.deepEqual(partial.latencyMs, { p50: 100, p95: 100, max: 100 });
  const unknown = routeResult(ROUTES[0], [{ ok: false, status: null, durationMs: 1, bodyBytes: null, error: "offline" }], 3);
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.budgetStatus, "unknown");
});

test("origin validation requires exact allowlisted HTTP(S) origin", () => {
  assert.equal(validateBaseUrl(DEFAULT_ALLOWED_ORIGINS[0]), DEFAULT_ALLOWED_ORIGINS[0]);
  assert.throws(() => validateBaseUrl("http://example.invalid:1211"), /not allowlisted/);
  assert.throws(() => validateBaseUrl("http://user:secret@127.0.0.1:1211"), /only an allowed/);
  assert.throws(() => validateBaseUrl("http://127.0.0.1:1211/api"), /only an allowed/);
});

test("live sampler uses serial GETs, records response sizes, and never prints token or payload", async () => {
  const token = "test-only-route-sampler-secret";
  const sentinel = "private-media-payload-must-not-be-printed";
  const paths = [];
  const methods = [];
  let active = 0;
  let maxActive = 0;
  const server = await listen(async (req, res) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    methods.push(req.method);
    paths.push(req.url);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    res.writeHead(200, { "content-type": "application/json", "x-request-id": "sample" });
    res.end(JSON.stringify(req.url === "/api/runtime"
      ? { revision }
      : { sampleData: sentinel, route: req.url }));
  });
  const directory = await mkdtemp(join(tmpdir(), "mfc-route-performance-"));
  const tokenFile = join(directory, "token");
  await writeFile(tokenFile, `${token}\n`, { mode: 0o600 });
  try {
    const result = await runSampler({
      MFC_PERF_BASE_URL: server.origin,
      MFC_PERF_ALLOWED_ORIGINS: server.origin,
      MFC_ACCESS_TOKEN_FILE: tokenFile,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.sourceRevision, { before: revision, after: revision, stable: true });
    assert.equal(report.routes.length, ROUTES.length);
    assert.ok(report.routes.every((route) => route.state === "measured" && route.sampleCount === 3));
    assert.ok(report.routes.every((route) => route.bodyBytes.p50 > 0));
    assert.ok(methods.every((method) => method === "GET"));
    assert.equal(maxActive, 1);
    assert.equal(paths.length, 2 + ROUTES.length * 3);
    assert.equal(paths[0], "/api/runtime");
    assert.equal(paths.at(-1), "/api/runtime");
    assert.equal(result.stdout.includes(token), false);
    assert.equal(result.stderr.includes(token), false);
    assert.equal(result.stdout.includes(sentinel), false);
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("revision change invalidates route budgets", async () => {
  const revisions = ["a1".repeat(20), "b2".repeat(20)];
  let runtimeCalls = 0;
  const fetchImpl = async (url) => {
    const isRuntime = new URL(url).pathname === "/api/runtime";
    const payload = isRuntime ? { revision: revisions[runtimeCalls++] } : { ok: true };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json", "x-request-id": "test" },
    });
  };
  const { sampleRouteSet } = await import("./route-performance-sample.mjs");
  const report = await sampleRouteSet({
    baseUrl: "http://127.0.0.1:1211",
    authorization: "Bearer ignored-test-token",
    samples: 3,
    routes: [ROUTES[0]],
    fetchImpl,
  });
  assert.equal(report.sourceRevision.stable, false);
  assert.equal(report.routes[0].state, "measured");
  assert.equal(report.routes[0].budgetStatus, "unknown");
  assert.equal(report.result, "incomplete-or-budget-failed");
});
