import { Router } from "express";
import { CodecLabImportError, type CodecLabStore } from "../services/codecLabStore";

export function createCodecLabRouter(store: CodecLabStore, accessConfigured: boolean) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!accessConfigured) {
      res.status(403).json({ error: "Schakel dashboardauthenticatie in om Codec Lab te gebruiken." });
      return;
    }
    next();
  });

  router.get("/experiments", async (req, res) => {
    const { offset } = req.query;
    if (offset !== undefined && (typeof offset !== "string" || !/^\d{1,8}$/.test(offset))) {
      res.status(400).json({ error: "Ongeldige paginapositie." });
      return;
    }
    try {
      res.json(await store.listExperiments(Number(offset ?? 0)));
    } catch {
      res.status(503).json({ error: "Codec Lab-resultaten zijn tijdelijk niet beschikbaar." });
    }
  });

  router.post("/experiments", async (req, res) => {
    try {
      const { created, ...identity } = await store.importExperiment(req.body);
      res.status(created ? 201 : 200).json(identity);
    } catch (error) {
      if (error instanceof CodecLabImportError) {
        res.status(error.status).json({ error: error.message });
      } else {
        res.status(503).json({ error: "Codec Lab-opslag is tijdelijk niet beschikbaar." });
      }
    }
  });

  return router;
}
