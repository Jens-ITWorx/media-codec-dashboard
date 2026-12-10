import Database from "better-sqlite3";

export type DatabaseConnection = Database.Database;

export type DatabaseConnectionOptions = {
  open?: (filename: string) => DatabaseConnection;
  attempts?: number;
  retryDelayMs?: number;
  sleep?: (delayMs: number) => void;
};

function isTransientOpenError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return code.startsWith("SQLITE_CANTOPEN") || /unable to open database file/i.test(error.message);
}

function blockingSleep(delayMs: number): void {
  if (delayMs <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
}

export const WAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

function configureDatabase(database: DatabaseConnection, filename: string): void {
  database.pragma("foreign_keys = ON");
  database.pragma("busy_timeout = 5000");
  if (filename !== ":memory:") {
    database.pragma("journal_mode = WAL");
    database.pragma("synchronous = NORMAL");
    // A checkpoint resets the WAL but leaves the file at its largest size;
    // a single large import once left 395 MB behind. Above 64 MiB the file
    // is truncated back to this limit whenever it is reset.
    database.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`);
  }
}

export function createDatabaseConnection(filename: string, options: DatabaseConnectionOptions = {}): DatabaseConnection {
  const open = options.open ?? ((path: string) => new Database(path));
  const attempts = filename === ":memory:"
    ? 1
    : Math.min(5, Math.max(1, Math.trunc(options.attempts ?? 3)));
  const retryDelayMs = Math.min(1_000, Math.max(0, Math.trunc(options.retryDelayMs ?? 50)));
  const sleep = options.sleep ?? blockingSleep;
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let database: DatabaseConnection | null = null;
    try {
      database = open(filename);
      configureDatabase(database, filename);
      return database;
    } catch (error) {
      lastError = error;
      try { database?.close(); } catch { /* Discard a partially configured connection before reopening. */ }
      if (!isTransientOpenError(error) || attempt === attempts - 1) throw error;
      sleep(retryDelayMs * (attempt + 1));
    }
  }

  throw lastError;
}
