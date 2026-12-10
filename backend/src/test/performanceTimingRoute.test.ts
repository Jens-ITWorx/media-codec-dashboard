import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createQualityRouter } from "../routes/quality";
import { createStatisticsRouter } from "../routes/statistics";
import type { QualityReportStore } from "../services/qualityReportStore";
import type { StatisticsSnapshotService } from "../services/statisticsSnapshotService";

const emptyQualityWorkspace = {
  available: false,
  auditVersion: null,
  generatedAt: null,
  page: { hasMore: false, limit: 25, offset: 0, returned: 0, total: 0 },
  collectionPage: { hasMore: false, limit: 24, returned: 0, total: 0 },
  summary: {
    candidates: 0,
    deepAnalyzed: 0,
    errors: 0,
    hdr: 0,
    review: 0,
    total: 0,
    workflows: { replace: 0, convert: 0, review: 0, keep: 0 },
    decisions: {
      "replace-source": 0,
      "source-upgrade-optional": 0,
      "ready-for-av1": 0,
      processing: 0,
      retained: 0,
      "av1-verified": 0,
      "verification-pending": 0,
      "manual-review": 0,
      "av1-present": 0,
    },
    sourceDispositions: { accepted: 0, "upgrade-optional": 0, "replace-required": 0, invalid: 0 },
    codecDispositions: {
      "already-av1": 0,
      "ready-for-av1": 0,
      processing: 0,
      "verification-pending": 0,
      verified: 0,
      preserved: 0,
      blocked: 0,
    },
    sourceReasons: [],
    av1Health: {
      "reference-verified": 0,
      "reference-failed": 0,
      "no-anomalies": 0,
      inspect: 0,
      "probable-loss": 0,
      "technical-failure": 0,
      "not-assessed": 0,
      "not-av1": 0,
    },
    evidence: {
      "reference-verified": 0,
      "measured-retain": 0,
      "indicative-checked": 0,
      "legacy-unverified": 0,
      other: 0,
    },
  },
  items: [],
  collections: [],
  selectedItem: null,
};

describe("analytical API timing contracts", () => {
  it("reports bounded quality read-model time through Server-Timing", async () => {
    const app = express();
    let prepared = false;
    const store = {
      prepareProcessingOutcomes: async () => { await new Promise<void>(resolve => setImmediate(resolve)); prepared = true; },
      list: () => { expect(prepared).toBe(true); return emptyQualityWorkspace; },
      exportCsv: () => "",
    } as unknown as QualityReportStore;
    app.use("/quality", createQualityRouter(store));

    const response = await request(app).get("/quality?limit=25").expect(200);

    expect(response.headers["server-timing"]).toMatch(/^quality;dur=\d+\.\d, outcomes;dur=\d+\.\d, projection;dur=\d+\.\d$/);
  });

  it("reports persisted statistics snapshot lookup time through Server-Timing", async () => {
    const app = express();
    const service = {
      get: () => ({ generatedAt: "2026-09-16T00:00:00.000Z" }),
    } as unknown as Pick<StatisticsSnapshotService, "get">;
    app.use("/statistics", createStatisticsRouter(service));

    const response = await request(app).get("/statistics").expect(200);

    expect(response.headers["server-timing"]).toMatch(/^statistics;dur=\d+(?:\.\d+)?$/);
  });
});
