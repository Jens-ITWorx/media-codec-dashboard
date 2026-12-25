import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../app";
import { createQualityReportStore } from "../services/qualityReportStore";

const temporaryDirectories: string[] = [];

function createFixture() {
  const directory = mkdtempSync(join(tmpdir(), "media-quality-report-"));
  temporaryDirectories.push(directory);
  const reportPath = join(directory, "library-quality-audit.json");
  writeFileSync(reportPath, JSON.stringify([
    {
      audit_version: "1.1.0",
      path: "/media/films/Low.mkv",
      name: "Low.mkv",
      size_bytes: 1_000,
      codec: "hevc",
      width: 1920,
      height: 1080,
      hdr_type: "SDR",
      quality_score: 55,
      redownload_priority: 72,
      priority_label: "HOOG",
      reasons: "Low normalized bitrate",
    },
    {
      audit_version: "1.1.0",
      path: "/media/films/Good.mkv",
      name: "Good.mkv",
      size_bytes: 2_000,
      codec: "av1",
      width: 3840,
      height: 2160,
      hdr_type: "HDR10",
      deep_analyzed: true,
      block_mean: 1.01,
      blur_mean: 6.2,
      av1_health_status: "no-anomalies",
      av1_health_risk: 5,
      av1_health_reasons: ["Geen opvallende afwijkingen in de steekproeven"],
      quality_score: 96,
      redownload_priority: 6,
      priority_label: "GEEN",
    },
    {
      audit_version: "1.1.0",
      path: "/media/films/Convert.mkv",
      name: "Convert.mkv",
      size_bytes: 3_000,
      codec: "h264",
      width: 1920,
      height: 1080,
      hdr_type: "SDR",
      quality_score: 92,
      redownload_priority: 8,
      priority_label: "GEEN",
    },
  ]), "utf8");
  return { reportPath };
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    rmSync(temporaryDirectories.pop()!, { force: true, recursive: true });
  }
});

describe("GET /api/platform/quality", () => {
  it("sorts all filtered collections by affected file count before bounded rendering and export", async () => {
    const { reportPath } = createFixture();
    writeFileSync(reportPath, JSON.stringify([
      ...[1, 2, 3].map(n => ({ path: `/media/series/Large/Season 01/Large.S01E0${n}.mkv`, codec: "hevc", size_bytes: 100, redownload_priority: 45 })),
      { path: "/media/films/Small/Small.mkv", codec: "hevc", size_bytes: 10000, redownload_priority: 90 },
    ]));
    const app = createApp({ health: { status: "ready" }, qualityReportStore: createQualityReportStore(reportPath) });
    const response = await request(app).get("/api/platform/quality?sort=files&direction=desc&collectionLimit=1&limit=1").expect(200);
    expect(response.body.collections).toHaveLength(1);
    expect(response.body.collections[0]).toMatchObject({ title: "Large", total: 3 });
    expect(response.body.page.total).toBe(4);
    expect(response.body.items[0].collectionTitle).toBe("Large");
    const filtered = await request(app).get("/api/platform/quality?sort=files&direction=desc&search=Small&collectionLimit=1").expect(200);
    expect(filtered.body.collections[0]).toMatchObject({ title: "Small", total: 1 });
    expect(filtered.body.page.total).toBe(1);
    const csv = await request(app).get("/api/platform/quality/export.csv?sort=files&direction=desc").expect(200);
    expect(csv.text.indexOf("Large.S01E01")).toBeLessThan(csv.text.indexOf("Small.mkv"));
    expect(csv.text).toContain("Large.S01E03");
  });

  it("provides a bounded independent read-only followup page", async () => {
    const { reportPath } = createFixture();
    const calls: Array<{ limit: number; offset: number }> = [];
    const app = createApp({ health: { status: "ready" }, qualityReportStore: createQualityReportStore(reportPath, {
      getSourceUpgradeFollowups: async (query) => { calls.push(query); return { items: [], page: { ...query, total: 0, hasMore: false } }; },
    }) });
    const result = await request(app).get("/api/platform/quality/source-upgrades?limit=10&offset=20").expect(200);
    expect(calls).toEqual([{ limit: 10, offset: 20 }]);
    expect(result.headers["cache-control"]).toBe("no-store");
    await request(app).get("/api/platform/quality/source-upgrades?limit=26").expect(400);
    expect(calls).toHaveLength(1);
  });

  it("filters playback across the whole report before paging and exports every matching file", async () => {
    const { reportPath } = createFixture();
    const dv = { codec: "hevc", bit_depth: 10, playback_metadata_version: 1, dolby_vision: true, dovi_bl_present_flag: 1, dovi_el_present_flag: 0, dovi_profile: 5, dovi_bl_signal_compatibility_id: 0 };
    writeFileSync(reportPath, JSON.stringify([
      ...Array.from({ length: 28 }, (_, i) => ({ ...dv, path: `/media/films/DV-${i}.mkv`, name: `DV-${i}.mkv`, size_bytes: 1000 + i })),
      { ...dv, path: "/media/films/Fallback.mkv", dovi_profile: 7, dovi_el_present_flag: 1, dovi_bl_signal_compatibility_id: 6, color_transfer: "smpte2084", color_primaries: "bt2020" },
      { ...dv, path: "/media/films/Review.mkv", dovi_profile: 8, dovi_bl_signal_compatibility_id: 0 },
      { path: "/media/films/Legacy.mkv", codec: "hevc", hdr_type: "Dolby Vision" },
      { path: "/media/films/SDR.mkv", codec: "h264", playback_metadata_version: 1, dolby_vision: false },
    ]));
    const app = createApp({ health: { status: "ready" }, qualityReportStore: createQualityReportStore(reportPath) });
    const first = await request(app).get("/api/platform/quality?playback=dolby-vision-only&limit=25&sort=name&direction=asc").expect(200);
    expect(first.body.page).toMatchObject({ total: 28, returned: 25, hasMore: true });
    expect(first.body.summary.playback).toEqual({ "dolby-vision-only": 28, "hdr10-base": 1, review: 1, "not-assessed": 1, "not-dolby-vision": 1 });
    const next = await request(app).get("/api/platform/quality?playback=dolby-vision-only&limit=25&offset=25&sort=name&direction=asc").expect(200);
    expect(next.body.items).toHaveLength(3);
    expect(new Set([...first.body.items, ...next.body.items].map(item => item.id)).size).toBe(28);
    for (const status of ["hdr10-base", "review", "not-assessed", "not-dolby-vision"]) {
      const response = await request(app).get(`/api/platform/quality?playback=${status}`).expect(200);
      expect(response.body.page.total).toBe(1);
      expect(response.body.items[0].playbackCompatibility.status).toBe(status);
    }
    const csv = await request(app).get("/api/platform/quality/export.csv?playback=dolby-vision-only").expect(200);
    expect(csv.text.trim().split("\r\n")).toHaveLength(29);
    expect(csv.text).toContain("playbackStatus");
    expect(csv.text).not.toContain("Fallback.mkv");
    await request(app).get("/api/platform/quality?playback=compatible").expect(400);
  });

  it("returns a bounded, filterable read-only quality workspace", async () => {
    const { reportPath } = createFixture();
    const app = createApp({
      health: { status: "ready" },
      qualityReportStore: createQualityReportStore(reportPath),
    });

    const response = await request(app).get("/api/platform/quality?minPriority=60&limit=1").expect(200);

    expect(response.body.available).toBe(true);
    expect(response.body.summary).toMatchObject({ total: 3, candidates: 1, deepAnalyzed: 1, hdr: 1, workflows: { replace: 1, convert: 1, review: 0, keep: 1 } });
    expect(response.body.page).toMatchObject({ total: 1, returned: 1, hasMore: false });
    expect(response.body.items[0]).toMatchObject({ name: "Low.mkv", redownloadPriority: 72 });
    expect(response.body.items[0].id).toMatch(/^[a-f0-9]{20}$/);
    expect(response.body.collections).toHaveLength(1);
    expect(response.body.collections[0]).toMatchObject({ title: "Low.mkv", total: 1, maxPriority: 72 });
  });

  it("separates replacement sources from safe AV1 conversion candidates", async () => {
    const { reportPath } = createFixture();
    const app = createApp({
      health: { status: "ready" },
      qualityReportStore: createQualityReportStore(reportPath),
    });

    const response = await request(app).get("/api/platform/quality?workflow=convert").expect(200);

    expect(response.body.page).toMatchObject({ total: 1, returned: 1 });
    expect(response.body.items[0]).toMatchObject({ name: "Convert.mkv", workflowLane: "convert" });
  });

  it("scopes the quality workspace to films or series", async () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-kind-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([
      { path: "/media/films/Arrival (2016)/Arrival.mkv", codec: "hevc", redownload_priority: 5 },
      { path: "/media/series/Severance/Season 01/Severance.S01E01.mkv", codec: "hevc", redownload_priority: 5 },
    ]));
    const app = createApp({ health: { status: "ready" }, qualityReportStore: createQualityReportStore(reportPath) });

    const films = await request(app).get("/api/platform/quality?mediaKind=movies").expect(200);
    const series = await request(app).get("/api/platform/quality?mediaKind=series").expect(200);

    expect(films.body.items.map((item: { name: string }) => item.name)).toEqual(["Arrival.mkv"]);
    expect(series.body.items.map((item: { name: string }) => item.name)).toEqual(["Severance.S01E01.mkv"]);
  });

  it("keeps medium source risk separate from the codec action", async () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-two-axis-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([
      { path: "/media/films/ExistingAv1.mkv", codec: "av1", source_confidence: "medium", source_tier: "HDTV", redownload_priority: 45 },
      { path: "/media/films/Convertible.mkv", codec: "hevc", source_confidence: "medium", source_tier: "WEB-DL", redownload_priority: 45 },
      { path: "/media/films/Review.mkv", codec: "hevc", source_confidence: "medium", source_tier: "WEBRip", redownload_priority: 55 },
    ]));
    const workspace = createQualityReportStore(reportPath).list({ limit: 10 });
    const byName = new Map(workspace.items.map((item) => [item.name, item]));

    expect(byName.get("ExistingAv1.mkv")).toMatchObject({ decision: { code: "source-upgrade-optional" }, sourceDisposition: { code: "upgrade-optional" }, codecDisposition: { code: "already-av1" } });
    expect(byName.get("Convertible.mkv")).toMatchObject({ decision: { code: "ready-for-av1" }, sourceDisposition: { code: "upgrade-optional" }, codecDisposition: { code: "ready-for-av1" } });
    expect(byName.get("Review.mkv")).toMatchObject({ decision: { code: "manual-review" }, codecDisposition: { code: "blocked" } });
    expect(workspace.summary).toMatchObject({ workflows: { replace: 1, convert: 1, review: 1, keep: 0 }, sourceDispositions: { "upgrade-optional": 3 } });
  });

  it("filters existing AV1 by health status and keeps no-reference wording explicit", async () => {
    const { reportPath } = createFixture();
    const app = createApp({ health: { status: "ready" }, qualityReportStore: createQualityReportStore(reportPath) });

    const response = await request(app).get("/api/platform/quality?codec=av1&av1Health=no-anomalies").expect(200);

    expect(response.body.page).toMatchObject({ total: 1, returned: 1 });
    expect(response.body.items[0]).toMatchObject({
      name: "Good.mkv",
      av1Health: { status: "no-anomalies", mode: "no-reference", label: "Geen afwijkingen gevonden" },
    });
    expect(response.body.items[0].av1Health.summary).toMatch(/geen kwaliteitsgarantie/i);
    expect(response.body.summary.av1Health["no-anomalies"]).toBe(1);
  });

  it("uses explicit auditor confidence and AV1 health in the final decision", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-truth-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([
      { path: "/media/films/Incomplete.mkv", codec: "hevc", source_confidence: "low", redownload_priority: 10 },
      { path: "/media/films/DamagedAv1.mkv", codec: "av1", source_confidence: "high", redownload_priority: 10, av1_health_status: "probable-loss", av1_health_risk: 80, av1_health_reasons: ["Blokvorming en blur wijzen samen op verlies"] },
    ]));

    const items = createQualityReportStore(reportPath).list({ limit: 10 }).items;
    const byName = new Map(items.map((item) => [item.name, item]));

    expect(byName.get("Incomplete.mkv")).toMatchObject({ sourceConfidence: "low", decision: { code: "manual-review" } });
    expect(byName.get("DamagedAv1.mkv")).toMatchObject({
      av1Health: { status: "probable-loss" },
      decision: { code: "replace-source", label: "Betere AV1-versie zoeken" },
      codecDisposition: { code: "already-av1" },
    });
  });

  it("counts a title's decisions per label, so an AV1 file and a plain source to replace are two tags, not one", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-labels-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([
      { path: "/media/series/Mixed/Season 01/Mixed.S01E01.mkv", codec: "av1", source_confidence: "high", redownload_priority: 10, av1_health_status: "probable-loss", av1_health_risk: 80 },
      { path: "/media/series/Mixed/Season 01/Mixed.S01E02.mkv", codec: "h264", redownload_priority: 90 },
      { path: "/media/series/Mixed/Season 01/Mixed.S01E03.mkv", codec: "h264", redownload_priority: 85 },
    ]));
    const [collection] = createQualityReportStore(reportPath).list({ limit: 10 }).collections;
    expect(collection!.decisions).toEqual([
      { code: "replace-source", label: "Bron vervangen verplicht", tone: "danger", count: 2 },
      { code: "replace-source", label: "Betere AV1-versie zoeken", tone: "danger", count: 1 },
    ]);
  });

  it("totals every urgency group over all filtered titles, not only over the first page of titles", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-groups-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([
      ...[1, 2, 3].map((n) => ({ path: `/media/films/Replace${n}/Replace${n}.mkv`, codec: "h264", redownload_priority: 90 - n })),
      { path: "/media/series/Two/Season 01/Two.S01E01.mkv", codec: "h264", redownload_priority: 70 },
      { path: "/media/series/Two/Season 01/Two.S01E02.mkv", codec: "h264", redownload_priority: 20 },
      { path: "/media/films/Fine/Fine.mkv", codec: "hevc", redownload_priority: 10 },
    ]));
    const page = createQualityReportStore(reportPath).list({ limit: 10, collectionLimit: 1 }).collectionPage;
    expect(page).toMatchObject({ returned: 1, total: 5 });
    expect(page.groups).toEqual({ "source-required": { titles: 4, files: 5 }, other: { titles: 1, files: 1 } });
  });

  it("promotes stored Tdarr comparison evidence to reference-verified AV1 health", () => {
    const { reportPath } = createFixture();
    const [item] = createQualityReportStore(reportPath, { getProcessingOutcomes: () => [{
      sourcePath: "/media/films/Good.mkv", status: "verified", externalRunId: "verified-good", updatedAt: "2026-08-27T10:00:00.000Z", error: null,
      comparisonCount: 5, comparisonFailures: 0, comparisonMetric: "vmaf", comparisonScore: 97.83,
      evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8,
      validationPresent: true, validationPassed: true,
      sourceCodec: "h264", outputCodec: "av1", pipelineVersion: "test", policyVersion: "test",
      outputGenerationKey: "generation-good", terminalOutcome: "completed",
    }] }).list({ codec: "av1" }).items;

    expect(item.av1Health).toMatchObject({ status: "reference-verified", mode: "reference", metric: "vmaf", metricScore: 97.83, streamValidationPassed: true });
    expect(item.evidence).toMatchObject({ kind: "reference-verified", label: "VMAF + streamcontrole" });
  });

  it("filters retained media by durable evidence level", () => {
    const { reportPath } = createFixture();
    const store = createQualityReportStore(reportPath);
    const legacy = store.list({ codec: "av1", evidence: "indicative-checked" });

    expect(legacy.items).toHaveLength(1);
    expect(legacy.items[0]).toMatchObject({ evidence: { kind: "indicative-checked" } });
    expect(legacy.summary.evidence["indicative-checked"]).toBeGreaterThan(0);
  });

  it("does not call strong legacy AV1 artifact signals anomaly-free before the v1.5 refresh", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-legacy-av1-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([{ path: "/media/films/LegacyAv1.mkv", codec: "av1", deep_analyzed: true, block_mean: 21.482, blur_mean: 5.89, redownload_priority: 80 }]));

    const [item] = createQualityReportStore(reportPath).list({ codec: "av1" }).items;

    expect(item.av1Health).toMatchObject({ status: "inspect", mode: "no-reference", risk: 55 });
    expect(item.av1Health.reasons.join(" ")).toMatch(/blokvorming.*indicatief/i);
  });

  it("explains that a high-risk AV1 needs a better source rather than another codec conversion", () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-av1-source-"));
    temporaryDirectories.push(directory);
    const reportPath = join(directory, "quality.json");
    writeFileSync(reportPath, JSON.stringify([{
      path: "/media/films/CompressedAv1.mkv",
      codec: "av1",
      source_confidence: "high",
      source_tier: "HDTV",
      redownload_priority: 88,
      reasons: "Zeer lage codec-genormaliseerde bitrate",
    }]));

    const [item] = createQualityReportStore(reportPath).list({ limit: 10 }).items;

    expect(item).toMatchObject({
      workflowLane: "replace",
      decision: {
        code: "replace-source",
        label: "Betere AV1-versie zoeken",
        summary: expect.stringMatching(/al AV1.*niet opnieuw geconverteerd/i),
      },
      sourceDisposition: {
        code: "replace-required",
        label: "AV1-versie vanuit betere bron nodig",
        reasonCode: "source-risk-60-plus",
      },
      codecDisposition: {
        code: "already-av1",
        label: "AV1 aanwezig",
      },
    });
  });

  it("folds a retained Tdarr result into the library-wide human status", async () => {
    const { reportPath } = createFixture();
    const app = createApp({
      health: { status: "ready" },
      qualityReportStore: createQualityReportStore(reportPath, {
        getProcessingOutcomes: () => [{
          sourcePath: "/canonical/Convert.mkv",
          status: "preserved",
          externalRunId: "tdarr-retained-convert",
          updatedAt: "2026-08-25T14:00:00.000Z",
          error: "Bewust behouden: de AV1-pilot leverde onvoldoende besparing op.",
          comparisonCount: 0,
          comparisonFailures: 0,
          comparisonMetric: null,
          comparisonScore: null,
          evidenceScope: null,
          sampleCount: null,
          sampleDurationSeconds: null,
          validationPresent: false,
          validationPassed: null,
          sourceCodec: "hevc",
          outputCodec: null,
          pipelineVersion: "test",
          policyVersion: "test",
          outputGenerationKey: null,
          terminalOutcome: "retained",
        }],
        mapOutcomePath: (path) => path.replace("/media/films", "/canonical"),
      }),
    });

    const response = await request(app)
      .get("/api/platform/quality?decision=source-upgrade-optional")
      .expect(200);

    expect(response.body.page).toMatchObject({ total: 1, returned: 1 });
    expect(response.body.items[0]).toMatchObject({
      name: "Convert.mkv",
      workflowLane: "replace",
      decision: {
        code: "source-upgrade-optional",
        label: "Bronupgrade aanbevolen",
        nextAction: expect.stringMatching(/betere .*bron/i),
      },
    });
    expect(response.body.summary).toMatchObject({
      workflows: { replace: 2, convert: 0, review: 0, keep: 1 },
      decisions: { "source-upgrade-optional": 1 },
    });
  });

  it("exports the filtered report without secrets or mutations", async () => {
    const { reportPath } = createFixture();
    const app = createApp({
      health: { status: "ready" },
      qualityReportStore: createQualityReportStore(reportPath),
    });

    const response = await request(app).get("/api/platform/quality/export.csv?codec=hevc").expect(200);

    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.text).toContain("Low.mkv");
    expect(response.text).not.toContain("Good.mkv");
  });

  it("reports a missing report as an available setup state", async () => {
    const directory = mkdtempSync(join(tmpdir(), "media-quality-missing-"));
    temporaryDirectories.push(directory);
    const app = createApp({
      health: { status: "ready" },
      qualityReportStore: createQualityReportStore(join(directory, "missing.json")),
    });

    const response = await request(app).get("/api/platform/quality").expect(200);
    expect(response.body).toMatchObject({ available: false, items: [], summary: { total: 0 } });
  });
});
