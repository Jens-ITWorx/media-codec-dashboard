import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { createDatabaseMaintenance, DATABASE_MAINTENANCE_INTERVAL_MS, scheduleStartupMaintenance, STARTUP_MAINTENANCE_DELAY_MS } from "../services/databaseMaintenance";

const cleanup: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanup.length > 0) cleanup.pop()?.();
});

function fileDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "db-maintenance-"));
  const path = join(directory, "dashboard.sqlite");
  const database = createDatabaseConnection(path);
  cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
  cleanup.push(() => { database.close(); });
  database.exec("CREATE TABLE filler (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)");
  const insert = database.prepare("INSERT INTO filler (payload) VALUES (?)");
  database.transaction(() => { for (let index = 0; index < 2_000; index += 1) insert.run("x".repeat(200)); })();
  return { database, walPath: `${path}-wal` };
}

describe("database maintenance", () => {
  it("runs daily", () => {
    expect(DATABASE_MAINTENANCE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("refreshes planner statistics and truncates the WAL without vacuuming", () => {
    const { database, walPath } = fileDatabase();
    expect(statSync(walPath).size).toBeGreaterThan(0);
    const pragma = vi.spyOn(database, "pragma");
    vi.spyOn(console, "info").mockImplementation(() => undefined);

    const result = createDatabaseMaintenance(database).runDaily();

    expect(pragma.mock.calls.map(([statement]) => statement)).toEqual([
      "optimize", "wal_checkpoint(PASSIVE)", "busy_timeout", "busy_timeout = 100", "wal_checkpoint(TRUNCATE)", "busy_timeout = 5000",
    ]);
    expect(result.checkpoint).toMatchObject({ busy: 0 });
    expect(statSync(walPath).size).toBe(0);
    expect(database.pragma("busy_timeout", { simple: true })).toBe(5000);
  });

  it("does not hold the event loop for the busy timeout while another connection reads", () => {
    const { database, walPath } = fileDatabase();
    const reader = createDatabaseConnection(walPath.replace(/-wal$/, ""));
    cleanup.push(() => { reader.close(); });
    reader.exec("BEGIN");
    reader.prepare("SELECT COUNT(*) FROM filler").get();
    database.prepare("INSERT INTO filler (payload) VALUES ('after the reader started')").run();
    vi.spyOn(console, "info").mockImplementation(() => undefined);

    const startedAt = Date.now();
    const result = createDatabaseMaintenance(database).runDaily();

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(result.checkpoint.busy).toBe(1);
    expect(database.pragma("busy_timeout", { simple: true })).toBe(5000);
    reader.exec("COMMIT");
  });

  it("checkpoints passively after a write without waiting for readers", () => {
    const { database } = fileDatabase();
    const pragma = vi.spyOn(database, "pragma");

    const result = createDatabaseMaintenance(database).checkpointAfterWrite();

    expect(pragma.mock.calls.map(([statement]) => statement)).toEqual(["wal_checkpoint(PASSIVE)"]);
    expect(result).toMatchObject({ busy: 0 });
  });

  it("does nothing harmful for an in-memory database", () => {
    const database = createDatabaseConnection(":memory:");
    cleanup.push(() => { database.close(); });
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const maintenance = createDatabaseMaintenance(database);

    expect(() => maintenance.runDaily()).not.toThrow();
    expect(() => maintenance.checkpointAfterWrite()).not.toThrow();
  });
});

describe("maintenance shortly after startup", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("runs once after the delay, after a running import has finished", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    let finishImport!: () => void;
    let activeImport: Promise<void> | null = new Promise<void>((resolve) => { finishImport = resolve; })
      .then(() => { order.push("import"); activeImport = null; });
    const run = vi.fn(() => { order.push("maintenance"); });
    scheduleStartupMaintenance({ run, activeImport: () => activeImport, isStopped: () => false });

    expect(STARTUP_MAINTENANCE_DELAY_MS).toBeLessThan(DATABASE_MAINTENANCE_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(STARTUP_MAINTENANCE_DELAY_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).not.toHaveBeenCalled();
    finishImport();
    await vi.runAllTimersAsync();
    expect(order).toEqual(["import", "maintenance"]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does nothing when cancelled or stopped", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const cancel = scheduleStartupMaintenance({ run, activeImport: () => null, isStopped: () => false, delayMs: 10 });
    cancel();
    scheduleStartupMaintenance({ run, activeImport: () => null, isStopped: () => true, delayMs: 10 });
    await vi.advanceTimersByTimeAsync(20);
    expect(run).not.toHaveBeenCalled();
  });
});
