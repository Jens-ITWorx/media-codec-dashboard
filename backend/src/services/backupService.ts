import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, join } from "node:path";

import Database from "better-sqlite3";

import type { DatabaseConnection } from "../db/connection";

export type BackupInfo = {
  name: string;
  createdAt: string;
  sizeBytes: number;
  valid: boolean;
  schemaVersion: string | null;
};

type BackupInspection = Pick<BackupInfo, "valid" | "schemaVersion">;

type BackupValidationCache = BackupInspection & {
  ctimeMs: number;
  mtimeMs: number;
  name: string;
  sizeBytes: number;
  version: 1;
};

const SCHEMA_SEQUENCE = [
  "001_init.sql",
  "002_media_artwork.sql",
  "003_operations.sql",
  "004_performance_indexes.sql",
  "005_conversion_batches.sql",
  "006_instance_partition.sql",
  "007_conversion_handoff_idempotency.sql",
  "008_stable_source_identity.sql",
  "009_quality_control.sql",
  "010_tdarr_queue.sql",
  "011_quality_intelligence.sql",
  "012_quality_assessment_path_lookup.sql",
  "013_preserved_adaptive_outcomes.sql",
  "014_automation_control.sql",
  "015_source_autopilot.sql",
  "016_intelligence_reviews_and_webhook_context.sql",
  "017_preservation_reasons.sql",
  "018_preservation_evidence.sql",
  "019_evidence_hardening.sql",
  "020_historical_evidence_scope.sql",
  "021_quality_workspace_indexes.sql",
  "022_quality_workspace_cache.sql",
  "023_evidence_history.sql",
  "024_quality_scan_completion.sql",
  "025_quality_assessment_generation.sql",
  "026_quality_retries.sql",
  "027_playback_source_reason.sql",
  "028_tdarr_admission_capacity.sql",
  "028_tdarr_queue_source_metadata.sql",
  "029_operator_recovery.sql",
  "030_legacy_video_codecs.sql",
  "031_recovery_progress.sql",
  "032_playback_compatibility_evidence.sql",
  "033_recovery_notifications.sql",
  "034_canonical_media_path_index.sql",
  "035_auth_sessions.sql",
  "036_tdarr_failure_cause.sql",
  "037_session_absolute_expiry.sql",
  "038_tdarr_failure_cause_recheck.sql",
  "039_tdarr_failure_classifier_version.sql",
  "040_overview_order_indexes.sql",
  "041_encoder_passes.sql",
  "042_encoder_pass_revision.sql",
  "043_encoder_pass_requeue.sql",
  "044_quality_scan_verification.sql",
  "045_tdarr_queue_submitted_index.sql",
  "046_lookup_indexes.sql",
  "047_quality_assessment_recorded_at.sql",
  "048_notification_resolved_at.sql",
  "049_notification_backfill.sql",
  "050_library_integrity.sql",
  "051_library_integrity_import_window.sql",
  "052_session_idle_ttl.sql",
] as const;

const BASE_TABLE_COLUMNS = {
  media_items: [
    "id", "source", "media_type", "title", "secondary_title", "codec_raw",
    "codec_normalized", "status", "resolution", "size_bytes", "path",
    "quality_profile", "external_media_id", "updated_at", "last_imported_at",
  ],
  schema_migrations: ["id", "applied_at"],
  sync_state: [
    "id", "status", "last_full_sync_at", "last_event_at",
    "last_successful_update_at", "last_error",
  ],
  webhook_events: [
    "id", "source", "event_type", "external_id", "received_at",
    "processed_at", "status",
  ],
} as const;

const OPERATIONS_TABLE_COLUMNS = {
  integration_audit: ["id", "integration", "action", "status", "created_at"],
  library_snapshots: ["snapshot_date", "captured_at"],
  media_decisions: ["media_id", "disposition", "updated_at"],
  notification_rules: ["id", "sync_failure_enabled"],
  notification_events: ["id", "kind", "severity", "created_at"],
  sync_runs: ["id", "trigger", "status", "started_at"],
} as const;

const QUALITY_CONTROL_TABLE_COLUMNS = {
  quality_scan_runs: ["id", "generated_at", "audit_version", "imported_at", "item_count"],
  quality_assessments: ["id", "scan_run_id", "report_item_id", "media_id", "path", "source_confidence", "action_priority"],
  transcode_runs: ["external_run_id", "media_id", "source_path", "state", "source_size_bytes", "output_size_bytes", "updated_at"],
  quality_comparisons: ["id", "external_run_id", "metric", "model", "model_version", "mean_score", "threshold", "passed"],
  stream_validations: ["external_run_id", "hdr_metadata_passed", "audio_passed", "subtitles_passed", "container_passed"],
} as const;

const TDARR_QUEUE_TABLE_COLUMNS = {
  tdarr_queue_items: [
    "id", "batch_id", "media_id", "external_run_id", "source_path", "tdarr_path",
    "tdarr_library_id", "tdarr_library_name", "status", "submitted_at", "last_checked_at",
  ],
} as const;

const QUALITY_INTELLIGENCE_TABLE_COLUMNS = {
  quality_intelligence_reports: [
    "item_key", "media_id", "path", "input_hash", "model", "schema_version",
    "verdict", "worth_transcoding", "confidence", "summary", "rationale",
    "evidence_json", "risks_json", "expected_savings_low", "expected_savings_high",
    "settings_notes", "generated_at", "updated_at", "operator_decision",
    "operator_rating", "operator_note", "operator_updated_at",
  ],
  quality_corpus_analyses: [
    "fingerprint", "model", "sample_count", "summary", "suggestions_json", "generated_at",
  ],
} as const;

const AUTOMATION_CONTROL_TABLE_COLUMNS = {
  tdarr_automation_settings: ["id", "enabled", "batch_size", "max_active", "per_collection_limit", "updated_at"],
  source_upgrade_requests: ["id", "media_id", "source", "instance_id", "external_media_id", "title", "status", "requested_at", "updated_at"],
} as const;

const SOURCE_AUTOPILOT_TABLE_COLUMNS = {
  source_autopilot_settings: ["id", "enabled", "minimum_priority", "max_searches_per_run", "max_searches_per_day", "cooldown_days", "updated_at"],
} as const;

const INTELLIGENCE_REVIEW_TABLE_COLUMNS = {
  quality_recommendation_reviews: [
    "recommendation_key", "fingerprint", "category", "title", "proposed_change",
    "decision", "note", "decided_at", "updated_at",
  ],
} as const;

function hasRequiredColumns(
  database: Database.Database,
  table: string,
  requiredColumns: readonly string[],
): boolean {
  const columns = new Set(
    (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map((column) => column.name),
  );
  return requiredColumns.every((column) => columns.has(column));
}

function inspectBackupFile(path: string): BackupInspection {
  let backup: Database.Database | null = null;

  try {
    backup = new Database(path, { readonly: true, fileMustExist: true });
    const integrity = backup.pragma("integrity_check", { simple: true });
    const foreignKeyViolations = backup.pragma("foreign_key_check") as unknown[];
    const migrations = backup.prepare("SELECT id FROM schema_migrations ORDER BY id ASC").all() as Array<{ id: string }>;
    const schemaVersion = migrations.at(-1)?.id ?? null;
    const schemaIndex = schemaVersion === null ? -1 : SCHEMA_SEQUENCE.indexOf(
      schemaVersion as (typeof SCHEMA_SEQUENCE)[number],
    );

    if (integrity !== "ok" || foreignKeyViolations.length > 0 || schemaIndex < 0) {
      return { valid: false, schemaVersion };
    }

    const expectedMigrations = SCHEMA_SEQUENCE.slice(0, schemaIndex + 1);
    const migrationHistoryIsComplete = migrations.length === expectedMigrations.length
      && migrations.every((migration, index) => migration.id === expectedMigrations[index]);
    const baseStructureIsComplete = Object.entries(BASE_TABLE_COLUMNS)
      .every(([table, columns]) => hasRequiredColumns(backup!, table, columns));
    const artworkColumnsExist = schemaIndex < 1 || hasRequiredColumns(
      backup,
      "media_items",
      ["poster_url", "backdrop_url"],
    );
    const operationsStructureIsComplete = schemaIndex < 2 || Object.entries(OPERATIONS_TABLE_COLUMNS)
      .every(([table, columns]) => hasRequiredColumns(backup!, table, columns));
    const conversionStructureIsComplete = schemaIndex < 4 || hasRequiredColumns(
      backup,
      "conversion_batches",
      schemaIndex < 6
        ? ["batch_id", "selection_hash", "media_ids_json", "status", "created_at", "updated_at"]
        : [
            "batch_id", "selection_hash", "media_ids_json", "status", "created_at",
            "updated_at", "idempotency_key", "payload_json", "attempt_count", "last_attempt_at",
          ],
    );
    const instanceColumnExists = schemaIndex < 5 || hasRequiredColumns(
      backup,
      "media_items",
      ["instance_id"],
    );
    const stableIdentityStructureIsComplete = schemaIndex < 7 || (
      hasRequiredColumns(backup, "media_items", ["series_external_id"])
      && hasRequiredColumns(
        backup,
        "source_instances",
        ["source", "instance_id", "label", "configured", "created_at", "updated_at"],
      )
    );
    const qualityControlStructureIsComplete = schemaIndex < 8 || Object.entries(QUALITY_CONTROL_TABLE_COLUMNS)
      .every(([table, columns]) => hasRequiredColumns(backup!, table, columns));
    const tdarrQueueStructureIsComplete = schemaIndex < 9 || Object.entries(TDARR_QUEUE_TABLE_COLUMNS)
      .every(([table, columns]) => hasRequiredColumns(backup!, table, columns));
    const qualityIntelligenceStructureIsComplete = schemaIndex < 10 || Object.entries(QUALITY_INTELLIGENCE_TABLE_COLUMNS)
      .every(([table, columns]) => hasRequiredColumns(backup!, table, columns));
    const automationControlStructureIsComplete = schemaIndex < 13 || (
      hasRequiredColumns(backup, "tdarr_queue_items", ["terminal_outcome"])
      && Object.entries(AUTOMATION_CONTROL_TABLE_COLUMNS).every(([table, columns]) => hasRequiredColumns(backup!, table, columns))
    );
    const sourceAutopilotStructureIsComplete = schemaIndex < 14 || Object.entries(SOURCE_AUTOPILOT_TABLE_COLUMNS)
      .every(([table, columns]) => hasRequiredColumns(backup!, table, columns));
    const intelligenceReviewStructureIsComplete = schemaIndex < 15 || (
      hasRequiredColumns(backup, "webhook_events", ["media_title", "media_path"])
      && Object.entries(INTELLIGENCE_REVIEW_TABLE_COLUMNS).every(([table, columns]) => hasRequiredColumns(backup!, table, columns))
    );
    const preservationReasonStructureIsComplete = schemaIndex < 16 || (
      hasRequiredColumns(backup, "transcode_runs", ["preservation_reason", "preservation_detail"])
      && hasRequiredColumns(backup, "quality_assessments", ["source_size_bytes"])
    );
    const preservationEvidenceStructureIsComplete = schemaIndex < 17 || hasRequiredColumns(
      backup,
      "transcode_runs",
      ["preservation_evidence_json"],
    );
    const evidenceHardeningStructureIsComplete = schemaIndex < 18 || (
      hasRequiredColumns(backup, "quality_assessments", ["source_imported_at"])
      && hasRequiredColumns(backup, "transcode_runs", ["source_imported_at", "failure_code", "failure_stage", "failure_detail", "failure_retryable"])
      && hasRequiredColumns(backup, "quality_comparisons", ["evidence_scope", "sample_count", "sample_duration_seconds"])
    );
    const historicalEvidenceScopeIsComplete = schemaIndex < 19 || hasRequiredColumns(
      backup,
      "quality_comparisons",
      ["evidence_scope", "sample_count", "sample_duration_seconds"],
    );
    const workspaceCacheStructureIsComplete = schemaIndex < 21 || hasRequiredColumns(
      backup,
      "quality_workspace_cache",
      ["id", "generated_at", "payload_json", "updated_at"],
    );
    const retryStructureIsComplete = schemaIndex < 25 || (
      hasRequiredColumns(backup, "quality_retry_settings", ["id", "enabled", "max_attempts"])
      && hasRequiredColumns(backup, "quality_retry_attempts", ["external_run_id", "source_path", "source_fingerprint", "media_id", "source_size_bytes", "source_imported_at", "attempt", "metric", "cq", "score", "output_percent", "next_cq", "status", "reason", "created_at"])
    );
    const assessmentGenerationStructureIsComplete = schemaIndex < 24 || hasRequiredColumns(
      backup,
      "quality_assessments",
      ["source_mtime_ns", "source_fingerprint", "decision_code", "source_disposition_code"],
    );
    const tdarrSourceMetadataStructureIsComplete = schemaIndex < 27 || hasRequiredColumns(
      backup,
      "tdarr_queue_items",
      ["source_size_bytes", "source_codec"],
    );
    const failureCauseStructureIsComplete = schemaIndex < 35
      || hasRequiredColumns(backup!, "tdarr_queue_items", ["failure_reason_code", "failure_summary", "failure_checked_at"]);

    return {
      valid: (schemaIndex < 52 || hasRequiredColumns(backup, "auth_sessions", ["idle_ttl_ms"]))
        && (schemaIndex < 51 || hasRequiredColumns(backup, "library_integrity_scans", ["imported_since"]))
        && (schemaIndex < 50 || (hasRequiredColumns(backup, "library_integrity_scans", ["id", "status", "total", "checked", "issues", "started_at", "updated_at", "completed_at"])
          && hasRequiredColumns(backup, "library_integrity_files", ["id", "scan_id", "source", "title", "path", "expected_bytes", "status", "reason", "actual_bytes", "bytes_read", "first_zero_offset", "longest_zero_run"])))
        && (schemaIndex < 48 || hasRequiredColumns(backup, "notification_events", ["resolved_at"]))
        && (schemaIndex < 47 || hasRequiredColumns(backup, "quality_assessments", ["recorded_at"]))
        && (schemaIndex < 44 || hasRequiredColumns(backup, "quality_scan_runs", ["content_key", "first_generated_at", "verified_count"]))
        && (schemaIndex < 42 || hasRequiredColumns(backup, "encoder_passes", ["requeued_at"]))
        && (schemaIndex < 41 || hasRequiredColumns(backup, "encoder_passes", ["revision"]))
        && (schemaIndex < 40 || (hasRequiredColumns(backup, "encoder_pass_settings", ["id", "enabled", "max_gpu_percent", "night_start_hour", "night_end_hour"])
          && hasRequiredColumns(backup, "encoder_passes", ["external_run_id", "kind", "media_id", "source_path", "source_size_bytes", "source_imported_at", "basis_run_id", "gpu_percent", "status", "result_run_id", "outcome", "created_at", "updated_at"])))
        && (schemaIndex < 33 || hasRequiredColumns(backup, "recovery_notification_state", ["request_id", "outcome", "run_id", "last_seen_at"]))
        && (schemaIndex < 32 || hasRequiredColumns(backup, "quality_assessments", ["playback_status"]))
        && (schemaIndex < 31 || hasRequiredColumns(backup, "quality_recovery_dispatches", ["plan_run_id", "queue_run_id"]))
        && (schemaIndex < 29 || hasRequiredColumns(backup, "quality_recovery_requests", ["external_run_id", "failed_run_id", "source_path", "media_id", "source_size_bytes", "source_imported_at", "parent_run_id", "attempt", "source_fingerprint", "status", "result_run_id", "created_at"]))
        && (schemaIndex < 26 || hasRequiredColumns(backup, "quality_assessments", ["source_reason_code"])) && retryStructureIsComplete && migrationHistoryIsComplete
        && baseStructureIsComplete
        && artworkColumnsExist
        && operationsStructureIsComplete
        && conversionStructureIsComplete
        && instanceColumnExists
        && stableIdentityStructureIsComplete
        && qualityControlStructureIsComplete
        && tdarrQueueStructureIsComplete
        && qualityIntelligenceStructureIsComplete
        && automationControlStructureIsComplete
        && sourceAutopilotStructureIsComplete
        && intelligenceReviewStructureIsComplete
        && preservationReasonStructureIsComplete
        && preservationEvidenceStructureIsComplete
        && evidenceHardeningStructureIsComplete
        && historicalEvidenceScopeIsComplete
        && workspaceCacheStructureIsComplete
        && assessmentGenerationStructureIsComplete
        && tdarrSourceMetadataStructureIsComplete
        && failureCauseStructureIsComplete,
      schemaVersion,
    };
  } catch {
    return { valid: false, schemaVersion: null };
  } finally {
    backup?.close();
  }
}

/**
 * Why a backup failed its inspection, in counts and table names only: never a
 * path, title or other row content, because the reason is logged and shown.
 */
export function describeBackupProblem(path: string): string {
  let backup: Database.Database | null = null;
  try {
    backup = new Database(path, { readonly: true, fileMustExist: true });
    const integrity = backup.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") return "SQLite-integriteitscontrole faalt";
    const violations = backup.pragma("foreign_key_check") as Array<{ table: string; parent: string }>;
    if (violations.length > 0) {
      const counts = new Map<string, number>();
      for (const violation of violations) {
        const key = `${violation.table} → ${violation.parent}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return `verwijzingsfouten: ${[...counts].map(([key, count]) => `${count}× ${key}`).join(", ")}`;
    }
    return "schema of migratiegeschiedenis onvolledig";
  } catch {
    return "back-up kan niet geopend worden";
  } finally {
    backup?.close();
  }
}

const SIDECAR_SUFFIXES = ["-shm", "-wal", "-journal"] as const;

function deleteSessions(database: Database.Database): void {
  const hasSessions = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'").get();
  if (hasSessions) database.exec("DELETE FROM auth_sessions");
}

/**
 * Takes the sessions out of a finished backup: their hashes and the access-token fingerprint are not data to keep.
 * The copy leaves WAL mode first, so it stays one file without a -wal or -shm next to it, and the freed bytes are overwritten.
 */
function removeSessionsFromBackup(path: string): void {
  const backup = new Database(path, { fileMustExist: true });
  try {
    backup.pragma("journal_mode = DELETE");
    backup.pragma("secure_delete = ON");
    deleteSessions(backup);
  } finally {
    backup.close();
  }
}

function isBackupName(name: string): boolean {
  return /^media-codec-dashboard-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?Z(?:-safety)?\.db$/.test(name);
}

export function applyPendingRestore(sqlitePath: string, backupDir: string): boolean {
  const markerPath = `${sqlitePath}.restore-request.json`;
  if (!existsSync(markerPath)) return false;
  let request: { name?: string };
  try {
    request = JSON.parse(readFileSync(markerPath, "utf8")) as { name?: string };
  } catch {
    unlinkSync(markerPath);
    throw new Error("Invalid pending restore request");
  }
  if (!request.name || !isBackupName(request.name) || basename(request.name) !== request.name) {
    unlinkSync(markerPath);
    throw new Error("Invalid pending restore request");
  }
  const source = join(backupDir, request.name);
  if (!existsSync(source)) {
    unlinkSync(markerPath);
    throw new Error("Pending restore backup no longer exists");
  }
  mkdirSync(backupDir, { recursive: true });
  const stagedPath = `${sqlitePath}.restoring`;
  copyFileSync(source, stagedPath);
  const stagedInspection = inspectBackupFile(stagedPath);

  if (!stagedInspection.valid) {
    unlinkSync(stagedPath);
    unlinkSync(markerPath);
    throw new Error("Pending restore backup failed validation");
  }
  // Sessions are not data to restore: a sign-out everywhere after the backup must stay in force.
  const staged = new Database(stagedPath, { fileMustExist: true });
  try {
    deleteSessions(staged);
  } finally {
    staged.close();
  }

  if (existsSync(sqlitePath)) {
    const safetyName = `media-codec-dashboard-${new Date().toISOString().replaceAll(":", "-").replace(".", "-")}-safety.db`;
    const safetyPath = join(backupDir, safetyName);
    copyFileSync(sqlitePath, safetyPath);

    for (const suffix of ["-journal", "-wal", "-shm"]) {
      const sidecarPath = `${sqlitePath}${suffix}`;
      if (existsSync(sidecarPath)) {
        copyFileSync(sidecarPath, `${safetyPath}${suffix}`);
        unlinkSync(sidecarPath);
      }
    }
  }
  renameSync(stagedPath, sqlitePath);
  unlinkSync(markerPath);
  return true;
}

export function createBackupService(deps: {
  database: DatabaseConnection;
  backupDir: string;
  sqlitePath: string;
  maxBackups?: number;
  inspectBackup?: (path: string) => BackupInspection;
  /** The sessions could not be taken out of a backup; the backup itself is still inspected and kept when intact. */
  onSessionsKept?: (reason: string) => void;
}) {
  const maxBackups = deps.maxBackups ?? 30;
  mkdirSync(deps.backupDir, { recursive: true });

  const inspectBackup = deps.inspectBackup ?? inspectBackupFile;

  function cachePath(name: string): string {
    return join(deps.backupDir, `.${name}.validation.json`);
  }

  function removeValidationCache(name: string): void {
    const path = cachePath(name);
    if (existsSync(path)) unlinkSync(path);
  }

  function readCachedInspection(name: string, stats: Stats): BackupInspection | null {
    try {
      const cached = JSON.parse(readFileSync(cachePath(name), "utf8")) as Partial<BackupValidationCache>;
      if (
        cached.version !== 1 ||
        cached.name !== name ||
        cached.sizeBytes !== stats.size ||
        cached.mtimeMs !== stats.mtimeMs ||
        cached.ctimeMs !== stats.ctimeMs ||
        typeof cached.valid !== "boolean" ||
        !(typeof cached.schemaVersion === "string" || cached.schemaVersion === null)
      ) {
        return null;
      }

      return { valid: cached.valid, schemaVersion: cached.schemaVersion };
    } catch {
      return null;
    }
  }

  function writeCachedInspection(
    name: string,
    stats: Stats,
    inspection: BackupInspection,
  ): void {
    const cached: BackupValidationCache = {
      ...inspection,
      ctimeMs: stats.ctimeMs,
      mtimeMs: stats.mtimeMs,
      name,
      sizeBytes: stats.size,
      version: 1,
    };
    writeFileSync(cachePath(name), JSON.stringify(cached), "utf8");
  }

  function inspectWithCache(
    name: string,
    path: string,
    stats: Stats,
    force = false,
  ): BackupInspection {
    const cached = force ? null : readCachedInspection(name, stats);
    if (cached) return cached;

    const inspection = inspectBackup(path);
    try {
      writeCachedInspection(name, stats, inspection);
    } catch {
      // A read-only backup volume may prevent caching; validation itself still succeeded.
    }
    return inspection;
  }

  function removeSidecars(path: string): void {
    for (const suffix of SIDECAR_SUFFIXES) {
      if (existsSync(`${path}${suffix}`)) unlinkSync(`${path}${suffix}`);
    }
  }

  /** Sidecar files a rejected backup left before they were removed with it. */
  function removeOrphanSidecars(): void {
    for (const name of readdirSync(deps.backupDir)) {
      const suffix = SIDECAR_SUFFIXES.find((candidate) => name.endsWith(candidate));
      if (!suffix) continue;
      const database = name.slice(0, -suffix.length);
      if (isBackupName(database) && !existsSync(join(deps.backupDir, database))) unlinkSync(join(deps.backupDir, name));
    }
  }

  /**
   * When the newest backup was written, without inspecting any file: a backup
   * that failed its inspection was removed when it was made.
   */
  function newestBackupAt(): Date | null {
    // The same Date list() reports as createdAt.
    let newest: Date | null = null;
    for (const name of readdirSync(deps.backupDir)) {
      // A restore's safety copy is not a scheduled backup: it must not postpone the next one.
      if (!isBackupName(name) || name.endsWith("-safety.db")) continue;
      const modified = statSync(join(deps.backupDir, name)).mtime;
      if (newest === null || modified.getTime() > newest.getTime()) newest = modified;
    }
    return newest;
  }

  function list(): BackupInfo[] {
    return readdirSync(deps.backupDir)
      .filter(isBackupName)
      .map((name) => {
        const path = join(deps.backupDir, name);
        const stats = statSync(path);
        return {
          name,
          createdAt: stats.mtime.toISOString(),
          sizeBytes: stats.size,
          ...inspectWithCache(name, path, stats),
        };
      })
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  return {
    list,
    newestBackupAt,
    async create(): Promise<BackupInfo> {
      const stamp = new Date().toISOString().replaceAll(":", "-").replace(".", "-");
      const name = `media-codec-dashboard-${stamp}.db`;
      const path = join(deps.backupDir, name);
      try {
        await deps.database.backup(path);
      } catch (error) {
        // A failed online backup (e.g. a full disk) can leave a partial file with a valid backup name;
        // it must never count as the newest backup or postpone the next scheduled one.
        if (existsSync(path)) unlinkSync(path);
        removeSidecars(path);
        throw error;
      }
      try {
        removeSessionsFromBackup(path);
      } catch (error) {
        deps.onSessionsKept?.(error instanceof Error ? error.message : "unknown error");
      }
      const stats = statSync(path);
      const inspection = inspectWithCache(name, path, stats, true);
      const info: BackupInfo = {
        name,
        createdAt: stats.mtime.toISOString(),
        sizeBytes: stats.size,
        ...inspection,
      };
      if (!info.valid) {
        const problem = describeBackupProblem(path);
        unlinkSync(path);
        removeSidecars(path);
        removeValidationCache(name);
        throw new Error(`The SQLite backup failed its integrity check: ${problem}`);
      }
      removeOrphanSidecars();
      for (const expired of list().slice(maxBackups)) {
        unlinkSync(join(deps.backupDir, expired.name));
        removeValidationCache(expired.name);
      }
      return info;
    },
    resolve(name: string): string | null {
      if (!isBackupName(name) || basename(name) !== name) return null;
      const path = join(deps.backupDir, name);
      return existsSync(path) ? path : null;
    },
    scheduleRestore(name: string): void {
      const path = this.resolve(name);
      if (!path) throw new Error("Backup is missing or failed validation");
      const inspection = inspectWithCache(name, path, statSync(path), true);
      if (!inspection.valid) throw new Error("Backup is missing or failed validation");
      writeFileSync(`${deps.sqlitePath}.restore-request.json`, JSON.stringify({ name }), { encoding: "utf8", flag: "wx" });
    },
  };
}
