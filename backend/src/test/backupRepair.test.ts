import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { repairDanglingRecoveryParents } from "../db/recoveryParentRepair";
import { createBackupService } from "../services/backupService";
import { createBackupSchedule, STARTUP_BACKUP_DELAY_MS } from "../services/backupSchedule";
import { createScheduler } from "../services/scheduler";

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanup.length > 0) cleanup.pop()?.();
});

const AT = "2026-11-20T01:00:00.000Z";
const HOUR = 60 * 60 * 1_000;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "media-codec-backup-repair-"));
  const sqlitePath = join(root, "dashboard.db");
  const backupDir = join(root, "backups");
  const database = createDatabaseConnection(sqlitePath);
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  cleanup.push(() => database.close());
  runMigrations(database);
  return { database, backupDir, service: createBackupService({ database, backupDir, sqlitePath }) };
}

/** A finished recovery whose parent attempt was deleted outside the application, as found live. */
function danglingRecovery(database: DatabaseConnection, id: string) {
  database.prepare(`INSERT INTO transcode_runs (external_run_id, source_path, state, created_at, updated_at)
    VALUES (?, '/tv/a.mkv', 'failed', ?, ?)`).run(`failed-${id}`, AT, AT);
  database.prepare(`INSERT INTO quality_retry_attempts (external_run_id, source_path, source_fingerprint, source_size_bytes, attempt, status, reason, created_at)
    VALUES (?, '/tv/a.mkv', 'fp', 100, 1, 'review', 'test', ?)`).run(`attempt-${id}`, AT);
  database.prepare(`INSERT INTO quality_recovery_requests (external_run_id, failed_run_id, source_path, source_size_bytes, parent_run_id, attempt, status, created_at)
    VALUES (?, ?, '/tv/a.mkv', 100, ?, 2, 'finished', ?)`).run(`recovery:${id}`, `failed-${id}`, `attempt-${id}`, AT);
  database.pragma("foreign_keys = OFF");
  database.prepare("DELETE FROM quality_retry_attempts WHERE external_run_id = ?").run(`attempt-${id}`);
  database.pragma("foreign_keys = ON");
}

describe("backups and dangling recovery parents", () => {
  it("names the reason a backup is rejected and leaves no files of it behind", async () => {
    const { database, backupDir, service } = fixture();
    danglingRecovery(database, "1");
    danglingRecovery(database, "2");
    await expect(service.create()).rejects.toThrow(
      "The SQLite backup failed its integrity check: verwijzingsfouten: 2× quality_recovery_requests → quality_retry_attempts",
    );
    expect(readdirSync(backupDir).filter((name) => !name.startsWith("."))).toEqual([]);
    expect(service.newestBackupAt()).toBeNull();
  }, 30_000);

  it("clears only the parents that point at nothing, after which backups pass again", async () => {
    const { database, service } = fixture();
    danglingRecovery(database, "1");
    database.prepare(`INSERT INTO quality_retry_attempts (external_run_id, source_path, source_fingerprint, source_size_bytes, attempt, status, reason, created_at)
      VALUES ('attempt-kept', '/tv/b.mkv', 'fp', 100, 1, 'review', 'test', ?)`).run(AT);
    database.prepare(`INSERT INTO transcode_runs (external_run_id, source_path, state, created_at, updated_at) VALUES ('failed-kept', '/tv/b.mkv', 'failed', ?, ?)`).run(AT, AT);
    database.prepare(`INSERT INTO quality_recovery_requests (external_run_id, failed_run_id, source_path, source_size_bytes, parent_run_id, attempt, status, created_at)
      VALUES ('recovery:kept', 'failed-kept', '/tv/b.mkv', 100, 'attempt-kept', 2, 'finished', ?)`).run(AT);

    expect(repairDanglingRecoveryParents(database)).toBe(1);
    expect(repairDanglingRecoveryParents(database)).toBe(0);
    expect(database.prepare("SELECT external_run_id, parent_run_id, attempt, status FROM quality_recovery_requests ORDER BY external_run_id").all()).toEqual([
      { external_run_id: "recovery:1", parent_run_id: null, attempt: 2, status: "finished" },
      { external_run_id: "recovery:kept", parent_run_id: "attempt-kept", attempt: 2, status: "finished" },
    ]);
    expect(database.pragma("foreign_key_check")).toEqual([]);
    const backup = await service.create();
    expect(backup.valid).toBe(true);
    expect(service.newestBackupAt()?.toISOString()).toBe(backup.createdAt);
  }, 30_000);

  it("removes sidecars that rejected backups left, and nothing else", async () => {
    const { backupDir, service } = fixture();
    const leftover = "media-codec-dashboard-2026-12-16T17-06-24-589Z.db";
    writeFileSync(join(backupDir, `${leftover}-shm`), "");
    writeFileSync(join(backupDir, `${leftover}-wal`), "");
    writeFileSync(join(backupDir, "ARCHIVED-TO-DISK12-20261018.txt"), "kept");
    const backup = await service.create();
    expect(existsSync(join(backupDir, `${leftover}-shm`))).toBe(false);
    expect(existsSync(join(backupDir, `${leftover}-wal`))).toBe(false);
    expect(existsSync(join(backupDir, "ARCHIVED-TO-DISK12-20261018.txt"))).toBe(true);
    expect(existsSync(join(backupDir, backup.name))).toBe(true);
  }, 30_000);
});

describe("backup schedule", () => {
  const interval = 24 * HOUR;
  const now = Date.parse("2026-12-22T18:00:00.000Z");

  it("is due one interval after the newest backup, never sooner than the startup delay", () => {
    let newest: Date | null = null;
    const schedule = createBackupSchedule({
      backups: { create: async () => undefined, newestBackupAt: () => newest },
      intervalMs: interval,
      notify: () => undefined,
      now: () => now,
    });
    expect(schedule.firstRunDelayMs()).toBe(STARTUP_BACKUP_DELAY_MS);
    newest = new Date(now - HOUR);
    expect(schedule.firstRunDelayMs()).toBe(23 * HOUR);
    newest = new Date(now - 27 * 24 * HOUR);
    expect(schedule.firstRunDelayMs()).toBe(STARTUP_BACKUP_DELAY_MS);
  });

  it("turns a failure into a critical notification with its reason, and reports the recovery once", async () => {
    const notify = vi.fn();
    let fail = true;
    const schedule = createBackupSchedule({
      backups: {
        create: async () => { if (fail) throw new Error("The SQLite backup failed its integrity check: verwijzingsfouten: 31× a → b"); },
        newestBackupAt: () => new Date("2026-11-25T20:48:15.293Z"),
      },
      intervalMs: interval,
      notify,
      now: () => now,
    });
    await expect(schedule.run()).rejects.toThrow("verwijzingsfouten");
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: "database-backup-failed",
      severity: "critical",
      title: "Databaseback-up mislukt",
      message: expect.stringMatching(/^Er is geen nieuwe back-up gemaakt \(verwijzingsfouten: 31× a → b\)\. Laatste geldige back-up: .*2026/),
    }));
    fail = false;
    await schedule.run();
    await schedule.run();
    expect(notify.mock.calls.map(([notification]) => notification.kind)).toEqual(["database-backup-failed", "database-backup-recovered"]);
  });
});

describe("scheduler first run", () => {
  it("runs first after the given delay and then every interval", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const scheduler = createScheduler({ intervalMs: 1_000, run, firstRunDelayMs: () => 200 });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(199);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("keeps the plain interval when the delay is not shorter, and stops before a pending first run", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const plain = createScheduler({ intervalMs: 1_000, run, firstRunDelayMs: () => 5_000 });
    plain.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(1);
    plain.stop();
    const stopped = createScheduler({ intervalMs: 1_000, run, firstRunDelayMs: () => 200 });
    stopped.start();
    stopped.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

// Keeps the helper's mtime arithmetic honest across file systems with coarse timestamps.
it("reports the newest backup by modification time", async () => {
  const { backupDir, service } = fixture();
  const first = await service.create();
  const older = new Date("2026-11-25T20:48:15.000Z");
  utimesSync(join(backupDir, first.name), older, older);
  expect(service.newestBackupAt()?.toISOString()).toBe(older.toISOString());
}, 30_000);
