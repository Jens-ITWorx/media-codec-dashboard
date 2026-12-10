import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createServerRuntime } from "../server";
import { OPERATIONAL_HISTORY_PRUNE_INTERVAL_MS } from "../services/operationalHistoryPruning";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanup.length > 0) await cleanup.pop()?.();
});

describe("operational history pruning", () => {
  it("runs daily", () => {
    expect(OPERATIONAL_HISTORY_PRUNE_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("still prunes after a successful full sync, without the schedulers running", async () => {
    const directory = mkdtempSync(join(tmpdir(), "history-pruning-sync-"));
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
    const databasePath = join(directory, "dashboard.sqlite");
    const seed = createDatabaseConnection(databasePath);
    runMigrations(seed);
    const insertEvent = seed.prepare(`INSERT INTO webhook_events (source, event_type, external_id, received_at, status)
      VALUES ('sonarr', 'Download', ?, '2026-11-01T00:00:00.000Z', 'processed')`);
    seed.transaction(() => { for (let index = 0; index < 150; index += 1) insertEvent.run(String(index)); })();
    seed.close();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const runtime = createServerRuntime({
      env: {
        PORT: "4123", SQLITE_PATH: databasePath, QUALITY_REPORT_PATH: join(directory, "missing.json"),
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
        WEBHOOK_EVENT_RETENTION: "100",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    });
    cleanup.push(async () => { await runtime.shutdown(); });

    await runtime.runStartupSync();

    const check = createDatabaseConnection(databasePath);
    expect(check.prepare("SELECT COUNT(*) AS count FROM webhook_events").get()).toEqual({ count: 100 });
    check.close();
  });

  it("prunes webhook events and sync history while Sonarr and Radarr are unreachable", async () => {
    const directory = mkdtempSync(join(tmpdir(), "history-pruning-"));
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
    const databasePath = join(directory, "dashboard.sqlite");
    const seed = createDatabaseConnection(databasePath);
    runMigrations(seed);
    const insertEvent = seed.prepare(`INSERT INTO webhook_events (source, event_type, external_id, received_at, status)
      VALUES ('sonarr', 'Download', ?, '2026-11-01T00:00:00.000Z', 'processed')`);
    const insertRun = seed.prepare(`INSERT INTO sync_runs (trigger, status, started_at, completed_at, imported_count, warning_count)
      VALUES ('scheduled', 'failed', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:01.000Z', 0, 0)`);
    seed.transaction(() => {
      for (let index = 0; index < 150; index += 1) insertEvent.run(String(index));
      for (let index = 0; index < 150; index += 1) insertRun.run();
    })();
    seed.close();

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const unreachable = async () => { throw new Error("connect ECONNREFUSED"); };
    const runtime = createServerRuntime({
      env: {
        PORT: "4123", SQLITE_PATH: databasePath, QUALITY_REPORT_PATH: join(directory, "missing.json"),
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
        WEBHOOK_EVENT_RETENTION: "100", OPERATIONS_HISTORY_RETENTION: "100",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({ listMedia: unreachable }),
      radarrClientFactory: () => ({ listMedia: unreachable }),
    });
    cleanup.push(async () => { await runtime.shutdown(); });

    await expect(runtime.runStartupSync()).rejects.toThrow();
    runtime.startScheduledResync();
    await vi.waitFor(() => {
      const check = createDatabaseConnection(databasePath);
      try {
        expect(check.prepare("SELECT COUNT(*) AS count FROM webhook_events").get()).toEqual({ count: 100 });
        expect((check.prepare("SELECT COUNT(*) AS count FROM sync_runs").get() as { count: number }).count).toBeLessThanOrEqual(100);
      } finally {
        check.close();
      }
    });
  });
});
