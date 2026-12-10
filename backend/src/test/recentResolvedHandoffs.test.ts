import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

describe("recent resolved handoffs", () => {
  it("returns exactly the resolved rows of the same newest-first window as the full read model", () => {
    const db = createDatabaseConnection(":memory:"); cleanup.push(() => db.close()); runMigrations(db);
    const media = createMediaRepository(db); const operations = createOperationsRepository(db);
    media.upsertMany([{ externalMediaId: "1", source: "sonarr" as const, mediaType: "episode" as const, title: "Item", secondaryTitle: null,
      path: "/Series/a.mkv", sizeBytes: 1000, codecRaw: "h264", codecNormalized: "h264" as const, status: "non-av1" as const,
      qualityProfile: null, resolution: "1080p", lastImportedAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" }]);
    const mediaId = media.listAll()[0]!.id;
    const outcomes: Array<[string, string | null]> = [["completed", "completed"], ["failed", "retained"], ["failed", "failed"], ["queued", null], ["completed", "completed"]];
    // Twelve handoffs, two sharing a submitted_at so the id tie-break matters at the window edge.
    for (let index = 0; index < 12; index += 1) {
      const [status, terminal] = outcomes[index % outcomes.length]!;
      const submittedAt = `2026-10-18T${String(Math.min(index, 10)).padStart(2, "0")}:00:00Z`;
      db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key) VALUES (?,?,'[]','submitted',?,?,?)`).run(`b${index}`, `h${index}`, submittedAt, submittedAt, `k${index}`);
      db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,terminal_outcome,tdarr_status,submitted_at,last_checked_at)
        VALUES (?,?,?,?,?,'tv','TV',?,?,NULL,?,?)`).run(`b${index}`, mediaId, `run-${index}`, `/Series/${index}.mkv`, `/mnt/media/Series/${index}.mkv`, status, terminal, submittedAt, index % 3 === 0 ? null : submittedAt);
    }
    for (const limit of [1, 5, 11, 12, 500]) {
      const expected = operations.listTdarrQueueItems(limit)
        .filter((item) => item.terminalOutcome === "retained" || item.terminalOutcome === "completed")
        .map(({ sourcePath, tdarrPath, submittedAt, lastCheckedAt }) => ({ sourcePath, tdarrPath, submittedAt, lastCheckedAt }));
      expect(operations.listRecentResolvedHandoffs(limit)).toEqual(expected);
    }
  });
});
