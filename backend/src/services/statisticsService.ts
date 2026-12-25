import type { DatabaseConnection } from "../db/connection";
import { LEDGER_CTES, sharedConversionLedgerRepository } from "../repositories/conversionLedgerRepository";
import { reportedElsewhereSql } from "../repositories/jobResults";

export type StatisticsPayload = ReturnType<ReturnType<typeof createStatisticsService>["get"]>;

export type DistributionRow = { key: string; files: number; bytes: number };
type MetricRow = { value: number | null };

export const physicalMediaCte = `
  WITH ranked_media AS (
    SELECT m.*,
      ROW_NUMBER() OVER (
        PARTITION BY LOWER(m.path)
        ORDER BY m.updated_at DESC, m.id DESC
      ) AS physical_rank,
      COUNT(*) OVER (PARTITION BY LOWER(m.path)) AS logical_references
    FROM media_items m
  ), physical_media AS (
    SELECT * FROM ranked_media WHERE physical_rank = 1
  )
`;

export function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Most files first; equal counts in key order, so the order never depends on a query plan. */
export function sortDistribution(rows: DistributionRow[]): DistributionRow[] {
  return rows.sort((left, right) => right.files - left.files || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

export const RECENT_QUALITY_RUNS_LIMIT = 80;

/**
 * The most recently measured runs: each run's latest VMAF result, newest
 * first. With `onlyRuns` the statement takes `@runs`, a JSON list of run ids,
 * and reads only those runs and the media on their paths.
 */
export function recentQualityRunsSql(onlyRuns: boolean): string {
  const runFilter = onlyRuns ? " AND qc.external_run_id IN (SELECT CAST(value AS TEXT) FROM json_each(@runs))" : "";
  const mediaFilter = onlyRuns
    ? ` WHERE m.path COLLATE NOCASE IN (SELECT listed.source_path FROM transcode_runs listed
        WHERE listed.external_run_id IN (SELECT CAST(value AS TEXT) FROM json_each(@runs)))`
    : "";
  return `
    WITH latest_vmaf AS (
      SELECT qc.*, ROW_NUMBER() OVER (PARTITION BY qc.external_run_id ORDER BY qc.created_at DESC, qc.id DESC) AS metric_rank
      FROM quality_comparisons qc WHERE qc.metric = 'vmaf'${runFilter}
    ), current_media AS (
      SELECT m.*, ROW_NUMBER() OVER (PARTITION BY LOWER(m.path) ORDER BY m.updated_at DESC, m.id DESC) AS media_rank
      FROM media_items m${mediaFilter}
    )
    SELECT tr.external_run_id, COALESCE(cm.title, tr.source_path) AS title, tr.source_path,
      tr.completed_at, tr.updated_at, tr.source_codec, tr.output_codec, tr.pipeline_version,
      tr.policy_version, tr.output_generation_key, tr.terminal_outcome, tr.source_size_bytes,
      tr.output_size_bytes, qc.mean_score, qc.percentile_1, qc.percentile_5, qc.passed,
      qc.evidence_scope, qc.sample_count, qc.sample_duration_seconds,
      CASE WHEN sv.external_run_id IS NULL THEN NULL
        WHEN sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1 AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END AS validation_passed,
      CASE WHEN cm.id IS NOT NULL AND tr.output_size_bytes IS NOT NULL AND cm.size_bytes = tr.output_size_bytes THEN 1 ELSE 0 END AS current_generation
    FROM transcode_runs tr
    JOIN latest_vmaf qc ON qc.external_run_id = tr.external_run_id AND qc.metric_rank = 1
    LEFT JOIN stream_validations sv ON sv.external_run_id = tr.external_run_id
    LEFT JOIN current_media cm ON cm.path = tr.source_path COLLATE NOCASE AND cm.media_rank = 1
    ORDER BY qc.created_at DESC, qc.id DESC LIMIT ${RECENT_QUALITY_RUNS_LIMIT}
  `;
}

export type RecentQualityRunRow = {
  external_run_id: string; title: string; source_path: string; completed_at: string | null; updated_at: string;
  source_codec: string | null; output_codec: string | null; pipeline_version: string | null; policy_version: string | null;
  output_generation_key: string | null; terminal_outcome: string | null; source_size_bytes: number | null; output_size_bytes: number | null;
  mean_score: number; percentile_1: number | null; percentile_5: number | null; passed: number; evidence_scope: string | null;
  sample_count: number | null; sample_duration_seconds: number | null; validation_passed: number | null; current_generation: number;
};

export function mapRecentQualityRun(row: RecentQualityRunRow) {
  return {
    externalRunId: row.external_run_id,
    title: row.title,
    sourcePath: row.source_path,
    completedAt: row.completed_at ?? row.updated_at,
    sourceCodec: row.source_codec,
    outputCodec: row.output_codec,
    pipelineVersion: row.pipeline_version,
    policyVersion: row.policy_version,
    outputGenerationKey: row.output_generation_key,
    terminalOutcome: row.terminal_outcome,
    sourceSizeBytes: row.source_size_bytes,
    outputSizeBytes: row.output_size_bytes,
    savingPercent: row.source_size_bytes && row.output_size_bytes != null ? round((1 - row.output_size_bytes / row.source_size_bytes) * 100) : null,
    meanScore: round(row.mean_score, 2),
    percentile1: row.percentile_1 == null ? null : round(row.percentile_1, 2),
    percentile5: row.percentile_5 == null ? null : round(row.percentile_5, 2),
    passed: row.passed === 1,
    evidenceScope: row.evidence_scope,
    sampleCount: row.sample_count,
    sampleDurationSeconds: row.sample_duration_seconds,
    validationPassed: row.validation_passed == null ? null : row.validation_passed === 1,
    currentGeneration: row.current_generation === 1,
  };
}

export function toDistribution(rows: DistributionRow[]) {
  const total = rows.reduce((sum, row) => sum + row.files, 0);
  return rows.map((row) => ({
    key: row.key,
    files: row.files,
    bytes: row.bytes,
    percent: total === 0 ? 0 : round((row.files / total) * 100),
  }));
}

export type StatisticsContextInput = {
  total: number; states: Record<string, number>; needsAttention: number; decisions?: Record<string, number>;
};

/** The parts of the statistics that come from the workspace summary and the source upgrades, not from the database. */
export function contextSections(workflow: StatisticsContextInput | null, sourceUpgrades: Record<string, number>) {
  const decisions = workflow?.decisions;
  return {
    workflow: workflow ? {
      total: workflow.total,
      needsAttention: decisions ? (decisions["replace-source"] ?? 0) + (decisions["manual-review"] ?? 0) : workflow.needsAttention,
      assessmentPending: workflow.states["assessment-pending"] ?? 0,
      replaceSource: decisions?.["replace-source"] ?? (workflow.states["source-review"] ?? 0),
      upgradeRecommended: decisions?.["source-upgrade-optional"] ?? 0,
      manualReview: decisions?.["manual-review"] ?? (workflow.states.exception ?? 0),
      ready: decisions?.["ready-for-av1"] ?? (workflow.states["ready-to-encode"] ?? 0),
      processing: decisions?.processing ?? (workflow.states.processing ?? 0),
      verificationPending: decisions?.["verification-pending"] ?? (workflow.states["qc-pending"] ?? 0),
      verified: decisions?.["av1-verified"] ?? (workflow.states.verified ?? 0),
      preserved: decisions
        ? (decisions.retained ?? 0) + (decisions["av1-present"] ?? 0) + (decisions["source-upgrade-optional"] ?? 0)
        : (workflow.states.preserved ?? 0),
      optimalRetain: decisions?.retained ?? (workflow.states.preserved ?? 0),
      existingAv1: decisions?.["av1-present"] ?? (workflow.states["av1-existing"] ?? 0),
      failed: workflow.states["qc-failed"] ?? 0,
    } : null,
    sourceUpgrades: {
      searching: (sourceUpgrades.requested ?? 0) + (sourceUpgrades.searching ?? 0),
      detected: sourceUpgrades.detected ?? 0,
      failed: sourceUpgrades.failed ?? 0,
    },
  };
}

export function createStatisticsService(database: DatabaseConnection, deps: {
  getQualitySummary?: () => { total: number; states: Record<string, number>; needsAttention: number; decisions?: Record<string, number> };
  getSourceUpgradeCounts?: () => Record<string, number>;
} = {}) {
  // One pass over the physical files for the overview and the codec, source and resolution
  // distributions: deduplicating media_items by path is the expensive part, and four separate
  // statements did it four times. Each branch keeps the expression its own statement had.
  const materializedPhysicalMediaCte = physicalMediaCte.replace("physical_media AS (", "physical_media AS MATERIALIZED (");
  if (materializedPhysicalMediaCte === physicalMediaCte) throw new Error("physical_media CTE shape changed");
  const libraryStatement = database.prepare(`${materializedPhysicalMediaCte}
    SELECT 'overview' AS dimension, NULL AS key,
      (SELECT COUNT(*) FROM media_items) AS logical_records,
      COUNT(*) AS files,
      COALESCE(SUM(size_bytes), 0) AS bytes,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(codec_normalized, 'unknown')) = 'av1' THEN 1 ELSE 0 END), 0) AS av1_files,
      COALESCE(SUM(CASE WHEN LOWER(COALESCE(codec_normalized, 'unknown')) != 'av1' THEN 1 ELSE 0 END), 0) AS non_av1_files,
      COALESCE(SUM(CASE WHEN logical_references > 1 THEN 1 ELSE 0 END), 0) AS multi_episode_files,
      COALESCE(SUM(logical_references - 1), 0) AS shared_references
    FROM physical_media
    UNION ALL
    SELECT 'codec', UPPER(COALESCE(NULLIF(codec_normalized, ''), 'unknown')) AS key, NULL,
      COUNT(*), COALESCE(SUM(size_bytes), 0), NULL, NULL, NULL, NULL
    FROM physical_media GROUP BY key
    UNION ALL
    SELECT 'source', CASE source WHEN 'sonarr' THEN 'Series' WHEN 'radarr' THEN 'Films' ELSE 'Onbekend' END, NULL,
      COUNT(*), COALESCE(SUM(size_bytes), 0), NULL, NULL, NULL, NULL
    FROM physical_media GROUP BY source
    UNION ALL
    SELECT 'resolution', CASE
      WHEN LOWER(COALESCE(resolution, '')) LIKE '%2160%' OR LOWER(COALESCE(resolution, '')) LIKE '%4k%' THEN '4K'
      WHEN LOWER(COALESCE(resolution, '')) LIKE '%1080%' THEN '1080p'
      WHEN LOWER(COALESCE(resolution, '')) LIKE '%720%' THEN '720p'
      WHEN LOWER(COALESCE(resolution, '')) LIKE '%480%' OR LOWER(COALESCE(resolution, '')) LIKE '%576%' THEN 'SD'
      ELSE 'Onbekend' END AS key, NULL,
      COUNT(*), COALESCE(SUM(size_bytes), 0), NULL, NULL, NULL, NULL
    FROM physical_media GROUP BY key
  `);
  type LibraryRow = DistributionRow & {
    dimension: "overview" | "codec" | "source" | "resolution";
    logical_records: number | null; av1_files: number | null; non_av1_files: number | null;
    multi_episode_files: number | null; shared_references: number | null;
  };
  const byFilesDescending = (rows: LibraryRow[]): DistributionRow[] => sortDistribution(rows
    .map(({ key, files, bytes }) => ({ key, files, bytes })));
  const assessmentStatement = database.prepare(`
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    ), latest AS (
      SELECT qa.* FROM quality_assessments qa JOIN latest_scan ls ON ls.id = qa.scan_run_id
    )
    SELECT
      COUNT(*) AS assessed,
      SUM(CASE WHEN deep_analyzed = 1 THEN 1 ELSE 0 END) AS deep_analyzed,
      SUM(CASE WHEN action_priority >= 40 OR source_confidence = 'low' THEN 1 ELSE 0 END) AS review,
      SUM(CASE WHEN hdr_type != 'SDR' AND hdr_type != 'unknown' AND hdr_type != '' THEN 1 ELSE 0 END) AS hdr,
      -- The scan's report time (a confirmed scan carries the confirmed time);
      -- NULL without assessments, as MAX(created_at) was.
      CASE WHEN COUNT(*) = 0 THEN NULL ELSE (SELECT s.generated_at FROM quality_scan_runs s JOIN latest_scan ls ON ls.id = s.id) END AS generated_at
    FROM latest
  `);
  const tierStatement = database.prepare(`
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    )
    SELECT COALESCE(NULLIF(source_tier, ''), 'Onbekend') AS key, COUNT(*) AS files, 0 AS bytes
    FROM quality_assessments qa JOIN latest_scan ls ON ls.id = qa.scan_run_id
    GROUP BY source_tier ORDER BY files DESC, source_tier LIMIT 8
  `);
  const hdrStatement = database.prepare(`
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    )
    SELECT COALESCE(NULLIF(hdr_type, ''), 'Onbekend') AS key, COUNT(*) AS files, 0 AS bytes
    FROM quality_assessments qa JOIN latest_scan ls ON ls.id = qa.scan_run_id
    GROUP BY hdr_type ORDER BY files DESC, hdr_type
  `);
  // One job, one result: a handoff run whose result is the reporter's run is not counted (jobResults.ts).
  const processingStatement = database.prepare(`
    SELECT
      COUNT(*) AS runs,
      SUM(CASE WHEN tr.state = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN tr.state = 'failed' AND (tr.preservation_reason IS NOT NULL OR tr.error LIKE 'Bewust behouden:%') THEN 1 ELSE 0 END) AS preserved,
      SUM(CASE WHEN tr.state = 'failed' AND tr.preservation_reason IS NULL
        AND COALESCE(tr.error, '') NOT LIKE 'Bewust behouden:%' THEN 1 ELSE 0 END) AS failed,
      -- Open runs; a handoff run whose queue item closed is not open (the reporter run holds its end state).
      SUM(CASE WHEN tr.state IN ('queued', 'processing') AND NOT EXISTS (
        SELECT 1 FROM tdarr_queue_items q WHERE q.external_run_id = tr.external_run_id AND q.status IN ('completed', 'failed')
      ) THEN 1 ELSE 0 END) AS active
    FROM transcode_runs tr
    WHERE NOT ${reportedElsewhereSql("tr")}
  `);
  const qcStatement = database.prepare(`
    SELECT
      (SELECT COUNT(DISTINCT external_run_id) FROM quality_comparisons WHERE metric = 'vmaf') AS measured_runs,
      (SELECT COUNT(DISTINCT external_run_id) FROM quality_comparisons WHERE passed = 0) AS comparison_failures,
      (SELECT AVG(mean_score) FROM quality_comparisons WHERE metric = 'vmaf') AS average_vmaf,
      (SELECT COUNT(DISTINCT external_run_id) FROM quality_comparisons WHERE evidence_scope = 'sampled-aggregate') AS sampled_runs,
      (SELECT COUNT(DISTINCT external_run_id) FROM quality_comparisons WHERE evidence_scope = 'full-file') AS full_file_runs,
      (SELECT COUNT(*) FROM stream_validations) AS validated_runs,
      (SELECT COUNT(*) FROM stream_validations
        WHERE hdr_metadata_passed = 0 OR audio_passed = 0 OR subtitles_passed = 0 OR container_passed = 0
      ) AS validation_failures
  `);
  const preservationReasonStatement = database.prepare(`
    SELECT COALESCE(tr.preservation_reason, 'legacy-unspecified') AS key, COUNT(*) AS files, 0 AS bytes
    FROM transcode_runs tr
    WHERE (tr.preservation_reason IS NOT NULL OR (tr.state = 'failed' AND tr.error LIKE 'Bewust behouden:%'))
      AND NOT ${reportedElsewhereSql("tr")}
    GROUP BY key ORDER BY files DESC, key
  `);
  const trendStatement = database.prepare(`
    ${LEDGER_CTES.replace('WITH physical_media', 'WITH RECURSIVE physical_media')}, days(day) AS (
      SELECT DATE('now', '-59 days')
      UNION ALL SELECT DATE(day, '+1 day') FROM days WHERE day < DATE('now')
    )
    -- Runs are grouped by day once; joining every day to every run scanned the runs 60 times.
    , per_day AS (
      SELECT DATE(COALESCE(tr.completed_at, tr.updated_at)) AS day,
        COUNT(tr.external_run_id) AS runs,
        SUM(CASE WHEN tr.state = 'completed' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN tr.state = 'failed' AND tr.preservation_reason IS NULL
          AND COALESCE(tr.error, '') NOT LIKE 'Bewust behouden:%' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN tr.terminal_outcome = 'retained' OR (tr.state = 'failed' AND (tr.preservation_reason IS NOT NULL OR tr.error LIKE 'Bewust behouden:%')) THEN 1 ELSE 0 END) AS retained,
        COALESCE(SUM(CASE WHEN tr.external_run_id IN (SELECT external_run_id FROM classified WHERE classified_outcome = 'converted')
          THEN tr.source_size_bytes - tr.output_size_bytes ELSE 0 END), 0) AS saved_bytes
      FROM transcode_runs tr
      WHERE DATE(COALESCE(tr.completed_at, tr.updated_at)) BETWEEN DATE('now', '-59 days') AND DATE('now')
        AND NOT ${reportedElsewhereSql("tr")}
      GROUP BY 1
    )
    SELECT days.day,
      COALESCE(per_day.runs, 0) AS runs,
      COALESCE(per_day.completed, 0) AS completed,
      COALESCE(per_day.failed, 0) AS failed,
      COALESCE(per_day.retained, 0) AS retained,
      COALESCE(per_day.saved_bytes, 0) AS saved_bytes
    FROM days LEFT JOIN per_day ON per_day.day = days.day
    ORDER BY days.day
  `);
  const evidenceStatement = database.prepare(`${physicalMediaCte}, current_av1 AS (
    SELECT * FROM physical_media WHERE LOWER(COALESCE(codec_normalized, '')) = 'av1'
  )
    SELECT COUNT(*) AS current_av1,
      SUM(CASE WHEN EXISTS (
        SELECT 1 FROM transcode_runs tr
        JOIN quality_comparisons qc ON qc.external_run_id = tr.external_run_id AND qc.metric = 'vmaf' AND qc.passed = 1
        JOIN stream_validations sv ON sv.external_run_id = tr.external_run_id
          AND sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1 AND sv.subtitles_passed = 1 AND sv.container_passed = 1
        WHERE tr.source_path = current_av1.path COLLATE NOCASE AND tr.state = 'completed'
          AND (tr.output_size_bytes IS NULL OR current_av1.size_bytes IS NULL OR tr.output_size_bytes = current_av1.size_bytes)
      ) THEN 1 ELSE 0 END) AS platform_verified,
      SUM(CASE WHEN EXISTS (
        SELECT 1 FROM transcode_runs tr
        WHERE tr.source_path = current_av1.path COLLATE NOCASE AND tr.state = 'completed'
          AND (tr.output_size_bytes IS NULL OR current_av1.size_bytes IS NULL OR tr.output_size_bytes = current_av1.size_bytes)
      ) THEN 1 ELSE 0 END) AS platform_managed
    FROM current_av1
  `);
  const vmafTrendStatement = database.prepare(`
    WITH RECURSIVE days(day) AS (
      SELECT DATE('now', '-29 days')
      UNION ALL SELECT DATE(day, '+1 day') FROM days WHERE day < DATE('now')
    )
    SELECT days.day, COUNT(qc.external_run_id) AS measured,
      AVG(qc.mean_score) AS average_score, MIN(qc.mean_score) AS minimum_score,
      SUM(CASE WHEN qc.passed = 0 THEN 1 ELSE 0 END) AS failed
    FROM days LEFT JOIN quality_comparisons qc
      ON qc.metric = 'vmaf' AND DATE(qc.created_at) = days.day
    GROUP BY days.day ORDER BY days.day
  `);
  const vmafDistributionStatement = database.prepare(`
    SELECT CASE
      WHEN mean_score < 93 THEN '< 93'
      WHEN mean_score < 95 THEN '93–95'
      WHEN mean_score < 97 THEN '95–97'
      WHEN mean_score < 98 THEN '97–98'
      ELSE '98+'
    END AS key, COUNT(*) AS files, 0 AS bytes
    FROM quality_comparisons WHERE metric = 'vmaf'
    GROUP BY key
    ORDER BY CASE key WHEN '< 93' THEN 1 WHEN '93–95' THEN 2 WHEN '95–97' THEN 3 WHEN '97–98' THEN 4 ELSE 5 END
  `);
  const recentQualityRunsStatement = database.prepare(recentQualityRunsSql(false));

  return {
    get() {
      const libraryRows = libraryStatement.all() as LibraryRow[];
      const overview = libraryRows.find((row) => row.dimension === "overview")!;
      const library = {
        logical_records: overview.logical_records ?? 0,
        physical_files: overview.files,
        total_bytes: overview.bytes,
        av1_files: overview.av1_files ?? 0,
        non_av1_files: overview.non_av1_files ?? 0,
        multi_episode_files: overview.multi_episode_files ?? 0,
        shared_references: overview.shared_references ?? 0,
      };
      const assessment = assessmentStatement.get() as {
        assessed: number; deep_analyzed: number; review: number; hdr: number; generated_at: string | null;
      };
      const processing = processingStatement.get() as {
        runs: number; completed: number; preserved: number; failed: number; active: number;
      };
      const verifiedSavings = sharedConversionLedgerRepository(database).summary();
      const quality = qcStatement.get() as {
        measured_runs: number; comparison_failures: number; average_vmaf: number | null; sampled_runs: number; full_file_runs: number; validated_runs: number; validation_failures: number;
      };
      const workflow = deps.getQualitySummary?.() ?? null;
      const sourceUpgrades = deps.getSourceUpgradeCounts?.() ?? {};
      const evidence = evidenceStatement.get() as { current_av1: number; platform_verified: number; platform_managed: number };
      return {
        generatedAt: new Date().toISOString(),
        library: {
          logicalRecords: library.logical_records,
          physicalFiles: library.physical_files,
          totalBytes: library.total_bytes,
          av1Files: library.av1_files,
          nonAv1Files: library.non_av1_files,
          av1Percent: library.physical_files === 0 ? 0 : round((library.av1_files / library.physical_files) * 100),
          multiEpisodeFiles: library.multi_episode_files,
          sharedReferences: library.shared_references,
        },
        distributions: {
          codecs: toDistribution(byFilesDescending(libraryRows.filter((row) => row.dimension === "codec"))),
          sources: toDistribution(byFilesDescending(libraryRows.filter((row) => row.dimension === "source"))),
          resolutions: toDistribution(byFilesDescending(libraryRows.filter((row) => row.dimension === "resolution"))),
          sourceTiers: toDistribution(tierStatement.all() as DistributionRow[]),
          hdr: toDistribution(hdrStatement.all() as DistributionRow[]),
        },
        assessment: {
          assessed: assessment.assessed ?? 0,
          assessedPercent: library.physical_files === 0 ? 0 : Math.min(100, round(((assessment.assessed ?? 0) / library.physical_files) * 100)),
          deepAnalyzed: assessment.deep_analyzed ?? 0,
          review: assessment.review ?? 0,
          hdr: assessment.hdr ?? 0,
          generatedAt: assessment.generated_at,
        },
        processing: {
          runs: processing.runs ?? 0,
          completed: processing.completed ?? 0,
          preserved: processing.preserved ?? 0,
          failed: processing.failed ?? 0,
          active: processing.active ?? 0,
          verifiedConversions: verifiedSavings.verifiedConversions,
          sourceBytes: verifiedSavings.sourceBytes,
          outputBytes: verifiedSavings.outputBytes,
          savedBytes: verifiedSavings.savedBytes,
          averageSavingPercent: verifiedSavings.savingPercent,
          preservationReasons: toDistribution(preservationReasonStatement.all() as DistributionRow[]),
        },
        quality: {
          measuredRuns: quality.measured_runs ?? 0,
          comparisonFailures: quality.comparison_failures ?? 0,
          averageVmaf: quality.average_vmaf == null ? null : round(quality.average_vmaf, 2),
          sampledRuns: quality.sampled_runs ?? 0,
          fullFileRuns: quality.full_file_runs ?? 0,
          validatedRuns: quality.validated_runs ?? 0,
          validationFailures: quality.validation_failures ?? 0,
          calibrationState: (quality.measured_runs ?? 0) >= 30 ? "learning" : (quality.measured_runs ?? 0) >= 10 ? "pilot" : "cold-start",
          evidence: {
            currentAv1: evidence.current_av1 ?? 0,
            platformVerified: evidence.platform_verified ?? 0,
            platformManaged: evidence.platform_managed ?? 0,
            managedWithoutVmaf: Math.max(0, (evidence.platform_managed ?? 0) - (evidence.platform_verified ?? 0)),
            legacyUnverified: Math.max(0, (evidence.current_av1 ?? 0) - (evidence.platform_managed ?? 0)),
          },
          vmafDistribution: toDistribution(vmafDistributionStatement.all() as DistributionRow[]),
        },
        ...contextSections(workflow, sourceUpgrades),
        trend: (trendStatement.all() as Array<{ day: string; runs: number; completed: number; failed: number; retained: number; saved_bytes: number }>).map((row) => ({
          day: row.day,
          runs: row.runs,
          completed: row.completed,
          failed: row.failed,
          savedBytes: row.saved_bytes,
          retained: row.retained,
        })),
        vmafTrend: (vmafTrendStatement.all() as Array<{ day: string; measured: number; average_score: number | null; minimum_score: number | null; failed: number }>).map((row) => ({
          day: row.day,
          measured: row.measured,
          averageScore: row.average_score == null ? null : round(row.average_score, 2),
          minimumScore: row.minimum_score == null ? null : round(row.minimum_score, 2),
          failed: row.failed,
        })),
        recentQualityRuns: (recentQualityRunsStatement.all() as RecentQualityRunRow[]).map(mapRecentQualityRun),
      };
    },
  };
}
