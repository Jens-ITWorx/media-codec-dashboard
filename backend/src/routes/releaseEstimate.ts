import { Router } from "express";
import { z } from "zod";
import type { ReleaseEstimateService } from "../services/releaseEstimateService";

/** The NFO text is only read, never stored or logged. 30 000 characters of box-drawing art (3 bytes each) stay under the 100 kB JSON limit. */
const estimateSchema = z.object({
  releaseName: z.string().trim().min(1).max(300),
  nfo: z.string().max(30_000).default(""),
  sizeBytes: z.number().int().positive().max(1e14).optional(),
  target: z.string().max(120).optional(),
}).strict();

export function createReleaseEstimateRouter(service: ReleaseEstimateService): Router {
  const router = Router();
  router.post("/", (req, res) => {
    res.status(200).json(service.estimate(estimateSchema.parse(req.body)));
  });
  return router;
}
