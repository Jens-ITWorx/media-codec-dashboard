import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { reportedElsewhereSql } from "../repositories/jobResults";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";

const NOW = Date.parse("2026-12-20T02:00:00.000Z");
const OLD = "2026-12-10T10:00:00.000Z";
const LATER = "2026-12-11T10:00:00.000Z";
const RECENT = "2026-12-19T23:00:00.000Z";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

function fixture() {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  // Only the run and queue records matter here, not the batches and media they point to.
  database.pragma("foreign_keys = OFF");
  cleanup.push(() => database.close());
  const run = (id: string, path: string, state: string, createdAt: string, updatedAt = createdAt) => database.prepare(`
    INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at, terminal_outcome)
    VALUES (?, 1, ?, ?, ?, ?, ?)`).run(id, path, state, createdAt, updatedAt,
    state === "completed" ? "completed" : state === "failed" ? "failed" : "active");
  let queueMediaId = 0;
  const queueItem = (externalRunId: string, path: string, status: string, terminalOutcome: string | null) => database.prepare(`
    INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name,
      status, tdarr_status, submitted_at, last_checked_at, terminal_outcome)
    VALUES ('b', ?, ?, ?, ?, 'lib', 'Series', ?, 'x', ?, ?, ?)`).run(++queueMediaId, externalRunId, path, path, status, OLD, LATER, terminalOutcome);
  const state = (id: string) => database.prepare("SELECT state, terminal_outcome, failure_code, failure_retryable, completed_at FROM transcode_runs WHERE external_run_id=?").get(id) as
    { state: string; terminal_outcome: string; failure_code: string | null; failure_retryable: number | null; completed_at: string | null };
  return { repository: createQualityControlRepository(database), database, run, queueItem, state };
}

describe("settling run records that never got an end state", () => {
  it("closes an approved output whose replacement never reported back, by what is on disk now", () => {
    const { repository, database, run, state } = fixture();
    const approved = (id: string, path: string, currentSize: number | null, createdAt = OLD) => {
      run(id, path, "processing", createdAt);
      database.prepare("UPDATE transcode_runs SET source_size_bytes = 1000, output_size_bytes = 300 WHERE external_run_id = ?").run(id);
      if (currentSize !== null) database.prepare(`
        INSERT INTO media_items (source, instance_id, media_type, title, codec_raw, codec_normalized, status, path, size_bytes, external_media_id, updated_at)
        VALUES ('sonarr', 'i', 'episode', ?, 'h264', 'h264', 'non-av1', ?, ?, ?, ?)`).run(id, path, currentSize, id, OLD);
    };
    approved("tdarr-flow:kept", "/m/kept.mkv", 1000);
    approved("tdarr-flow:replaced", "/m/replaced.mkv", 300);
    // Neither size, or no file at that path any more: nothing on disk settles it.
    approved("tdarr-flow:other", "/m/other.mkv", 777);
    approved("tdarr-flow:gone", "/m/gone.mkv", null);
    approved("tdarr-flow:busy", "/m/busy.mkv", 1000, "2026-12-20T00:00:00.000Z");
    expect(repository.settleStaleRuns(NOW)).toEqual({ superseded: 0, unconfirmed: 2 });
    expect(state("tdarr-flow:kept")).toMatchObject({ state: "failed", terminal_outcome: "failed", failure_code: "replacement-failed", failure_retryable: 1, completed_at: OLD });
    // The replacement took place; only its confirmation was lost.
    expect(state("tdarr-flow:replaced")).toMatchObject({ state: "completed", terminal_outcome: "completed", failure_code: null, completed_at: OLD });
    for (const id of ["tdarr-flow:other", "tdarr-flow:gone", "tdarr-flow:busy"]) expect(state(id).state, id).toBe("processing");
  });

  it("ends a run that never reported back at its last sign of life, so that it stays the result of its own handoff", () => {
    const { repository, database, run } = fixture();
    const path = "/m/kept.mkv";
    run("tdarr-flow:kept", path, "processing", OLD);
    database.prepare("UPDATE transcode_runs SET source_size_bytes = 1000, output_size_bytes = 300").run();
    database.prepare(`INSERT INTO media_items (source, instance_id, media_type, title, codec_raw, codec_normalized, status, path, size_bytes, external_media_id, updated_at)
      VALUES ('sonarr', 'i', 'episode', 'Kept', 'h264', 'h264', 'non-av1', ?, 1000, 'kept', ?)`).run(path, OLD);
    run("tdarr:b:1", path, "completed", "2026-12-10T09:00:00.000Z");
    // Handed over again, and still busy when the first run is closed.
    run("tdarr:b:2", path, "processing", RECENT);
    database.prepare("UPDATE transcode_runs SET started_at = created_at WHERE external_run_id LIKE 'tdarr:%'").run();
    database.prepare("UPDATE transcode_runs SET completed_at = ? WHERE external_run_id = 'tdarr:b:1'").run("2026-12-10T10:01:00.000Z");
    repository.settleStaleRuns(NOW);
    expect(database.prepare(`SELECT external_run_id FROM transcode_runs tr WHERE NOT ${reportedElsewhereSql("tr")} ORDER BY external_run_id`).pluck().all())
      .toEqual(["tdarr-flow:kept", "tdarr:b:2"]);
  });

  it("closes an old flow run as superseded when a later run of the same file reached an end state", () => {
    const { repository, run, state } = fixture();
    run("tdarr-flow:old", "/m/b.mkv", "processing", OLD);
    run("tdarr-flow:new", "/m/b.mkv", "completed", LATER);
    expect(repository.settleStaleRuns(NOW)).toEqual({ superseded: 1, unconfirmed: 0 });
    expect(state("tdarr-flow:old")).toMatchObject({ state: "failed", terminal_outcome: "failed", failure_code: "tdarr-run-superseded", failure_retryable: 0 });
    // The later run stays the file's latest record, untouched.
    expect(state("tdarr-flow:new")).toMatchObject({ state: "completed" });
    // Idempotent.
    expect(repository.settleStaleRuns(NOW)).toEqual({ superseded: 0, unconfirmed: 0 });
  });

  it("leaves open runs alone without a later end state, while recent, or while their handoff is still open", () => {
    const { repository, run, queueItem, state } = fixture();
    // No later run for this file: it may still be the one that matters.
    run("tdarr-flow:alone", "/m/c.mkv", "processing", OLD);
    // A later run of another file says nothing about this one.
    run("tdarr-flow:other", "/m/x.mkv", "completed", LATER);
    // Under a day old: Tdarr may still be working on it.
    run("tdarr-flow:recent", "/m/d.mkv", "processing", OLD, RECENT);
    run("tdarr-flow:d-new", "/m/d.mkv", "completed", LATER);
    // A handoff run is the queue monitor's, open or closed: a handoff closed through the reporter's proof keeps the
    // reporter run as its single end state.
    run("tdarr:b:2", "/m/e.mkv", "queued", OLD);
    queueItem("tdarr:b:2", "/m/e.mkv", "queued", null);
    run("tdarr:b:3", "/m/g.mp4", "queued", OLD);
    queueItem("tdarr:b:3", "/m/g.mp4", "completed", "completed");
    run("tdarr-flow:e-new", "/m/e.mkv", "completed", LATER);
    run("tdarr-flow:g-new", "/m/g.mp4", "completed", LATER);
    // A later run that is itself still open supersedes nothing.
    run("tdarr-flow:f-old", "/m/f.mkv", "processing", OLD);
    run("tdarr-flow:f-new", "/m/f.mkv", "processing", LATER);
    expect(repository.settleStaleRuns(NOW)).toEqual({ superseded: 0, unconfirmed: 0 });
    for (const id of ["tdarr-flow:alone", "tdarr-flow:recent", "tdarr-flow:f-old"]) expect(state(id).state).toBe("processing");
    expect(state("tdarr:b:2").state).toBe("queued");
    expect(state("tdarr:b:3").state).toBe("queued");
  });
});
