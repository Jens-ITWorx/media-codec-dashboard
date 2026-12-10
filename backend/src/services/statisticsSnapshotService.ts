import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import type { DatabaseConnection } from "../db/connection";
import { createStatisticsService, type StatisticsPayload } from "./statisticsService";

type StatisticsContext = {
  qualitySummary: { total: number; states: Record<string, number>; needsAttention: number; decisions?: Record<string, number> } | null;
  sourceUpgradeCounts: Record<string, number>;
};

export type StatisticsSnapshotPayload = StatisticsPayload & {
  cache: { stale: boolean; refreshing: boolean; refreshedAt: string | null };
};

type PersistedRow = { payload_json: string; updated_at: string };
type WorkerResult = { payload?: StatisticsPayload; error?: string };
const WORKER_TIMEOUT_MS = 30_000;

const EMPTY_PAYLOAD = {
  generatedAt: new Date(0).toISOString(),
  library: { logicalRecords: 0, physicalFiles: 0, totalBytes: 0, av1Files: 0, nonAv1Files: 0, av1Percent: 0, multiEpisodeFiles: 0, sharedReferences: 0 },
  distributions: { codecs: [], sources: [], resolutions: [], sourceTiers: [], hdr: [] },
  assessment: { assessed: 0, assessedPercent: 0, deepAnalyzed: 0, review: 0, hdr: 0, generatedAt: null },
  processing: {
    runs: 0,
    completed: 0,
    preserved: 0,
    failed: 0,
    active: 0,
    verifiedConversions: 0,
    sourceBytes: 0,
    outputBytes: 0,
    savedBytes: 0,
    averageSavingPercent: null,
    preservationReasons: [],
  },
  quality: {
    measuredRuns: 0, comparisonFailures: 0, averageVmaf: null, sampledRuns: 0, fullFileRuns: 0,
    validatedRuns: 0, validationFailures: 0, calibrationState: "cold-start" as const,
    evidence: { currentAv1: 0, platformVerified: 0, platformManaged: 0, managedWithoutVmaf: 0, legacyUnverified: 0 },
    vmafDistribution: [],
  },
  workflow: null,
  sourceUpgrades: { searching: 0, detected: 0, failed: 0 },
  trend: [],
  vmafTrend: [],
  recentQualityRuns: [],
} satisfies StatisticsPayload;

export function configureStatisticsWorkerDatabase(database: { pragma: (value: string) => unknown }): void {
  database.pragma("busy_timeout = 5000");
  database.pragma("temp_store = MEMORY");
}

const WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require("node:worker_threads");
  const configureStatisticsWorkerDatabase = ${configureStatisticsWorkerDatabase.toString()};
  let database;
  try {
    const Database = require(workerData.databaseModule);
    const { createStatisticsService } = require(workerData.statisticsModule);
    database = new Database(workerData.databaseFile, { readonly: true, fileMustExist: true });
    configureStatisticsWorkerDatabase(database);
    const service = createStatisticsService(database, {
      getQualitySummary: () => workerData.context.qualitySummary,
      getSourceUpgradeCounts: () => workerData.context.sourceUpgradeCounts,
    });
    parentPort.postMessage({ payload: service.get() });
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : "Statistics refresh failed" });
  } finally {
    try { database?.close(); } catch {}
  }
`;

function parsePersisted(row: PersistedRow | undefined): { payload: StatisticsPayload; refreshedAt: string } | null {
  if (!row) return null;
  try {
    const payload = JSON.parse(row.payload_json) as StatisticsPayload;
    if (!payload?.library || !payload?.quality || !Array.isArray(payload.trend)) return null;
    return { payload, refreshedAt: row.updated_at };
  } catch {
    return null;
  }
}

export function createStatisticsSnapshotService(database: DatabaseConnection, deps: {
  getContext: () => StatisticsContext;
  maxAgeMs?: number;
}) {
  const databaseFile = (database as DatabaseConnection & { name?: string }).name ?? ":memory:";
  const persisted = parsePersisted(database.prepare("SELECT payload_json, updated_at FROM statistics_cache WHERE id = 1").get() as PersistedRow | undefined);
  let payload = persisted?.payload ?? EMPTY_PAYLOAD;
  let refreshedAt = persisted?.refreshedAt ?? null;
  let refreshing = false;
  let refreshQueued = false;
  let activeWorker: Worker | null = null;
  let activeImmediate: NodeJS.Immediate | null = null;
  let workerWatchdog: NodeJS.Timeout | null = null;
  let closed = false;
  const maxAgeMs = deps.maxAgeMs ?? 60_000;
  const persist = database.prepare(`
    INSERT INTO statistics_cache (id, generated_at, payload_json, updated_at)
    VALUES (1, @generatedAt, @payloadJson, @updatedAt)
    ON CONFLICT(id) DO UPDATE SET generated_at = excluded.generated_at,
      payload_json = excluded.payload_json, updated_at = excluded.updated_at
  `);

  const stale = () => refreshedAt === null || Date.now() - Date.parse(refreshedAt) > maxAgeMs;
  const decorate = (): StatisticsSnapshotPayload => ({ ...payload, cache: { stale: stale(), refreshing, refreshedAt } });

  function scheduleRefresh(): void {
    if (closed) return;
    if (refreshing) {
      refreshQueued = true;
      return;
    }
    refreshing = true;
    const context = deps.getContext();
    let settled = false;
    const finish = (result: WorkerResult) => {
      if (settled) return;
      settled = true;
      activeImmediate = null;
      activeWorker = null;
      if (workerWatchdog) {
        clearTimeout(workerWatchdog);
        workerWatchdog = null;
      }
      refreshing = false;
      if (closed) return;
      if (result.payload) {
        const updatedAt = new Date().toISOString();
        payload = result.payload;
        refreshedAt = updatedAt;
        persist.run({ generatedAt: payload.generatedAt, payloadJson: JSON.stringify(payload), updatedAt });
      } else if (result.error) {
        console.error(`Statistics refresh failed: ${result.error}`);
      }
      if (refreshQueued) {
        refreshQueued = false;
        setTimeout(scheduleRefresh, 250).unref();
      }
    };

    if (databaseFile === ":memory:") {
      activeImmediate = setImmediate(() => {
        try {
          finish({ payload: createStatisticsService(database, {
            ...(context.qualitySummary ? { getQualitySummary: () => context.qualitySummary! } : {}),
            getSourceUpgradeCounts: () => context.sourceUpgradeCounts,
          }).get() });
        } catch (error) {
          finish({ error: error instanceof Error ? error.message : "Statistics refresh failed" });
        }
      });
      return;
    }

    const statisticsModule = join(__dirname, "statisticsService.js");
    if (!existsSync(statisticsModule)) {
      activeImmediate = setImmediate(() => {
        try {
          finish({ payload: createStatisticsService(database, {
            ...(context.qualitySummary ? { getQualitySummary: () => context.qualitySummary! } : {}),
            getSourceUpgradeCounts: () => context.sourceUpgradeCounts,
          }).get() });
        } catch (error) {
          finish({ error: error instanceof Error ? error.message : "Statistics refresh failed" });
        }
      });
      return;
    }

    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: {
      databaseFile,
      databaseModule: require.resolve("better-sqlite3"),
      statisticsModule,
      context,
    } });
    activeWorker = worker;
    workerWatchdog = setTimeout(() => {
      void worker.terminate();
      finish({ error: `Statistics worker exceeded ${WORKER_TIMEOUT_MS} ms` });
    }, WORKER_TIMEOUT_MS);
    workerWatchdog.unref();
    worker.once("message", (result: WorkerResult) => finish(result));
    worker.once("error", (error) => finish({ error: error.message }));
    worker.once("exit", (code) => { if (code !== 0) finish({ error: `Statistics worker stopped with code ${code}` }); });
  }

  function get(): StatisticsSnapshotPayload {
    if (stale()) scheduleRefresh();
    return decorate();
  }

  async function close(): Promise<void> {
    closed = true;
    refreshQueued = false;
    if (activeImmediate) {
      clearImmediate(activeImmediate);
      activeImmediate = null;
    }
    const worker = activeWorker;
    activeWorker = null;
    if (workerWatchdog) {
      clearTimeout(workerWatchdog);
      workerWatchdog = null;
    }
    if (worker) await worker.terminate();
  }

  activeImmediate = setImmediate(() => {
    activeImmediate = null;
    scheduleRefresh();
  });
  return { close, get, refresh: scheduleRefresh };
}

export type StatisticsSnapshotService = ReturnType<typeof createStatisticsSnapshotService>;
