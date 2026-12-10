import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function fixture() {
  const db = createDatabaseConnection(":memory:"); cleanup.push(() => db.close()); runMigrations(db);
  const operations = createOperationsRepository(db);
  const media = createMediaRepository(db);
  media.upsertMany([1, 2].map((key) => ({ externalMediaId: String(key), source: "sonarr" as const, mediaType: "episode" as const, title: `Item ${key}`, secondaryTitle: "S01E01",
    path: `/Series/${key}.mkv`, sizeBytes: 1000, codecRaw: "h264", codecNormalized: "h264" as const, status: "non-av1" as const,
    qualityProfile: null, resolution: "1080p", lastImportedAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" })));
  const mediaIds = new Map(media.listAll().map((item) => [Number(item.externalMediaId), item.id]));
  let batch = 0;
  function handoff(key: number, submittedAt: string, status: "failed" | "completed" | "queued", terminalOutcome: "failed" | "completed" | "retained" | null) {
    const mediaId = mediaIds.get(key)!;
    batch += 1;
    const batchId = `batch-${batch}`;
    db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
      VALUES (?,?,'[]','submitted',?,?,?)`).run(batchId, `hash-${batch}`, submittedAt, submittedAt, `key-${batch}`);
    db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,terminal_outcome,submitted_at,last_checked_at)
      VALUES (?,?,?,?,?,'tv','TV',?,?,?,?)`).run(batchId, mediaId, `tdarr:${batchId}:${mediaId}`, `/Series/${mediaId}.mkv`, `/mnt/media/Series/${mediaId}.mkv`, status, terminalOutcome, submittedAt, submittedAt);
    return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
  }
  return { db, operations, handoff };
}

describe("queue read model: later outcome of failed handoffs", () => {
  it("marks a failure resolved by a later completed or retained handoff of the same item", () => {
    const { operations, handoff } = fixture();
    const failed = handoff(1, "2026-10-18T10:00:00Z", "failed", "failed");
    const later = handoff(1, "2026-10-19T10:00:00Z", "completed", "completed");
    const failedRetained = handoff(2, "2026-10-18T10:00:00Z", "failed", "failed");
    const retained = handoff(2, "2026-10-19T10:00:00Z", "failed", "retained");
    const byId = new Map(operations.listTdarrQueueItems().map((item) => [item.id, item]));
    expect(byId.get(failed)?.laterOutcome).toEqual({ queueItemId: later, outcome: "completed", at: "2026-10-19T10:00:00Z" });
    expect(byId.get(failedRetained)?.laterOutcome).toEqual({ queueItemId: retained, outcome: "retained", at: "2026-10-19T10:00:00Z" });
    expect(byId.get(later)?.laterOutcome).toBeNull();
    expect(byId.get(failed)).toMatchObject({ status: "failed", terminalOutcome: "failed" });
  });

  it("resolves every earlier failure once a later handoff succeeds", () => {
    const { operations, handoff } = fixture();
    const first = handoff(1, "2026-10-17T10:00:00Z", "failed", "failed");
    const second = handoff(1, "2026-10-18T10:00:00Z", "failed", "failed");
    const success = handoff(1, "2026-10-19T10:00:00Z", "completed", "completed");
    const byId = new Map(operations.listTdarrQueueItems().map((item) => [item.id, item]));
    expect(byId.get(first)?.laterOutcome?.queueItemId).toBe(success);
    expect(byId.get(second)?.laterOutcome?.queueItemId).toBe(success);
  });

  it.each([
    ["an earlier success", (h: ReturnType<typeof fixture>["handoff"]) => { h(1, "2026-10-17T10:00:00Z", "completed", "completed"); }],
    ["a later failure", (h: ReturnType<typeof fixture>["handoff"]) => { h(1, "2026-10-19T10:00:00Z", "failed", "failed"); }],
    ["later work that is still active", (h: ReturnType<typeof fixture>["handoff"]) => { h(1, "2026-10-19T10:00:00Z", "queued", null); }],
    ["a later success of another item", (h: ReturnType<typeof fixture>["handoff"]) => { h(2, "2026-10-19T10:00:00Z", "completed", "completed"); }],
  ])("keeps the failure open with %s", (_name, arrange) => {
    const { operations, handoff } = fixture();
    const failed = handoff(1, "2026-10-18T10:00:00Z", "failed", "failed");
    arrange(handoff);
    expect(operations.listTdarrQueueItems().find((item) => item.id === failed)?.laterOutcome).toBeNull();
    expect(operations.findTdarrQueueItem(failed)?.laterOutcome).toBeNull();
  });

  it("does not change stored rows", () => {
    const { db, operations, handoff } = fixture();
    handoff(1, "2026-10-18T10:00:00Z", "failed", "failed");
    handoff(1, "2026-10-19T10:00:00Z", "completed", "completed");
    const before = db.prepare("SELECT * FROM tdarr_queue_items ORDER BY id").all();
    operations.listTdarrQueueItems();
    expect(db.prepare("SELECT * FROM tdarr_queue_items ORDER BY id").all()).toEqual(before);
  });
});
