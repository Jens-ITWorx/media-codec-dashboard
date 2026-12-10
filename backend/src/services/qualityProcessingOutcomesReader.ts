import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { QualityProcessingOutcome } from "../repositories/qualityControlRepository";

const WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require('node:worker_threads');
  let database;
  try {
    const Database = require(workerData.databaseModule);
    database = new Database(workerData.databaseFile, { readonly: true, fileMustExist: true });
    database.pragma('query_only = ON');
    database.pragma('busy_timeout = 5000');
    const { createQualityControlRepository } = require(workerData.repositoryModule);
    parentPort.postMessage({ items: createQualityControlRepository(database).listProcessingOutcomes() });
  } catch {
    parentPort.postMessage({ error: 'Quality processing outcomes could not be read' });
  } finally {
    try { database?.close(); } catch {}
  }
`;

/** One bounded, read-only query at a time; the store owns the unchanged 5s TTL. */
export function createQualityProcessingOutcomesReader(options: {
  databaseFile: string;
  readSync: () => QualityProcessingOutcome[];
  repositoryModule?: string;
  timeoutMs?: number;
}) {
  const repositoryModule = options.repositoryModule ?? join(__dirname, "../repositories/qualityControlRepository.js");
  let pending: Promise<QualityProcessingOutcome[]> | null = null;
  return (): Promise<QualityProcessingOutcome[]> => {
    // tsx development and in-memory fixtures cannot share the production file
    // connection. Preserve their synchronous reader; production uses compiled JS.
    if (options.databaseFile === ":memory:" || (!existsSync(repositoryModule) && __filename.endsWith(".ts"))) return Promise.resolve().then(options.readSync);
    if (pending) return pending;
    pending = new Promise<QualityProcessingOutcome[]>((resolve, reject) => {
      const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: {
        databaseFile: options.databaseFile,
        databaseModule: require.resolve("better-sqlite3"), repositoryModule,
      } });
      let settled = false;
      const finish = (error: Error | null, items?: QualityProcessingOutcome[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        void worker.terminate();
        if (error) reject(error); else resolve(items!);
      };
      const timeout = setTimeout(() => finish(new Error("Quality processing outcomes reader timed out")), options.timeoutMs ?? 10_000);
      timeout.unref();
      worker.once("message", (message: { items?: QualityProcessingOutcome[]; error?: string }) => {
        if (message.error || !Array.isArray(message.items)) finish(new Error("Quality processing outcomes reader failed"));
        else finish(null, message.items);
      });
      worker.once("error", () => finish(new Error("Quality processing outcomes reader failed")));
      worker.once("exit", () => { if (!settled) finish(new Error("Quality processing outcomes reader exited without a result")); });
    }).finally(() => { pending = null; });
    return pending;
  };
}
