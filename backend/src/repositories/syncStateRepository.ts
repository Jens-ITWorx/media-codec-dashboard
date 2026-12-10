import type { DatabaseConnection } from "../db/connection";

export type SyncStateStatus = "error" | "idle" | "running";

export type SyncStateRecord = {
  id: number;
  status: SyncStateStatus;
  lastFullSyncAt: string | null;
  lastEventAt: string | null;
  lastSuccessfulUpdateAt: string | null;
  lastError: string | null;
};

type SyncStateRow = {
  id: number;
  status: SyncStateStatus;
  last_full_sync_at: string | null;
  last_event_at: string | null;
  last_successful_update_at: string | null;
  last_error: string | null;
};

function mapRow(row: SyncStateRow): SyncStateRecord {
  return {
    id: row.id,
    status: row.status,
    lastFullSyncAt: row.last_full_sync_at,
    lastEventAt: row.last_event_at,
    lastSuccessfulUpdateAt: row.last_successful_update_at,
    lastError: row.last_error,
  };
}

export function createSyncStateRepository(database: DatabaseConnection) {
  const getStatement = database.prepare(`
    SELECT
      id,
      status,
      last_full_sync_at,
      last_event_at,
      last_successful_update_at,
      last_error
    FROM sync_state
    WHERE id = 1
  `);

  const saveStatement = database.prepare(`
    INSERT INTO sync_state (
      id,
      status,
      last_full_sync_at,
      last_event_at,
      last_successful_update_at,
      last_error
    ) VALUES (
      @id,
      @status,
      @lastFullSyncAt,
      @lastEventAt,
      @lastSuccessfulUpdateAt,
      @lastError
    )
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
      last_full_sync_at = excluded.last_full_sync_at,
      last_event_at = excluded.last_event_at,
      last_successful_update_at = excluded.last_successful_update_at,
      last_error = excluded.last_error
  `);

  return {
    get(): SyncStateRecord | null {
      const row = getStatement.get() as SyncStateRow | undefined;
      return row ? mapRow(row) : null;
    },

    save(record: SyncStateRecord): void {
      saveStatement.run(record);
    },
  };
}
