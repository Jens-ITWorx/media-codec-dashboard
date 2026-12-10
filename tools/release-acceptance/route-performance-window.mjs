#!/usr/bin/env node
// Bounded, read-only duration acceptance built on the existing route sampler.
// Example (10 minutes, three rounds):
// MFC_PERF_ALLOWED_ORIGINS=http://<host>:1211 MFC_PERF_BASE_URL=http://<host>:1211 MFC_ACCESS_TOKEN_FILE=/mnt/user/appdata/media-codec-dashboard/secrets/app_access_token MFC_PERF_EXPECTED_REVISION=<full-sha> node tools/release-acceptance/route-performance-window.mjs

import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import { DEFAULT_ALLOWED_ORIGINS, ROUTES, sampleRouteSet, validateBaseUrl } from "./route-performance-sample.mjs";

export const WINDOW_TOOL_VERSION = "mfc-route-performance-window-2026.10.1";
export const MIN_ROUNDS = 3;
export const MAX_ROUNDS = 6;
export const MIN_INTERVAL_SECONDS = 60;
export const MAX_INTERVAL_SECONDS = 600;
export const MAX_PLANNED_DURATION_SECONDS = 1800;

const REVISION_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const DEFAULT_TIMEOUT_MS = 15_000;

export function validateExpectedRevision(value) {
  if (typeof value !== "string" || !REVISION_PATTERN.test(value)) {
    throw new Error("MFC_PERF_EXPECTED_REVISION must be a full 40- to 64-character hexadecimal revision");
  }
  return value.toLowerCase();
}

export function validateWindowConfig({ rounds = 3, intervalSeconds = 300, samples = 3 } = {}) {
  if (!Number.isInteger(rounds) || rounds < MIN_ROUNDS || rounds > MAX_ROUNDS) {
    throw new Error(`MFC_PERF_WINDOW_ROUNDS must be between ${MIN_ROUNDS} and ${MAX_ROUNDS}`);
  }
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < MIN_INTERVAL_SECONDS || intervalSeconds > MAX_INTERVAL_SECONDS) {
    throw new Error(`MFC_PERF_WINDOW_INTERVAL_SECONDS must be between ${MIN_INTERVAL_SECONDS} and ${MAX_INTERVAL_SECONDS}`);
  }
  if ((rounds - 1) * intervalSeconds > MAX_PLANNED_DURATION_SECONDS) {
    throw new Error(`planned duration must not exceed ${MAX_PLANNED_DURATION_SECONDS} seconds`);
  }
  if (!Number.isInteger(samples) || samples < 3 || samples > 5) {
    throw new Error("MFC_PERF_WINDOW_SAMPLES must be 3, 4, or 5");
  }
  return { rounds, intervalSeconds, samples, plannedDurationMs: (rounds - 1) * intervalSeconds * 1000 };
}

function finiteTime(now) {
  const value = now();
  if (!Number.isFinite(value)) throw new Error("clock must return a finite timestamp in milliseconds");
  return value;
}

function sanitizeText(value, authorization) {
  let output = String(value);
  if (authorization) {
    output = output.split(authorization).join("[redacted]");
    const token = authorization.replace(/^Bearer\s+/i, "");
    if (token) output = output.split(token).join("[redacted]");
  }
  return output;
}

function sanitizeValue(value, authorization, seen = new WeakSet()) {
  if (typeof value === "string") return sanitizeText(value, authorization);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  let sanitized;
  if (Array.isArray(value)) {
    sanitized = value.map((item) => sanitizeValue(item, authorization, seen));
  } else {
    sanitized = Object.fromEntries(Object.entries(value).map(([key, item]) => [
      sanitizeText(key, authorization), sanitizeValue(item, authorization, seen),
    ]));
  }
  seen.delete(value);
  return sanitized;
}

function normalizeRevision(value) {
  return typeof value === "string" && REVISION_PATTERN.test(value) ? value.toLowerCase() : null;
}

function revisionStatus(sourceRevision, expectedRevision) {
  const before = normalizeRevision(sourceRevision?.before);
  const after = normalizeRevision(sourceRevision?.after);
  if (!before || !after) return { before, after, status: "unknown" };
  if (before !== after) return { before, after, status: "changed" };
  if (sourceRevision?.stable !== true) return { before, after, status: "unknown" };
  if (before !== expectedRevision) return { before, after, status: "unexpected" };
  return { before, after, status: "pass" };
}

function validateRoutes(routes) {
  if (!Array.isArray(routes) || routes.length === 0) throw new Error("routes must be a non-empty array");
  const ids = new Set();
  for (const route of routes) {
    if (!route || typeof route.id !== "string" || !route.id || ids.has(route.id)) {
      throw new Error("routes must have unique non-empty IDs");
    }
    if (!Number.isFinite(route.p95BudgetMs) || route.p95BudgetMs < 0
        || !Number.isFinite(route.maxBudgetMs) || route.maxBudgetMs < 0) {
      throw new Error(`route ${route.id} must have finite non-negative budgets`);
    }
    ids.add(route.id);
  }
  return routes;
}

function validateRoundRoutes(report, configuredRoutes, requestedSamples) {
  if (report?.result !== "pass" || !Array.isArray(report.routes) || report.routes.length !== configuredRoutes.length) return false;
  const expectedById = new Map(configuredRoutes.map((route) => [route.id, route]));
  const observedIds = new Set();
  for (const observed of report.routes) {
    if (!observed || typeof observed.id !== "string" || observedIds.has(observed.id)) return false;
    observedIds.add(observed.id);
    const expected = expectedById.get(observed.id);
    if (!expected || observed.path !== expected.path) return false;
    if (observed.state !== "measured" || observed.budgetStatus !== "pass"
        || observed.requestedSamples !== requestedSamples || observed.sampleCount !== requestedSamples
        || observed.failureCount !== 0) return false;
    if (observed.budget?.p95Ms !== expected.p95BudgetMs || observed.budget?.maxMs !== expected.maxBudgetMs) return false;
    const p95 = observed.latencyMs?.p95;
    const max = observed.latencyMs?.max;
    if (!Number.isFinite(p95) || !Number.isFinite(max)
        || p95 > expected.p95BudgetMs || max > expected.maxBudgetMs) return false;
  }
  return observedIds.size === expectedById.size && [...expectedById.keys()].every((id) => observedIds.has(id));
}

function summarizeWorstRoutes(rounds) {
  const aggregates = new Map();
  for (const round of rounds) {
    for (const route of round.samplerReport?.routes ?? []) {
      if (!route || typeof route.id !== "string") continue;
      const aggregate = aggregates.get(route.id) ?? {
        id: route.id,
        path: route.path ?? null,
        roundsObserved: 0,
        worstP95Ms: null,
        worstMaxMs: null,
        p95BudgetMs: route.budget?.p95Ms ?? null,
        maxBudgetMs: route.budget?.maxMs ?? null,
      };
      aggregate.roundsObserved += 1;
      const p95 = route.latencyMs?.p95;
      const max = route.latencyMs?.max;
      if (Number.isFinite(p95)) aggregate.worstP95Ms = aggregate.worstP95Ms === null ? p95 : Math.max(aggregate.worstP95Ms, p95);
      if (Number.isFinite(max)) aggregate.worstMaxMs = aggregate.worstMaxMs === null ? max : Math.max(aggregate.worstMaxMs, max);
      aggregates.set(route.id, aggregate);
    }
  }
  return [...aggregates.values()];
}

/**
 * Run one finite duration window. `sampler`, `now`, `wallNow`, and `wait` are
 * injectable so callers can test scheduling and failure paths without live
 * HTTP calls or real minute-long delays. `now` is monotonic elapsed time;
 * `wallNow` supplies calendar timestamps only.
 */
export async function runRoutePerformanceWindow({
  baseUrl,
  authorization,
  expectedRevision: expectedRevisionInput,
  rounds: roundsInput = 3,
  intervalSeconds: intervalInput = 300,
  samples: samplesInput = 3,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  routes = ROUTES,
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  sampler = sampleRouteSet,
  now = () => performance.now(),
  wallNow = Date.now,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
}) {
  const config = validateWindowConfig({ rounds: roundsInput, intervalSeconds: intervalInput, samples: samplesInput });
  const expectedRevision = validateExpectedRevision(expectedRevisionInput);
  const validatedBaseUrl = validateBaseUrl(baseUrl, allowedOrigins);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
    throw new Error("MFC_PERF_TIMEOUT_MS must be between 1000 and 120000 milliseconds");
  }
  validateRoutes(routes);
  if (typeof sampler !== "function" || typeof wait !== "function" || typeof now !== "function" || typeof wallNow !== "function") {
    throw new Error("sampler, now, wallNow, and wait must be functions");
  }

  const startedAtMs = finiteTime(now);
  const startedWallAtMs = finiteTime(wallNow);
  const collectedRounds = [];
  let stopReason = null;

  for (let index = 0; index < config.rounds; index += 1) {
    const scheduledAtMs = startedAtMs + index * config.intervalSeconds * 1000;
    if (index > 0) {
      const currentTimeMs = finiteTime(now);
      const remainingMs = Math.max(0, scheduledAtMs - currentTimeMs);
      const intervalMs = config.intervalSeconds * 1000;
      if (remainingMs > intervalMs) {
        collectedRounds.push({
          round: index + 1,
          status: "timing-invalid",
          scheduledOffsetMs: scheduledAtMs - startedAtMs,
          startedOffsetMs: null,
          completedOffsetMs: currentTimeMs - startedAtMs,
          error: "clock moved backwards beyond one configured interval",
        });
        stopReason = "clock-moved-backwards";
        break;
      }
      try {
        if (remainingMs > 0) await wait(remainingMs);
      } catch (error) {
        const failedAtMs = finiteTime(now);
        collectedRounds.push({
          round: index + 1,
          status: "missing",
          scheduledOffsetMs: scheduledAtMs - startedAtMs,
          startedOffsetMs: null,
          completedOffsetMs: failedAtMs - startedAtMs,
          error: sanitizeText(error instanceof Error ? error.message : "wait failed", authorization),
        });
        continue;
      }
    }

    const roundStartedAtMs = finiteTime(now);
    if (roundStartedAtMs < scheduledAtMs) {
      collectedRounds.push({
        round: index + 1,
        status: "timing-invalid",
        scheduledOffsetMs: scheduledAtMs - startedAtMs,
        startedOffsetMs: roundStartedAtMs - startedAtMs,
        completedOffsetMs: roundStartedAtMs - startedAtMs,
        latenessMs: 0,
        error: "wait returned before the scheduled round start",
      });
      stopReason = "round-start-before-scheduled";
      break;
    }
    let report;
    try {
      report = await sampler({ baseUrl: validatedBaseUrl, authorization, samples: config.samples, timeoutMs, routes });
    } catch (error) {
      const completedAtMs = finiteTime(now);
      collectedRounds.push({
        round: index + 1,
        status: "missing",
        scheduledOffsetMs: scheduledAtMs - startedAtMs,
        startedOffsetMs: roundStartedAtMs - startedAtMs,
        completedOffsetMs: completedAtMs - startedAtMs,
        latenessMs: Math.max(0, roundStartedAtMs - scheduledAtMs),
        error: sanitizeText(error instanceof Error ? error.message : "sampler failed", authorization),
      });
      continue;
    }
    const completedAtMs = finiteTime(now);
    const revision = revisionStatus(report?.sourceRevision, expectedRevision);
    const sanitizedReport = sanitizeValue(report, authorization);
    collectedRounds.push({
      round: index + 1,
      status: revision.status === "pass"
        ? (validateRoundRoutes(report, routes, config.samples) ? "pass" : "budget-failed")
        : "revision-incomplete",
      scheduledOffsetMs: scheduledAtMs - startedAtMs,
      startedOffsetMs: roundStartedAtMs - startedAtMs,
      completedOffsetMs: completedAtMs - startedAtMs,
      latenessMs: Math.max(0, roundStartedAtMs - scheduledAtMs),
      durationMs: Math.max(0, completedAtMs - roundStartedAtMs),
      revision: { before: revision.before, after: revision.after, status: revision.status },
      samplerReport: sanitizedReport,
    });

    if (revision.status !== "pass") {
      stopReason = revision.status === "changed" ? "revision-changed" : revision.status === "unexpected" ? "unexpected-revision" : "revision-unavailable";
      break;
    }
  }

  const completedAtMs = finiteTime(now);
  const completedWallAtMs = finiteTime(wallNow);
  const actualDurationMs = completedAtMs - startedAtMs;
  const durationValid = actualDurationMs >= config.plannedDurationMs;
  if (!durationValid) stopReason ??= "window-duration-short";
  const allRoundsPass = collectedRounds.length === config.rounds
    && collectedRounds.every((round) => round.status === "pass")
    && durationValid;
  return {
    toolVersion: WINDOW_TOOL_VERSION,
    expectedRevision,
    config: {
      plannedRounds: config.rounds,
      intervalSeconds: config.intervalSeconds,
      samplesPerRound: config.samples,
      plannedDurationMs: config.plannedDurationMs,
      plannedDurationSeconds: config.plannedDurationMs / 1000,
    },
    timing: {
      startedAt: new Date(startedWallAtMs).toISOString(),
      completedAt: new Date(completedWallAtMs).toISOString(),
      actualDurationMs,
      plannedDurationMs: config.plannedDurationMs,
      durationValid,
      rounds: collectedRounds.map(({ round, scheduledOffsetMs, startedOffsetMs, completedOffsetMs, latenessMs, durationMs }) => ({
        round, scheduledOffsetMs, startedOffsetMs, completedOffsetMs, latenessMs, ...(durationMs === undefined ? {} : { durationMs }),
      })),
    },
    revision: {
      expected: expectedRevision,
      stableForAllRounds: collectedRounds.length === config.rounds && collectedRounds.every((round) => round.revision?.status === "pass"),
      observed: collectedRounds.filter((round) => round.revision).map(({ round, revision }) => ({ round, ...revision })),
    },
    roundsRecorded: collectedRounds.length,
    roundsCompleted: collectedRounds.filter((round) => round.samplerReport !== undefined).length,
    roundsPlanned: config.rounds,
    missingRounds: Math.max(0, config.rounds - collectedRounds.filter((round) => round.samplerReport !== undefined).length),
    stopReason,
    result: allRoundsPass ? "pass" : "incomplete-or-budget-failed",
    worstPerRoute: summarizeWorstRoutes(collectedRounds),
    rounds: collectedRounds,
  };
}

async function main() {
  const allowedOrigins = process.env.MFC_PERF_ALLOWED_ORIGINS
    ? process.env.MFC_PERF_ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;
  const baseUrl = validateBaseUrl(process.env.MFC_PERF_BASE_URL ?? "http://127.0.0.1:1211", allowedOrigins);
  const timeoutMs = Number(process.env.MFC_PERF_TIMEOUT_MS ?? String(DEFAULT_TIMEOUT_MS));
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) {
    throw new Error("MFC_PERF_TIMEOUT_MS must be between 1000 and 120000 milliseconds");
  }
  const rounds = Number(process.env.MFC_PERF_WINDOW_ROUNDS ?? "3");
  const intervalSeconds = Number(process.env.MFC_PERF_WINDOW_INTERVAL_SECONDS ?? "300");
  const samples = Number(process.env.MFC_PERF_WINDOW_SAMPLES ?? "3");
  validateWindowConfig({ rounds, intervalSeconds, samples });
  validateExpectedRevision(process.env.MFC_PERF_EXPECTED_REVISION);
  validateRoutes(ROUTES);
  const tokenFile = process.env.MFC_ACCESS_TOKEN_FILE ?? "";
  if (!tokenFile) throw new Error("MFC_ACCESS_TOKEN_FILE is required for authenticated performance sampling");
  const authorizationToken = (await readFile(tokenFile, "utf8")).trim();
  if (!authorizationToken) throw new Error("MFC_ACCESS_TOKEN_FILE is empty");
  const report = await runRoutePerformanceWindow({
    baseUrl,
    authorization: `Bearer ${authorizationToken}`,
    expectedRevision: process.env.MFC_PERF_EXPECTED_REVISION,
    rounds,
    intervalSeconds,
    samples,
    timeoutMs,
    allowedOrigins,
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.result !== "pass") process.exitCode = 1;
}

if (process.argv[1] === "-" || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "performance window failed");
    process.exitCode = 2;
  });
}
