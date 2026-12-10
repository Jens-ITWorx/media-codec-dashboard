import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createConversionLedgerRepository, type LedgerPage } from "../repositories/conversionLedgerRepository";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

type Codec = "av1" | "h264" | "h265";

function fixture(files: Array<{ title: string; codec: Codec; sizeBytes?: number; path?: string; secondaryTitle?: string | null }>) {
  const database = createDatabaseConnection(":memory:");
  runMigrations(database);
  createMediaRepository(database).upsertMany(files.map((file, index) => ({
    source: "radarr" as const, instanceId: "default", mediaType: "movie" as const, title: file.title,
    secondaryTitle: file.secondaryTitle ?? null, codecRaw: file.codec.toUpperCase(), codecNormalized: file.codec,
    status: file.codec === "av1" ? ("av1" as const) : ("non-av1" as const), resolution: "1080p",
    sizeBytes: file.sizeBytes ?? 1_000 * (index + 1), path: file.path ?? `/movies/${file.title}.mkv`, qualityProfile: "HD-1080p",
    externalMediaId: `movie-${index}`, updatedAt: "2026-08-30T08:00:00.000Z", lastImportedAt: "2026-08-30T08:00:00.000Z",
  })));
  const quality = createQualityControlRepository(database);
  const ledger = createConversionLedgerRepository(database);
  cleanup.push(() => database.close());
  return { database, quality, ledger };
}

const rowFor = (page: LedgerPage, title: string) => page.items.find((item) => item.title === title)!;

describe("conversion ledger", () => {
  it("orders completion instants across timezone representations", () => {
    const { quality, ledger } = fixture([{ title: "Earlier", codec: "h264", sizeBytes: 1000 }, { title: "Later", codec: "h264", sizeBytes: 1000 }]);
    for (const [title, time] of [["Earlier", "2026-08-30T13:00:00+02:00"], ["Later", "2026-08-30T12:00:00Z"]]) {
      quality.recordTranscodeResult({ externalRunId: title, sourcePath: `/movies/${title}.mkv`, state: "failed", sourceSizeBytes: 1000, sourceImportedAt: "2026-08-30T08:00:00.000Z", completedAt: time });
    }
    expect(ledger.list({ limit: 50, offset: 0, sort: "completed", direction: "desc" }).items.map(row => row.title)).toEqual(["Later", "Earlier"]);
  });
  it("sorts realized savings without treating retained files or unverified candidates as savings", () => {
    const { quality, ledger } = fixture([
      { title: "Small saving", codec: "av1", sizeBytes: 1000 },
      { title: "Large saving", codec: "av1", sizeBytes: 1000 },
      { title: "Native", codec: "av1", sizeBytes: 1000 },
      { title: "Retained", codec: "h265", sizeBytes: 9000 },
    ]);
    ["Small saving", "Large saving"].forEach((title, index) => quality.recordTranscodeResult({
      externalRunId: `saving-${index}`, sourcePath: `/movies/${title}.mkv`, state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: index === 0 ? 4000 : 8000, outputSizeBytes: 1000,
      completedAt: "2026-08-30T09:00:00.000Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    }));
    quality.recordTranscodeResult({ externalRunId: "saving-retained", sourcePath: "/movies/Retained.mkv", state: "failed", sourceCodec: "h265", sourceSizeBytes: 9000, sourceImportedAt: "2026-08-30T08:00:00.000Z", preservationReason: "quality-size-tradeoff", completedAt: "2026-08-30T09:00:00.000Z" });
    expect(ledger.list({ limit: 50, offset: 0, sort: "saving", direction: "desc" }).items.map((item) => item.title)).toEqual(["Large saving", "Small saving", "Native", "Retained"]);
    expect(ledger.list({ limit: 50, offset: 0, sort: "saving", direction: "asc" }).items.map((item) => item.title)).toEqual(["Small saving", "Large saving", "Native", "Retained"]);
    expect(ledger.list({ limit: 1, offset: 0, sort: "saving-percent", direction: "desc" }).items[0].title).toBe("Large saving");
    expect(ledger.list({ limit: 1, offset: 0, sort: "saving-percent", direction: "asc" }).items[0].title).toBe("Small saving");
  });
  it("sorts the entire selection before paging with stable ties and undated files last", () => {
    const { quality, ledger } = fixture([
      { title: "Z older", codec: "h264", sizeBytes: 1000 },
      { title: "A newer", codec: "h264", sizeBytes: 3000 },
      { title: "B newer", codec: "h264", sizeBytes: 3000 },
      { title: "Undated", codec: "h264", sizeBytes: 2000 },
    ]);
    ["Z older", "A newer", "B newer"].forEach((title, index) => quality.recordTranscodeResult({
      externalRunId: `sort-${index}`, sourcePath: `/movies/${title}.mkv`, state: "failed",
      sourceCodec: "h264", sourceSizeBytes: index === 0 ? 1000 : 3000,
      sourceImportedAt: "2026-08-30T08:00:00.000Z", preservationReason: "quality-size-tradeoff",
      completedAt: index === 0 ? "2026-08-30T09:00:00.000Z" : "2026-08-30T10:00:00.000Z",
    }));
    const titles = (sort: "completed" | "size" | "title", direction: "asc" | "desc") =>
      [0, 2].flatMap((offset) => ledger.list({ limit: 2, offset, sort, direction }).items.map((item) => item.title));
    expect(titles("completed", "desc")).toEqual(["A newer", "B newer", "Z older", "Undated"]);
    expect(titles("completed", "asc")).toEqual(["Z older", "A newer", "B newer", "Undated"]);
    expect(titles("size", "desc")).toEqual(["A newer", "B newer", "Undated", "Z older"]);
    expect(titles("title", "desc")).toEqual(["Z older", "Undated", "B newer", "A newer"]);
  });
  it("totals realized savings only from current, physically unique, fully verified AV1 conversions", () => {
    const { database, quality, ledger } = fixture([
      { title: "Verified", codec: "av1", sizeBytes: 1_000, path: "/movies/Verified.mkv" },
      { title: "Quality failed", codec: "av1", sizeBytes: 2_000 },
      { title: "Incomplete evidence", codec: "av1", sizeBytes: 1_500 },
      { title: "Replacement generation", codec: "av1", sizeBytes: 1_200 },
      { title: "Native AV1", codec: "av1", sizeBytes: 900 },
      { title: "Retained", codec: "h265", sizeBytes: 3_000 },
    ]);
    database.prepare(`
      INSERT INTO media_items (source, instance_id, media_type, title, secondary_title, codec_raw, codec_normalized, status, resolution, size_bytes, path, quality_profile, external_media_id, updated_at, last_imported_at)
      VALUES ('sonarr', 'default', 'episode', 'Verified alias', 'S01E01', 'AV1', 'av1', 'av1', '1080p', 1000, '/movies/Verified.mkv', 'HD-1080p', 'verified-alias', '2026-08-30T08:00:00.000Z', '2026-08-30T08:00:00.000Z')
    `).run();
    const completed = (
      externalRunId: string,
      sourcePath: string,
      sourceSizeBytes: number,
      outputSizeBytes: number,
      passed: boolean,
      includeComparison = true,
    ) => quality.recordTranscodeResult({
      externalRunId, sourcePath, state: "completed", sourceCodec: "h264", outputCodec: "av1",
      sourceSizeBytes, outputSizeBytes, completedAt: "2026-08-30T09:00:00.000Z",
      comparisons: includeComparison
        ? [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: passed ? 97 : 90, threshold: 95, passed }]
        : [],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });
    completed("verified", "/movies/Verified.mkv", 4_000, 1_000, true);
    completed("quality-failed", "/movies/Quality failed.mkv", 5_000, 2_000, false);
    completed("incomplete", "/movies/Incomplete evidence.mkv", 4_500, 1_500, true, false);
    completed("stale", "/movies/Replacement generation.mkv", 4_000, 1_000, true);
    quality.recordTranscodeResult({
      externalRunId: "retained", sourcePath: "/movies/Retained.mkv", state: "failed",
      sourceCodec: "h265", sourceSizeBytes: 3_000, sourceImportedAt: "2026-08-30T08:00:00.000Z",
      preservationReason: "quality-size-tradeoff", completedAt: "2026-08-30T09:00:00.000Z",
    });

    expect(ledger.summary()).toEqual({
      verifiedConversions: 1,
      sourceBytes: 4_000,
      outputBytes: 1_000,
      savedBytes: 3_000,
      savingPercent: 75,
    });
  });

  it("separates a file that was always AV1 from one this platform converted", () => {
    const { quality, ledger } = fixture([{ title: "Native", codec: "av1" }, { title: "Converted", codec: "av1", sizeBytes: 1_000 }]);
    quality.recordTranscodeResult({
      externalRunId: "run-converted", sourcePath: "/movies/Converted.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 4_000, outputSizeBytes: 1_000,
      completedAt: "2026-08-30T09:00:00.000Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 96, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });

    const page = ledger.list({ limit: 50, offset: 0 });

    expect(rowFor(page, "Native")).toMatchObject({ origin: "native-av1", sourceCodec: null, outputCodec: null });
    expect(rowFor(page, "Converted")).toMatchObject({ origin: "converted", sourceCodec: "h264", outputCodec: "av1", savingPercent: 75 });
  });

  it("explains a file that was analysed and deliberately kept", () => {
    const { quality, ledger } = fixture([{ title: "Kept", codec: "h265" }]);
    quality.recordTranscodeResult({
      externalRunId: "run-kept", sourcePath: "/movies/Kept.mkv", state: "failed",
      sourceCodec: "h265", sourceSizeBytes: 1_000, sourceImportedAt: "2026-08-30T08:00:00.000Z", preservationReason: "quality-size-tradeoff",
      preservationDetail: "AV1 leverde geen winst op", completedAt: "2026-08-30T09:00:00.000Z",
    });

    const row = rowFor(ledger.list({ limit: 50, offset: 0 }), "Kept");

    expect(row).toMatchObject({ origin: "not-converted", outcome: "retained", sourceCodec: "h265" });
    expect(row.reason).toContain("AV1 leverde geen winst op");
  });

  it("explains a file whose conversion failed", () => {
    const { quality, ledger } = fixture([{ title: "Broken", codec: "h264" }]);
    quality.recordTranscodeResult({
      externalRunId: "run-broken", sourcePath: "/movies/Broken.mkv", state: "failed",
      sourceCodec: "h264", sourceSizeBytes: 1_000, sourceImportedAt: "2026-08-30T08:00:00.000Z", failureCode: "encoder-crash", failureStage: "transcode",
      failureDetail: "ffmpeg stopte onverwacht", completedAt: "2026-08-30T09:00:00.000Z",
    });

    const row = rowFor(ledger.list({ limit: 50, offset: 0 }), "Broken");

    expect(row).toMatchObject({ origin: "not-converted", outcome: "failed", sourceCodec: "h264" });
    expect(row.reason).toContain("encoder-crash");
  });

  it("says plainly when a file was never assessed", () => {
    const { ledger } = fixture([{ title: "Unknown", codec: "h264" }]);

    expect(rowFor(ledger.list({ limit: 50, offset: 0 }), "Unknown")).toMatchObject({
      origin: "not-converted", outcome: "not-submitted", sourceCodec: null,
    });
  });

  it("pages and filters without reading the whole library", () => {
    const { ledger } = fixture([
      { title: "A", codec: "h264" }, { title: "B", codec: "h265" }, { title: "C", codec: "av1" },
    ]);

    const firstPage = ledger.list({ limit: 2, offset: 0 });
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.page).toMatchObject({ total: 3, returned: 2, hasMore: true });

    const onlyAv1 = ledger.list({ limit: 50, offset: 0, origin: "native-av1" });
    expect(onlyAv1.items.map((item) => item.title)).toEqual(["C"]);

    const searched = ledger.list({ limit: 50, offset: 0, search: "B" });
    expect(searched.items.map((item) => item.title)).toEqual(["B"]);
  });

  it("identifies the file, not just the series it belongs to", () => {
    const { database, ledger } = fixture([]);
    database.prepare(`
      INSERT INTO media_items (source, instance_id, media_type, title, secondary_title, codec_raw, codec_normalized, status, resolution, size_bytes, path, quality_profile, external_media_id, updated_at, last_imported_at)
      VALUES ('sonarr', 'default', 'episode', 'Serie', 'S03E05', 'H265', 'h265', 'non-av1', '1080p', 1000, '/tv/Serie/S03E05.mkv', 'HD-1080p', 'ep-1', '2026-08-30T08:00:00.000Z', '2026-08-30T08:00:00.000Z')
    `).run();

    const [item] = ledger.list({ limit: 10, offset: 0 }).items;

    expect(item).toMatchObject({ title: "Serie", secondaryTitle: "S03E05" });
  });

  it("carries the file's poster so history rows show the same artwork as the library", () => {
    const { database, ledger } = fixture([{ title: "Poster film", codec: "h264" }]);
    database.prepare("UPDATE media_items SET poster_url = ? WHERE title = ?").run("https://image.example/poster.jpg", "Poster film");

    expect(ledger.list({ limit: 10, offset: 0 }).items[0]).toMatchObject({ title: "Poster film", posterUrl: "https://image.example/poster.jpg" });
  });

  it("never attributes a completed run to a replacement generation on the same path", () => {
    const { quality, ledger } = fixture([{ title: "Replacement", codec: "av1", sizeBytes: 1_500 }]);
    quality.recordTranscodeResult({
      externalRunId: "old-run", sourcePath: "/movies/Replacement.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 4_000, outputSizeBytes: 1_000,
      completedAt: "2026-08-29T09:00:00.000Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 98, threshold: 95, passed: true }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });

    expect(rowFor(ledger.list({ limit: 50, offset: 0 }), "Replacement")).toMatchObject({
      origin: "native-av1", outcome: "not-submitted", sourceCodec: null,
    });
  });

  it("does not call an encode converted when its definitive quality gate failed", () => {
    const { quality, ledger } = fixture([{ title: "Rejected", codec: "av1", sizeBytes: 1_000 }]);
    quality.recordTranscodeResult({
      externalRunId: "rejected-run", sourcePath: "/movies/Rejected.mkv", state: "completed",
      sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 4_000, outputSizeBytes: 1_000,
      completedAt: "2026-08-30T09:00:00.000Z",
      comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 90, threshold: 95, passed: false }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
    });

    expect(rowFor(ledger.list({ limit: 50, offset: 0 }), "Rejected")).toMatchObject({
      origin: "not-converted", outcome: "failed", sourceCodec: "h264",
    });
  });

  it("filters by the source codec instead of the current codec", () => {
    const { quality, ledger } = fixture([
      { title: "From H264", codec: "av1", sizeBytes: 1_000 },
      { title: "From H265", codec: "av1", sizeBytes: 2_000 },
    ]);
    for (const [title, sourceCodec, outputSizeBytes] of [["From H264", "h264", 1_000], ["From H265", "h265", 2_000]] as const) {
      quality.recordTranscodeResult({
        externalRunId: `run-${sourceCodec}`, sourcePath: `/movies/${title}.mkv`, state: "completed",
        sourceCodec, outputCodec: "av1", sourceSizeBytes: 4_000, outputSizeBytes,
        completedAt: "2026-08-30T09:00:00.000Z",
        comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "1", meanScore: 97, threshold: 95, passed: true }],
        validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true },
      });
    }

    expect(ledger.list({ limit: 50, offset: 0, sourceCodec: "h264" }).items.map((item) => item.title)).toEqual(["From H264"]);
  });

  it("returns one row per physical multi-episode file in episode order", () => {
    const { database, ledger } = fixture([]);
    const insert = database.prepare(`
      INSERT INTO media_items (source, instance_id, media_type, title, secondary_title, codec_raw, codec_normalized, status, resolution, size_bytes, path, quality_profile, external_media_id, updated_at, last_imported_at)
      VALUES ('sonarr', 'default', 'episode', 'Serie', @secondaryTitle, 'H265', 'h265', 'non-av1', '1080p', 1000, '/tv/Serie/Multi.mkv', 'HD-1080p', @externalId, '2026-08-30T08:00:00.000Z', '2026-08-30T08:00:00.000Z')
    `);
    insert.run({ secondaryTitle: "S03E06", externalId: "ep-6" });
    insert.run({ secondaryTitle: "S03E05", externalId: "ep-5" });

    const page = ledger.list({ limit: 10, offset: 0 });
    expect(page.page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ title: "Serie", secondaryTitle: "S03E05 · S03E06" });
  });
});
