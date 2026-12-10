import { Router } from "express";
import { z } from "zod";

export type WebhookHandler = (
  payload: unknown,
) => unknown;

export type WebhookRouteDeps = {
  handleRadarrWebhook?: WebhookHandler;
  handleSonarrWebhook?: WebhookHandler;
  handleTdarrQualityResult?: WebhookHandler;
  handleTdarrRetryPlan?: WebhookHandler;
  handleTdarrPreservationHistory?: WebhookHandler;
};

const retryAfterSeconds = 1;

const webhookIdSchema = z.union([z.number(), z.string().min(1)]);
const radarrWebhookSchema = z
  .object({
    eventType: z.string().min(1),
    movie: z.object({
      id: webhookIdSchema,
    }),
  })
  .passthrough();
const sonarrWebhookSchema = z
  .object({
    eventType: z.string().min(1),
    episodes: z
      .array(
        z
          .object({
            id: webhookIdSchema,
          })
          .passthrough(),
      )
      .optional(),
    series: z
      .object({
        id: webhookIdSchema,
      })
      .passthrough()
      .optional(),
  })
  .passthrough()
  .refine((payload) => payload.eventType === "Test" || (payload.episodes?.length ?? 0) > 0 || payload.series !== undefined, {
    message: "Sonarr webhook payload must include episodes or series",
  });
const radarrAcceptedSchema = z.union([
  radarrWebhookSchema,
  z
    .object({
      eventType: z.literal("Test"),
    })
    .passthrough(),
]);

function noopHandler(): boolean {
  return true;
}

function logBackgroundError(source: "radarr" | "sonarr", error: unknown): void {
  const message = error instanceof Error ? error.message : "Unknown webhook processing error";
  console.error(`Webhook processing failed for ${source}: ${message}`);
}

function tryRunInBackground(
  source: "radarr" | "sonarr",
  payload: unknown,
  handler: WebhookHandler,
): boolean {
  try {
    const result = handler(payload);

    if (result === false) {
      return false;
    }

    void Promise.resolve(result).catch((error: unknown) => {
      logBackgroundError(source, error);
    });
    return true;
  } catch (error) {
    logBackgroundError(source, error);
    return false;
  }
}

export function createWebhookRouter(deps: WebhookRouteDeps = {}) {
  const router = Router();
  const handleRadarrWebhook = deps.handleRadarrWebhook ?? noopHandler;
  const handleSonarrWebhook = deps.handleSonarrWebhook ?? noopHandler;
  const handleTdarrQualityResult = deps.handleTdarrQualityResult ?? noopHandler;
  const handleTdarrPreservationHistory = deps.handleTdarrPreservationHistory ?? noopHandler;

  router.post("/tdarr-quality/retry-plan", (req, res) => {
    const parsed = z.object({ sourcePath: z.string().min(1).max(4096), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      sourceSizeBytes: z.number().int().positive(), reanalysisPolicy: z.enum(["bluray-hdr10-2026.19", "quality-search-2026.22"]).optional() }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Invalid source generation" }); return; }
    if (!deps.handleTdarrRetryPlan) { res.status(503).json({ error: "Quality retry control unavailable" }); return; }
    try { res.json(deps.handleTdarrRetryPlan(parsed.data)); }
    catch { res.status(409).json({ error: "Quality retry not admitted for this source generation" }); }
  });

  router.post("/tdarr-quality", (req, res) => {
    try {
      const result = handleTdarrQualityResult(req.body);
      if (result === false) {
        res.set("Retry-After", String(retryAfterSeconds)).status(503).json({ accepted: false, error: "Quality result intake temporarily unavailable", source: "tdarr" });
        return;
      }
      res.status(200).json({ accepted: true, source: "tdarr" });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ accepted: false, error: "Invalid Tdarr quality result payload", details: error.issues });
        return;
      }
      throw error;
    }
  });

  router.post("/tdarr-quality/history", (req, res) => {
    try {
      const result = handleTdarrPreservationHistory(req.body);
      if (result === false) {
        res.set("Retry-After", String(retryAfterSeconds)).status(503).json({ accepted: false, error: "Preservation history intake temporarily unavailable", source: "tdarr" });
        return;
      }
      const counts = typeof result === "object" && result !== null ? result : {};
      res.status(200).json({ accepted: true, source: "tdarr", ...counts });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ accepted: false, error: "Invalid Tdarr preservation history payload", details: error.issues });
        return;
      }
      throw error;
    }
  });

  router.post("/radarr", (req, res) => {
    const parsedPayload = radarrAcceptedSchema.safeParse(req.body);

    if (!parsedPayload.success) {
      res.status(400).json({
        error: "Invalid radarr webhook payload",
      });
      return;
    }

    if (!tryRunInBackground("radarr", parsedPayload.data, handleRadarrWebhook)) {
      res
        .set("Retry-After", String(retryAfterSeconds))
        .status(503)
        .json({
          accepted: false,
          error: "Webhook intake temporarily unavailable",
          source: "radarr",
        });
      return;
    }

    res.status(202).json({
      accepted: true,
      source: "radarr",
    });
  });

  router.post("/sonarr", (req, res) => {
    const parsedPayload = sonarrWebhookSchema.safeParse(req.body);

    if (!parsedPayload.success) {
      res.status(400).json({
        error: "Invalid sonarr webhook payload",
      });
      return;
    }

    if (!tryRunInBackground("sonarr", parsedPayload.data, handleSonarrWebhook)) {
      res
        .set("Retry-After", String(retryAfterSeconds))
        .status(503)
        .json({
          accepted: false,
          error: "Webhook intake temporarily unavailable",
          source: "sonarr",
        });
      return;
    }

    res.status(202).json({
      accepted: true,
      source: "sonarr",
    });
  });

  return router;
}
