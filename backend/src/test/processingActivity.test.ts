import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { processingActivity } from "../repositories/processingActivity";

const db = createDatabaseConnection(":memory:");
runMigrations(db);
afterEach(() => db.prepare("DELETE FROM transcode_runs").run());
function run(id: string, completed: string, state = "completed", retained = false, started = "2026-10-24T23:00:00Z", sourceCodec: string | null = null, metrics: string[] = []) {
  db.prepare(`INSERT INTO transcode_runs (external_run_id, source_path, state, started_at, completed_at, created_at, updated_at, terminal_outcome, source_codec)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, `/${id}`, state, started, completed, started, completed, retained ? "retained" : null, sourceCodec);
  const insertMetric = db.prepare(`INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
    VALUES (?, ?, 'test', '1', 40, 30, 1, ?)`);
  for (const metric of metrics) insertMetric.run(id, metric, completed);
}
describe("rolling processing activity", () => {
  it("compares instants across midnight, timestamp formats and daylight saving offsets", () => {
    run("boundary", "2026-10-25T01:30:00+02:00");
    run("too-old", "2026-10-24T23:29:59Z");
    run("current", "2026-10-25 23:00:00");
    run("retained", "2026-10-25T23:20:00Z", "failed", true);
    run("failure", "2026-10-25T23:20:00Z", "failed");
    run("future", "2026-10-26T00:00:00Z");
    expect(processingActivity(db, new Date("2026-10-25T23:30:00Z")).completed24h).toBe(3);
  });
  it("requires five recent positive durations before estimating", () => {
    const now = new Date("2026-10-25T23:30:00Z");
    for (let n = 0; n < 4; n++) run(`sample${n}`, "2026-10-25T01:00:00Z", "completed", false, "2026-10-25T00:00:00Z");
    expect(processingActivity(db, now).averageEncodeSeconds).toBeNull();
    run("fifth", "2026-10-25T01:00:00Z", "completed", false, "2026-10-25T00:00:00Z");
    expect(processingActivity(db, now)).toMatchObject({averageEncodeSeconds:3600,timingSampleCount:5,encodeSecondsP10:3600,encodeSecondsP90:3600,timingWindowDays:30});
    run("old", "2026-08-25T01:00:00Z", "completed", false, "2026-08-25T00:00:00Z");
    run("retained", "2026-10-25T01:00:00Z", "completed", true, "2026-10-25T00:00:00Z");
    expect(processingActivity(db, now).timingSampleCount).toBe(5);
  });

  it("reports timing cohorts only when stored source codec and quality metric evidence match", () => {
    const now = new Date("2026-10-25T23:30:00Z");
    for (let n = 0; n < 5; n++) run(`hevc-${n}`, "2026-10-25T01:00:00Z", "completed", false, "2026-10-25T00:00:00Z", "hevc", ["vmaf"]);
    for (let n = 0; n < 4; n++) run(`av1-${n}`, "2026-10-25T01:00:00Z", "completed", false, "2026-10-25T00:00:00Z", "av1", ["xpsnr"]);
    for (let n = 0; n < 5; n++) run(`unknown-${n}`, "2026-10-25T01:00:00Z", "completed", false, "2026-10-25T00:00:00Z", null, ["vmaf"]);
    run("mixed-method", "2026-10-25T01:00:00Z", "completed", false, "2026-10-25T00:00:00Z", "hevc", ["vmaf", "xpsnr"]);
    const result = processingActivity(db, now);
    expect(result.timingCohorts).toContainEqual(expect.objectContaining({ sourceCodec: "hevc", qualityMetric: "vmaf", sampleCount: 5, qualification: "comparable", endToEndSecondsP10: 3600, endToEndSecondsP90: 3600 }));
    expect(result.timingCohorts).toContainEqual(expect.objectContaining({ sourceCodec: "av1", qualityMetric: "xpsnr", sampleCount: 4, qualification: "not-comparable", qualificationReasons: ["insufficient-samples"] }));
    expect(result.timingCohorts).toContainEqual(expect.objectContaining({ sourceCodec: "unknown", qualityMetric: "vmaf", sampleCount: 5, qualification: "not-comparable", qualificationReasons: ["unknown-source-codec"] }));
    expect(result.timingCohorts).toContainEqual(expect.objectContaining({ sourceCodec: "hevc", qualityMetric: "unknown", sampleCount: 1, qualificationReasons: ["unknown-quality-metric", "insufficient-samples"] }));
  });

  it("slides the windows with the clock while the stored runs stay unchanged", () => {
    run("recent", "2026-10-25T12:00:00Z", "completed", false, "2026-10-25T11:00:00Z");
    expect(processingActivity(db, new Date("2026-10-26T11:59:59Z")).completed24h).toBe(1);
    expect(processingActivity(db, new Date("2026-10-26T12:00:00Z")).completed24h).toBe(1);
    expect(processingActivity(db, new Date("2026-10-26T12:00:01Z")).completed24h).toBe(0);
    expect(processingActivity(db, new Date("2026-10-25T11:59:59Z")).completed24h).toBe(0);
    expect(processingActivity(db, new Date("2026-11-24T12:00:00Z")).timingLatestAt).toBe("2026-10-25T12:00:00Z");
    expect(processingActivity(db, new Date("2026-11-24T12:00:01Z")).timingLatestAt).toBeNull();
    // A write is seen at once, also when the clock did not move.
    const now = new Date("2026-10-25T13:00:00Z");
    expect(processingActivity(db, now).completed24h).toBe(1);
    run("next", "2026-10-25T12:30:00Z", "completed", false, "2026-10-25T11:00:00Z");
    expect(processingActivity(db, now).completed24h).toBe(2);
    db.prepare("UPDATE transcode_runs SET state = 'failed' WHERE external_run_id = 'next'").run();
    expect(processingActivity(db, now).completed24h).toBe(1);
  });

  it("does not keep a result read inside a transaction that is rolled back", () => {
    const now = new Date("2026-10-25T13:00:00Z");
    expect(() => db.transaction(() => {
      run("rolled-back", "2026-10-25T12:00:00Z");
      expect(processingActivity(db, now).completed24h).toBe(1);
      throw new Error("rollback");
    })()).toThrow("rollback");
    expect(processingActivity(db, now).completed24h).toBe(0);
  });
});
