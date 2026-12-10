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
 */
export function createTableWriteRevision(database: DatabaseConnection, name: string, tables: readonly string[]): () => string | null {
  if (!/^[a-z_][a-z0-9_]*$/.test(name) || tables.some(table => !/^[a-z_][a-z0-9_]*$/.test(table))) {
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
          BEGIN SELECT ${name}_bump(); END;`)).join("\n"));
    } catch {
      counter = null;
    }
    byName.set(name, counter);
  }
  const target = counter;
  return () => target ? `${target.writes}:${String(database.pragma("data_version", { simple: true }))}` : null;
}
