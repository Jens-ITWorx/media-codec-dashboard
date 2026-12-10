import type { DatabaseConnection } from "../db/connection";
import { createLibraryIntegrityRepository, type LibraryIntegrityScope } from "../repositories/libraryIntegrityRepository";
import type { LibraryIntegrityInput, LibraryIntegrityResult } from "./libraryIntegrityReader";

type Reader = (input: LibraryIntegrityInput, signal: AbortSignal, onProgress: (bytesRead: number) => void) => Promise<LibraryIntegrityResult>;
type CurrentFile = { path: string; title: string; expectedBytes: number | null; bytesRead: number };

export function createLibraryIntegrityService(db: DatabaseConnection, read: Reader) {
  const repository = createLibraryIntegrityRepository(db);
  // The dashboard has one owner process. Reads interrupted by a restart need
  // explicit operator resumption and start again at the first unfinished file.
  repository.pause();
  let controller: AbortController | undefined;
  let worker: Promise<void> | undefined;
  let closing = false;
  let currentFile: CurrentFile | null = null;

  function getStatus(limit = 25, offset = 0) {
    const scan = repository.current() ?? null;
    return { scan, currentFile, items: scan ? repository.issues(scan.id, limit, offset) : [], limit, offset };
  }

  async function run(scanId: number, signal: AbortSignal) {
    while (!signal.aborted) {
      const file = repository.next(scanId);
      if (!file) return;
      currentFile = { path: file.sourcePath, title: file.title, expectedBytes: file.expectedBytes, bytesRead: 0 };
      const result = await read(file, signal, (bytesRead) => {
        if (!signal.aborted && currentFile) currentFile.bytesRead = bytesRead;
      });
      currentFile = null;
      if (signal.aborted) return;
      repository.record(scanId, file.id, result);
      // Also yield for immediately rejected paths on an unavailable mount.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  function schedule() {
    if (closing || worker) return;
    const scan = repository.current();
    if (scan?.status !== "running") return;
    controller = new AbortController();
    const { signal } = controller;
    worker = Promise.resolve().then(() => run(scan.id, signal)).catch((error: unknown) => {
      if (signal.aborted) return;
      repository.pause();
      // Never log paths or raw filesystem messages.
      console.error("library.integrity.worker_failed", error instanceof Error ? error.name : "unknown");
    }).finally(() => {
      currentFile = null;
      worker = undefined;
      controller = undefined;
      // A resume may have arrived while the previous read was unwinding.
      schedule();
    });
  }

  function start(scope: LibraryIntegrityScope = "all") {
    if (closing) throw new Error("De bestandscontrole wordt afgesloten.");
    repository.activate(scope);
    schedule();
    return getStatus();
  }

  function pause() {
    repository.pause();
    controller?.abort();
    currentFile = null;
    return getStatus();
  }

  async function shutdown() {
    closing = true;
    repository.pause();
    controller?.abort();
    currentFile = null;
    await worker;
  }

  return { getStatus, start, pause, shutdown };
}
