#!/usr/bin/env node

import { readFile } from "node:fs/promises";

const baseUrl = (process.env.MFC_BASE_URL ?? "http://127.0.0.1:1211").replace(/\/$/, "");
const timeoutMs = Number(process.env.MFC_SMOKE_TIMEOUT_MS ?? "10000");
const tokenFile = process.env.MFC_ACCESS_TOKEN_FILE ?? "";
const expectedRevision = (process.env.MFC_EXPECTED_REVISION ?? "").trim();
const requireAutomation = /^(1|true|yes)$/i.test(process.env.MFC_REQUIRE_AUTOMATION ?? "false");
const staleAfterMs = Number(process.env.MFC_QUEUE_STALE_AFTER_MS ?? String(20 * 60_000));

if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
  console.error("MFC_SMOKE_TIMEOUT_MS must be between 1000 and 120000 milliseconds.");
  process.exit(2);
}
if (!Number.isInteger(staleAfterMs) || staleAfterMs < 60_000 || staleAfterMs > 24 * 60 * 60_000) {
  console.error("MFC_QUEUE_STALE_AFTER_MS must be between 60000 and 86400000 milliseconds.");
  process.exit(2);
}
if (!tokenFile) {
  console.error("MFC_ACCESS_TOKEN_FILE is required for operational acceptance.");
  process.exit(2);
}
if (!expectedRevision || !/^[0-9a-f]{40,64}$/i.test(expectedRevision)) {
  console.error("MFC_EXPECTED_REVISION must contain the exact 40-64 character deployed Git revision.");
  process.exit(2);
}

const token = (await readFile(tokenFile, "utf8")).trim();
if (!token) {
  console.error("MFC_ACCESS_TOKEN_FILE is empty.");
  process.exit(2);
}
const authorization = `Bearer ${token}`;

async function readJson(label, path, authenticated = true) {
  const startedAt = performance.now();
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(authenticated ? { authorization } : {}),
        "user-agent": "media-fidelity-control-operational-acceptance/1",
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) throw new Error("response exceeds 2 MiB limit");
      chunks.push(chunk);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!(response.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
      throw new Error("expected application/json");
    }
    if (!response.headers.get("x-request-id")) throw new Error("missing X-Request-Id");
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("expected a JSON object");
    return { label, payload, durationMs: Math.round(performance.now() - startedAt), error: null };
  } catch (error) {
    return {
      label,
      payload: null,
      durationMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const [readiness, runtime, operations, tdarr] = await Promise.all([
  readJson("readiness", "/api/health/ready", false),
  readJson("runtime", "/api/runtime"),
  readJson("operations", "/api/operations"),
  readJson("tdarr", "/api/operations/tdarr"),
]);

const checks = [];
function check(label, ok, detail) {
  checks.push({ label, ok: Boolean(ok), detail });
}

for (const result of [readiness, runtime, operations, tdarr]) {
  check(`${result.label} endpoint`, result.error === null, result.error ?? `${result.durationMs} ms`);
}

if (readiness.payload) {
  check("runtime ready", readiness.payload.ready === true && readiness.payload.status === "ready", `status=${readiness.payload.status ?? "missing"}`);
}
if (runtime.payload) {
  check("runtime revision", runtime.payload.revision === expectedRevision, `expected=${expectedRevision} actual=${runtime.payload.revision ?? "missing"}`);
}

if (operations.payload) {
  const backups = Array.isArray(operations.payload.backups) ? operations.payload.backups : [];
  const validBackups = backups.filter((backup) => backup?.valid === true);
  check("verified recovery point", validBackups.length > 0, `${validBackups.length}/${backups.length} valid backup(s)`);
  check("full sync not running", operations.payload.sync?.running !== true, operations.payload.sync?.running ? "full sync still running" : "idle");
}

if (tdarr.payload) {
  check("Tdarr configured", tdarr.payload.configured === true, `configured=${String(tdarr.payload.configured)}`);
  check("Tdarr reachable", tdarr.payload.reachable === true, tdarr.payload.error ?? `reachable=${String(tdarr.payload.reachable)}`);
  check("quality reporter Flow ready", tdarr.payload.qualityReporting?.ready === true, tdarr.payload.qualityReporting?.error ?? "quality gate not ready");

  const queue = Array.isArray(tdarr.payload.queue) ? tdarr.payload.queue : [];
  const active = queue.filter((item) => !["completed", "failed"].includes(item?.status));
  const now = Date.now();
  const stale = active.filter((item) => {
    const observedAt = Date.parse(item?.lastCheckedAt ?? item?.submittedAt ?? "");
    return Number.isFinite(observedAt) && now - observedAt > staleAfterMs;
  });
  const unknown = active.filter((item) => item?.status === "unknown");
  check("no unknown queue ownership", unknown.length === 0, `${unknown.length} unknown active item(s)`);
  check("no stale queue ownership", stale.length === 0, `${stale.length} stale active item(s)`);

  const automation = tdarr.payload.automation;
  if (requireAutomation) check("automation enabled", automation?.enabled === true, `enabled=${String(automation?.enabled)}`);
  if (automation?.enabled) {
    check("automation has no current blocker", !automation.lastError, automation.lastError ?? "no blocker");
    check("destination storage measured safe", automation.storage?.safe === true && Number.isFinite(automation.storage?.availableBytes),
      `safe=${String(automation.storage?.safe)} available=${automation.storage?.availableBytes ?? "missing"}`);
    const nodes = Array.isArray(tdarr.payload.nodes) ? tdarr.payload.nodes : [];
    const workers = nodes.filter((node) => !node?.paused).reduce((sum, node) => sum + Number(node?.workers ?? 0), 0);
    check("usable Tdarr worker", workers > 0, `${workers} usable worker(s)`);
  }
}

for (const result of [readiness, runtime, operations, tdarr]) {
  console.log(`${result.error ? "FAIL" : "PASS"} ${result.label}: ${result.error ?? `${result.durationMs} ms`}`);
}
for (const item of checks) console.log(`${item.ok ? "PASS" : "FAIL"} ${item.label}: ${item.detail}`);

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`Operational acceptance failed: ${failed.length}/${checks.length} invariant checks failed.`);
  process.exitCode = 1;
} else {
  console.log(`Operational acceptance passed: ${checks.length}/${checks.length} invariant checks passed for ${expectedRevision}.`);
}
