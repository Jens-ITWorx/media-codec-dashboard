import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";
import { createReleaseEstimateService } from "../services/releaseEstimateService";
import type { QualityAuditItem } from "../services/qualityReportStore";

const open: DatabaseConnection[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); });

function database(): DatabaseConnection {
  const db = createDatabaseConnection(":memory:");
  open.push(db);
  runMigrations(db);
  db.prepare(`INSERT OR IGNORE INTO source_instances (source, instance_id, label, configured, created_at, updated_at)
    VALUES ('sonarr', '4k', 'Sonarr 4K', 1, '2026-01-01', '2026-01-01')`).run();
  return db;
}

function record(overrides: Partial<MediaRecordInput>): MediaRecordInput {
  return {
    source: "radarr", mediaType: "movie", title: "Example Movie", secondaryTitle: "2019", codecRaw: "h264",
    codecNormalized: "h264", status: "non-av1", resolution: "1080p", sizeBytes: 8_000_000_000,
    path: "/Films/Example Movie (2019)/Example Movie (2019).mkv", qualityProfile: null, externalMediaId: "1",
    updatedAt: "2026-01-01T00:00:00Z", lastImportedAt: null, ...overrides,
  };
}

function episode(code: string, id: string, overrides: Partial<MediaRecordInput> = {}): MediaRecordInput {
  return record({
    source: "sonarr", mediaType: "episode", title: "Example Show", secondaryTitle: code, externalMediaId: id,
    seriesExternalId: "77", path: `/Series/Example Show (2016)/Season 3/Example Show - ${code}.mkv`, sizeBytes: 1_000_000_000, ...overrides,
  });
}

function idOf(db: DatabaseConnection, externalId: string, instance = "default"): number {
  return (db.prepare("SELECT id FROM media_items WHERE external_media_id = ? AND instance_id = ?").get(externalId, instance) as { id: number }).id;
}

function auditItem(mediaId: number, overrides: Partial<QualityAuditItem> = {}): QualityAuditItem {
  return {
    library: { mediaId, posterUrl: null, sourceUpgrade: null }, codec: "hevc", width: 1920, height: 1080, fps: 23.976,
    hdrType: "SDR", videoBitrateBps: 6_000_000, sizeBytes: 5_000_000_000, durationSeconds: 6000, sourceTier: "WEB-DL",
    ...overrides,
  } as QualityAuditItem;
}

describe("release estimate service", () => {
  it("matches a movie on title and year and uses the audit facts", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({})]);
    const id = idOf(db, "1");
    const service = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items: [auditItem(id, { hdrType: "HDR10" })] }) } });
    const result = service.estimate({ releaseName: "Example.Movie.2019.2160p.UHD.BluRay.x265-GRP", nfo: "HDR10 | Yes\nDV | Yes" });
    expect(result.match).toEqual({ status: "matched", candidates: [{ key: `media:${id}`, label: expect.stringContaining("Example Movie 2019") }], selected: `media:${id}`, note: null });
    expect(result.library).toMatchObject({ codec: "hevc", resolutionClass: 1080, hdr: ["HDR10"], hdrKnown: true, videoBitrateBps: 6_000_000, sourceTier: "WEB-DL", sizeBytes: 5_000_000_000, durationSeconds: 6000, episodes: null });
    expect(result.verdict?.kind).toBe("promising");
  });

  it("finds the audit entry by its mapped path, as the live report has no media id", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({})]);
    const item = { ...auditItem(0, { hdrType: "HDR10" }), library: undefined, path: "/MEDIA/Films/Example Movie (2019)/Example Movie (2019).mkv" } as QualityAuditItem;
    const service = createReleaseEstimateService({
      db, qualityReport: { readSnapshot: () => ({ items: [item] }) }, mapAuditPath: (path) => path.replace(/^\/MEDIA/, ""),
    });
    const result = service.estimate({ releaseName: "Example.Movie.2019.2160p.UHD.BluRay.x265-GRP", nfo: "" });
    expect(result.library).toMatchObject({ hdr: ["HDR10"], hdrKnown: true, videoBitrateBps: 6_000_000, sourceTier: "WEB-DL" });
  });

  it("falls back to media_items when the audit has no entry", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({ resolution: "2160p", codecNormalized: "h265" })]);
    const result = createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Movie.2019.1080p.WEB-DL.x264-GRP", nfo: "" });
    expect(result.library).toMatchObject({ codec: "h265", resolutionClass: 2160, hdrKnown: false, sizeBytes: 8_000_000_000, videoBitrateBps: null });
    expect(result.verdict?.kind).toBe("not-better");
  });

  it("asks which version when an episode is in two instances, then uses the chosen one", () => {
    const db = database();
    createMediaRepository(db).upsertMany([episode("S03E05", "5"), episode("S03E05", "5", { instanceId: "4k", resolution: "2160p" })]);
    const service = createReleaseEstimateService({ db });
    const first = service.estimate({ releaseName: "Example Show 2016 S03E05 1080p BluRay x264-GRP", nfo: "" });
    expect(first.match.status).toBe("ambiguous");
    expect(first.match.candidates).toHaveLength(2);
    expect(first.library).toBeNull();
    expect(first.verdict).toBeNull();
    const chosen = first.match.candidates.find((candidate) => candidate.label.includes("Sonarr 4K"))!.key;
    const second = service.estimate({ releaseName: "Example Show 2016 S03E05 1080p BluRay x264-GRP", nfo: "", target: chosen });
    expect(second.match).toMatchObject({ status: "matched", selected: chosen });
    expect(second.library?.resolutionClass).toBe(2160);
  });

  it("compares a season pack with the whole season", () => {
    const db = database();
    createMediaRepository(db).upsertMany([episode("S03E01", "1"), episode("S03E02", "2"), episode("S03E03", "3"), episode("S04E01", "4")]);
    const ids = ["1", "2", "3"].map((id) => idOf(db, id));
    const items = ids.map((id) => auditItem(id, { videoBitrateBps: 3_000_000, durationSeconds: 2400, sizeBytes: 1_000_000_000, hdrType: "SDR" }));
    const result = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items }) } })
      .estimate({ releaseName: "Example.Show.S03.1080p.BluRay.x264-GRP", nfo: "" });
    expect(result.match.status).toBe("matched");
    expect(result.match.selected).toMatch(/^season:default:77:3$/);
    expect(result.library).toMatchObject({ episodes: 3, sizeBytes: 3_000_000_000, durationSeconds: 7200, videoBitrateBps: 3_000_000, hdr: [], hdrKnown: true });
  });

  it("reports a name it cannot read and a title that is not in the library", () => {
    const service = createReleaseEstimateService({ db: database() });
    expect(service.estimate({ releaseName: "random-file", nfo: "" }).match.status).toBe("unparsed");
    const missing = service.estimate({ releaseName: "Other.Movie.2001.1080p.BluRay.x264-GRP", nfo: "" });
    expect(missing.match).toEqual({ status: "not-found", candidates: [], selected: null, note: null });
    expect(missing.verdict).toBeNull();
  });

  describe("v2", () => {
    it("accepts a year off by one when nothing matches exactly, and says so", () => {
      const db = database();
      createMediaRepository(db).upsertMany([record({ secondaryTitle: "2018" })]);
      const result = createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Movie.2019.2160p.WEB-DL.x265-GRP", nfo: "" });
      expect(result.match).toMatchObject({ status: "matched", note: "Jaartal wijkt één jaar af (2019 in de release, 2018 in je bibliotheek)" });
    });

    it("prefers the exact year over a neighbouring one", () => {
      const db = database();
      createMediaRepository(db).upsertMany([record({}), record({ secondaryTitle: "2020", externalMediaId: "2" })]);
      const result = createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Movie.2019.2160p.WEB-DL.x265-GRP", nfo: "" });
      expect(result.match).toMatchObject({ status: "matched", note: null });
      expect(result.match.candidates).toHaveLength(1);
    });

    it("explains that absolute episode numbers cannot be matched", () => {
      const db = database();
      createMediaRepository(db).upsertMany([episode("S03E01", "31")]);
      const result = createReleaseEstimateService({ db }).estimate({ releaseName: "[Group] Example Show - 162 [1080p]", nfo: "" });
      expect(result.match).toMatchObject({ status: "not-found", note: "Doorlopend afleveringsnummer (162): je bibliotheek telt per seizoen. Kies zelf de aflevering en zoek op SxxEyy." });
    });

    it("explains that a batch of episodes cannot be matched as one", () => {
      const db = database();
      createMediaRepository(db).upsertMany([episode("S03E01", "31")]);
      const result = createReleaseEstimateService({ db }).estimate({ releaseName: "[Group] Example Show - 01 ~ 12 [1080p]", nfo: "" });
      expect(result.match).toMatchObject({ status: "not-found", note: "Batch van afleveringen 1 t/m 12: je bibliotheek telt per seizoen. Kies zelf één aflevering en zoek op SxxEyy." });
    });

    it("carries Dolby Vision only, frame rate and edition of your version", () => {
      const db = database();
      createMediaRepository(db).upsertMany([record({ path: "/Films/Example Movie (2019)/Example Movie (2019) {edition-Extended}.mkv" })]);
      const item = auditItem(idOf(db, "1"), { hdrType: "Dolby Vision", fps: 25, playbackCompatibility: { status: "dolby-vision-only" } as QualityAuditItem["playbackCompatibility"] });
      const result = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items: [item] }) } })
        .estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" });
      expect(result.library).toMatchObject({ hdr: ["DV"], dvOnly: true, fps: 25, edition: "Extended" });
    });
  });
});

describe("v2 review findings: library edition", () => {
  it("reads a movie's edition only after its year or from Radarr's edition tag, never for episodes", () => {
    const db = database();
    createMediaRepository(db).upsertMany([
      record({ title: "Uncut Gems", path: "/Films/Uncut Gems (2019)/Uncut Gems (2019) [Bluray-1080p].mkv" }),
      episode("S02E05", "52", { path: "/Series/Example Show (2016)/Season 2/Example Show - S02E05 - The Final Cut.mkv" }),
    ]);
    const service = createReleaseEstimateService({ db });
    expect(service.estimate({ releaseName: "Uncut.Gems.2019.2160p.WEB-DL.x265-GRP", nfo: "" }).library?.edition).toBeNull();
    expect(service.estimate({ releaseName: "Example.Show.S02E05.2160p.WEB-DL.x265-GRP", nfo: "" }).library?.edition).toBeNull();
  });
});

describe("release estimate service v3", () => {
  const movie = (path: string) => record({ path });
  const atmosPath = "/Films/Example Movie (2019)/Example Movie (2019) - Bluray-1080p x264 TrueHD Atmos 7.1.mkv";

  function estimateWith(item: Partial<QualityAuditItem>, path = atmosPath, decorated?: Partial<QualityAuditItem>) {
    const db = database();
    createMediaRepository(db).upsertMany([movie(path)]);
    const raw = auditItem(idOf(db, "1"), { id: "audit-1", ...item } as Partial<QualityAuditItem>);
    const service = createReleaseEstimateService({
      db, qualityReport: {
        readSnapshot: () => ({ items: [raw] }),
        findById: (id) => (id === "audit-1" && decorated ? { ...raw, ...decorated } as QualityAuditItem : null),
      },
    });
    return service.estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library;
  }

  it("reads the audio of your version from the audit and the file name", () => {
    expect(estimateWith({ audioCodecs: "ac3, truehd", maxAudioChannels: 8 })?.audio).toEqual({ codecs: ["TrueHD", "AC3"], channels: 8, atmos: true });
    expect(estimateWith({ audioCodecs: "dts", maxAudioChannels: 6 }, "/Films/Example Movie (2019)/Example Movie (2019) - Bluray-1080p DTS-HD MA 5.1.mkv")?.audio)
      .toEqual({ codecs: ["DTS-HD MA"], channels: 6, atmos: false });
    expect(estimateWith({ audioCodecs: "eac3", maxAudioChannels: 6 }, "/Films/Example Movie (2019)/Example Movie (2019).mkv")?.audio)
      .toEqual({ codecs: ["E-AC3"], channels: 6, atmos: null });
  });

  it("knows no audio of a file the audit has not seen", () => {
    const db = database();
    createMediaRepository(db).upsertMany([movie(atmosPath)]);
    expect(createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library)
      .toMatchObject({ audio: null, audit: null, preserved: null });
  });

  it("takes the audit priority, its first reason and the platform's source advice", () => {
    expect(estimateWith({}, atmosPath, {
      priorityLabel: "ZEER HOOG", sourceDisposition: { code: "accepted" } as QualityAuditItem["sourceDisposition"],
      reasons: "Reeds gecomprimeerde encode met krappe bitrate (generatieverlies mogelijk; inhoudsafhankelijk); Lagere brontier volgens bestandsnaam: HDTV",
    })?.audit).toEqual({ priority: "ZEER HOOG", reason: "Reeds gecomprimeerde encode met krappe bitrate (generatieverlies mogelijk; inhoudsafhankelijk)", replace: null });
    expect(estimateWith({}, atmosPath, {
      priorityLabel: "MIDDEL", reasons: "x",
      sourceDisposition: { code: "replace-required", reasonLabel: "Niet compatibel: Dolby Vision zonder HDR10-fallback" } as QualityAuditItem["sourceDisposition"],
    })?.audit).toEqual({ priority: "MIDDEL", reason: "Niet compatibel: Dolby Vision zonder HDR10-fallback", replace: "required" });
    expect(estimateWith({}, atmosPath, {
      priorityLabel: "GEEN", reasons: "Geen duidelijke technische waarschuwingen", sourceDisposition: { code: "accepted" } as QualityAuditItem["sourceDisposition"],
    })?.audit).toEqual({ priority: "GEEN", reason: null, replace: null });
  });

  it("knows an original the platform kept instead of converting", () => {
    expect(estimateWith({}, atmosPath, { priorityLabel: "GEEN", reasons: "", preservationReason: "quality-size-tradeoff" })?.preserved)
      .toEqual({ code: "quality-size-tradeoff", label: "Kwaliteits- of ruimtebesparingsgrens niet haalbaar" });
    expect(estimateWith({ priorityLabel: "GEEN", reasons: "" }, atmosPath)?.preserved).toBeNull();
  });

  it("sums a season up: the audit when most episodes agree", () => {
    const db = database();
    createMediaRepository(db).upsertMany([episode("S03E01", "31"), episode("S03E02", "32"), episode("S03E03", "33")]);
    const items = ["31", "32", "33"].map((external, index) => auditItem(idOf(db, external), {
      id: `audit-${index}`, audioCodecs: "eac3", maxAudioChannels: 6, priorityLabel: index < 2 ? "ZEER HOOG" : "GEEN", reasons: "x",
      sourceDisposition: { code: "accepted" } as QualityAuditItem["sourceDisposition"], preservationReason: index < 2 ? "quality-size-tradeoff" : null,
    } as Partial<QualityAuditItem>));
    const service = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items }), findById: (id) => items.find((item) => item.id === id) ?? null } });
    const library = service.estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library;
    expect(library).toMatchObject({
      audio: { codecs: ["E-AC3"], channels: 6, atmos: null },
      audit: { priority: "ZEER HOOG", reason: "2 van 3 afleveringen", replace: null },
      preserved: { code: "quality-size-tradeoff", label: "Kwaliteits- of ruimtebesparingsgrens niet haalbaar, 2 van 3 afleveringen" },
    });
  });
});

describe("release estimate service v3 review findings", () => {
  function libraryFor(path: string, item: Partial<QualityAuditItem>) {
    const db = database();
    createMediaRepository(db).upsertMany([record({ title: "Magnum Opus", path })]);
    const raw = auditItem(idOf(db, "1"), item);
    return createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items: [raw] }) } })
      .estimate({ releaseName: "Magnum.Opus.2019.1080p.BluRay.x264-GRP", nfo: "" }).library;
  }

  it("reads audio from the quality part of your file name, never from the title", () => {
    expect(libraryFor("/Films/Magnum Opus (2019)/Magnum Opus (2019).mkv", { audioCodecs: "eac3", maxAudioChannels: 6 })?.audio).toEqual({ codecs: ["E-AC3"], channels: 6, atmos: null });
    expect(libraryFor("/Films/Magnum Opus (2019)/Magnum Opus (2019) - WEBDL-1080p EAC3 Atmos 5.1.mkv", { audioCodecs: "eac3", maxAudioChannels: 6 })?.audio)
      .toEqual({ codecs: ["E-AC3"], channels: 6, atmos: true });
  });

  it("calls a season weak or fine only from most of its episodes", () => {
    const db = database();
    const codes = ["S03E01", "S03E02", "S03E03", "S03E04"];
    createMediaRepository(db).upsertMany(codes.map((code, index) => episode(code, `3${index}`)));
    const season = (priorities: Array<string | null>, replace: Array<string | null> = []) => {
      const items = priorities.flatMap((priority, index) => priority === null ? [] : [auditItem(idOf(db, `3${index}`), {
        priorityLabel: priority, reasons: "x", sourceDisposition: { code: replace[index] ?? "accepted" } as QualityAuditItem["sourceDisposition"],
      } as Partial<QualityAuditItem>)]);
      return createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items }) } })
        .estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library?.audit;
    };
    expect(season(["HOOG", "MIDDEL", "LAAG", "LAAG"])).toEqual({ priority: "LAAG", reason: null, replace: null });
    expect(season(["GEEN", null, null, null])).toBeNull();
    expect(season(["HOOG", "HOOG", "MIDDEL", "MIDDEL"], ["replace-required", null, null, null])).toEqual({ priority: "HOOG", reason: "2 van 4 afleveringen", replace: null });
    expect(season(["HOOG", "HOOG", "GEEN", "GEEN"], ["replace-required", "replace-required", null, null]))
      .toEqual({ priority: "HOOG", reason: "2 van 4 afleveringen", replace: "required" });
  });
});

describe("release estimate service: what your file really is", () => {
  function run(db: DatabaseConnection, id: string, mediaId: number, values: { encoder?: string | null; output?: number; source?: number; sourceCodec?: string | null; state?: string; preserved?: string | null; completedAt?: string }) {
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, encoder, source_size_bytes, output_size_bytes, completed_at,
      created_at, updated_at, source_codec, output_codec, preservation_reason) VALUES (?, ?, '/Films/x.mkv', ?, ?, ?, ?, ?, '2026-12-01', '2026-12-01', ?, 'av1', ?)`)
      .run(id, mediaId, values.state ?? "completed", values.encoder ?? null, values.source ?? 14_200_000_000, values.output ?? 4_000_000_000,
        values.completedAt ?? "2026-12-01T00:00:00Z", values.sourceCodec === undefined ? "h264" : values.sourceCodec, values.preserved ?? null);
  }
  function score(db: DatabaseConnection, id: string, metric: string, value: number) {
    db.prepare(`INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
      VALUES (?, ?, 'm', '1', ?, 95, 1, '2026-12-01')`).run(id, metric, value);
  }
  function libraryOf(setup: (db: DatabaseConnection, id: number) => void, size = 4_000_000_000) {
    const db = database();
    createMediaRepository(db).upsertMany([record({ codecNormalized: "av1", sizeBytes: size })]);
    const id = idOf(db, "1");
    setup(db, id);
    return createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library;
  }

  it("knows your file is a GPU transcode of its source, with the measured VMAF", () => {
    expect(libraryOf((db, id) => {
      run(db, "queue", id, { encoder: null });
      run(db, "flow", id, { encoder: "av1_nvenc" });
      score(db, "flow", "vmaf", 96.13);
    })?.transcode).toEqual({ encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "VMAF", score: 96.13, passed: true }, share: null, sourceWeight: null });
  });

  it("says a CPU encode or an unknown encoder as it is", () => {
    expect(libraryOf((db, id) => { run(db, "svt", id, { encoder: "libsvtav1" }); score(db, "svt", "xpsnr", 43.2); })?.transcode)
      .toEqual({ encoder: "libsvtav1", gpu: false, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: { name: "XPSNR", score: 43.2, passed: true }, share: null, sourceWeight: null });
    expect(libraryOf((db, id) => run(db, "old", id, { encoder: null }))?.transcode)
      .toEqual({ encoder: null, gpu: null, sourceCodec: "h264", sourceSizeBytes: 14_200_000_000, metric: null, share: null, sourceWeight: null });
  });

  it("ignores a conversion whose output is no longer the file on disk, a kept original and a failed run", () => {
    expect(libraryOf((db, id) => run(db, "replaced", id, { encoder: "av1_nvenc", output: 3_000_000_000 }))?.transcode).toBeNull();
    expect(libraryOf((db, id) => run(db, "kept", id, { encoder: "av1_nvenc", preserved: "quality-size-tradeoff" }))?.transcode).toBeNull();
    expect(libraryOf((db, id) => run(db, "failed", id, { encoder: "av1_nvenc", state: "failed" }))?.transcode).toBeNull();
  });

  it("finds the conversion when the audit still describes the file before it", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({ codecNormalized: "av1", sizeBytes: 4_000_000_000 })]);
    const id = idOf(db, "1");
    run(db, "flow", id, { encoder: "av1_nvenc" });
    const stale = auditItem(id, { codec: "h264", sizeBytes: 14_200_000_000, sourceTier: "REMUX" });
    const library = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items: [stale] }) } })
      .estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library;
    expect(library?.transcode?.encoder).toBe("av1_nvenc");
  });

  it("takes metric and score from the same comparison", () => {
    expect(libraryOf((db, id) => {
      run(db, "flow", id, { encoder: "av1_nvenc" });
      score(db, "flow", "xpsnr", 43.2);
      score(db, "flow", "vmaf", 96.1);
    })?.transcode?.metric).toEqual({ name: "VMAF", score: 96.1, passed: true });
  });

  it("does not weigh a season as GPU-encoded when the GPU episodes are not most of it or not its codec", () => {
    const db = database();
    createMediaRepository(db).upsertMany(["S03E01", "S03E02", "S03E03", "S03E04"].map((code, index) => episode(code, `4${index}`, { codecNormalized: index < 2 ? "h264" : "av1" })));
    run(db, "c", idOf(db, "42"), { encoder: "av1_nvenc", output: 1_000_000_000 });
    run(db, "d", idOf(db, "43"), { encoder: "av1_nvenc", output: 1_000_000_000 });
    const library = createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library;
    expect(library?.transcode).toMatchObject({ gpu: null, share: "2 van 4 afleveringen" });
  });

  it("calls a season GPU transcoded when most episodes are", () => {
    const db = database();
    createMediaRepository(db).upsertMany(["S03E01", "S03E02", "S03E03"].map((code, index) => episode(code, `3${index}`, { codecNormalized: "av1" })));
    run(db, "a", idOf(db, "30"), { encoder: "av1_nvenc", output: 1_000_000_000 });
    run(db, "b", idOf(db, "31"), { encoder: "av1_nvenc", output: 1_000_000_000, sourceCodec: "hevc" });
    const library = createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library;
    expect(library?.transcode).toEqual({ encoder: "av1_nvenc", gpu: true, sourceCodec: "h264", sourceSizeBytes: null, metric: null, share: "2 van 3 afleveringen", sourceWeight: null });
  });
});

describe("release estimate service: AV1 health, season weights and season source", () => {
  function run(db: DatabaseConnection, id: string, mediaId: number, output: number, source: number) {
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, encoder, source_size_bytes, output_size_bytes, completed_at,
      created_at, updated_at, source_codec, output_codec) VALUES (?, ?, '/x.mkv', 'completed', 'av1_nvenc', ?, ?, '2026-12-01', '2026-12-01', '2026-12-01', 'h264', 'av1')`)
      .run(id, mediaId, source, output);
  }
  const health = (status: string) => ({ status, reasons: [] }) as unknown as QualityAuditItem["av1Health"];

  it("reads probable loss and a check from the audit of an AV1 file", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({ codecNormalized: "av1" })]);
    const id = idOf(db, "1");
    const of = (item: Partial<QualityAuditItem>) => createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items: [auditItem(id, item)] }) } })
      .estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library?.av1Health;
    expect(of({ codec: "av1", av1Health: health("probable-loss"), reasons: "Extreem lage codec-genormaliseerde bitrate (0.019 bpp/f); Reeds gecomprimeerde encode" }))
      .toEqual({ status: "probable-loss", reason: "Extreem lage codec-genormaliseerde bitrate (0.019 bpp/f)", share: null });
    expect(of({ codec: "av1", av1Health: health("inspect"), reasons: "Lage codec-genormaliseerde bitrate (0.037 bpp/f)" })?.status).toBe("inspect");
    expect(of({ codec: "av1", av1Health: health("no-anomalies"), reasons: "" })).toBeNull();
    expect(of({ codec: "hevc", av1Health: health("not-av1"), reasons: "" })).toBeNull();
  });

  it("weighs a season per episode: codec and GPU encoder of each", () => {
    const db = database();
    createMediaRepository(db).upsertMany(["S03E01", "S03E02", "S03E03", "S03E04"].map((code, index) => episode(code, `5${index}`)));
    const ids = ["50", "51", "52", "53"].map((external) => idOf(db, external));
    run(db, "c", ids[2], 1_000_000_000, 3_000_000_000);
    run(db, "d", ids[3], 1_000_000_000, 3_000_000_000);
    const items = ids.map((id, index) => auditItem(id, { codec: index < 2 ? "h264" : "av1", videoBitrateBps: index < 2 ? 8_000_000 : 4_000_000, sizeBytes: 1_000_000_000,
      name: `Example Show - S03E0${index + 1}.mkv`, path: `/Series/Example Show (2016)/Season 3/Example Show - S03E0${index + 1}.mkv` }));
    const library = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items }) } })
      .estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library;
    expect(library?.efficiency?.gpu).toBe(true);
    // (8 + 8 + 4·1.8·0.71 + 4·1.8·0.71) / 24
    expect(library?.efficiency?.video).toBeCloseTo((16 + 8 * 1.8 * 0.71) / 24, 4);
    expect(library?.efficiency?.total).toBeCloseTo((2 + 2 * 1.8 * 0.71) / 4, 4);
  });

  it("adds up the sources of a season whose episodes were all converted", () => {
    const db = database();
    createMediaRepository(db).upsertMany(["S03E01", "S03E02"].map((code, index) => episode(code, `6${index}`, { codecNormalized: "av1" })));
    run(db, "e", idOf(db, "60"), 1_000_000_000, 3_000_000_000);
    run(db, "f", idOf(db, "61"), 1_000_000_000, 2_500_000_000);
    const items = ["60", "61"].map((external) => auditItem(idOf(db, external), { codec: "av1", sizeBytes: 1_000_000_000, durationSeconds: 2400 }));
    const library = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items }) } })
      .estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library;
    expect(library?.transcode).toMatchObject({ gpu: true, sourceSizeBytes: 5_500_000_000, share: "2 van 2 afleveringen" });
  });
});

describe("release estimate service: review findings on ceiling and AV1 health", () => {
  function run(db: DatabaseConnection, id: string, mediaId: number, output: number, source: number, sourceCodec = "h264") {
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, encoder, source_size_bytes, output_size_bytes, completed_at,
      created_at, updated_at, source_codec, output_codec) VALUES (?, ?, '/x.mkv', 'completed', 'av1_nvenc', ?, ?, '2026-12-01', '2026-12-01', '2026-12-01', ?, 'av1')`)
      .run(id, mediaId, source, output, sourceCodec);
  }

  it("names the AV1 health's own reason, not the audit's first", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({ codecNormalized: "av1" })]);
    const item = auditItem(idOf(db, "1"), { codec: "av1", reasons: "Lagere brontier volgens bestandsnaam: WEBRip; Sterke blocking-indicatie",
      av1Health: { status: "probable-loss", reasons: ["Sterke blocking-indicatie in steekproeven (1.962)"] } as unknown as QualityAuditItem["av1Health"] });
    expect(createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items: [item] }) } })
      .estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library?.av1Health?.reason).toBe("Sterke blocking-indicatie in steekproeven (1.962)");
  });

  it("reads whether the measurement of your conversion passed", () => {
    const db = database();
    createMediaRepository(db).upsertMany([record({ codecNormalized: "av1", sizeBytes: 1_000_000_000 })]);
    run(db, "g", idOf(db, "1"), 1_000_000_000, 3_000_000_000);
    db.prepare(`INSERT INTO quality_comparisons (external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at)
      VALUES ('g', 'vmaf', 'm', '1', 88, 95, 0, '2026-12-01')`).run();
    expect(createReleaseEstimateService({ db }).estimate({ releaseName: "Example.Movie.2019.1080p.BluRay.x264-GRP", nfo: "" }).library?.transcode?.metric)
      .toEqual({ name: "VMAF", score: 88, passed: false });
  });

  it("weighs a season's sources per episode and only over timed episodes", () => {
    const db = database();
    createMediaRepository(db).upsertMany(["S03E01", "S03E02", "S03E03", "S03E04"].map((code, index) => episode(code, `7${index}`, { codecNormalized: "av1" })));
    ["70", "71", "72", "73"].forEach((external, index) => run(db, `s${index}`, idOf(db, external), 1_000_000_000, index < 2 ? 1_500_000_000 : 3_000_000_000, index < 2 ? "hevc" : "h264"));
    const items = ["70", "71", "72", "73"].map((external, index) => auditItem(idOf(db, external), { codec: "av1", sizeBytes: 1_000_000_000,
      videoBitrateBps: index === 0 ? 0 : 3_000_000, durationSeconds: 2400 }) as QualityAuditItem);
    const library = createReleaseEstimateService({ db, qualityReport: { readSnapshot: () => ({ items }) } })
      .estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" }).library;
    expect(library?.transcode?.sourceSizeBytes).toBe(9_000_000_000);
    expect(library?.transcode?.sourceWeight).toBeCloseTo(10.5 / 9, 4);
    // One episode without a bitrate: the others still weigh.
    expect(library?.efficiency?.video).toBeCloseTo(1.8 * 0.71, 4);
  });
});

describe("release estimate service: a file with several episodes", () => {
  const pair = "/Series/Example Show (2016)/Season 3/Example Show - S03E01-E02.mkv";
  const season = (db: DatabaseConnection, items?: QualityAuditItem[]) => createReleaseEstimateService({ db, qualityReport: items ? { readSnapshot: () => ({ items }) } : undefined })
    .estimate({ releaseName: "Example.Show.S03.1080p.WEB-DL.x264-GRP", nfo: "" });
  function seeded(overrides: Partial<MediaRecordInput> = {}) {
    const db = database();
    createMediaRepository(db).upsertMany([
      episode("S03E01", "81", { path: pair, sizeBytes: 2_000_000_000, ...overrides }), episode("S03E02", "82", { path: pair, sizeBytes: 2_000_000_000, ...overrides }),
      episode("S03E03", "83", overrides),
    ]);
    return db;
  }
  function run(db: DatabaseConnection, id: string, externalId: string, output: number, source: number) {
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, encoder, source_size_bytes, output_size_bytes, completed_at,
      created_at, updated_at, source_codec, output_codec) VALUES (?, ?, '/x.mkv', 'completed', 'av1_nvenc', ?, ?, '2026-12-01', '2026-12-01', '2026-12-01', 'h264', 'av1')`)
      .run(id, idOf(db, externalId), source, output);
  }

  it("counts its size, runtime and bitrate once and its episodes both", () => {
    const db = seeded();
    const byPath = (path: string, item: Partial<QualityAuditItem>) => ({ ...auditItem(0, item), library: undefined, path }) as QualityAuditItem;
    const result = season(db, [
      byPath(pair, { videoBitrateBps: 3_000_000, sizeBytes: 2_000_000_000, durationSeconds: 4800, codec: "hevc" }),
      byPath("/Series/Example Show (2016)/Season 3/Example Show - S03E03.mkv", { videoBitrateBps: 6_000_000, sizeBytes: 1_000_000_000, durationSeconds: 1200, codec: "h264" }),
    ]);
    expect(result.match.candidates[0]!.label).toContain("3 afleveringen");
    expect(result.library).toMatchObject({ episodes: 3, sizeBytes: 3_000_000_000, durationSeconds: 6000, totalBitrateBps: 4_000_000, videoBitrateBps: 4_500_000 });
    expect(result.library?.efficiency?.video).toBeCloseTo((3 * 1.5 + 6) / 9, 4);
    expect(result.library?.efficiency?.total).toBeCloseTo((2 * 1.5 + 1) / 3, 4);
  });

  it("counts its size once without an audit, whatever the case or slashes of the path", () => {
    const db = seeded();
    db.prepare("UPDATE media_items SET path = ? WHERE external_media_id = '82'").run(pair.toUpperCase().replaceAll("/", "\\"));
    expect(season(db).library).toMatchObject({ episodes: 3, sizeBytes: 3_000_000_000 });
  });

  it("gives both episodes the audit and the conversion of their file, and counts its source once", () => {
    const db = seeded({ codecNormalized: "av1" });
    run(db, "pair", "81", 2_000_000_000, 6_000_000_000);
    run(db, "single", "83", 1_000_000_000, 3_000_000_000);
    const audit = { codec: "av1", priorityLabel: "HOOG", reasons: "x", durationSeconds: 2400 } as Partial<QualityAuditItem>;
    const library = season(db, [
      auditItem(idOf(db, "81"), { ...audit, sizeBytes: 2_000_000_000 }), auditItem(idOf(db, "83"), { ...audit, sizeBytes: 1_000_000_000 }),
    ]).library;
    expect(library?.audit).toEqual({ priority: "HOOG", reason: "3 van 3 afleveringen", replace: null });
    expect(library?.transcode).toMatchObject({ gpu: true, share: "3 van 3 afleveringen", sourceSizeBytes: 9_000_000_000 });
  });
});
