import { createDatabaseConnection } from "./db/connection";
import { type MediaSource } from "./repositories/mediaRepository";

export function createPruneSourceRecords(database: ReturnType<typeof createDatabaseConnection>) {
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

  const pruneTransaction = database.transaction((source: MediaSource, retainedExternalIds: string[], instanceId: string) => {
    if (retainedExternalIds.length === 0) {
      return deleteAllForSourceStatement.run(source, instanceId).changes;
    }

    clearTempTableStatement.run();

    for (const retainedExternalId of retainedExternalIds) {
      insertRetainedIdStatement.run(retainedExternalId);
    }

    const changed = pruneMissingStatement.run(source, instanceId).changes;
    clearTempTableStatement.run();
    return changed;
  });

  return (source: MediaSource, retainedExternalIds: string[], instanceId = "default") => {
    return pruneTransaction(source, retainedExternalIds, instanceId);
  };
}
