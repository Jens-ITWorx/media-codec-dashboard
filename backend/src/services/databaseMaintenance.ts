import type { DatabaseConnection } from "../db/connection";

export const DATABASE_MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;

const TRUNCATE_BUSY_TIMEOUT_MS = 100;

export type WalCheckpointResult = { busy: number; log: number; checkpointed: number };

function checkpoint(database: DatabaseConnection, mode: "PASSIVE" | "TRUNCATE"): WalCheckpointResult {
  const row = (database.pragma(`wal_checkpoint(${mode})`) as WalCheckpointResult[])[0];
  return row ?? { busy: 0, log: -1, checkpointed: -1 };
}

/**
 * Planner statistics and WAL size used to be maintained only at startup, so a
 * long-running container kept stale statistics and a WAL of hundreds of MB.
 * VACUUM is deliberately not run here: it rewrites the whole database and
 * blocks every reader and writer for the duration.
 */
export function createDatabaseMaintenance(database: DatabaseConnection) {
  return {
    /** Daily: refresh planner statistics, then fold the WAL back and truncate it. */
    runDaily(): { optimizeMs: number; checkpoint: WalCheckpointResult } {
      const startedAt = Date.now();
      database.pragma("optimize");
      const optimizeMs = Date.now() - startedAt;
      // PASSIVE copies what it can without waiting. TRUNCATE has to wait for
      // readers (worker threads); with the normal 5 s busy timeout that would
      // freeze the event loop, so it gets a short one and simply reports busy.
      checkpoint(database, "PASSIVE");
      const previousBusyTimeout = Number(database.pragma("busy_timeout", { simple: true }));
      let result: WalCheckpointResult;
      database.pragma(`busy_timeout = ${TRUNCATE_BUSY_TIMEOUT_MS}`);
      try {
        result = checkpoint(database, "TRUNCATE");
      } finally {
        database.pragma(`busy_timeout = ${previousBusyTimeout}`);
      }
      console.info(`Database maintenance: optimize ${optimizeMs} ms, WAL checkpoint busy=${result.busy} log=${result.log} checkpointed=${result.checkpointed}`);
      return { optimizeMs, checkpoint: result };
    },
    /** After a large write: copy what readers allow back into the database, never waiting on them. */
    checkpointAfterWrite(): WalCheckpointResult {
      return checkpoint(database, "PASSIVE");
    },
  };
}

export type DatabaseMaintenance = ReturnType<typeof createDatabaseMaintenance>;

/** How long after startup the first maintenance run waits (the daily timer only fires after 24 h). */
export const STARTUP_MAINTENANCE_DELAY_MS = 5 * 60 * 1000;

/**
 * Runs maintenance once, a few minutes after startup, so a container that is
 * restarted more often than daily still gets its WAL truncated. It waits for a
 * running quality import first: runDaily is synchronous, so once it starts no
 * import chunk can interleave with it. Returns a cancel function for shutdown.
 */
export function scheduleStartupMaintenance(deps: {
  run: () => Promise<void> | void;
  /** The running import, if any; awaited (repeatedly) before maintenance starts. */
  activeImport: () => Promise<unknown> | null;
  isStopped: () => boolean;
  delayMs?: number;
  onError?: (error: unknown) => void;
}): () => void {
  let cancelled = false;
  const timer = setTimeout(() => {
    void (async () => {
      try {
        for (let current = deps.activeImport(); current; current = deps.activeImport()) {
          await current.catch(() => undefined);
          if (cancelled || deps.isStopped()) return;
        }
        if (cancelled || deps.isStopped()) return;
        await deps.run();
      } catch (error) {
        deps.onError?.(error);
      }
    })();
  }, deps.delayMs ?? STARTUP_MAINTENANCE_DELAY_MS);
  timer.unref?.();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
