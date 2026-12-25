import type { DatabaseConnection } from "./connection";

const counters = new WeakMap<DatabaseConnection, Map<string, { writes: number } | null>>();

/**
 * A cheap revision key for a set of tables: it changes whenever one of them is
 * written. Per-connection temp triggers count inserts, updates and deletes on
 * this connection; `data_version` moves when another connection commits. A
 * cached result keyed on this value is therefore exact.
 *
 * The counter only moves forward: a rolled-back write still counts, so a
 * rollback after a read can never be noticed. That is safe only because no
 * cached read happens inside a write transaction; callers must skip their
 * cache while `database.inTransaction` is true (the ledger does).
 *
 * Counters are shared per connection and name: registering the SQL function
 * again would otherwise silence an earlier reader on the same connection.
 * Returns a reader that yields null when the triggers could not be created,
 * so callers then never cache.
 *
 * `ignoreUpdatesOf` names, per table, columns the reader never reads, such as a
 * poll's last-checked time. An update that changes only those columns (or no
 * column at all) does not move the revision; any other changed column does,
 * as does every insert and delete.
 *
 * `ignoreNonNullChangesOf` names columns whose value is not read, only whether
 * it is NULL (such as a completion time used as "is completed"): an update that
 * keeps such a column NULL or keeps it non-NULL counts as unchanged for it.
 */
export function createTableWriteRevision(database: DatabaseConnection, name: string, tables: readonly string[],
  options: {
    ignoreUpdatesOf?: Readonly<Record<string, readonly string[]>>;
    ignoreNonNullChangesOf?: Readonly<Record<string, readonly string[]>>;
  } = {}): () => string | null {
  const identifier = /^[a-z_][a-z0-9_]*$/;
  const ignored = options.ignoreUpdatesOf ?? {};
  const nullnessOnly = options.ignoreNonNullChangesOf ?? {};
  const invalidColumns = (map: Readonly<Record<string, readonly string[]>>) =>
    Object.entries(map).some(([table, columns]) => !tables.includes(table) || columns.some(column => !identifier.test(column)));
  if (!identifier.test(name) || tables.some(table => !identifier.test(table)) || invalidColumns(ignored) || invalidColumns(nullnessOnly)) {
    throw new Error("Invalid revision or table name");
  }
  let byName = counters.get(database);
  if (!byName) { byName = new Map(); counters.set(database, byName); }
  let counter = byName.get(name);
  if (counter === undefined) {
    counter = { writes: 0 };
    try {
      const target = counter;
      database.function(`${name}_bump`, { deterministic: false }, () => { target.writes += 1; return null; });
      database.exec(tables.flatMap(table => ["INSERT", "UPDATE", "DELETE"].map(operation =>
        `CREATE TEMP TRIGGER IF NOT EXISTS ${name}_${table}_${operation.toLowerCase()} AFTER ${operation} ON main.${table}
          ${operation === "UPDATE" ? changedColumnsCondition(database, table, ignored[table] ?? [], nullnessOnly[table] ?? []) : ""}
          BEGIN SELECT ${name}_bump(); END;`)).join("\n"));
    } catch {
      counter = null;
    }
    byName.set(name, counter);
  }
  const target = counter;
  return () => target ? `${target.writes}:${String(database.pragma("data_version", { simple: true }))}` : null;
}

function changedColumnsCondition(database: DatabaseConnection, table: string, ignored: readonly string[],
  nullnessOnly: readonly string[]): string {
  if (ignored.length === 0 && nullnessOnly.length === 0) return "";
  const columns = (database.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).pluck().all(table) as string[])
    .filter(column => !ignored.includes(column));
  // A column name that needs quoting would not pass this check: fail closed to a trigger on every update.
  if (columns.length === 0 || columns.some(column => !/^[a-z_][a-z0-9_]*$/.test(column))) return "";
  return `WHEN NOT (${columns.map(column => nullnessOnly.includes(column)
    ? `(OLD.${column} IS NULL) = (NEW.${column} IS NULL)`
    : `OLD.${column} IS NEW.${column}`).join(" AND ")})`;
}
