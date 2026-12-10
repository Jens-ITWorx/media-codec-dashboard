import { performance } from "node:perf_hooks";
import { Router } from "express";
import type { StatisticsSnapshotService } from "../services/statisticsSnapshotService";

export function createStatisticsRouter(service: Pick<StatisticsSnapshotService, "get">): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    const startedAt = performance.now();
    const payload = service.get();
    res.setHeader("Server-Timing", `statistics;dur=${(performance.now() - startedAt).toFixed(1)}`);
    res.json(payload);
  });
  return router;
}
