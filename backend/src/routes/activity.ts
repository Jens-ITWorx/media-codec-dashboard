import { Router } from "express";

import type { QualityActivityService } from "../services/qualityActivityService";

export function createActivityRouter(service: QualityActivityService): Router {
  const router = Router();
  router.get("/", (_req, res) => res.status(200).json({ generatedAt: new Date().toISOString(), audit: service.read() }));
  return router;
}
