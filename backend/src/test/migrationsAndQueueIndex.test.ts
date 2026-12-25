import { readdirSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { resolveMigrationsDirectory, runMigrations } from "../db/migrate";
import { ACTIVE_TDARR_QUEUE_STATUSES, createOperationsRepository } from "../repositories/operationsRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

// Both were applied under their full file names long ago; renaming either
// would replay it on every existing database. No new pair may join them.
const HISTORIC_DUPLICATE_PREFIXES: Record<string, string[]> = {
  "028": ["028_tdarr_admission_capacity.sql", "028_tdarr_queue_source_metadata.sql"],
};

describe("migration numbering", () => {
  it("gives every new migration its own numeric prefix", () => {
    const byPrefix = new Map<string, string[]>();
    for (const file of readdirSync(resolveMigrationsDirectory()).filter((name) => name.endsWith(".sql")).sort()) {
      const prefix = /^(\d+)_/.exec(file)?.[1];
      expect(prefix, `${file} must start with a numeric prefix`).toBeDefined();
      byPrefix.set(prefix!, [...(byPrefix.get(prefix!) ?? []), file]);
    }
    const duplicates = Object.fromEntries([...byPrefix].filter(([, files]) => files.length > 1));
    expect(duplicates).toEqual(HISTORIC_DUPLICATE_PREFIXES);
  });
});

describe("Tdarr queue list index", () => {
  it("reads the newest queue items in index order instead of sorting the whole table", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const prepared: string[] = [];
    const original = database.prepare.bind(database);
    (database as { prepare: typeof database.prepare }).prepare = ((sql: string) => { prepared.push(sql); return original(sql); }) as typeof database.prepare;
    createOperationsRepository(database).listTdarrQueueItems(100);
    (database as { prepare: typeof database.prepare }).prepare = original;

    const listSql = prepared.find((sql) => /ORDER BY q\.submitted_at DESC, q\.id DESC/.test(sql));
    expect(listSql).toBeDefined();
    const plan = (database.prepare(`EXPLAIN QUERY PLAN ${listSql}`).all(100) as Array<{ detail: string }>).map((step) => step.detail);
    expect(plan.some((detail) => /SCAN q USING INDEX idx_tdarr_queue_items_submitted/.test(detail))).toBe(true);
    expect(plan.some((detail) => /USE TEMP B-TREE FOR ORDER BY/.test(detail))).toBe(false);
  });
});

describe("Tdarr active queue lookup", () => {
  it("names every non-terminal status the CHECK constraint allows", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const tableSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tdarr_queue_items'").pluck().get() as string;
    const allowed = /status TEXT NOT NULL CHECK \(status IN \(([^)]*)\)\)/.exec(tableSql)?.[1]?.split(",").map(value => value.trim().replace(/'/g, ""));
    expect(allowed?.filter(status => status !== "completed" && status !== "failed").sort()).toEqual([...ACTIVE_TDARR_QUEUE_STATUSES].sort());
  });

  it("starts from the status index instead of walking every queue item", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const prepared: string[] = [];
    const original = database.prepare.bind(database);
    (database as { prepare: typeof database.prepare }).prepare = ((sql: string) => { prepared.push(sql); return original(sql); }) as typeof database.prepare;
    createOperationsRepository(database).listActiveTdarrQueueItems(100);
    (database as { prepare: typeof database.prepare }).prepare = original;

    const activeSql = prepared.find((sql) => /WITH active AS MATERIALIZED/.test(sql));
    expect(activeSql).toBeDefined();
    const plan = (database.prepare(`EXPLAIN QUERY PLAN ${activeSql}`).all(100) as Array<{ detail: string }>).map((step) => step.detail);
    expect(plan.some((detail) => /idx_tdarr_queue_items_active \(status=\?\)/.test(detail))).toBe(true);
    expect(plan.some((detail) => /SEARCH q USING INTEGER PRIMARY KEY/.test(detail))).toBe(true);
    expect(plan.some((detail) => /SCAN q\b/.test(detail))).toBe(false);
  });

  it("returns only non-terminal items, oldest first", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    database.prepare(`INSERT INTO conversion_batches (batch_id, selection_hash, media_ids_json, status, created_at, updated_at, idempotency_key)
      VALUES ('b', 'h', '[]', 'submitted', '2026-11-17T10:00:00.000Z', '2026-11-17T10:00:00.000Z', 'k')`).run();
    const insert = database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at)
      VALUES ('b', ?, ?, ?, ?, 'l', 'L', ?, ?)`);
    const media = database.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
      VALUES (?, 'radarr', 'movie', ?, 'h264', 'non-av1', ?, ?, '2026-11-17T10:00:00.000Z')`);
    const statuses = ["completed", "processing", "failed", "unknown", "queued", "submitted", "scanning"] as const;
    statuses.forEach((status, index) => {
      media.run(index + 1, status, `/m/${status}.mkv`, String(index + 1));
      insert.run(index + 1, `run-${status}`, `/m/${status}.mkv`, `/t/${status}.mkv`, status, `2026-11-17T10:0${9 - index}:00.000Z`);
    });
    expect(createOperationsRepository(database).listActiveTdarrQueueItems(100).map(item => item.status))
      .toEqual(["scanning", "submitted", "queued", "unknown", "processing"]);
    expect(createOperationsRepository(database).listActiveTdarrQueueItems(2).map(item => item.status)).toEqual(["scanning", "submitted"]);
  });
});

describe("Tdarr preservation reconciliation lookup", () => {
  function queueFixture() {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    database.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
      VALUES (1, 'radarr', 'movie', 'Film', 'h264', 'non-av1', '/movies/film.mkv', '1', '2026-11-17T10:00:00.000Z')`).run();
    database.prepare(`INSERT INTO conversion_batches (batch_id, selection_hash, media_ids_json, status, created_at, updated_at, idempotency_key)
      VALUES ('b1', 'h1', '[1]', 'submitted', '2026-11-17T10:00:00.000Z', '2026-11-17T10:00:00.000Z', 'k1'),
             ('b2', 'h2', '[1]', 'submitted', '2026-11-17T10:00:00.000Z', '2026-11-17T10:00:00.000Z', 'k2'),
             ('b3', 'h3', '[1]', 'submitted', '2026-11-17T10:00:00.000Z', '2026-11-17T10:00:00.000Z', 'k3')`).run();
    const insert = database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at, terminal_outcome)
      VALUES (?, 1, ?, ?, '/mnt/film.mkv', 'films', 'Films', ?, ?, ?)`);
    insert.run("b1", "run-old", "/movies/film.mkv", "failed", "2026-11-17T10:01:00.000Z", "failed");
    insert.run("b2", "run-new", "/Movies/Film.mkv", "failed", "2026-11-17T10:05:00.000Z", "failed");
    insert.run("b3", "run-done", "/movies/film.mkv", "completed", "2026-11-17T10:09:00.000Z", "completed");
    const outcome = () => Object.fromEntries((database.prepare("SELECT external_run_id AS id, terminal_outcome AS outcome FROM tdarr_queue_items").all() as Array<{ id: string; outcome: string }>).map((row) => [row.id, row.outcome]));
    return { database, repository: createOperationsRepository(database), outcome };
  }

  it("prefers the handoff with the run id, else the newest failed handoff for the path", () => {
    const { repository, outcome } = queueFixture();
    expect(repository.reconcileTdarrQueuePreservation("/movies/film.mkv", "run-old", "quality-size-tradeoff", null, "2026-11-17T11:00:00.000Z")).toBe(1);
    expect(outcome()).toEqual({ "run-old": "retained", "run-new": "failed", "run-done": "completed" });
    expect(repository.reconcileTdarrQueuePreservation("/MOVIES/film.mkv", "unknown-run", "quality-size-tradeoff", null, "2026-11-17T11:00:00.000Z")).toBe(1);
    expect(outcome()).toEqual({ "run-old": "retained", "run-new": "retained", "run-done": "completed" });
    // A completed handoff found by its run id is never overwritten, and no fallback applies.
    expect(repository.reconcileTdarrQueuePreservation("/movies/film.mkv", "run-done", "quality-size-tradeoff", null, "2026-11-17T11:00:00.000Z")).toBe(0);
    expect(repository.reconcileTdarrQueuePreservation("/movies/other.mkv", "unknown-run", "quality-size-tradeoff", null, "2026-11-17T11:00:00.000Z")).toBe(0);
  });

  it("finds both candidates through indexes", () => {
    const { database } = queueFixture();
    const plan = (sql: string, ...args: unknown[]) => (database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((step) => step.detail).join("\n");
    expect(plan("SELECT id FROM tdarr_queue_items WHERE external_run_id = ?", "x")).toMatch(/USING (COVERING )?INDEX sqlite_autoindex_tdarr_queue_items/);
    const byPath = plan(`SELECT id FROM tdarr_queue_items INDEXED BY idx_tdarr_queue_items_source_path_submitted
      WHERE source_path = ? COLLATE NOCASE AND status = 'failed' ORDER BY source_path COLLATE NOCASE, submitted_at DESC, id DESC LIMIT 1`, "/movies/film.mkv");
    expect(byPath).toMatch(/USING INDEX idx_tdarr_queue_items_source_path_submitted \(source_path=\?\)/);
    expect(byPath).not.toMatch(/TEMP B-TREE/);
  });
});
