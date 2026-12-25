import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createConversionLedgerRepository } from "../repositories/conversionLedgerRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { processingActivity } from "../repositories/processingActivity";
import { assembleStatistics, createRecentRunsReader, createStatisticsPathReader } from "../services/statisticsProjection";
import { createStatisticsService } from "../services/statisticsService";

const database = createDatabaseConnection(":memory:");
runMigrations(database);
beforeEach(() => { database.prepare("DELETE FROM transcode_runs").run(); });
afterAll(() => { database.close(); });

const HOUR = 60;
const PATH = "/media/Show/Episode.mkv";
type State = "queued" | "processing" | "completed" | "failed";
type Report = { id?: string; path?: string; state?: State; created: number; completed?: number | null; kept?: string; failureCode?: string; metric?: string };

/** Times are minutes before now, so every run stays inside the 24-hour, 30-day and 60-day windows. */
function fixture() {
  const now = new Date();
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  const insert = database.prepare(`INSERT INTO transcode_runs (external_run_id, source_path, state, started_at, completed_at, created_at, updated_at,
      source_codec, terminal_outcome, preservation_reason, failure_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'h264', ?, ?, ?)`);
  const outcome = (state: State, kept?: string) => state === "completed" ? "completed" : state === "failed" ? (kept ? "retained" : "failed") : "active";
  let sequence = 0;
  return {
    now, at,
    handoff(input: { path?: string; state?: State; submitted: number; ended?: number | null; kept?: string }) {
      const state = input.state ?? "completed";
      const id = `tdarr:batch:${++sequence}`;
      insert.run(id, input.path ?? PATH, state, at(input.submitted), input.ended == null ? null : at(input.ended), at(input.submitted), at(input.ended ?? input.submitted),
        outcome(state, input.kept), input.kept ?? null, null);
      return id;
    },
    // The reporter sends no start time; its row is created by its first message.
    report(input: Report) {
      const state = input.state ?? "completed";
      const id = input.id ?? `tdarr-flow:${++sequence}`;
      const completed = input.completed === undefined ? input.created : input.completed;
      insert.run(id, input.path ?? PATH, state, null, completed === null ? null : at(completed), at(input.created), at(completed ?? input.created),
        outcome(state, input.kept), input.kept ?? null, input.failureCode ?? null);
      if (input.metric) {
        database.prepare(`INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
          VALUES (?, ?, 'm', '1', 96, 95, 1, ?)`).run(id, input.metric, at(input.created));
      }
      return id;
    },
  };
}

/** Every place that counts results, on the same runs: they must agree. */
function counts(now: Date) {
  const statistics = createStatisticsService(database).get();
  const perPath = assembleStatistics(createStatisticsPathReader(database).read(null), {
    today: statistics.trend.at(-1)!.day, scanGeneratedAt: null, recentRuns: createRecentRunsReader(database),
  });
  expect(perPath.processing).toEqual(statistics.processing);
  expect(perPath.trend).toEqual(statistics.trend);
  const attempts = createConversionLedgerRepository(database).attempts({ limit: 50, offset: 0 });
  const metrics = createOperationsRepository(database).getTdarrAutomationMetrics();
  const { runs, completed, preserved, failed, active, preservationReasons } = statistics.processing;
  expect(attempts.page.total).toBe(runs);
  expect(statistics.trend.reduce((sum, day) => sum + day.runs, 0)).toBe(runs);
  expect(statistics.trend.reduce((sum, day) => sum + day.completed, 0)).toBe(completed);
  expect(statistics.trend.reduce((sum, day) => sum + day.failed, 0)).toBe(failed);
  expect(statistics.trend.reduce((sum, day) => sum + day.retained, 0)).toBe(preserved);
  expect(preservationReasons.reduce((sum, reason) => sum + reason.files, 0)).toBe(preserved);
  expect(metrics).toMatchObject({ completed, retained: preserved });
  return { runs, completed, preserved, failed, active, last24h: processingActivity(database, now).completed24h,
    attempts: (attempts.items as Array<{ id: string }>).map(item => item.id) };
}

describe("one Tdarr job, one result", () => {
  it.each([
    { outcome: "completed", state: "completed" as const, kept: undefined, expected: { completed: 1, preserved: 0, failed: 0, last24h: 1 } },
    { outcome: "kept", state: "failed" as const, kept: "quality-size-tradeoff", expected: { completed: 0, preserved: 1, failed: 0, last24h: 1 } },
    { outcome: "failed", state: "failed" as const, kept: undefined, expected: { completed: 0, preserved: 0, failed: 1, last24h: 0 } },
  ])("counts a $outcome job once, as its reporter run", ({ state, kept, expected }) => {
    const { now, handoff, report } = fixture();
    handoff({ state, kept, submitted: 3 * HOUR, ended: HOUR });
    const result = report({ state, kept, created: 70, completed: 61 });
    expect(counts(now)).toEqual({ runs: 1, active: 0, attempts: [result], ...expected });
  });

  it("lets the reporter decide when the handoff ended differently", () => {
    const { now, handoff, report } = fixture();
    // The replacement was verified; only a later step of the Flow failed.
    handoff({ state: "failed", submitted: 3 * HOUR, ended: HOUR });
    report({ state: "completed", created: 70, completed: 61 });
    expect(counts(now)).toMatchObject({ runs: 1, completed: 1, failed: 0 });
  });

  it("counts a handoff without a reporter run, and a reporter run without a handoff", () => {
    const { now, handoff, report } = fixture();
    handoff({ path: "/media/a.mkv", state: "failed", submitted: 3 * HOUR, ended: HOUR });
    report({ path: "/media/b.mkv", state: "failed", created: 70 });
    // Another file's report during the handoff, and an old report of the same file, are not its result.
    report({ path: "/media/a.mkv", state: "failed", created: 9 * HOUR });
    expect(counts(now)).toMatchObject({ runs: 3, failed: 3 });
  });

  it("matches paths as the library does, regardless of case", () => {
    const { now, handoff, report } = fixture();
    handoff({ path: PATH.toUpperCase(), submitted: 3 * HOUR, ended: HOUR });
    report({ created: 70 });
    expect(counts(now)).toMatchObject({ runs: 1, completed: 1 });
  });

  it("counts a file that was processed twice twice", () => {
    const { now, handoff, report } = fixture();
    handoff({ state: "failed", submitted: 9 * HOUR, ended: 8 * HOUR });
    report({ state: "failed", created: 8 * HOUR + 1 });
    // Offered again right after the first attempt ended.
    handoff({ submitted: 8 * HOUR - 1, ended: HOUR });
    report({ created: 70, completed: 61 });
    expect(counts(now)).toMatchObject({ runs: 2, completed: 1, failed: 1 });
  });

  it("counts two attempts twice when the reporter reused its row for the second", () => {
    const { now, handoff, report } = fixture();
    const first = handoff({ state: "failed", kept: "quality-size-tradeoff", submitted: 50 * HOUR, ended: 49 * HOUR });
    handoff({ state: "failed", kept: "quality-size-tradeoff", submitted: 3 * HOUR, ended: HOUR });
    // Same source, same reason: created during the first attempt, finished during the second.
    const reused = report({ id: "tdarr-preserved:x", state: "failed", kept: "quality-size-tradeoff", created: 49 * HOUR + 1, completed: 61 });
    // The first attempt keeps its own day; the last 24 hours hold only the second.
    expect(counts(now)).toMatchObject({ runs: 2, preserved: 2, last24h: 1, attempts: [reused, first] });
  });

  it("allows a report to arrive just after the handoff closed, not much later", () => {
    const { now, handoff, report } = fixture();
    handoff({ path: "/media/a.mkv", state: "failed", submitted: 3 * HOUR, ended: 2 * HOUR });
    report({ path: "/media/a.mkv", state: "failed", created: 2 * HOUR - 2 });
    handoff({ path: "/media/b.mkv", state: "failed", submitted: 3 * HOUR, ended: 2 * HOUR });
    report({ path: "/media/b.mkv", state: "failed", created: HOUR });
    expect(counts(now)).toMatchObject({ runs: 3, failed: 3 });
  });

  it("counts a running job as one open run, and keeps the end of a job whose report stayed open", () => {
    const { now, handoff, report } = fixture();
    handoff({ path: "/media/a.mkv", state: "processing", submitted: HOUR });
    report({ path: "/media/a.mkv", state: "processing", created: 10, completed: null });
    expect(counts(now)).toMatchObject({ runs: 1, active: 1 });
    // Tdarr ended this one; the reporter never came back. The failure must not disappear.
    handoff({ path: "/media/b.mkv", state: "failed", submitted: 3 * HOUR, ended: HOUR });
    report({ path: "/media/b.mkv", state: "processing", created: 70, completed: null });
    expect(counts(now)).toMatchObject({ runs: 3, active: 2, failed: 1 });
  });

  it("does not attach a run the dashboard closed later to the attempt that ran at that time", () => {
    const { now, handoff, report } = fixture();
    handoff({ state: "failed", submitted: 40 * HOUR, ended: 39 * HOUR });
    report({ state: "failed", created: 39 * HOUR + 1, completed: 2 * HOUR, failureCode: "tdarr-run-superseded" });
    handoff({ submitted: 3 * HOUR, ended: HOUR });
    report({ created: 70, completed: 61 });
    expect(counts(now)).toMatchObject({ runs: 2, completed: 1, failed: 1 });
  });

  it("times a job from its handoff to its report, with the report's measurement", () => {
    const { now, handoff, report } = fixture();
    for (let n = 1; n <= 5; n += 1) {
      const path = `/media/${n}.mkv`;
      handoff({ path, submitted: 3 * HOUR, ended: HOUR });
      report({ path, created: 130, completed: 2 * HOUR, metric: "vmaf" });
    }
    const activity = processingActivity(database, now);
    expect(activity).toMatchObject({ completed24h: 5, timingSampleCount: 5, encodeSecondsP10: 3600, encodeSecondsP90: 3600, averageEncodeSeconds: 3600 });
    expect(activity.timingCohorts).toEqual([expect.objectContaining({ sourceCodec: "h264", qualityMetric: "vmaf", sampleCount: 5, qualification: "comparable" })]);
  });

  it("offers only failure categories that the attempts list holds", () => {
    const { handoff, report } = fixture();
    handoff({ state: "failed", submitted: 3 * HOUR, ended: HOUR });
    report({ state: "failed", created: 70, failureCode: "encode-command-failed" });
    expect(createConversionLedgerRepository(database).attempts({ limit: 50, offset: 0 }).failureCodes).toEqual(["encode-command-failed"]);
  });

  it("sees a report at once, although the totals are kept between reads", () => {
    const { now, handoff, report } = fixture();
    handoff({ state: "failed", submitted: 3 * HOUR, ended: HOUR });
    const repository = createOperationsRepository(database);
    expect(repository.getTdarrAutomationMetrics()).toMatchObject({ completed: 0, retained: 0 });
    report({ state: "completed", created: 70, completed: 61 });
    expect(repository.getTdarrAutomationMetrics()).toMatchObject({ completed: 1, retained: 0 });
    expect(counts(now)).toMatchObject({ runs: 1 });
  });
});
