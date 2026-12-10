import type { Config } from "../config";
import type { createOperationsRepository } from "../repositories/operationsRepository";
import type { createWebhookEventRepository } from "../repositories/webhookEventRepository";

export const OPERATIONAL_HISTORY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Trims webhook events, sync runs, snapshots, notifications and the
 * integration audit to their configured retention. This used to run only at
 * the end of a successful full sync, so while Sonarr or Radarr was down these
 * tables grew without bound; it now runs on its own schedule.
 */
export function pruneOperationalHistory(deps: {
  webhookEventRepository: Pick<ReturnType<typeof createWebhookEventRepository>, "pruneToLimit">;
  operationsRepository: Pick<ReturnType<typeof createOperationsRepository>, "pruneHistory">;
  retention: Config["retention"];
}): { webhookEvents: number; history: number } {
  const { retention } = deps;
  const webhookEvents = deps.webhookEventRepository.pruneToLimit(retention.webhookEvents);
  const history = deps.operationsRepository.pruneHistory({
    syncRuns: retention.operationsHistory,
    snapshots: retention.snapshots,
    notifications: retention.operationsHistory,
    integrationAudit: retention.operationsHistory,
  });
  return { webhookEvents, history };
}
