import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_PLANNED_DURATION_SECONDS,
  runRoutePerformanceWindow,
  validateExpectedRevision,
  validateWindowConfig,
} from "./route-performance-window.mjs";
import { ROUTES } from "./route-performance-sample.mjs";

const revisionA = "ab".repeat(20);
const revisionB = "cd".repeat(20);

function passingReport(revision = revisionA, overrides = {}) {
  const { routes: routeOverrides = [], requestedSamples = 3, ...reportOverrides } = overrides;
  return {
    result: "pass",
    sourceRevision: { before: revision, after: revision, stable: true },
    routes: ROUTES.map((route) => {
      const routeOverride = routeOverrides.find((item) => item.id === route.id) ?? {};
      return {
        id: route.id,
        path: route.path,
        requestedSamples,
        sampleCount: requestedSamples,
        failureCount: 0,
        state: "measured",
        budgetStatus: "pass",
        latencyMs: { p95: 90, max: 120 },
        budget: { p95Ms: route.p95BudgetMs, maxMs: route.maxBudgetMs },
        ...routeOverride,
      };
    }),
    ...reportOverrides,
  };
}

function fakeClock() {
  let time = 1_800_000_000_000;
  return {
    now: () => time,
    advance: (milliseconds) => { time += milliseconds; },
  };
}

test("window config enforces bounded rounds, spacing, sample count, and duration", () => {
  assert.equal(validateWindowConfig({ rounds: 3, intervalSeconds: 300, samples: 3 }).plannedDurationMs, 600_000);
  assert.throws(() => validateWindowConfig({ rounds: 2 }), /between 3 and 6/);
  assert.throws(() => validateWindowConfig({ rounds: 7 }), /between 3 and 6/);
  assert.throws(() => validateWindowConfig({ intervalSeconds: 59 }), /between 60 and 600/);
  assert.throws(() => validateWindowConfig({ rounds: 5, intervalSeconds: 600 }), new RegExp(String(MAX_PLANNED_DURATION_SECONDS)));
  assert.throws(() => validateWindowConfig({ samples: 6 }), /3, 4, or 5/);
  assert.equal(validateExpectedRevision(revisionA), revisionA);
  assert.throws(() => validateExpectedRevision("short"), /full 40- to 64-character/);
  assert.throws(() => validateExpectedRevision("ab".repeat(21)), /full 40- to 64-character/);
});

test("runs planned serial rounds at bounded scheduled intervals and reports timing/worst route", async () => {
  const clock = fakeClock();
  const waits = [];
  let calls = 0;
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211",
    authorization: "Bearer test-secret",
    expectedRevision: revisionA,
    rounds: 3,
    intervalSeconds: 60,
    samples: 4,
    now: clock.now,
    wait: async (milliseconds) => { waits.push(milliseconds); clock.advance(milliseconds); },
    sampler: async () => {
      calls += 1;
      clock.advance(1500);
      return passingReport(revisionA, { requestedSamples: 4, routes: [{ id: "overview", latencyMs: { p95: 80 + calls, max: 110 + calls } }] });
    },
  });
  assert.equal(report.result, "pass");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [58_500, 58_500]);
  assert.equal(report.config.plannedDurationMs, 120_000);
  assert.equal(report.timing.actualDurationMs, 121_500);
  assert.deepEqual(report.timing.rounds.map((round) => round.scheduledOffsetMs), [0, 60_000, 120_000]);
  assert.equal(report.worstPerRoute[0].worstP95Ms, 83);
  assert.equal(report.worstPerRoute[0].worstMaxMs, 113);
  assert.equal(report.revision.stableForAllRounds, true);
});

test("wall-clock jumps do not shorten the monotonic acceptance window", async () => {
  const clock = fakeClock();
  const waits = [];
  let wallReads = 0;
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wallNow: () => 1_800_000_000_000 + (wallReads++ === 0 ? 0 : 3_600_000),
    wait: async (milliseconds) => { waits.push(milliseconds); clock.advance(milliseconds); },
    sampler: async () => passingReport(),
  });

  assert.equal(report.result, "pass");
  assert.deepEqual(waits, [60_000, 60_000]);
  assert.equal(report.timing.actualDurationMs, 120_000);
  assert.equal(Date.parse(report.timing.completedAt) - Date.parse(report.timing.startedAt), 3_600_000);
});

test("stops on revision change and preserves rounds already collected", async () => {
  const clock = fakeClock();
  const waits = [];
  let calls = 0;
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async (milliseconds) => { waits.push(milliseconds); clock.advance(milliseconds); },
    sampler: async () => {
      calls += 1;
      return calls === 1
        ? passingReport(revisionA)
        : passingReport(revisionA, { sourceRevision: { before: revisionA, after: revisionB, stable: false } });
    },
  });
  assert.equal(report.result, "incomplete-or-budget-failed");
  assert.equal(report.stopReason, "revision-changed");
  assert.equal(report.roundsCompleted, 2);
  assert.equal(report.missingRounds, 1);
  assert.equal(report.revision.stableForAllRounds, false);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [60_000]);
});

test("an earlier budget failure cannot be made green by later passing rounds", async () => {
  let calls = 0;
  const clock = fakeClock();
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async (milliseconds) => clock.advance(milliseconds),
    sampler: async () => { calls += 1; return passingReport(revisionA, { result: calls === 1 ? "incomplete-or-budget-failed" : "pass" }); },
  });
  assert.equal(report.roundsCompleted, 3);
  assert.deepEqual(report.rounds.map(({ status }) => status), ["budget-failed", "pass", "pass"]);
  assert.equal(report.result, "incomplete-or-budget-failed");
});

test("sampler pass claim cannot hide a missing or failed configured route", async () => {
  const missing = passingReport();
  missing.routes.pop();
  const failed = passingReport();
  failed.routes[0] = { ...failed.routes[0], state: "partial", sampleCount: 2, failureCount: 1, budgetStatus: "unknown" };
  const missingPath = passingReport();
  delete missingPath.routes[0].path;
  const unexpectedPath = passingReport();
  unexpectedPath.routes[0].path = "/api/platform/films?limit=25&offset=0";
  for (const badReport of [missing, failed, missingPath, unexpectedPath]) {
    const runClock = fakeClock();
    const report = await runRoutePerformanceWindow({
      baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
      rounds: 3, intervalSeconds: 60, now: runClock.now,
      wait: async (milliseconds) => runClock.advance(milliseconds),
      sampler: async () => badReport,
    });
    assert.equal(report.result, "incomplete-or-budget-failed");
    assert.equal(report.rounds[0].status, "budget-failed");
  }
});

test("sampler throws remain explicit missing rounds and credentials are redacted", async () => {
  const clock = fakeClock();
  const token = "test-secret-value";
  let calls = 0;
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: `Bearer ${token}`, expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async (milliseconds) => clock.advance(milliseconds),
    sampler: async () => {
      calls += 1;
      if (calls === 1) throw new Error(`failed with ${token}`);
      return passingReport();
    },
  });
  assert.equal(report.result, "incomplete-or-budget-failed");
  assert.equal(report.missingRounds, 1);
  assert.match(report.rounds[0].error, /\[redacted\]/);
  assert.equal(JSON.stringify(report).includes(token), false);
  assert.equal(calls, 3);
});

test("a missing revision cannot pass even when the sampler claims pass", async () => {
  const clock = fakeClock();
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async (milliseconds) => clock.advance(milliseconds),
    sampler: async () => passingReport(revisionA, { sourceRevision: { before: revisionA, after: null } }),
  });
  assert.equal(report.result, "incomplete-or-budget-failed");
  assert.equal(report.stopReason, "revision-unavailable");
  assert.equal(report.roundsCompleted, 1);
  assert.equal(report.rounds[0].revision.status, "unknown");
});

test("rejects invalid sampler clock and wait configuration before collecting evidence", async () => {
  await assert.rejects(() => runRoutePerformanceWindow({ expectedRevision: revisionA, baseUrl: "http://127.0.0.1:1211", authorization: "x", sampler: null }), /sampler, now, wallNow, and wait/);
  await assert.rejects(() => runRoutePerformanceWindow({ expectedRevision: revisionA, baseUrl: "http://127.0.0.1:1211", authorization: "x", sampler: null, rounds: 3 }), /sampler, now, wallNow, and wait/);
  await assert.rejects(() => runRoutePerformanceWindow({ expectedRevision: revisionA, baseUrl: "http://127.0.0.1:1211", authorization: "x", rounds: 3, now: () => Number.NaN }), /finite timestamp/);
  await assert.rejects(() => runRoutePerformanceWindow({ expectedRevision: revisionA, baseUrl: "http://127.0.0.1:1211", authorization: "x", rounds: 3, wallNow: null }), /sampler, now, wallNow, and wait/);
});

test("does not sample before a scheduled time when wait returns early", async () => {
  const clock = fakeClock();
  let calls = 0;
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async () => {},
    sampler: async () => { calls += 1; return passingReport(); },
  });
  assert.equal(calls, 1);
  assert.equal(report.rounds[1].status, "timing-invalid");
  assert.equal(report.stopReason, "round-start-before-scheduled");
  assert.equal(report.timing.durationValid, false);
  assert.equal(report.result, "incomplete-or-budget-failed");
});

test("clock rollback cannot request a wait longer than one configured interval", async () => {
  const clock = fakeClock();
  let calls = 0;
  const requestedWaits = [];
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async (milliseconds) => { requestedWaits.push(milliseconds); clock.advance(milliseconds); },
    sampler: async () => { calls += 1; clock.advance(calls === 1 ? -120_000 : 0); return passingReport(); },
  });
  assert.equal(calls, 1);
  assert.deepEqual(requestedWaits, []);
  assert.equal(report.stopReason, "clock-moved-backwards");
  assert.equal(report.rounds[1].status, "timing-invalid");
  assert.equal(report.result, "incomplete-or-budget-failed");
});

test("whole-window elapsed time must reach the final planned start", async () => {
  const clock = fakeClock();
  let calls = 0;
  const report = await runRoutePerformanceWindow({
    baseUrl: "http://127.0.0.1:1211", authorization: "Bearer test-secret", expectedRevision: revisionA,
    rounds: 3, intervalSeconds: 60, now: clock.now,
    wait: async (milliseconds) => clock.advance(milliseconds),
    sampler: async () => {
      calls += 1;
      if (calls === 3) clock.advance(-1);
      return passingReport();
    },
  });
  assert.equal(report.roundsCompleted, 3);
  assert.equal(report.timing.actualDurationMs, 119_999);
  assert.equal(report.timing.durationValid, false);
  assert.equal(report.stopReason, "window-duration-short");
  assert.equal(report.result, "incomplete-or-budget-failed");
});
