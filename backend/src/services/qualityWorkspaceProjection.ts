import type { DatabaseConnection } from "../db/connection";
import { createProjectionJournal, type ProjectionChanges } from "../db/projectionJournal";
import {
  createWorkspaceIndex,
  type QualityControlRepository,
  type QualityControlWorkspaceSnapshot,
  type WorkspaceEntry,
  type WorkspaceIndex,
} from "../repositories/qualityControlRepository";

/**
 * More changed paths than this are left to a full run in the isolated task
 * instead of being read on the main thread (a few ms per 20 paths).
 */
export const INCREMENTAL_PATH_LIMIT = 500;
/** An update slower than this is logged on its own, so a blocked event loop shows. */
export const SLOW_UPDATE_MS = 100;

export type ControlComparison =
  | { outcome: "skipped"; reason: "no-entries" | "changed-everything" | "in-transaction" }
  | { outcome: "match" | "mismatch"; compared: number; differing: number; missing: number; extra: number; snapshotChecked: boolean; snapshotMatches: boolean };

type Log = Pick<Console, "log" | "warn">;

const ENTRY_FIELDS = ["key", "mediaId", "state", "decision", "disposition", "priority", "title", "updatedAt", "runId", "sourceTier", "superseded"] as const satisfies ReadonlyArray<keyof WorkspaceEntry>;

function sameEntry(left: WorkspaceEntry, right: WorkspaceEntry): boolean {
  return ENTRY_FIELDS.every((field) => left[field] === right[field]);
}

/** Snapshot content that depends only on the data: no build time, no age. */
function comparable(snapshot: QualityControlWorkspaceSnapshot): string {
  return JSON.stringify({ ...snapshot, generatedAt: null, summary: { ...snapshot.summary, evidenceAgeSeconds: null } });
}

/**
 * The quality workspace kept per physical path. After a write the paths it
 * touched (from the projection journal) are read again and the snapshot is
 * assembled from the index on the main thread, in milliseconds. A full run in
 * the isolated task is still needed at the start, on a new latest scan, after
 * more than INCREMENTAL_PATH_LIMIT changed paths and as the periodic control:
 * each full run is compared with the per-path state, then replaces it. A
 * difference is logged by count only, never with paths or titles.
 */
export function createQualityWorkspaceProjection(
  database: DatabaseConnection,
  repository: Pick<QualityControlRepository, "getWorkspaceEntries" | "assembleWorkspaceFromIndex">,
  log: Log = console,
) {
  const cursor = createProjectionJournal(database).cursor();
  let index: WorkspaceIndex | null = null;
  // Incremental updates since the last full run, for the control line.
  let updates = 0;
  let updatedPaths = 0;
  let slowest = 0;

  /** Reads the changed paths again; forgets everything when that is not possible. */
  function apply(changes: ProjectionChanges): boolean {
    if (!index) return false;
    if (changes.full || changes.paths.length > INCREMENTAL_PATH_LIMIT) {
      index = null;
      return false;
    }
    if (changes.paths.length === 0) return true;
    const current = new Map(repository.getWorkspaceEntries(changes.paths).map((entry) => [entry.key, entry]));
    for (const key of changes.paths) {
      const entry = current.get(key);
      if (entry) index.set(entry);
      else index.remove(key);
    }
    return true;
  }

  function guarded<T>(step: string, run: () => T, fallback: T): T {
    try {
      return run();
    } catch (error) {
      index = null;
      log.warn(`Quality workspace projection ${step} failed: ${error instanceof Error ? error.message : "unknown error"}`);
      return fallback;
    }
  }

  /**
   * The workspace with every write since the last call applied, or null when
   * it cannot be had here: no per-path state yet, a change to everything,
   * too many paths, or a transaction still open. Null asks for a full run.
   */
  function update(): QualityControlWorkspaceSnapshot | null {
    if (!index || database.inTransaction) return null;
    return guarded("update", () => {
      const started = performance.now();
      const changes = cursor.take();
      if (!changes || !apply(changes) || !index) return null;
      const snapshot = repository.assembleWorkspaceFromIndex(index);
      const ms = Math.round(performance.now() - started);
      updates += 1;
      updatedPaths += changes.paths.length;
      slowest = Math.max(slowest, ms);
      if (ms >= SLOW_UPDATE_MS) log.warn(`Quality workspace incremental update took ${ms} ms for ${changes.paths.length} paths`);
      return snapshot;
    }, null);
  }

  /** Brings the per-path state up to date before a full run starts reading. */
  function beforeRun(): void {
    guarded("update", () => {
      const changes = cursor.take();
      if (changes) apply(changes);
    }, undefined);
  }

  /**
   * Compares the per-path state with a finished full run, then takes the run's
   * entries and reads again what changed while it ran.
   */
  function afterRun(snapshot: QualityControlWorkspaceSnapshot, runEntries: WorkspaceEntry[]): ControlComparison {
    const since = `${updates} incremental updates since the last full run (${updatedPaths} paths, slowest ${slowest} ms)`;
    updates = 0;
    updatedPaths = 0;
    slowest = 0;
    return guarded("control", () => {
      const started = performance.now();
      const during = cursor.take();
      const comparison = compare(snapshot, runEntries, during);
      index = createWorkspaceIndex(runEntries);
      if (!during || !apply(during)) index = null;
      const ms = Math.round(performance.now() - started);
      if (comparison.outcome === "skipped") {
        log.log(`Quality workspace control: skipped (${comparison.reason}), ${runEntries.length} entries, ${since}, ${ms} ms`);
      } else {
        const line = `Quality workspace control: ${comparison.outcome}, ${comparison.compared} entries compared, `
          + `${comparison.differing} differ, ${comparison.missing} missing, ${comparison.extra} extra, `
          + `snapshot ${comparison.snapshotChecked ? (comparison.snapshotMatches ? "matches" : "differs") : "not checked"}, `
          + `${during?.paths.length ?? 0} paths changed during the run, ${since}, ${ms} ms`;
        if (comparison.outcome === "match") log.log(line);
        else log.warn(line);
      }
      return comparison;
    }, { outcome: "skipped", reason: "no-entries" } as ControlComparison);
  }

  function compare(snapshot: QualityControlWorkspaceSnapshot, runEntries: WorkspaceEntry[], during: ProjectionChanges | null): ControlComparison {
    if (!during) return { outcome: "skipped", reason: "in-transaction" };
    if (!index) return { outcome: "skipped", reason: "no-entries" };
    if (during.full) return { outcome: "skipped", reason: "changed-everything" };
    // A path written while the run read may differ either way; it is read again afterwards.
    const changed = new Set(during.paths);
    const kept = index;
    let compared = 0;
    let differing = 0;
    let missing = 0;
    const seen = new Set<string>();
    for (const entry of runEntries) {
      seen.add(entry.key);
      if (changed.has(entry.key)) continue;
      compared += 1;
      const own = kept.get(entry.key);
      if (!own) missing += 1;
      else if (!sameEntry(own, entry)) differing += 1;
    }
    let extra = 0;
    for (const key of kept.keys()) if (!seen.has(key) && !changed.has(key)) extra += 1;
    // With nothing written since the run began, the snapshot assembled from the
    // per-path state must equal the run's to the byte.
    const snapshotChecked = changed.size === 0;
    const snapshotMatches = snapshotChecked && comparable(repository.assembleWorkspaceFromIndex(kept)) === comparable(snapshot);
    const matches = differing === 0 && missing === 0 && extra === 0 && (!snapshotChecked || snapshotMatches);
    return { outcome: matches ? "match" : "mismatch", compared, differing, missing, extra, snapshotChecked, snapshotMatches };
  }

  return {
    update,
    beforeRun,
    afterRun,
    /** How many paths the per-path state holds; null while it is unknown. */
    size: () => index?.size ?? null,
    close: () => cursor.close(),
  };
}

export type QualityWorkspaceProjection = ReturnType<typeof createQualityWorkspaceProjection>;
