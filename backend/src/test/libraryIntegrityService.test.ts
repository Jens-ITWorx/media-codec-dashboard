import { afterEach, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import type { LibraryIntegrityResult } from "../services/libraryIntegrityReader";
import { createLibraryIntegrityService } from "../services/libraryIntegrityService";

const clean: LibraryIntegrityResult = {
  status: "clean", reason: "ok", observedBytes: 12, bytesRead: 12, firstZeroOffset: null, longestZeroRun: 0,
};
const unreadable: LibraryIntegrityResult = {
  status: "unreadable", reason: "read-error", observedBytes: null, bytesRead: 0, firstZeroOffset: null, longestZeroRun: 0,
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

function fixture(read: Parameters<typeof createLibraryIntegrityService>[1]) {
  const db = createDatabaseConnection(":memory:");
  runMigrations(db);
  const service = createLibraryIntegrityService(db, read);
  cleanup.push(async () => { await service.shutdown(); db.close(); });
  let identity = 0;
  function add(path: string, source = "sonarr", size: number | null = 12) {
    identity++;
    db.prepare(`INSERT INTO media_items(source, media_type, title, codec_normalized, status, path,
      size_bytes, external_media_id, updated_at) VALUES (?, ?, ?, 'av1', 'av1', ?, ?, ?, ?)`)
      .run(source, source === "sonarr" ? "episode" : "movie", `Titel ${identity}`, path, size,
        String(identity), new Date(Date.UTC(2026, 0, identity)).toISOString());
  }
  return { db, service, add };
}

it("snapshots every file once across media types, records unreadables, pages issues and refreshes the next round", async () => {
  const read = vi.fn<Parameters<typeof createLibraryIntegrityService>[1]>(
    async ({ sourcePath }) => sourcePath === "/tv/B.mkv" ? clean : unreadable,
  );
  const { service, db, add } = fixture(read);
  expect(service.getStatus().scan).toBeNull();
  add("/tv/B.mkv");
  add("/tv/B.mkv", "sonarr", 24);
  add("/tv/b.mkv", "sonarr", null);
  add("/movies/A.mkv", "radarr", 0);
  const first = service.start().scan!;
  expect(service.start().scan?.id).toBe(first.id);
  db.prepare("DELETE FROM media_items WHERE source = 'radarr'").run();
  add("/movies/new.mkv", "radarr");
  await vi.waitFor(() => expect(service.getStatus().scan).toMatchObject({ checked: 3, total: 3, issues: 2, status: "completed" }));
  expect(read.mock.calls.map(([item]) => [item.sourcePath, item.expectedBytes])).toEqual([
    ["/movies/A.mkv", 0], ["/tv/B.mkv", 24], ["/tv/b.mkv", null],
  ]);
  expect(service.getStatus(1, 0).items).toEqual([expect.objectContaining({ path: "/movies/A.mkv", status: "unreadable", actualBytes: null })]);
  expect(service.getStatus(1, 1).items).toEqual([expect.objectContaining({ path: "/tv/b.mkv", reason: "read-error", expectedBytes: null })]);
  expect(service.getStatus(1, 2).items).toEqual([]);
  expect(service.start().scan?.id).not.toBe(first.id);
  await vi.waitFor(() => expect(service.getStatus().scan?.status).toBe("completed"));
  expect(service.getStatus().items.map(i => i.path)).toEqual(["/movies/new.mkv", "/tv/b.mkv"]);
});

it("discards a late result after pause, even after immediate resume, and never overlaps readers", async () => {
  const finish: Array<(result: LibraryIntegrityResult) => void> = [];
  const read = vi.fn<Parameters<typeof createLibraryIntegrityService>[1]>(() => new Promise(resolve => finish.push(resolve)));
  const { service, add } = fixture(read);
  add("/tv/A");
  service.start();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  read.mock.calls[0][2](6);
  expect(service.getStatus().currentFile).toMatchObject({ path: "/tv/A", expectedBytes: 12, bytesRead: 6 });
  const id = service.pause().scan?.id;
  expect(service.getStatus().currentFile).toBeNull();
  expect(read.mock.calls[0][1].aborted).toBe(true);
  expect(service.start().scan?.id).toBe(id);
  expect(read).toHaveBeenCalledTimes(1);
  finish.shift()!(unreadable);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(service.getStatus().scan).toMatchObject({ checked: 0, issues: 0 });
  finish.shift()!(clean);
  await vi.waitFor(() => expect(service.getStatus().scan).toMatchObject({ status: "completed", checked: 1, issues: 0 }));
});

it("reopens an interrupted scan paused and resumes from the first unrecorded file", async () => {
  const read = vi.fn<Parameters<typeof createLibraryIntegrityService>[1]>(async ({ sourcePath }, signal) => {
    if (sourcePath === "/tv/A") return unreadable;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  });
  const { service, db, add } = fixture(read);
  add("/tv/A");
  add("/tv/B");
  const id = service.start().scan?.id;
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await service.shutdown();
  // Simulate the durable state after process loss before graceful shutdown.
  db.prepare("UPDATE library_integrity_scans SET status = 'running' WHERE id = ?").run(id);
  const nextRead = vi.fn<Parameters<typeof createLibraryIntegrityService>[1]>(async () => clean);
  const resumed = createLibraryIntegrityService(db, nextRead);
  cleanup.push(() => resumed.shutdown());
  expect(resumed.getStatus().scan).toMatchObject({ id, status: "paused", checked: 1, issues: 1 });
  expect(nextRead).not.toHaveBeenCalled();
  resumed.start();
  await vi.waitFor(() => expect(resumed.getStatus().scan).toMatchObject({ id, status: "completed", checked: 2, issues: 1 }));
  expect(nextRead.mock.calls.map(([item]) => item.sourcePath)).toEqual(["/tv/B"]);
});

it("completes an empty inventory without dispatching a read", () => {
  const read = vi.fn<Parameters<typeof createLibraryIntegrityService>[1]>();
  const { service } = fixture(read);
  expect(service.start().scan).toMatchObject({ status: "completed", total: 0, checked: 0, issues: 0 });
  expect(read).not.toHaveBeenCalled();
});

it("snapshots recent imports by path, preserving inventory metadata and the scope through pause", async () => {
  const read = vi.fn<Parameters<typeof createLibraryIntegrityService>[1]>(async () => clean);
  const { db, service, add } = fixture(read);
  for (const path of ["/tv/recent", "/tv/recent", "/tv/old", "/tv/unknown", "/tv/future"]) add(path);
  const now = Date.now();
  const cutoff = new Date(now - 7 * 86_400_000);
  db.prepare("UPDATE media_items SET last_imported_at = ? WHERE external_media_id = ?").run(new Date(now - 86_400_000).toISOString(), "1");
  db.prepare("UPDATE media_items SET last_imported_at = ? WHERE path = '/tv/old'").run(new Date(now - 8 * 86_400_000).toISOString());
  db.prepare("UPDATE media_items SET last_imported_at = ? WHERE path = '/tv/future'").run(new Date(now + 86_400_000).toISOString());
  const started = service.start("recent").scan!;
  expect(Date.parse(started.importedSince!)).toBeGreaterThanOrEqual(cutoff.getTime());
  expect(started.total).toBe(1);
  service.pause();
  expect(service.start().scan).toMatchObject({ id: started.id, importedSince: started.importedSince });
  await vi.waitFor(() => expect(service.getStatus().scan).toMatchObject({ status: "completed", checked: 1 }));
  expect(read.mock.calls.map(([item]) => [item.sourcePath, (item as { title?: string }).title])).toEqual([["/tv/recent", "Titel 2"]]);
  expect(service.start().scan).toMatchObject({ importedSince: null, total: 4 });
});
