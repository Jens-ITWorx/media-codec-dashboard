import { describe, expect, it, vi } from "vitest";

import * as statisticsSnapshotModule from "../services/statisticsSnapshotService";

it("keeps statistics-worker temporary SQLite state in memory", () => {
  const configure = (statisticsSnapshotModule as typeof statisticsSnapshotModule & {
    configureStatisticsWorkerDatabase?: (database: { pragma: (value: string) => unknown }) => void;
  }).configureStatisticsWorkerDatabase;
  expect(configure).toBeTypeOf("function");

  const pragma = vi.fn();
  configure!({ pragma });

  expect(pragma.mock.calls).toEqual([
    ["busy_timeout = 5000"],
    ["temp_store = MEMORY"],
  ]);
});

function addMedia(database: import("../db/connection").DatabaseConnection, id: number): void {
  database.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, path, external_media_id, updated_at)
    VALUES (?, 'radarr', 'movie', ?, 'h264', 'non-av1', ?, ?, '2026-11-17T10:00:00.000Z')`).run(id, `Film ${id}`, `/m/${id}.mkv`, String(id));
}

async function withSnapshotService(run: (context: {
  database: import("../db/connection").DatabaseConnection;
  service: ReturnType<typeof statisticsSnapshotModule.createStatisticsSnapshotService>;
  runs: () => number;
  settle: () => Promise<unknown>;
}) => Promise<void>) {
  const { createDatabaseConnection } = await import("../db/connection");
  const { runMigrations } = await import("../db/migrate");
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  const getContext = vi.fn(() => ({ qualitySummary: null, sourceUpgradeCounts: {} }));
  // maxAge 0: every read finds the snapshot stale.
  const service = statisticsSnapshotModule.createStatisticsSnapshotService(database, { getContext, maxAgeMs: 0 });
  const runs = vi.fn();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
  // A projection run persists its snapshot; count those writes.
  database.function("count_statistics_run", () => { runs(); return 0; });
  database.exec(`CREATE TEMP TRIGGER count_statistics_runs AFTER UPDATE ON statistics_cache BEGIN SELECT count_statistics_run(); END;
    CREATE TEMP TRIGGER count_statistics_inserts AFTER INSERT ON statistics_cache BEGIN SELECT count_statistics_run(); END;`);
  try {
    await settle();
    await run({ database, service, runs: () => runs.mock.calls.length, settle });
  } finally {
    await service.close();
    database.close();
  }
}

it("does not compute again for stale reads while nothing was written", async () => {
  await withSnapshotService(async ({ service, runs, settle }) => {
    const before = runs();
    service.get();
    await settle();
    service.get();
    await settle();
    expect(runs()).toBe(before);
    expect(service.get().cache.refreshedAt).not.toBeNull();
  });
});

it("runs one projection for stale reads after a write, also when reads arrive during that run", async () => {
  await withSnapshotService(async ({ database, service, runs, settle }) => {
    const before = runs();
    addMedia(database, 1);
    service.get();
    service.get();
    service.get();
    await settle();
    expect(runs()).toBe(before + 1);
  });
});

it("always computes for an explicit refresh, and queues one announced during a run", async () => {
  await withSnapshotService(async ({ database, service, runs, settle }) => {
    const before = runs();
    service.refresh();
    await settle();
    expect(runs()).toBe(before + 1);
    addMedia(database, 2);
    service.get();
    service.refresh();
    await settle();
    expect(runs()).toBe(before + 3);
  });
});

it("does not compute again for writes the projection never reads", async () => {
  await withSnapshotService(async ({ database, service, runs, settle }) => {
    addMedia(database, 1);
    database.prepare(`INSERT INTO conversion_batches (batch_id, selection_hash, media_ids_json, status, created_at, updated_at, idempotency_key)
      VALUES ('b', 'h', '[1]', 'submitted', '2026-11-17T10:00:00.000Z', '2026-11-17T10:00:00.000Z', 'k')`).run();
    database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at)
      VALUES ('b', 1, 'run-1', '/m/1.mkv', '/t/1.mkv', 'l', 'L', 'queued', '2026-11-17T10:00:00.000Z')`).run();
    service.get();
    await settle();
    const before = runs();
    // Another table, and the Tdarr poll rewriting its last-checked columns, as on every live poll.
    database.prepare("INSERT INTO sync_state (id, status, last_event_at) VALUES (1, 'idle', '1') ON CONFLICT(id) DO UPDATE SET last_event_at = excluded.last_event_at").run();
    database.prepare("UPDATE tdarr_queue_items SET last_checked_at = '2026-11-17T10:00:30.000Z', tdarr_status = 'Queued', error = NULL").run();
    service.get();
    await settle();
    expect(runs()).toBe(before);
    // The status is read: changing it computes again.
    database.prepare("UPDATE tdarr_queue_items SET status = 'completed'").run();
    service.get();
    await settle();
    expect(runs()).toBe(before + 1);
  });
});

it("never reuses a mark taken inside a transaction", async () => {
  await withSnapshotService(async ({ database, service, runs, settle }) => {
    const before = runs();
    database.transaction(() => { addMedia(database, 1); service.get(); })();
    await settle();
    expect(runs()).toBe(before + 1);
    // The mark from inside the transaction is not trusted: the next stale read computes once more.
    service.get();
    await settle();
    expect(runs()).toBe(before + 2);
    service.get();
    await settle();
    expect(runs()).toBe(before + 2);
  });
});

it("watches every table the statistics projection and its ledger summary read", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { LEDGER_CTES } = await import("../repositories/conversionLedgerRepository");
  const { createDatabaseConnection } = await import("../db/connection");
  const { runMigrations } = await import("../db/migrate");
  const database = createDatabaseConnection(":memory:");
  try {
    runMigrations(database);
    const tables = new Set(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[]);
    const sources = [readFileSync(join(__dirname, "../services/statisticsService.ts"), "utf8"), LEDGER_CTES];
    const read = new Set(sources.flatMap(source => [...source.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)/g)].map(match => match[1]!))
      .filter(name => tables.has(name)));
    expect([...read].sort()).toEqual([...statisticsSnapshotModule.STATISTICS_SOURCE_TABLES].sort());
  } finally {
    database.close();
  }
});

it("does not compute again when only workspace fields the projection does not use change", async () => {
  const { createDatabaseConnection } = await import("../db/connection");
  const { runMigrations } = await import("../db/migrate");
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  let age = 10;
  let needsAttention = 1;
  // The workspace summary also carries its report age and time; only counts reach the statistics.
  const getContext = () => ({
    qualitySummary: { total: 3, states: { ready: 3 }, needsAttention, evidenceAgeSeconds: age, evidenceGeneratedAt: `2026-08-30T09:00:${age}.000Z` },
    sourceUpgradeCounts: {},
  });
  const service = statisticsSnapshotModule.createStatisticsSnapshotService(database, { getContext, maxAgeMs: 0 });
  let runs = 0;
  database.function("count_statistics_run", () => { runs += 1; return 0; });
  database.exec(`CREATE TEMP TRIGGER count_statistics_runs AFTER UPDATE ON statistics_cache BEGIN SELECT count_statistics_run(); END;
    CREATE TEMP TRIGGER count_statistics_inserts AFTER INSERT ON statistics_cache BEGIN SELECT count_statistics_run(); END;`);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
  try {
    await settle();
    const before = runs;
    age = 40;
    service.get();
    await settle();
    expect(runs).toBe(before);
    needsAttention = 2;
    service.get();
    await settle();
    expect(runs).toBe(before + 1);
    expect(service.get().workflow?.needsAttention).toBe(2);
  } finally {
    await service.close();
    database.close();
  }
});

it("refreshIfChanged keeps the snapshot while nothing moved and computes after a write", async () => {
  await withSnapshotService(async ({ database, service, runs, settle }) => {
    const before = runs();
    service.refreshIfChanged();
    await settle();
    expect(runs()).toBe(before);
    addMedia(database, 1);
    service.refreshIfChanged();
    await settle();
    expect(runs()).toBe(before + 1);
  });
});

it("still computes when a quality scan is completed or retired", async () => {
  await withSnapshotService(async ({ database, service, runs, settle }) => {
    database.prepare(`INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at, content_key)
      VALUES ('s1', '2026-08-30T09:00:00.000Z', '1.2.0', '2026-08-30T09:00:01.000Z', 0, NULL, 'k')`).run();
    service.get();
    await settle();
    const before = runs();
    database.prepare("UPDATE quality_scan_runs SET completed_at = '2026-08-30T09:00:02.000Z'").run();
    service.get();
    await settle();
    expect(runs()).toBe(before + 1);
    database.prepare("UPDATE quality_scan_runs SET completed_at = '2026-08-30T09:30:00.000Z', generated_at = '2026-08-30T09:30:00.000Z', verified_count = verified_count + 1").run();
    service.get();
    await settle();
    expect(runs()).toBe(before + 1);
    database.prepare("UPDATE quality_scan_runs SET completed_at = NULL").run();
    service.get();
    await settle();
    expect(runs()).toBe(before + 2);
  });
});

describe("waiting for the context source", () => {
  async function withSettlingService(run: (context: {
    service: ReturnType<typeof statisticsSnapshotModule.createStatisticsSnapshotService>;
    runs: () => number;
    settle: () => Promise<unknown>;
    setNeedsAttention: (value: number) => void;
    /** Makes the next refresh wait; returns the function that ends the wait. */
    startSourceRefresh: () => () => void;
  }) => Promise<void>) {
    const { createDatabaseConnection } = await import("../db/connection");
    const { runMigrations } = await import("../db/migrate");
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    let needsAttention = 1;
    let pending: Promise<void> | null = null;
    const service = statisticsSnapshotModule.createStatisticsSnapshotService(database, {
      getContext: () => ({ qualitySummary: { total: 3, states: { ready: 3 }, needsAttention }, sourceUpgradeCounts: {} }),
      maxAgeMs: 0,
      contextSettled: () => pending,
    });
    let runs = 0;
    database.function("count_statistics_run", () => { runs += 1; return 0; });
    database.exec(`CREATE TEMP TRIGGER count_statistics_runs AFTER UPDATE ON statistics_cache BEGIN SELECT count_statistics_run(); END;
      CREATE TEMP TRIGGER count_statistics_inserts AFTER INSERT ON statistics_cache BEGIN SELECT count_statistics_run(); END;`);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    try {
      await settle();
      await run({
        service,
        runs: () => runs,
        settle,
        setNeedsAttention: (value) => { needsAttention = value; },
        startSourceRefresh: () => {
          let end!: () => void;
          pending = new Promise<void>((resolve) => { end = () => { pending = null; resolve(); }; });
          return end;
        },
      });
    } finally {
      await service.close();
      database.close();
    }
  }

  it("computes once, with the refreshed context, instead of now and again on the next read", async () => {
    await withSettlingService(async ({ service, runs, settle, setNeedsAttention, startSourceRefresh }) => {
      const before = runs();
      const end = startSourceRefresh();
      service.get();
      service.get();
      await settle();
      expect(runs()).toBe(before);
      setNeedsAttention(4);
      end();
      await settle();
      expect(runs()).toBe(before + 1);
      expect(service.get().workflow?.needsAttention).toBe(4);
      await settle();
      expect(runs()).toBe(before + 1);
    });
  });

  it("keeps the snapshot when the refreshed context did not change", async () => {
    await withSettlingService(async ({ service, runs, settle, startSourceRefresh }) => {
      const before = runs();
      const end = startSourceRefresh();
      service.get();
      end();
      await settle();
      expect(runs()).toBe(before);
    });
  });

  it("computes for an explicit refresh announced while it waits", async () => {
    await withSettlingService(async ({ service, runs, settle, startSourceRefresh }) => {
      const before = runs();
      const end = startSourceRefresh();
      service.get();
      service.refresh();
      end();
      await settle();
      expect(runs()).toBe(before + 1);
    });
  });
});

describe("incremental file-backed statistics", () => {
  async function fileBacked(run: (context: {
    database: import("../db/connection").DatabaseConnection;
    service: ReturnType<typeof statisticsSnapshotModule.createStatisticsSnapshotService>;
    controlLines: () => string[];
    settle: () => Promise<unknown>;
    warn: ReturnType<typeof vi.spyOn>;
  }) => Promise<void>) {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createDatabaseConnection } = await import("../db/connection");
    const { runMigrations } = await import("../db/migrate");
    const root = mkdtempSync(join(tmpdir(), "media-fidelity-statistics-"));
    const database = createDatabaseConnection(join(root, "dashboard.db"));
    runMigrations(database);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const service = statisticsSnapshotModule.createStatisticsSnapshotService(database, {
      getContext: () => ({ qualitySummary: null, sourceUpgradeCounts: {} }),
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
    const controlLines = () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith("Statistics control"));
    try {
      await settle();
      await run({ database, service, controlLines, settle, warn });
    } finally {
      vi.useRealTimers();
      log.mockRestore();
      warn.mockRestore();
      await service.close();
      database.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
    }
  }

  it("serves a write at once from the paths it touched, without a full run", async () => {
    await fileBacked(async ({ database, service, controlLines, warn }) => {
      expect(controlLines()).toHaveLength(1);
      expect(controlLines()[0]).toMatch(/^Statistics control: skipped \(no-entries\)/);
      addMedia(database, 1);
      service.refresh();
      expect(service.get().library.physicalFiles).toBe(1);
      addMedia(database, 2);
      service.refresh();
      expect(service.get().library.physicalFiles).toBe(2);
      expect(controlLines()).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it("checks the per-path statistics with a full run every control interval", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await fileBacked(async ({ database, service, controlLines, settle, warn }) => {
      addMedia(database, 1);
      service.refresh();
      expect(service.get().library.physicalFiles).toBe(1);
      vi.advanceTimersByTime(statisticsSnapshotModule.STATISTICS_CONTROL_INTERVAL_MS);
      await settle();
      expect(controlLines().at(-1)).toMatch(
        /^Statistics control: match, 1 paths compared, 0 differ, 0 missing, 0 extra, figures match, .*1 incremental updates since the last full run \(1 paths/);
      addMedia(database, 2);
      service.refresh();
      expect(service.get().library.physicalFiles).toBe(2);
      expect(controlLines()).toHaveLength(2);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
