import { createHash } from "node:crypto";
import { IsolatedTask } from "./isolatedTask";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { DatabaseConnection } from "../db/connection";
import type { QualityControlRepository, QualityControlWorkspaceSnapshot, WorkspaceEntry } from "../repositories/qualityControlRepository";
import { createQualityWorkspaceProjection, type QualityWorkspaceProjection } from "./qualityWorkspaceProjection";

export type QualityWorkspaceSnapshot = QualityControlWorkspaceSnapshot & {
  cache: {
    stale: boolean;
    projectionStale: boolean;
    evidenceStale: boolean;
    refreshing: boolean;
    refreshedAt: string | null;
  };
};

type PersistedRow = {
  payload_json: string;
  updated_at: string;
};

type WorkerResult = {
  snapshot?: QualityControlWorkspaceSnapshot;
  /** One entry per physical path, for the per-path projection. */
  entries?: WorkspaceEntry[];
  error?: string;
};

const EMPTY_STATES: QualityControlWorkspaceSnapshot["summary"]["states"] = {
  "assessment-pending": 0,
  "source-review": 0,
  "ready-to-encode": 0,
  processing: 0,
  "av1-existing": 0,
  "qc-pending": 0,
  verified: 0,
  preserved: 0,
  "qc-failed": 0,
  exception: 0,
};

const EMPTY_DECISIONS: QualityControlWorkspaceSnapshot["summary"]["decisions"] = {
  "replace-source": 0,
  "source-upgrade-optional": 0,
  "ready-for-av1": 0,
  processing: 0,
  retained: 0,
  "av1-verified": 0,
  "verification-pending": 0,
  "manual-review": 0,
  "av1-present": 0,
};

const EMPTY_SOURCE_DISPOSITIONS: QualityControlWorkspaceSnapshot["summary"]["sourceDispositions"] = {
  accepted: 0,
  "upgrade-optional": 0,
  "replace-required": 0,
  invalid: 0,
};

const EMPTY_SNAPSHOT: QualityControlWorkspaceSnapshot = {
  generatedAt: new Date(0).toISOString(),
  summary: {
    total: 0,
    states: EMPTY_STATES,
    needsAttention: 0,
    unlinkedEvidence: 0,
    assessedPercent: 0,
    verifiedPercent: 0,
    evidenceGeneratedAt: null,
    evidenceAgeSeconds: null,
    decisions: EMPTY_DECISIONS,
    sourceDispositions: EMPTY_SOURCE_DISPOSITIONS,
  },
  review: [],
  ready: [],
  processing: [],
};
const WORKER_TIMEOUT_MS = 30_000;
/** The longest a reader waits for refreshes to settle (two worker deadlines). */
export const SETTLE_WAIT_LIMIT_MS = 2 * WORKER_TIMEOUT_MS;
/**
 * Reporter results arrive in bursts. Each one used to rebuild and persist the
 * multi-MB workspace; a burst now leads to one rebuild at the end of this
 * window. Reads of a stale projection still refresh immediately.
 */
export const REPORTER_REFRESH_COALESCE_MS = 15_000;
/**
 * Between changes the workspace is updated per path on the main thread; a full
 * run in the isolated task checks it at least this often (and at the start, on
 * a new scan and after large batches).
 */
export const CONTROL_RUN_INTERVAL_MS = 60 * 60_000;

/** Snapshot content without its build time, so an unchanged rebuild is recognised. */
function snapshotContent(snapshot: QualityControlWorkspaceSnapshot): { contentJson: string; digest: string } {
  const contentJson = JSON.stringify({ ...snapshot, generatedAt: undefined });
  return { contentJson, digest: createHash("sha256").update(contentJson).digest("hex") };
}

const WORKER_SOURCE = String.raw`
  let database;
  try {
    const Database = require(workerData.databaseModule);
    const { createQualityControlRepository } = require(workerData.repositoryModule);
    database = new Database(workerData.databaseFile, { readonly: true, fileMustExist: true });
    database.pragma("busy_timeout = 5000");
    // The production projection can exceed the container's deliberately small
    // /tmp tmpfs while SQLite sorts a read-only workspace query. Keep those
    // ephemeral pages in the bounded worker process instead of failing with
    // the misleading SQLITE_FULL "database or disk is full" error.
    database.pragma("temp_store = MEMORY");
    const repository = createQualityControlRepository(database);
    const projection = workerData.withEntries ? repository.getWorkspaceProjection() : { snapshot: repository.getWorkspace() };
    parentPort.postMessage(projection);
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : "Quality workspace refresh failed" });
  } finally {
    try { database?.close(); } catch {}
  }
`;

function parsePersisted(row: PersistedRow | undefined): { snapshot: QualityControlWorkspaceSnapshot; refreshedAt: string } | null {
  if (!row) return null;
  try {
    const snapshot = JSON.parse(row.payload_json) as QualityControlWorkspaceSnapshot;
    if (!snapshot?.summary?.states || !Array.isArray(snapshot.review) || !Array.isArray(snapshot.ready) || !Array.isArray(snapshot.processing)) return null;
    return {
      snapshot: {
        ...snapshot,
        summary: {
          ...snapshot.summary,
          evidenceGeneratedAt: snapshot.summary.evidenceGeneratedAt ?? null,
          evidenceAgeSeconds: snapshot.summary.evidenceAgeSeconds ?? null,
          decisions: { ...EMPTY_DECISIONS, ...snapshot.summary.decisions },
          sourceDispositions: { ...EMPTY_SOURCE_DISPOSITIONS, ...snapshot.summary.sourceDispositions },
        },
      },
      refreshedAt: row.updated_at,
    };
  } catch {
    return null;
  }
}

export function createQualityWorkspaceService(
  database: DatabaseConnection,
  repository: QualityControlRepository,
  sourceRevision?: () => unknown,
  options: { incremental?: boolean } = {},
) {
  const getSourceRevisionKey = () => JSON.stringify(sourceRevision?.() ?? null);
  const databaseFile = (database as DatabaseConnection & { name?: string }).name ?? ":memory:";
  const persisted = parsePersisted(database.prepare(`
    SELECT payload_json, updated_at FROM quality_workspace_cache WHERE id = 1
  `).get() as PersistedRow | undefined);
  let snapshot = persisted?.snapshot ?? (databaseFile === ":memory:" ? repository.getWorkspace() : EMPTY_SNAPSHOT);
  let refreshedAt = persisted?.refreshedAt ?? (databaseFile === ":memory:" ? new Date().toISOString() : null);
  let appliedRevision = persisted ? -1 : repository.getWorkflowRevision();
  let appliedSourceRevision = persisted ? "__persisted__" : getSourceRevisionKey();
  let refreshing = false;
  let refreshQueued = false;
  let activeRevision: number | null = null;
  let activeSourceRevision: string | null = null;
  let activeWorker: IsolatedTask | null = null;
  let workerWatchdog: NodeJS.Timeout | null = null;
  let closed = false;
  let coalescedRefresh: NodeJS.Timeout | null = null;
  // Digest of the persisted payload; a rebuild with the same content is not written again.
  let persistedDigest: string | null = persisted ? snapshotContent(persisted.snapshot).digest : null;
  const currentWorkspaceWaiters = new Set<(force?: boolean) => void>();
  // The per-path projection: serves changes between full runs, and every full run checks it.
  const projection: QualityWorkspaceProjection | null = databaseFile !== ":memory:" && options.incremental !== false
    ? createQualityWorkspaceProjection(database, repository)
    : null;
  // The periodic full run that checks the per-path projection.
  let controlDue = false;
  const controlTimer = projection
    ? setInterval(() => {
      controlDue = true;
      scheduleRefresh();
    }, CONTROL_RUN_INTERVAL_MS)
    : null;
  controlTimer?.unref();

  const persistSnapshot = database.prepare(`
    INSERT INTO quality_workspace_cache (id, generated_at, payload_json, updated_at)
    VALUES (1, @generatedAt, @payloadJson, @updatedAt)
    ON CONFLICT(id) DO UPDATE SET
      generated_at = excluded.generated_at,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);

  function isStale(): boolean {
    return refreshedAt === null
      || appliedRevision !== repository.getWorkflowRevision()
      || appliedSourceRevision !== getSourceRevisionKey();
  }

  function decorate(): QualityWorkspaceSnapshot {
    const projectionStale = isStale();
    const generatedAt = Date.parse(snapshot.summary.evidenceGeneratedAt ?? "");
    const evidenceAgeSeconds = Number.isFinite(generatedAt)
      ? Math.max(0, Math.round((Date.now() - generatedAt) / 1_000))
      : null;
    // Report age is informational. The repository checks evidence against each source generation.
    const evidenceStale = snapshot.summary.total > 0 && evidenceAgeSeconds === null;
    return {
      ...snapshot,
      summary: { ...snapshot.summary, evidenceAgeSeconds },
      cache: { stale: projectionStale || evidenceStale, projectionStale, evidenceStale, refreshing, refreshedAt },
    };
  }

  // A follow-up run the last refresh scheduled (its inputs moved while it ran), and the readers
  // waiting until no refresh runs or is about to run.
  let followUp: NodeJS.Timeout | null = null;
  const settledWaiters = new Set<() => void>();
  const settleWaiters = () => {
    for (const settle of [...settledWaiters]) settle();
  };

  /** Serves a snapshot that reflects the workflow at the given revisions, and persists it when its content changed. */
  function accept(next: QualityControlWorkspaceSnapshot, revision: number, sourceRevisionKey: string): void {
    const updatedAt = new Date().toISOString();
    snapshot = next;
    refreshedAt = updatedAt;
    appliedRevision = revision;
    appliedSourceRevision = sourceRevisionKey;
    const { contentJson, digest } = snapshotContent(snapshot);
    if (digest !== persistedDigest) {
      // contentJson is the snapshot without generatedAt; put it back in front.
      const payloadJson = `{"generatedAt":${JSON.stringify(snapshot.generatedAt)}${contentJson === "{}" ? "}" : `,${contentJson.slice(1)}`}`;
      persistSnapshot.run({ generatedAt: snapshot.generatedAt, payloadJson, updatedAt });
      persistedDigest = digest;
    }
  }

  /**
   * Applies the writes since the last update per path, on the main thread.
   * False when that is not possible and a full run has to be made.
   */
  function updateIncrementally(): boolean {
    if (!projection || controlDue) return false;
    const sourceRevisionKey = getSourceRevisionKey();
    if (sourceRevisionKey !== appliedSourceRevision) repository.invalidateWorkflowCache();
    const revision = repository.getWorkflowRevision();
    const next = projection.update();
    if (!next) return false;
    accept(next, revision, sourceRevisionKey);
    for (const complete of currentWorkspaceWaiters) complete();
    return true;
  }

  function scheduleRefresh(): void {
    if (closed) return;
    if (databaseFile === ":memory:") {
      snapshot = repository.getWorkspace();
      refreshedAt = new Date().toISOString();
      appliedRevision = repository.getWorkflowRevision();
      return;
    }
    if (refreshing) {
      if (repository.getWorkflowRevision() !== activeRevision || getSourceRevisionKey() !== activeSourceRevision) refreshQueued = true;
      return;
    }
    if (updateIncrementally()) return;
    controlDue = false;
    refreshing = true;
    const targetSourceRevision = getSourceRevisionKey();
    if (targetSourceRevision !== appliedSourceRevision) repository.invalidateWorkflowCache();
    const targetRevision = repository.getWorkflowRevision();
    activeRevision = targetRevision;
    activeSourceRevision = targetSourceRevision;
    projection?.beforeRun();
    const compiledRepositoryModule = join(__dirname, "..", "repositories", "qualityControlRepository.js");
    let settled = false;
    const finish = (result: WorkerResult) => {
      if (settled) return;
      settled = true;
      activeWorker = null;
      if (workerWatchdog) {
        clearTimeout(workerWatchdog);
        workerWatchdog = null;
      }
      activeRevision = null;
      activeSourceRevision = null;
      refreshing = false;
      if (closed) return;
      if (result.snapshot) {
        if (projection && result.entries) projection.afterRun(result.snapshot, result.entries);
        accept(result.snapshot, targetRevision, targetSourceRevision);
      } else if (result.error) {
        console.error(`Quality workspace refresh failed: ${result.error}`);
      }
      for (const complete of currentWorkspaceWaiters) complete();
      if (refreshQueued || (result.snapshot && isStale())) {
        refreshQueued = false;
        followUp = setTimeout(() => {
          followUp = null;
          scheduleRefresh();
          if (!refreshing) settleWaiters();
        }, 250);
        followUp.unref();
      } else {
        settleWaiters();
      }
    };
    if (!existsSync(compiledRepositoryModule)) {
      setImmediate(() => {
        if (closed) return;
        try {
          finish(projection ? repository.getWorkspaceProjection() : { snapshot: repository.getWorkspace() });
        } catch (error) {
          finish({ error: error instanceof Error ? error.message : "Quality workspace refresh failed" });
        }
      });
      return;
    }
    const worker = new IsolatedTask(WORKER_SOURCE, {
      databaseFile,
      databaseModule: require.resolve("better-sqlite3"),
      repositoryModule: compiledRepositoryModule,
      withEntries: projection !== null,
    });
    activeWorker = worker;
    workerWatchdog = setTimeout(() => {
      void worker.terminate();
      finish({ error: `Quality workspace worker exceeded ${WORKER_TIMEOUT_MS} ms` });
    }, WORKER_TIMEOUT_MS);
    workerWatchdog.unref();
    worker.once("message", (result: WorkerResult) => finish(result));
    worker.once("error", (error) => finish({ error: error.message }));
    worker.once("exit", (code) => {
      if (code !== 0) finish({ error: `Quality workspace worker stopped with code ${code}` });
    });
  }

  function getWorkspace(): QualityWorkspaceSnapshot {
    if (isStale() || refreshedAt === null) scheduleRefresh();
    return decorate();
  }

  function getSummary(): QualityControlWorkspaceSnapshot["summary"] {
    if (isStale() || refreshedAt === null) scheduleRefresh();
    return snapshot.summary;
  }

  async function getCurrentWorkspace(timeoutMs = 5_000): Promise<QualityWorkspaceSnapshot> {
    const current = getWorkspace();
    if (!current.cache.projectionStale || current.cache.evidenceStale || timeoutMs <= 0) return current;
    // Admission may wait briefly for a projection already being refreshed.
    // UI reads retain their immediate stale-while-revalidate response. Changed
    // generations, failed workers and missing audit evidence remain fail-closed.
    return new Promise((resolve) => {
      const complete = (force = false) => {
        const latest = decorate();
        if (!force && latest.cache.projectionStale) return;
        clearTimeout(timer);
        currentWorkspaceWaiters.delete(complete);
        resolve(latest);
      };
      const timer = setTimeout(() => complete(true), timeoutMs);
      currentWorkspaceWaiters.add(complete);
    });
  }

  function refresh(): void {
    scheduleRefresh();
  }

  /**
   * Resolves once the refresh that is running now has finished (at once when none runs), so a
   * reader of the summary can wait for the new one. A failed or stopped refresh resolves too.
   */
  function whenRefreshed(): Promise<void> {
    return refreshInFlight() ?? Promise.resolve();
  }

  /**
   * Like whenRefreshed, but null when no refresh runs or is about to. A follow-up run the refresh
   * scheduled is waited for too, so the reader sees the summary of the last one; never longer than
   * SETTLE_WAIT_LIMIT_MS, so a workspace that keeps rebuilding cannot hold a reader forever.
   */
  function refreshInFlight(): Promise<void> | null {
    if (closed || (!refreshing && !followUp)) return null;
    return new Promise((resolve) => {
      const settle = () => {
        clearTimeout(limit);
        settledWaiters.delete(settle);
        resolve();
      };
      const limit = setTimeout(settle, SETTLE_WAIT_LIMIT_MS);
      limit.unref();
      settledWaiters.add(settle);
    });
  }

  /**
   * Coalesces refresh requests (reporter webhooks): the first request starts
   * the window, later ones within it are absorbed, and one refresh runs at its
   * end. Never blocks the caller.
   */
  function requestRefresh(delayMs = REPORTER_REFRESH_COALESCE_MS): void {
    if (closed || coalescedRefresh) return;
    coalescedRefresh = setTimeout(() => {
      coalescedRefresh = null;
      scheduleRefresh();
    }, delayMs);
    coalescedRefresh.unref();
  }

  async function close(): Promise<void> {
    closed = true;
    if (controlTimer) clearInterval(controlTimer);
    projection?.close();
    refreshQueued = false;
    if (followUp) {
      clearTimeout(followUp);
      followUp = null;
    }
    settleWaiters();
    if (coalescedRefresh) {
      clearTimeout(coalescedRefresh);
      coalescedRefresh = null;
    }
    for (const complete of currentWorkspaceWaiters) complete(true);
    const worker = activeWorker;
    activeWorker = null;
    if (workerWatchdog) {
      clearTimeout(workerWatchdog);
      workerWatchdog = null;
    }
    if (worker) await worker.terminate();
  }

  if (refreshedAt === null || isStale()) setImmediate(scheduleRefresh);

  return { close, getSummary, getWorkspace, getCurrentWorkspace, refresh, requestRefresh, whenRefreshed, refreshInFlight };
}

export type QualityWorkspaceService = ReturnType<typeof createQualityWorkspaceService>;
