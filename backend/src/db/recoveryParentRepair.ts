import type { DatabaseConnection } from "./connection";

/**
 * Clears the parent of a recovery request whose retry attempt no longer exists.
 *
 * The application never deletes retry attempts and enforces the reference, but
 * attempts removed outside it left requests pointing at nothing. One such row
 * fails every database backup's foreign key check, so no backup survives. The
 * parent is only read to find that attempt, which already yields nothing; the
 * request itself, its attempt number and its outcome stay as they are.
 * Returns how many requests were cleared.
 */
export function repairDanglingRecoveryParents(database: DatabaseConnection): number {
  return database.prepare(`
    UPDATE quality_recovery_requests SET parent_run_id = NULL
    WHERE parent_run_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM quality_retry_attempts attempt
        WHERE attempt.external_run_id = quality_recovery_requests.parent_run_id
      )
  `).run().changes;
}
