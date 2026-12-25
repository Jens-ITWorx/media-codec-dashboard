import type Database from "better-sqlite3";
import type { DatabaseConnection } from "../db/connection";
import { createTableWriteRevision } from "../db/tableWriteRevision";
import { jobStartedAtSql, reportedElsewhereSql } from "./jobResults";

const MIN_COHORT_SAMPLES = 5;
const TIMING_WINDOW_DAYS = 30;

type TimingRun = {
  completedAt: string;
  seconds: number;
  sourceCodec: string | null;
  qualityMetric: string | null;
  qualityMetricCount: number;
};

function dimension(value: string | null): string {
  const normalized = value?.trim().toLocaleLowerCase() ?? "";
  return normalized && normalized !== "unknown" ? normalized : "unknown";
}

function quantile(sorted: number[], position: number): number | null {
  return sorted.length < MIN_COHORT_SAMPLES ? null : Math.round(sorted[Math.floor((sorted.length - 1) * position)]!);
}

type Cached = { key: string; completedJd: number[]; timings: Array<TimingRun & { jd: number }> };
type Totals = { completed: number; retained: number };
type Prepared = {
  completed: Database.Statement; timings: Database.Statement; totals: Database.Statement; revision: () => string | null;
  cache: Cached | null; totalsCache: { revision: string; totals: Totals } | null;
};

// Prepared once per connection: the automation asks for this every minute.
const statements = new WeakMap<DatabaseConnection, Prepared>();
function statementsFor(database: DatabaseConnection): Prepared {
  let cached = statements.get(database);
  if (!cached) {
    // `completed_at >= @from` (a date one day before the window) is a cheap string bound. There is no index on
    // completed_at, so this reads all of transcode_runs: the rows are therefore kept per table revision and the exact
    // julianday window against `now` is applied below, with SQLite's own julianday values.
    cached = {
      completed: database.prepare(`
    SELECT julianday(tr.completed_at) AS jd
    FROM transcode_runs tr
    WHERE tr.completed_at >= @from AND julianday(tr.completed_at) IS NOT NULL
      AND (tr.state = 'completed' OR tr.terminal_outcome = 'retained'
        OR (tr.state = 'failed' AND (tr.preservation_reason IS NOT NULL OR tr.error LIKE 'Bewust behouden:%')))
      AND NOT ${reportedElsewhereSql("tr")}
  `).pluck(),
      // These are end-to-end job durations, from the handoff to the reported result. The schema has no timestamps
      // for isolated encode phases, so do not label the measurement as encode time.
      // A run receives one quality metric only when all stored comparisons agree.
      timings: database.prepare(`
    SELECT t.completed_at AS completedAt, julianday(t.completed_at) AS jd,
      (julianday(t.completed_at) - julianday(t.job_started_at)) * 86400 AS seconds,
      t.source_codec AS sourceCodec,
      CASE WHEN COUNT(DISTINCT qc.metric) = 1 THEN MIN(qc.metric) ELSE NULL END AS qualityMetric,
      COUNT(DISTINCT qc.metric) AS qualityMetricCount
    FROM (
      SELECT tr.external_run_id, tr.completed_at, tr.source_codec, ${jobStartedAtSql("tr")} AS job_started_at
      FROM transcode_runs tr
      WHERE tr.completed_at >= @from AND tr.state = 'completed' AND tr.terminal_outcome IS NOT 'retained'
        AND NOT ${reportedElsewhereSql("tr")}
    ) t
    LEFT JOIN quality_comparisons qc ON qc.external_run_id = t.external_run_id
    WHERE julianday(t.completed_at) > julianday(t.job_started_at)
    GROUP BY t.external_run_id
  `),
      totals: database.prepare(`
    SELECT COALESCE(SUM(CASE WHEN tr.state = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
      COALESCE(SUM(CASE WHEN tr.state = 'failed' AND (tr.preservation_reason IS NOT NULL OR tr.error LIKE 'Bewust behouden:%') THEN 1 ELSE 0 END), 0) AS retained
    FROM transcode_runs tr
    WHERE NOT ${reportedElsewhereSql("tr")}
  `),
      // A run refresh rewrites updated_at on every poll; none of these queries reads it.
      revision: createTableWriteRevision(database, "processing_activity_revision", ["transcode_runs", "quality_comparisons"],
        { ignoreUpdatesOf: { transcode_runs: ["updated_at"] } }),
      cache: null,
      totalsCache: null,
    };
    statements.set(database, cached);
  }
  return cached;
}

const DAY_MS = 86_400_000;
const windowStart = (now: Date, days: number) => new Date(now.getTime() - (days + 1) * DAY_MS).toISOString().slice(0, 10);
// SQLite's julianday() of an instant: its internal millisecond Julian day number divided by a day, so equal to what
// julianday(@now) and julianday(@now, '-N days') return for the same instant.
const julianDay = (ms: number) => (ms + 210_866_760_000_000) / DAY_MS;

function rows(database: DatabaseConnection, now: Date): Cached {
  const prepared = statementsFor(database);
  const completedFrom = windowStart(now, 1);
  const timingsFrom = windowStart(now, TIMING_WINDOW_DAYS);
  const revision = prepared.revision();
  const key = `${revision}|${completedFrom}|${timingsFrom}`;
  if (revision !== null && prepared.cache?.key === key) return prepared.cache;
  const fresh: Cached = {
    key,
    completedJd: prepared.completed.all({ from: completedFrom }) as number[],
    timings: prepared.timings.all({ from: timingsFrom }) as Array<TimingRun & { jd: number }>,
  };
  // A write inside a transaction moves the revision, so a stored result is safe to use there, but none is stored:
  // a rollback would undo the rows while the revision stays.
  if (revision !== null && !database.inTransaction) prepared.cache = fresh;
  return fresh;
}

/** Results since the start, one per job. Reads every run, so the outcome is kept until a run changes. */
export function processingTotals(database: DatabaseConnection): Totals {
  const prepared = statementsFor(database);
  const revision = prepared.revision();
  if (revision !== null && prepared.totalsCache?.revision === revision) return prepared.totalsCache.totals;
  const totals = prepared.totals.get() as Totals;
  if (revision !== null && !database.inTransaction) prepared.totalsCache = { revision, totals };
  return totals;
}

/** Results of the last day and the job durations, one per job; separate from generation-matched, verified storage savings. */
export function processingActivity(database: DatabaseConnection, now = new Date()) {
  const { completedJd, timings: candidates } = rows(database, now);
  const nowJd = julianDay(now.getTime());
  const dayAgoJd = julianDay(now.getTime() - DAY_MS);
  const windowJd = julianDay(now.getTime() - TIMING_WINDOW_DAYS * DAY_MS);
  const completed24h = completedJd.filter(jd => jd >= dayAgoJd && jd <= nowJd).length;
  const timings: TimingRun[] = candidates.filter(run => run.jd >= windowJd && run.jd <= nowJd)
    .sort((left, right) => right.jd - left.jd).slice(0, 500)
    .map(({ jd: _jd, ...run }) => run);
  const sorted = timings.map(item => item.seconds).sort((a,b)=>a-b);
  const groups = new Map<string, { sourceCodec: string; qualityMetric: string; runs: TimingRun[] }>();
  for (const timing of timings) {
    const sourceCodec = dimension(timing.sourceCodec);
    const qualityMetric = timing.qualityMetricCount === 1 ? dimension(timing.qualityMetric) : "unknown";
    const key = `${sourceCodec}\u0000${qualityMetric}`;
    const cohort = groups.get(key) ?? { sourceCodec, qualityMetric, runs: [] };
    cohort.runs.push(timing);
    groups.set(key, cohort);
  }
  const timingCohorts = [...groups.values()].map(({ sourceCodec, qualityMetric, runs }) => {
    const values = runs.map(run => run.seconds).sort((a,b)=>a-b);
    const reasons = [
      ...(sourceCodec === "unknown" ? ["unknown-source-codec"] : []),
      ...(qualityMetric === "unknown" ? ["unknown-quality-metric"] : []),
      ...(values.length < MIN_COHORT_SAMPLES ? ["insufficient-samples"] : []),
    ];
    return {
      sourceCodec,
      qualityMetric,
      sampleCount: values.length,
      latestAt: runs[0]?.completedAt ?? null,
      endToEndSecondsP10: quantile(values, 0.1),
      endToEndSecondsP90: quantile(values, 0.9),
      qualification: reasons.length === 0 ? "comparable" as const : "not-comparable" as const,
      qualificationReasons: reasons,
    };
  }).sort((left, right) => right.sampleCount - left.sampleCount || left.sourceCodec.localeCompare(right.sourceCodec) || left.qualityMetric.localeCompare(right.qualityMetric));
  const quantileAll = (position: number) => quantile(sorted, position);
  return {
    completed24h,
    timingSampleCount: timings.length,
    timingLatestAt: timings[0]?.completedAt ?? null,
    timingWindowDays: TIMING_WINDOW_DAYS,
    encodeSecondsP10: quantileAll(0.1),
    encodeSecondsP90: quantileAll(0.9),
    averageEncodeSeconds: timings.length < MIN_COHORT_SAMPLES ? null : Math.round(timings.reduce((sum, item) => sum + item.seconds, 0) / timings.length),
    timingCohorts,
  };
}
