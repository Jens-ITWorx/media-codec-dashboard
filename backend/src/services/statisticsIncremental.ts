import type { DatabaseConnection } from "../db/connection";
import { createProjectionJournal, type ProjectionChanges } from "../db/projectionJournal";
import {
  compactEntries,
  createRecentRunsReader,
  createStatisticsIndex,
  createStatisticsPathReader,
  type DatabaseSections,
  type PathStatistics,
  type StatisticsIndex,
} from "./statisticsProjection";
import type { StatisticsPayload } from "./statisticsService";

/**
 * More changed paths than this are left to a full run in the isolated task
 * instead of being read on the main thread (about a millisecond per 5 paths).
 */
export const STATISTICS_PATH_LIMIT = 500;
/** An update slower than this is logged on its own, so a blocked event loop shows. */
export const SLOW_STATISTICS_UPDATE_MS = 100;

/** The parts of the payload that come from the database; workflow and source upgrades come from the context. */
const SECTIONS = ["library", "distributions", "assessment", "processing", "quality", "trend", "vmafTrend", "recentQualityRuns"] as const;

export type StatisticsControlComparison =
  | { outcome: "skipped"; reason: "no-entries" | "changed-everything" | "in-transaction" }
  | {
    outcome: "match" | "mismatch"; compared: number; differing: number; missing: number; extra: number;
    snapshotChecked: boolean; differingSections: string[];
  };

type Log = Pick<Console, "log" | "warn">;

/** The names of the (nested) parts of two values that differ, at most two levels deep. */
function differingParts(name: string, left: unknown, right: unknown, depth = 0): string[] {
  if (JSON.stringify(left) === JSON.stringify(right)) return [];
  if (depth >= 1 || left === null || right === null || typeof left !== "object" || typeof right !== "object" || Array.isArray(left)) return [name];
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].flatMap((key) => differingParts(`${name}.${key}`, (left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key], depth + 1));
}

/** The UTC day, as SQLite's DATE('now') gives it. */
const utcDay = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);

/**
 * The statistics kept per physical path. After a write the paths it touched
 * (from the projection journal) are read again and the figures come from the
 * index on the main thread, in milliseconds. A full run in the isolated task
 * is still needed at the start, on a new latest scan, after more than
 * STATISTICS_PATH_LIMIT changed paths and as the periodic control: each full
 * run is compared with the per-path state, then replaces it. A difference is
 * logged by count and by the name of the figure, never with paths, titles or
 * values.
 */
export function createIncrementalStatistics(database: DatabaseConnection, log: Log = console) {
  const cursor = createProjectionJournal(database).cursor();
  const reader = createStatisticsPathReader(database);
  const recentRuns = createRecentRunsReader(database);
  const scanGeneratedAt = database.prepare(`
    SELECT generated_at FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
  `).pluck();
  let index: StatisticsIndex | null = null;
  // Incremental updates since the last full run, for the control line.
  let updates = 0;
  let updatedPaths = 0;
  let slowest = 0;

  /** Reads the changed paths again; forgets everything when that is not possible. */
  function apply(changes: ProjectionChanges): boolean {
    if (!index) return false;
    if (changes.full || changes.paths.length > STATISTICS_PATH_LIMIT) {
      index = null;
      return false;
    }
    if (changes.paths.length === 0) return true;
    const current = new Map(reader.read(changes.paths).map((entry) => [entry.key, entry]));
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
      log.warn(`Statistics projection ${step} failed: ${error instanceof Error ? error.message : "unknown error"}`);
      return fallback;
    }
  }

  function figures(kept: StatisticsIndex, today: string): DatabaseSections {
    return kept.figures({ today, scanGeneratedAt: (scanGeneratedAt.get() as string | undefined) ?? null, recentRuns });
  }

  /**
   * The figures with every write since the last call applied, or null when
   * they cannot be had here: no per-path state yet, a change to everything,
   * too many paths, or a transaction still open. Null asks for a full run.
   */
  function update(): DatabaseSections | null {
    if (!index || database.inTransaction) return null;
    return guarded("update", () => {
      const started = performance.now();
      const changes = cursor.take();
      if (!changes || !apply(changes) || !index) return null;
      const sections = figures(index, utcDay());
      const ms = Math.round(performance.now() - started);
      updates += 1;
      updatedPaths += changes.paths.length;
      slowest = Math.max(slowest, ms);
      if (ms >= SLOW_STATISTICS_UPDATE_MS) log.warn(`Statistics incremental update took ${ms} ms for ${changes.paths.length} paths`);
      return sections;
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
  function afterRun(payload: StatisticsPayload, runEntries: PathStatistics[]): StatisticsControlComparison {
    const since = `${updates} incremental updates since the last full run (${updatedPaths} paths, slowest ${slowest} ms)`;
    updates = 0;
    updatedPaths = 0;
    slowest = 0;
    return guarded("control", () => {
      const started = performance.now();
      const during = cursor.take();
      const comparison = compare(payload, runEntries, during);
      index = createStatisticsIndex(compactEntries(runEntries));
      if (!during || !apply(during)) index = null;
      const ms = Math.round(performance.now() - started);
      if (comparison.outcome === "skipped") {
        log.log(`Statistics control: skipped (${comparison.reason}), ${runEntries.length} paths, ${since}, ${ms} ms`);
      } else {
        const sections = comparison.snapshotChecked
          ? (comparison.differingSections.length === 0 ? "figures match" : `figures differ in ${comparison.differingSections.join(", ")}`)
          : "figures not checked";
        const line = `Statistics control: ${comparison.outcome}, ${comparison.compared} paths compared, `
          + `${comparison.differing} differ, ${comparison.missing} missing, ${comparison.extra} extra, ${sections}, `
          + `${during?.paths.length ?? 0} paths changed during the run, ${since}, ${ms} ms`;
        if (comparison.outcome === "match") log.log(line);
        else log.warn(line);
      }
      return comparison;
    }, { outcome: "skipped", reason: "no-entries" } as StatisticsControlComparison);
  }

  function compare(payload: StatisticsPayload, runEntries: PathStatistics[], during: ProjectionChanges | null): StatisticsControlComparison {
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
      else if (JSON.stringify(own) !== JSON.stringify(entry)) differing += 1;
    }
    let extra = 0;
    for (const key of kept.keys()) if (!seen.has(key) && !changed.has(key)) extra += 1;
    // With nothing written since the run began, the figures from the per-path
    // state must equal the run's, apart from the clock.
    const snapshotChecked = changed.size === 0;
    let differingSections: string[] = [];
    if (snapshotChecked) {
      const assembled = figures(kept, payload.trend.at(-1)?.day ?? payload.generatedAt.slice(0, 10));
      differingSections = SECTIONS.flatMap((section) => differingParts(section, assembled[section], payload[section]));
    }
    const matches = differing === 0 && missing === 0 && extra === 0 && differingSections.length === 0;
    return { outcome: matches ? "match" : "mismatch", compared, differing, missing, extra, snapshotChecked, differingSections };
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

export type IncrementalStatistics = ReturnType<typeof createIncrementalStatistics>;
