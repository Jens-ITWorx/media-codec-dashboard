import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { applyPendingRestore, createBackupService } from "../services/backupService";

const tempDirectories: string[] = [];
afterEach(() => { for (const directory of tempDirectories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function fixture(options: { inspectBackup?: (path: string) => { valid: boolean; schemaVersion: string | null }; onSessionsKept?: (reason: string) => void } = {}) {
  const root = mkdtempSync(join(tmpdir(), "media-codec-backup-"));
  tempDirectories.push(root);
  const sqlitePath = join(root, "dashboard.db");
  const backupDir = join(root, "backups");
  const database = createDatabaseConnection(sqlitePath);
  runMigrations(database);
  return {
    root,
    sqlitePath,
    backupDir,
    database,
    service: createBackupService({ database, backupDir, sqlitePath, ...options }),
  };
}

describe("backup service", () => {
  it("creates and validates an online backup using the current schema", async () => {
    const { database, service } = fixture();
    const backup = await service.create();
    expect(backup.valid).toBe(true);
    expect(backup.schemaVersion).toBe("052_session_idle_ttl.sql");
    expect(service.resolve(backup.name)).not.toBeNull();
    expect(service.resolve("../dashboard.db")).toBeNull();
    database.close();
  }, 30_000);

  it("removes a half-written backup when the online backup fails, so it never counts as the newest", async () => {
    const { backupDir, database, service } = fixture();
    const backup = vi.spyOn(database, "backup").mockImplementation(async (path: string) => {
      writeFileSync(path, "partial");
      throw new Error("SQLITE_FULL: database or disk is full");
    });
    await expect(service.create()).rejects.toThrow("SQLITE_FULL");
    expect(service.list()).toEqual([]);
    expect(service.newestBackupAt()).toBeNull();
    expect(existsSync(backupDir)).toBe(true);
    backup.mockRestore();
    database.close();
  }, 30_000);

  it("does not count a restore safety copy as the newest scheduled backup", async () => {
    const { backupDir, database, service } = fixture();
    const made = await service.create();
    writeFileSync(join(backupDir, "media-codec-dashboard-2099-01-01T00-00-00-000Z-safety.db"), "safety");
    expect(service.newestBackupAt()?.toISOString()).toBe(made.createdAt);
    database.close();
  }, 30_000);

  it("rejects the current migration when recovery identity bindings are absent", async () => {
    const { database, service } = fixture();
    database.exec("DROP TABLE quality_recovery_dispatches");
    await expect(service.create()).rejects.toThrow();
    database.close();
  });

  it("rejects a current-schema backup missing its playback verdict column", async () => {
    const { database, service } = fixture();
    database.exec("ALTER TABLE quality_assessments DROP COLUMN playback_status");
    await expect(service.create()).rejects.toThrow("integrity check");
    database.close();
  });

  it("removes a malformed restore marker instead of entering a restart loop", () => {
    const { database, sqlitePath, backupDir } = fixture();
    database.close();
    const marker = `${sqlitePath}.restore-request.json`;
    writeFileSync(marker, "not json");
    expect(() => applyPendingRestore(sqlitePath, backupDir)).toThrow(/Invalid pending restore request/);
    expect(existsSync(marker)).toBe(false);
  });

  it("restores without the sessions in the backup, so a sign-out everywhere stays in force", async () => {
    const { database, sqlitePath, backupDir, service } = fixture();
    database.prepare("INSERT INTO auth_sessions (id_hash, token_fingerprint, expires_at, absolute_expires_at, idle_ttl_ms) VALUES ('h', 'f', 9999999999999, 9999999999999, 2592000000)").run();
    const backup = await service.create();
    // A backup from before sessions were left out of it.
    const older = new Database(join(backupDir, backup.name));
    older.prepare("INSERT INTO auth_sessions (id_hash, token_fingerprint, expires_at, absolute_expires_at, idle_ttl_ms) VALUES ('h', 'f', 9999999999999, 9999999999999, 2592000000)").run();
    older.close();
    service.scheduleRestore(backup.name);
    database.close();
    expect(applyPendingRestore(sqlitePath, backupDir)).toBe(true);
    const restored = createDatabaseConnection(sqlitePath);
    expect((restored.prepare("SELECT COUNT(*) AS count FROM auth_sessions").get() as { count: number }).count).toBe(0);
    restored.close();
  });

  describe("sessions in the live database", () => {
    const insertSession = (database: Database.Database, id: string) => database.prepare(
      "INSERT INTO auth_sessions (id_hash, token_fingerprint, expires_at, absolute_expires_at, idle_ttl_ms) VALUES (?, 'FINGERPRINT-OF-THE-TOKEN', 9999999999999, 9999999999999, NULL)").run(id);
    const sessionsIn = (database: Database.Database) => (database.prepare("SELECT COUNT(*) AS count FROM auth_sessions").get() as { count: number }).count;

    it("stay out of the backup file, in rows and in bytes, and stay in the live database", async () => {
      const { backupDir, database, service } = fixture();
      insertSession(database, "SESSION-HASH-ONE");
      insertSession(database, "SESSION-HASH-TWO");
      const backup = await service.create();
      const path = service.resolve(backup.name)!;
      const bytes = readFileSync(path);
      expect(backup).toMatchObject({ valid: true, schemaVersion: "052_session_idle_ttl.sql", sizeBytes: bytes.length });
      expect(bytes.includes("SESSION-HASH")).toBe(false);
      expect(bytes.includes("FINGERPRINT-OF-THE-TOKEN")).toBe(false);
      const copy = new Database(path, { readonly: true });
      expect(sessionsIn(copy)).toBe(0);
      copy.close();
      expect(sessionsIn(database)).toBe(2);
      // One self-contained file next to its validation record: no journal of any kind.
      expect(service.list()).toEqual([backup]);
      expect(readdirSync(backupDir).sort()).toEqual([`.${backup.name}.validation.json`, backup.name]);
      database.close();
    }, 30_000);

    it("are gone before the file is inspected", async () => {
      const seen: number[] = [];
      const { database, service } = fixture({
        inspectBackup: (path) => {
          const copy = new Database(path, { readonly: true });
          seen.push(sessionsIn(copy));
          copy.close();
          return { valid: true, schemaVersion: "052_session_idle_ttl.sql" };
        },
      });
      insertSession(database, "SESSION-HASH-ONE");
      await service.create();
      expect(seen).toEqual([0]);
      database.close();
    }, 30_000);

    it("do not cost the backup when they cannot be removed: an intact file still counts", async () => {
      const onSessionsKept = vi.fn();
      const { backupDir, database, service } = fixture({ onSessionsKept });
      insertSession(database, "SESSION-HASH-ONE");
      database.exec("CREATE TRIGGER keep_sessions BEFORE DELETE ON auth_sessions BEGIN SELECT RAISE(ABORT, 'kept'); END");
      const backup = await service.create();
      expect(backup.valid).toBe(true);
      expect(service.list()).toEqual([backup]);
      expect(onSessionsKept).toHaveBeenCalledWith(expect.stringContaining("kept"));
      expect(readdirSync(backupDir).sort()).toEqual([`.${backup.name}.validation.json`, backup.name]);
      database.close();
    }, 30_000);

    it("cannot be removed from a damaged copy, which is still rejected and cleaned up", async () => {
      const { backupDir, database, service } = fixture({ onSessionsKept: vi.fn() });
      const online = vi.spyOn(database, "backup").mockImplementation(async (path: string) => { writeFileSync(path, "not a database"); return { totalPages: 1, remainingPages: 0 }; });
      await expect(service.create()).rejects.toThrow("integrity check");
      expect(readdirSync(backupDir)).toEqual([]);
      online.mockRestore();
      database.close();
    }, 30_000);
  });

  it("stages and applies a verified restore with a safety copy", async () => {
    const { database, sqlitePath, backupDir, service } = fixture();
    const backup = await service.create();
    service.scheduleRestore(backup.name);
    expect(readFileSync(`${sqlitePath}.restore-request.json`, "utf8")).toContain(backup.name);
    database.close();
    expect(applyPendingRestore(sqlitePath, backupDir)).toBe(true);
    expect(applyPendingRestore(sqlitePath, backupDir)).toBe(false);
  });

  it("migrates a restored pre-048 backup before notifications are read (Afwerking slice 6 review)", async () => {
    const { database, sqlitePath, backupDir, service } = fixture();
    database.prepare("INSERT INTO notification_events (kind, severity, title, message, created_at) VALUES ('sync-failed', 'critical', 't', 'm', '2026-11-18T03:52:00.000Z')").run();
    // Make the live database look like schema 047: no resolved_at, no 048 in the history.
    database.exec("ALTER TABLE notification_events DROP COLUMN resolved_at");
    database.exec("DROP TABLE library_integrity_files; DROP TABLE library_integrity_scans");
    database.exec("ALTER TABLE auth_sessions DROP COLUMN idle_ttl_ms");
    database.prepare("DELETE FROM schema_migrations WHERE id >= '048'").run();
    const backup = await service.create();
    expect(backup).toMatchObject({ valid: true, schemaVersion: "047_quality_assessment_recorded_at.sql" });
    service.scheduleRestore(backup.name);
    database.close();

    // Startup order in server.ts: restore, open, migrate, then serve.
    expect(applyPendingRestore(sqlitePath, backupDir)).toBe(true);
    const restored = createDatabaseConnection(sqlitePath);
    runMigrations(restored);
    const rows = createOperationsRepository(restored).listNotifications() as Array<{ kind: string; resolvedAt: string | null }>;
    expect(rows).toEqual([expect.objectContaining({ kind: "sync-failed", resolvedAt: null })]);
    restored.close();
  }, 30_000);

  it("revalidates a staged restore and preserves the current database when it changed", async () => {
    const { database, sqlitePath, backupDir, service } = fixture();
    const backup = await service.create();
    service.scheduleRestore(backup.name);
    writeFileSync(join(backupDir, backup.name), "corrupted after scheduling");
    database.close();

    expect(() => applyPendingRestore(sqlitePath, backupDir)).toThrow(
      /Pending restore backup failed validation/,
    );
    expect(existsSync(sqlitePath)).toBe(true);
    expect(existsSync(`${sqlitePath}.restore-request.json`)).toBe(false);
  });

  it("persists validation by file signature and revalidates changed backups", async () => {
    const inspectBackup = vi.fn(() => ({ valid: true, schemaVersion: "010_tdarr_queue.sql" }));
    const { backupDir, database, service } = fixture({ inspectBackup });
    const backup = await service.create();

    expect(inspectBackup).toHaveBeenCalledOnce();
    expect(existsSync(join(backupDir, `.${backup.name}.validation.json`))).toBe(true);

    service.list();
    service.list();
    expect(inspectBackup).toHaveBeenCalledOnce();

    const backupPath = service.resolve(backup.name);
    expect(backupPath).not.toBeNull();
    writeFileSync(backupPath!, "changed backup contents");
    service.list();
    expect(inspectBackup).toHaveBeenCalledTimes(2);
    database.close();
  });

  it("rejects a structurally incomplete database that only claims the current schema", () => {
    const { backupDir, database, service } = fixture();
    const forgedPath = join(
      backupDir,
      "media-codec-dashboard-2026-08-23T20-00-00-000Z.db",
    );
    const forged = new Database(forgedPath);
    forged.exec(`
      CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE media_items (id INTEGER PRIMARY KEY);
    `);
    const recordMigration = forged.prepare(
      "INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)",
    );
    for (const migration of [
      "001_init.sql",
      "002_media_artwork.sql",
      "003_operations.sql",
      "004_performance_indexes.sql",
      "005_conversion_batches.sql",
      "006_instance_partition.sql",
      "007_conversion_handoff_idempotency.sql",
      "008_stable_source_identity.sql",
      "009_quality_control.sql",
      "010_tdarr_queue.sql",
    ]) {
      recordMigration.run(migration, "2026-08-23T20:00:00.000Z");
    }
    forged.close();

    expect(service.list()).toEqual([
      expect.objectContaining({
        name: "media-codec-dashboard-2026-08-23T20-00-00-000Z.db",
        schemaVersion: "010_tdarr_queue.sql",
        valid: false,
      }),
    ]);
    database.close();
  }, 15_000);
});
