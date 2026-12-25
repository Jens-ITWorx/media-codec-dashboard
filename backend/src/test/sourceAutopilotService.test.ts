import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createQualityReportStore } from "../services/qualityReportStore";
import { createSourceAutopilotService } from "../services/sourceAutopilotService";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "source-autopilot-"));
  const reportPath = join(directory, "quality.json");
  writeFileSync(reportPath, JSON.stringify([
    { audit_version: "1.2.0", path: "/movies/One/one.mkv", name: "One", size_bytes: 1_000, codec: "hevc", source_tier: "HDTV", source_confidence: "medium", quality_score: 30, redownload_priority: 85, priority_label: "ZEER HOOG", recommendation: "Zoek een betere bron" },
    { audit_version: "1.2.0", path: "/movies/Two/two.mkv", name: "Two", size_bytes: 2_000, codec: "h264", source_tier: "WEBRip", source_confidence: "medium", quality_score: 20, redownload_priority: 90, priority_label: "ZEER HOOG", recommendation: "Zoek een remux" },
    { audit_version: "1.2.0", path: "/movies/Existing/existing.mkv", name: "Existing", size_bytes: 900, codec: "av1", source_tier: "WEB-DL", source_confidence: "high", quality_score: 20, redownload_priority: 95, priority_label: "KRITIEK", recommendation: "Alleen vervangen met sterk bewijs" },
  ]));
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  const mediaRepository = createMediaRepository(database);
  mediaRepository.upsertMany([
    { source: "radarr", instanceId: "default", mediaType: "movie", title: "One", secondaryTitle: null, codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "1080p", sizeBytes: 1_000, path: "/movies/One/one.mkv", qualityProfile: "HDTV", externalMediaId: "1", updatedAt: "2026-08-26T08:00:00.000Z", lastImportedAt: "2026-08-26T08:00:00.000Z" },
    { source: "radarr", instanceId: "default", mediaType: "movie", title: "Two", secondaryTitle: null, codecRaw: "H264", codecNormalized: "h264", status: "non-av1", resolution: "1080p", sizeBytes: 2_000, path: "/movies/Two/two.mkv", qualityProfile: "WEBRip", externalMediaId: "2", updatedAt: "2026-08-26T08:00:00.000Z", lastImportedAt: "2026-08-26T08:00:00.000Z" },
    { source: "radarr", instanceId: "default", mediaType: "movie", title: "Existing", secondaryTitle: null, codecRaw: "AV1", codecNormalized: "av1", status: "av1", resolution: "1080p", sizeBytes: 900, path: "/movies/Existing/existing.mkv", qualityProfile: "WEB-DL", externalMediaId: "3", updatedAt: "2026-08-26T08:00:00.000Z", lastImportedAt: "2026-08-26T08:00:00.000Z" },
  ]);
  const reportStore = createQualityReportStore(reportPath);
  const qualityControlRepository = createQualityControlRepository(database);
  const snapshot = reportStore.readSnapshot()!;
  qualityControlRepository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
  const operationsRepository = createOperationsRepository(database);
  const searchSourceMedia = vi.fn(async () => ({ commandId: 42 }));
  const getMediaItems = vi.fn((selector?: { ids?: readonly number[] }) => selector?.ids
    ? mediaRepository.listByIds(selector.ids)
    : mediaRepository.listAll());
  const clock = { now: "2026-08-26T12:00:00.000Z" };
  const service = createSourceAutopilotService({
    operationsRepository,
    qualityControlRepository,
    reportStore,
    getMediaItems,
    searchSourceMedia,
    now: () => clock.now,
  });
  cleanup.push(() => database.close(), () => rmSync(directory, { recursive: true, force: true }));
  return { clock, getMediaItems, mediaRepository, operationsRepository, qualityControlRepository, reportStore, searchSourceMedia, service };
}

describe("source autopilot", () => {
  it("is disabled by default without building a corpus preview", async () => {
    const { reportStore, searchSourceMedia, service } = fixture();
    const readSnapshot = vi.spyOn(reportStore, "readSnapshot");
    expect(service.getState()).toMatchObject({ enabled: false, status: "disabled", candidateCount: 0, eligibleCount: 0, dailyUsed: 0 });
    await service.run();
    expect(searchSourceMedia).not.toHaveBeenCalled();
    expect(readSnapshot).not.toHaveBeenCalled();
  });

  it("enforces per-run, daily, collection and cooldown limits around real searches", async () => {
    const { operationsRepository, searchSourceMedia, service } = fixture();
    service.updateSettings({ enabled: true, minimumPriority: 80, maxSearchesPerRun: 1, maxSearchesPerDay: 2, cooldownDays: 14 });

    const first = await service.run();
    const second = await service.run();
    const third = await service.run();

    expect(first.lastSearched).toBe(1);
    expect(second.lastSearched).toBe(1);
    expect(third.lastSearched).toBe(0);
    expect(searchSourceMedia).toHaveBeenCalledTimes(2);
    expect(operationsRepository.listSourceUpgradeRequests()).toHaveLength(2);
    expect(third.dailyUsed).toBe(2);
  });

  it("searches a title again once its search ended without a new source", async () => {
    const { clock, operationsRepository, reportStore, searchSourceMedia, service } = fixture();
    service.updateSettings({ enabled: true, minimumPriority: 88, maxSearchesPerRun: 1, maxSearchesPerDay: 5, cooldownDays: 14 });
    await service.run();
    expect(searchSourceMedia).toHaveBeenCalledTimes(1);

    // The report is made anew every day; only the search stays without a result.
    const snapshot = reportStore.readSnapshot()!;
    vi.spyOn(reportStore, "readSnapshot").mockImplementation(() => ({ ...snapshot, generatedAt: clock.now }));
    clock.now = "2026-09-09T11:00:00.000Z";
    await service.run();
    expect(searchSourceMedia).toHaveBeenCalledTimes(1);
    clock.now = "2026-09-09T13:00:00.000Z";
    await service.run();
    expect(searchSourceMedia).toHaveBeenCalledTimes(2);
    expect(operationsRepository.listSourceUpgradeRequests().map((item) => item.status)).toEqual(["searching", "cancelled"]);
  });

  it("tries a failed Arr call again the next day instead of after the cooldown", async () => {
    const { clock, reportStore, searchSourceMedia, service } = fixture();
    const snapshot = reportStore.readSnapshot()!;
    vi.spyOn(reportStore, "readSnapshot").mockImplementation(() => ({ ...snapshot, generatedAt: clock.now }));
    service.updateSettings({ enabled: true, minimumPriority: 88, maxSearchesPerRun: 1, maxSearchesPerDay: 5, cooldownDays: 14 });
    searchSourceMedia.mockRejectedValueOnce(new Error("Radarr niet bereikbaar"));
    expect((await service.run()).lastSearched).toBe(0);
    clock.now = "2026-08-27T11:00:00.000Z";
    await service.run();
    expect(searchSourceMedia).toHaveBeenCalledTimes(1);
    clock.now = "2026-08-27T13:00:00.000Z";
    expect((await service.run()).lastSearched).toBe(1);
    // The search runs now, so the cooldown counts from here.
    clock.now = "2026-08-29T13:00:00.000Z";
    await service.run();
    expect(searchSourceMedia).toHaveBeenCalledTimes(2);
  });

  it("never reads the whole library while evaluating candidates", async () => {
    const { getMediaItems, service } = fixture();

    service.getState();
    service.updateSettings({ enabled: true, minimumPriority: 80, maxSearchesPerRun: 1, maxSearchesPerDay: 2, cooldownDays: 14 });
    await service.run();

    expect(getMediaItems).toHaveBeenCalled();
    expect(getMediaItems).not.toHaveBeenCalledWith();
    expect(getMediaItems).not.toHaveBeenCalledWith(undefined);
  });

  it("does not search from a stale file generation", async () => {
    const { mediaRepository, searchSourceMedia, service } = fixture();
    mediaRepository.upsertMany([{
      source: "radarr", instanceId: "default", mediaType: "movie", title: "One", secondaryTitle: null,
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "1080p", sizeBytes: 9_999,
      path: "/movies/One/one.mkv", qualityProfile: "HDTV", externalMediaId: "1",
      updatedAt: "2026-08-26T13:00:00.000Z", lastImportedAt: "2026-08-26T13:00:00.000Z",
    }]);
    service.updateSettings({ enabled: true, minimumPriority: 80, maxSearchesPerRun: 3, maxSearchesPerDay: 3, cooldownDays: 14 });

    await service.run();

    expect(searchSourceMedia).toHaveBeenCalledTimes(1);
    expect(searchSourceMedia).not.toHaveBeenCalledWith("radarr", "1", "default");
  });
});
