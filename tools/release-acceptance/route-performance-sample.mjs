#!/usr/bin/env node
// Run on the host with the existing file-backed token:
// MFC_PERF_ALLOWED_ORIGINS=http://<host>:1211 MFC_PERF_BASE_URL=http://<host>:1211 MFC_ACCESS_TOKEN_FILE=/mnt/user/appdata/media-codec-dashboard/secrets/app_access_token MFC_PERF_SAMPLES=3 node tools/release-acceptance/route-performance-sample.mjs

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const TOOL_VERSION = "mfc-route-performance-2026.10.1";
// Candidate budgets are rounded above the largest observed serial baseline
// sample, with headroom for cold/warm and upstream variance. They are route-
// level acceptance proposals, not a claim that a small sample establishes an SLO.
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  "http://127.0.0.1:1211",
]);
export const ROUTES = Object.freeze([
  { id: "overview", path: "/api/platform/overview?limit=24", p95BudgetMs: 1500, maxBudgetMs: 2500 },
  { id: "films", path: "/api/platform/films?limit=25&offset=0", p95BudgetMs: 1500, maxBudgetMs: 2500 },
  { id: "series", path: "/api/platform/series?limit=25&includeItems=false", p95BudgetMs: 1400, maxBudgetMs: 2200 },
  { id: "quality", path: "/api/platform/quality?limit=25&offset=0", p95BudgetMs: 1000, maxBudgetMs: 1600 },
  { id: "operations", path: "/api/operations", p95BudgetMs: 300, maxBudgetMs: 600 },
  { id: "operations-tdarr", path: "/api/operations/tdarr", p95BudgetMs: 1100, maxBudgetMs: 1800 },
]);

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export function validateBaseUrl(value, allowedOrigins = DEFAULT_ALLOWED_ORIGINS) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error("MFC_PERF_BASE_URL must be a valid absolute URL"); }
  if (!new Set(["http:", "https:"]).has(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("MFC_PERF_BASE_URL must contain only an allowed HTTP(S) origin");
  }
  const allowed = new Set(allowedOrigins.map((origin) => new URL(origin).origin));
  if (!allowed.has(url.origin)) throw new Error("MFC_PERF_BASE_URL origin is not allowlisted");
  return url.origin;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)];
}

export function summarize(values) {
  if (!values.length) return { p50: null, p95: null, max: null };
  return {
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: Math.max(...values),
  };
}

export function routeResult(route, samples, requestedSamples, revisionStable = true) {
  const successful = samples.filter((sample) => sample.ok);
  const latencyMs = summarize(successful.map((sample) => sample.durationMs));
  const bodyBytes = summarize(successful.map((sample) => sample.bodyBytes));
  const failureCount = samples.length - successful.length;
  const complete = samples.length === requestedSamples && failureCount === 0 && successful.length === requestedSamples;
  const budgetPass = complete && latencyMs.p95 <= route.p95BudgetMs && latencyMs.max <= route.maxBudgetMs;
  return {
    id: route.id,
    path: route.path,
    requestedSamples,
    sampleCount: successful.length,
    failureCount,
    state: successful.length === 0 ? "unknown" : complete ? "measured" : "partial",
    budgetStatus: !complete || !revisionStable ? "unknown" : budgetPass ? "pass" : "fail",
    budget: { p95Ms: route.p95BudgetMs, maxMs: route.maxBudgetMs },
    latencyMs,
    bodyBytes,
    samples: samples.map(({ ok, status, durationMs, bodyBytes: bytes, error, serverTimingMs }) => ({
      ok, status, durationMs, bodyBytes: bytes, ...(error ? { error } : {}), ...(serverTimingMs ? { serverTimingMs } : {}),
    })),
  };
}

async function getJson({ baseUrl, path, authorization, timeoutMs, fetchImpl = fetch }) {
  const started = performance.now();
  let status = null;
  let bodyBytes = null;
  try {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: "GET",
      headers: { accept: "application/json", authorization, "user-agent": `${TOOL_VERSION}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    bodyBytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bodyBytes += chunk.length;
      if (bodyBytes > MAX_BODY_BYTES) throw new Error("response exceeds 2 MiB limit");
      chunks.push(chunk);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!(response.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
      throw new Error("expected application/json");
    }
    if (!response.headers.get("x-request-id")) throw new Error("missing X-Request-Id");
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("expected a JSON object");
    return {
      ok: true,
      status: response.status,
      durationMs: performance.now() - started,
      bodyBytes,
      serverTimingMs: parseServerTiming(response.headers.get("server-timing")),
      payload,
    };
  } catch (error) {
    return {
      ok: false,
      status,
      durationMs: performance.now() - started,
      bodyBytes,
      error: error instanceof Error ? error.message : String(error),
      payload: null,
    };
  }
}

// Keep only known numeric stage durations, never arbitrary upstream header text.
export function parseServerTiming(value) {
  const stages = {};
  for (const part of (value ?? "").split(",")) {
    const match = /^\s*(quality|outcomes|projection|backups|operations|connection|runtime|overview);dur=(\d+(?:\.\d+)?)\s*$/.exec(part);
    if (match && Number.isFinite(Number(match[2]))) stages[match[1]] = Number(match[2]);
  }
  return stages;
}

function sourceRevision(result) {
  const revision = result.payload?.revision;
  return typeof revision === "string" && /^[0-9a-f]{40,64}$/i.test(revision) ? revision : null;
}

export async function sampleRouteSet({ baseUrl, authorization, samples = 3, timeoutMs = DEFAULT_TIMEOUT_MS, routes = ROUTES, fetchImpl = fetch }) {
  const before = await getJson({ baseUrl, path: "/api/runtime", authorization, timeoutMs, fetchImpl });
  const revisionBefore = before.ok ? sourceRevision(before) : null;
  const reports = [];
  for (const route of routes) {
    const measurements = [];
    for (let index = 0; index < samples; index += 1) {
      const result = await getJson({ baseUrl, path: route.path, authorization, timeoutMs, fetchImpl });
      measurements.push({
        ok: result.ok,
        status: result.status,
        durationMs: Math.round(result.durationMs * 100) / 100,
        bodyBytes: result.bodyBytes,
        ...(result.serverTimingMs && Object.keys(result.serverTimingMs).length ? { serverTimingMs: result.serverTimingMs } : {}),
        ...(result.error ? { error: result.error } : {}),
      });
    }
    reports.push(routeResult(route, measurements, samples));
  }
  const after = await getJson({ baseUrl, path: "/api/runtime", authorization, timeoutMs, fetchImpl });
  const revisionAfter = after.ok ? sourceRevision(after) : null;
  const revisionStable = Boolean(revisionBefore && revisionAfter && revisionBefore === revisionAfter);
  if (!revisionStable) {
    for (const report of reports) report.budgetStatus = "unknown";
  }
  const allPass = revisionStable && reports.every((report) => report.state === "measured" && report.budgetStatus === "pass");
  return {
    toolVersion: TOOL_VERSION,
    observedAt: new Date().toISOString(),
    sourceRevision: { before: revisionBefore, after: revisionAfter, stable: revisionStable },
    requestedSamples: samples,
    sampleOrder: "serial, routes in listed order",
    bodySizeDefinition: "decoded response body bytes consumed by fetch",
    result: allPass ? "pass" : "incomplete-or-budget-failed",
    routes: reports,
  };
}

async function main() {
  const allowedOrigins = process.env.MFC_PERF_ALLOWED_ORIGINS
    ? process.env.MFC_PERF_ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  const baseUrl = validateBaseUrl(process.env.MFC_PERF_BASE_URL ?? "http://127.0.0.1:1211", allowedOrigins);
  const tokenFile = process.env.MFC_ACCESS_TOKEN_FILE ?? "";
  const sampleCount = Number(process.env.MFC_PERF_SAMPLES ?? "3");
  const timeoutMs = Number(process.env.MFC_PERF_TIMEOUT_MS ?? String(DEFAULT_TIMEOUT_MS));
  if (!tokenFile) throw new Error("MFC_ACCESS_TOKEN_FILE is required for authenticated performance sampling");
  if (!Number.isInteger(sampleCount) || sampleCount < 3 || sampleCount > 5) throw new Error("MFC_PERF_SAMPLES must be 3, 4, or 5");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) throw new Error("MFC_PERF_TIMEOUT_MS must be between 1000 and 120000 milliseconds");
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (!token) throw new Error("MFC_ACCESS_TOKEN_FILE is empty");
  const report = await sampleRouteSet({ baseUrl, authorization: `Bearer ${token}`, samples: sampleCount, timeoutMs });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.result !== "pass") process.exitCode = 1;
}

if (process.argv[1] === "-" || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "performance sample failed");
    process.exitCode = 2;
  });
}
