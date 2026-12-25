import type { DatabaseConnection } from "../db/connection";
import { createTableWriteRevision } from "../db/tableWriteRevision";
import { reportedElsewhereSql } from "./jobResults";
import { createMediaTimelineReader } from "./mediaTimeline";

/** Every table LEDGER_CTES reads: a write to any of them can change a ledger row. */
export const LEDGER_SOURCE_TABLES = ["media_items", "quality_scan_runs", "quality_assessments", "transcode_runs", "quality_comparisons", "stream_validations"] as const;
/** Distinct filter/sort/page combinations kept per ledger revision. */
const LEDGER_CACHE_ENTRIES = 24;

/** Whether the current physical file can be attributed to this platform. */
export type LedgerOrigin = "converted" | "native-av1" | "not-converted";

/** The last generation-matched outcome for the current physical file. */
export type LedgerOutcome = "converted" | "retained" | "failed" | "processing" | "not-submitted";

export type LedgerItem = {
  mediaId: number;
  title: string;
  /** Episode(s) or edition, so a row identifies the physical file. */
  secondaryTitle: string | null;
  path: string;
  currentCodec: string;
  sizeBytes: number | null;
  posterUrl: string | null;
  origin: LedgerOrigin;
  outcome: LedgerOutcome;
  sourceCodec: string | null;
  outputCodec: string | null;
  sourceSizeBytes: number | null;
  outputSizeBytes: number | null;
  savingPercent: number | null;
  completedAt: string | null;
  reason: string;
};

export type LedgerQuery = {
  limit: number;
  offset: number;
  origin?: LedgerOrigin;
  outcome?: LedgerOutcome;
  sourceCodec?: string;
  currentCodec?: string;
  search?: string;
  sort?: "completed" | "title" | "size" | "saving" | "saving-percent";
  direction?: "asc" | "desc";
  completedFrom?: string;
  completedBefore?: string;
};

export type LedgerPage = {
  items: LedgerItem[];
  summary: { verifiedConversions: number; savedBytes: number; sourceBytes: number; savingPercent: number | null };
  page: { limit: number; offset: number; returned: number; total: number; hasMore: boolean };
};

export type AttemptQuery = { limit: number; offset: number; completedFrom?: string; completedBefore?: string;
  outcome?: "completed" | "retained" | "failed" | "processing" | "queued"; failureCode?: string; search?: string; direction?: "asc" | "desc" };

// One job, one attempt: the same runs as the statistics count, whose days link to this list.
const ATTEMPT_ROWS = `WITH attempts AS (
  SELECT tr.external_run_id AS id, tr.media_id AS mediaId, COALESCE(m.title, tr.source_path) AS title,
    tr.source_path AS sourcePath, tr.state, COALESCE(tr.completed_at, tr.updated_at) AS activityAt,
    tr.started_at AS startedAt, tr.completed_at AS completedAt,
    tr.source_codec AS sourceCodec, tr.output_codec AS outputCodec,
    tr.failure_code AS failureCode, tr.failure_stage AS failureStage,
    COALESCE(tr.preservation_detail,tr.failure_detail,tr.error) AS detail,
    CASE WHEN tr.terminal_outcome = 'retained' OR (tr.state = 'failed' AND (tr.preservation_reason IS NOT NULL OR tr.error LIKE 'Bewust behouden:%')) THEN 'retained'
      ELSE tr.state END AS outcome
  FROM transcode_runs tr LEFT JOIN media_items m ON m.id = tr.media_id
  WHERE NOT ${reportedElsewhereSql("tr")}
)`;
const ATTEMPT_FILTER = `WHERE (@completedFrom IS NULL OR julianday(activityAt) >= julianday(@completedFrom))
  AND (@completedBefore IS NULL OR julianday(activityAt) < julianday(@completedBefore))
  AND (@outcome IS NULL OR outcome = @outcome)
  AND (@failureCode IS NULL OR (outcome = 'failed' AND COALESCE(failureCode, 'unspecified') = @failureCode))
  AND (@search IS NULL OR title LIKE @search OR sourcePath LIKE @search OR id LIKE @search)`;

export type VerifiedSavingsSummary = {
  verifiedConversions: number;
  sourceBytes: number;
  outputBytes: number;
  savedBytes: number;
  savingPercent: number | null;
};

type LedgerRow = {
  media_id: number;
  title: string;
  secondary_title: string | null;
  path: string;
  current_codec: string;
  size_bytes: number | null;
  poster_url: string | null;
  report_item_id: string | null;
  recommendation: string | null;
  reasons: string | null;
  run_state: string | null;
  terminal_outcome: string | null;
  error: string | null;
  preservation_reason: string | null;
  preservation_detail: string | null;
  source_codec: string | null;
  output_codec: string | null;
  source_size_bytes: number | null;
  output_size_bytes: number | null;
  failure_code: string | null;
  failure_stage: string | null;
  failure_detail: string | null;
  completed_at: string | null;
  comparison_count: number;
  comparison_failures: number;
  validation_present: number;
  validation_passed: number;
  classified_origin: LedgerOrigin;
  classified_outcome: LedgerOutcome;
  total_count: number;
  verified_conversions: number;
  saved_bytes: number;
  source_bytes: number;
};

function classifyReason(row: LedgerRow): string {
  if (row.classified_outcome === "processing") {
    return "Wordt op dit moment door Tdarr verwerkt.";
  }
  if (row.classified_outcome === "retained") {
    const detail = row.preservation_detail?.trim();
    const code = row.preservation_reason ?? "onbekend";
    return detail ? `Bewust behouden (${code}): ${detail}` : `Bewust behouden (${code}).`;
  }
  if (row.classified_outcome === "converted") {
    return "Door dit platform omgezet naar AV1 en door de definitieve kwaliteitscontrole geraakt.";
  }
  if (row.classified_outcome === "failed") {
    if (row.run_state === "completed") {
      if (row.comparison_failures > 0) return "De encode werd afgekeurd door de objectieve kwaliteitscontrole.";
      if (row.validation_present > 0 && row.validation_passed === 0) return "De encode werd afgekeurd door de stream- of HDR-validatie.";
      return "De encode werd afgerond, maar kon niet als huidige, geverifieerde AV1-output worden bewezen.";
    }
    const detail = row.failure_detail?.trim();
    const stage = row.failure_stage ? ` in fase ${row.failure_stage}` : "";
    const code = row.failure_code ?? row.error ?? "onbekende fout";
    return detail ? `Mislukt (${code})${stage}: ${detail}` : `Mislukt (${code})${stage}.`;
  }
  if (row.classified_origin === "native-av1") {
    return "Was al AV1 bij de eerste bekende generatie; nooit door dit platform omgezet.";
  }
  if (row.run_state === "completed") {
    return "Een conversiepoging is geregistreerd, maar definitief generatie- en kwaliteitsbewijs ontbreekt.";
  }
  if (row.report_item_id === null) {
    return "Nog niet beoordeeld door de kwaliteitsauditor.";
  }
  return row.reasons?.trim() || row.recommendation?.trim() || "Beoordeeld, nog niet aangeboden aan Tdarr.";
}

function toItem(row: LedgerRow): LedgerItem {
  const savingPercent = row.source_size_bytes && row.output_size_bytes != null
    ? Math.round((1 - row.output_size_bytes / row.source_size_bytes) * 1000) / 10
    : null;
  return {
    mediaId: row.media_id,
    title: row.title,
    secondaryTitle: row.secondary_title,
    path: row.path,
    currentCodec: row.current_codec,
    sizeBytes: row.size_bytes,
    posterUrl: row.poster_url,
    origin: row.classified_origin,
    outcome: row.classified_outcome,
    sourceCodec: row.source_codec,
    outputCodec: row.output_codec,
    sourceSizeBytes: row.source_size_bytes,
    outputSizeBytes: row.output_size_bytes,
    savingPercent,
    completedAt: row.completed_at,
    reason: classifyReason(row),
  };
}

// All joins below are generation-aware and collapse logical episode records to
// one physical path. A stale path-only run must never claim a replacement file.
export const LEDGER_CTES = `
  WITH physical_media AS (
    SELECT
      m.id AS media_id,
      m.title,
      (
        SELECT GROUP_CONCAT(episode.secondary_title, ' · ')
        FROM (
          SELECT DISTINCT linked.secondary_title
          FROM media_items linked
          WHERE linked.path = m.path COLLATE NOCASE
            AND linked.secondary_title IS NOT NULL
            AND TRIM(linked.secondary_title) <> ''
          ORDER BY linked.secondary_title COLLATE NOCASE ASC
        ) episode
      ) AS secondary_title,
      m.path,
      m.codec_normalized AS current_codec,
      m.size_bytes,
      m.poster_url,
      (SELECT MAX(linked.last_imported_at) FROM media_items linked WHERE linked.path = m.path COLLATE NOCASE) AS last_imported_at
    FROM media_items m
    WHERE m.id = (
      SELECT MIN(representative.id)
      FROM media_items representative
      WHERE representative.path = m.path COLLATE NOCASE
    )
  ), latest_scan AS (
    SELECT id
    FROM quality_scan_runs
    WHERE completed_at IS NOT NULL
    ORDER BY generated_at DESC, imported_at DESC
    LIMIT 1
  ), latest_assessments AS (
    SELECT qa.*
    FROM quality_assessments qa
    INNER JOIN latest_scan ls ON ls.id = qa.scan_run_id
    WHERE qa.id = (
      SELECT MAX(newer.id)
      FROM quality_assessments newer
      WHERE newer.scan_run_id = qa.scan_run_id
        AND newer.path = qa.path COLLATE NOCASE
    )
  ), run_evidence AS (
    SELECT
      tr.external_run_id,
      COUNT(qc.id) AS comparison_count,
      COALESCE(SUM(CASE WHEN qc.passed = 0 THEN 1 ELSE 0 END), 0) AS comparison_failures,
      CASE WHEN sv.external_run_id IS NULL THEN 0 ELSE 1 END AS validation_present,
      CASE WHEN sv.external_run_id IS NOT NULL
        AND sv.hdr_metadata_passed = 1
        AND sv.audio_passed = 1
        AND sv.subtitles_passed = 1
        AND sv.container_passed = 1 THEN 1 ELSE 0 END AS validation_passed
    FROM transcode_runs tr
    LEFT JOIN quality_comparisons qc ON qc.external_run_id = tr.external_run_id
    LEFT JOIN stream_validations sv ON sv.external_run_id = tr.external_run_id
    GROUP BY tr.external_run_id
  ), current_run_candidates AS (
    SELECT tr.*, evidence.comparison_count, evidence.comparison_failures,
      evidence.validation_present, evidence.validation_passed
    FROM transcode_runs tr
    INNER JOIN physical_media media ON media.path = tr.source_path COLLATE NOCASE
    INNER JOIN run_evidence evidence ON evidence.external_run_id = tr.external_run_id
    WHERE (
      (tr.state = 'completed'
        AND tr.output_size_bytes IS NOT NULL
        AND media.size_bytes IS NOT NULL
        AND tr.output_size_bytes = media.size_bytes)
      OR
      (tr.state <> 'completed'
        AND tr.source_size_bytes IS NOT NULL
        AND media.size_bytes IS NOT NULL
        AND tr.source_size_bytes = media.size_bytes
        AND (tr.source_imported_at IS NULL OR media.last_imported_at IS NULL OR tr.source_imported_at = media.last_imported_at))
    )
  ), latest_runs AS (
    SELECT candidate.*
    FROM current_run_candidates candidate
    WHERE NOT EXISTS (
      SELECT 1
      FROM current_run_candidates newer
      WHERE newer.source_path = candidate.source_path COLLATE NOCASE
        AND (
          newer.created_at > candidate.created_at
          OR (newer.created_at = candidate.created_at AND newer.updated_at > candidate.updated_at)
          OR (newer.created_at = candidate.created_at AND newer.updated_at = candidate.updated_at AND newer.external_run_id > candidate.external_run_id)
        )
    )
  ), evidence_rows AS (
    SELECT
      media.media_id,
      media.title,
      media.secondary_title,
      media.path,
      media.current_codec,
      media.size_bytes,
      media.poster_url,
      qa.report_item_id,
      qa.recommendation,
      qa.reasons,
      run.state AS run_state,
      run.terminal_outcome,
      run.error,
      run.preservation_reason,
      run.preservation_detail,
      run.source_codec,
      run.output_codec,
      run.source_size_bytes,
      run.output_size_bytes,
      run.failure_code,
      run.failure_stage,
      run.failure_detail,
      run.completed_at,
      run.external_run_id,
      COALESCE(run.comparison_count, 0) AS comparison_count,
      COALESCE(run.comparison_failures, 0) AS comparison_failures,
      COALESCE(run.validation_present, 0) AS validation_present,
      COALESCE(run.validation_passed, 0) AS validation_passed
    FROM physical_media media
    LEFT JOIN latest_assessments qa ON qa.path = media.path COLLATE NOCASE
    LEFT JOIN latest_runs run ON run.source_path = media.path COLLATE NOCASE
  ), classified AS (
    SELECT evidence_rows.*,
      CASE
        WHEN run_state IN ('queued', 'processing') THEN 'processing'
        WHEN terminal_outcome = 'retained'
          OR (run_state = 'failed' AND (preservation_reason IS NOT NULL OR error LIKE 'Bewust behouden:%')) THEN 'retained'
        WHEN run_state = 'failed' THEN 'failed'
        WHEN run_state = 'completed'
          AND LOWER(COALESCE(output_codec, '')) = 'av1'
          AND current_codec = 'av1'
          AND output_size_bytes = size_bytes
          AND comparison_count > 0
          AND comparison_failures = 0
          AND validation_present = 1
          AND validation_passed = 1 THEN 'converted'
        WHEN run_state = 'completed' AND (comparison_failures > 0 OR (validation_present = 1 AND validation_passed = 0)) THEN 'failed'
        ELSE 'not-submitted'
      END AS classified_outcome,
      CASE
        WHEN run_state = 'completed'
          AND LOWER(COALESCE(output_codec, '')) = 'av1'
          AND current_codec = 'av1'
          AND output_size_bytes = size_bytes
          AND comparison_count > 0
          AND comparison_failures = 0
          AND validation_present = 1
          AND validation_passed = 1 THEN 'converted'
        WHEN run_state IS NULL AND current_codec = 'av1' THEN 'native-av1'
        ELSE 'not-converted'
      END AS classified_origin
    FROM evidence_rows
  )
`;

const FILTER = `
  WHERE (@origin IS NULL OR classified_origin = @origin)
    AND (@outcome IS NULL OR classified_outcome = @outcome)
    AND (@completedFrom IS NULL OR julianday(completed_at) >= julianday(@completedFrom))
    AND (@completedBefore IS NULL OR julianday(completed_at) < julianday(@completedBefore))
    AND (@sourceCodec IS NULL OR source_codec = @sourceCodec)
    AND (@currentCodec IS NULL OR current_codec = @currentCodec)
    AND (@search IS NULL OR title LIKE @search OR secondary_title LIKE @search OR path LIKE @search)
`;

export function createConversionLedgerRepository(database: DatabaseConnection) {
  const timelineReader = createMediaTimelineReader(database);
  // The ledger classifies the whole library on every read (about a second on
  // the live library). Its result only changes when one of its tables does, so
  // pages are kept until the revision moves; nothing time-dependent is read.
  const ledgerRevision = createTableWriteRevision(database, "ledger_revision", LEDGER_SOURCE_TABLES);
  let pageCache: { revision: string; pages: Map<string, LedgerPage>; summary: VerifiedSavingsSummary | null } | null = null;
  const cacheFor = (): typeof pageCache => {
    // Inside a transaction the rows may still be rolled back, and a rollback
    // does not move the revision: such a read is neither served nor kept.
    if (database.inTransaction) return null;
    const revision = ledgerRevision();
    if (revision === null) return null;
    if (pageCache?.revision !== revision) pageCache = { revision, pages: new Map(), summary: null };
    return pageCache;
  };
  const listStatement = database.prepare(`
    ${LEDGER_CTES}, filtered AS (
      SELECT * FROM classified
      ${FILTER}
    )
    SELECT filtered.*, COUNT(*) OVER () AS total_count,
      SUM(CASE WHEN classified_outcome = 'converted' AND source_size_bytes IS NOT NULL AND output_size_bytes IS NOT NULL THEN 1 ELSE 0 END) OVER () AS verified_conversions,
      COALESCE(SUM(CASE WHEN classified_outcome = 'converted' THEN source_size_bytes - output_size_bytes END) OVER (), 0) AS saved_bytes,
      COALESCE(SUM(CASE WHEN classified_outcome = 'converted' AND output_size_bytes IS NOT NULL THEN source_size_bytes END) OVER (), 0) AS source_bytes
    FROM filtered
    ORDER BY
      CASE @sort WHEN 'completed' THEN completed_at IS NULL WHEN 'size' THEN size_bytes IS NULL
        WHEN 'saving-percent' THEN classified_outcome != 'converted' OR source_size_bytes IS NULL OR source_size_bytes <= 0 OR output_size_bytes IS NULL
        WHEN 'saving' THEN classified_outcome != 'converted' OR source_size_bytes IS NULL OR output_size_bytes IS NULL ELSE 0 END ASC,
      CASE WHEN @direction = 'asc' AND @sort = 'completed' THEN julianday(completed_at) END ASC,
      CASE WHEN @direction = 'desc' AND @sort = 'completed' THEN julianday(completed_at) END DESC,
      CASE WHEN @direction = 'asc' AND @sort = 'size' THEN size_bytes END ASC,
      CASE WHEN @direction = 'desc' AND @sort = 'size' THEN size_bytes END DESC,
      CASE WHEN @direction = 'asc' AND @sort = 'saving' AND classified_outcome = 'converted' THEN source_size_bytes - output_size_bytes END ASC,
      CASE WHEN @direction = 'desc' AND @sort = 'saving' AND classified_outcome = 'converted' THEN source_size_bytes - output_size_bytes END DESC,
      CASE WHEN @direction = 'asc' AND @sort = 'saving-percent' AND classified_outcome = 'converted' THEN 1.0 - 1.0 * output_size_bytes / NULLIF(source_size_bytes, 0) END ASC,
      CASE WHEN @direction = 'desc' AND @sort = 'saving-percent' AND classified_outcome = 'converted' THEN 1.0 - 1.0 * output_size_bytes / NULLIF(source_size_bytes, 0) END DESC,
      CASE WHEN @sort = 'title' AND @direction = 'desc' THEN title END COLLATE NOCASE DESC,
      title COLLATE NOCASE ASC, COALESCE(secondary_title, '') COLLATE NOCASE ASC, media_id ASC
    LIMIT @limit OFFSET @offset
  `);
  const summaryStatement = database.prepare(`
    ${LEDGER_CTES}
    SELECT
      COUNT(*) AS verifiedConversions,
      COALESCE(SUM(source_size_bytes), 0) AS sourceBytes,
      COALESCE(SUM(output_size_bytes), 0) AS outputBytes,
      COALESCE(SUM(source_size_bytes - output_size_bytes), 0) AS savedBytes
    FROM classified
    WHERE classified_origin = 'converted'
      AND classified_outcome = 'converted'
      AND source_size_bytes IS NOT NULL
      AND output_size_bytes IS NOT NULL
  `);

  return {
    attempts(query: AttemptQuery) {
      const params = { limit: query.limit, offset: query.offset, completedFrom: query.completedFrom ?? null, completedBefore: query.completedBefore ?? null,
        outcome: query.outcome ?? null, failureCode: query.failureCode ?? null, search: query.search ? `%${query.search}%` : null };
      const direction = query.direction === "asc" ? "ASC" : "DESC";
      const items = database.prepare(`${ATTEMPT_ROWS} SELECT * FROM attempts ${ATTEMPT_FILTER}
        ORDER BY julianday(activityAt) ${direction}, id ${direction} LIMIT @limit OFFSET @offset`).all(params);
      const { total } = database.prepare(`${ATTEMPT_ROWS} SELECT COUNT(*) AS total FROM attempts ${ATTEMPT_FILTER}`).get(params) as { total: number };
      const failureCodes = (database.prepare(`SELECT DISTINCT COALESCE(tr.failure_code, 'unspecified') AS code FROM transcode_runs tr
        WHERE tr.state='failed' AND tr.preservation_reason IS NULL AND COALESCE(tr.error,'') NOT LIKE 'Bewust behouden:%' AND NOT ${reportedElsewhereSql("tr")} ORDER BY code`).all() as { code: string }[]).map(row => row.code);
      return { items, failureCodes, page: { limit: query.limit, offset: query.offset, returned: items.length, total, hasMore: query.offset + items.length < total } };
    },
    // Chronological story per media item; see mediaTimeline.ts.
    timeline: timelineReader.timeline,
    evidence(mediaId: number, offset = 0) {
      const media = database.prepare(`${LEDGER_CTES} SELECT media_id, path, external_run_id FROM classified WHERE path = (SELECT path FROM media_items WHERE id = ?) COLLATE NOCASE`).get(mediaId) as { media_id: number; path: string; external_run_id: string | null } | undefined;
      if (!media) return null;
      const runs = database.prepare(`SELECT external_run_id AS id, state, terminal_outcome AS terminalOutcome,
        started_at AS startedAt, completed_at AS completedAt, created_at AS createdAt,
        source_imported_at AS sourceImportedAt, source_size_bytes AS sourceSizeBytes,
        output_size_bytes AS outputSizeBytes, failure_code AS failureCode, failure_stage AS failureStage,
        COALESCE(failure_detail, preservation_detail, error) AS detail,
        preservation_reason AS preservationReason, pipeline_version AS pipelineVersion,
        policy_version AS policyVersion, COUNT(*) OVER () AS total
        FROM transcode_runs WHERE source_path = ? COLLATE NOCASE
        ORDER BY created_at DESC, updated_at DESC, external_run_id DESC LIMIT 25 OFFSET ?`).all(media.path, offset) as Array<{
          id: string; state: string; terminalOutcome: string | null; startedAt: string | null; completedAt: string | null;
          createdAt: string; sourceImportedAt: string | null; sourceSizeBytes: number | null; outputSizeBytes: number | null;
          failureCode: string | null; failureStage: string | null; detail: string | null; preservationReason: string | null;
          pipelineVersion: string | null; policyVersion: string | null; total: number;
        }>;
      const comparisons = database.prepare(`SELECT metric, model, model_version AS modelVersion, mean_score AS meanScore,
        threshold, passed, evidence_scope AS scope, sample_count AS sampleCount, sample_duration_seconds AS sampleDurationSeconds
        FROM quality_comparisons WHERE external_run_id = ? ORDER BY metric, model, model_version`);
      const validation = database.prepare(`SELECT hdr_metadata_passed AS hdr, audio_passed AS audio,
        subtitles_passed AS subtitles, container_passed AS container FROM stream_validations WHERE external_run_id = ?`);
      return {
        mediaId, currentRunId: media.external_run_id,
        attempts: runs.map(({ total: _total, ...run }) => ({
          ...run, current: run.id === media.external_run_id,
          comparisons: (comparisons.all(run.id) as Array<{ metric: string; model: string; modelVersion: string; meanScore: number; threshold: number; passed: number; scope: string | null; sampleCount: number | null; sampleDurationSeconds: number | null }>).map((value) => ({ ...value, passed: value.passed === 1 })),
          validation: validation.get(run.id) as { hdr: number; audio: number; subtitles: number; container: number } | undefined ?? null,
        })),
        page: { offset, limit: 25, total: runs[0]?.total ?? 0, hasMore: offset + runs.length < (runs[0]?.total ?? 0) },
      };
    },
    summary(): VerifiedSavingsSummary {
      const cache = cacheFor();
      if (cache?.summary) return cache.summary;
      const row = summaryStatement.get() as Omit<VerifiedSavingsSummary, "savingPercent">;
      const summary = {
        ...row,
        savingPercent: row.sourceBytes > 0
          ? Math.round((row.savedBytes / row.sourceBytes) * 10_000) / 100
          : null,
      };
      if (cache) cache.summary = summary;
      return summary;
    },
    list(query: LedgerQuery): LedgerPage {
      // The CSV export reads the full population once; it is not kept.
      const cache = query.limit > 0 ? cacheFor() : null;
      const key = JSON.stringify([query.limit, query.offset, query.origin ?? null, query.outcome ?? null, query.sourceCodec ?? null,
        query.currentCodec ?? null, query.search ?? null, query.sort ?? null, query.direction ?? null, query.completedFrom ?? null, query.completedBefore ?? null]);
      const cached = cache?.pages.get(key);
      if (cached) return cached;
      const result = listPage(query);
      if (cache) {
        if (cache.pages.size >= LEDGER_CACHE_ENTRIES) cache.pages.delete(cache.pages.keys().next().value!);
        cache.pages.set(key, result);
      }
      return result;
    },
  };
  function listPage(query: LedgerQuery): LedgerPage {
    const params = {
      origin: query.origin ?? null,
      completedFrom: query.completedFrom ?? null,
      completedBefore: query.completedBefore ?? null,
      outcome: query.outcome ?? null,
      sourceCodec: query.sourceCodec ?? null,
      currentCodec: query.currentCodec ?? null,
      search: query.search ? `%${query.search}%` : null,
      limit: query.limit,
      offset: query.offset,
      sort: query.sort ?? "completed",
      direction: query.direction ?? "desc",
    };
    const rows = listStatement.all(params) as LedgerRow[];
    // A removed last page still returns the filtered population, never a false empty library.
    const totals = rows[0] ?? database.prepare(`${LEDGER_CTES}
      SELECT COUNT(*) AS total_count,
        COALESCE(SUM(CASE WHEN classified_outcome = 'converted' AND source_size_bytes IS NOT NULL AND output_size_bytes IS NOT NULL THEN 1 ELSE 0 END), 0) AS verified_conversions,
        COALESCE(SUM(CASE WHEN classified_outcome = 'converted' THEN source_size_bytes - output_size_bytes END), 0) AS saved_bytes,
        COALESCE(SUM(CASE WHEN classified_outcome = 'converted' AND output_size_bytes IS NOT NULL THEN source_size_bytes END), 0) AS source_bytes
      FROM classified ${FILTER}`).get(params) as Pick<LedgerRow, "total_count" | "verified_conversions" | "saved_bytes" | "source_bytes">;
    const total = totals.total_count;
    const items = rows.map(toItem);
    return {
      items,
      summary: { verifiedConversions: totals.verified_conversions, savedBytes: totals.saved_bytes, sourceBytes: totals.source_bytes,
        savingPercent: totals.source_bytes > 0 ? Math.round(totals.saved_bytes / totals.source_bytes * 10000) / 100 : null },
      page: {
        limit: query.limit,
        offset: query.offset,
        returned: items.length,
        total,
        hasMore: query.offset + items.length < total,
      },
    };
  }
}

export type ConversionLedgerRepository = ReturnType<typeof createConversionLedgerRepository>;

const sharedRepositories = new WeakMap<DatabaseConnection, ConversionLedgerRepository>();

/** One ledger repository, and so one page cache and one set of prepared statements, per connection. */
export function sharedConversionLedgerRepository(database: DatabaseConnection): ConversionLedgerRepository {
  let repository = sharedRepositories.get(database);
  if (!repository) { repository = createConversionLedgerRepository(database); sharedRepositories.set(database, repository); }
  return repository;
}
