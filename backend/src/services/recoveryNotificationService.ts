import type { DatabaseConnection } from "../db/connection";
import { recoveryNotificationMessage } from "../domain/operationalNotifications";
import type { createOperationsRepository } from "../repositories/operationsRepository";
import type { RecoveryProgressItem } from "./recoveryProgressService";

type Previous = { outcome: string; run_id: string | null };
/** Scheduled observer only. GET/read projections never emit notifications. */
export function createRecoveryNotificationService(db: DatabaseConnection, deps: {
  snapshot: () => { items: RecoveryProgressItem[] };
  notifications: Pick<ReturnType<typeof createOperationsRepository>, "addNotification">;
  now?: () => string;
}) {
  const observerStartedAt = deps.now?.() ?? new Date().toISOString();
  const previous = db.prepare("SELECT outcome,run_id FROM recovery_notification_state WHERE request_id=?");
  const save = db.prepare(`INSERT INTO recovery_notification_state(request_id,outcome,run_id,last_seen_at) VALUES (?,?,?,?)
    ON CONFLICT(request_id) DO UPDATE SET outcome=excluded.outcome,run_id=excluded.run_id,last_seen_at=excluded.last_seen_at`);
  const publish = db.transaction(() => {
    const at = deps.now?.() ?? new Date().toISOString();
    const changes = { completed: [] as RecoveryProgressItem[], retained: [] as RecoveryProgressItem[], failed: [] as RecoveryProgressItem[] };
    for (const item of deps.snapshot().items) {
      const old = previous.get(item.requestId) as Previous | undefined;
      if (old?.outcome === item.outcome && old.run_id === item.runId) continue;
        const terminalOutcome = item.outcome === "completed" || item.outcome === "retained" || item.outcome === "failed" ? item.outcome : null;
        // Suppress terminal history that predates this observer, while still
        // catching a new request that starts and finishes between polls.
        if (terminalOutcome && item.runId && (old || Date.parse(item.createdAt) >= Date.parse(observerStartedAt))) changes[terminalOutcome].push(item);
      save.run(item.requestId, item.outcome, item.runId, at);
    }
    for (const outcome of ["completed", "retained", "failed"] as const) {
      const items = changes[outcome];
      if (!items.length) continue;
      const labels = { completed: "Herstel met kwaliteitsbewijs voltooid", retained: "Herstelde bronnen bewust behouden", failed: "Herstel vraagt opnieuw aandacht" };
      deps.notifications.addNotification({ kind: `recovery-${outcome}`, severity: outcome === "failed" ? "warning" : "info",
        title: labels[outcome], message: recoveryNotificationMessage(outcome, items.map(item => item.title)),
        createdAt: at });
    }
    return Object.fromEntries(Object.entries(changes).map(([key, items]) => [key, items.length]));
  });
  return { publish };
}
