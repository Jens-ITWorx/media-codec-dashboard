import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createTdarrClient, FAILURE_CLASSIFIER_VERSION, redactSecrets } from "../integrations/tdarrClient";
import type { TdarrClient } from "../integrations/tdarrClient";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createTdarrQueueService } from "../services/tdarrQueueService";

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

describe("Tdarr failure cause", () => {
  it("redacts credentials that plugin logs can echo", () => {
    expect(redactSecrets("Notify failed: http://sonarr:8989/api/v3/command?apikey=abc123def&x=1")).toBe("Notify failed: http://sonarr:8989/api/v3/command?apikey=[verborgen]&x=1");
    expect(redactSecrets('headers {"X-Api-Key": "s3cr3t"} sent')).toBe('headers {"X-Api-Key": "[verborgen]"} sent');
    expect(redactSecrets("Authorization: Bearer abc.def")).toBe("Authorization: Bearer [verborgen]");
    expect(redactSecrets("ffmpeg exited with code 1")).toBe("ffmpeg exited with code 1");
  });

  it("finds the newest failed job for exactly this file after the handoff and classifies its report", async () => {
    const path = "/mnt/media/Series/Lisa/Lisa - S01E11.mkv";
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v2/client/jobs")) {
        expect(JSON.parse(String(init?.body)).data.filters).toEqual([{ id: "file", value: path }]);
        return jsonResponse({ totalCount: 4, array: [
          { _id: "old-error", start: Date.parse("2026-10-17T10:00:00Z"), file: path, status: "Transcode error" },
          { _id: "success", start: Date.parse("2026-10-18T22:41:00Z"), file: path, status: "Transcode success" },
          { _id: "new-error", start: Date.parse("2026-10-18T22:42:00Z"), file: path, status: "Transcode error" },
          { _id: "other-file", start: Date.parse("2026-10-18T22:50:00Z"), file: `${path}.bak`, status: "Transcode error" },
        ] });
      }
      if (url.endsWith("/api/v2/job-reports/new-error")) {
        return jsonResponse({ jobReportExists: true, text: "2026 x:Node[n]:Worker[w]:Error: ffmpeg NVENC failed: out of memory apikey=zzz" });
      }
      throw new Error(`unexpected ${url}`);
    });
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });
    const cause = await client.getFailureCause!(path, "2026-10-18T22:40:09Z");
    expect(cause).toMatchObject({ jobId: "new-error", reasonCode: "encoder", summary: expect.stringContaining("encoder") });
    expect(cause?.technicalDetail).not.toContain("zzz");
    const reportDown = vi.fn<typeof fetch>(async (input, init) => String(input).endsWith("/api/v2/client/jobs") ? fetchImpl(input, init) : new Response("bad gateway", { status: 502 }));
    await expect(createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl: reportDown })
      .getFailureCause!(path, "2026-10-18T22:40:09Z")).rejects.toThrow(/not readable/);
    expect(await createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl: vi.fn<typeof fetch>(async () => jsonResponse({ totalCount: 0, array: [] })) })
      .getFailureCause!(path, "2026-10-18T22:40:09Z")).toBeNull();
  });

  it("enriches pending failed handoffs a few at a time and exposes the cause in the read model", async () => {
    const db = createDatabaseConnection(":memory:"); cleanup.push(() => db.close()); runMigrations(db);
    const media = createMediaRepository(db); const operations = createOperationsRepository(db);
    media.upsertMany([1, 2, 3].map((key) => ({ externalMediaId: String(key), source: "sonarr" as const, mediaType: "episode" as const, title: `Item ${key}`, secondaryTitle: null,
      path: `/Series/${key}.mkv`, sizeBytes: 1000, codecRaw: "h264", codecNormalized: "h264" as const, status: "non-av1" as const,
      qualityProfile: null, resolution: "1080p", lastImportedAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" })));
    const ids = media.listAll().map((item) => item.id);
    ids.forEach((mediaId, index) => {
      db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key) VALUES (?,?,'[]','submitted','2026-10-18T00:00:00Z','2026-10-18T00:00:00Z',?)`).run(`b${index}`, `h${index}`, `k${index}`);
      db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,terminal_outcome,tdarr_status,submitted_at)
        VALUES (?,?,?,?,?,'tv','TV',?,?,'Transcode error',?)`).run(`b${index}`, mediaId, `tdarr:b${index}:${mediaId}`, `/Series/${index}.mkv`, `/mnt/media/Series/${index}.mkv`,
        index === 2 ? "completed" : "failed", index === 2 ? "completed" : "failed", `2026-10-18T0${index}:00:00Z`);
    });
    const getFailureCause = vi.fn<NonNullable<TdarrClient["getFailureCause"]>>()
      .mockResolvedValueOnce({ jobId: "j1", reasonCode: "encoder", summary: "De encoder of mediaverwerking is technisch mislukt.", technicalDetail: "ffmpeg failed", action: "Controleer de GPU-worker.", startedAt: "2026-10-18T01:00:00Z" })
      .mockRejectedValueOnce(new Error("Tdarr unreachable"));
    const service = createTdarrQueueService({ client: { getFailureCause } as unknown as TdarrClient, operationsRepository: operations,
      qualityControlRepository: createQualityControlRepository(db), now: () => "2026-10-22T12:00:00Z" });

    expect(await service.enrichFailureCauses!(5)).toEqual({ checked: 1, found: 1 });
    expect(getFailureCause).toHaveBeenCalledTimes(2); // completed row is never looked up
    const rows = new Map(operations.listTdarrQueueItems().map((row) => [row.tdarrPath, row]));
    expect(rows.get("/mnt/media/Series/1.mkv")).toMatchObject({ status: "failed", terminalOutcome: "failed", tdarrStatus: "Transcode error",
      failureCause: { reasonCode: "encoder", jobId: "j1", detail: "ffmpeg failed" } });
    expect(rows.get("/mnt/media/Series/0.mkv")?.failureCause).toBeNull(); // lookup failed: retried later
    expect(operations.listFailureCausePending(5, FAILURE_CLASSIFIER_VERSION).map((row) => row.tdarrPath)).toEqual(["/mnt/media/Series/0.mkv"]);

    // A cause stored by an older classifier is re-checked after the unchecked rows.
    operations.recordFailureCause(rows.get("/mnt/media/Series/1.mkv")!.id, { reasonCode: "encoder", summary: "oud", detail: null, action: null, jobId: "j0" }, "2026-10-22T11:00:00Z", 1);
    expect(operations.listFailureCausePending(5, FAILURE_CLASSIFIER_VERSION).map((row) => row.tdarrPath)).toEqual(["/mnt/media/Series/0.mkv", "/mnt/media/Series/1.mkv"]);
    expect(operations.listFailureCausePending(5, 1).map((row) => row.tdarrPath)).toEqual(["/mnt/media/Series/0.mkv"]);

    // The classifier of 14 November changed what counts as source damage: causes stored by version 4 are re-checked.
    operations.recordFailureCause(rows.get("/mnt/media/Series/1.mkv")!.id, { reasonCode: "source-damaged", summary: "oud", detail: "[out#0/matroska @ 0x1] Invalid data", action: "Vervang", jobId: "j4" }, "2026-10-22T11:30:00Z", 4);
    expect(operations.listFailureCausePending(5, FAILURE_CLASSIFIER_VERSION).map((row) => row.tdarrPath)).toContain("/mnt/media/Series/1.mkv");

    // A re-check that no longer finds a Tdarr report keeps the stored cause; it only records the new check.
    getFailureCause.mockResolvedValue(null);
    await service.enrichFailureCauses!(5);
    const rechecked = operations.listTdarrQueueItems().find((row) => row.tdarrPath === "/mnt/media/Series/1.mkv");
    expect(rechecked?.failureCause).toMatchObject({ reasonCode: "source-damaged", jobId: "j4" });
    expect(operations.listFailureCausePending(5, FAILURE_CLASSIFIER_VERSION).map((row) => row.tdarrPath)).not.toContain("/mnt/media/Series/1.mkv");
  });
});
