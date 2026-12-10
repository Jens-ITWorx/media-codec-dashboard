import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection, WAL_SIZE_LIMIT_BYTES, type DatabaseConnection } from "../db/connection";

const directories: string[] = [];
const connections: DatabaseConnection[] = [];
afterEach(() => {
  for (const connection of new Set(connections.splice(0))) {
    if (connection.open) connection.close();
  }
  while (directories.length > 0) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("database connection", () => {
  it("closes and reopens after a transient SQLITE_CANTOPEN pragma failure", () => {
    const directory = mkdtempSync(join(tmpdir(), "dashboard-db-retry-"));
    directories.push(directory);
    const filename = join(directory, "dashboard.db");
    const failedClose = vi.fn();
    const healthy = new Database(":memory:");
    connections.push(healthy);
    const open = vi.fn(() => {
      if (open.mock.calls.length === 1) {
        return {
          pragma: () => { throw Object.assign(new Error("unable to open database file"), { code: "SQLITE_CANTOPEN" }); },
          close: failedClose,
        } as unknown as DatabaseConnection;
      }
      return healthy;
    });
    const connect = createDatabaseConnection as unknown as (
      path: string,
      options: { open: typeof open; attempts: number; retryDelayMs: number },
    ) => DatabaseConnection;

    const connection = connect(filename, { open, attempts: 2, retryDelayMs: 0 });
    connections.push(connection);

    expect(connection).toBe(healthy);
    expect(open).toHaveBeenCalledTimes(2);
    expect(failedClose).toHaveBeenCalledOnce();
  });

  it("caps the WAL file size for file databases", () => {
    const directory = mkdtempSync(join(tmpdir(), "dashboard-db-wal-"));
    directories.push(directory);
    const connection = createDatabaseConnection(join(directory, "dashboard.db"));
    connections.push(connection);

    expect(WAL_SIZE_LIMIT_BYTES).toBe(67_108_864);
    expect(connection.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(connection.pragma("journal_size_limit", { simple: true })).toBe(WAL_SIZE_LIMIT_BYTES);
  });
});
