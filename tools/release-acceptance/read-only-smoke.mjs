#!/usr/bin/env node

import { readFile } from "node:fs/promises";

const baseUrl = (process.env.MFC_BASE_URL ?? "http://127.0.0.1:1211").replace(/\/$/, "");
const timeoutMs = Number(process.env.MFC_SMOKE_TIMEOUT_MS ?? "10000");
const tokenFile = process.env.MFC_ACCESS_TOKEN_FILE ?? "";

if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
  console.error("MFC_SMOKE_TIMEOUT_MS must be between 1000 and 120000 milliseconds.");
  process.exit(2);
}

let authorization = null;
if (tokenFile) {
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (!token) {
    console.error("MFC_ACCESS_TOKEN_FILE is empty.");
    process.exit(2);
  }
  authorization = `Bearer ${token}`;
}

const publicChecks = [
  ["liveness", "/api/health/live"],
  ["health", "/api/health"],
];

const authenticatedChecks = [
  ["readiness", "/api/health/ready"],
  ["overview", "/api/platform/overview?limit=1"],
  ["films", "/api/platform/films?limit=1"],
  ["series", "/api/platform/series?limit=1&includeItems=false"],
  ["priorities", "/api/platform/priorities?limit=1"],
  ["settings", "/api/platform/settings"],
];

async function probe(label, path, authenticated) {
  const startedAt = performance.now();
  const headers = {
    accept: "application/json",
    "user-agent": "media-fidelity-control-release-smoke/1",
  };
  if (authenticated && authorization) headers.authorization = authorization;

  let response;
  let payload;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Bound the decoded body too, including chunked responses, and keep its
    // consumption inside the timeout/error boundary. Never print media data.
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 2 * 1024 * 1024) throw new Error("response exceeds 2 MiB limit");
      chunks.push(chunk);
    }
    if (response.ok) {
      try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { throw new Error("invalid JSON response"); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("expected a JSON object");
      if (payload.ok === false || ["degraded", "unhealthy", "not-ready", "error"].includes(payload.status)) {
        throw new Error("service reports an unhealthy state");
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { label, ok: false, status: null, durationMs: Math.round(performance.now() - startedAt), reason: message };
  }

  const durationMs = Math.round(performance.now() - startedAt);
  const requestId = response.headers.get("x-request-id");
  const contentType = response.headers.get("content-type") ?? "";

  if (!response.ok) {
    return { label, ok: false, status: response.status, durationMs, reason: `HTTP ${response.status}` };
  }
  if (!contentType.toLowerCase().includes("application/json")) {
    return { label, ok: false, status: response.status, durationMs, reason: "expected application/json" };
  }
  if (!requestId) {
    return { label, ok: false, status: response.status, durationMs, reason: "missing X-Request-Id" };
  }

  return { label, ok: true, status: response.status, durationMs, reason: null };
}

const checks = [...publicChecks.map((item) => [...item, false])];
if (authorization) {
  checks.push(...authenticatedChecks.map((item) => [...item, true]));
} else {
  console.log("No MFC_ACCESS_TOKEN_FILE supplied: authenticated read-only route checks are skipped.");
}

const results = [];
for (const [label, path, authenticated] of checks) {
  results.push(await probe(label, path, authenticated));
}

for (const result of results) {
  const status = result.status ?? "network-error";
  const suffix = result.reason ? ` - ${result.reason}` : "";
  console.log(`${result.ok ? "PASS" : "FAIL"} ${result.label}: ${status} (${result.durationMs} ms)${suffix}`);
}

const failed = results.filter((result) => !result.ok);
if (failed.length > 0) {
  console.error(`Read-only release smoke failed: ${failed.length}/${results.length} checks failed.`);
  process.exitCode = 1;
} else {
  console.log(`Read-only release smoke passed: ${results.length}/${results.length} checks passed.`);
}
