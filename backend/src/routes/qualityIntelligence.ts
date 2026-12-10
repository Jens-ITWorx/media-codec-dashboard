import { Router } from "express";
import { z } from "zod";

import type { QualityIntelligenceService } from "../services/qualityIntelligenceService";

const itemKeySchema = z.string().regex(/^[a-f0-9]{20}$/);
const feedbackSchema = z.object({
  decision: z.enum(["transcode", "keep", "reacquire", "defer"]),
  rating: z.enum(["useful", "needs-adjustment"]),
  note: z.string().trim().max(2000).optional(),
}).strict();
const recommendationKeySchema = z.string().regex(/^[a-f0-9]{64}$/);
const recommendationReviewSchema = z.object({
  decision: z.enum(["accepted", "rejected", "pending"]),
  note: z.string().trim().max(2000).optional(),
}).strict();

export function createQualityIntelligenceReadRouter(service: QualityIntelligenceService): Router {
  const router = Router();
  router.get("/corpus", async (_req, res) => {
    res.status(200).json(await service.getCorpusReport());
  });
  router.get("/reports", async (_req, res) => {
    res.status(200).json(await service.getReportsModule());
  });
  router.get("/items/:itemKey", async (req, res) => {
    res.status(200).json(await service.getItemReport(itemKeySchema.parse(req.params.itemKey)));
  });
  return router;
}

export function createQualityIntelligenceMutationRouter(service: QualityIntelligenceService): Router {
  const router = Router();
  router.post("/corpus/analyze", async (_req, res) => {
    res.status(200).json(await service.analyzeCorpus());
  });
  router.post("/items/:itemKey/analyze", async (req, res) => {
    res.status(200).json(await service.analyzeItem(itemKeySchema.parse(req.params.itemKey)));
  });
  router.post("/items/:itemKey/feedback", async (req, res) => {
    res.status(200).json(await service.saveFeedback(itemKeySchema.parse(req.params.itemKey), feedbackSchema.parse(req.body)));
  });
  router.patch("/recommendations/:recommendationKey", async (req, res) => {
    res.status(200).json(await service.reviewRecommendation(
      recommendationKeySchema.parse(req.params.recommendationKey),
      recommendationReviewSchema.parse(req.body),
    ));
  });
  return router;
}
