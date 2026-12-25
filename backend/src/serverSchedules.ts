import type { createTdarrClient } from "./integrations/tdarrClient";
import type { createOperationsRepository } from "./repositories/operationsRepository";
import type { createWebhookEventRepository } from "./repositories/webhookEventRepository";
import type { createBackupService } from "./services/backupService";
import { createBackupSchedule } from "./services/backupSchedule";
import { type createDatabaseMaintenance, DATABASE_MAINTENANCE_INTERVAL_MS } from "./services/databaseMaintenance";
import { OPERATIONAL_HISTORY_PRUNE_INTERVAL_MS, pruneOperationalHistory } from "./services/operationalHistoryPruning";
import { createProcessingHistory } from "./services/processingHistory";
import type { createRecoveryNotificationService } from "./services/recoveryNotificationService";
import { createScheduler } from "./services/scheduler";
import type { createSourceAutopilotService } from "./services/sourceAutopilotService";
import type { createTdarrAutomationService } from "./services/tdarrAutomationService";
import type { createTdarrQueueService } from "./services/tdarrQueueService";
import { createTdarrReachabilityTracker } from "./services/tdarrReachability";
import { logBackgroundError } from "./serverRuntimeSupport";

type Retention = Parameters<typeof pruneOperationalHistory>[0]["retention"];

export type RuntimeScheduleDeps = {
  config: { tdarrAutoQueueIntervalMs: number; backupIntervalHours: number; retention: Retention };
  tdarrClient: ReturnType<typeof createTdarrClient> | null;
  tdarrQueueService: ReturnType<typeof createTdarrQueueService> | null;
  tdarrAutomationService: ReturnType<typeof createTdarrAutomationService> | null;
  sourceAutopilotService: ReturnType<typeof createSourceAutopilotService>;
  backupService: ReturnType<typeof createBackupService>;
  operationsRepository: ReturnType<typeof createOperationsRepository>;
  webhookEventRepository: ReturnType<typeof createWebhookEventRepository>;
  recoveryNotifications: ReturnType<typeof createRecoveryNotificationService>;
  databaseMaintenance: ReturnType<typeof createDatabaseMaintenance>;
};

/**
 * The periodic background jobs that only read their services: Tdarr monitoring and automation, the source
 * autopilot, backups, database maintenance and history pruning. The full sync and the quality report import
 * stay with the runtime, which owns their state.
 */
export function createRuntimeSchedules(deps: RuntimeScheduleDeps) {
  const { config, tdarrClient, tdarrQueueService, tdarrAutomationService, operationsRepository } = deps;
  const tdarrReachability = createTdarrReachabilityTracker({ notify: (notification) => { operationsRepository.addNotification(notification); } });
  const processingHistory = createProcessingHistory();
  // Read-only: one runtime read (workers and GPU telemetry) every 30 s keeps the hour-long processing line filled
  // while no page is open.
  const processingHistoryScheduler = tdarrClient?.getRuntime ? createScheduler({
    intervalMs: 30_000,
    run: async () => {
      const runtime = await tdarrClient.getRuntime!();
      processingHistory.record({ sampledAt: new Date().toISOString(), nodes: runtime.nodes ?? [], gpu: runtime.gpu ?? null });
    },
    onError: () => undefined,
  }) : null;
  const tdarrMonitorScheduler = tdarrQueueService ? createScheduler({
    intervalMs: 30_000,
    run: async () => {
      // refreshActive records per-item failures instead of throwing; the tracker
      // reads its counts to detect an unreachable Tdarr.
      tdarrReachability.observe(await tdarrQueueService.refreshActive());
      deps.recoveryNotifications.publish();
      await tdarrQueueService.enrichFailureCauses?.();
    },
    onError: (error) => logBackgroundError("Tdarr queue refresh failed", error),
  }) : null;
  const tdarrAutomationScheduler = tdarrAutomationService ? createScheduler({
    intervalMs: config.tdarrAutoQueueIntervalMs,
    run: () => tdarrAutomationService.run().then(() => undefined),
    onError: (error) => logBackgroundError("Automatic Tdarr handoff failed", error),
  }) : null;
  const sourceAutopilotScheduler = createScheduler({
    intervalMs: deps.sourceAutopilotService.getState().intervalMs,
    run: () => deps.sourceAutopilotService.run().then(() => undefined),
    onError: (error) => logBackgroundError("Source autopilot failed", error),
  });
  const backupIntervalMs = config.backupIntervalHours * 60 * 60 * 1000;
  const backupSchedule = createBackupSchedule({
    backups: deps.backupService,
    intervalMs: backupIntervalMs,
    notify: (notification) => { operationsRepository.addNotification(notification); },
  });
  const backupScheduler = createScheduler({
    intervalMs: backupIntervalMs,
    firstRunDelayMs: backupSchedule.firstRunDelayMs,
    run: backupSchedule.run,
    onError: (error) => logBackgroundError("Scheduled database backup failed", error),
  });
  // Daily planner statistics and WAL truncation; startup alone left a
  // long-running container with stale statistics and a WAL of hundreds of MB.
  const databaseMaintenanceScheduler = createScheduler({
    intervalMs: DATABASE_MAINTENANCE_INTERVAL_MS,
    run: () => { deps.databaseMaintenance.runDaily(); },
    onError: (error) => logBackgroundError("Database maintenance failed", error),
  });
  // Same retention as before, but no longer only after a successful full sync:
  // while Sonarr or Radarr is down these tables would otherwise keep growing.
  const operationalHistoryPruneScheduler = createScheduler({
    intervalMs: OPERATIONAL_HISTORY_PRUNE_INTERVAL_MS,
    run: () => { pruneOperationalHistory({ webhookEventRepository: deps.webhookEventRepository, operationsRepository, retention: config.retention }); },
    onError: (error) => logBackgroundError("Operational history pruning failed", error),
  });
  return {
    processingHistory,
    processingHistoryScheduler,
    tdarrMonitorScheduler,
    tdarrAutomationScheduler,
    sourceAutopilotScheduler,
    backupScheduler,
    databaseMaintenanceScheduler,
    operationalHistoryPruneScheduler,
  };
}
