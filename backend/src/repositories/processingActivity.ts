import type { DatabaseConnection } from "../db/connection";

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

/** Attempt activity, separate from generation-matched, verified storage savings. */
export function processingActivity(database: DatabaseConnection, now = new Date()) {
  const row = database.prepare(`
    SELECT
      SUM(CASE WHEN julianday(completed_at) >= julianday(@now, '-24 hours')
        AND julianday(completed_at) <= julianday(@now)
        AND (state = 'completed' OR terminal_outcome = 'retained'
          OR (state = 'failed' AND (preservation_reason IS NOT NULL OR error LIKE 'Bewust behouden:%')))
        THEN 1 ELSE 0 END) AS completed24h
    FROM transcode_runs
  `).get({ now: now.toISOString() }) as { completed24h: number | null };
  // These are end-to-end transcode run durations. The schema has no timestamps
  // for isolated encode phases, so do not label the measurement as encode time.
  // A run receives one quality metric only when all stored comparisons agree.
  const timings = database.prepare(`
    SELECT t.completed_at AS completedAt,
      (julianday(t.completed_at) - julianday(t.started_at)) * 86400 AS seconds,
      t.source_codec AS sourceCodec,
      CASE WHEN COUNT(DISTINCT qc.metric) = 1 THEN MIN(qc.metric) ELSE NULL END AS qualityMetric,
      COUNT(DISTINCT qc.metric) AS qualityMetricCount
    FROM transcode_runs t
    LEFT JOIN quality_comparisons qc ON qc.external_run_id = t.external_run_id
    WHERE t.state = 'completed' AND t.terminal_outcome IS NOT 'retained'
      AND julianday(t.completed_at) BETWEEN julianday(@now, '-${TIMING_WINDOW_DAYS} days') AND julianday(@now)
      AND julianday(t.completed_at) > julianday(t.started_at)
    GROUP BY t.external_run_id
    ORDER BY julianday(t.completed_at) DESC LIMIT 500
  `).all({ now: now.toISOString() }) as TimingRun[];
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
    completed24h: row.completed24h ?? 0,
    timingSampleCount: timings.length,
    timingLatestAt: timings[0]?.completedAt ?? null,
    timingWindowDays: TIMING_WINDOW_DAYS,
    encodeSecondsP10: quantileAll(0.1),
    encodeSecondsP90: quantileAll(0.9),
    averageEncodeSeconds: timings.length < MIN_COHORT_SAMPLES ? null : Math.round(timings.reduce((sum, item) => sum + item.seconds, 0) / timings.length),
    timingCohorts,
  };
}
