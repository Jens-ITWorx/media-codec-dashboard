import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { DatabaseConnection } from "./connection";

function isMigrationDirectory(path: string): boolean {
  return existsSync(path) && readdirSync(path).some((file) => file.endsWith(".sql"));
}

export function resolveMigrationsDirectory(baseDirectory: string = __dirname): string {
  const candidateDirectories = [
    join(baseDirectory, "migrations"),
    join(baseDirectory, "..", "..", "src", "db", "migrations"),
  ];

  for (const directory of candidateDirectories) {
    if (isMigrationDirectory(directory)) {
      return directory;
    }
  }

  throw new Error(`Could not find a migrations directory from base path: ${baseDirectory}`);
}

export function runMigrations(database: DatabaseConnection): void {
  const migrationsDirectory = resolveMigrationsDirectory();
  const migrationFiles = readdirSync(migrationsDirectory)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const appliedMigrationsStatement = database.prepare(`
    SELECT 1
    FROM schema_migrations
    WHERE id = ?
  `);
  const recordMigrationStatement = database.prepare(`
    INSERT INTO schema_migrations (id)
    VALUES (?)
  `);

  for (const migrationFile of migrationFiles) {
    const alreadyApplied = appliedMigrationsStatement.get(migrationFile);

    if (alreadyApplied) {
      continue;
    }

    const sql = readFileSync(join(migrationsDirectory, migrationFile), "utf8");

    // Dropping the old table with FK actions enabled would null quality links
    // and cascade operator decisions. This one schema rebuild must preserve
    // those rows and validate every link before its atomic commit.
    const rebuildMedia = migrationFile === "030_legacy_video_codecs.sql";
    const foreignKeys = database.pragma("foreign_keys", { simple: true });
    const artifacts = rebuildMedia
      ? database.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'media_items' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name").all() as Array<{ sql: string }>
      : [];
    if (rebuildMedia) {
      if (database.inTransaction) throw new Error("Legacy codec migration requires a standalone transaction");
      database.pragma("foreign_keys = OFF");
    }
    try {
      database.transaction(() => {
        database.exec(sql);
        for (const artifact of artifacts) database.exec(artifact.sql);
        if (rebuildMedia && database.prepare("PRAGMA foreign_key_check").all().length > 0) {
          throw new Error("Foreign key integrity check failed during legacy codec migration");
        }
        recordMigrationStatement.run(migrationFile);
      })();
    } finally {
      if (rebuildMedia) database.pragma(foreignKeys === 1 ? "foreign_keys = ON" : "foreign_keys = OFF");
    }
  }
}
