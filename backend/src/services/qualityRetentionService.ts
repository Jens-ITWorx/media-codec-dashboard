import type { DatabaseConnection } from "../db/connection";

export type QualityRetentionResult = {
  completedRunsRemoved: number;
  abandonedRunsRemoved: number;
  assessmentsRemoved: number;
};

/**
 * Retire expired snapshots before reclaiming their rows in bounded transactions.
 * Only the newest complete snapshots feed readers. Retired scans must no longer
 * look complete while their rows are removed; interrupted cleanup is eligible
 * for the existing abandoned-import cleanup after its age threshold.
 */
export async function pruneQualityHistory(
  database: DatabaseConnection,
  keepCompletedScans: number,
  now = new Date(),
): Promise<QualityRetentionResult> {
  if (!Number.isInteger(keepCompletedScans) || keepCompletedScans < 2) {
    throw new Error("Quality scan retention must keep at least two complete snapshots");
  }

  const abandonedBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const retire = database.transaction(() => {
    // A confirmed unchanged report stands for the identical generations that
    // were not written (verified_count), so it takes as many retention places
    // as those copies would have taken. Without confirmations this keeps the
    // newest @keepCompletedScans scans, as before.
    const completed = database.prepare(`
      SELECT id FROM (
        SELECT id,
          SUM(1 + verified_count) OVER (ORDER BY generated_at DESC, imported_at DESC ROWS UNBOUNDED PRECEDING)
            - (1 + verified_count) AS newer_generations
        FROM quality_scan_runs
        WHERE completed_at IS NOT NULL
      )
      WHERE newer_generations >= @keepCompletedScans
    `).all({ keepCompletedScans }) as Array<{ id: string }>;
    const abandoned = database.prepare(`
      SELECT id FROM quality_scan_runs
      WHERE completed_at IS NULL AND imported_at < @abandonedBefore
    `).all({ abandonedBefore }) as Array<{ id: string }>;
    const retireScan = database.prepare("UPDATE quality_scan_runs SET completed_at = NULL WHERE id = ?");
    for (const scan of completed) retireScan.run(scan.id);
    return { completed, abandoned };
  });
  const { completed, abandoned } = retire();
  const nextRows = database.prepare("SELECT id FROM quality_assessments WHERE scan_run_id = ? LIMIT 100");
  const deleteRow = database.prepare("DELETE FROM quality_assessments WHERE id = ?");
  const deleteScan = database.prepare("DELETE FROM quality_scan_runs WHERE id = ? AND completed_at IS NULL");
  const deleteChunk = database.transaction((scanId: string) => {
    const startedAt = performance.now();
    let removed = 0;
    for (const row of nextRows.all(scanId) as Array<{ id: number }>) {
      removed += deleteRow.run(row.id).changes;
      if (performance.now() - startedAt >= 25) break;
    }
    return removed;
  });
  let assessmentsRemoved = 0;
  for (const scan of [...completed, ...abandoned]) {
    let removed: number;
    do {
      removed = deleteChunk(scan.id);
      assessmentsRemoved += removed;
      await new Promise<void>((resolve) => setImmediate(resolve));
    } while (removed > 0);
    deleteScan.run(scan.id);
  }
  // Full-table counts, cascading a whole report, VACUUM and planner maintenance
  // do not belong on the HTTP event loop after every import.
  return {
    completedRunsRemoved: completed.length,
    abandonedRunsRemoved: abandoned.length,
    assessmentsRemoved,
  };
}
