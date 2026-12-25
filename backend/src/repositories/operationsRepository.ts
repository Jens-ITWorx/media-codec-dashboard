import type { DatabaseConnection } from "../db/connection";
import { createStatementCache } from "../db/statementCache";
import { z } from "zod";
import { normalizeMediaPath } from "../domain/pathMappings";
import { countWords } from "../domain/dutchCount";
import { preservationMessage, type PreservationReasonCode } from "../domain/preservation";
import { DEFAULT_SEARCH_COOLDOWN_DAYS, isNewSource, type LibrarySource, type SourceBaseline } from "../domain/sourceUpgrades";
import { sharedConversionLedgerRepository } from "./conversionLedgerRepository";
import { processingActivity, processingTotals } from "./processingActivity";

export type SyncTrigger = "startup" | "scheduled" | "manual" | "webhook";
export type QueueDisposition = "planned" | "deferred" | "ignored";
export type ConversionBatchStatus = "previewed" | "submitting" | "submitted" | "failed" | "indeterminate";
export type ReconciledConversionBatchStatus = Extract<ConversionBatchStatus, "submitted" | "failed">;

export const INTERRUPTED_CONVERSION_DETAIL =
  "Submission interrupted by process restart; downstream acceptance is unknown";

export type ConversionBatch = {
  batchId: string;
  selectionHash: string;
  mediaIdsJson: string;
  status: ConversionBatchStatus;
  createdAt: string;
  updatedAt: string;
  detail: string | null;
  idempotencyKey: string;
  payloadJson: string | null;
  attemptCount: number;
  lastAttemptAt: string | null;
};

export type QueueDecision = {
  mediaId: number;
  disposition: QueueDisposition;
  note: string | null;
  updatedAt: string;
};

/**
 * True when the library item `m` no longer holds the file that handoff `q`
 * saw: another path, another size, or a file imported after the handoff. An
 * unknown library item or unknown values never count as a replacement.
 */
export const REPLACED_SINCE_HANDOFF_SQL = `COALESCE(m.id IS NOT NULL AND (m.path <> q.source_path COLLATE NOCASE
  OR (q.source_size_bytes IS NOT NULL AND m.size_bytes IS NOT NULL AND m.size_bytes <> q.source_size_bytes)
  OR COALESCE(julianday(m.last_imported_at) > julianday(q.submitted_at), 0)), 0)`;

export type TdarrQueueItemStatus ="submitted" | "scanning" | "queued" | "processing" | "completed" | "failed" | "unknown";
/** Every status the tdarr_queue_items CHECK constraint allows except the terminal 'completed' and 'failed'. */
export const ACTIVE_TDARR_QUEUE_STATUSES = ["submitted", "scanning", "queued", "processing", "unknown"] as const satisfies readonly Exclude<TdarrQueueItemStatus, "completed" | "failed">[];
const ACTIVE_TDARR_QUEUE_STATUS_SQL = ACTIVE_TDARR_QUEUE_STATUSES.map(status => `'${status}'`).join(", ");
export type SourceProblem = {
  queueItemId: number; mediaId: number; title: string; sourcePath: string; tdarrPath: string;
  reasonCode: "source-damaged" | "source-irregular"; summary: string; detail: string | null; action: string | null; failedAt: string;
};
export type TdarrTerminalOutcome = "retained" | "completed" | "failed";

export type TdarrAutomationSettings = {
  enabled: boolean;
  batchSize: number;
  maxActive: number;
  perCollectionLimit: number;
  maintenanceStart: string | null;
  maintenanceEnd: string | null;
  updatedAt: string | null;
};

export type SourceAutopilotSettings = {
  enabled: boolean;
  minimumPriority: number;
  maxSearchesPerRun: number;
  maxSearchesPerDay: number;
  cooldownDays: number;
  updatedAt: string | null;
};

export type TdarrQueueItem = {
  artwork?: { mediaId: number; path: string; posterUrl: string } | null;
  id: number;
  batchId: string;
  mediaId: number;
  externalRunId: string;
  title: string;
  sourcePath: string;
  tdarrPath: string;
  tdarrLibraryId: string;
  tdarrLibraryName: string;
  sourceSizeBytes: number | null;
  sourceCodec: string | null;
  status: TdarrQueueItemStatus;
  terminalOutcome: TdarrTerminalOutcome | null;
  tdarrStatus: string | null;
  submittedAt: string;
  lastCheckedAt: string | null;
  error: string | null;
  // Read-model only: a later handoff of the same media item that reached a
  // safe end state. The failed row itself stays failed as honest history.
  laterOutcome?: { queueItemId: number; outcome: "completed" | "retained"; at: string | null } | null;
  // Diagnostic cause from Tdarr's job report for a failed handoff; never changes status.
  failureCause?: { reasonCode: string; summary: string; detail: string | null; action: string | null; jobId: string | null } | null;
};

// Artwork is presentation-only: never resolve a queue entry by title or attach
// a replacement file's poster to an old run. Missing generation proof is null.
const queueArtworkSql = `CASE WHEN m.id = q.media_id AND m.path = q.source_path COLLATE NOCASE
  AND m.poster_url IS NOT NULL AND LENGTH(TRIM(m.poster_url)) > 0
  AND q.source_size_bytes IS NOT NULL AND q.source_size_bytes = m.size_bytes
  AND m.last_imported_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM transcode_runs artwork_run
    WHERE artwork_run.external_run_id = q.external_run_id AND artwork_run.media_id = q.media_id
      AND artwork_run.source_path = q.source_path COLLATE NOCASE
      AND artwork_run.source_size_bytes = q.source_size_bytes
      AND artwork_run.source_imported_at = m.last_imported_at)
  AND NOT EXISTS (SELECT 1 FROM media_items alias WHERE alias.path = m.path COLLATE NOCASE
    AND (alias.poster_url IS NOT m.poster_url OR alias.size_bytes IS NOT m.size_bytes OR alias.last_imported_at IS NOT m.last_imported_at))
  THEN m.poster_url ELSE NULL END AS artworkPosterUrl`;

const queueLaterOutcomeSql = `CASE WHEN q.status = 'failed' AND q.terminal_outcome = 'failed' THEN (
    SELECT later.id || '|' || later.terminal_outcome || '|' || COALESCE(later.last_checked_at, '')
    FROM tdarr_queue_items later
    WHERE later.media_id = q.media_id AND later.id <> q.id
      AND julianday(later.submitted_at) > julianday(q.submitted_at)
      AND later.terminal_outcome IN ('completed', 'retained')
    ORDER BY later.submitted_at DESC, later.id DESC LIMIT 1)
  ELSE NULL END AS laterOutcomeKey`;

type QueueFailureColumns = { failureReasonCode?: string | null; failureSummary?: string | null; failureDetail?: string | null; failureAction?: string | null; failureJobId?: string | null };

function withQueueArtwork(row: TdarrQueueItem & QueueFailureColumns & { artworkPosterUrl: string | null; laterOutcomeKey?: string | null }): TdarrQueueItem {
  const { artworkPosterUrl, laterOutcomeKey, failureReasonCode, failureSummary, failureDetail, failureAction, failureJobId, ...item } = row;
  const [laterId, laterOutcome, laterAt] = laterOutcomeKey?.split("|") ?? [];
  return { ...item, artwork: artworkPosterUrl ? { mediaId: item.mediaId, path: item.sourcePath, posterUrl: artworkPosterUrl } : null,
    laterOutcome: laterId && (laterOutcome === "completed" || laterOutcome === "retained")
      ? { queueItemId: Number(laterId), outcome: laterOutcome, at: laterAt || null } : null,
    // Only a handoff that is still failed carries its cause; a row reconciled to
    // completed or retained keeps the columns as history but not in the read model.
    failureCause: item.status === "failed" && item.terminalOutcome === "failed" && failureReasonCode && failureSummary
      ? { reasonCode: failureReasonCode, summary: failureSummary, detail: failureDetail ?? null, action: failureAction ?? null, jobId: failureJobId ?? null } : null };
}

export type SourceUpgradeRequest = {
  id: number;
  mediaId: number;
  source: "sonarr" | "radarr";
  instanceId: string;
  externalMediaId: string;
  title: string;
  status: "requested" | "searching" | "detected" | "failed" | "cancelled";
  requestedAt: string;
  detectedAt: string | null;
  detail: string | null;
};

export type SourceUpgradeAssessment = {
  reportItemId: string; path: string; sizeBytes: number | null; importedAt: string | null;
  fingerprint: string | null; mtimeNs: string | null; completedAt: string | null;
};
export type SourceUpgradeWithBaseline = SourceUpgradeRequest & { baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null };

type SnapshotInput = {
  capturedAt: string;
  total: number;
  av1: number;
  nonAv1: number;
  unknown: number;
  totalSizeBytes: number;
  backlogSizeBytes: number;
};

export type OperationsRepositoryHooks = {
  // Called once for each notification that was actually stored (not a duplicate).
  onNotificationAdded?: (notification: { kind: string; severity: "info" | "warning" | "critical"; title: string; message: string; createdAt: string }) => void;
};

/**
 * Storing a notification of the key kind resolves older open notifications of the value kind: Tdarr reachable
 * again ends the outage notice; a newer backlog count replaces the older one (its message changes with the count,
 * so it would otherwise stay open as a separate group). A newer recovery failure replaces the older ones: the live
 * list of failed recoveries is the review in Verwerking, the notice only points there.
 */
const NOTIFICATION_SUPERSEDES: Record<string, string> = {
  "tdarr-recovered": "tdarr-unreachable",
  "backlog-threshold": "backlog-threshold",
  "recovery-failed": "recovery-failed",
};

export function createOperationsRepository(database: DatabaseConnection, hooks: OperationsRepositoryHooks = {}) {
  // Prepared once per SQL text: the queue refresh, recovery observer and automation call these every 30-60 s.
  const prepared = createStatementCache(database);

  /**
   * Whether the file in the library is what a completed run of this platform made of the baseline file. The exact size is
   * the proof, not the path: a later rename does not make it another file.
   */
  function isOwnTranscode(baseline: SourceBaseline, current: LibrarySource): boolean {
    if (current.sizeBytes === null) return false;
    return prepared(`
      SELECT 1 FROM transcode_runs
      WHERE source_path COLLATE NOCASE IN (?, ?) AND state = 'completed' AND terminal_outcome IS NOT 'retained' AND output_size_bytes = ?
        AND (source_size_bytes IS NULL OR ? IS NULL OR source_size_bytes = ?)
      LIMIT 1
    `).get(baseline.baselinePath, current.path, current.sizeBytes, baseline.baselineSizeBytes, baseline.baselineSizeBytes) !== undefined;
  }

  return {
    createSourceUpgradeRequest(input: {
      mediaId: number; source: "sonarr" | "radarr"; instanceId: string; externalMediaId: string; title: string;
      baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null; requestedAt: string; detail?: string | null;
    }): SourceUpgradeRequest {
      const result = prepared(`
        INSERT INTO source_upgrade_requests (media_id, source, instance_id, external_media_id, title, status,
          baseline_path, baseline_size_bytes, baseline_imported_at, requested_at, updated_at, detail)
        VALUES (@mediaId, @source, @instanceId, @externalMediaId, @title, 'searching',
          @baselinePath, @baselineSizeBytes, @baselineImportedAt, @requestedAt, @requestedAt, @detail)
      `).run({ ...input, detail: input.detail ?? null });
      return prepared(`SELECT id, media_id AS mediaId, source, instance_id AS instanceId, external_media_id AS externalMediaId,
        title, status, requested_at AS requestedAt, detected_at AS detectedAt, detail FROM source_upgrade_requests WHERE id = ?`).get(result.lastInsertRowid) as SourceUpgradeRequest;
    },

    updateSourceUpgradeRequest(id: number, status: SourceUpgradeRequest["status"], detail: string | null, detectedAt: string | null = null): void {
      prepared("UPDATE source_upgrade_requests SET status = ?, detail = ?, detected_at = COALESCE(?, detected_at) WHERE id = ?").run(status, detail, detectedAt, id);
    },

    listSourceUpgradeRequests(limit = 100): SourceUpgradeRequest[] {
      return prepared(`SELECT id, media_id AS mediaId, source, instance_id AS instanceId, external_media_id AS externalMediaId,
        title, status, requested_at AS requestedAt, detected_at AS detectedAt, detail FROM source_upgrade_requests ORDER BY requested_at DESC, id DESC LIMIT ?`).all(limit) as SourceUpgradeRequest[];
    },

    getLatestSourceUpgradeForMedia(mediaId: number): (SourceUpgradeRequest & { baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null }) | null {
      return prepared(`SELECT id, media_id AS mediaId, source, instance_id AS instanceId, external_media_id AS externalMediaId,
        title, status, requested_at AS requestedAt, detected_at AS detectedAt, detail,
        baseline_path AS baselinePath, baseline_size_bytes AS baselineSizeBytes, baseline_imported_at AS baselineImportedAt
        FROM source_upgrade_requests WHERE media_id = ? ORDER BY requested_at DESC, id DESC LIMIT 1`).get(mediaId) as (SourceUpgradeRequest & { baselinePath: string; baselineSizeBytes: number | null; baselineImportedAt: string | null }) | undefined ?? null;
    },

    getSourceUpgradeAssessment(mediaId: number): SourceUpgradeAssessment | null {
      return prepared(`SELECT qa.report_item_id AS reportItemId, qa.path,
        qa.source_size_bytes AS sizeBytes, qa.source_imported_at AS importedAt,
        qa.source_fingerprint AS fingerprint, qa.source_mtime_ns AS mtimeNs, scan.completed_at AS completedAt
        FROM quality_assessments qa JOIN quality_scan_runs scan ON scan.id = qa.scan_run_id
        JOIN media_items media ON media.id = ? AND qa.path = media.path COLLATE NOCASE
        -- Newest report first, as a fully written history would order it; a
        -- confirmed scan carries the time of the copy it stands for.
        ORDER BY scan.generated_at DESC, scan.imported_at DESC, qa.created_at DESC, qa.id DESC LIMIT 1`).get(mediaId) as SourceUpgradeAssessment | undefined ?? null;
    },

    listSourceUpgradeFollowupPage(limit: number, offset: number): { requests: SourceUpgradeWithBaseline[]; total: number } {
      const total = (prepared("SELECT COUNT(*) AS total FROM source_upgrade_requests").get() as { total: number }).total;
      const requests = prepared(`SELECT id, media_id AS mediaId, source, instance_id AS instanceId, external_media_id AS externalMediaId,
        title, status, requested_at AS requestedAt, detected_at AS detectedAt, detail,
        baseline_path AS baselinePath, baseline_size_bytes AS baselineSizeBytes, baseline_imported_at AS baselineImportedAt
        FROM source_upgrade_requests ORDER BY requested_at DESC, id DESC LIMIT ? OFFSET ?`).all(limit, offset) as SourceUpgradeWithBaseline[];
      return { requests, total };
    },

    isOwnTranscode,

    /**
     * Brings open searches up to date: a new source in the library ends a search as detected; a search older than the
     * cooldown without one ends as cancelled, which makes its title searchable again. Returns the detected number.
     */
    reconcileSourceUpgradeRequests(at: string): number {
      const open = prepared(`
        SELECT r.id, r.baseline_path AS baselinePath, r.baseline_size_bytes AS baselineSizeBytes, r.baseline_imported_at AS baselineImportedAt,
          m.path, m.size_bytes AS sizeBytes, m.last_imported_at AS lastImportedAt
        FROM source_upgrade_requests r JOIN media_items m ON m.id = r.media_id
        WHERE r.status IN ('requested', 'searching')
      `).all() as Array<SourceBaseline & LibrarySource & { id: number }>;
      const detected = open.filter((row) => isNewSource(row, row, isOwnTranscode(row, row)));
      for (const { id } of detected) {
        prepared("UPDATE source_upgrade_requests SET status = 'detected', detected_at = ?, detail = 'Nieuwe bronimport automatisch gedetecteerd' WHERE id = ?").run(at, id);
      }
      const settings = prepared("SELECT cooldown_days AS days FROM source_autopilot_settings WHERE id = 1").get() as { days: number } | undefined;
      const cooldownDays = settings?.days ?? DEFAULT_SEARCH_COOLDOWN_DAYS;
      const from = new Date(at);
      from.setUTCDate(from.getUTCDate() - cooldownDays);
      prepared("UPDATE source_upgrade_requests SET status = 'cancelled', updated_at = ?, detail = ? WHERE status IN ('requested', 'searching') AND requested_at < ?")
        .run(at, `Binnen ${countWords(cooldownDays, "dag", "dagen")} is geen nieuwe bron gevonden; opnieuw zoeken kan.`, from.toISOString());
      return detected.length;
    },

    /** Titles that may not be searched again yet: a search is open, was started since `since`, or failed to start since `failedSince`. */
    listSourceSearchBlocks({ since, failedSince }: { since: string; failedSince: string }): Set<number> {
      const rows = prepared(`
        SELECT DISTINCT media_id AS mediaId FROM source_upgrade_requests
        WHERE status IN ('requested', 'searching') OR requested_at >= CASE status WHEN 'failed' THEN ? ELSE ? END
      `).all(failedSince, since) as Array<{ mediaId: number }>;
      return new Set(rows.map((row) => row.mediaId));
    },

    countSourceUpgradeRequestsSince(since: string): number {
      return (prepared("SELECT COUNT(*) AS count FROM source_upgrade_requests WHERE requested_at >= ?").get(since) as { count: number }).count;
    },

    getSourceAutopilotSettings(defaults: Omit<SourceAutopilotSettings, "updatedAt">): SourceAutopilotSettings {
      const row = prepared(`
        SELECT enabled, minimum_priority AS minimumPriority, max_searches_per_run AS maxSearchesPerRun,
          max_searches_per_day AS maxSearchesPerDay, cooldown_days AS cooldownDays, updated_at AS updatedAt
        FROM source_autopilot_settings WHERE id = 1
      `).get() as Omit<SourceAutopilotSettings, "enabled"> & { enabled: number } | undefined;
      return row ? { ...row, enabled: row.enabled === 1 } : { ...defaults, updatedAt: null };
    },

    saveSourceAutopilotSettings(settings: Omit<SourceAutopilotSettings, "updatedAt">, updatedAt: string): SourceAutopilotSettings {
      prepared(`
        INSERT INTO source_autopilot_settings (
          id, enabled, minimum_priority, max_searches_per_run, max_searches_per_day, cooldown_days, updated_at
        ) VALUES (1, @enabled, @minimumPriority, @maxSearchesPerRun, @maxSearchesPerDay, @cooldownDays, @updatedAt)
        ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled,
          minimum_priority = excluded.minimum_priority, max_searches_per_run = excluded.max_searches_per_run,
          max_searches_per_day = excluded.max_searches_per_day, cooldown_days = excluded.cooldown_days,
          updated_at = excluded.updated_at
      `).run({ ...settings, enabled: settings.enabled ? 1 : 0, updatedAt });
      return { ...settings, updatedAt };
    },
    getTdarrAutomationSettings(defaults: Omit<TdarrAutomationSettings, "updatedAt">): TdarrAutomationSettings {
      const row = prepared(`
        SELECT enabled, batch_size AS batchSize, max_active AS maxActive,
          per_collection_limit AS perCollectionLimit, maintenance_start AS maintenanceStart,
          maintenance_end AS maintenanceEnd, updated_at AS updatedAt
        FROM tdarr_automation_settings WHERE id = 1
      `).get() as Omit<TdarrAutomationSettings, "enabled"> & { enabled: number } | undefined;
      return row ? { ...row, enabled: row.enabled === 1 } : { ...defaults, updatedAt: null };
    },

    saveTdarrAutomationSettings(settings: Omit<TdarrAutomationSettings, "updatedAt">, updatedAt: string): TdarrAutomationSettings {
      prepared(`
        INSERT INTO tdarr_automation_settings (
          id, enabled, batch_size, max_active, per_collection_limit,
          maintenance_start, maintenance_end, updated_at
        ) VALUES (1, @enabled, @batchSize, @maxActive, @perCollectionLimit, @maintenanceStart, @maintenanceEnd, @updatedAt)
        ON CONFLICT(id) DO UPDATE SET
          enabled = excluded.enabled, batch_size = excluded.batch_size,
          max_active = excluded.max_active, per_collection_limit = excluded.per_collection_limit,
          maintenance_start = excluded.maintenance_start, maintenance_end = excluded.maintenance_end,
          updated_at = excluded.updated_at
      `).run({ ...settings, enabled: settings.enabled ? 1 : 0, updatedAt });
      return { ...settings, updatedAt };
    },

    getTdarrAutomationMetrics() {
      return {
        ...processingActivity(database),
        ...processingTotals(database),
        ...sharedConversionLedgerRepository(database).summary(),
      };
    },
    startSyncRun(trigger: SyncTrigger, startedAt: string): number {
      const result = prepared(`
        INSERT INTO sync_runs (trigger, status, started_at) VALUES (?, 'running', ?)
      `).run(trigger, startedAt);
      return Number(result.lastInsertRowid);
    },

    finishSyncRun(id: number, input: { completedAt: string; importedCount?: number; warnings?: string[]; error?: string }): void {
      const warnings = input.warnings ?? [];
      const status = input.error ? "failed" : warnings.length > 0 ? "degraded" : "succeeded";
      prepared(`
        UPDATE sync_runs
        SET status = ?, completed_at = ?, imported_count = ?, warning_count = ?, error = ?
        WHERE id = ?
      `).run(status, input.completedAt, input.importedCount ?? null, warnings.length, input.error ?? null, id);
    },

    listSyncRuns(limit = 20) {
      return prepared(`
        SELECT id, trigger, status, started_at AS startedAt, completed_at AS completedAt,
          imported_count AS importedCount, warning_count AS warningCount, error
        FROM sync_runs ORDER BY started_at DESC, id DESC LIMIT ?
      `).all(limit);
    },

    saveSnapshot(input: SnapshotInput): void {
      prepared(`
        INSERT INTO library_snapshots (
          snapshot_date, captured_at, total, av1, non_av1, unknown_count, total_size_bytes, backlog_size_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(snapshot_date) DO UPDATE SET captured_at = excluded.captured_at, total = excluded.total,
          av1 = excluded.av1, non_av1 = excluded.non_av1, unknown_count = excluded.unknown_count,
          total_size_bytes = excluded.total_size_bytes, backlog_size_bytes = excluded.backlog_size_bytes
      `).run(input.capturedAt.slice(0, 10), input.capturedAt, input.total, input.av1, input.nonAv1, input.unknown,
        input.totalSizeBytes, input.backlogSizeBytes);
    },

    listSnapshots(limit = 90) {
      return prepared(`
        SELECT snapshot_date AS date, captured_at AS capturedAt, total, av1, non_av1 AS nonAv1,
          unknown_count AS unknown, total_size_bytes AS totalSizeBytes, backlog_size_bytes AS backlogSizeBytes
        FROM library_snapshots ORDER BY snapshot_date DESC LIMIT ?
      `).all(limit).reverse();
    },

    saveDecision(mediaId: number, disposition: QueueDisposition, note: string | null, updatedAt: string): void {
      prepared(`
        INSERT INTO media_decisions (media_id, disposition, note, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(media_id) DO UPDATE SET disposition = excluded.disposition, note = excluded.note,
          updated_at = excluded.updated_at
      `).run(mediaId, disposition, note, updatedAt);
    },

    removeDecision(mediaId: number): void {
      prepared("DELETE FROM media_decisions WHERE media_id = ?").run(mediaId);
    },

    getDecision(mediaId: number): QueueDecision | undefined {
      return prepared(`
        SELECT media_id AS mediaId, disposition, note, updated_at AS updatedAt
        FROM media_decisions WHERE media_id = ?
      `).get(mediaId) as QueueDecision | undefined;
    },

    listDecisions() {
      return prepared(`
        SELECT media_id AS mediaId, disposition, note, updated_at AS updatedAt
        FROM media_decisions ORDER BY updated_at DESC
      `).all();
    },

    addNotification(input: { kind: string; severity: "info" | "warning" | "critical"; title: string; message: string; createdAt: string }): boolean {
      const added = database.transaction(() => {
        const result = prepared(`
          INSERT INTO notification_events (kind, severity, title, message, created_at)
          SELECT @kind, @severity, @title, @message, @createdAt
          WHERE NOT EXISTS (SELECT 1 FROM notification_events
            WHERE kind=@kind AND severity=@severity AND title=@title AND message=@message AND acknowledged_at IS NULL AND resolved_at IS NULL)
        `).run(input);
        if (result.changes === 0) return false;
        // A newly stored notice can make older open ones obsolete (`NOTIFICATION_SUPERSEDES`); they stay as history.
        const superseded = NOTIFICATION_SUPERSEDES[input.kind];
        if (superseded) {
          prepared(`
            UPDATE notification_events SET resolved_at = @createdAt
            WHERE kind = @kind AND id <> @id AND resolved_at IS NULL AND acknowledged_at IS NULL AND created_at <= @createdAt
          `).run({ kind: superseded, id: result.lastInsertRowid, createdAt: input.createdAt });
        }
        return true;
      })();
      if (added) hooks.onNotificationAdded?.(input);
      return added;
    },

    listNotifications(limit = 20) {
      return prepared(`
        SELECT id, kind, severity, title, message, created_at AS createdAt, acknowledged_at AS acknowledgedAt, resolved_at AS resolvedAt
        FROM notification_events ORDER BY created_at DESC, id DESC LIMIT ?
      `).all(limit);
    },

    /**
     * After a successful full sync: an open sync failure from before that sync no longer holds, and neither does an
     * open sync warning other than the one this sync still reports, nor a "not ready after start" notice (the
     * dashboard evidently became ready). The rows stay as history with `resolved_at`.
     */
    resolveSyncNotifications(input: { startedAt: string; resolvedAt: string; currentDegradedMessage: string | null }): number {
      return prepared(`
        UPDATE notification_events SET resolved_at = @resolvedAt
        WHERE resolved_at IS NULL AND acknowledged_at IS NULL AND created_at <= @startedAt
          AND (kind IN ('sync-failed', 'startup-not-ready') OR (kind = 'sync-degraded' AND (@current IS NULL OR message <> @current)))
      `).run({ resolvedAt: input.resolvedAt, startedAt: input.startedAt, current: input.currentDegradedMessage }).changes;
    },

    getNotificationRules() {
      const row = prepared(`
        SELECT backlog_count_threshold AS backlogCountThreshold, sync_failure_enabled AS syncFailureEnabled,
          updated_at AS updatedAt FROM notification_rules WHERE id = 1
      `).get() as { backlogCountThreshold: number | null; syncFailureEnabled: number; updatedAt: string } | undefined;
      return row ? { ...row, syncFailureEnabled: row.syncFailureEnabled === 1 } : {
        backlogCountThreshold: null, syncFailureEnabled: true, updatedAt: null,
      };
    },

    saveNotificationRules(input: { backlogCountThreshold: number | null; syncFailureEnabled: boolean; updatedAt: string }): void {
      prepared(`
        INSERT INTO notification_rules (id, backlog_count_threshold, sync_failure_enabled, updated_at)
        VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET backlog_count_threshold = excluded.backlog_count_threshold,
          sync_failure_enabled = excluded.sync_failure_enabled, updated_at = excluded.updated_at
      `).run(input.backlogCountThreshold, input.syncFailureEnabled ? 1 : 0, input.updatedAt);
    },

    acknowledgeNotification(id: number, acknowledgedAt: string): void {
      prepared("UPDATE notification_events SET acknowledged_at = ? WHERE id = ?").run(acknowledgedAt, id);
    },

    // Latest failed handoff per source whose cause lies in the source itself,
    // while the library still holds that same file. Once Sonarr or Radarr
    // replaced it (another path, another size, or imported after the failure),
    // the next library sync clears the problem without any action.
    listSourceProblems(limit = 200): SourceProblem[] {
      const rows = prepared(`SELECT q.id, q.media_id, q.source_path, q.tdarr_path, q.failure_reason_code, q.failure_summary,
          q.failure_detail, q.failure_action, q.submitted_at, m.title
        FROM tdarr_queue_items q LEFT JOIN media_items m ON m.id = q.media_id
        WHERE q.status = 'failed' AND q.terminal_outcome = 'failed' AND q.failure_reason_code IN ('source-damaged', 'source-irregular')
          AND NOT (${REPLACED_SINCE_HANDOFF_SQL})
          AND NOT EXISTS (SELECT 1 FROM tdarr_queue_items n WHERE n.source_path = q.source_path COLLATE NOCASE
            AND (n.submitted_at > q.submitted_at OR (n.submitted_at = q.submitted_at AND n.id > q.id)))
        ORDER BY q.submitted_at DESC LIMIT ?`).all(Math.max(1, Math.min(500, limit))) as Array<{
          id: number; media_id: number; source_path: string; tdarr_path: string; failure_reason_code: SourceProblem["reasonCode"];
          failure_summary: string | null; failure_detail: string | null; failure_action: string | null; submitted_at: string; title: string | null;
        }>;
      return rows.map((row) => ({ queueItemId: row.id, mediaId: row.media_id, title: row.title ?? row.source_path.split("/").at(-1) ?? row.source_path,
        sourcePath: row.source_path, tdarrPath: row.tdarr_path, reasonCode: row.failure_reason_code, summary: row.failure_summary ?? "",
        detail: row.failure_detail, action: row.failure_action, failedAt: row.submitted_at }));
    },
    addIntegrationAudit(input: { integration: string; action: string; itemCount: number; status: "previewed" | "submitted" | "failed"; createdAt: string; detail?: string }): void {
      prepared(`
        INSERT INTO integration_audit (integration, action, item_count, status, created_at, detail)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(input.integration, input.action, input.itemCount, input.status, input.createdAt, input.detail ?? null);
    },

    listIntegrationAudit(limit = 20) {
      return prepared(`
        SELECT id, integration, action, item_count AS itemCount, status, created_at AS createdAt, detail
        FROM integration_audit ORDER BY created_at DESC, id DESC LIMIT ?
      `).all(limit);
    },

    saveTdarrQueueItems(input: Array<{
      batchId: string;
      mediaId: number;
      externalRunId: string;
      sourcePath: string;
      tdarrPath: string;
      tdarrLibraryId: string;
      tdarrLibraryName: string;
      sourceSizeBytes?: number | null;
      sourceCodec?: string | null;
      submittedAt: string;
    }>): void {
      const insert = prepared(`
        INSERT INTO tdarr_queue_items (
          batch_id, media_id, external_run_id, source_path, tdarr_path,
          tdarr_library_id, tdarr_library_name, source_size_bytes, source_codec,
          status, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
        ON CONFLICT(batch_id, media_id) DO UPDATE SET
          source_size_bytes = COALESCE(tdarr_queue_items.source_size_bytes, excluded.source_size_bytes),
          source_codec = COALESCE(tdarr_queue_items.source_codec, excluded.source_codec)
      `);
      database.transaction(() => {
        for (const item of input) insert.run(
          item.batchId,
          item.mediaId,
          item.externalRunId,
          item.sourcePath,
          item.tdarrPath,
          item.tdarrLibraryId,
          item.tdarrLibraryName,
          item.sourceSizeBytes ?? null,
          item.sourceCodec ?? null,
          item.submittedAt,
        );
      })();
    },

    // Completed or retained handoffs among the newest `limit` handoffs, with only the
    // fields needed to hide Tdarr problems that a later handoff resolved. Same window
    // and order as listTdarrQueueItems, without its per-row artwork/outcome subqueries.
    listRecentResolvedHandoffs(limit = 500): Array<Pick<TdarrQueueItem, "sourcePath" | "tdarrPath" | "submittedAt" | "lastCheckedAt">> {
      return prepared(`
        SELECT source_path AS sourcePath, tdarr_path AS tdarrPath, submitted_at AS submittedAt, last_checked_at AS lastCheckedAt
        FROM (SELECT * FROM tdarr_queue_items ORDER BY submitted_at DESC, id DESC LIMIT ?)
        WHERE terminal_outcome IN ('retained', 'completed')
      `).all(limit) as Array<Pick<TdarrQueueItem, "sourcePath" | "tdarrPath" | "submittedAt" | "lastCheckedAt">>;
    },

    listTdarrQueueItems(limit = 100): TdarrQueueItem[] {
      const rows = prepared(`
        SELECT q.id, q.batch_id AS batchId, q.media_id AS mediaId,
          q.external_run_id AS externalRunId, COALESCE(m.title, q.source_path) AS title,
          q.source_path AS sourcePath, q.tdarr_path AS tdarrPath,
          q.tdarr_library_id AS tdarrLibraryId, q.tdarr_library_name AS tdarrLibraryName,
          q.source_size_bytes AS sourceSizeBytes, q.source_codec AS sourceCodec,
          q.status, q.terminal_outcome AS terminalOutcome, q.tdarr_status AS tdarrStatus, q.submitted_at AS submittedAt,
          q.last_checked_at AS lastCheckedAt, q.error, ${queueArtworkSql}, ${queueLaterOutcomeSql},
          q.failure_reason_code AS failureReasonCode, q.failure_summary AS failureSummary, q.failure_detail AS failureDetail,
          q.failure_action AS failureAction, q.failure_job_id AS failureJobId
        FROM tdarr_queue_items q
        LEFT JOIN media_items m ON m.id = q.media_id
        ORDER BY q.submitted_at DESC, q.id DESC
        LIMIT ?
      `).all(limit) as Array<TdarrQueueItem & QueueFailureColumns & { artworkPosterUrl: string | null; laterOutcomeKey: string | null }>;
      return rows.map(withQueueArtwork);
    },

    findTdarrQueueItem(id: number): TdarrQueueItem | null {
      const row = prepared(`
        SELECT q.id, q.batch_id AS batchId, q.media_id AS mediaId,
          q.external_run_id AS externalRunId, COALESCE(m.title, q.source_path) AS title,
          q.source_path AS sourcePath, q.tdarr_path AS tdarrPath,
          q.tdarr_library_id AS tdarrLibraryId, q.tdarr_library_name AS tdarrLibraryName,
          q.source_size_bytes AS sourceSizeBytes, q.source_codec AS sourceCodec,
          q.status, q.terminal_outcome AS terminalOutcome, q.tdarr_status AS tdarrStatus, q.submitted_at AS submittedAt,
          q.last_checked_at AS lastCheckedAt, q.error, ${queueArtworkSql}, ${queueLaterOutcomeSql},
          q.failure_reason_code AS failureReasonCode, q.failure_summary AS failureSummary, q.failure_detail AS failureDetail,
          q.failure_action AS failureAction, q.failure_job_id AS failureJobId
        FROM tdarr_queue_items q
        LEFT JOIN media_items m ON m.id = q.media_id
        WHERE q.id = ?
      `).get(id) as (TdarrQueueItem & QueueFailureColumns & { artworkPosterUrl: string | null; laterOutcomeKey: string | null }) | undefined;
      return row ? withQueueArtwork(row) : null;
    },

    // Cheap pre-filter for the operator overview: terminal failed handoffs whose
    // library item is AV1 now. Every row still needs the full exact proof.
    listTerminalFailedTdarrQueueWithAv1Media(limit = 1000): Array<{ id: number; secondaryTitle: string | null }> {
      return prepared(`
        SELECT q.id, m.secondary_title AS secondaryTitle FROM tdarr_queue_items q
        JOIN media_items m ON m.id = q.media_id
        WHERE q.status = 'failed' AND q.terminal_outcome = 'failed' AND m.codec_normalized = 'av1'
        ORDER BY q.submitted_at DESC, q.id DESC
        LIMIT ?
      `).all(limit) as Array<{ id: number; secondaryTitle: string | null }>;
    },

    // Failed handoffs whose Tdarr cause was never looked up, or was classified by an
    // older classifier version. Never-checked rows go first, newest first.
    listFailureCausePending(limit = 5, classifierVersion = 0): Array<Pick<TdarrQueueItem, "id" | "tdarrPath" | "submittedAt">> {
      return prepared(`
        SELECT id, tdarr_path AS tdarrPath, submitted_at AS submittedAt FROM tdarr_queue_items
        WHERE status = 'failed' AND terminal_outcome = 'failed'
          AND (failure_checked_at IS NULL OR COALESCE(failure_classifier_version, 0) < ?)
        ORDER BY failure_checked_at IS NOT NULL, submitted_at DESC, id DESC LIMIT ?
      `).all(classifierVersion, limit) as Array<Pick<TdarrQueueItem, "id" | "tdarrPath" | "submittedAt">>;
    },

    recordFailureCause(id: number, cause: { reasonCode: string; summary: string; detail: string | null; action: string | null; jobId: string | null } | null, checkedAt: string, classifierVersion: number | null = null): void {
      // No report found (it may have aged out of Tdarr): keep a cause found earlier and only record the check.
      if (cause === null) {
        prepared(`
          UPDATE tdarr_queue_items SET failure_checked_at = ?, failure_classifier_version = ?
          WHERE id = ? AND status = 'failed' AND terminal_outcome = 'failed'
        `).run(checkedAt, classifierVersion, id);
        return;
      }
      prepared(`
        UPDATE tdarr_queue_items SET failure_reason_code = ?, failure_summary = ?, failure_detail = ?, failure_action = ?,
          failure_job_id = ?, failure_checked_at = ?, failure_classifier_version = ?
        WHERE id = ? AND status = 'failed' AND terminal_outcome = 'failed'
      `).run(cause?.reasonCode ?? null, cause?.summary ?? null, cause?.detail ?? null, cause?.action ?? null, cause?.jobId ?? null, checkedAt, classifierVersion, id);
    },

    /** A job that failed after `since` whose reason was never looked up. */
    hasUnexplainedFailure(since: string): boolean {
      return prepared(`
        SELECT 1 FROM tdarr_queue_items
        WHERE status = 'failed' AND terminal_outcome = 'failed' AND failure_checked_at IS NULL AND last_checked_at > ? LIMIT 1
      `).get(since) !== undefined;
    },

    /** The last job that ran out of disk space after `since`, unless a later job completed: that proves there is room again. */
    latestStorageFullFailure(since: string): { title: string; failedAt: string } | null {
      return (prepared(`
        SELECT m.title AS title, q.last_checked_at AS failedAt FROM tdarr_queue_items q JOIN media_items m ON m.id = q.media_id
        WHERE q.status = 'failed' AND q.terminal_outcome = 'failed' AND q.failure_reason_code = 'storage-full' AND q.last_checked_at > ?
          AND NOT EXISTS (SELECT 1 FROM tdarr_queue_items later WHERE later.status = 'completed' AND later.last_checked_at > q.last_checked_at)
        ORDER BY q.last_checked_at DESC LIMIT 1
      `).get(since) as { title: string; failedAt: string } | undefined) ?? null;
    },

    countOtherTdarrSubmissions(input: { id: number; mediaId: number; after: string; until: string }): number {
      const row = prepared(`
        SELECT COUNT(*) AS count FROM tdarr_queue_items
        WHERE media_id = ? AND id <> ? AND julianday(submitted_at) > julianday(?) AND julianday(submitted_at) <= julianday(?)
      `).get(input.mediaId, input.id, input.after, input.until) as { count: number };
      return row.count;
    },

    listActiveTdarrQueueItems(limit = 100): TdarrQueueItem[] {
      // Polled several times a minute. The CHECK constraint on status allows exactly these non-terminal values, so
      // the list equals NOT IN ('completed', 'failed'). Unlike NOT IN it can use idx_tdarr_queue_items_active, and
      // the CROSS JOIN keeps those few rows as the outer loop: otherwise the planner walks every queue item in
      // submitted order to skip the terminal ones.
      const rows = prepared(`
        WITH active AS MATERIALIZED (
          SELECT id FROM tdarr_queue_items WHERE status IN (${ACTIVE_TDARR_QUEUE_STATUS_SQL})
        )
        SELECT q.id, q.batch_id AS batchId, q.media_id AS mediaId,
          q.external_run_id AS externalRunId, COALESCE(m.title, q.source_path) AS title,
          q.source_path AS sourcePath, q.tdarr_path AS tdarrPath,
          q.tdarr_library_id AS tdarrLibraryId, q.tdarr_library_name AS tdarrLibraryName,
          q.source_size_bytes AS sourceSizeBytes, q.source_codec AS sourceCodec,
          q.status, q.terminal_outcome AS terminalOutcome, q.tdarr_status AS tdarrStatus, q.submitted_at AS submittedAt,
          q.last_checked_at AS lastCheckedAt, q.error, ${queueArtworkSql}, ${queueLaterOutcomeSql},
          q.failure_reason_code AS failureReasonCode, q.failure_summary AS failureSummary, q.failure_detail AS failureDetail,
          q.failure_action AS failureAction, q.failure_job_id AS failureJobId
        FROM active a
        CROSS JOIN tdarr_queue_items q ON q.id = a.id
        LEFT JOIN media_items m ON m.id = q.media_id
        ORDER BY q.submitted_at ASC, q.id ASC
        LIMIT ?
      `).all(limit) as Array<TdarrQueueItem & QueueFailureColumns & { artworkPosterUrl: string | null; laterOutcomeKey: string | null }>;
      return rows.map(withQueueArtwork);
    },

    updateTdarrQueueItem(input: {
      id: number;
      status: TdarrQueueItemStatus;
      tdarrStatus: string;
      checkedAt: string;
      error?: string | null;
      terminalOutcome?: TdarrTerminalOutcome | null;
    }): void {
      prepared(`
        UPDATE tdarr_queue_items
        SET status = ?, tdarr_status = ?, last_checked_at = ?, error = ?,
          terminal_outcome = COALESCE(?, terminal_outcome)
        WHERE id = ?
      `).run(input.status, input.tdarrStatus, input.checkedAt, input.error ?? null, input.terminalOutcome ?? null, input.id);
    },

    reconcileTdarrQueuePreservation(
      sourcePath: string,
      externalRunId: string,
      reason: PreservationReasonCode,
      detail: string | null,
      reconciledAt: string,
    ): number {
      const message = preservationMessage(reason, detail);
      // The handoff with this run id wins; otherwise the newest failed handoff
      // for the path. Two indexed lookups instead of one OR that scanned the
      // whole queue (external_run_id is unique; source_path uses migration 046).
      return database.transaction(() => {
        const target = (prepared("SELECT id FROM tdarr_queue_items WHERE external_run_id = ?").get(externalRunId) as { id: number } | undefined)
          ?? (prepared(`
            SELECT id FROM tdarr_queue_items INDEXED BY idx_tdarr_queue_items_source_path_submitted
            WHERE source_path = ? COLLATE NOCASE AND status = 'failed'
            ORDER BY source_path COLLATE NOCASE, submitted_at DESC, id DESC
            LIMIT 1
          `).get(sourcePath) as { id: number } | undefined);
        if (!target) return 0;
        return prepared(`
          UPDATE tdarr_queue_items
          SET status = 'failed', terminal_outcome = 'retained', tdarr_status = ?,
            last_checked_at = ?, error = NULL
          WHERE id = ? AND terminal_outcome IS NOT 'completed'
        `).run(message, reconciledAt, target.id).changes;
      })();
    },

    getOrCreateConversionBatch(input: { batchId: string; selectionHash: string; mediaIds: number[]; status: ConversionBatchStatus; createdAt: string; payloadJson: string; detail?: string }): ConversionBatch {
      return database.transaction(() => {
        prepared(`
          INSERT INTO conversion_batches (
            batch_id, selection_hash, media_ids_json, status, created_at, updated_at, detail,
            idempotency_key, payload_json
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(selection_hash) DO NOTHING
        `).run(
          input.batchId,
          input.selectionHash,
          JSON.stringify(input.mediaIds),
          input.status,
          input.createdAt,
          input.createdAt,
          input.detail ?? null,
          `conversion-batch:${input.batchId}`,
          input.payloadJson,
        );

        const persisted = prepared(`
          SELECT batch_id AS batchId, selection_hash AS selectionHash, media_ids_json AS mediaIdsJson,
            status, created_at AS createdAt, updated_at AS updatedAt, detail,
            idempotency_key AS idempotencyKey, payload_json AS payloadJson,
            attempt_count AS attemptCount,
            last_attempt_at AS lastAttemptAt
          FROM conversion_batches WHERE selection_hash = ?
        `).get(input.selectionHash) as ConversionBatch | undefined;

        if (!persisted) throw new Error(`Failed to persist conversion batch: ${input.batchId}`);
        return persisted;
      })();
    },

    findConversionBatchByHash(selectionHash: string): ConversionBatch | undefined {
      return prepared(`
        SELECT batch_id AS batchId, selection_hash AS selectionHash, media_ids_json AS mediaIdsJson,
          status, created_at AS createdAt, updated_at AS updatedAt, detail,
          idempotency_key AS idempotencyKey, payload_json AS payloadJson,
          attempt_count AS attemptCount,
          last_attempt_at AS lastAttemptAt
        FROM conversion_batches WHERE selection_hash = ?
      `).get(selectionHash) as ConversionBatch | undefined;
    },

    /** Uncertain handoffs old enough to look up again, oldest first, with the targets they named. */
    listStaleIndeterminateConversionBatches(updatedBefore: string, limit: number): { batchId: string; items: { id: number; path: string; tdarrPath: string | null }[] }[] {
      const rows = prepared(`
        SELECT batch_id AS batchId, payload_json AS payloadJson FROM conversion_batches
        WHERE status = 'indeterminate' AND updated_at < ? ORDER BY updated_at ASC LIMIT ?
      `).all(updatedBefore, limit) as { batchId: string; payloadJson: string | null }[];
      return rows.flatMap((row) => {
        const payload = z.object({ items: z.array(z.object({
          id: z.number().int().positive(), path: z.string().trim().min(1), tdarrPath: z.string().trim().min(1).optional(),
        })).nonempty() }).safeParse((() => { try { return JSON.parse(row.payloadJson ?? "null"); } catch { return null; } })());
        // Without a complete target record the batch stays for an operator.
        if (!payload.success) return [];
        return [{ batchId: row.batchId, items: payload.data.items.map((item) => ({ id: item.id, path: item.path, tdarrPath: item.tdarrPath ?? null })) }];
      });
    },

    getUnresolvedConversionTargets(): { mediaIds: Set<number>; sourcePaths: Set<string>; tdarrPaths: Set<string> } {
      const mediaIds = new Set<number>();
      const sourcePaths = new Set<string>();
      const tdarrPaths = new Set<string>();
      const normalize = (path: string) => normalizeMediaPath(path).toLowerCase();
      const rows = prepared(`
        SELECT media_ids_json, payload_json FROM conversion_batches
        WHERE status IN ('submitting', 'indeterminate')
      `).all() as { media_ids_json: string; payload_json: string | null }[];
      try {
        for (const row of rows) {
          const ids = z.array(z.number().int().positive()).nonempty().parse(JSON.parse(row.media_ids_json));
          const payload = z.object({ items: z.array(z.object({
            id: z.number().int().positive(), path: z.string().trim().min(1), tdarrPath: z.string().trim().min(1).optional(),
          })).nonempty() }).parse(JSON.parse(row.payload_json ?? "null"));
          if (ids.length !== payload.items.length || new Set(ids).size !== ids.length
            || new Set(payload.items.map(item => item.id)).size !== ids.length
            || payload.items.some(item => !ids.includes(item.id))) throw new Error("Invalid target identity");
          for (const item of payload.items) {
            mediaIds.add(item.id);
            sourcePaths.add(normalize(item.path));
            if (item.tdarrPath) tdarrPaths.add(normalize(item.tdarrPath));
          }
        }
      } catch {
        throw new Error("Onzekere overdracht bevat onvolledig doelbewijs; controleer de batch voordat automatische verwerking hervat.");
      }
      return { mediaIds, sourcePaths, tdarrPaths };
    },

    findConversionBatch(batchId: string): ConversionBatch | undefined {
      return prepared(`
        SELECT batch_id AS batchId, selection_hash AS selectionHash, media_ids_json AS mediaIdsJson,
          status, created_at AS createdAt, updated_at AS updatedAt, detail,
          idempotency_key AS idempotencyKey, payload_json AS payloadJson,
          attempt_count AS attemptCount,
          last_attempt_at AS lastAttemptAt
        FROM conversion_batches WHERE batch_id = ?
      `).get(batchId) as ConversionBatch | undefined;
    },

    claimConversionBatch(batchId: string, claimedAt: string, payloadJson: string): ConversionBatch | undefined {
      return database.transaction(() => {
        const result = prepared(`
          UPDATE conversion_batches
          SET status = 'submitting', updated_at = ?, detail = NULL,
            payload_json = COALESCE(payload_json, ?),
            attempt_count = attempt_count + 1, last_attempt_at = ?
          WHERE batch_id = ? AND status IN ('previewed', 'failed')
        `).run(claimedAt, payloadJson, claimedAt, batchId);

        if (result.changes !== 1) return undefined;

        return prepared(`
          SELECT batch_id AS batchId, selection_hash AS selectionHash, media_ids_json AS mediaIdsJson,
            status, created_at AS createdAt, updated_at AS updatedAt, detail,
            idempotency_key AS idempotencyKey, payload_json AS payloadJson,
            attempt_count AS attemptCount,
            last_attempt_at AS lastAttemptAt
          FROM conversion_batches WHERE batch_id = ?
        `).get(batchId) as ConversionBatch;
      })();
    },

    finishConversionBatchAttempt(
      batchId: string,
      status: Extract<ConversionBatchStatus, "submitted" | "failed" | "indeterminate">,
      updatedAt: string,
      detail?: string,
    ): void {
      const result = prepared(`
        UPDATE conversion_batches
        SET status = ?, updated_at = ?, detail = ?
        WHERE batch_id = ? AND status = 'submitting'
      `).run(status, updatedAt, detail ?? null, batchId);

      if (result.changes !== 1) {
        throw new Error(`Conversion batch is not actively submitting: ${batchId}`);
      }
    },

    recoverInterruptedConversionBatches(recoveredAt: string): number {
      return database.transaction(() => prepared(`
        UPDATE conversion_batches
        SET status = 'indeterminate', updated_at = ?, detail = ?
        WHERE status = 'submitting'
      `).run(recoveredAt, INTERRUPTED_CONVERSION_DETAIL).changes)();
    },

    reconcileConversionBatch(
      batchId: string,
      status: ReconciledConversionBatchStatus,
      reconciledAt: string,
      detail: string,
    ): ConversionBatch | undefined {
      return database.transaction(() => {
        const result = prepared(`
          UPDATE conversion_batches
          SET status = ?, updated_at = ?, detail = ?
          WHERE batch_id = ? AND status = 'indeterminate'
        `).run(status, reconciledAt, detail, batchId);

        if (result.changes !== 1) return undefined;

        return prepared(`
          SELECT batch_id AS batchId, selection_hash AS selectionHash, media_ids_json AS mediaIdsJson,
            status, created_at AS createdAt, updated_at AS updatedAt, detail,
            idempotency_key AS idempotencyKey, payload_json AS payloadJson,
            attempt_count AS attemptCount,
            last_attempt_at AS lastAttemptAt
          FROM conversion_batches WHERE batch_id = ?
        `).get(batchId) as ConversionBatch;
      })();
    },

    pruneHistory(input: { syncRuns: number; snapshots: number; notifications: number; integrationAudit: number }): number {
      const prune = database.transaction(() => {
        let changes = 0;
        changes += prepared("DELETE FROM sync_runs WHERE id NOT IN (SELECT id FROM sync_runs ORDER BY id DESC LIMIT ?)").run(input.syncRuns).changes;
        changes += prepared("DELETE FROM library_snapshots WHERE snapshot_date NOT IN (SELECT snapshot_date FROM library_snapshots ORDER BY snapshot_date DESC LIMIT ?)").run(input.snapshots).changes;
        changes += prepared("DELETE FROM notification_events WHERE id NOT IN (SELECT id FROM notification_events ORDER BY id DESC LIMIT ?)").run(input.notifications).changes;
        changes += prepared("DELETE FROM integration_audit WHERE id NOT IN (SELECT id FROM integration_audit ORDER BY id DESC LIMIT ?)").run(input.integrationAudit).changes;
        return changes;
      });
      return prune();
    },
  };
}
