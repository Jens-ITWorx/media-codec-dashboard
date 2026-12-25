import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { countSourceUpgrades } from "../domain/sourceUpgrades";
import { createConversionLedgerRepository } from "../repositories/conversionLedgerRepository";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createSourceUpgradeFollowupService } from "../services/sourceUpgradeFollowup";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const REQUESTED = "2026-12-01T08:00:00.000Z";
const LATER = "2026-12-02T08:00:00.000Z";
const BASELINE: MediaRecordInput = {
  source: "radarr", instanceId: "default", mediaType: "movie", title: "Film", secondaryTitle: null, codecRaw: "h264", codecNormalized: "h264",
  status: "non-av1", resolution: "1080p", sizeBytes: 1_000, path: "/films/Film/film.mp4", qualityProfile: null, externalMediaId: "7",
  updatedAt: "2026-11-01T00:00:00.000Z", lastImportedAt: "2026-11-01T00:00:00Z",
};

function harness(baseline: Partial<MediaRecordInput> = {}) {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  cleanup.push(() => database.close());
  const media = createMediaRepository(database);
  const operations = createOperationsRepository(database);
  media.upsertMany([{ ...BASELINE, ...baseline }]);
  const item = media.listAll()[0]!;
  const search = (requestedAt = REQUESTED) => operations.createSourceUpgradeRequest({
    mediaId: item.id, source: "radarr", instanceId: item.instanceId, externalMediaId: item.externalMediaId, title: item.title,
    baselinePath: item.path, baselineSizeBytes: item.sizeBytes, baselineImportedAt: item.lastImportedAt, requestedAt,
  });
  search();
  const followups = createSourceUpgradeFollowupService({
    operationsRepository: operations, mediaRepository: media,
    reportStore: { readSnapshot: () => null }, readCurrentFingerprint: async () => null,
  });
  return {
    database, operations, item, search,
    sync: (change: Partial<MediaRecordInput>) => media.upsertMany([{ ...BASELINE, ...baseline, ...change }]),
    transcoded: (run: { sourcePath?: string; sourceBytes?: number | null; outputBytes: number; outcome?: string | null }) => database.prepare(`INSERT INTO transcode_runs
        (external_run_id, media_id, source_path, output_path, state, terminal_outcome, source_size_bytes, output_size_bytes, created_at, updated_at, completed_at)
        VALUES ('tdarr-flow:1', ?, ?, '/films/Film/film.mkv', 'completed', ?, ?, ?, ?, ?, ?)`)
      .run(item.id, run.sourcePath ?? item.path, run.outcome ?? null, run.sourceBytes === undefined ? 1_000 : run.sourceBytes, run.outputBytes, LATER, LATER, LATER),
    /** What the stored request says after a reconciliation, and what the follow-up page says: always the same verdict. */
    async verdict() {
      const [before] = (await followups.list({ limit: 1, offset: 0 })).items;
      operations.reconcileSourceUpgradeRequests(LATER);
      const status = operations.listSourceUpgradeRequests()[0]!.status;
      expect(before!.followup.state).toBe(status === "detected" ? "new-source" : "following");
      return status;
    },
  };
}

describe("a new source after a search", () => {
  it.each([
    ["another size", { sizeBytes: 2_000 }],
    ["another size under another name", { sizeBytes: 2_000, path: "/films/Film/film remux.mkv" }],
    ["a later import of the same size", { lastImportedAt: "2026-12-02T07:00:00Z" }],
  ])("is recognised by %s", async (_name, change) => {
    const { sync, verdict } = harness();
    sync(change);
    expect(await verdict()).toBe("detected");
  });

  it.each([
    ["nothing", {}],
    ["a rename", { path: "/films/Film (2024)/Film (2024) WEBDL-1080p.mp4" }],
    ["the same moment, written differently", { lastImportedAt: "2026-11-01T01:00:00+01:00" }],
    ["a size that became unknown", { sizeBytes: null }],
    ["an import time that became unknown", { lastImportedAt: null }],
  ])("is not %s", async (_name, change) => {
    const { sync, verdict } = harness();
    sync(change);
    expect(await verdict()).toBe("searching");
  });

  it("goes by the path only while a size or an import time is missing", async () => {
    const { sync, verdict } = harness({ lastImportedAt: null });
    sync({ path: "/films/Film/other.mkv" });
    expect(await verdict()).toBe("detected");
  });

  it("is not the platform's own transcode of the same file", async () => {
    const inPlace = harness();
    inPlace.transcoded({ sourcePath: "/films/FILM/film.mp4", outputBytes: 400 });
    inPlace.sync({ sizeBytes: 400 });
    expect(await inPlace.verdict()).toBe("searching");

    // Another container: Radarr sees a new file and imports it again.
    const renamed = harness();
    renamed.transcoded({ outputBytes: 400 });
    renamed.sync({ sizeBytes: 400, path: "/films/Film/film.mkv", lastImportedAt: "2026-12-02T07:30:00Z" });
    expect(await renamed.verdict()).toBe("searching");
  });

  it("is a file the platform's transcode did not produce, or one made from another source", async () => {
    const other = harness();
    other.transcoded({ outputBytes: 400 });
    other.sync({ sizeBytes: 2_000 });
    expect(await other.verdict()).toBe("detected");

    const fromNewSource = harness();
    fromNewSource.transcoded({ sourceBytes: 5_000, outputBytes: 400 });
    fromNewSource.sync({ sizeBytes: 400, lastImportedAt: "2026-12-02T07:30:00Z" });
    expect(await fromNewSource.verdict()).toBe("detected");
  });
});

describe("a search without a result", () => {
  it("ends after the cooldown, says so, and leaves a running search alone", () => {
    const { database, operations, item, search } = harness();
    const request = () => operations.listSourceUpgradeRequests().at(-1)!;
    operations.reconcileSourceUpgradeRequests("2026-12-15T07:59:00.000Z");
    expect(request().status).toBe("searching");
    search("2026-12-10T08:00:00.000Z");
    operations.reconcileSourceUpgradeRequests("2026-12-15T08:01:00.000Z");
    expect(request()).toMatchObject({ status: "cancelled", detectedAt: null, detail: "Binnen 14 dagen is geen nieuwe bron gevonden; opnieuw zoeken kan." });
    expect(operations.listSourceUpgradeRequests()[0]!.status).toBe("searching");
    expect(createConversionLedgerRepository(database).timeline(item.id)!.events).toContainEqual(expect.objectContaining({
      at: "2026-12-15T08:01:00.000Z", title: "Geen nieuwe bron gevonden", detail: request().detail,
    }));
  });

  it("follows the configured cooldown, and prefers a new source that arrived in the meantime", async () => {
    const { operations, sync } = harness();
    operations.saveSourceAutopilotSettings({ enabled: false, minimumPriority: 60, maxSearchesPerRun: 1, maxSearchesPerDay: 1, cooldownDays: 1 }, REQUESTED);
    sync({ sizeBytes: 2_000 });
    operations.reconcileSourceUpgradeRequests("2026-12-20T00:00:00.000Z");
    expect(operations.listSourceUpgradeRequests()[0]!.status).toBe("detected");

    const other = harness();
    other.operations.saveSourceAutopilotSettings({ enabled: false, minimumPriority: 60, maxSearchesPerRun: 1, maxSearchesPerDay: 1, cooldownDays: 1 }, REQUESTED);
    other.operations.reconcileSourceUpgradeRequests("2026-12-02T08:01:00.000Z");
    expect(other.operations.listSourceUpgradeRequests()[0]).toMatchObject({ status: "cancelled", detail: "Binnen 1 dag is geen nieuwe bron gevonden; opnieuw zoeken kan." });
  });

  it("does not read as cancelled by someone in the follow-up", async () => {
    const { operations, database } = harness();
    operations.reconcileSourceUpgradeRequests("2026-12-20T00:00:00.000Z");
    const followups = createSourceUpgradeFollowupService({
      operationsRepository: operations, mediaRepository: createMediaRepository(database),
      reportStore: { readSnapshot: () => null }, readCurrentFingerprint: async () => null,
    });
    expect((await followups.list({ limit: 1, offset: 0 })).items[0]!.followup).toMatchObject({
      state: "blocked", label: "Geen nieuwe bron gevonden", reason: expect.stringContaining("opnieuw"),
    });
  });
});

describe("counts of source searches", () => {
  it("leaves out a failed call that a later search of the same title followed", () => {
    // Newest first, as the repository lists them.
    expect(countSourceUpgrades([
      { mediaId: 1, status: "searching" }, { mediaId: 2, status: "failed" }, { mediaId: 2, status: "failed" },
      { mediaId: 1, status: "failed" }, { mediaId: 1, status: "detected" },
    ])).toEqual({ searching: 1, failed: 1, detected: 1 });
  });
});
