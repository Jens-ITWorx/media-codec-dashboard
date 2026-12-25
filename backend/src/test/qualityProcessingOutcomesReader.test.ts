import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { createQualityProcessingOutcomesReader } from "../services/qualityProcessingOutcomesReader";

const directories: string[] = [];
// The reader terminates its child process without waiting; on Windows the database file stays locked until it has
// exited, and a virus scanner may hold it longer still. A temporary directory that cannot be removed yet is left to
// the system's temp cleanup: it says nothing about the reader.
afterEach(() => {
  for (const dir of directories.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    }
  }
});
function fixture(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "quality-outcomes-reader-"));
  directories.push(dir);
  const databaseFile = join(dir, "test.db");
  const db = createDatabaseConnection(databaseFile);
  db.exec("CREATE TABLE evidence(id TEXT); INSERT INTO evidence VALUES ('generation-one')");
  db.close();
  const repositoryModule = join(dir, "repository.cjs");
  writeFileSync(repositoryModule, source);
  const readSync = vi.fn(() => []);
  return { databaseFile, repositoryModule, readSync };
}

it("queries read-only off the event loop and shares concurrent reads", async () => {
  const options = fixture(`exports.createQualityControlRepository = db => ({listProcessingOutcomes() {
    if(db.pragma('query_only', {simple:true}) !== 1) throw Error('Missing read-only guard');
    let rejected=false; try {db.exec("INSERT INTO evidence VALUES ('forbidden')");} catch {rejected=true;}
    if(!rejected) throw Error('Write succeeded');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,120);
    return db.prepare('SELECT id FROM evidence').all();
  }});`);
  const read = createQualityProcessingOutcomesReader(options);
  let settled = false;
  const first = read();
  expect(read()).toBe(first);
  void first.then(() => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(settled).toBe(false);
  expect(await first).toEqual([{ id: "generation-one" }]);
  expect(options.readSync).not.toHaveBeenCalled();
  const db = createDatabaseConnection(options.databaseFile);
  expect(db.prepare("SELECT COUNT(*) AS count FROM evidence").get()).toEqual({ count: 1 });
  db.close();
});

it("fails closed and permits a later retry after a worker query failure", async () => {
  const options = fixture("exports.createQualityControlRepository = () => { throw Error('Private details'); };");
  const read = createQualityProcessingOutcomesReader(options);
  await expect(read()).rejects.toThrow("Quality processing outcomes reader failed");
  writeFileSync(options.repositoryModule, "exports.createQualityControlRepository = () => ({listProcessingOutcomes: () => []});");
  expect(await read()).toEqual([]);
  expect(options.readSync).not.toHaveBeenCalled();
});

it("terminates a stalled reader at its deadline without a synchronous fallback", async () => {
  const options = fixture("exports.createQualityControlRepository = () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000); };");
  const read = createQualityProcessingOutcomesReader({ ...options, timeoutMs: 100 });
  await expect(read()).rejects.toThrow("timed out");
  expect(options.readSync).not.toHaveBeenCalled();
});
