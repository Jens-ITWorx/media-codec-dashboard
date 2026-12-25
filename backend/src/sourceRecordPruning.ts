import { createDatabaseConnection } from "./db/connection";
import { countWords } from "./domain/dutchCount";
import { type MediaSource } from "./repositories/mediaRepository";

/** What a webhook says was deleted at the source: these titles, or every episode of a series. */
export type SourceDeletion = { externalMediaIds: string[]; seriesExternalId: string | null };
/** `kept`: the stored titles that stay because the source returned none at all; 0 in every other case. */
export type PruneOutcome = { removed: number; kept: number };
export type PruneSourceRecords = (source: MediaSource, retainedExternalIds: string[], instanceId?: string, deletion?: SourceDeletion | null) => PruneOutcome;

/** Warning for the operator when a source returned nothing while titles of it are stored. */
export function emptyAnswerWarning(source: MediaSource, instanceId: string, kept: number): string {
  const name = source === "sonarr" ? "Sonarr" : "Radarr";
  return `[${source}/${instanceId}] Geen enkele titel ontvangen; ${countWords(kept, "bekende titel is", "bekende titels zijn")} behouden. Controleer in ${name} of de mediamap bereikbaar is en of de bestanden er nog staan.`;
}

/**
 * Removes the titles a source no longer lists. A source that lists nothing at all is no proof that everything is gone:
 * Sonarr and Radarr answer the same way when their media folder is unreachable, and removing a title takes its queue
 * history and decisions along. The titles then stay, unless a webhook reported the deletion of every one of them.
 */
export function createPruneSourceRecords(database: ReturnType<typeof createDatabaseConnection>): PruneSourceRecords {
  database.exec(`
    CREATE TEMP TABLE IF NOT EXISTS retained_external_ids (
      external_media_id TEXT PRIMARY KEY
    )
  `);

  const clearTempTableStatement = database.prepare("DELETE FROM retained_external_ids");
  const insertRetainedIdStatement = database.prepare(`
    INSERT OR IGNORE INTO retained_external_ids (external_media_id)
    VALUES (?)
  `);
  const storedStatement = database.prepare(`SELECT external_media_id AS externalMediaId, series_external_id AS seriesExternalId
    FROM media_items WHERE source = ? AND instance_id = ?`);
  const deleteAllForSourceStatement = database.prepare("DELETE FROM media_items WHERE source = ? AND instance_id = ?");
  const pruneMissingStatement = database.prepare(`
    DELETE FROM media_items
    WHERE source = ?
      AND instance_id = ?
      AND NOT EXISTS (
        SELECT 1
        FROM retained_external_ids
        WHERE retained_external_ids.external_media_id = media_items.external_media_id
      )
  `);

  const pruneTransaction = database.transaction((source: MediaSource, retainedExternalIds: string[], instanceId: string, deletion: SourceDeletion | null): PruneOutcome => {
    if (retainedExternalIds.length === 0) {
      const stored = storedStatement.all(source, instanceId) as Array<{ externalMediaId: string; seriesExternalId: string | null }>;
      const deleted = new Set(deletion?.externalMediaIds);
      const explained = stored.every((title) => deleted.has(title.externalMediaId)
        || (title.seriesExternalId !== null && title.seriesExternalId === deletion?.seriesExternalId));
      return explained
        ? { removed: deleteAllForSourceStatement.run(source, instanceId).changes, kept: 0 }
        : { removed: 0, kept: stored.length };
    }

    clearTempTableStatement.run();

    for (const retainedExternalId of retainedExternalIds) {
      insertRetainedIdStatement.run(retainedExternalId);
    }

    const removed = pruneMissingStatement.run(source, instanceId).changes;
    clearTempTableStatement.run();
    return { removed, kept: 0 };
  });

  return (source, retainedExternalIds, instanceId = "default", deletion = null) =>
    pruneTransaction(source, retainedExternalIds, instanceId, deletion);
}
