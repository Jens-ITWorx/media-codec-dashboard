import type { DatabaseConnection } from "../db/connection";
import type { MediaSource } from "./mediaRepository";

export type WebhookEventStatus = "failed" | "pending" | "processed";

export type WebhookEventRecord = {
  id: number;
  source: MediaSource;
  eventType: string;
  externalId: string;
  mediaTitle: string | null;
  mediaPath: string | null;
  receivedAt: string;
  processedAt: string | null;
  status: WebhookEventStatus;
};

export type WebhookEventInput = Omit<WebhookEventRecord, "id" | "mediaTitle" | "mediaPath">
  & Partial<Pick<WebhookEventRecord, "mediaTitle" | "mediaPath">>;

export type WebhookEventUpdate = Pick<WebhookEventRecord, "processedAt" | "status">;

type WebhookEventRow = {
  id: number;
  source: MediaSource;
  event_type: string;
  external_id: string;
  media_title: string | null;
  media_path: string | null;
  received_at: string;
  processed_at: string | null;
  status: WebhookEventStatus;
};

function mapRow(row: WebhookEventRow): WebhookEventRecord {
  return {
    id: row.id,
    source: row.source,
    eventType: row.event_type,
    externalId: row.external_id,
    mediaTitle: row.media_title,
    mediaPath: row.media_path,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
    status: row.status,
  };
}

export function createWebhookEventRepository(database: DatabaseConnection) {
  const insertStatement = database.prepare(`
    INSERT INTO webhook_events (
      source,
      event_type,
      external_id,
      media_title,
      media_path,
      received_at,
      processed_at,
      status
    ) VALUES (
      @source,
      @eventType,
      @externalId,
      @mediaTitle,
      @mediaPath,
      @receivedAt,
      @processedAt,
      @status
    )
  `);

  const findByIdStatement = database.prepare(`
    SELECT
      id,
      source,
      event_type,
      external_id,
      media_title,
      media_path,
      received_at,
      processed_at,
      status
    FROM webhook_events
    WHERE id = ?
  `);

  const updateStatement = database.prepare(`
    UPDATE webhook_events
    SET
      processed_at = @processedAt,
      status = @status
    WHERE id = @id
  `);

  const listStatement = database.prepare(`
    SELECT
      id,
      source,
      event_type,
      external_id,
      media_title,
      media_path,
      received_at,
      processed_at,
      status
    FROM webhook_events
    ORDER BY id ASC
  `);

  return {
    record(input: WebhookEventInput): WebhookEventRecord {
      const result = insertStatement.run({ ...input, mediaTitle: input.mediaTitle ?? null, mediaPath: input.mediaPath ?? null });
      const row = findByIdStatement.get(result.lastInsertRowid) as WebhookEventRow | undefined;

      if (!row) {
        throw new Error("Failed to read back inserted webhook event");
      }

      return mapRow(row);
    },

    updateProcessingState(id: number, update: WebhookEventUpdate): void {
      const result = updateStatement.run({
        id,
        processedAt: update.processedAt,
        status: update.status,
      });

      if (result.changes === 0) {
        throw new Error(`Webhook event not found: ${id}`);
      }
    },

    /** Ends events still waiting from before `before`: a restart cut their processing off, and a full read of the source has caught up. */
    finishInterrupted(source: WebhookEventInput["source"], before: string, processedAt: string): number {
      return database.prepare(`
        UPDATE webhook_events SET status = 'processed', processed_at = ? WHERE status = 'pending' AND source = ? AND received_at < ?
      `).run(processedAt, source, before).changes;
    },

    listAll(): WebhookEventRecord[] {
      return listStatement.all().map((row) => mapRow(row as WebhookEventRow));
    },

    pruneToLimit(limit: number): number {
      const result = database.prepare(`
        DELETE FROM webhook_events
        WHERE id NOT IN (SELECT id FROM webhook_events ORDER BY id DESC LIMIT ?)
      `).run(limit);
      return result.changes;
    },
  };
}
