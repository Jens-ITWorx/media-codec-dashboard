import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

function media(index: number, updatedAt = "2026-11-17T10:00:00.000Z") {
  return {
    source: "radarr" as const, instanceId: "default", mediaType: "movie" as const, title: `Film ${index}`,
    secondaryTitle: null, codecRaw: "H264", codecNormalized: "h264" as const, status: "non-av1" as const,
    resolution: "1080p", sizeBytes: 1_000, path: `/movies/film-${index}.mkv`, qualityProfile: "HD-1080p",
    externalMediaId: `movie-${index}`, updatedAt, lastImportedAt: updatedAt,
  };
}

/** Counts how often the revision query really runs. */
function countRevisionReads(database: DatabaseConnection): () => number {
  let reads = 0;
  const original = database.prepare.bind(database);
  (database as { prepare: typeof database.prepare }).prepare = ((sql: string) => {
    const statement = original(sql);
    if (/MAX\(updated_at\)/.test(sql) && /COUNT\(\*\)/.test(sql)) {
      const get = statement.get.bind(statement);
      (statement as { get: typeof statement.get }).get = ((...args: unknown[]) => { reads += 1; return get(...(args as [])); }) as typeof statement.get;
    }
    return statement;
  }) as typeof database.prepare;
  return () => reads;
}

const truth = (database: DatabaseConnection) => database.prepare("SELECT COUNT(1) AS total, MAX(updated_at) AS latestUpdatedAt FROM media_items").get();

describe("media library revision", () => {
  it("answers repeated stale checks without querying the table again", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const reads = countRevisionReads(database);
    const repository = createMediaRepository(database);
    repository.upsertMany([media(1)]);

    expect(repository.getRevision()).toEqual(truth(database));
    for (let index = 0; index < 5; index += 1) repository.getRevision();
    expect(reads()).toBe(1);

    // Every kind of write on this connection, through any repository or raw SQL.
    createMediaRepository(database).upsertMany([media(2, "2026-11-17T11:00:00.000Z")]);
    expect(repository.getRevision()).toEqual(truth(database));
    database.prepare("UPDATE media_items SET updated_at = '2026-11-17T12:00:00.000Z' WHERE path = '/movies/film-1.mkv'").run();
    expect(repository.getRevision()).toEqual(truth(database));
    database.prepare("DELETE FROM media_items WHERE path = '/movies/film-2.mkv'").run();
    expect(repository.getRevision()).toEqual(truth(database));
    expect(reads()).toBe(4);
  });

  it("never reuses a revision across a rolled-back write", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createMediaRepository(database);
    repository.upsertMany([media(1)]);
    repository.getRevision();
    const insert = (index: number, updatedAt: string) => database.prepare(`INSERT INTO media_items
      (source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
      VALUES ('radarr', 'movie', 'x', 'h264', 'non-av1', ?, ?, ?)`).run(`/movies/r-${index}.mkv`, `r-${index}`, updatedAt);

    expect(() => database.transaction(() => {
      insert(1, "2026-11-17T13:00:00.000Z");
      expect(repository.getRevision()).toEqual(truth(database));
      throw new Error("rollback");
    })()).toThrow("rollback");
    database.transaction(() => { insert(2, "2026-11-17T14:00:00.000Z"); })();
    expect(repository.getRevision()).toEqual(truth(database));
    expect(repository.getRevision().latestUpdatedAt).toBe("2026-11-17T14:00:00.000Z");
  });

  it("notices commits from another connection", () => {
    const root = mkdtempSync(join(tmpdir(), "media-revision-"));
    const path = join(root, "dashboard.db");
    const database = createDatabaseConnection(path);
    runMigrations(database);
    const other = createDatabaseConnection(path);
    cleanup.push(() => { other.close(); database.close(); rmSync(root, { recursive: true, force: true }); });
    const repository = createMediaRepository(database);
    expect(repository.getRevision()).toEqual({ total: 0, latestUpdatedAt: null });

    createMediaRepository(other).upsertMany([media(1)]);
    expect(repository.getRevision()).toEqual(truth(database));
    expect(repository.getRevision().total).toBe(1);
  });
});
