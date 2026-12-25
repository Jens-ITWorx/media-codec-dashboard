import type { DatabaseConnection } from "./connection";

/**
 * Which library paths changed, for projections that keep one result per path
 * (the quality workspace and the statistics) and update only what moved.
 *
 * Per-connection TEMP triggers write the lower-cased path of every row that may
 * change such a result into a TEMP table; a row without a path means "anything
 * may have changed". Nothing here is stored in the database file: no migration,
 * and a restart simply begins with a full projection.
 *
 * - media_items, quality_assessments: the old and the new path;
 * - transcode_runs: the old and the new source path;
 * - tdarr_queue_items: its source path and its run's source path, except for
 *   updates of only the poll's columns;
 * - quality_comparisons, stream_validations: the source path of their run;
 * - quality_scan_runs: a new or deleted scan, or one that becomes or stops
 *   being complete, changes which scan is the latest: everything. A
 *   confirmation (report time, counters) changes no path's result.
 *
 * The journal lives in the same transaction as the write, so a rollback
 * removes its rows too. A commit by another connection is not seen by the
 * triggers; `data_version` reveals it and the cursor then reports everything.
 *
 * Rows are kept until every open cursor has taken them: close a cursor that is
 * no longer read. The journal never holds much more than
 * PROJECTION_JOURNAL_ROW_LIMIT rows; past that every cursor reports everything.
 */
export type ProjectionChanges = { full: boolean; paths: string[] };

export type ProjectionCursor = {
  /**
   * The changes since the previous take (everything on the first take). Null
   * inside a transaction, where rows may still be rolled back: take again
   * after it ends.
   */
  take(): ProjectionChanges | null;
  close(): void;
};

export type ProjectionJournal = { cursor(): ProjectionCursor };

const JOURNAL_TABLE = "temp.projection_journal";
/**
 * The most rows the journal holds. Beyond it the triggers write one overflow
 * row and record nothing more until every cursor has read past it: each take
 * meanwhile reports everything. This bounds the TEMP table, which on the main
 * connection lives in the container's small /tmp, during a bulk write such as
 * a full library sync.
 */
export const PROJECTION_JOURNAL_ROW_LIMIT = 20_000;

const journals = new WeakMap<DatabaseConnection, ProjectionJournal>();

export function createProjectionJournal(database: DatabaseConnection): ProjectionJournal {
  const existing = journals.get(database);
  if (existing) return existing;
  type CursorState = { position: number; dataVersion: number | null; started: boolean };
  const cursors = new Set<CursorState>();
  const dataVersion = () => Number(database.pragma("data_version", { simple: true }));
  type Statements = ReturnType<typeof prepare>;
  // Installed with the first cursor, so nothing is recorded that no one will read.
  let statements: Statements | null | undefined;
  const prepare = () => ({
    last: database.prepare(`SELECT COALESCE(MAX(seq), 0) FROM ${JOURNAL_TABLE}`).pluck(),
    overflowing: database.prepare(`SELECT overflow FROM ${JOURNAL_TABLE} ORDER BY seq DESC LIMIT 1`).pluck(),
    full: database.prepare(`SELECT 1 FROM ${JOURNAL_TABLE} WHERE seq > ? AND seq <= ? AND path_key IS NULL LIMIT 1`).pluck(),
    paths: database.prepare(`SELECT DISTINCT path_key FROM ${JOURNAL_TABLE} WHERE seq > ? AND seq <= ? AND path_key IS NOT NULL ORDER BY path_key`).pluck(),
    prune: database.prepare(`DELETE FROM ${JOURNAL_TABLE} WHERE seq <= ?`),
  });

  const prune = () => {
    if (!statements || database.inTransaction) return;
    const floor = cursors.size === 0 ? statements.last.get() as number : Math.min(...[...cursors].map(cursor => cursor.position));
    statements.prune.run(floor);
  };

  const journal: ProjectionJournal = {
    cursor() {
      if (statements === undefined) statements = installTriggers(database) ? prepare() : null;
      // A new cursor starts with everything, so earlier rows are not its concern.
      const state: CursorState = { position: statements ? statements.last.get() as number : 0, dataVersion: null, started: false };
      cursors.add(state);
      return {
        take() {
          if (database.inTransaction) return null;
          const version = dataVersion();
          if (!statements) {
            state.started = true;
            state.dataVersion = version;
            return { full: true, paths: [] };
          }
          const last = statements.last.get() as number;
          const foreignCommit = state.dataVersion !== null && state.dataVersion !== version;
          const overflowing = statements.overflowing.get() === 1;
          const full = !state.started || foreignCommit || overflowing || statements.full.get(state.position, last) !== undefined;
          const paths = full ? [] : statements.paths.all(state.position, last) as string[];
          state.position = last;
          state.dataVersion = version;
          state.started = true;
          prune();
          return { full, paths };
        },
        close() {
          cursors.delete(state);
          prune();
        },
      };
    },
  };
  journals.set(database, journal);
  return journal;
}

function installTriggers(database: DatabaseConnection): boolean {
  // A trigger may not name a schema on its INSERT; inside a TEMP trigger the TEMP table wins.
  // Each insert first looks at the journal's state: room left (MIN and MAX of the
  // key are single index lookups), and whether its last row is the overflow row.
  const state = `(SELECT
      (SELECT COALESCE(MAX(seq), 0) FROM projection_journal) - (SELECT COALESCE(MIN(seq), 0) FROM projection_journal) < ${PROJECTION_JOURNAL_ROW_LIMIT} AS room,
      COALESCE((SELECT overflow FROM projection_journal ORDER BY seq DESC LIMIT 1), 0) AS overflowing) journal_state`;
  const insert = (pathSelect: string, from: string, where: string) => `INSERT INTO projection_journal (path_key, overflow)
    SELECT CASE WHEN journal_state.room THEN ${pathSelect} END, NOT journal_state.room
    FROM ${from}${state} WHERE NOT journal_state.overflowing AND ${where};`;
  const mark = (pathExpression: string) => insert(`LOWER(${pathExpression})`, "", `${pathExpression} IS NOT NULL`);
  const markRunPath = (row: "NEW" | "OLD") => insert("LOWER(run.source_path)", "main.transcode_runs run, ",
    `run.external_run_id = ${row}.external_run_id AND run.source_path IS NOT NULL`);
  const markEverything = insert("NULL", "", "1");
  const trigger = (name: string, event: string, table: string, body: string, when = "") =>
    `CREATE TEMP TRIGGER IF NOT EXISTS projection_journal_${name} AFTER ${event} ON main.${table} ${when ? `WHEN ${when}` : ""}
      BEGIN ${body} END;`;
  const pollOnly = ["last_checked_at", "tdarr_status", "error"];
  try {
    const queueColumns = (database.prepare("SELECT name FROM pragma_table_info('tdarr_queue_items', 'main')").pluck().all() as string[])
      .filter(column => !pollOnly.includes(column));
    if (queueColumns.length === 0 || queueColumns.some(column => !/^[a-z_][a-z0-9_]*$/.test(column))) throw new Error("Unexpected queue columns");
    const queueChanged = `NOT (${queueColumns.map(column => `OLD.${column} IS NEW.${column}`).join(" AND ")})`;
    database.exec(`
      CREATE TEMP TABLE IF NOT EXISTS projection_journal (seq INTEGER PRIMARY KEY AUTOINCREMENT, path_key TEXT, overflow INTEGER NOT NULL DEFAULT 0);
      ${trigger("media_insert", "INSERT", "media_items", mark("NEW.path"))}
      ${trigger("media_update", "UPDATE", "media_items", mark("OLD.path") + mark("NEW.path"))}
      ${trigger("media_delete", "DELETE", "media_items", mark("OLD.path"))}
      ${trigger("assessment_insert", "INSERT", "quality_assessments", mark("NEW.path"))}
      ${trigger("assessment_update", "UPDATE", "quality_assessments", mark("OLD.path") + mark("NEW.path"))}
      ${trigger("assessment_delete", "DELETE", "quality_assessments", mark("OLD.path"))}
      ${trigger("run_insert", "INSERT", "transcode_runs", mark("NEW.source_path"))}
      ${trigger("run_update", "UPDATE", "transcode_runs", mark("OLD.source_path") + mark("NEW.source_path"))}
      ${trigger("run_delete", "DELETE", "transcode_runs", mark("OLD.source_path"))}
      ${trigger("queue_insert", "INSERT", "tdarr_queue_items", mark("NEW.source_path") + markRunPath("NEW"))}
      ${trigger("queue_update", "UPDATE", "tdarr_queue_items", mark("OLD.source_path") + mark("NEW.source_path") + markRunPath("NEW"), queueChanged)}
      ${trigger("queue_delete", "DELETE", "tdarr_queue_items", mark("OLD.source_path") + markRunPath("OLD"))}
      ${trigger("comparison_insert", "INSERT", "quality_comparisons", markRunPath("NEW"))}
      ${trigger("comparison_update", "UPDATE", "quality_comparisons", markRunPath("OLD") + markRunPath("NEW"))}
      ${trigger("comparison_delete", "DELETE", "quality_comparisons", markRunPath("OLD"))}
      ${trigger("validation_insert", "INSERT", "stream_validations", markRunPath("NEW"))}
      ${trigger("validation_update", "UPDATE", "stream_validations", markRunPath("OLD") + markRunPath("NEW"))}
      ${trigger("validation_delete", "DELETE", "stream_validations", markRunPath("OLD"))}
      ${trigger("scan_insert", "INSERT", "quality_scan_runs", markEverything)}
      ${trigger("scan_delete", "DELETE", "quality_scan_runs", markEverything)}
      ${trigger("scan_update", "UPDATE", "quality_scan_runs", markEverything, "(OLD.completed_at IS NULL) <> (NEW.completed_at IS NULL)")}
    `);
    return true;
  } catch {
    return false;
  }
}
