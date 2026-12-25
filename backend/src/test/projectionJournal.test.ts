import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createProjectionJournal, PROJECTION_JOURNAL_ROW_LIMIT } from "../db/projectionJournal";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const AT = "2026-12-22T10:00:00.000Z";

function open(path = ":memory:"): DatabaseConnection {
  const database = createDatabaseConnection(path);
  cleanup.push(() => database.close());
  return database;
}

function fixture(path?: string) {
  const database = open(path);
  runMigrations(database);
  database.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
    VALUES (1, 'radarr', 'movie', 'Alpha', 'h264', 'non-av1', '/Movies/Alpha.mkv', '1', ?)`).run(AT);
  database.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at)
    VALUES ('run-a', 1, '/Movies/Alpha.mkv', 'processing', ?, ?)`).run(AT, AT);
  database.prepare(`INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at, content_key)
    VALUES ('s1', ?, '1.2.0', ?, 0, ?, 'k')`).run(AT, AT, AT);
  const cursor = createProjectionJournal(database).cursor();
  expect(cursor.take()).toEqual({ full: true, paths: [] });
  return { database, cursor };
}

describe("projection journal", () => {
  it("reports the lower-cased paths each table's writes touch", () => {
    const { database, cursor } = fixture();
    expect(cursor.take()).toEqual({ full: false, paths: [] });

    database.prepare("UPDATE media_items SET size_bytes = 10, path = '/Movies/Beta.mkv' WHERE id = 1").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv", "/movies/beta.mkv"] });

    database.prepare(`INSERT INTO quality_assessments (scan_run_id, report_item_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
      action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, created_at)
      VALUES ('s1', 'r1', '/Orphan/Gamma.mkv', 'Gamma.mkv', 'h264', '1080p', 'SDR', 'web', 'high', 50, 70, 1, 'x', '', '', ?)`).run(AT);
    expect(cursor.take()).toEqual({ full: false, paths: ["/orphan/gamma.mkv"] });
    database.prepare("DELETE FROM quality_assessments").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/orphan/gamma.mkv"] });

    database.prepare("UPDATE transcode_runs SET state = 'completed' WHERE external_run_id = 'run-a'").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });

    database.prepare(`INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
      VALUES ('run-a', 'vmaf', 'vmaf', '1', 96, 95, 1, ?)`).run(AT);
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });

    database.prepare(`INSERT INTO stream_validations (external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed, container_passed, details, created_at)
      VALUES ('run-a', 1, 1, 1, 1, '{}', ?)`).run(AT);
    database.prepare("UPDATE stream_validations SET audio_passed = 0").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });

    database.prepare("DELETE FROM media_items WHERE id = 1").run();
    expect(cursor.take()?.paths).toContain("/movies/beta.mkv");
  });

  it("reports a queue item's own path and its run's, but not a poll of its status", () => {
    const { database, cursor } = fixture();
    database.prepare(`INSERT INTO conversion_batches (batch_id, selection_hash, media_ids_json, status, created_at, updated_at, idempotency_key)
      VALUES ('b', 'h', '[1]', 'submitted', ?, ?, 'k')`).run(AT, AT);
    database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at)
      VALUES ('b', 1, 'run-a', '/Movies/Queued.mkv', '/t/1.mkv', 'l', 'L', 'queued', ?)`).run(AT);
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv", "/movies/queued.mkv"] });

    database.prepare("UPDATE tdarr_queue_items SET last_checked_at = ?, tdarr_status = 'Transcode', error = NULL").run(AT);
    expect(cursor.take()).toEqual({ full: false, paths: [] });
    database.prepare("UPDATE tdarr_queue_items SET status = 'processing'").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv", "/movies/queued.mkv"] });
  });

  it("reports everything when the latest scan can change, not for a confirmation", () => {
    const { database, cursor } = fixture();
    database.prepare("UPDATE quality_scan_runs SET imported_at = ?, generated_at = ?, verified_count = verified_count + 1").run(AT, AT);
    expect(cursor.take()).toEqual({ full: false, paths: [] });
    database.prepare("UPDATE quality_scan_runs SET completed_at = NULL").run();
    expect(cursor.take()).toEqual({ full: true, paths: [] });
    database.prepare(`INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at, content_key)
      VALUES ('s2', ?, '1.2.0', ?, 0, NULL, 'k2')`).run(AT, AT);
    expect(cursor.take()?.full).toBe(true);
    database.prepare("DELETE FROM quality_scan_runs WHERE id = 's2'").run();
    expect(cursor.take()?.full).toBe(true);
    expect(cursor.take()).toEqual({ full: false, paths: [] });
  });

  it("waits out a transaction and forgets what it rolled back", () => {
    const { database, cursor } = fixture();
    const rolledBack = database.transaction(() => {
      database.prepare("UPDATE media_items SET size_bytes = 1").run();
      expect(cursor.take()).toBeNull();
      throw new Error("rollback");
    });
    expect(() => rolledBack()).toThrow("rollback");
    expect(cursor.take()).toEqual({ full: false, paths: [] });
    database.transaction(() => { database.prepare("UPDATE media_items SET size_bytes = 2").run(); })();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
  });

  it("gives every cursor its own changes and keeps rows until each has read them", () => {
    const { database, cursor } = fixture();
    const journal = createProjectionJournal(database);
    const second = journal.cursor();
    expect(second.take()).toEqual({ full: true, paths: [] });
    database.prepare("UPDATE media_items SET size_bytes = 3").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
    expect(database.prepare("SELECT COUNT(*) FROM temp.projection_journal").pluck().get()).toBeGreaterThan(0);
    expect(second.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
    expect(database.prepare("SELECT COUNT(*) FROM temp.projection_journal").pluck().get()).toBe(0);
    second.close();
    database.prepare("UPDATE media_items SET size_bytes = 4").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
    expect(database.prepare("SELECT COUNT(*) FROM temp.projection_journal").pluck().get()).toBe(0);
  });

  it("stops recording past its limit and reports everything until every cursor has read past it", () => {
    const { database, cursor } = fixture();
    const second = createProjectionJournal(database).cursor();
    expect(second.take()?.full).toBe(true);
    const rows = () => database.prepare("SELECT COUNT(*) FROM temp.projection_journal").pluck().get() as number;
    const update = database.prepare("UPDATE media_items SET size_bytes = ?");
    // Two rows per update (old and new path): twice the limit is written, the journal stays bounded.
    database.transaction(() => { for (let i = 0; i < PROJECTION_JOURNAL_ROW_LIMIT; i += 1) update.run(i); })();
    expect(rows()).toBeGreaterThan(PROJECTION_JOURNAL_ROW_LIMIT);
    expect(rows()).toBeLessThanOrEqual(PROJECTION_JOURNAL_ROW_LIMIT + 2);

    expect(cursor.take()).toEqual({ full: true, paths: [] });
    // The second cursor has not read past the overflow: still nothing is recorded, and
    // the first cursor keeps reporting everything for the writes it cannot see.
    update.run(-1);
    expect(cursor.take()).toEqual({ full: true, paths: [] });
    expect(second.take()).toEqual({ full: true, paths: [] });
    expect(rows()).toBe(0);

    update.run(-2);
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
    expect(second.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
  });

  it("reports everything after another connection wrote", () => {
    const directory = mkdtempSync(join(tmpdir(), "projection-journal-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "mcd.db");
    const { database, cursor } = fixture(path);
    const other = open(path);
    other.prepare("UPDATE media_items SET size_bytes = 5").run();
    expect(cursor.take()).toEqual({ full: true, paths: [] });
    expect(cursor.take()).toEqual({ full: false, paths: [] });
    database.prepare("UPDATE media_items SET size_bytes = 6").run();
    expect(cursor.take()).toEqual({ full: false, paths: ["/movies/alpha.mkv"] });
  });

  it("records nothing before the first cursor and shares one journal per connection", () => {
    const database = open();
    runMigrations(database);
    const journal = createProjectionJournal(database);
    expect(createProjectionJournal(database)).toBe(journal);
    expect(database.prepare("SELECT COUNT(*) FROM sqlite_temp_master WHERE name LIKE 'projection_journal%'").pluck().get()).toBe(0);
    journal.cursor();
    expect(database.prepare("SELECT COUNT(*) FROM sqlite_temp_master WHERE type = 'trigger' AND name LIKE 'projection_journal%'").pluck().get()).toBe(21);
  });

  it("reports everything, always, when the triggers cannot be installed", () => {
    const database = open();
    const cursor = createProjectionJournal(database).cursor();
    expect(cursor.take()).toEqual({ full: true, paths: [] });
    expect(cursor.take()).toEqual({ full: true, paths: [] });
  });
});
