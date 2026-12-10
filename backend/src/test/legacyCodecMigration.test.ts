import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { resolveMigrationsDirectory, runMigrations } from "../db/migrate";
import { normalizeCodec, toCodecStatus } from "../domain/media";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";

const connections: DatabaseConnection[] = [];
afterEach(() => { for (const db of connections.splice(0)) db.close(); });

function database(legacy = false) {
  const db = createDatabaseConnection(":memory:");
  connections.push(db);
  if (!legacy) { runMigrations(db); return db; }
  db.exec("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
  const directory = resolveMigrationsDirectory();
  for (const name of readdirSync(directory).filter((name) => name.endsWith(".sql") && name < "030_").sort()) {
    db.transaction(() => {
      db.exec(readFileSync(join(directory, name), "utf8"));
      db.prepare("INSERT INTO schema_migrations(id) VALUES (?)").run(name);
    })();
  }
  return db;
}

function media(codecRaw: string, externalMediaId = codecRaw): MediaRecordInput {
  const codecNormalized = normalizeCodec(codecRaw);
  return {
    source: "sonarr", mediaType: "episode", title: externalMediaId, secondaryTitle: "S01E01",
    codecRaw, codecNormalized, status: toCodecStatus(codecNormalized), resolution: "1080p",
    sizeBytes: 1000, path: `/Series/${externalMediaId}.mkv`, qualityProfile: "HD",
    externalMediaId, updatedAt: "2026-10-03T11:00:00Z", lastImportedAt: "2026-10-03T10:00:00Z",
  };
}

describe("legacy codec persistence migration", () => {
  it("imports recognized legacy codecs without aborting a mixed source batch", () => {
    const db = database();
    const repository = createMediaRepository(db);
    expect(() => repository.upsertMany([media("H264"), media("VC-1"), media("Xvid"), media("VP9")])).not.toThrow();
    expect(repository.queryItems({ codec: "other" }).map((row) => row.codecRaw).sort()).toEqual(["VC-1", "VP9", "Xvid"]);
    expect(repository.listAll().filter((row) => row.codecNormalized === "other").every((row) => row.status === "non-av1")).toBe(true);
    expect(() => db.exec("UPDATE media_items SET codec_normalized = 'unsupported'")).toThrow(/CHECK constraint/);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("upgrades existing rows without losing decisions, quality links, indexes or allocated identities", () => {
    const db = database(true);
    const repository = createMediaRepository(db);
    repository.upsertMany([media("H264", "existing"), media("H264", "deleted")]);
    const existing = repository.queryItems({ search: "existing" })[0];
    const deleted = repository.queryItems({ search: "deleted" })[0];
    db.prepare("INSERT INTO media_decisions VALUES (?, 'ignored', 'preserve operator decision', '2026-10-03')").run(existing.id);
    db.prepare("INSERT INTO transcode_runs(external_run_id, media_id, source_path, state, created_at, updated_at) VALUES ('failed-existing', ?, ?, 'failed', '2026-10-03', '2026-10-03')").run(existing.id, existing.path);
    db.prepare("INSERT INTO quality_recovery_requests(external_run_id, failed_run_id, media_id, source_path, source_size_bytes, attempt, status, created_at) VALUES ('recovery-existing', 'failed-existing', ?, ?, 1000, 1, 'pending', '2026-10-03')").run(existing.id, existing.path);
    db.exec("CREATE INDEX custom_media_title ON media_items(title)");
    db.exec("CREATE TABLE migration_test_changes (media_id INTEGER); CREATE TRIGGER custom_media_update AFTER UPDATE ON media_items BEGIN INSERT INTO migration_test_changes VALUES (new.id); END;");
    db.prepare("DELETE FROM media_items WHERE id = ?").run(deleted.id);
    const before = db.prepare("SELECT * FROM media_items").all();
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='media_items' ORDER BY name").all();

    runMigrations(db);
    runMigrations(db);

    expect(db.prepare("SELECT * FROM media_items").all()).toEqual(before);
    expect(db.prepare("SELECT disposition, note FROM media_decisions WHERE media_id=?").get(existing.id)).toEqual({ disposition: "ignored", note: "preserve operator decision" });
    expect(db.prepare("SELECT media_id FROM transcode_runs WHERE external_run_id='failed-existing'").get()).toEqual({ media_id: existing.id });
    expect(db.prepare("SELECT media_id, status FROM quality_recovery_requests WHERE external_run_id='recovery-existing'").get()).toEqual({ media_id: existing.id, status: "pending" });
    const migratedIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='media_items' ORDER BY name").all();
    expect(migratedIndexes).toEqual(expect.arrayContaining(indexes));
    expect(migratedIndexes).toHaveLength(indexes.length + 4);
    expect(migratedIndexes).toContainEqual({ name: "idx_media_items_canonical_path" });
    expect(migratedIndexes).toContainEqual({ name: "idx_media_items_priority_order" });
    expect(migratedIndexes).toContainEqual({ name: "idx_media_items_recent_import" });
    expect(migratedIndexes).toContainEqual({ name: "idx_media_items_updated_at" });
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(() => createMediaRepository(db).upsertMany([media("VC-1", "new")])).not.toThrow();
    expect(createMediaRepository(db).queryItems({ search: "new" })[0].id).toBeGreaterThan(deleted.id);
    createMediaRepository(db).upsertMany([{ ...media("H264", "existing"), title: "Updated title" }]);
    expect(db.prepare("SELECT media_id FROM migration_test_changes").all()).toEqual([{ media_id: existing.id }]);
  });

  it("rolls back the rebuild and restores foreign-key enforcement when existing links are invalid", () => {
    const db = database(true);
    createMediaRepository(db).upsertMany([media("H264", "existing")]);
    const before = db.prepare("SELECT * FROM media_items").all();
    db.pragma("foreign_keys=OFF");
    db.exec("INSERT INTO media_decisions VALUES (9999, 'ignored', NULL, '2026-10-03')");
    db.pragma("foreign_keys=ON");
    expect(() => runMigrations(db)).toThrow(/foreign.key/i);
    expect(db.prepare("SELECT * FROM media_items").all()).toEqual(before);
    expect(db.prepare("SELECT id FROM schema_migrations WHERE id='030_legacy_video_codecs.sql'").get()).toBeUndefined();
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(() => createMediaRepository(db).upsertMany([media("VC-1", "new")])).toThrow(/CHECK constraint/);
  });
});
