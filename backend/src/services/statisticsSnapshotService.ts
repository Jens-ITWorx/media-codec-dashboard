import { existsSync } from "node:fs";
import { join } from "node:path";
import { IsolatedTask } from "./isolatedTask";

import type { DatabaseConnection } from "../db/connection";
import { createTableWriteRevision } from "../db/tableWriteRevision";
import { contextSections, createStatisticsService, type StatisticsPayload } from "./statisticsService";
import { createStatisticsPathReader, type PathStatistics } from "./statisticsProjection";
import { createIncrementalStatistics, type IncrementalStatistics } from "./statisticsIncremental";

type StatisticsContext = {
  qualitySummary: { total: number; states: Record<string, number>; needsAttention: number; decisions?: Record<string, number> } | null;
  sourceUpgradeCounts: Record<string, number>;
};

export type StatisticsSnapshotPayload = StatisticsPayload & {
  cache: { stale: boolean; refreshing: boolean; refreshedAt: string | null };
};

/** Every table the statistics projection (and the ledger summary it includes) reads. */
export const STATISTICS_SOURCE_TABLES = [
  "media_items", "quality_assessments", "quality_comparisons", "quality_scan_runs",
  "stream_validations", "tdarr_queue_items", "transcode_runs",
] as const;

/**
 * Updates that cannot change the projection, so they do not move its revision:
 * - the Tdarr poll's columns of a queue item (the projection reads its status and run id only);
 * - what confirming an unchanged quality report writes. It moves the latest scan's report time
 *   forward (that scan stays the latest; the time itself is read live by `get`, see
 *   `latestReportTime`), counts the confirmation and advances `created_at` of unlinked
 *   assessments, which neither the projection nor its ledger summary reads. A scan's
 *   `completed_at` only matters as NULL or not, so a confirmation's new value does not count,
 *   while completing or retiring a scan does.
 */
export const STATISTICS_IGNORED_UPDATES = {
  tdarr_queue_items: ["last_checked_at", "tdarr_status", "error"],
  quality_scan_runs: ["first_generated_at", "generated_at", "imported_at", "verified_count"],
  quality_assessments: ["created_at"],
} as const;
export const STATISTICS_NULLNESS_ONLY = { quality_scan_runs: ["completed_at"] } as const;

/** Only the parts of the context the projection uses, so a mark is not moved by anything else in it. */
function projectionContext(context: StatisticsContext): StatisticsContext {
  const summary = context.qualitySummary;
  return {
    qualitySummary: summary ? {
      total: summary.total,
      states: summary.states,
      needsAttention: summary.needsAttention,
      ...(summary.decisions ? { decisions: summary.decisions } : {}),
    } : null,
    sourceUpgradeCounts: context.sourceUpgradeCounts,
  };
}

type PersistedRow = { payload_json: string; updated_at: string };
type WorkerResult = {
  payload?: StatisticsPayload;
  /** One entry per physical path, for the per-path projection. */
  entries?: PathStatistics[];
  error?: string;
};
const WORKER_TIMEOUT_MS = 30_000;
/**
 * Between changes the statistics are updated per path on the main thread; a
 * full run in the isolated task checks them at least this often (and at the
 * start, on a new scan and after large batches).
 */
export const STATISTICS_CONTROL_INTERVAL_MS = 60 * 60_000;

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
    const payload = service.get();
    const entries = workerData.projectionModule
      ? require(workerData.projectionModule).createStatisticsPathReader(database).read(null)
      : undefined;
    parentPort.postMessage({ payload, entries });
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
  /**
   * A promise while the context's source is being refreshed (reading it may start that refresh),
   * else null. A refresh waits for it, so it computes once with the new context instead of now with
   * the old one and again on the next read.
   */
  contextSettled?: () => Promise<void> | null;
  /** Serve changes per path between full runs for file-backed statistics (default on). */
  incremental?: boolean;
}) {
  const databaseFile = (database as DatabaseConnection & { name?: string }).name ?? ":memory:";
  const persisted = parsePersisted(database.prepare("SELECT payload_json, updated_at FROM statistics_cache WHERE id = 1").get() as PersistedRow | undefined);
  let payload = persisted?.payload ?? EMPTY_PAYLOAD;
  let refreshedAt = persisted?.refreshedAt ?? null;
  let refreshing = false;
  let refreshQueued = false;
  let activeWorker: IsolatedTask | null = null;
  let activeImmediate: NodeJS.Immediate | null = null;
  let workerWatchdog: NodeJS.Timeout | null = null;
  let closed = false;
  const maxAgeMs = deps.maxAgeMs ?? 60_000;
  // The statistics per path: serve changes between full runs, and every full run checks them.
  const projection: IncrementalStatistics | null = databaseFile !== ":memory:" && deps.incremental !== false
    ? createIncrementalStatistics(database)
    : null;
  // The periodic full run that checks the per-path statistics.
  let controlDue = false;
  const controlTimer = projection
    ? setInterval(() => {
      controlDue = true;
      scheduleRefresh("change");
    }, STATISTICS_CONTROL_INTERVAL_MS)
    : null;
  controlTimer?.unref();
  const persist = database.prepare(`
    INSERT INTO statistics_cache (id, generated_at, payload_json, updated_at)
    VALUES (1, @generatedAt, @payloadJson, @updatedAt)
    ON CONFLICT(id) DO UPDATE SET generated_at = excluded.generated_at,
      payload_json = excluded.payload_json, updated_at = excluded.updated_at
  `);

  // The revision of the tables this projection reads moves whenever an input may have moved; writes to
  // other tables (sync state, automation state, this snapshot's own row) and the Tdarr poll's
  // last-checked columns do not. A stale read whose inputs did not move, on the same UTC day (the trends
  // count days back from today) and within the safety age, keeps the snapshot instead of computing it
  // again. Explicit refreshes after an event always compute. Inside a transaction a write may still be
  // rolled back or not yet be visible to the projection process, so a mark taken there is never reused.
  const inputRevision = createTableWriteRevision(database, "statistics_revision", STATISTICS_SOURCE_TABLES,
    { ignoreUpdatesOf: STATISTICS_IGNORED_UPDATES, ignoreNonNullChangesOf: STATISTICS_NULLNESS_ONLY });
  // The report time of the latest scan, read live: confirming an unchanged report moves it without
  // a new projection.
  const latestReportTime = database.prepare(`
    SELECT generated_at FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
  `).pluck();
  const MAX_UNCHANGED_REUSE_MS = 15 * 60_000;
  type InputMark = { revision: string | null; day: string; context: string };
  let appliedMark: (InputMark & { computedAt: number }) | null = null;
  const inputMark = (context: StatisticsContext): InputMark => ({
    revision: database.inTransaction ? null : inputRevision(),
    day: new Date().toISOString().slice(0, 10),
    context: JSON.stringify(context),
  });

  const stale = () => refreshedAt === null || Date.now() - Date.parse(refreshedAt) > maxAgeMs;
  const decorate = (): StatisticsSnapshotPayload => {
    const reportTime = payload.assessment.generatedAt === null ? null : latestReportTime.get() as string | undefined;
    return {
      ...payload,
      ...(reportTime ? { assessment: { ...payload.assessment, generatedAt: reportTime } } : {}),
      cache: { stale: stale(), refreshing, refreshedAt },
    };
  };

  function scheduleRefresh(trigger: "read" | "change" = "change"): void {
    if (closed) return;
    if (refreshing) {
      refreshQueued = true;
      return;
    }
    const settling = deps.contextSettled?.() ?? null;
    if (!settling) {
      computeRefresh(trigger);
      return;
    }
    // Counts as running: reads in the meantime start nothing, a change queues.
    refreshing = true;
    void settling.catch(() => undefined).then(() => {
      refreshing = false;
      if (closed) return;
      const queued = refreshQueued;
      refreshQueued = false;
      computeRefresh(queued ? "change" : trigger);
    });
  }

  /** Serves a computed payload and persists it; `mark` is the input state it was computed from. */
  function accept(next: StatisticsPayload, mark: InputMark): void {
    const updatedAt = new Date().toISOString();
    payload = next;
    refreshedAt = updatedAt;
    persist.run({ generatedAt: payload.generatedAt, payloadJson: JSON.stringify(payload), updatedAt });
    appliedMark = { ...mark, computedAt: Date.now() };
  }

  function computeRefresh(trigger: "read" | "change"): void {
    const context = projectionContext(deps.getContext());
    const mark = inputMark(context);
    if (trigger === "read" && appliedMark && refreshedAt !== null
      && mark.revision !== null && appliedMark.revision === mark.revision && appliedMark.day === mark.day && appliedMark.context === mark.context
      && Date.now() - appliedMark.computedAt < MAX_UNCHANGED_REUSE_MS) {
      refreshedAt = new Date().toISOString();
      return;
    }
    if (projection && !controlDue) {
      const sections = projection.update();
      if (sections) {
        accept({
          generatedAt: new Date().toISOString(),
          ...sections,
          ...contextSections(context.qualitySummary, context.sourceUpgradeCounts),
        }, mark);
        return;
      }
    }
    controlDue = false;
    refreshing = true;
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
        if (projection && result.entries) projection.afterRun(result.payload, result.entries);
        // The mark is the one from before the run: a write during the run may not be in the snapshot,
        // so it moves the revision past the mark and the next stale read computes again.
        accept(result.payload, mark);
      } else if (result.error) {
        console.error(`Statistics refresh failed: ${result.error}`);
      }
      if (refreshQueued) {
        refreshQueued = false;
        setTimeout(() => scheduleRefresh("change"), 250).unref();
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

    projection?.beforeRun();
    const statisticsModule = join(__dirname, "statisticsService.js");
    const projectionModule = join(__dirname, "statisticsProjection.js");
    if (!existsSync(statisticsModule)) {
      activeImmediate = setImmediate(() => {
        try {
          finish({
            payload: createStatisticsService(database, {
              ...(context.qualitySummary ? { getQualitySummary: () => context.qualitySummary! } : {}),
              getSourceUpgradeCounts: () => context.sourceUpgradeCounts,
            }).get(),
            ...(projection ? { entries: createStatisticsPathReader(database).read(null) } : {}),
          });
        } catch (error) {
          finish({ error: error instanceof Error ? error.message : "Statistics refresh failed" });
        }
      });
      return;
    }

    const worker = new IsolatedTask(WORKER_SOURCE, {
      databaseFile,
      databaseModule: require.resolve("better-sqlite3"),
      statisticsModule,
      projectionModule: projection ? projectionModule : null,
      context,
    });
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
    // A read only starts a refresh. While one runs the snapshot still looks stale, and queueing
    // another for every read in that window ran the whole projection twice per cycle. A refresh()
    // after a real change does queue, so that change is never missed.
    if (stale() && !refreshing) scheduleRefresh("read");
    return decorate();
  }

  async function close(): Promise<void> {
    closed = true;
    if (controlTimer) clearInterval(controlTimer);
    projection?.close();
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
  return {
    close,
    get,
    /** Always computes: after an event that changed what the statistics show. */
    refresh: () => scheduleRefresh("change"),
    /** Computes unless the inputs are unchanged since the last projection (as a stale read does). */
    refreshIfChanged: () => scheduleRefresh("read"),
  };
}

export type StatisticsSnapshotService = ReturnType<typeof createStatisticsSnapshotService>;
