import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { pruneQualityHistory } from "../services/qualityRetentionService";

const databases: ReturnType<typeof createDatabaseConnection>[] = [];

afterEach(() => {
  while (databases.length > 0) databases.pop()?.close();
});

describe("quality history retention", () => {
  it("keeps the newest complete snapshots and removes their assessments", async () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    const insertRun = database.prepare(`
      INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES (@id, @generatedAt, 'test', @generatedAt, 1, @completedAt)
    `);
    const insertAssessment = database.prepare(`
      INSERT INTO quality_assessments (
        scan_run_id, report_item_id, path, name, codec, resolution, hdr_type,
        source_tier, source_confidence, action_priority, heuristic_score,
        deep_analyzed, recommendation, reasons, probe_error, created_at
      ) VALUES (@scanRunId, @scanRunId, @path, @scanRunId, 'h264', '1080p', 'SDR',
        'WEB-DL', 'medium', 50, 50, 0, 'test', '', '', @createdAt)
    `);
    for (let index = 1; index <= 4; index += 1) {
      const generatedAt = `2026-08-0${index}T00:00:00.000Z`;
      insertRun.run({ id: `scan-${index}`, generatedAt, completedAt: generatedAt });
      insertAssessment.run({ scanRunId: `scan-${index}`, path: `/media/${index}.mkv`, createdAt: generatedAt });
    }

    const result = await pruneQualityHistory(database, 2, new Date("2026-08-30T00:00:00.000Z"));

    expect(result).toEqual({ completedRunsRemoved: 2, abandonedRunsRemoved: 0, assessmentsRemoved: 2 });
    expect(database.prepare("SELECT id FROM quality_scan_runs ORDER BY id").all()).toEqual([{ id: "scan-3" }, { id: "scan-4" }]);
  });

  it("removes abandoned partial imports only after a full day", async () => {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    database.prepare(`
      INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES ('old-partial', '2026-08-27T00:00:00.000Z', 'test', '2026-08-27T00:00:00.000Z', 0, NULL),
             ('active-partial', '2026-08-29T23:30:00.000Z', 'test', '2026-08-29T23:30:00.000Z', 0, NULL)
    `).run();

    const result = await pruneQualityHistory(database, 2, new Date("2026-08-30T00:00:00.000Z"));

    expect(result.abandonedRunsRemoved).toBe(1);
    expect(database.prepare("SELECT id FROM quality_scan_runs").all()).toEqual([{ id: "active-partial" }]);
  });

  function largeHistory() {
    const database = createDatabaseConnection(":memory:");
    databases.push(database);
    runMigrations(database);
    database.exec(`
      INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES ('old', '2026-08-01', 'test', '2026-08-01', 500, '2026-08-01'),
             ('kept-1', '2026-08-02', 'test', '2026-08-02', 0, '2026-08-02'),
             ('kept-2', '2026-08-03', 'test', '2026-08-03', 0, '2026-08-03');
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < 500)
      INSERT INTO quality_assessments (
        scan_run_id, report_item_id, path, name, codec, resolution, hdr_type,
        source_tier, source_confidence, action_priority, heuristic_score,
        deep_analyzed, recommendation, reasons, probe_error, created_at
      ) SELECT 'old', i, '/media/' || i, 'Fixture', 'h264', '1080p', 'SDR',
        'WEB-DL', 'high', 0, 90, 0, 'keep', '', '', '2026-08-01' FROM n;
    `);
    return database;
  }

  it("services event-loop work during cleanup without exposing partial completed scans", async () => {
    const database = largeHistory();
    let remainingDuringCleanup: number | undefined;
    let completedDuringCleanup: unknown;
    const observation = new Promise<void>((resolve) => setImmediate(() => {
      remainingDuringCleanup = (database.prepare("SELECT COUNT(*) AS count FROM quality_assessments").get() as { count: number }).count;
      completedDuringCleanup = database.prepare("SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY id").all();
      resolve();
    }));

    const result = await pruneQualityHistory(database, 2, new Date("2026-08-30"));
    await observation;

    expect(remainingDuringCleanup).toBeGreaterThan(0);
    expect(remainingDuringCleanup).toBeLessThan(500);
    expect(completedDuringCleanup).toEqual([{ id: "kept-1" }, { id: "kept-2" }]);
    expect(result).toEqual({ completedRunsRemoved: 1, abandonedRunsRemoved: 0, assessmentsRemoved: 500 });
  });

  it("can resume failed cleanup while keeping the latest complete scans usable", async () => {
    const database = largeHistory();
    database.exec(`CREATE TRIGGER interrupt_cleanup BEFORE DELETE ON quality_assessments
      WHEN OLD.id = 250 BEGIN SELECT RAISE(ABORT, 'disk interruption'); END`);

    await expect(Promise.resolve().then(() => pruneQualityHistory(database, 2, new Date("2026-08-30")))).rejects.toThrow("disk interruption");
    expect(database.prepare("SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY id").all())
      .toEqual([{ id: "kept-1" }, { id: "kept-2" }]);
    database.exec("DROP TRIGGER interrupt_cleanup");
    await pruneQualityHistory(database, 2, new Date("2026-08-30"));
    expect(database.prepare("SELECT COUNT(*) AS count FROM quality_assessments").get()).toEqual({ count: 0 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
