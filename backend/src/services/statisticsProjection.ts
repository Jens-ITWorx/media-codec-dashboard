import type { DatabaseConnection } from "../db/connection";
import { reportedElsewhereSql } from "../repositories/jobResults";
import { workspacePathKey } from "../repositories/qualityControlRepository";
import {
  mapRecentQualityRun,
  recentQualityRunsSql,
  RECENT_QUALITY_RUNS_LIMIT,
  round,
  sortDistribution,
  toDistribution,
  type DistributionRow,
  type RecentQualityRunRow,
  type StatisticsPayload,
} from "./statisticsService";

/**
 * The statistics kept per physical path: what each path contributes to every
 * figure `createStatisticsService().get()` computes from the database. A path
 * is keyed the way SQLite's LOWER folds it (ASCII only), as the projection
 * journal records it; media, assessments and runs on paths that differ only in
 * case therefore share one entry, as they share one physical file in SQL.
 *
 * Every run, and through its run every comparison, validation and queue item,
 * belongs to the path of its `source_path` (NOT NULL). The latest scan is the
 * only input that is not per path: a new latest scan changes every entry.
 */

/** One measurement of a run, as the reader sees it before classifying. */
type ComparisonFacts = {
  id: number;
  metric: string;
  score: number;
  passed: boolean;
  createdAt: string;
  day: string | null;
  scope: string | null;
};

/** One transcode run as the reader sees it before classifying. */
type RunFacts = {
  id: string;
  state: string;
  preserved: boolean;
  active: boolean;
  reportedElsewhere: boolean;
  terminalOutcome: string | null;
  preservationReason: string | null;
  day: string | null;
  createdAt: string;
  updatedAt: string;
  sourceBytes: number | null;
  outputBytes: number | null;
  sourceImportedAt: string | null;
  outputCodec: string | null;
  comparisons: ComparisonFacts[];
  validation: boolean | null;
};

/**
 * What one run contributes to the figures, and nothing more: the per-path
 * state is held for every path, so it is kept small.
 */
export type RunStatistics = {
  id: string;
  state: string;
  /** Preserved on purpose: failed with a preservation reason, or with a failure that says so. */
  preserved: boolean;
  /** Retained in the trend: a retained terminal outcome, or preserved. */
  retained: boolean;
  /** Counts as an open run: queued or processing, and no closed queue item. */
  active: boolean;
  /** A handoff whose result is the reporter's run (jobResults.ts): not a result of its own. */
  reportedElsewhere: boolean;
  /** The preservation-reason bucket the run counts in, null when it counts in none. */
  reason: string | null;
  /** UTC day of completion (or last update), as SQLite's DATE gives it. */
  day: string | null;
  /** Source minus output bytes, when both are known. */
  savedBytes: number | null;
  /** The VMAF results: score, passed, UTC day. */
  vmaf: Array<[number, boolean, string | null]>;
  /** The latest VMAF result (time, id), which ranks the run among recently measured runs. */
  latestVmaf: [string, number] | null;
  anyFailed: boolean;
  sampled: boolean;
  fullFile: boolean;
  /** Null without a stream validation; else whether every check passed. */
  validation: boolean | null;
};

export type PathStatistics = {
  key: string;
  /** The path's physical file in the library, null when no media record has the path. */
  library: {
    references: number;
    codecKey: string;
    source: string;
    resolutionKey: string;
    bytes: number | null;
    av1: boolean;
    /** Current AV1 file: whether a completed run of this generation manages it, and verifies it. */
    managed: boolean;
    verified: boolean;
  } | null;
  /** The latest scan's assessments of the path. */
  assessment: {
    assessed: number;
    deep: number;
    review: number;
    hdr: number;
    tiers: Array<[string, number]>;
    hdrTypes: Array<[string, number]>;
  } | null;
  /** The ledger's converted run of the path, if any: the run id and its sizes. */
  converted: { runId: string; sourceBytes: number | null; outputBytes: number | null } | null;
  runs: RunStatistics[];
};

type MediaRow = {
  id: number; source: string; path: string; codec: string; resolution: string | null;
  size_bytes: number | null; updated_at: string; last_imported_at: string | null;
};
type AssessmentRow = {
  path: string; deep_analyzed: number; action_priority: number; source_confidence: string; hdr_type: string; source_tier: string;
};
type RunRow = {
  external_run_id: string; source_path: string; state: string; preservation_reason: string | null; error: string | null;
  terminal_outcome: string | null; day: string | null; created_at: string; updated_at: string;
  source_size_bytes: number | null; output_size_bytes: number | null; source_imported_at: string | null;
  output_codec: string | null; closed_queue: number; reported_elsewhere: number;
};
type ComparisonRow = {
  id: number; external_run_id: string; metric: string; mean_score: number; passed: number;
  created_at: string; day: string | null; evidence_scope: string | null;
};
type ValidationRow = { external_run_id: string; passed: number };

const ascii = workspacePathKey;
/** SQLite's `x LIKE 'Bewust behouden:%'`: ASCII letters fold, the rest is exact. */
const preservedByError = (error: string | null) => error !== null && ascii(error.slice(0, 16)) === "bewust behouden:";
const binary = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function resolutionKey(resolution: string | null): string {
  const value = ascii(resolution ?? "");
  if (value.includes("2160") || value.includes("4k")) return "4K";
  if (value.includes("1080")) return "1080p";
  if (value.includes("720")) return "720p";
  if (value.includes("480") || value.includes("576")) return "SD";
  return "Onbekend";
}

/** Reads the facts of the given path keys, or of every path, and classifies them per key. */
export function createStatisticsPathReader(database: DatabaseConnection) {
  const requested = "WITH requested(path) AS (SELECT DISTINCT CAST(value AS TEXT) FROM json_each(?))";
  const mediaColumns = "m.id, m.source, m.path, m.codec_normalized AS codec, m.resolution, m.size_bytes, m.updated_at, m.last_imported_at";
  const assessmentColumns = "qa.path, qa.deep_analyzed, qa.action_priority, qa.source_confidence, qa.hdr_type, qa.source_tier";
  const runColumns = `tr.external_run_id, tr.source_path, tr.state, tr.preservation_reason, tr.error, tr.terminal_outcome,
    DATE(COALESCE(tr.completed_at, tr.updated_at)) AS day, tr.created_at, tr.updated_at, tr.source_size_bytes,
    tr.output_size_bytes, tr.source_imported_at, tr.output_codec,
    EXISTS (SELECT 1 FROM tdarr_queue_items q WHERE q.external_run_id = tr.external_run_id AND q.status IN ('completed', 'failed')) AS closed_queue,
    ${reportedElsewhereSql("tr")} AS reported_elsewhere`;
  const comparisonColumns = "qc.id, qc.external_run_id, qc.metric, qc.mean_score, qc.passed, qc.created_at, DATE(qc.created_at) AS day, qc.evidence_scope";
  const validationColumns = `sv.external_run_id, CASE WHEN sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1
    AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END AS passed`;
  const latestScan = database.prepare(`
    SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
  `).pluck();
  const all = {
    media: database.prepare(`SELECT ${mediaColumns} FROM media_items m`),
    assessments: database.prepare(`SELECT ${assessmentColumns} FROM quality_assessments qa WHERE qa.scan_run_id = ?`),
    runs: database.prepare(`SELECT ${runColumns} FROM transcode_runs tr`),
    comparisons: database.prepare(`SELECT ${comparisonColumns} FROM quality_comparisons qc`),
    validations: database.prepare(`SELECT ${validationColumns} FROM stream_validations sv`),
  };
  const some = {
    media: database.prepare(`${requested} SELECT ${mediaColumns} FROM requested CROSS JOIN media_items m WHERE m.path = requested.path COLLATE NOCASE`),
    assessments: database.prepare(`${requested} SELECT ${assessmentColumns} FROM requested
      CROSS JOIN quality_assessments qa INDEXED BY idx_quality_assessments_scan_path
      WHERE qa.scan_run_id = ? AND qa.path = requested.path COLLATE NOCASE`),
    runs: database.prepare(`${requested} SELECT ${runColumns} FROM requested
      CROSS JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_path WHERE tr.source_path = requested.path COLLATE NOCASE`),
    comparisons: database.prepare(`${requested} SELECT ${comparisonColumns} FROM requested
      CROSS JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_path
      JOIN quality_comparisons qc ON qc.external_run_id = tr.external_run_id
      WHERE tr.source_path = requested.path COLLATE NOCASE`),
    validations: database.prepare(`${requested} SELECT ${validationColumns} FROM requested
      CROSS JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_path
      JOIN stream_validations sv ON sv.external_run_id = tr.external_run_id
      WHERE tr.source_path = requested.path COLLATE NOCASE`),
  };

  /** The entries of the given keys (every path when keys is null); a key without any rows is absent. */
  function read(keys: string[] | null): PathStatistics[] {
    const scan = latestScan.get() as string | undefined;
    const json = keys === null ? null : JSON.stringify(keys);
    const rows = <T>(statement: { all: (...args: unknown[]) => unknown[] }, ...args: unknown[]) =>
      statement.all(...(json === null ? args : [json, ...args])) as T[];
    const media = rows<MediaRow>(json === null ? all.media : some.media);
    const assessments = scan === undefined ? [] : rows<AssessmentRow>(json === null ? all.assessments : some.assessments, scan);
    const runs = rows<RunRow>(json === null ? all.runs : some.runs);
    const comparisons = rows<ComparisonRow>(json === null ? all.comparisons : some.comparisons);
    const validations = rows<ValidationRow>(json === null ? all.validations : some.validations);
    return classify(media, assessments, runs, comparisons, validations);
  }

  return { read };
}

function group<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    const list = groups.get(value);
    if (list) list.push(row);
    else groups.set(value, [row]);
  }
  return groups;
}

function counted(values: string[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort(([left], [right]) => binary(left, right));
}

export function classify(
  media: MediaRow[],
  assessments: AssessmentRow[],
  runs: RunRow[],
  comparisons: ComparisonRow[],
  validations: ValidationRow[],
): PathStatistics[] {
  const comparisonsByRun = group(comparisons, (row) => row.external_run_id);
  const validationByRun = new Map(validations.map((row) => [row.external_run_id, row.passed === 1]));
  const mediaByKey = group(media, (row) => ascii(row.path));
  const assessmentsByKey = group(assessments, (row) => ascii(row.path));
  const runsByKey = group(runs, (row) => ascii(row.source_path));
  const keys = new Set([...mediaByKey.keys(), ...assessmentsByKey.keys(), ...runsByKey.keys()]);
  const entries: PathStatistics[] = [];
  for (const key of [...keys].sort(binary)) {
    const facts = (runsByKey.get(key) ?? []).map((row): RunFacts => ({
      id: row.external_run_id,
      state: row.state,
      preserved: row.state === "failed" && (row.preservation_reason !== null || preservedByError(row.error)),
      active: (row.state === "queued" || row.state === "processing") && row.closed_queue !== 1,
      reportedElsewhere: row.reported_elsewhere === 1,
      terminalOutcome: row.terminal_outcome,
      preservationReason: row.preservation_reason !== null || (row.state === "failed" && preservedByError(row.error))
        ? row.preservation_reason ?? "legacy-unspecified"
        : null,
      day: row.day,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sourceBytes: row.source_size_bytes,
      outputBytes: row.output_size_bytes,
      sourceImportedAt: row.source_imported_at,
      outputCodec: row.output_codec,
      comparisons: (comparisonsByRun.get(row.external_run_id) ?? [])
        .map((comparison) => ({
          id: comparison.id,
          metric: comparison.metric,
          score: comparison.mean_score,
          passed: comparison.passed === 1,
          createdAt: comparison.created_at,
          day: comparison.day,
          scope: comparison.evidence_scope,
        }))
        .sort((left, right) => left.id - right.id),
      validation: validationByRun.get(row.external_run_id) ?? null,
    })).sort((left, right) => binary(left.id, right.id));

    const records = mediaByKey.get(key) ?? [];
    // The statistics' physical file: the most recently updated record (then the highest id).
    const current = records.reduce<MediaRow | null>((best, row) => !best
      || row.updated_at > best.updated_at || (row.updated_at === best.updated_at && row.id > best.id) ? row : best, null);
    const generationRun = (run: RunFacts) => run.state === "completed"
      && (run.outputBytes === null || current?.size_bytes == null || run.outputBytes === current.size_bytes);
    const library = current ? {
      references: records.length,
      codecKey: current.codec.toUpperCase(),
      source: current.source,
      resolutionKey: resolutionKey(current.resolution),
      bytes: current.size_bytes,
      av1: ascii(current.codec) === "av1",
      managed: facts.some(generationRun),
      verified: facts.some((run) => generationRun(run)
        && run.comparisons.some((comparison) => comparison.metric === "vmaf" && comparison.passed)
        && run.validation === true),
    } : null;

    const scanned = assessmentsByKey.get(key) ?? [];
    const assessment = scanned.length === 0 ? null : {
      assessed: scanned.length,
      deep: scanned.filter((row) => row.deep_analyzed === 1).length,
      review: scanned.filter((row) => row.action_priority >= 40 || row.source_confidence === "low").length,
      hdr: scanned.filter((row) => row.hdr_type !== "SDR" && row.hdr_type !== "unknown" && row.hdr_type !== "").length,
      tiers: counted(scanned.map((row) => row.source_tier)),
      hdrTypes: counted(scanned.map((row) => row.hdr_type)),
    };

    entries.push({ key, library, assessment, converted: ledgerConversion(records, facts), runs: facts.map(slim) });
  }
  return entries;
}

function slim(run: RunFacts): RunStatistics {
  const vmaf = run.comparisons.filter((comparison) => comparison.metric === "vmaf");
  const latest = vmaf.reduce<ComparisonFacts | null>((best, comparison) => !best || comparison.createdAt > best.createdAt
    || (comparison.createdAt === best.createdAt && comparison.id > best.id) ? comparison : best, null);
  return {
    id: run.id,
    state: run.state,
    preserved: run.preserved,
    retained: run.terminalOutcome === "retained" || run.preserved,
    active: run.active,
    reportedElsewhere: run.reportedElsewhere,
    reason: run.preservationReason,
    day: run.day,
    savedBytes: run.sourceBytes !== null && run.outputBytes !== null ? run.sourceBytes - run.outputBytes : null,
    vmaf: vmaf.map((comparison) => [comparison.score, comparison.passed, comparison.day]),
    latestVmaf: latest ? [latest.createdAt, latest.id] : null,
    anyFailed: run.comparisons.some((comparison) => !comparison.passed),
    sampled: run.comparisons.some((comparison) => comparison.scope === "sampled-aggregate"),
    fullFile: run.comparisons.some((comparison) => comparison.scope === "full-file"),
    validation: run.validation,
  };
}

/**
 * The ledger's verdict on one path (LEDGER_CTES): its representative record is
 * the lowest id; the latest run of the current generation decides; it counts
 * as converted only with passing measurements and validation on the AV1 file
 * that is in the library now.
 */
function ledgerConversion(records: MediaRow[], runs: RunFacts[]): PathStatistics["converted"] {
  if (records.length === 0) return null;
  const representative = records.reduce((best, row) => (row.id < best.id ? row : best));
  const size = representative.size_bytes;
  const imported = records.reduce<string | null>((latest, row) =>
    row.last_imported_at !== null && (latest === null || row.last_imported_at > latest) ? row.last_imported_at : latest, null);
  if (size === null) return null;
  const candidates = runs.filter((run) => run.state === "completed"
    ? run.outputBytes !== null && run.outputBytes === size
    : run.sourceBytes !== null && run.sourceBytes === size
      && (run.sourceImportedAt === null || imported === null || run.sourceImportedAt === imported));
  const latest = candidates.reduce<RunFacts | null>((best, run) => !best
    || run.createdAt > best.createdAt
    || (run.createdAt === best.createdAt && run.updatedAt > best.updatedAt)
    || (run.createdAt === best.createdAt && run.updatedAt === best.updatedAt && run.id > best.id) ? run : best, null);
  if (!latest || latest.state !== "completed" || latest.terminalOutcome === "retained") return null;
  const converted = ascii(latest.outputCodec ?? "") === "av1"
    && representative.codec === "av1"
    && latest.outputBytes === size
    && latest.comparisons.length > 0
    && latest.comparisons.every((comparison) => comparison.passed)
    && latest.validation === true;
  return converted ? { runId: latest.id, sourceBytes: latest.sourceBytes, outputBytes: latest.outputBytes } : null;
}

/** SQLite's SUM and AVG over REAL values (Kahan–Babuška–Neumaier), so averages round the same way. */
function sum(values: number[]): number {
  let total = 0;
  let compensation = 0;
  for (const value of values) {
    const next = total + value;
    compensation += Math.abs(total) >= Math.abs(value) ? (total - next) + value : (value - next) + total;
    total = next;
  }
  return total + compensation;
}

/** The days from `days - 1` days before `today` up to it, as SQLite's DATE('now', '-N days') counts them. */
function window(today: string, days: number): string[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: days }, (_, index) => new Date(end - (days - 1 - index) * 86_400_000).toISOString().slice(0, 10));
}

export type DatabaseSections = Pick<StatisticsPayload,
  "library" | "distributions" | "assessment" | "processing" | "quality" | "trend" | "vmafTrend" | "recentQualityRuns">;

type DayTotals = { runs: number; completed: number; failed: number; retained: number; savedBytes: number };
type VmafDay = { measured: number; failed: number; scores: Map<number, number> };
type RecentRun = { run: string; createdAt: string; id: number };

const byRecentMeasurement = (left: RecentRun, right: RecentRun) =>
  binary(right.createdAt, left.createdAt) || right.id - left.id || binary(left.run, right.run);

/** Adds `step` to a counter in a map, and forgets a counter that reaches zero (GROUP BY lists only groups with rows). */
function bump<K>(counts: Map<K, number>, key: K, step: number): void {
  const next = (counts.get(key) ?? 0) + step;
  if (next === 0) counts.delete(key);
  else counts.set(key, next);
}

/**
 * The statistics' totals, kept per physical path: each path's entry adds its
 * share to every figure, and taking it away subtracts exactly that share.
 * Built once from a full run, then moved one path at a time, so an update
 * never walks the whole library again. Integer totals are exact under adding
 * and subtracting; averages and minimums are kept as multisets of the scores
 * and computed when the figures are read.
 */
export function createStatisticsIndex(initial: Iterable<PathStatistics> = []) {
  const entries = new Map<string, PathStatistics>();
  const library = { logicalRecords: 0, physicalFiles: 0, totalBytes: 0, av1Files: 0, multiEpisodeFiles: 0, sharedReferences: 0 };
  const evidence = { currentAv1: 0, platformManaged: 0, platformVerified: 0 };
  const codecs = new Map<string, DistributionRow>();
  const sources = new Map<string, DistributionRow>();
  const resolutions = new Map<string, DistributionRow>();
  const assessment = { assessed: 0, deep: 0, review: 0, hdr: 0 };
  const tiers = new Map<string, number>();
  const hdrTypes = new Map<string, number>();
  const ledger = { verifiedConversions: 0, sourceBytes: 0, outputBytes: 0 };
  const processing = { runs: 0, completed: 0, preserved: 0, failed: 0, active: 0 };
  const reasons = new Map<string, number>();
  const quality = { measuredRuns: 0, comparisonFailures: 0, sampledRuns: 0, fullFileRuns: 0, validatedRuns: 0, validationFailures: 0, vmafCount: 0 };
  const vmafScores = new Map<number, number>();
  const buckets = new Map<string, number>();
  const trendDays = new Map<string, DayTotals>();
  const vmafDays = new Map<string, VmafDay>();
  const recent: RecentRun[] = [];

  const group = (groups: Map<string, DistributionRow>, name: string, key: string, bytes: number | null, step: 1 | -1) => {
    const row = groups.get(name) ?? { key, files: 0, bytes: 0 };
    row.files += step;
    row.bytes += step * (bytes ?? 0);
    if (row.files === 0) groups.delete(name);
    else groups.set(name, row);
  };
  const bucket = (score: number) => score < 93 ? "< 93" : score < 95 ? "93–95" : score < 97 ? "95–97" : score < 98 ? "97–98" : "98+";

  function account(entry: PathStatistics, step: 1 | -1): void {
    const file = entry.library;
    if (file) {
      library.logicalRecords += step * file.references;
      library.physicalFiles += step;
      library.totalBytes += step * (file.bytes ?? 0);
      if (file.av1) library.av1Files += step;
      if (file.references > 1) library.multiEpisodeFiles += step;
      library.sharedReferences += step * (file.references - 1);
      group(codecs, file.codecKey, file.codecKey, file.bytes, step);
      group(sources, file.source, file.source === "sonarr" ? "Series" : file.source === "radarr" ? "Films" : "Onbekend", file.bytes, step);
      group(resolutions, file.resolutionKey, file.resolutionKey, file.bytes, step);
      if (file.av1) {
        evidence.currentAv1 += step;
        if (file.managed) evidence.platformManaged += step;
        if (file.verified) evidence.platformVerified += step;
      }
    }
    const assessed = entry.assessment;
    if (assessed) {
      assessment.assessed += step * assessed.assessed;
      assessment.deep += step * assessed.deep;
      assessment.review += step * assessed.review;
      assessment.hdr += step * assessed.hdr;
      for (const [tier, count] of assessed.tiers) bump(tiers, tier, step * count);
      for (const [type, count] of assessed.hdrTypes) bump(hdrTypes, type, step * count);
    }
    const converted = entry.converted;
    if (converted && converted.sourceBytes !== null && converted.outputBytes !== null) {
      ledger.verifiedConversions += step;
      ledger.sourceBytes += step * converted.sourceBytes;
      ledger.outputBytes += step * converted.outputBytes;
    }
    for (const run of entry.runs) {
      if (!run.reportedElsewhere) {
        processing.runs += step;
        if (run.state === "completed") processing.completed += step;
        if (run.preserved) processing.preserved += step;
        if (run.state === "failed" && !run.preserved) processing.failed += step;
        if (run.active) processing.active += step;
        if (run.reason !== null) bump(reasons, run.reason, step);
      }
      if (run.vmaf.length > 0) quality.measuredRuns += step;
      if (run.anyFailed) quality.comparisonFailures += step;
      if (run.sampled) quality.sampledRuns += step;
      if (run.fullFile) quality.fullFileRuns += step;
      if (run.validation !== null) quality.validatedRuns += step;
      if (run.validation === false) quality.validationFailures += step;
      for (const [score, passed, day] of run.vmaf) {
        quality.vmafCount += step;
        bump(vmafScores, score, step);
        bump(buckets, bucket(score), step);
        if (day === null) continue;
        const totals = vmafDays.get(day) ?? { measured: 0, failed: 0, scores: new Map<number, number>() };
        totals.measured += step;
        if (!passed) totals.failed += step;
        bump(totals.scores, score, step);
        if (totals.measured === 0) vmafDays.delete(day);
        else vmafDays.set(day, totals);
      }
      if (run.day !== null && !run.reportedElsewhere) {
        const totals = trendDays.get(run.day) ?? { runs: 0, completed: 0, failed: 0, retained: 0, savedBytes: 0 };
        totals.runs += step;
        if (run.state === "completed") totals.completed += step;
        if (run.state === "failed" && run.reason === null) totals.failed += step;
        if (run.retained) totals.retained += step;
        // The ledger's converted run is always one of the path's own runs.
        if (converted?.runId === run.id) totals.savedBytes += step * (run.savedBytes ?? 0);
        if (totals.runs === 0) trendDays.delete(run.day);
        else trendDays.set(run.day, totals);
      }
      if (run.latestVmaf) {
        const item = { run: run.id, createdAt: run.latestVmaf[0], id: run.latestVmaf[1] };
        let low = 0;
        let high = recent.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (byRecentMeasurement(recent[middle]!, item) < 0) low = middle + 1;
          else high = middle;
        }
        if (step === 1) recent.splice(low, 0, item);
        else if (recent[low]?.run === item.run) recent.splice(low, 1);
        else throw new Error("Statistics index out of order");
      }
    }
  }

  function remove(key: string): void {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    account(entry, -1);
  }

  function set(entry: PathStatistics): void {
    remove(entry.key);
    entries.set(entry.key, entry);
    account(entry, 1);
  }

  for (const entry of initial) {
    if (entries.has(entry.key)) throw new Error("Statistics index holds one entry per path");
    set(entry);
  }

  /** The figures as they stand; `today` is the UTC day the trends end on. */
  function figures(options: { today: string; scanGeneratedAt: string | null; recentRuns: (runIds: string[]) => RecentQualityRunRow[] }): DatabaseSections {
    const grouped = (counts: Map<string, number>, limit?: number) => {
      const ordered = [...counts.entries()].sort(([leftKey, left], [rightKey, right]) => right - left || binary(leftKey, rightKey));
      return (limit === undefined ? ordered : ordered.slice(0, limit))
        .map(([key, files]) => ({ key: key === "" ? "Onbekend" : key, files, bytes: 0 }));
    };
    const rows = (groups: Map<string, DistributionRow>) => toDistribution(sortDistribution([...groups.values()].map((row) => ({ ...row }))));
    const expand = (scores: Map<number, number>) => [...scores.entries()].flatMap(([score, count]) => Array<number>(count).fill(score));
    const top = recent.slice(0, RECENT_QUALITY_RUNS_LIMIT);
    const savedBytes = ledger.sourceBytes - ledger.outputBytes;
    const measuredRuns = quality.measuredRuns;
    return {
      library: {
        logicalRecords: library.logicalRecords,
        physicalFiles: library.physicalFiles,
        totalBytes: library.totalBytes,
        av1Files: library.av1Files,
        nonAv1Files: library.physicalFiles - library.av1Files,
        av1Percent: library.physicalFiles === 0 ? 0 : round((library.av1Files / library.physicalFiles) * 100),
        multiEpisodeFiles: library.multiEpisodeFiles,
        sharedReferences: library.sharedReferences,
      },
      distributions: {
        codecs: rows(codecs),
        sources: rows(sources),
        resolutions: rows(resolutions),
        sourceTiers: toDistribution(grouped(tiers, 8)),
        hdr: toDistribution(grouped(hdrTypes)),
      },
      assessment: {
        assessed: assessment.assessed,
        assessedPercent: library.physicalFiles === 0 ? 0 : Math.min(100, round((assessment.assessed / library.physicalFiles) * 100)),
        deepAnalyzed: assessment.deep,
        review: assessment.review,
        hdr: assessment.hdr,
        generatedAt: assessment.assessed === 0 ? null : options.scanGeneratedAt,
      },
      processing: {
        ...processing,
        verifiedConversions: ledger.verifiedConversions,
        sourceBytes: ledger.sourceBytes,
        outputBytes: ledger.outputBytes,
        savedBytes,
        averageSavingPercent: ledger.sourceBytes > 0 ? Math.round((savedBytes / ledger.sourceBytes) * 10_000) / 100 : null,
        preservationReasons: toDistribution(grouped(reasons)),
      },
      quality: {
        measuredRuns,
        comparisonFailures: quality.comparisonFailures,
        averageVmaf: quality.vmafCount === 0 ? null : round(sum(expand(vmafScores)) / quality.vmafCount, 2),
        sampledRuns: quality.sampledRuns,
        fullFileRuns: quality.fullFileRuns,
        validatedRuns: quality.validatedRuns,
        validationFailures: quality.validationFailures,
        calibrationState: measuredRuns >= 30 ? "learning" : measuredRuns >= 10 ? "pilot" : "cold-start",
        evidence: {
          currentAv1: evidence.currentAv1,
          platformVerified: evidence.platformVerified,
          platformManaged: evidence.platformManaged,
          managedWithoutVmaf: Math.max(0, evidence.platformManaged - evidence.platformVerified),
          legacyUnverified: Math.max(0, evidence.currentAv1 - evidence.platformManaged),
        },
        vmafDistribution: toDistribution(["< 93", "93–95", "95–97", "97–98", "98+"]
          .filter((key) => buckets.has(key))
          .map((key) => ({ key, files: buckets.get(key)!, bytes: 0 }))),
      },
      trend: window(options.today, 60).map((day) => {
        const totals = trendDays.get(day);
        return {
          day,
          runs: totals?.runs ?? 0,
          completed: totals?.completed ?? 0,
          failed: totals?.failed ?? 0,
          savedBytes: totals?.savedBytes ?? 0,
          retained: totals?.retained ?? 0,
        };
      }),
      vmafTrend: window(options.today, 30).map((day) => {
        const totals = vmafDays.get(day);
        if (!totals) return { day, measured: 0, averageScore: null, minimumScore: null, failed: 0 };
        return {
          day,
          measured: totals.measured,
          averageScore: round(sum(expand(totals.scores)) / totals.measured, 2),
          minimumScore: round(Math.min(...totals.scores.keys()), 2),
          failed: totals.failed,
        };
      }),
      recentQualityRuns: top.length === 0 ? [] : options.recentRuns(top.map(({ run }) => run)).map(mapRecentQualityRun),
    };
  }

  return {
    get: (key: string) => entries.get(key),
    keys: () => entries.keys(),
    get size() { return entries.size; },
    remove,
    set,
    figures,
  };
}

export type StatisticsIndex = ReturnType<typeof createStatisticsIndex>;

/**
 * The figures the database part of the statistics shows, from the per-path
 * entries. `today` is the UTC day the trends end on; `scanGeneratedAt` the
 * latest scan's report time; `recentRuns` reads the full rows of listed runs.
 */
export function assembleStatistics(
  entries: Iterable<PathStatistics>,
  options: { today: string; scanGeneratedAt: string | null; recentRuns: (runIds: string[]) => RecentQualityRunRow[] },
): DatabaseSections {
  return createStatisticsIndex(entries).figures(options);
}

/** Reads the full rows of listed runs for the recently measured list, in its order. */
export function createRecentRunsReader(database: DatabaseConnection) {
  const statement = database.prepare(recentQualityRunsSql(true));
  return (runIds: string[]) => statement.all({ runs: JSON.stringify(runIds) }) as RecentQualityRunRow[];
}

const NO_RUNS: RunStatistics[] = [];

/**
 * Shares the repeated values of entries that arrived from another process
 * (each arrives with its own copy of every codec, tier and day string, and
 * its own empty list), so tens of thousands of kept entries hold one copy.
 * Changes the entries in place and returns them.
 */
export function compactEntries(entries: PathStatistics[]): PathStatistics[] {
  const strings = new Map<string, string>();
  const share = <T extends string | null>(value: T): T => {
    if (value === null) return value;
    const known = strings.get(value);
    if (known !== undefined) return known as T;
    strings.set(value, value);
    return value;
  };
  for (const entry of entries) {
    if (entry.library) {
      entry.library.codecKey = share(entry.library.codecKey);
      entry.library.source = share(entry.library.source);
      entry.library.resolutionKey = share(entry.library.resolutionKey);
    }
    if (entry.assessment) {
      for (const pair of entry.assessment.tiers) pair[0] = share(pair[0]);
      for (const pair of entry.assessment.hdrTypes) pair[0] = share(pair[0]);
    }
    if (entry.runs.length === 0) entry.runs = NO_RUNS;
    for (const run of entry.runs) {
      run.state = share(run.state);
      run.reason = share(run.reason);
      run.day = share(run.day);
      for (const result of run.vmaf) result[2] = share(result[2]);
    }
  }
  return entries;
}
