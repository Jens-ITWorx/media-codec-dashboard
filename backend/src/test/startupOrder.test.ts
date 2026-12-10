import { mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createServerRuntime, type ServerRuntime } from "../server";
import { createDatabaseConnection } from "../db/connection";
import * as qualityRetention from "../services/qualityRetentionService";

const cleanup: Array<() => void> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanup.length > 0) await cleanup.pop()?.();
});

function runtimeWithReport(): { runtime: ServerRuntime; reportPath: string } {
  const directory = mkdtempSync(join(tmpdir(), "startup-order-"));
  const reportPath = join(directory, "quality.json");
  writeFileSync(reportPath, JSON.stringify([{
    audit_version: "1.2.0", path: "/movies/one.mkv", name: "One", codec: "hevc", source_tier: "HDTV",
    source_confidence: "medium", quality_score: 30, redownload_priority: 85, priority_label: "ZEER HOOG",
    recommendation: "Zoek een betere bron",
  }]));
  const runtime = createServerRuntime({
    env: {
      PORT: "4123", SQLITE_PATH: ":memory:", QUALITY_REPORT_PATH: reportPath,
      SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
      RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
      FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
    },
    readSecretFileImpl: () => "secret",
    sonarrClientFactory: () => ({ listMedia: async () => [] }),
    radarrClientFactory: () => ({ listMedia: async () => [] }),
  });
  cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
  cleanup.push(async () => { await runtime.shutdown(); });
  return { runtime, reportPath };
}

function runtimeWithLargeReport(itemCount = 2_001): ServerRuntime {
  const directory = mkdtempSync(join(tmpdir(), "startup-order-large-"));
  const reportPath = join(directory, "quality.json");
  writeFileSync(reportPath, JSON.stringify(Array.from({ length: itemCount }, (_, index) => ({
    audit_version: "1.2.0", path: `/movies/${index}.mkv`, name: `Movie ${index}`, codec: "hevc", source_tier: "HDTV",
    source_confidence: "medium", quality_score: 30, redownload_priority: 85, priority_label: "ZEER HOOG",
    recommendation: "Zoek een betere bron",
  }))));
  const runtime = createServerRuntime({
    env: {
      PORT: "4123", SQLITE_PATH: ":memory:", QUALITY_REPORT_PATH: reportPath,
      SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
      RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
      FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
    },
    readSecretFileImpl: () => "secret",
    sonarrClientFactory: () => ({ listMedia: async () => [] }),
    radarrClientFactory: () => ({ listMedia: async () => [] }),
  });
  cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
  cleanup.push(async () => { await runtime.shutdown(); });
  return runtime;
}

describe("server startup order", () => {
  it("does not import the quality report before the port can accept health probes", () => {
    const { runtime } = runtimeWithReport();

    // Constructing the runtime must stay cheap: the report import is what keeps
    // the event loop busy for minutes on a production-sized library, and until
    // listen() has run no health probe can be answered at all.
    expect(runtime.qualityReportImported).toBe(false);
  });

  it("imports the quality report once the runtime is asked to, after listening", async () => {
    const { runtime } = runtimeWithReport();
    runtime.listen(0);

    await runtime.importQualityReport();

    expect(runtime.qualityReportImported).toBe(true);
  });

  it("records how long each startup phase took so a slow deploy can be diagnosed", async () => {
    const { runtime } = runtimeWithReport();
    runtime.listen(0);

    expect(runtime.startupTimings.constructMs).toBeGreaterThanOrEqual(0);
    expect(runtime.startupTimings.qualityImportMs).toBeNull();

    await runtime.importQualityReport();

    expect(runtime.startupTimings.qualityImportMs).toBeGreaterThanOrEqual(0);
  });

  it("imports changed playback metadata at unchanged report timestamp, version and count", async () => {
    const { runtime, reportPath } = runtimeWithReport();
    const fixed = new Date("2026-09-10T00:00:00Z");
    utimesSync(reportPath, fixed, fixed);
    expect(await runtime.importQualityReport()).toBe(true);
    writeFileSync(reportPath, JSON.stringify([{ audit_version: "1.2.0", path: "/movies/one.mkv", name: "One", codec: "hevc", bit_depth: 10, source_confidence: "high", redownload_priority: 0, playback_metadata_version: 1, dolby_vision: true, dovi_profile: 5, dovi_bl_signal_compatibility_id: 0, dovi_bl_present_flag: 1, dovi_el_present_flag: 0 }]));
    utimesSync(reportPath, fixed, fixed);
    expect(await runtime.importQualityReport()).toBe(true);
    expect(await runtime.importQualityReport()).toBe(false);
  });

  it("marks an unchanged playback backfill ready without signaling new report work", async () => {
    const directory = mkdtempSync(join(tmpdir(), "startup-playback-backfill-"));
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
    const reportPath = join(directory, "quality.json");
    const databasePath = join(directory, "dashboard.sqlite");
    writeFileSync(reportPath, JSON.stringify([{ audit_version: "1.2.0", path: "/movies/one.mkv", name: "One", codec: "hevc",
      source_confidence: "high", redownload_priority: 0, playback_metadata_version: 1, dolby_vision: true, dovi_profile: 5,
      dovi_bl_signal_compatibility_id: 0, dovi_bl_present_flag: 1, dovi_el_present_flag: 0, bit_depth: 10 } ]));
    const createRuntime = () => createServerRuntime({
      env: {
        PORT: "4123", SQLITE_PATH: databasePath, QUALITY_REPORT_PATH: reportPath,
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    });

    const initialRuntime = createRuntime();
    cleanup.push(async () => { await initialRuntime.shutdown(); });
    expect(await initialRuntime.importQualityReport()).toBe(true);
    await initialRuntime.shutdown();

    const database = createDatabaseConnection(databasePath);
    database.prepare("UPDATE quality_assessments SET playback_status = 'not-assessed'").run();
    database.close();

    const backfillRuntime = createRuntime();
    cleanup.push(async () => { await backfillRuntime.shutdown(); });
    expect(await backfillRuntime.importQualityReport()).toBe(false);
    expect(backfillRuntime.qualityReportImported).toBe(true);
    await backfillRuntime.shutdown();

    const verifiedDatabase = createDatabaseConnection(databasePath);
    expect(verifiedDatabase.prepare("SELECT COUNT(*) AS count FROM quality_scan_runs").get()).toEqual({ count: 1 });
    expect(verifiedDatabase.prepare("SELECT playback_status AS status FROM quality_assessments").get()).toEqual({ status: "dolby-vision-only" });
    verifiedDatabase.close();
  });

  it("reports whether it actually imported, so only a changed report drives automation", async () => {
    const { runtime } = runtimeWithReport();
    runtime.listen(0);

    expect(await runtime.importQualityReport()).toBe(true);
    // Re-reading the same report must not count as new work.
    expect(await runtime.importQualityReport()).toBe(false);
  });

  it("confirms a rewritten report with unchanged content instead of writing a new generation", async () => {
    const directory = mkdtempSync(join(tmpdir(), "startup-unchanged-report-"));
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }); });
    const reportPath = join(directory, "quality.json");
    const databasePath = join(directory, "dashboard.sqlite");
    const report = JSON.stringify([{ audit_version: "1.2.0", path: "/movies/one.mkv", name: "One", codec: "hevc", source_confidence: "medium", redownload_priority: 85 }]);
    const writeReport = (at: string) => { writeFileSync(reportPath, report); utimesSync(reportPath, new Date(at), new Date(at)); };
    const createRuntime = () => createServerRuntime({
      env: {
        PORT: "4123", SQLITE_PATH: databasePath, QUALITY_REPORT_PATH: reportPath,
        SONARR_URL: "http://sonarr.test", SONARR_API_KEY_FILE: "sonarr",
        RADARR_URL: "http://radarr.test", RADARR_API_KEY_FILE: "radarr",
        FULL_RESYNC_INTERVAL_MS: "60000", FRONTEND_POLL_MS: "30000",
      },
      readSecretFileImpl: () => "secret",
      sonarrClientFactory: () => ({ listMedia: async () => [] }),
      radarrClientFactory: () => ({ listMedia: async () => [] }),
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);

    writeReport("2026-09-10T00:00:00Z");
    const runtime = createRuntime();
    cleanup.push(async () => { await runtime.shutdown(); });
    expect(await runtime.importQualityReport()).toBe(true);

    writeReport("2026-09-10T00:20:00Z");
    expect(await runtime.importQualityReport()).toBe(false);
    expect(runtime.qualityReportImported).toBe(true);
    expect(info.mock.calls.some(([line]) => String(line).startsWith("Quality report unchanged"))).toBe(true);
    await runtime.shutdown();

    // The content identity is stored, so a restart confirms instead of copying too.
    writeReport("2026-09-10T00:40:00Z");
    const restarted = createRuntime();
    cleanup.push(async () => { await restarted.shutdown(); });
    expect(await restarted.importQualityReport()).toBe(false);
    await restarted.shutdown();

    // A restart that finds the report it last confirmed has nothing to write.
    const again = createRuntime();
    cleanup.push(async () => { await again.shutdown(); });
    expect(await again.importQualityReport()).toBe(false);
    expect(again.qualityReportImported).toBe(true);
    await again.shutdown();

    const database = createDatabaseConnection(databasePath);
    expect(database.prepare("SELECT COUNT(*) AS count, MAX(verified_count) AS verified, MAX(generated_at) AS generatedAt FROM quality_scan_runs").get())
      .toEqual({ count: 1, verified: 2, generatedAt: "2026-09-10T00:40:00.000Z" });
    database.close();
  });

  it("coalesces concurrent imports of the same snapshot into one write", async () => {
    const runtime = runtimeWithLargeReport();

    const firstImport = runtime.importQualityReport();
    const secondImport = runtime.importQualityReport();

    expect(await Promise.all([firstImport, secondImport])).toEqual([true, false]);
  });

  it("drains an admitted import before closing SQLite and refuses imports after shutdown", async () => {
    const runtime = runtimeWithLargeReport();
    const imported = runtime.importQualityReport().catch((error: unknown) => error);

    expect(await runtime.shutdown({ timeoutMs: 5_000 })).toEqual({ timedOut: false });
    expect(await imported).toBe(true);
    expect(runtime.qualityReportImported).toBe(true);
    expect(await runtime.importQualityReport()).toBe(false);
  });

  it("releases the import guard after a failed report load", async () => {
    const { runtime, reportPath } = runtimeWithReport();
    expect(await runtime.importQualityReport()).toBe(true);

    writeFileSync(reportPath, "{not-json");
    expect(await runtime.importQualityReport()).toBe(false);

    writeFileSync(reportPath, JSON.stringify([{
      audit_version: "1.2.0", path: "/movies/two.mkv", name: "Two", codec: "hevc", source_tier: "HDTV",
      source_confidence: "medium", quality_score: 30, redownload_priority: 85, priority_label: "ZEER HOOG",
      recommendation: "Zoek een betere bron",
    }]));
    expect(await runtime.importQualityReport()).toBe(true);
  });

  it("retries a failed cleanup even when the report file has not changed again", async () => {
    const { runtime, reportPath } = runtimeWithReport();
    expect(await runtime.importQualityReport()).toBe(true);
    writeFileSync(reportPath, JSON.stringify([{ audit_version: "1.2.0", path: "/movies/new.mkv", name: "New", codec: "hevc" }]));
    vi.spyOn(qualityRetention, "pruneQualityHistory").mockRejectedValueOnce(new Error("storage unavailable"));

    await expect(runtime.importQualityReport()).rejects.toThrow("storage unavailable");
    expect(await runtime.importQualityReport()).toBe(true);
    expect(await runtime.importQualityReport()).toBe(false);
  });
});
