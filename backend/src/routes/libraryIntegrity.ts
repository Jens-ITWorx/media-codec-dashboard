import { Router } from "express";
import type { createLibraryIntegrityService } from "../services/libraryIntegrityService";

type ScanService = Pick<ReturnType<typeof createLibraryIntegrityService>, "getStatus" | "start" | "pause">;

export function createLibraryIntegrityRouter(service: ScanService, authenticated: boolean, startBlocker: () => string | null) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!authenticated) {
      res.status(403).json({ error: "Dashboardauthenticatie is vereist voor bestandscontrole." });
      return;
    }
    next();
  });

  router.get("/", (req, res) => {
    const { offset = "0", limit = "25" } = req.query;
    if (typeof offset !== "string" || !/^\d{1,9}$/.test(offset) ||
      typeof limit !== "string" || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 100) {
      res.status(400).json({ error: "Kies een geldige paginapositie en maximaal 100 bestanden per pagina." });
      return;
    }
    res.json(service.getStatus(Number(limit), Number(offset)));
  });

  router.post(["/start", "/resume"], async (req, res) => {
    const { scope } = req.query;
    if (scope !== undefined && (req.path !== "/start" || (scope !== "all" && scope !== "recent"))) {
      res.status(400).json({ error: "Kies de volledige bibliotheek of de imports van de laatste zeven dagen." });
      return;
    }
    const blocker = startBlocker();
    if (blocker) {
      res.status(409).json({ error: blocker });
      return;
    }
    if (req.path === "/resume" && service.getStatus(1, 0).scan?.status !== "paused") {
      res.status(409).json({ error: "Er is geen gepauzeerde bestandscontrole om te hervatten." });
      return;
    }
    res.status(202).json(await service.start(scope === "recent" ? "recent" : "all"));
  });
  router.post("/pause", async (_req, res) => {
    res.json(await service.pause());
  });
  return router;
}
