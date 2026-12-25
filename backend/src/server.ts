import dotenv from "dotenv";
import { createApp } from "./app";
import { dirname, join } from "node:path";
import { createCodecLabStore } from "./services/codecLabStore";
import { createLibraryIntegrityService } from "./services/libraryIntegrityService";
import { readLibraryIntegrity } from "./services/libraryIntegrityReader";
import { parseConfig, readSecretFile, type Config } from "./config";
import { createDatabaseConnection } from "./db/connection";
import { runMigrations } from "./db/migrate";
import { createSqliteSessionStore } from "./repositories/sessionRepository";
import { resolveFrontendDistPath } from "./frontendAssets";
import { createStorageCapacityReader } from "./services/storageCapacity";
import { createRadarrClient } from "./integrations/radarrClient";
import { createSonarrClient } from "./integrations/sonarrClient";
import { createTdarrClient } from "./integrations/tdarrClient";
import { mapMediaPath } from "./domain/pathMappings";
import { countSourceUpgrades } from "./domain/sourceUpgrades";
import { backlogThresholdNotification, syncDegradedNotification, syncFailedNotification } from "./domain/operationalNotifications";
import { createMediaRepository, type MediaSource } from "./repositories/mediaRepository";
import { createSyncStateRepository } from "./repositories/syncStateRepository";
import { createWebhookEventRepository } from "./repositories/webhookEventRepository";
import { createOperationsRepository, type SyncTrigger } from "./repositories/operationsRepository";
import { createSourceInstanceRepository, toSourceInstanceDefinitions } from "./repositories/sourceInstanceRepository";
import { createFullSyncService } from "./services/fullSyncService";
import { createPlatformReadModel } from "./services/platformReadModel";
import type { FullSyncClient } from "./services/fullSyncService";
import { createScheduler, createSyncCoordinator } from "./services/scheduler";
import { createWebhookSyncDispatcher, createWebhookSyncService } from "./services/webhookSyncService";
import { applyPendingRestore, createBackupService } from "./services/backupService";
import { createRuntimeSchedules } from "./serverSchedules";
import { repairDanglingRecoveryParents } from "./db/recoveryParentRepair";
import { createQualityReportStore } from "./services/qualityReportStore";
import { createRemuxAdviceStore } from "./services/remuxAdviceStore";
import { createReleaseEstimateService } from "./services/releaseEstimateService";
import { createQualityProcessingOutcomesReader } from "./services/qualityProcessingOutcomesReader";
import { createSourceUpgradeFollowupService } from "./services/sourceUpgradeFollowup";
import { createSourceFileExistence, createSourceFileFingerprintReader } from "./services/sourceFileFingerprint";
import { createArrayStateReader } from "./services/unraidArrayState";
import { createQualityLibraryIdentity } from "./services/qualityLibraryIdentity";
import { sharedConversionLedgerRepository } from "./repositories/conversionLedgerRepository";
import { processingActivity } from "./repositories/processingActivity";
import { createQualityControlRepository } from "./repositories/qualityControlRepository";
import { createTdarrPreservationHistoryHandler, createTdarrQualityResultHandler } from "./routes/qualityControl";
import { createTdarrQueueService } from "./services/tdarrQueueService";
import { createTdarrAutomationService } from "./services/tdarrAutomationService";
import { createRecoveryProgressService } from "./services/recoveryProgressService";
import { createRecoveryNotificationService } from "./services/recoveryNotificationService";
import { createQualityRetryService } from "./services/qualityRetryService";
import { createEncoderPassService } from "./services/encoderPassService";
import { createSourceAutopilotService } from "./services/sourceAutopilotService";
import { createStatisticsSnapshotService } from "./services/statisticsSnapshotService";
import { createLibraryWallService } from "./services/libraryWallService";
import { createOllamaClient } from "./integrations/ollamaClient";
import { createQualityIntelligenceRepository } from "./repositories/qualityIntelligenceRepository";
import { createQualityIntelligenceService } from "./services/qualityIntelligenceService";
import { createQualityActivityService } from "./services/qualityActivityService";
import { createQualityWorkspaceService } from "./services/qualityWorkspaceService";
import { runStartupSyncWithRetry } from "./services/startupSyncRetry";
import { createNotificationForwarder } from "./services/notificationForwarder";
import { DEFAULT_SHUTDOWN_TIMEOUT_MS, MINIMUM_SECRET_CHARACTERS, assertStrongSecret, assertProductionIntegrationTransport, RuntimeHealthState, HttpServer, beginHttpShutdown, waitWithinDeadline, logBackgroundError, applySyncResultToHealth, applySyncErrorToHealth } from "./serverRuntimeSupport";
import { createDashboardLister } from "./dashboardLister";
import { createPruneSourceRecords } from "./sourceRecordPruning";
import { createRuntimeIntegrations } from "./runtimeIntegrations";
import { createCompositeSourceClient } from "./compositeSourceClient";
import { createQualityImportController } from "./qualityImportController";
import { createDatabaseMaintenance, scheduleStartupMaintenance } from "./services/databaseMaintenance";
import { pruneOperationalHistory } from "./services/operationalHistoryPruning";

export type { RuntimeHealthState } from "./serverRuntimeSupport";
export { createDashboardLister } from "./dashboardLister";
export { createPruneSourceRecords } from "./sourceRecordPruning";

export type ServerRuntime = {
  app: ReturnType<typeof createApp>;
  health: RuntimeHealthState;
  port: number;
  runStartupSync: () => Promise<void>;
  notifyStartupNotReady: (message: string) => void;
  importQualityReport: () => Promise<boolean>;
  qualityReportImported: boolean;
  startupTimings: StartupTimings;
  startScheduledResync: () => void;
  stopScheduledResync: () => void;
  listen: (portOverride?: number) => ReturnType<ReturnType<typeof createApp>["listen"]>;
  shutdown: (options?: RuntimeShutdownOptions) => Promise<RuntimeShutdownResult>;
};

export type RuntimeShutdownOptions = {
  timeoutMs?: number;
};

export type RuntimeShutdownResult = {
  timedOut: boolean;
};

export type CreateServerRuntimeOptions = {
  env?: Record<string, string | undefined>;
  readSecretFileImpl?: (path: string) => string;
  sonarrClientFactory?: (options: { baseUrl: string; apiKey: string; timeoutMs?: number }) => FullSyncClient;
  radarrClientFactory?: (options: { baseUrl: string; apiKey: string; timeoutMs?: number }) => FullSyncClient;
};

export type StartupTimings = {
  constructMs: number;
  qualityImportMs: number | null;
  startupSyncMs: number | null;
};

export function createServerRuntime(options: CreateServerRuntimeOptions = {}): ServerRuntime {
  const constructStartedAt = Date.now();
  const startupTimings: StartupTimings = { constructMs: 0, qualityImportMs: null, startupSyncMs: null };
  const config: Config = parseConfig(options.env ?? process.env);
  const readSecret = options.readSecretFileImpl ?? readSecretFile;
  const createSonarr = options.sonarrClientFactory ?? ((clientOptions: { baseUrl: string; apiKey: string; timeoutMs?: number }) => createSonarrClient(clientOptions));
  const createRadarr = options.radarrClientFactory ?? ((clientOptions: { baseUrl: string; apiKey: string; timeoutMs?: number }) => createRadarrClient(clientOptions));
  applyPendingRestore(config.sqlitePath, config.backupDir);
  const database = createDatabaseConnection(config.sqlitePath);
  const health: RuntimeHealthState = {
    status: "starting",
    lastSyncAt: null,
    lastError: null,
    warnings: [],
  };

  runMigrations(database);
  createSourceInstanceRepository(database).reconcile(
    toSourceInstanceDefinitions(config),
  );

  const mediaRepository = createMediaRepository(database);
  const syncStateRepository = createSyncStateRepository(database);
  const webhookEventRepository = createWebhookEventRepository(database);
  // Opt-in: forward new warnings and critical events to ntfy or a webhook.
  const notificationForwarder = config.notifyUrlFile ? createNotificationForwarder({
    url: readSecret(config.notifyUrlFile),
    token: config.notifyTokenFile ? readSecret(config.notifyTokenFile) : null,
    minSeverity: config.notifyMinSeverity,
    onError: (message) => console.error(message),
  }) : null;
  const operationsRepository = createOperationsRepository(database, { onNotificationAdded: notificationForwarder?.forward });
  const recoveredConversionBatches = operationsRepository.recoverInterruptedConversionBatches(
    new Date().toISOString(),
  );
  if (recoveredConversionBatches > 0) {
    console.warn(
      `${recoveredConversionBatches} interrupted conversion handoff(s) require downstream reconciliation`,
    );
  }
  const backupService = createBackupService({
    database, backupDir: config.backupDir, sqlitePath: config.sqlitePath, maxBackups: config.backupRetentionCount,
    onSessionsKept: (reason) => console.error(`Backup keeps its sign-in sessions, removing them failed: ${reason}`),
  });
  const repairedRecoveryParents = repairDanglingRecoveryParents(database);
  if (repairedRecoveryParents > 0) console.log(`Cleared ${repairedRecoveryParents} recovery request parents whose retry attempt no longer exists`);
  const pruneSourceRecords = createPruneSourceRecords(database);
  const createCompositeClient = (
    source: MediaSource,
    instances: Config["sonarrInstances"],
    factory: (options: { baseUrl: string; apiKey: string; timeoutMs?: number }) => FullSyncClient,
  ): FullSyncClient => createCompositeSourceClient(source, instances, factory, { readSecret, timeoutMs: config.arrRequestTimeoutMs });
  const sonarrClients = createCompositeClient("sonarr", config.sonarrInstances, createSonarr);
  const radarrClients = createCompositeClient("radarr", config.radarrInstances, createRadarr);
  const appAccessToken = config.appAccessTokenFile ? readSecret(config.appAccessTokenFile) : null;
  const webhookSharedSecret = config.webhookSharedSecretFile ? readSecret(config.webhookSharedSecretFile) : null;
  // The explicitly selected private LAN profile also supports operator passphrases.
  assertStrongSecret("APP_ACCESS_TOKEN_FILE", appAccessToken, config.appEnv === "trusted-lan" ? 16 : MINIMUM_SECRET_CHARACTERS);
  assertStrongSecret("WEBHOOK_SHARED_SECRET_FILE", webhookSharedSecret);
  if (appAccessToken && webhookSharedSecret && appAccessToken === webhookSharedSecret) {
    throw new Error("APP_ACCESS_TOKEN_FILE and WEBHOOK_SHARED_SECRET_FILE must contain different secrets");
  }
  const loopbackHosts = new Set(["127.0.0.1", "::1", "localhost"]);
  if (config.appEnv === "development" && !loopbackHosts.has(config.listenHost.toLowerCase()) && (!appAccessToken || !webhookSharedSecret)) {
    throw new Error("Development may bind outside loopback only when APP_ACCESS_TOKEN_FILE and WEBHOOK_SHARED_SECRET_FILE are configured");
  }
  if (config.appEnv !== "development" && (!appAccessToken || !webhookSharedSecret)) {
    throw new Error(`${config.appEnv} requires APP_ACCESS_TOKEN_FILE and WEBHOOK_SHARED_SECRET_FILE`);
  }
  if (config.appEnv === "production" && !config.publicBaseUrl?.startsWith("https://")) {
    throw new Error("Production requires an HTTPS PUBLIC_BASE_URL");
  }
  if (config.appEnv === "production" && config.trustedProxyHops < 1) {
    throw new Error("Production requires TRUST_PROXY_HOPS to match at least one trusted TLS reverse proxy");
  }
  if (config.appEnv === "production" && !config.allowInsecureIntegrationUrls) {
    for (const instance of [...config.sonarrInstances, ...config.radarrInstances]) {
      assertProductionIntegrationTransport(`${instance.label} URL`, instance.url, ["https:"]);
    }
    assertProductionIntegrationTransport("TDARR_URL", config.tdarrUrl, ["https:"]);
    assertProductionIntegrationTransport("CONVERSION_WEBHOOK_URL", config.conversionWebhookUrl, ["https:"]);
    assertProductionIntegrationTransport("OLLAMA_URL", config.ollamaUrl, ["https:"]);
    assertProductionIntegrationTransport("GPU_TELEMETRY_WS_URL", config.gpuTelemetryWsUrl, ["wss:"]);
  }
  const qualityControlRepository = createQualityControlRepository(database, {
    mapAssessmentPath: (path) => mapMediaPath(path, config.qualityPathMappings) ?? path,
  });
  const qualityWorkspaceService = createQualityWorkspaceService(database, qualityControlRepository, () => mediaRepository.getRevision());
  const fullSyncService = createFullSyncService({
    sonarrClient: sonarrClients,
    radarrClient: radarrClients,
    mediaRepository,
    pruneSourceRecords,
    onMediaChanged: qualityControlRepository.invalidateWorkflowCache,
    syncStateRepository,
    webhookEventRepository,
  });
  const webhookSyncService = createWebhookSyncService({
    sonarrClient: sonarrClients,
    radarrClient: radarrClients,
    mediaRepository,
    pruneSourceRecords,
    syncStateRepository,
    webhookEventRepository,
    onMediaChanged: qualityControlRepository.invalidateWorkflowCache,
  });
  const platformReadModel = createPlatformReadModel({
    frontendPollMs: config.frontendPollMs,
    fullResyncIntervalMs: config.fullResyncIntervalMs,
    mediaRepository,
    qualityControlRepository,
    syncStateRepository,
    webhookEventRepository,
  });
  const qualityActivityService = createQualityActivityService(config.qualityRuntimeDir);
  const qualityReportStore = createQualityReportStore(config.qualityReportPath, {
    getLibraryIdentities: createQualityLibraryIdentity(mediaRepository, operationsRepository),
    getSourceUpgradeFollowups: (query) => sourceUpgradeFollowups.list(query),
    getProcessingOutcomes: () => qualityControlRepository.listProcessingOutcomes(),
    getProcessingOutcomesAsync: createQualityProcessingOutcomesReader({
      databaseFile: config.sqlitePath,
      readSync: () => qualityControlRepository.listProcessingOutcomes(),
    }),
    mapOutcomePath: (path) => mapMediaPath(path, config.qualityPathMappings) ?? path,
  });
  const sourceUpgradeFollowups = createSourceUpgradeFollowupService({
    operationsRepository, mediaRepository, reportStore: qualityReportStore,
    mapAuditPath: (path) => mapMediaPath(path, config.qualityPathMappings) ?? path,
    readCurrentFingerprint: createSourceFileFingerprintReader(config.tdarrStoragePath, config.tdarrPathMappings.map(mapping => mapping.from)),
  });
  // Only the operations pages read this summary (alerts and counts); admission
  // uses its own strict reads.
  const getUnifiedQualitySummary = () => ({
    ...qualityWorkspaceService.getSummary(),
    decisions: qualityReportStore.getDecisionSummaryForView(),
  });
  const libraryWallService = createLibraryWallService(database, { getRevision: () => mediaRepository.getRevision() });
  const statisticsService = createStatisticsSnapshotService(database, {
    getContext: () => ({
      qualitySummary: qualityWorkspaceService.getSummary(),
      sourceUpgradeCounts: countSourceUpgrades(operationsRepository.listSourceUpgradeRequests(1_000)),
    }),
    // Reading the summary starts a workspace refresh when it is stale; the statistics then wait for
    // it instead of computing with the old summary now and again on the next read.
    contextSettled: () => {
      qualityWorkspaceService.getSummary();
      return qualityWorkspaceService.refreshInFlight();
    },
  });
  const qualityIntelligenceRepository = createQualityIntelligenceRepository(database);
  const ollamaClient = config.ollamaUrl ? createOllamaClient({
    baseUrl: config.ollamaUrl,
    model: config.ollamaModel,
    timeoutMs: config.ollamaRequestTimeoutMs,
  }) : null;
  const qualityIntelligenceService = createQualityIntelligenceService({
    repository: qualityIntelligenceRepository,
    reportStore: qualityReportStore,
    ollama: ollamaClient,
  });
  const tdarrToCanonicalPathMappings = config.tdarrPathMappings.map((mapping) => ({
    from: mapping.to,
    to: mapping.from,
  }));
  const tdarrClient = config.tdarrUrl ? createTdarrClient({
    baseUrl: config.tdarrUrl,
    apiKey: config.tdarrApiKeyFile ? readSecret(config.tdarrApiKeyFile) : null,
    timeoutMs: config.tdarrRequestTimeoutMs,
    pathMappings: config.tdarrPathMappings,
    gpuTelemetryWsUrl: config.gpuTelemetryWsUrl,
  }) : null;
  const tdarrQueueService = tdarrClient ? createTdarrQueueService({
    client: tdarrClient,
    operationsRepository,
    qualityControlRepository,
    // Settled runs change the "zonder eindstatus" count; refresh the statistics snapshot.
    onRunsSettled: () => statisticsService.refresh(),
  }) : null;
  tdarrQueueService?.recoverTracking?.();
  const encoderPassService = createEncoderPassService(database, qualityControlRepository, {
    getUnresolvedTargets: operationsRepository.getUnresolvedConversionTargets,
  });
  if (tdarrClient) {
    // Every connection check records whether all required Flows carry the pass branch.
    const checkConnection = tdarrClient.checkConnection.bind(tdarrClient);
    tdarrClient.checkConnection = async (...args: Parameters<typeof checkConnection>) => {
      const connection = await checkConnection(...args);
      const contracts = connection.qualityReporting.flowContracts ?? [];
      encoderPassService.setFlowSupport(connection.qualityReporting.ready && contracts.length > 0 && contracts.every(contract => contract.encoderPass));
      return connection;
    };
  }
  const qualityRetryService = createQualityRetryService(database, qualityControlRepository, encoderPassService);
  const recoveryProgress = createRecoveryProgressService(database, {getVerifiedQueueCompletion:qualityControlRepository.getVerifiedQueueCompletion});
  const recoveryNotifications = createRecoveryNotificationService(database, { snapshot: () => recoveryProgress.summary(true), notifications: operationsRepository });
  // One /proc/mdstat reader: an unreadable file (not a missing one) is warned about once.
  const readArrayStateOnce = createArrayStateReader({ warn: (message) => console.warn(message) });
  const tdarrAutomationService = tdarrClient && tdarrQueueService ? createTdarrAutomationService({
    postersFor: (mediaIds) => {
      const ids = mediaIds.filter(id => Number.isSafeInteger(id)).slice(0, 50);
      if (!ids.length) return new Map();
      const rows = database.prepare(`SELECT id, poster_url AS posterUrl FROM media_items WHERE id IN (${ids.map(() => "?").join(",")})
        AND poster_url IS NOT NULL AND LENGTH(TRIM(poster_url)) > 0`).all(...ids) as Array<{ id: number; posterUrl: string }>;
      return new Map(rows.map(row => [row.id, row.posterUrl]));
    },
    qualityRetries: qualityRetryService,
    recoveryProgress,
    enabled: config.tdarrAutoQueueEnabled,
    intervalMs: config.tdarrAutoQueueIntervalMs,
    batchSize: config.tdarrAutoQueueBatchSize,
    maxActive: config.tdarrAutoQueueMaxActive,
    minimumFreeBytes: config.tdarrMinFreeBytes,
    singleJobStorageReserve: true,
    // Admission gate: a downed data disk admits no new conversion (off Unraid: unknown, never blocks).
    getArrayState: readArrayStateOnce,
    getStorageCapacity: config.tdarrStoragePath ? createStorageCapacityReader({
      storagePath: config.tdarrStoragePath,
      allocationPath: join(dirname(config.qualityReportPath), "storage-allocation.json"),
    }) : undefined,
    client: tdarrClient,
    queueService: tdarrQueueService,
    operationsRepository,
    qualityControlRepository,
    getQualityWorkspace: () => qualityWorkspaceService.getCurrentWorkspace(),
    getMediaItems: (selector) => selector?.ids ? mediaRepository.listByIds(selector.ids) : mediaRepository.listAll(),
    getForecast: () => {
      const snapshot = statisticsService.get();
      return {
        ...processingActivity(database),
        retained: snapshot.processing.preserved,
        completed: snapshot.processing.completed,
        verifiedConversions: snapshot.processing.verifiedConversions,
        sourceBytes: snapshot.processing.sourceBytes,
        outputBytes: snapshot.processing.outputBytes,
        savedBytes: snapshot.processing.savedBytes,
        savingPercent: snapshot.processing.averageSavingPercent,
      };
    },
  }) : null;
  // The report import parses a multi-megabyte file and writes tens of thousands
  // of assessments, all synchronously. Doing that here would delay listen(), and
  // until the port is open no health probe can be answered at all - which is
  // exactly how a healthy container came to be declared unhealthy. It now runs
  // after the server listens, owned by importQualityReport below.
  const sourceAutopilotService = createSourceAutopilotService({
    operationsRepository,
    qualityControlRepository,
    reportStore: qualityReportStore,
    getMediaItems: (selector) => selector?.ids ? mediaRepository.listByIds(selector.ids) : mediaRepository.listAll(),
    searchSourceMedia: (source, externalMediaId, instanceId) => (source === "sonarr" ? sonarrClients : radarrClients).searchMedia!(externalMediaId, instanceId),
  });
  database.pragma("optimize");
  const coordinator = createSyncCoordinator();
  const webhookSyncDispatcher = createWebhookSyncDispatcher({
    coordinator,
    service: webhookSyncService,
    onError: (source, error) => {
      logBackgroundError(`${source === "radarr" ? "Radarr" : "Sonarr"} webhook sync failed`, error);
    },
  });
  let syncRunning = false;
  let manualSyncQueued = false;
  const runFullSync = async (trigger: SyncTrigger) => {
    const startedAt = new Date().toISOString();
    const runId = operationsRepository.startSyncRun(trigger, startedAt);
    syncRunning = true;
    try {
      const result = await fullSyncService.run();
      qualityWorkspaceService.refresh();
      statisticsService.refresh();
      applySyncResultToHealth(health, result);
      operationsRepository.finishSyncRun(runId, {
        completedAt: new Date().toISOString(), importedCount: result.importedCount, warnings: result.warnings,
      });
      const summary = mediaRepository.getSummary();
      const sizes = mediaRepository.getConversionInsightStats();
      operationsRepository.saveSnapshot({
        capturedAt: result.fetchedAt, ...summary, totalSizeBytes: sizes.totalSizeBytes,
        backlogSizeBytes: sizes.prioritySizeBytes,
      });
      operationsRepository.reconcileSourceUpgradeRequests(new Date().toISOString());
      const notificationRules = operationsRepository.getNotificationRules();
      if (notificationRules.backlogCountThreshold !== null && summary.nonAv1 >= notificationRules.backlogCountThreshold) {
        operationsRepository.addNotification(backlogThresholdNotification(summary.nonAv1, notificationRules.backlogCountThreshold, new Date().toISOString()));
      }
      const degraded = result.warnings.length > 0 ? syncDegradedNotification(result.warnings, new Date().toISOString()) : null;
      // This sync succeeded: earlier sync failures, and warnings it no longer reports, are resolved (kept as history).
      operationsRepository.resolveSyncNotifications({ startedAt, resolvedAt: new Date().toISOString(), currentDegradedMessage: degraded?.message ?? null });
      if (degraded) operationsRepository.addNotification(degraded);
      // As before, also after every successful full sync; the daily schedule
      // covers the time Sonarr or Radarr is down.
      pruneOperationalHistory({ webhookEventRepository, operationsRepository, retention: config.retention });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Onbekende fout bij de volledige sync";
      operationsRepository.finishSyncRun(runId, { completedAt: new Date().toISOString(), error: message });
      if (operationsRepository.getNotificationRules().syncFailureEnabled) operationsRepository.addNotification(syncFailedNotification(message, new Date().toISOString()));
      throw error;
    } finally {
      syncRunning = false;
    }
  };
  const scheduler = createScheduler({
    intervalMs: config.fullResyncIntervalMs,
    run: async () => coordinator.runExclusive(() => runFullSync("scheduled")),
    onError: (error) => {
      const message = applySyncErrorToHealth(health, error);
      console.error(`Scheduled full sync failed: ${message}`);
    },
  });
  const databaseMaintenance = createDatabaseMaintenance(database);
  const {
    processingHistory, processingHistoryScheduler, tdarrMonitorScheduler, tdarrAutomationScheduler, sourceAutopilotScheduler,
    backupScheduler, databaseMaintenanceScheduler, operationalHistoryPruneScheduler,
  } = createRuntimeSchedules({
    config, tdarrClient, tdarrQueueService, tdarrAutomationService, sourceAutopilotService, backupService,
    operationsRepository, webhookEventRepository, recoveryNotifications, databaseMaintenance,
  });
  let cancelStartupMaintenance: (() => void) | null = null;
  const qualityImport = createQualityImportController({
    database,
    qualityReportStore,
    qualityControlRepository,
    retentionCount: config.qualityScanRetentionCount,
    startupTimings,
    onImported: (kind) => {
      qualityWorkspaceService.refresh();
      // The statistics carry the workspace summary: compute them once that refresh is done, so a
      // single run holds both. A confirmed unchanged report computes them only when an input moved.
      void qualityWorkspaceService.whenRefreshed().then(() => {
        if (kind === "confirmed") statisticsService.refreshIfChanged();
        else statisticsService.refresh();
      });
    },
    isShuttingDown: () => shutdownPromise !== null,
    afterImportWrite: () => {
      try {
        databaseMaintenance.checkpointAfterWrite();
      } catch (error) {
        logBackgroundError("WAL checkpoint after quality import failed", error);
      }
    },
  });
  const importQualityReport = () => qualityImport.importQualityReport();
  const qualitySnapshotScheduler = createScheduler({
    intervalMs: 60_000,
    // Submitting work stays tied to a genuinely new report, exactly as before
    // this import moved off the startup path.
    run: async () => {
      if (await importQualityReport()) await tdarrAutomationService?.run();
    },
    onError: (error) => logBackgroundError("Quality snapshot import failed", error),
  });
  // Every periodic job, in start order; shutdown stops them in the same order.
  const backgroundSchedulers = [scheduler, tdarrMonitorScheduler, processingHistoryScheduler, tdarrAutomationScheduler, sourceAutopilotScheduler, backupScheduler, qualitySnapshotScheduler, databaseMaintenanceScheduler, operationalHistoryPruneScheduler]
    .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
  let shutdownRuntime: ServerRuntime["shutdown"] | null = null;
  let restartRequested = false;
  const conversionLedgerRepository = sharedConversionLedgerRepository(database);

  const integrationStatus = createRuntimeIntegrations({ database, config, readSecret, tdarrClient });

  const integrityRoots = config.tdarrPathMappings.map(mapping => mapping.from);
  const libraryIntegrity = createLibraryIntegrityService(database, (input, signal, onProgress) =>
    readLibraryIntegrity(input, { root: config.tdarrStoragePath, canonicalPrefixes: integrityRoots, signal, onProgress }));
  const app = createApp({
    libraryIntegrity,
    integrityStartBlocker: () => {
      if (!config.tdarrStoragePath || !integrityRoots.length) return "De mediamap is nog niet geconfigureerd.";
      if (shutdownPromise) return "Het dashboard wordt afgesloten.";
      const array = readArrayStateOnce();
      return array.known && !array.dataHealthy ? "De array is niet volledig beschikbaar. Wacht met controleren tot de dataschijven weer in orde zijn." : null;
    },
    conversionLedgerRepository,
    codecLab: createCodecLabStore(join(dirname(config.sqlitePath), "codec-lab-results")),
    // Requests never wait on an import: the runtime owns it and already knows
    // which report it holds, so an unchanged report costs nothing here.
    syncQualityReport: () => { void importQualityReport().catch((error) => logBackgroundError("Quality report import failed", error)); },
    artworkCacheDir: config.artworkCacheDir,
    health,
    listDashboard: createDashboardLister({
      mediaRepository,
      syncStateRepository,
      webhookEventRepository,
      frontendPollMs: config.frontendPollMs,
      fullResyncIntervalMs: config.fullResyncIntervalMs,
    }),
    platformReadModel,
    qualityReportStore,
    remuxAdviceStore: createRemuxAdviceStore(config.remuxAdvicePath),
    releaseEstimateService: createReleaseEstimateService({
      db: database, qualityReport: qualityReportStore, mapAuditPath: (path) => mapMediaPath(path, config.qualityPathMappings) ?? path,
    }),
    qualityControlRepository,
    qualityWorkspaceService,
    qualityIntelligenceService,
    qualityActivityService,
    statisticsService,
    libraryWallService,
    handleTdarrQualityResult: createTdarrQualityResultHandler(qualityControlRepository, {
      record: qualityRetryService.record,
      mapSourcePath: (path) => mapMediaPath(path, tdarrToCanonicalPathMappings) ?? path,
      onRecorded: (result) => {
        if (result.preservationReason) {
          operationsRepository.reconcileTdarrQueuePreservation(
            result.sourcePath,
            result.externalRunId,
            result.preservationReason,
            result.preservationDetail ?? null,
            new Date().toISOString(),
          );
        }
        // Coalesced: a burst of reporter results rebuilds the workspace once.
        qualityWorkspaceService.requestRefresh();
      },
    }),
    handleTdarrRetryPlan: (payload) => {
      const input = payload as { sourcePath: string; sourceFingerprint: string; sourceSizeBytes: number; reanalysisPolicy?: string };
      const state = tdarrAutomationService?.getAdmissionState();
      return qualityRetryService.plan(mapMediaPath(input.sourcePath, tdarrToCanonicalPathMappings) ?? input.sourcePath,
        input.sourceFingerprint, input.sourceSizeBytes, Boolean(state?.enabled && state.maintenanceActive), input.reanalysisPolicy);
    },
    handleTdarrPreservationHistory: createTdarrPreservationHistoryHandler(qualityControlRepository, {
      mapSourcePath: (path) => mapMediaPath(path, tdarrToCanonicalPathMappings) ?? path,
      onRecorded: (result) => {
        operationsRepository.reconcileTdarrQueuePreservation(
          result.sourcePath,
          result.externalRunId,
          result.preservationReason,
          result.preservationDetail,
          new Date().toISOString(),
        );
        qualityWorkspaceService.requestRefresh();
      },
    }),
    frontendDistPath: resolveFrontendDistPath({
      configuredPath: config.frontendDistPath,
    }),
    security: {
      appAccessToken,
      secureCookies: config.appEnv === "production" || config.publicBaseUrl?.startsWith("https://") === true,
      sessionStore: createSqliteSessionStore(database),
      sessionTtlMs: config.sessionTtlMs,
      sessionMaxLifetimeMs: config.sessionMaxLifetimeMs,
      rememberedSessionTtlMs: config.rememberedSessionTtlMs,
      rememberedSessionMaxLifetimeMs: config.rememberedSessionMaxLifetimeMs,
      trustedProxyHops: config.trustedProxyHops,
      webhookRateLimitPerMinute: config.webhookRateLimitPerMinute,
      webhookSharedSecret,
    },
    operations: {
      repository: operationsRepository,
      backupService,
      integrations: integrationStatus,
      restartProcess: () => {
        if (restartRequested) return;
        restartRequested = true;

        setImmediate(() => {
          if (!shutdownRuntime) {
            console.error("Restore restart requested before runtime shutdown was initialized");
            process.exitCode = 1;
            return;
          }

          void shutdownRuntime().then((result) => {
            process.exitCode = result.timedOut ? 1 : 0;
          }).catch((error) => {
            const message = error instanceof Error ? error.message : "Unknown restart error";
            console.error(`Restore restart failed: ${message}`);
            process.exitCode = 1;
          });
        });
      },
      queueManualSync: () => {
        if (manualSyncQueued || syncRunning) return false;
        manualSyncQueued = true;
        void coordinator.runExclusive(() => runFullSync("manual"))
          .catch((error) => logBackgroundError("Manual full sync failed", error))
          .finally(() => { manualSyncQueued = false; });
        return true;
      },
      syncRunning: () => manualSyncQueued || syncRunning,
      securityPosture: {
        accessTokenConfigured: Boolean(appAccessToken),
        webhookSecretConfigured: Boolean(webhookSharedSecret),
        publicBaseUrlConfigured: Boolean(config.publicBaseUrl),
        tlsConfigured: config.publicBaseUrl?.startsWith("https://") === true,
        reverseProxyConfigured: Boolean(config.publicBaseUrl),
      },
      conversionWebhookUrl: config.conversionWebhookUrl,
      processingHistory,
      tdarr: tdarrClient && tdarrQueueService ? { client: tdarrClient, queueService: tdarrQueueService, automation: tdarrAutomationService, qualityRetries: qualityRetryService, encoderPasses: encoderPassService, recoveryProgress,
        sourceExists: createSourceFileExistence(config.tdarrStoragePath, config.tdarrPathMappings.map(mapping => mapping.from)),
        // Read only. It guards the recovery review, gates the manual conversion handoff
        // (before preflight and again before the claim) and feeds the "array" condition and
        // alert dedupe of GET /tdarr. Off Unraid the file is absent: unknown, nothing is gated.
        arrayState: readArrayStateOnce } : null,
      sourceAutopilot: sourceAutopilotService,
      // After the startup sync has had its turn; a failed warm-up is logged and otherwise ignored.
      // Never under test, and skipped once shutdown has started.
      recoveryReviewWarmupMs: process.env.NODE_ENV === "test" ? null : 120_000,
      isShuttingDown: () => shutdownPromise !== null,
      prepareQualitySummary: () => qualityReportStore.prepareProcessingOutcomes({ background: true }),
      getConversionEligibility: (mediaId) => {
        const normal = qualityControlRepository.getConversionEligibility(mediaId);
        if (normal.eligible || !qualityRetryService.operatorReassessment(mediaId)) return normal;
        return { ...normal, eligible: true, reason: "Eenmalige handmatige herbeoordeling met de bijgewerkte kwaliteitszoekgrenzen; broncontrole geslaagd." };
      },
      getQualitySummary: getUnifiedQualitySummary,
      resolveQualityReportItem: (reportItemId) => {
        const linked = qualityControlRepository.getItemsByReportItemIds([reportItemId])[0];
        const report = qualityReportStore.findById(reportItemId);
        return linked ? { mediaId: linked.mediaId, workflowState: linked.workflowState, recommendation: linked.recommendation, decisionCode: report?.decision.code ?? null, sourceDispositionCode: report?.sourceDisposition.code ?? null } : null;
      },
      searchSourceMedia: (source, externalMediaId, instanceId) => (source === "sonarr" ? sonarrClients : radarrClients).searchMedia!(externalMediaId, instanceId),
      getMediaItems: (selector) => selector?.ids ? mediaRepository.listByIds(selector.ids) : mediaRepository.listAll(),
      sourceInstances: [
        ...config.sonarrInstances.map((instance) => ({ id: `sonarr-${instance.id}`, kind: "sonarr" as const, label: instance.label, enabled: true })),
        ...config.radarrInstances.map((instance) => ({ id: `radarr-${instance.id}`, kind: "radarr" as const, label: instance.label, enabled: true })),
      ],
    },
    handleRadarrWebhook: (payload) => {
      return webhookSyncDispatcher.dispatch("radarr", payload);
    },
    handleSonarrWebhook: (payload) => {
      return webhookSyncDispatcher.dispatch("sonarr", payload);
    },
  });
  let listeningServer: HttpServer | null = null;
  let deliveryTimer: NodeJS.Timeout | undefined;
  let shutdownPromise: Promise<RuntimeShutdownResult> | null = null;
  let databaseClosed = false;

  const shutdown: ServerRuntime["shutdown"] = (options = {}) => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    const server = listeningServer;
    listeningServer = null;
    const httpShutdown = beginHttpShutdown(server);

    clearInterval(deliveryTimer);
    cancelStartupMaintenance?.();
    for (const backgroundScheduler of backgroundSchedulers) backgroundScheduler.stop();

    shutdownPromise = (async () => {
      let timedOut: boolean;

      try {
        const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
        const startedAt = Date.now();
        let httpCompleted = false;

        try {
          httpCompleted = await waitWithinDeadline(httpShutdown, timeoutMs);
        } finally {
          // Active requests may enqueue work until the HTTP server has
          // finished closing. Seal both intake paths only after that point.
          webhookSyncDispatcher.stopAccepting();
          coordinator.stopAccepting();
        }

        timedOut = !httpCompleted;

        if (!timedOut) {
          const remainingMs = Math.max(0, timeoutMs - (Date.now() - startedAt));
          timedOut = !(await waitWithinDeadline(Promise.all([
            coordinator.waitForIdle(),
            // Import/retention also owns SQLite, outside the Arr coordinator.
            // Drain it before closing the connection, even if the import fails.
            qualityImport.inFlight?.catch(() => undefined),
          ]).then(() => undefined), remainingMs));
        }

        if (timedOut) {
          server?.closeAllConnections();
        }
      } finally {
        await libraryIntegrity.shutdown();
        await qualityWorkspaceService.close();
        await statisticsService.close();
        if (!databaseClosed) {
          database.close();
          databaseClosed = true;
        }
      }

      return { timedOut };
    })();

    return shutdownPromise;
  };
  shutdownRuntime = shutdown;

  startupTimings.constructMs = Date.now() - constructStartedAt;
  console.info(`Server runtime constructed in ${startupTimings.constructMs} ms`);

  return {
    app,
    health,
    port: config.port,
    importQualityReport,
    startupTimings,
    get qualityReportImported(): boolean {
      return qualityImport.imported;
    },
    notifyStartupNotReady(message: string): void {
      operationsRepository.addNotification({ kind: "startup-not-ready", severity: "critical", title: "Dashboard is na de start niet klaar",
        message: `De startsynchronisatie bleef mislukken; de geplande resync neemt het over. Laatste fout: ${message}`, createdAt: new Date().toISOString() });
    },
    async runStartupSync(): Promise<void> {
      health.status = "starting";
      health.lastError = null;
      health.warnings = [];

      const startedAt = Date.now();
      try {
        await coordinator.runExclusive(() => runFullSync("startup"));
        startupTimings.startupSyncMs ??= Date.now() - startedAt;
        console.info(`Startup full sync took ${Date.now() - startedAt} ms`);
      } catch (error) {
        startupTimings.startupSyncMs ??= Date.now() - startedAt;
        applySyncErrorToHealth(health, error);
        throw error;
      }
    },
    startScheduledResync() {
      if (ollamaClient?.delivery && !deliveryTimer) {
        const recover = () => void qualityIntelligenceService.recover().catch(() => console.warn("Quality delivery recovery postponed"));
        recover();
        deliveryTimer = setInterval(recover, 15000);
        deliveryTimer.unref();
      }
      for (const backgroundScheduler of backgroundSchedulers) backgroundScheduler.start();
      // Restarts can come more often than once a day; prune once now as well.
      void operationalHistoryPruneScheduler.triggerNow();
      // The daily maintenance timer first fires 24 h after start; restarts can
      // come sooner, so run it once a few minutes after startup as well, after
      // any running quality import.
      cancelStartupMaintenance ??= scheduleStartupMaintenance({
        run: () => databaseMaintenanceScheduler.triggerNow(),
        activeImport: () => qualityImport.inFlight,
        isStopped: () => shutdownPromise !== null || !database.open,
        onError: (error) => logBackgroundError("Database maintenance failed", error),
      });
      // The Tdarr problem list (recent jobs plus their reports) is cached with
      // stale-while-revalidate; read it once now so the first page view after a
      // restart does not wait for it. Read-only.
      void tdarrClient?.getRuntime?.().catch(() => undefined);
      // Same for the quality page: load the outcome snapshot and build the
      // projection once, instead of in the first request after a restart.
      void qualityReportStore.prepareProcessingOutcomes().then(() => qualityReportStore.getDecisionSummary()).catch(() => undefined);
    },
    stopScheduledResync() {
      clearInterval(deliveryTimer);
      deliveryTimer = undefined;
      cancelStartupMaintenance?.();
      for (const backgroundScheduler of backgroundSchedulers) backgroundScheduler.stop();
    },
    listen(portOverride) {
      if (shutdownPromise) {
        throw new Error("Cannot listen after shutdown has started");
      }

      if (listeningServer) {
        return listeningServer;
      }

      const listenPort = portOverride ?? config.port;
      listeningServer = app.listen(listenPort, config.listenHost, () => {
        console.log(`Media Codec Dashboard backend listening on ${config.listenHost}:${listenPort}`);
      });
      return listeningServer;
    },
    shutdown,
  };
}

export async function startServer(): Promise<ServerRuntime> {
  dotenv.config();

  const runtime = createServerRuntime();
  runtime.listen();
  runtime.startScheduledResync();

  let signalShutdownStarted = false;

  // Listening first, importing after: the container can answer its health probe
  // while this work runs.
  // Keep report import and the initial Arr refresh ordered.  Both mutate the
  // generation data used by the stale guard; running them concurrently could
  // bind a scan to a half-refreshed library snapshot.
  void (async () => {
    try {
      await runtime.importQualityReport();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown quality report error";
      console.error(`Quality report import failed: ${message}`);
    }
    let lastStartupError = "onbekend";
    const settled = await runStartupSyncWithRetry({
      run: () => runtime.runStartupSync(),
      isSettled: () => runtime.health.status === "ready" || runtime.health.status === "degraded",
      isStopped: () => signalShutdownStarted,
      onFailure: (attempt, message, nextDelayMs) => {
        lastStartupError = message;
        console.error(`Startup full sync failed (attempt ${attempt}): ${message}${nextDelayMs === null ? "; scheduled resync takes over" : `; retrying in ${Math.round(nextDelayMs / 1000)} s`}`);
      },
    });
    if (!settled && !signalShutdownStarted) runtime.notifyStartupNotReady(lastStartupError);
  })();
  const shutdown = async (signal: string) => {
    if (signalShutdownStarted) {
      return;
    }

    signalShutdownStarted = true;
    console.log(`Received ${signal}; shutting down`);
    try {
      const result = await runtime.shutdown();

      if (result.timedOut) {
        console.error("Graceful shutdown deadline exceeded; active connections were closed");
        process.exitCode = 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown shutdown error";
      console.error(`Graceful shutdown failed: ${message}`);
      process.exitCode = 1;
    }
  };
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  return runtime;
}

if (require.main === module) {
  void startServer();
}
