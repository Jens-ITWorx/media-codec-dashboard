import type Database from "better-sqlite3";
import type { DatabaseConnection } from "./connection";

/**
 * Prepares each SQL text once and reuses the statement. Services that run every 30-60 s spent more time compiling
 * the same SQL again on every call (and inside loops) than running it. Bounded, because a few callers build SQL
 * with a variable number of placeholders. Not for statements switched to pluck/raw/expand mode or used with
 * iterate(), which would be shared between callers.
 */
export function createStatementCache(database: DatabaseConnection, limit = 256): (sql: string) => Database.Statement {
  const statements = new Map<string, Database.Statement>();
  return (sql) => {
    const cached = statements.get(sql);
    if (cached) return cached;
    const statement = database.prepare(sql);
    if (statements.size >= limit) statements.delete(statements.keys().next().value!);
    statements.set(sql, statement);
    return statement;
  };
}
