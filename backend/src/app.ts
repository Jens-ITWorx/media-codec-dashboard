import { existsSync } from "node:fs";
import { createJsonCompressionMiddleware } from "./jsonCompression";
import { createPrecompressedAssetsMiddleware } from "./precompressedAssets";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import express, { type ErrorRequestHandler, type Express } from "express";
import { ZodError } from "zod";

import {
  createEmptyDashboardPayload,
  type DashboardPayload,
} from "./routes/dashboard";
import { createArtworkRouter, type ArtworkFetch } from "./routes/artwork";
import { createRequestLoggingMiddleware, createStructuredLogger } from "./logger";
import { createPlatformRouter, type PlatformReadModel } from "./routes/platform";
import { createWebhookRouter, type WebhookHandler } from "./routes/webhooks";
import { createOperationsRouter, type OperationsRouteDeps } from "./routes/operations";
import { createQualityRouter } from "./routes/quality";
import { createLedgerRouter } from "./routes/ledger";
import { createQualityControlRouter } from "./routes/qualityControl";
import { createQualityIntelligenceMutationRouter, createQualityIntelligenceReadRouter } from "./routes/qualityIntelligence";
import { createActivityRouter } from "./routes/activity";
import { createStatisticsRouter } from "./routes/statistics";
import { createLibraryWallRouter } from "./routes/libraryWall";
import { createCodecLabRouter } from "./routes/codecLab";
import { createLibraryIntegrityRouter } from "./routes/libraryIntegrity";
import type { CodecLabStore } from "./services/codecLabStore";
import type { StatisticsSnapshotService } from "./services/statisticsSnapshotService";
import type { createLibraryWallService } from "./services/libraryWallService";
import type { QualityControlRepository } from "./repositories/qualityControlRepository";
import type { QualityReportStore } from "./services/qualityReportStore";
import { createRemuxAdviceRouter, type RemuxAdviceStore } from "./services/remuxAdviceStore";
import { createReleaseEstimateRouter } from "./routes/releaseEstimate";
import type { ReleaseEstimateService } from "./services/releaseEstimateService";
import type { QualityIntelligenceService } from "./services/qualityIntelligenceService";
import type { QualityActivityService } from "./services/qualityActivityService";
import type { ConversionLedgerRepository } from "./repositories/conversionLedgerRepository";
import type { QualityWorkspaceService } from "./services/qualityWorkspaceService";
import {
  attachWebhookRawBody,
  createSecurityHeadersMiddleware,
  createSessionSecurity,
  createWebhookSecurityMiddleware,
  type SecurityOptions,
} from "./security";

const JSON_BODY_LIMIT = "100kb";

export type HealthState = {
  status: string;
  [key: string]: unknown;
};

export type AppDeps = {
  health: HealthState;
  listDashboard?: () => Promise<DashboardPayload> | DashboardPayload;
  platformReadModel?: PlatformReadModel;
  artworkCacheDir?: string | null;
  fetchImpl?: ArtworkFetch;
  handleRadarrWebhook?: WebhookHandler;
  handleSonarrWebhook?: WebhookHandler;
  frontendDistPath?: string | null;
  security?: SecurityOptions;
  operations?: OperationsRouteDeps;
  codecLab?: CodecLabStore;
  libraryIntegrity?: Parameters<typeof createLibraryIntegrityRouter>[0];
  integrityStartBlocker?: () => string | null;
  qualityReportStore?: QualityReportStore;
  remuxAdviceStore?: RemuxAdviceStore;
  releaseEstimateService?: ReleaseEstimateService;
  qualityControlRepository?: QualityControlRepository;
  qualityWorkspaceService?: QualityWorkspaceService;
  conversionLedgerRepository?: ConversionLedgerRepository;
  syncQualityReport?: () => void;
  qualityIntelligenceService?: QualityIntelligenceService;
  qualityActivityService?: QualityActivityService;
  statisticsService?: Pick<StatisticsSnapshotService, "get">;
  libraryWallService?: Pick<ReturnType<typeof createLibraryWallService>, "get">;
  handleTdarrQualityResult?: WebhookHandler;
  handleTdarrRetryPlan?: WebhookHandler;
  handleTdarrPreservationHistory?: WebhookHandler;
};

type RequestBodyParserError = {
  status?: unknown;
  type?: unknown;
};

function classifyClientRequestError(error: unknown): { status: 400 | 413; message: string } | null {
  if (error instanceof ZodError) {
    return { status: 400, message: "Invalid request" };
  }

  if (typeof error !== "object" || error === null) {
    return null;
  }

  const parserError = error as RequestBodyParserError;
  if (parserError.status === 400 && parserError.type === "entity.parse.failed") {
    return { status: 400, message: "Malformed JSON request body" };
  }

  if (parserError.status === 413 && parserError.type === "entity.too.large") {
    return { status: 413, message: "Request body too large" };
  }

  return null;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  const logger = createStructuredLogger();
  const runtimeRevision = (process.env.APP_REVISION ?? "").trim() || null;
  if ((deps.security?.trustedProxyHops ?? 0) > 0) app.set("trust proxy", deps.security?.trustedProxyHops);
  const listDashboard = deps.listDashboard ?? (() => createEmptyDashboardPayload());

  app.use((req, res, next) => {
    const supplied = req.header("x-request-id");
    const requestId = supplied && /^[A-Za-z0-9._-]{1,80}$/.test(supplied) ? supplied : randomUUID();
    res.setHeader("X-Request-Id", requestId);
    next();
  });
  app.use(createRequestLoggingMiddleware({ logger }));
  app.use(createSecurityHeadersMiddleware({ hsts: deps.security?.secureCookies === true }));
  app.use(express.json({
    limit: JSON_BODY_LIMIT,
    verify: (req, _res, body) => {
      if ((req.url ?? "").startsWith("/api/webhooks")) attachWebhookRawBody(req, body);
    },
  }));

  app.use("/api", createJsonCompressionMiddleware());

  app.get("/api/health", (_req, res) => {
    res.status(deps.health.status === "error" ? 503 : 200).json({ status: deps.health.status });
  });
  app.get("/api/health/live", (_req, res) => res.status(200).json({ status: "live" }));

  const sessionSecurity = createSessionSecurity(deps.security);
  app.use("/api/auth", sessionSecurity.authRouter);
  app.use("/api", sessionSecurity.accessMiddleware);
  app.get("/api/health/ready", (_req, res) => {
    const ready = deps.health.status === "ready" || deps.health.status === "degraded";
    res.status(ready ? 200 : 503).json({ status: deps.health.status, ready });
  });
  app.get("/api/runtime", (_req, res) => {
    res.status(200).json({ revision: runtimeRevision });
  });

  if (deps.artworkCacheDir) {
    app.use(
      "/api/artwork",
      createArtworkRouter({
        cacheDir: deps.artworkCacheDir,
        fetchImpl: deps.fetchImpl,
      }),
    );
  }
  app.use("/api/platform", createPlatformRouter({ listDashboard, platformReadModel: deps.platformReadModel }));
  if (deps.qualityActivityService) {
    app.use("/api/platform/activity", createActivityRouter(deps.qualityActivityService));
  }
  if (deps.statisticsService) {
    app.use("/api/platform/statistics", createStatisticsRouter(deps.statisticsService));
  }
  if (deps.libraryWallService) {
    app.use("/api/platform/library/wall", createLibraryWallRouter(deps.libraryWallService));
  }
  if (deps.remuxAdviceStore) {
    app.use("/api/platform/remux-advice", createRemuxAdviceRouter(deps.remuxAdviceStore));
  }
  if (deps.releaseEstimateService) {
    app.use("/api/platform/release-estimate", sessionSecurity.csrfMiddleware, createReleaseEstimateRouter(deps.releaseEstimateService));
  }
  if (deps.qualityReportStore) {
    app.use("/api/platform/quality", createQualityRouter(deps.qualityReportStore));
  }
  if (deps.qualityControlRepository) {
    app.use("/api/platform/quality-control", createQualityControlRouter({
      repository: deps.qualityControlRepository,
      qualityReportStore: deps.qualityReportStore,
      workspaceService: deps.qualityWorkspaceService,
      syncReport: deps.syncQualityReport,
    }));
  }
  if (deps.conversionLedgerRepository) {
    app.use("/api/platform/ledger", createLedgerRouter({ repository: deps.conversionLedgerRepository }));
  }
  if (deps.qualityIntelligenceService) {
    app.use("/api/platform/quality-intelligence", createQualityIntelligenceReadRouter(deps.qualityIntelligenceService));
    app.use(
      "/api/platform/quality-intelligence",
      sessionSecurity.csrfMiddleware,
      createQualityIntelligenceMutationRouter(deps.qualityIntelligenceService),
    );
  }
  if (deps.codecLab) {
    app.use("/api/codec-lab", sessionSecurity.csrfMiddleware,
      createCodecLabRouter(deps.codecLab, Boolean(deps.security?.appAccessToken?.trim())));
  }
  if (deps.libraryIntegrity) {
    app.use("/api/library-integrity", sessionSecurity.csrfMiddleware, createLibraryIntegrityRouter(
      deps.libraryIntegrity, Boolean(deps.security?.appAccessToken?.trim()), deps.integrityStartBlocker ?? (() => null),
    ));
  }
  if (deps.operations) {
    app.use("/api/operations", sessionSecurity.csrfMiddleware, createOperationsRouter(deps.operations));
  }
  app.use(
    "/api/webhooks",
    createWebhookSecurityMiddleware(deps.security),
    createWebhookRouter({
      handleRadarrWebhook: deps.handleRadarrWebhook,
      handleSonarrWebhook: deps.handleSonarrWebhook,
      handleTdarrQualityResult: deps.handleTdarrQualityResult,
      handleTdarrRetryPlan: deps.handleTdarrRetryPlan,
      handleTdarrPreservationHistory: deps.handleTdarrPreservationHistory,
    }),
  );

  const frontendDistPath = deps.frontendDistPath ?? null;

  if (frontendDistPath !== null) {
    const indexFilePath = join(frontendDistPath, "index.html");

    if (existsSync(indexFilePath)) {
      app.use(createPrecompressedAssetsMiddleware(frontendDistPath));
      app.use(express.static(frontendDistPath, {
        setHeaders: (res, path) => {
          if (path === indexFilePath) {
            res.setHeader("Cache-Control", "no-store");
          } else if (/[\\/]assets[\\/]/.test(path)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      }));
      app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.sendFile(indexFilePath);
      });
    }
  }

  const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
    const clientError = classifyClientRequestError(error);
    if (clientError) {
      if (!res.headersSent) res.status(clientError.status).json({ error: clientError.message });
      return;
    }

    const message = error instanceof Error ? error.message : "Unexpected server error";
    const responseRequestId = res.getHeader("X-Request-Id");
    logger.write("error", "http.request.failed", {
      requestId: typeof responseRequestId === "string" ? responseRequestId : null,
      method: req.method,
      path: req.path,
      errorName: error instanceof Error ? error.name : "UnknownError",
      message,
    });
    if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
  };
  app.use(errorHandler);

  return app;
}
