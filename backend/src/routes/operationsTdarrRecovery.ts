import type { Router } from "express";
import { z } from "zod";

import type { StructuredLogger } from "../logger";
import { createTdarrRecoveryReviewService } from "../services/tdarrRecoveryReviewService";
import type { OperationsRouteDeps } from "./operationsDeps";

type TdarrRecoveryRouteDeps = Pick<OperationsRouteDeps, "tdarr" | "recoveryReviewWarmupMs" | "isShuttingDown"> & {
  repository: Pick<OperationsRouteDeps["repository"], "addIntegrationAudit" | "listSourceProblems">;
};

export function registerTdarrRecoveryRoutes(router: Router, deps: TdarrRecoveryRouteDeps, logger: StructuredLogger): void {
  const { reviewTdarrErrors, freshReview, forgetReview, getLastReview } = createTdarrRecoveryReviewService(() => deps.tdarr, logger);

  router.get("/tdarr/source-problems", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ items: deps.repository.listSourceProblems?.(200) ?? [] });
  });

  // Read only: one Tdarr queue read and one listing per folder, once per start.
  if (deps.recoveryReviewWarmupMs != null && deps.tdarr?.qualityRetries && deps.tdarr.client.getRecoveryFiles) {
    setTimeout(() => { if (!deps.isShuttingDown?.()) freshReview().catch(() => undefined); }, deps.recoveryReviewWarmupMs).unref();
  }

  router.get("/tdarr/recovery-review", async (_req, res) => {
    try {
      const review = await freshReview();
      if (!review) { res.status(409).json({ error: "Herstelbeoordeling is niet beschikbaar" }); return; }
      res.set("Cache-Control", "no-store").json(review);
    } catch { res.status(502).json({ error: "De volledige Tdarr-foutwachtrij kon niet betrouwbaar worden gelezen. Beoordeel opnieuw." }); }
  });

  router.get("/tdarr/recovery-review/last", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ review: getLastReview() });
  });

  // Close stale Tdarr error entries whose outcome the dashboard already knows:
  // converted -> success, deliberately retained -> not required, file gone ->
  // removed from Tdarr's index. Every item is re-reviewed here; the request only
  // names the paths, never the action.
  router.post("/tdarr/settle-errors", async (req, res) => {
    const settle = deps.tdarr?.client.settleErrorFile;
    const parsed = z.object({ confirm: z.literal("SETTLE"), items: z.array(z.object({ tdarrPath: z.string().min(1).max(4096) }).strict()).min(1).max(100) }).strict().safeParse(req.body);
    if (!parsed.success || new Set(parsed.data.items.map(item => item.tdarrPath)).size !== parsed.data.items.length) { res.status(400).json({ error: "Bevestig één tot honderd unieke Tdarr-meldingen met SETTLE" }); return; }
    if (!settle) { res.status(409).json({ error: "Afsluiten in Tdarr is niet beschikbaar" }); return; }
    let review;
    try { review = await reviewTdarrErrors(); } catch { review = undefined; }
    if (!review) { res.status(502).json({ error: "De Tdarr-foutwachtrij kon niet opnieuw worden beoordeeld; er is niets gewijzigd." }); return; }
    const current = new Map(review.items.map(item => [item.tdarrPath, item]));
    const settlementFor = { converted: "success", retained: "not-required", missing: "remove", "no-video": "not-required" } as const;
    // The kept review predates this settlement: drop it before Tdarr is
    // written, and again afterwards so a review that finished meanwhile is
    // not kept either, also when the settlement ends in an error.
    forgetReview();
    try {
      const results: Array<{ tdarrPath: string; result: string; settlement?: string }> = [];
      for (const { tdarrPath } of parsed.data.items) {
        const item = current.get(tdarrPath);
        const status = item?.status;
        // A stuck dashboard run is closed in the dashboard only; Tdarr keeps its
        // error until the new attempt that this makes possible replaces it.
        if (status === "stale-run" && item?.staleRunId && deps.tdarr?.qualityRetries?.closeAbandonedRun) {
          results.push({ tdarrPath, settlement: "close-run", result: deps.tdarr.qualityRetries.closeAbandonedRun(item.staleRunId) ? "settled" : "changed" });
          continue;
        }
        const settlement = status === "converted" || status === "retained" || status === "missing" || status === "no-video" ? settlementFor[status] : null;
        if (!settlement) { results.push({ tdarrPath, result: "ineligible" }); continue; }
        try { results.push({ tdarrPath, settlement, result: await settle(tdarrPath, settlement) }); }
        catch { results.push({ tdarrPath, settlement, result: "error" }); }
      }
      const counts = results.reduce<Record<string, number>>((all, item) => ({ ...all, [`${item.settlement ?? "none"}:${item.result}`]: (all[`${item.settlement ?? "none"}:${item.result}`] ?? 0) + 1 }), {});
      const settled = results.filter(item => item.result === "settled").length;
      deps.repository.addIntegrationAudit({ integration: "tdarr", action: "settle-errors", itemCount: settled, status: "submitted", createdAt: new Date().toISOString(), detail: JSON.stringify(counts) });
      res.json({ results, settled });
    } finally {
      forgetReview();
    }
  });

  router.post("/tdarr/recover-failed", (req, res) => {
    const retries = deps.tdarr?.qualityRetries;
    if (!retries) { res.status(409).json({ error: "Kwaliteitspogingen zijn niet beschikbaar" }); return; }
    const parsed = z.object({ confirm: z.literal("RETRY"), items: z.array(z.object({ mediaId: z.number().int().positive(), failedRunId: z.string().min(1).max(256) }).strict()).min(1).max(100) }).strict().safeParse(req.body);
    if (!parsed.success || parsed.data && new Set(parsed.data.items.map(item => item.mediaId)).size !== parsed.data.items.length) { res.status(400).json({ error: "Bevestig één tot honderd unieke mislukte taken met RETRY" }); return; }
    try {
      const requests = retries.requestRecovery(parsed.data.items);
      forgetReview();
      deps.repository.addIntegrationAudit({ integration: "tdarr-quality-retry", action: "operator-recovery", itemCount: requests.length, status: "submitted", createdAt: new Date().toISOString() });
      res.status(202).json({ requests, detail: "Herstelwachtrij geregistreerd; bestaande toelatingsvoorwaarden en bufferlimieten blijven gelden." });
    } catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Herstel kon niet veilig worden geregistreerd" }); }
  });
  router.patch("/tdarr/quality-retries", (req, res) => {
    const retries = deps.tdarr?.qualityRetries;
    if (!retries) { res.status(409).json({ error: "Kwaliteitspogingen zijn niet beschikbaar" }); return; }
    const parsed = z.object({ enabled: z.boolean(), maxAttempts: z.number().int().min(2).max(6) }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Kies twee tot zes pogingen" }); return; }
    const updated = retries.saveSettings(parsed.data);
    deps.repository.addIntegrationAudit({ integration: "tdarr-quality-retry", action: "settings", itemCount: 0, status: "submitted", createdAt: new Date().toISOString(), detail: JSON.stringify(updated) });
    res.json(updated);
  });
}
