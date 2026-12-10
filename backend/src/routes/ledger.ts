import { Router } from "express";
import { z } from "zod";

import type { ConversionLedgerRepository } from "../repositories/conversionLedgerRepository";
import { escapeCsvCell } from "../domain/csv";

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
  origin: z.enum(["converted", "native-av1", "not-converted"]).optional(),
  outcome: z.enum(["converted", "retained", "failed", "processing", "not-submitted"]).optional(),
  sourceCodec: z.enum(["av1", "h264", "h265", "unknown"]).optional(),
  currentCodec: z.enum(["av1", "h264", "h265", "unknown"]).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  sort: z.enum(["completed", "title", "size", "saving", "saving-percent"]).optional(),
  completedFrom: z.string().datetime({ offset: true }).optional(),
  completedBefore: z.string().datetime({ offset: true }).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
}).refine((query) => !query.completedFrom || !query.completedBefore || Date.parse(query.completedFrom) < Date.parse(query.completedBefore), { message: "De einddatum moet na de begindatum liggen." });

export function createLedgerRouter(deps: { repository: ConversionLedgerRepository }): Router {
  const router = Router();

  router.get("/attempts", (req, res) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(50).default(50), offset: z.coerce.number().int().min(0).default(0),
      completedFrom: z.string().datetime({ offset: true }).optional(), completedBefore: z.string().datetime({ offset: true }).optional(),
      outcome: z.enum(["completed", "retained", "failed", "processing", "queued"]).optional(),
      failureCode: z.string().trim().min(1).max(200).optional(), search: z.string().trim().min(1).max(200).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
    }).refine(query => !query.completedFrom || !query.completedBefore || Date.parse(query.completedFrom) < Date.parse(query.completedBefore)).safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: "Ongeldige filters voor verwerkingspogingen" }); return; }
    res.set("Cache-Control", "no-store").json(deps.repository.attempts(parsed.data));
  });

  router.get("/export.csv", (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: "Ongeldige geschiedenisfilters" }); return; }
    // One consistent read of the full filtered population, independent of UI pages.
    const items = deps.repository.list({ ...parsed.data, limit: -1, offset: 0 }).items;
    const rows = items.map((item) => [item.title, item.secondaryTitle, item.outcome, item.origin, item.currentCodec,
      item.sourceCodec, item.sizeBytes, item.outcome === "converted" && item.sourceSizeBytes != null && item.outputSizeBytes != null ? item.sourceSizeBytes - item.outputSizeBytes : null,
      item.outcome === "converted" ? item.savingPercent : null, item.completedAt, item.reason, item.path]);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="bestandsgeschiedenis.csv"');
    res.send("\uFEFF" + [["Titel", "Aflevering / editie", "Uitkomst", "Herkomst", "Huidige codec", "Broncodec", "Grootte bytes", "Geverifieerde besparing bytes", "Besparing procent", "Afgerond", "Reden", "Pad"], ...rows].map((row) => row.map(escapeCsvCell).join(",")).join("\r\n"));
  });

  router.get("/:mediaId/timeline", (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.mediaId);
    if (!id.success) { res.status(400).json({ error: "Ongeldige dossierselectie" }); return; }
    const timeline = deps.repository.timeline(id.data);
    if (!timeline) { res.status(404).json({ error: "Dit bestand bestaat niet meer in de huidige bibliotheek." }); return; }
    res.json(timeline);
  });

  router.get("/:mediaId/evidence", (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.mediaId);
    const offset = z.coerce.number().int().nonnegative().safeParse(req.query.offset ?? 0);
    if (!id.success || !offset.success) { res.status(400).json({ error: "Ongeldige dossierselectie" }); return; }
    const evidence = deps.repository.evidence(id.data, offset.data);
    if (!evidence) { res.status(404).json({ error: "Dit bestand bestaat niet meer in de huidige bibliotheek." }); return; }
    res.json(evidence);
  });

  router.get("/", (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Ongeldige grootboekfilters", issues: parsed.error.issues });
      return;
    }
    res.status(200).json(deps.repository.list(parsed.data));
  });

  return router;
}
