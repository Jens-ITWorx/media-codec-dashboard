import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import type { OllamaClient } from "../integrations/ollamaClient";
import { createQualityIntelligenceRepository } from "../repositories/qualityIntelligenceRepository";
import { createQualityIntelligenceService } from "../services/qualityIntelligenceService";
import { createQualityReportStore } from "../services/qualityReportStore";

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { force: true, recursive: true }); });

function fixture(overrides: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "quality-intelligence-"));
  directories.push(directory);
  const reportPath = join(directory, "quality.json");
  writeFileSync(reportPath, JSON.stringify([{
    audit_version: "1", path: "/Films/Example.mkv", name: "Example.mkv", size_bytes: 40_000_000_000,
    duration_seconds: 7200, codec: "hevc", profile: "Main 10", width: 3840, height: 2160,
    fps: 23.976, bit_depth: 10, hdr_type: "HDR10", video_bitrate_bps: 40_000_000,
    equivalent_h264_bppf: 0.2, source_tier: "REMUX", audio_codecs: "truehd", max_audio_channels: 8,
    subtitle_streams: 4, deep_analyzed: true, block_mean: 0.02, blur_mean: 1.2,
    quality_score: 95, redownload_priority: 0, priority_label: "GEEN", source_confidence: "high",
    recommendation: "Good source", reasons: "No source warnings", probe_error: "", ...overrides,
  }]));
  const database = createDatabaseConnection(join(directory, "dashboard.db"));
  runMigrations(database);
  const store = createQualityReportStore(reportPath);
  const repository = createQualityIntelligenceRepository(database);
  const item = store.readSnapshot()!.items[0];
  return { database, item, repository, store };
}

describe("quality intelligence", () => {
  it("provides a deterministic transcode passport without Ollama", async () => {
    const { database, item, repository, store } = fixture();
    const service = createQualityIntelligenceService({ repository, reportStore: store, ollama: null });
    const report = await service.getItemReport(item.id);
    expect(report.deterministic).toMatchObject({ verdict: "transcode", worthTranscoding: true, expectedSavingsLow: 15, expectedSavingsHigh: 40 });
    expect(report.ai).toBeNull();
    expect(report.ollama.configured).toBe(false);
    database.close();
  });

  it("persists validated Ollama advice and prevents it from weakening the safety baseline", async () => {
    const { database, item, repository, store } = fixture({ source_confidence: "low", redownload_priority: 80 });
    const ollama = {
      model: "qwen3.5:9b",
      status: vi.fn(async () => ({ configured: true, reachable: true, model: "qwen3.5:9b", modelAvailable: true, error: null })),
      analyzeItem: vi.fn(async () => ({
        verdict: "transcode" as const, worthTranscoding: true, confidence: "high" as const,
        summary: "Transcodeer meteen.", rationale: "AI guess", evidence: ["metadata"], risks: [],
        expectedSavingsLow: 20, expectedSavingsHigh: 40, settingsNotes: "CQ 30",
      })),
      analyzeCorpus: vi.fn(),
    } as unknown as OllamaClient;
    const service = createQualityIntelligenceService({ repository, reportStore: store, ollama });
    const report = await service.analyzeItem(item.id);
    expect(report.ai?.analysis).toMatchObject({ verdict: "reacquire-first", worthTranscoding: false });
    await service.saveFeedback(item.id, { decision: "reacquire", rating: "useful", note: "Confirmed" });
    expect((await service.getItemReport(item.id)).ai?.feedback).toMatchObject({ decision: "reacquire", rating: "useful", note: "Confirmed" });
    database.close();
  });

  it("keeps operator decisions for corpus recommendations as governed advice", async () => {
    const { database, repository, store } = fixture();
    const ollama = {
      model: "qwen3.5:9b",
      status: vi.fn(async () => ({ configured: true, reachable: true, model: "qwen3.5:9b", modelAvailable: true, error: null })),
      analyzeItem: vi.fn(),
      analyzeCorpus: vi.fn(async () => ({
        summary: "De bibliotheek heeft baat bij meer HDR-metingen.",
        suggestions: [{
          category: "measurement" as const,
          title: "Breid HDR-steekproeven uit",
          rationale: "Er zijn nog weinig geslaagde HDR-cohorten.",
          evidence: "0 afgeronde HDR-vergelijkingen",
          confidence: "medium" as const,
          proposedChange: "Voeg eerst tien representatieve HDR-pilots toe.",
          minimumSampleSize: 10,
        }],
      })),
    } as unknown as OllamaClient;
    const service = createQualityIntelligenceService({ repository, reportStore: store, ollama });
    const corpus = await service.analyzeCorpus();
    const key = corpus.analysis!.suggestions[0]!.key;

    const accepted = await service.reviewRecommendation(key, { decision: "accepted", note: "Eerst als gecontroleerde pilot." });
    expect(accepted.summary).toMatchObject({ pendingRecommendations: 0, acceptedRecommendations: 1 });
    expect(accepted.recommendations[0]?.review).toMatchObject({ decision: "accepted", note: "Eerst als gecontroleerde pilot." });

    const reopened = await service.reviewRecommendation(key, { decision: "pending" });
    expect(reopened.summary).toMatchObject({ pendingRecommendations: 1, acceptedRecommendations: 0 });
    database.close();
  }, 30_000);

  it("builds the Ollama corpus only from the latest completed audit", () => {
    const { database, repository } = fixture();
    const insertScan = database.prepare(`
      INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at)
      VALUES (?, ?, 'test', ?, ?, ?)
    `);
    const insertAssessment = database.prepare(`
      INSERT INTO quality_assessments (
        scan_run_id, report_item_id, path, name, codec, resolution, hdr_type, source_tier,
        source_confidence, action_priority, heuristic_score, deep_analyzed,
        recommendation, reasons, probe_error, created_at
      ) VALUES (?, ?, ?, ?, ?, '1080p', 'SDR', 'WEB-DL', 'high', ?, 90, 0, '', '', '', ?)
    `);
    insertScan.run("complete", "2026-08-30T10:00:00.000Z", "2026-08-30T10:01:00.000Z", 1, "2026-08-30T10:02:00.000Z");
    insertAssessment.run("complete", "old", "/old.mkv", "Old", "h264", 0, "2026-08-30T10:00:00.000Z");
    insertScan.run("partial", "2026-08-30T11:00:00.000Z", "2026-08-30T11:01:00.000Z", 2, null);
    insertAssessment.run("partial", "new-1", "/new-1.mkv", "New 1", "av1", 80, "2026-08-30T11:00:00.000Z");
    insertAssessment.run("partial", "new-2", "/new-2.mkv", "New 2", "av1", 80, "2026-08-30T11:00:00.000Z");

    expect(repository.getCorpusData().counts).toMatchObject({ assessed: 1, nonAv1: 1, reacquireReview: 0 });
    database.close();
  });
});
