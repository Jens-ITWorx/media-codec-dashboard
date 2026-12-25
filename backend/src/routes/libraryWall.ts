import { performance } from "node:perf_hooks";
import { Router } from "express";
import type { createLibraryWallService } from "../services/libraryWallService";

export function createLibraryWallRouter(service: Pick<ReturnType<typeof createLibraryWallService>, "get">): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    const startedAt = performance.now();
    const payload = service.get();
    res.setHeader("Server-Timing", `wall;dur=${(performance.now() - startedAt).toFixed(1)}`);
    res.json(payload);
  });
  return router;
}
