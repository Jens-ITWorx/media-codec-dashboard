import { performance } from "node:perf_hooks";
import { Router } from "express";
import { z } from "zod";

import type { QualityReportStore } from "../services/qualityReportStore";

const qualityQuerySchema = z.object({
  codec: z.string().trim().max(30).optional(),
  collection: z.string().regex(/^[a-f0-9]{16}$/).optional(),
  collectionLimit: z.coerce.number().int().min(1).max(240).optional(),
  deep: z.enum(["all", "yes", "no"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  hdr: z.string().trim().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(250).optional(),
  minPriority: z.coerce.number().int().min(0).max(100).optional(),
  mediaKind: z.enum(["all", "series", "movies"]).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().max(300).optional(),
  selectedId: z.string().regex(/^[a-f0-9]{20}$/).optional(),
  sort: z.enum(["priority", "quality", "name", "size", "files"]).optional(),
  workflow: z.enum(["all", "replace", "convert", "review", "keep"]).optional(),
  decision: z.enum(["all", "replace-source", "source-upgrade-optional", "ready-for-av1", "processing", "retained", "av1-verified", "verification-pending", "manual-review", "av1-present"]).optional(),
  playback: z.enum(["all", "dolby-vision-only", "hdr10-base", "review", "not-assessed", "not-dolby-vision"]).optional(),
  sourceReason: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
  av1Health: z.enum(["all", "reference-verified", "reference-failed", "no-anomalies", "inspect", "probable-loss", "technical-failure", "not-assessed", "not-av1"]).optional(),
  evidence: z.enum(["all", "reference-verified", "measured-retain", "indicative-checked", "legacy-unverified", "other"]).optional(),
});

export function createQualityRouter(store: QualityReportStore): Router {
  const router = Router();

  router.get("/source-upgrades", async (req, res) => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(25).default(25), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(await store.listSourceUpgradeFollowups(query));
  });

  router.get("/export.csv", async (req, res) => {
    const query = qualityQuerySchema.parse(req.query);
    await store.prepareProcessingOutcomes();
    const csv = store.exportCsv(query);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="library-quality-audit.csv"');
    res.status(200).send(csv);
  });

  router.get("/", async (req, res) => {
    const query = qualityQuerySchema.parse(req.query);
    const startedAt = performance.now();
    // The page may show the previous outcome snapshot (at most five minutes old)
    // while a refresh runs; it never waits for that refresh once one exists.
    await store.prepareProcessingOutcomes({ background: true });
    const outcomesAt = performance.now();
    const payload = store.list(query);
    const projectedAt = performance.now();
    res.setHeader("Server-Timing", `quality;dur=${(projectedAt - startedAt).toFixed(1)}, outcomes;dur=${(outcomesAt - startedAt).toFixed(1)}, projection;dur=${(projectedAt - outcomesAt).toFixed(1)}`);
    res.status(200).json(payload);
  });

  return router;
}
