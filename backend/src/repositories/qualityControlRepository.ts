import { qualitySnapshotContentIdentity, qualitySnapshotIdentity } from "../domain/qualitySnapshotIdentity";
import { normalizeVolatileProbeText } from "../domain/volatileProbeText";

import type { DatabaseConnection } from "../db/connection";
import { classifyPreservation, parsePreservationEvidence, PRESERVATION_VERDICT, type PreservationDisposition, type PreservationEvidence, type PreservationReasonCode } from "../domain/preservation";
import type { MediaDecisionCode, QualityAuditItem, SourceDispositionCode } from "../services/qualityReportStore";

export type SourceConfidence = "high" | "medium" | "low";
export type { PreservationReasonCode } from "../domain/preservation";
export type QualityWorkflowState =
  | "assessment-pending"
  | "source-review"
  | "ready-to-encode"
  | "processing"
  | "av1-existing"
  | "qc-pending"
  | "verified"
  | "preserved"
  | "qc-failed"
  | "exception";

const SUPERSEDED_DYNAMIC_HDR_PROTECTION_POLICIES = new Set([null, "adaptive-av1-v1", "adaptive-av1-v2"]);

export type QualityComparisonInput = {
  metric: "vmaf" | "xpsnr";
  model: string;
  modelVersion: string;
  meanScore: number;
  percentile1?: number | null;
  percentile5?: number | null;
  threshold: number;
  passed: boolean;
  evidenceScope?: "sampled-aggregate" | "full-file" | null;
  sampleCount?: number | null;
  sampleDurationSeconds?: number | null;
};

export type StreamValidationInput = {
  hdrMetadataPassed: boolean;
  audioPassed: boolean;
  subtitlesPassed: boolean;
  containerPassed: boolean;
  details?: string;
};

export type TranscodeResultInput = {
  qualityRetry?: { sourceFingerprint: string; attempt: number; parentRunId: string | null };
  externalRunId: string;
  mediaId?: number | null;
  sourcePath: string;
  outputPath?: string | null;
  sourceCodec?: string | null;
  outputCodec?: string | null;
  pipelineVersion?: string | null;
  policyVersion?: string | null;
  outputGenerationKey?: string | null;
  state: "queued" | "processing" | "completed" | "failed";
  encoder?: string | null;
  cq?: number | null;
  preset?: string | null;
  sourceSizeBytes?: number | null;
  sourceImportedAt?: string | null;
  outputSizeBytes?: number | null;
  startedAt?: string | null;
  completedAt?: string | null;
  error?: string | null;
  preservationReason?: PreservationReasonCode | null;
  preservationDetail?: string | null;
  preservationEvidence?: PreservationEvidence | null;
  failureCode?: string | null;
  failureStage?: string | null;
  failureDetail?: string | null;
  failureRetryable?: boolean | null;
  comparisons?: QualityComparisonInput[];
  validation?: StreamValidationInput | null;
};

export type PreservationHistoryInput = {
  externalRunId: string;
  sourcePath: string;
  preservationReason: Exclude<PreservationReasonCode, "legacy-unspecified">;
  preservationDetail: string;
  preservationEvidence: PreservationEvidence;
  error: string;
};

export type QualityProcessingOutcome = {
  sourcePath: string;
  status: "processing" | "preserved" | "verified" | "verification-pending" | "failed";
  externalRunId: string;
  updatedAt: string;
  error: string | null;
  failureCode?: string | null;
  preservationReason?: PreservationReasonCode | null;
  preservationDetail?: string | null;
  preservationEvidence?: PreservationEvidence | null;
  comparisonCount: number;
  comparisonFailures: number;
  comparisonMetric: "vmaf" | "xpsnr" | null;
  comparisonScore: number | null;
  evidenceScope: "sampled-aggregate" | "full-file" | null;
  sampleCount: number | null;
  sampleDurationSeconds: number | null;
  validationPresent: boolean;
  validationPassed: boolean | null;
  sourceCodec: string | null;
  outputCodec: string | null;
  pipelineVersion: string | null;
  policyVersion: string | null;
  outputGenerationKey: string | null;
  terminalOutcome: "active" | "completed" | "retained" | "failed";
};

type WorkflowRow = {
  media_id: number | null;
  assessment_media_id: number | null;
  run_media_id: number | null;
  title: string;
  path: string;
  codec: string;
  resolution: string;
  hdr_type: string;
  source_tier: string;
  source_confidence: SourceConfidence | null;
  action_priority: number | null;
  recommendation: string | null;
  reasons: string | null;
  probe_error: string | null;
  report_item_id: string | null;
  assessment_source_reason_code: string | null;
  assessment_decision_code: MediaDecisionCode | null;
  assessment_source_disposition_code: SourceDispositionCode | null;
  assessment_playback_status: "hdr10-base" | "dolby-vision-only" | "review" | "not-assessed" | "not-dolby-vision" | null;
  external_run_id: string | null;
  run_state: string | null;
  source_size_bytes: number | null;
  output_size_bytes: number | null;
  encoder: string | null;
  cq: number | null;
  preset: string | null;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string | null;
  error: string | null;
  preservation_reason: PreservationReasonCode | null;
  preservation_detail: string | null;
  preservation_evidence_json: string | null;
  assessment_stale: number;
  comparison_count: number;
  comparison_failures: number;
  validation_present: number;
  validation_passed: number;
  comparison_metric: "vmaf" | "xpsnr" | null;
  comparison_score: number | null;
  evidence_scope: "sampled-aggregate" | "full-file" | null;
  sample_count: number | null;
  sample_duration_seconds: number | null;
  failure_code: string | null;
  failure_stage: string | null;
  failure_detail: string | null;
  failure_retryable: number | null;
  source_codec: string | null;
  output_codec: string | null;
  pipeline_version: string | null;
  policy_version: string | null;
  output_generation_key: string | null;
  terminal_outcome: "active" | "completed" | "retained" | "failed" | null;
};

export type QualityControlItem = {
  assessmentRecordedAt?: string | null;
  mediaId: number | null;
  reportItemId: string | null;
  title: string;
  path: string;
  codec: string;
  resolution: string;
  hdrType: string;
  sourceTier: string;
  sourceConfidence: SourceConfidence | null;
  actionPriority: number | null;
  recommendation: string | null;
  reasons: string | null;
  workflowState: QualityWorkflowState;
  policyReevaluation: "dynamic-hdr-to-hdr10" | null;
  preservationDisposition: PreservationDisposition | null;
  latestRun: null | {
    externalRunId: string;
    state: string;
    encoder: string | null;
    cq: number | null;
    preset: string | null;
    sourceSizeBytes: number | null;
    outputSizeBytes: number | null;
    savingPercent: number | null;
    startedAt: string | null;
    completedAt: string | null;
    updatedAt: string | null;
    error: string | null;
    preservationReason: PreservationReasonCode | null;
    preservationDetail: string | null;
    preservationEvidence: PreservationEvidence | null;
    comparisonCount: number;
    comparisonFailures: number;
    comparisonMetric: "vmaf" | "xpsnr" | null;
    comparisonScore: number | null;
    evidenceScope: "sampled-aggregate" | "full-file" | null;
    sampleCount: number | null;
    sampleDurationSeconds: number | null;
    streamValidationPassed: boolean | null;
    failureCode: string | null;
    failureStage: string | null;
    failureDetail: string | null;
    failureRetryable: boolean | null;
    sourceCodec: string | null;
    outputCodec: string | null;
    pipelineVersion: string | null;
    policyVersion: string | null;
    outputGenerationKey: string | null;
    terminalOutcome: "active" | "completed" | "retained" | "failed";
  };
};

export type QualityLibraryEvidence = {
  reportItemId: string | null;
  source: { codec: string | null; hdr: string | null; resolution: string | null; tier: string | null; confidence: string | null; sizeBytes: number | null; importedAt: string | null };
  decision: { label: string | null; reason: string | null; evidenceLevel: string | null };
  playbackStatus: string | null;
  attempt: { id: string; current: boolean | null; state: string; terminalOutcome: string | null; completedAt: string | null; comparisonCount: number; comparisonFailures: number; streamValidationPassed: boolean | null } | null;
};

export type QualityLibraryEvidenceRow = { mediaId: number; qualityEvidence: QualityLibraryEvidence };

/**
 * The automatic Tdarr admission only needs to know which media are approved and
 * how good their source is. Keeping this list narrow matters because the whole
 * snapshot is serialised into the persisted workspace cache on every refresh.
 */
export type AutomationCandidate = {
  mediaId: number | null;
  sourceTier: string;
};

export type SourceAutopilotLink = {
  reportItemId: string;
  mediaId: number;
  workflowState: "source-review" | "assessment-pending" | "processing";
};

export type QualityControlWorkspaceSnapshot = {
  generatedAt: string;
  summary: {
    total: number;
    states: Record<QualityWorkflowState, number>;
    needsAttention: number;
    unlinkedEvidence: number;
    assessedPercent: number;
    verifiedPercent: number;
    evidenceGeneratedAt: string | null;
    evidenceAgeSeconds: number | null;
    decisions: Record<MediaDecisionCode, number>;
    sourceDispositions: Record<SourceDispositionCode, number>;
  };
  review: QualityControlItem[];
  ready: QualityControlItem[];
  automationReady?: AutomationCandidate[];
  processing: QualityControlItem[];
};

export function isPreservedRun(row: Pick<WorkflowRow, "run_state" | "error" | "preservation_reason">): boolean {
  return row.run_state === "failed"
    && (row.preservation_reason !== null || row.error?.startsWith("Bewust behouden:") === true);
}

function isSupersededDynamicHdrProtection(row: Pick<WorkflowRow, "run_state" | "error" | "preservation_reason" | "policy_version">): boolean {
  return isPreservedRun(row)
    && row.preservation_reason === "dynamic-hdr-protected"
    && SUPERSEDED_DYNAMIC_HDR_PROTECTION_POLICIES.has(row.policy_version);
}

function playbackBlocksEncoding(row: Pick<WorkflowRow, "assessment_source_reason_code">): boolean {
  return row.assessment_source_reason_code === "playback-dolby-vision-only" || row.assessment_source_reason_code === "playback-hdr10-fallback-unconfirmed";
}

type KeptFile = Pick<WorkflowRow, "run_state" | "error" | "preservation_reason" | "policy_version" | "action_priority" | "source_confidence" | "source_tier" | "recommendation" | "probe_error">;

/** The verdict on a file that was deliberately kept, or null when its last run did not keep it (or by a rule that no longer holds). */
function keptFileVerdict(row: KeptFile): PreservationDisposition | null {
  if (!isPreservedRun(row) || isSupersededDynamicHdrProtection(row)) return null;
  return classifyPreservation({
    reason: row.preservation_reason,
    priority: row.action_priority,
    confidence: row.source_confidence,
    sourceTier: row.source_tier,
    recommendation: row.recommendation,
    probeError: row.probe_error,
  });
}

function assessmentWorkflowState(row: Pick<WorkflowRow,
  "report_item_id" | "assessment_source_reason_code" | "probe_error" | "codec" | "action_priority" | "source_confidence"
>): QualityWorkflowState {
  if (row.report_item_id === null) return "assessment-pending";
  if (playbackBlocksEncoding(row)) return "source-review";
  if (row.probe_error?.trim()) return "exception";
  if (row.codec === "unknown") return "exception";
  if ((row.action_priority ?? 0) >= 60 || row.source_confidence === "low") return "source-review";
  if (row.codec.toLowerCase() === "av1") return "av1-existing";
  if ((row.action_priority ?? 0) >= 50) return "source-review";
  if (row.source_confidence === "high" || row.source_confidence === "medium") return "ready-to-encode";
  return "source-review";
}

/**
 * A report that differs from the latest scan in at most this share of rows is
 * written into that scan instead of as a full new generation. Between two
 * scans usually only the few files Tdarr just converted differ.
 */
export const QUALITY_PATCH_MAX_CHANGED_SHARE = 0.02;

class QualityPatchConflict extends Error {}

function confidenceFor(item: QualityAuditItem): SourceConfidence {
  return item.sourceConfidence;
}

export const LATEST_QUALITY_CTES = `
    WITH latest_scan AS (
      SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1
    ), latest_assessments AS (
      SELECT qa.* FROM quality_assessments qa INNER JOIN latest_scan ls ON ls.id = qa.scan_run_id
    ), latest_runs AS (
      SELECT tr.* FROM transcode_runs tr
      WHERE NOT EXISTS (
        SELECT 1 FROM transcode_runs newer
        WHERE newer.source_path = tr.source_path COLLATE NOCASE
          AND (
            newer.created_at > tr.created_at
            OR (newer.created_at = tr.created_at AND newer.updated_at > tr.updated_at)
            OR (
              newer.created_at = tr.created_at
              AND newer.updated_at = tr.updated_at
              AND newer.external_run_id > tr.external_run_id
            )
          )
      )
    )
`;

type WorkflowStateEvidence = Pick<WorkflowRow,
  "media_id" | "assessment_stale" | "run_state" | "assessment_source_reason_code" | "preservation_reason"
  | "action_priority" | "source_confidence" | "source_tier" | "recommendation" | "probe_error"
  | "error" | "policy_version" | "comparison_failures" | "validation_present" | "validation_passed"
  | "comparison_count" | "report_item_id" | "codec"
>;

function deriveWorkflowState(row: WorkflowStateEvidence): QualityWorkflowState {
  if (row.media_id === null) return "exception";
  if (row.assessment_stale === 1) return "assessment-pending";
  if (row.run_state === "queued" || row.run_state === "processing") return "processing";
  if (playbackBlocksEncoding(row)) return "source-review";
  if (isPreservedRun(row) && !isSupersededDynamicHdrProtection(row)) {
    return keptFileVerdict(row)!.code === "optimal-retain" ? "preserved" : "source-review";
  }
  if (row.run_state === "failed" && !isSupersededDynamicHdrProtection(row)) return "qc-failed";
  if (row.run_state === "completed") {
    if (row.comparison_failures > 0 || (row.validation_present > 0 && row.validation_passed === 0)) return "qc-failed";
    if (row.comparison_count > 0 && row.validation_present > 0 && row.validation_passed === 1) return "verified";
    return "qc-pending";
  }
  return assessmentWorkflowState(row);
}

function mapWorkflowRow(row: WorkflowRow): QualityControlItem {
  const savingPercent = row.source_size_bytes && row.output_size_bytes != null
    ? Math.round((1 - row.output_size_bytes / row.source_size_bytes) * 1000) / 10
    : null;
  return {
    mediaId: row.media_id,
    reportItemId: row.report_item_id,
    title: row.title,
    path: row.path,
    codec: row.codec,
    resolution: row.resolution,
    hdrType: row.hdr_type,
    sourceTier: row.source_tier,
    sourceConfidence: row.source_confidence,
    actionPriority: row.action_priority,
    recommendation: row.recommendation,
    reasons: row.reasons,
    workflowState: deriveWorkflowState(row),
    policyReevaluation: isSupersededDynamicHdrProtection(row) ? "dynamic-hdr-to-hdr10" : null,
    preservationDisposition: keptFileVerdict(row),
    latestRun: row.external_run_id ? {
      externalRunId: row.external_run_id,
      state: row.run_state ?? "unknown",
      encoder: row.encoder,
      cq: row.cq,
      preset: row.preset,
      sourceSizeBytes: row.source_size_bytes,
      outputSizeBytes: row.output_size_bytes,
      savingPercent,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      updatedAt: row.updated_at,
      error: row.error,
      preservationReason: row.preservation_reason,
      preservationDetail: row.preservation_detail,
      preservationEvidence: parsePreservationEvidence(row.preservation_evidence_json),
      comparisonCount: row.comparison_count,
      comparisonFailures: row.comparison_failures,
      comparisonMetric: row.comparison_metric,
      comparisonScore: row.comparison_score,
      evidenceScope: row.evidence_scope,
      sampleCount: row.sample_count,
      sampleDurationSeconds: row.sample_duration_seconds,
      streamValidationPassed: row.validation_present === 0 ? null : row.validation_passed === 1,
      failureCode: row.failure_code,
      failureStage: row.failure_stage,
      failureDetail: row.failure_detail,
      failureRetryable: row.failure_retryable == null ? null : row.failure_retryable === 1,
      sourceCodec: row.source_codec,
      outputCodec: row.output_codec,
      pipelineVersion: row.pipeline_version,
      policyVersion: row.policy_version,
      outputGenerationKey: row.output_generation_key,
      terminalOutcome: row.terminal_outcome ?? (row.run_state === "completed" ? "completed" : isPreservedRun(row) ? "retained" : row.run_state === "failed" ? "failed" : "active"),
    } : null,
  };
}

/** The report's own verdicts for this file, as far as they still describe the current file. */
type StoredVerdict = Pick<WorkflowRow, "assessment_stale" | "assessment_decision_code" | "assessment_source_reason_code" | "codec"> & KeptFile;

/**
 * The same decision the quality report shows for this file. The run decides what is under way or finished; everything
 * else was decided by the report's rules when the assessment was stored, so nothing is derived a second time here.
 */
function decisionForWorkspace(row: StoredVerdict, state: QualityWorkflowState): MediaDecisionCode {
  if (state === "processing") return "processing";
  if (state === "qc-pending") return "verification-pending";
  if (state === "verified") return "av1-verified";
  if (state === "ready-to-encode") return "ready-for-av1";
  const kept = playbackBlocksEncoding(row) ? null : keptFileVerdict(row);
  if (kept) return PRESERVATION_VERDICT[kept.code].decision;
  if (state !== "av1-existing" && state !== "source-review") return "manual-review";
  const stored = row.assessment_stale === 1 ? null : row.assessment_decision_code;
  if (stored === "replace-source" || stored === "source-upgrade-optional" || stored === "manual-review") return stored;
  if (state === "av1-existing") return "av1-present";
  return row.codec.toLocaleLowerCase() === "av1" ? "source-upgrade-optional" : "replace-source";
}

function sourceDispositionForWorkspace(row: WorkflowRow, state: QualityWorkflowState): SourceDispositionCode {
  if (state === "assessment-pending" || state === "exception") return "invalid";
  if (state === "verified") return "accepted";
  const kept = playbackBlocksEncoding(row) ? null : keptFileVerdict(row);
  if (kept) return PRESERVATION_VERDICT[kept.code].source;
  // A failed conversion says nothing about its source: the report's verdict stays.
  const stored = row.assessment_stale === 1 ? null : row.assessment_source_disposition_code;
  if (stored) return stored;
  if (state !== "source-review") return "accepted";
  const decision = decisionForWorkspace(row, state);
  return decision === "replace-source" ? "replace-required" : decision === "manual-review" ? "invalid" : "upgrade-optional";
}

/**
 * One physical path's share of the workspace: what the summary counts, the
 * lists rank and admission reads. The full row of a listed path is fetched
 * when the snapshot is assembled, so a projection can keep one of these per
 * path and update only the paths a write touched.
 */
export type WorkspaceEntry = {
  /** The path folded the way SQLite's LOWER and NOCASE fold it (ASCII only). */
  key: string;
  mediaId: number | null;
  state: QualityWorkflowState;
  decision: MediaDecisionCode;
  disposition: SourceDispositionCode;
  priority: number | null;
  title: string;
  updatedAt: string | null;
  runId: string | null;
  sourceTier: string;
  superseded: boolean;
};

/** SQLite's LOWER: only ASCII letters fold, so keys match the projection journal's. */
export function workspacePathKey(path: string): string {
  return path.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

function workspaceEntry(row: WorkflowRow): WorkspaceEntry {
  const state = deriveWorkflowState(row);
  return {
    key: workspacePathKey(row.path),
    mediaId: row.media_id,
    state,
    decision: decisionForWorkspace(row, state),
    disposition: sourceDispositionForWorkspace(row, state),
    priority: row.action_priority,
    title: row.title,
    updatedAt: row.updated_at,
    runId: row.external_run_id,
    sourceTier: row.source_tier,
    superseded: isSupersededDynamicHdrProtection(row),
  };
}

const compareKeys = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
// Equal priority and title fall back to the path, so the order never depends on
// the order rows were read in.
// The same comparison as localeCompare(…, undefined, { sensitivity: "base" }), without
// building a collator per call.
const compareTitles = new Intl.Collator(undefined, { sensitivity: "base" }).compare;
const byPriorityThenTitle = (left: WorkspaceEntry, right: WorkspaceEntry) =>
  (right.priority ?? -1) - (left.priority ?? -1)
  || compareTitles(left.title, right.title)
  || compareKeys(left.key, right.key);
const byRecentRun = (left: WorkspaceEntry, right: WorkspaceEntry) =>
  (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
  || (right.runId ?? "").localeCompare(left.runId ?? "")
  || compareKeys(left.key, right.key);
const REVIEW_STATES: ReadonlySet<QualityWorkflowState> = new Set(["source-review", "qc-failed", "exception"]);

function emptyCounts() {
  return {
    states: {
      "assessment-pending": 0,
      "source-review": 0,
      "ready-to-encode": 0,
      processing: 0,
      "av1-existing": 0,
      "qc-pending": 0,
      verified: 0,
      preserved: 0,
      "qc-failed": 0,
      exception: 0,
    } as Record<QualityWorkflowState, number>,
    decisions: {
      "replace-source": 0,
      "source-upgrade-optional": 0,
      "ready-for-av1": 0,
      processing: 0,
      retained: 0,
      "av1-verified": 0,
      "verification-pending": 0,
      "manual-review": 0,
      "av1-present": 0,
    } as Record<MediaDecisionCode, number>,
    sourceDispositions: {
      accepted: 0,
      "upgrade-optional": 0,
      "replace-required": 0,
      invalid: 0,
    } as Record<SourceDispositionCode, number>,
    unlinkedEvidence: 0,
  };
}

/** The first index whose entry does not sort before `entry`. */
function lowerBound(list: WorkspaceEntry[], entry: WorkspaceEntry, compare: (left: WorkspaceEntry, right: WorkspaceEntry) => number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compare(list[middle]!, entry) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The workspace's counts and ranked lists, kept per physical path: one entry
 * per key. Built once from a full projection (one sort per list), then moved
 * one path at a time (a binary search per list), so an update never sorts the
 * whole library again. The orders are total (the key breaks every tie), so
 * the lists equal what a full sort of the same entries gives.
 */
export function createWorkspaceIndex(initial: Iterable<WorkspaceEntry> = []) {
  const entries = new Map<string, WorkspaceEntry>();
  const counts = emptyCounts();
  let review: WorkspaceEntry[] = [];
  let ready: WorkspaceEntry[] = [];
  let processing: WorkspaceEntry[] = [];
  const isReady = (entry: WorkspaceEntry) => entry.state === "ready-to-encode" && entry.mediaId !== null;

  function count(entry: WorkspaceEntry, step: 1 | -1): void {
    if (entry.mediaId === null) counts.unlinkedEvidence += step;
    else {
      counts.states[entry.state] += step;
      counts.decisions[entry.decision] += step;
      counts.sourceDispositions[entry.disposition] += step;
    }
  }
  function insert(list: WorkspaceEntry[], entry: WorkspaceEntry, compare: (left: WorkspaceEntry, right: WorkspaceEntry) => number): void {
    list.splice(lowerBound(list, entry, compare), 0, entry);
  }
  function removeFrom(list: WorkspaceEntry[], entry: WorkspaceEntry, compare: (left: WorkspaceEntry, right: WorkspaceEntry) => number): void {
    const index = lowerBound(list, entry, compare);
    if (list[index] !== entry) throw new Error("Workspace index out of order");
    list.splice(index, 1);
  }

  for (const entry of initial) {
    if (entries.has(entry.key)) throw new Error("Workspace index holds one entry per path");
    entries.set(entry.key, entry);
    count(entry, 1);
    if (REVIEW_STATES.has(entry.state)) review.push(entry);
    if (isReady(entry)) ready.push(entry);
    if (entry.runId !== null) processing.push(entry);
  }
  review = review.sort(byPriorityThenTitle);
  ready = ready.sort(byPriorityThenTitle);
  processing = processing.sort(byRecentRun);

  function remove(key: string): void {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    count(entry, -1);
    if (REVIEW_STATES.has(entry.state)) removeFrom(review, entry, byPriorityThenTitle);
    if (isReady(entry)) removeFrom(ready, entry, byPriorityThenTitle);
    if (entry.runId !== null) removeFrom(processing, entry, byRecentRun);
  }

  function set(entry: WorkspaceEntry): void {
    remove(entry.key);
    entries.set(entry.key, entry);
    count(entry, 1);
    if (REVIEW_STATES.has(entry.state)) insert(review, entry, byPriorityThenTitle);
    if (isReady(entry)) insert(ready, entry, byPriorityThenTitle);
    if (entry.runId !== null) insert(processing, entry, byRecentRun);
  }

  return {
    get: (key: string) => entries.get(key),
    keys: () => entries.keys(),
    get size() { return entries.size; },
    remove,
    set,
    /** Counts and lists as they stand; the lists must not be changed by the reader. */
    view: () => ({ counts, review, ready, processing }),
  };
}

export type WorkspaceIndex = ReturnType<typeof createWorkspaceIndex>;

/**
 * The workspace snapshot from an index. `rowsFor` supplies the full rows of
 * the listed paths; a path it cannot supply is left out of its list.
 */
export function assembleWorkspaceFromIndex(
  index: WorkspaceIndex,
  rowsFor: (keys: string[]) => Map<string, WorkflowRow>,
  evidenceGeneratedAt: string | null,
  now = Date.now(),
): QualityControlWorkspaceSnapshot {
  const { counts, review, ready, processing } = index.view();
  const states = { ...counts.states };
  const decisions = { ...counts.decisions };
  const sourceDispositions = { ...counts.sourceDispositions };
  const unlinkedEvidence = counts.unlinkedEvidence;
  const reviewTop = review.slice(0, 50);
  const processingTop = processing.slice(0, 25);
  const automationReady = ready
    .filter((entry) => !entry.superseded)
    .map((entry) => ({ mediaId: entry.mediaId, sourceTier: entry.sourceTier }));
  const readyTop = ready.slice(0, 50);
  const rows = rowsFor([...new Set([...reviewTop, ...readyTop, ...processingTop].map((entry) => entry.key))]);
  const listed = (top: WorkspaceEntry[]) => top.flatMap((entry) => {
    const row = rows.get(entry.key);
    return row ? [mapWorkflowRow(row)] : [];
  });
  const total = Object.values(states).reduce((sum, count) => sum + count, 0);
  const assessed = total - states["assessment-pending"];
  const evidenceAgeSeconds = evidenceGeneratedAt === null
    ? null
    : Math.max(0, Math.round((now - Date.parse(evidenceGeneratedAt)) / 1_000));
  return {
    generatedAt: new Date(now).toISOString(),
    summary: {
      total,
      states,
      needsAttention: states["source-review"] + states["qc-failed"] + states.exception + unlinkedEvidence,
      unlinkedEvidence,
      assessedPercent: total === 0 ? 0 : Math.round((assessed / total) * 1000) / 10,
      verifiedPercent: total === 0 ? 0 : Math.round((states.verified / total) * 1000) / 10,
      evidenceGeneratedAt,
      evidenceAgeSeconds,
      decisions,
      sourceDispositions,
    },
    review: listed(reviewTop),
    ready: listed(readyTop),
    automationReady,
    processing: listed(processingTop),
  };
}

/**
 * The workspace snapshot from one entry per physical path. `rowsFor` supplies
 * the full rows of the listed paths; a path it cannot supply is left out of
 * its list.
 */
export function assembleWorkspace(
  entries: Iterable<WorkspaceEntry>,
  rowsFor: (keys: string[]) => Map<string, WorkflowRow>,
  evidenceGeneratedAt: string | null,
  now = Date.now(),
): QualityControlWorkspaceSnapshot {
  return assembleWorkspaceFromIndex(createWorkspaceIndex(entries), rowsFor, evidenceGeneratedAt, now);
}

export function createQualityControlRepository(database: DatabaseConnection, options: {
  mapAssessmentPath?: (path: string) => string;
} = {}) {
  let workflowCache: { items: QualityControlItem[] } | null = null;
  let workspaceCache: QualityControlWorkspaceSnapshot | null = null;
  let workflowRevision = 0;
  const invalidateWorkflowCache = () => {
    workflowCache = null;
    workspaceCache = null;
    workflowRevision += 1;
  };
  const insertScan = database.prepare(`
    INSERT OR IGNORE INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at, content_key)
    VALUES (@id, @generatedAt, @auditVersion, @importedAt, @itemCount, @completedAt, @contentKey)
  `);
  const findScanCompletion = database.prepare(`
    SELECT completed_at AS completedAt, generated_at AS generatedAt,
      audit_version AS auditVersion, item_count AS itemCount
    FROM quality_scan_runs WHERE id = @id
  `);
  const completeScan = database.prepare(`
    UPDATE quality_scan_runs SET completed_at = @completedAt WHERE id = @id AND completed_at IS NULL
  `);
  const insertAssessment = database.prepare(`
    INSERT OR IGNORE INTO quality_assessments (
      scan_run_id, report_item_id, media_id, path, name, codec, resolution, hdr_type,
      source_tier, source_confidence, action_priority, heuristic_score, deep_analyzed,
      recommendation, reasons, probe_error, source_size_bytes, source_mtime_ns,
      source_fingerprint, decision_code, source_disposition_code, source_reason_code, source_imported_at, created_at, playback_status,
      recorded_at
    ) VALUES (
      @scanRunId, @reportItemId,
      (SELECT id FROM media_items WHERE path = @path COLLATE NOCASE ORDER BY updated_at DESC LIMIT 1),
      @path, @name, @codec, @resolution, @hdrType, @sourceTier, @sourceConfidence,
      @actionPriority, @heuristicScore, @deepAnalyzed, @recommendation, @reasons,
      @probeError,
      COALESCE(NULLIF(@sourceSizeBytes, 0), (SELECT MAX(size_bytes) FROM media_items WHERE path = @path COLLATE NOCASE)),
      @sourceMtimeNs, @sourceFingerprint,
      @decisionCode, @sourceDispositionCode, @sourceReasonCode,
      (SELECT MAX(last_imported_at) FROM media_items WHERE path = @path COLLATE NOCASE),
      @createdAt, @playbackStatus, @recordedAt
    )
  `);

  const refreshPlaybackStatus = database.prepare(`
    UPDATE quality_assessments SET playback_status = @playbackStatus
    WHERE scan_run_id = @scanRunId
      AND report_item_id = @reportItemId
      AND path = @path COLLATE NOCASE
      AND (@sourceSizeBytes <= 0 OR source_size_bytes IS NULL OR source_size_bytes <= 0 OR source_size_bytes = @sourceSizeBytes)
      AND (@sourceMtimeNs IS NULL OR source_mtime_ns IS NULL OR source_mtime_ns = @sourceMtimeNs)
      AND (@sourceFingerprint IS NULL OR source_fingerprint IS NULL OR source_fingerprint = @sourceFingerprint)
      AND playback_status IS NOT @playbackStatus
  `);

  const scanIdFor = qualitySnapshotIdentity;

  // Changing what this stores? Raise ASSESSMENT_WRITE_VERSION (domain/qualitySnapshotIdentity.ts).
  const assessmentParams = (scanRunId: string, item: QualityAuditItem, generatedAt: string) => ({
    scanRunId,
    reportItemId: item.id,
    path: options.mapAssessmentPath?.(item.path) ?? item.path,
    name: item.name,
    codec: item.codec,
    resolution: item.width > 0 && item.height > 0 ? `${item.width}x${item.height}` : "unknown",
    hdrType: item.hdrType,
    sourceTier: item.sourceTier,
    sourceConfidence: confidenceFor(item),
    actionPriority: item.redownloadPriority,
    heuristicScore: item.qualityScore,
    deepAnalyzed: item.deepAnalyzed ? 1 : 0,
    recommendation: item.recommendation,
    // ffmpeg context pointers change every run; never store them.
    reasons: normalizeVolatileProbeText(item.reasons),
    probeError: normalizeVolatileProbeText(item.probeError),
    sourceSizeBytes: item.sizeBytes,
    sourceMtimeNs: item.mtimeNs ?? null,
    sourceFingerprint: item.sourceFingerprint ?? null,
    decisionCode: item.decision.code,
    sourceDispositionCode: item.sourceDisposition.code,
    sourceReasonCode: item.sourceDisposition.reasonCode ?? null,
    playbackStatus: item.playbackCompatibility?.status ?? "not-assessed",
    createdAt: generatedAt,
  });
  /**
   * recordedAt is only set for a row written into an existing scan by a patch
   * (patchLatestSnapshot): there the scan's first report time no longer says
   * when this row's content appeared, so the media timeline reads it from here.
   */
  const writeAssessment = (scanRunId: string, item: QualityAuditItem, generatedAt: string, recordedAt: string | null = null): void => {
    insertAssessment.run({ ...assessmentParams(scanRunId, item, generatedAt), recordedAt });
  };

  const refreshPlaybackStatusChunk = database.transaction((scanRunId: string, items: QualityAuditItem[], offset: number, limit: number) => {
    let changed = 0;
    for (const item of items.slice(offset, offset + limit)) {
      changed += refreshPlaybackStatus.run({
        scanRunId,
        reportItemId: item.id,
        path: options.mapAssessmentPath?.(item.path) ?? item.path,
        sourceSizeBytes: item.sizeBytes,
        sourceMtimeNs: item.mtimeNs ?? null,
        sourceFingerprint: item.sourceFingerprint ?? null,
        playbackStatus: item.playbackCompatibility?.status ?? "not-assessed",
      }).changes;
    }
    return changed;
  });

  const importSnapshotTransaction = database.transaction((items: QualityAuditItem[], generatedAt: string, auditVersion: string | null) => {
    const scanId = scanIdFor(items, generatedAt, auditVersion);
    const inserted = insertScan.run({
      id: scanId,
      generatedAt,
      auditVersion: auditVersion ?? "unknown",
      importedAt: new Date().toISOString(),
      itemCount: items.length,
      completedAt: new Date().toISOString(),
      contentKey: qualitySnapshotContentIdentity(items, auditVersion),
    });
    if (inserted.changes === 0) return { imported: false, scanId };
    for (const item of items) writeAssessment(scanId, item, generatedAt);
    return { imported: true, scanId };
  });
  const importSnapshot = (items: QualityAuditItem[], generatedAt: string, auditVersion: string | null) => {
    const result = importSnapshotTransaction(items, generatedAt, auditVersion);
    if (result.imported) invalidateWorkflowCache();
    return result;
  };

  const writeChunk = database.transaction((scanId: string, items: QualityAuditItem[], offset: number, limit: number, generatedAt: string) => {
    const startedAt = performance.now();
    let written = 0;
    while (offset + written < items.length && written < limit) {
      writeAssessment(scanId, items[offset + written]!, generatedAt);
      written += 1;
      // Storage latency varies heavily on the shared media host. A row limit
      // alone allowed one transaction to monopolize HTTP for several seconds.
      if (performance.now() - startedAt >= 25) break;
    }
    return written;
  });

  /**
   * Imports a report without holding the event loop for the whole write.
   *
   * The scan run stays unfinished until the last chunk lands, and readers only
   * ever see a completed run, so a half-written import is never visible.
   */
  const importSnapshotStreaming = async (
    items: QualityAuditItem[],
    generatedAt: string,
    auditVersion: string | null,
    options?: { chunkSize?: number; onChunk?: () => void; scanId?: string; contentKey?: string },
  ): Promise<{ imported: boolean; playbackRefreshed: boolean; scanId: string }> => {
    const chunkSize = Math.max(1, Math.min(100, options?.chunkSize ?? 100));
    const scanId = options?.scanId ?? scanIdFor(items, generatedAt, auditVersion);
    const inserted = insertScan.run({
      id: scanId,
      generatedAt,
      auditVersion: auditVersion ?? "unknown",
      importedAt: new Date().toISOString(),
      itemCount: items.length,
      completedAt: null,
      contentKey: options?.contentKey ?? qualitySnapshotContentIdentity(items, auditVersion),
    });
    if (inserted.changes === 0) {
      // A run that died mid-import leaves its scan row behind. Ignoring it here
      // would keep that report invisible forever, so an unfinished run is
      // written again; the per-assessment insert ignores what already landed.
      const existing = findScanCompletion.get({ id: scanId }) as {
        completedAt: string | null;
        generatedAt: string;
        auditVersion: string;
        itemCount: number;
      } | undefined;
      if (!existing) return { imported: false, playbackRefreshed: false, scanId };
      if (existing.completedAt !== null) {
        // Migration 032 adds playback_status to old assessments with a safe
        // default. Refresh that one field from the exact report snapshot when
        // the deterministic scan identity and persisted header agree. The
        // guards below prevent carrying a verdict across a changed source
        // generation; no scan or assessment timestamps are rewritten.
        if (existing.generatedAt !== generatedAt || existing.auditVersion !== (auditVersion ?? "unknown") || existing.itemCount !== items.length) {
          return { imported: false, playbackRefreshed: false, scanId };
        }
        let changed = 0;
        for (let offset = 0; offset < items.length; offset += chunkSize) {
          changed += refreshPlaybackStatusChunk(scanId, items, offset, chunkSize);
          if (offset + chunkSize < items.length) await new Promise<void>((resolve) => { setImmediate(resolve); });
        }
        if (changed > 0) invalidateWorkflowCache();
        return { imported: false, playbackRefreshed: changed > 0, scanId };
      }
    }

    for (let offset = 0; offset < items.length;) {
      offset += writeChunk(scanId, items, offset, chunkSize, generatedAt);
      options?.onChunk?.();
      await new Promise<void>((resolve) => { setImmediate(resolve); });
    }

    completeScan.run({ id: scanId, completedAt: new Date().toISOString() });
    invalidateWorkflowCache();
    return { imported: true, playbackRefreshed: false, scanId };
  };

  const latestScanForConfirmation = database.prepare(`
    SELECT id, generated_at AS generatedAt, audit_version AS auditVersion, item_count AS itemCount,
      content_key AS contentKey, first_generated_at AS firstGeneratedAt
    FROM quality_scan_runs WHERE completed_at IS NOT NULL
    ORDER BY generated_at DESC, imported_at DESC LIMIT 1
  `);
  // Matches only when a fresh insert of this item would store exactly the row
  // that is already there: the same library link, size and import identity
  // (the subqueries mirror insertAssessment), and a stored library import time
  // that the staleness rule judges the same against either report time.
  const storedAssessmentMatches = database.prepare(`
    SELECT 1 FROM quality_assessments qa
    WHERE qa.scan_run_id = @scanRunId AND qa.report_item_id = @reportItemId
      AND qa.path = @path
      AND qa.media_id IS (SELECT id FROM media_items WHERE path = @path COLLATE NOCASE ORDER BY updated_at DESC LIMIT 1)
      AND qa.source_size_bytes IS COALESCE(NULLIF(@sourceSizeBytes, 0), (SELECT MAX(size_bytes) FROM media_items WHERE path = @path COLLATE NOCASE))
      AND qa.source_imported_at IS (SELECT MAX(last_imported_at) FROM media_items WHERE path = @path COLLATE NOCASE)
      AND (qa.source_imported_at IS NULL OR NOT (qa.source_imported_at > qa.created_at AND qa.source_imported_at <= @generatedAt))
  `);
  const recordConfirmation = database.prepare(`
    UPDATE quality_scan_runs
    SET first_generated_at = COALESCE(first_generated_at, generated_at),
      generated_at = @generatedAt, imported_at = @verifiedAt, completed_at = @verifiedAt,
      verified_count = verified_count + 1
    WHERE id = @id AND completed_at IS NOT NULL
  `);
  // The staleness rule compares a later library import with created_at. For a
  // row without a library import time no other column settles that, so these
  // rows take the report time a fresh copy would have had.
  const advanceUnlinkedCreatedAt = database.prepare(`
    UPDATE quality_assessments SET created_at = @generatedAt
    WHERE scan_run_id = @id AND source_imported_at IS NULL AND created_at < @generatedAt
  `);
  // The check yields between chunks, so the library can change under it. A
  // per-connection trigger counts media_items writes on this connection and
  // data_version moves on commits from any other connection; the check only
  // confirms when neither moved. Created on first use, so read-only worker
  // connections never create it.
  let libraryMarkerReady = false;
  const libraryChangeMarker = (): string => {
    if (!libraryMarkerReady) {
      database.exec(`
        CREATE TEMP TABLE IF NOT EXISTS confirm_library_revision (n INTEGER NOT NULL);
        INSERT INTO confirm_library_revision (n) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM confirm_library_revision);
        CREATE TEMP TRIGGER IF NOT EXISTS confirm_library_revision_insert AFTER INSERT ON main.media_items
          BEGIN UPDATE confirm_library_revision SET n = n + 1; END;
        CREATE TEMP TRIGGER IF NOT EXISTS confirm_library_revision_update AFTER UPDATE ON main.media_items
          BEGIN UPDATE confirm_library_revision SET n = n + 1; END;
        CREATE TEMP TRIGGER IF NOT EXISTS confirm_library_revision_delete AFTER DELETE ON main.media_items
          BEGIN UPDATE confirm_library_revision SET n = n + 1; END;
      `);
      libraryMarkerReady = true;
    }
    const revision = (database.prepare("SELECT n FROM confirm_library_revision").get() as { n: number }).n;
    return `${revision}:${String(database.pragma("data_version", { simple: true }))}`;
  };
  const confirmTransaction = database.transaction((id: string, generatedAt: string) => {
    advanceUnlinkedCreatedAt.run({ id, generatedAt });
    return recordConfirmation.run({ id, generatedAt, verifiedAt: new Date().toISOString() }).changes > 0;
  });

  /**
   * Confirms that a rewritten report with unchanged content is already stored
   * as the latest scan, instead of writing an identical new generation. It
   * only confirms when every reader would see the same result as after a full
   * import; otherwise it returns false and the caller imports as before.
   */
  const confirmUnchangedSnapshot = async (
    items: QualityAuditItem[],
    generatedAt: string,
    auditVersion: string | null,
    contentKey: string,
    confirmOptions?: { chunkSize?: number; onYield?: () => void },
  ): Promise<{ confirmed: boolean; scanId: string | null }> => {
    const latest = latestScanForConfirmation.get() as {
      id: string; generatedAt: string; auditVersion: string; itemCount: number;
      contentKey: string | null; firstGeneratedAt: string | null;
    } | undefined;
    if (!latest || latest.contentKey === null || latest.contentKey !== contentKey) return { confirmed: false, scanId: null };
    if (latest.auditVersion !== (auditVersion ?? "unknown") || latest.itemCount !== items.length) return { confirmed: false, scanId: latest.id };
    // The report this scan was last confirmed as: a written copy of it would
    // already exist, so there is nothing to store (like the unchanged-scan path).
    if (generatedAt === latest.generatedAt && latest.firstGeneratedAt !== null) return { confirmed: true, scanId: latest.id };
    // A copy only becomes the latest scan when it is newer than what readers see.
    if (!(generatedAt > latest.generatedAt)) return { confirmed: false, scanId: latest.id };
    const chunkSize = Math.max(1, confirmOptions?.chunkSize ?? 500);
    const markerBefore = libraryChangeMarker();
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      for (const item of items.slice(offset, offset + chunkSize)) {
        const matches = storedAssessmentMatches.get({
          scanRunId: latest.id,
          reportItemId: item.id,
          path: options.mapAssessmentPath?.(item.path) ?? item.path,
          sourceSizeBytes: item.sizeBytes,
          generatedAt,
        });
        if (!matches) return { confirmed: false, scanId: latest.id };
      }
      if (offset + chunkSize < items.length) {
        await new Promise<void>((resolve) => { setImmediate(resolve); });
        confirmOptions?.onYield?.();
      }
    }
    // Nothing yields between this re-check and the transaction below.
    if (libraryChangeMarker() !== markerBefore) return { confirmed: false, scanId: latest.id };
    if (!confirmTransaction(latest.id, generatedAt)) return { confirmed: false, scanId: latest.id };
    invalidateWorkflowCache();
    return { confirmed: true, scanId: latest.id };
  };

  // Matches only when a fresh insert of this item would store exactly the row
  // that is already there, column for column (created_at aside, which the
  // staleness clause settles as in storedAssessmentMatches). It takes the same
  // parameters as insertAssessment.
  const storedAssessmentEquals = database.prepare(`
    SELECT qa.id FROM quality_assessments qa
    WHERE qa.scan_run_id = @scanRunId AND qa.report_item_id = @reportItemId
      AND qa.path = @path
      AND qa.name IS @name AND qa.codec IS @codec AND qa.resolution IS @resolution AND qa.hdr_type IS @hdrType
      AND qa.source_tier IS @sourceTier AND qa.source_confidence IS @sourceConfidence
      AND qa.action_priority IS @actionPriority AND qa.heuristic_score IS @heuristicScore
      AND qa.deep_analyzed IS @deepAnalyzed AND qa.recommendation IS @recommendation
      AND qa.reasons IS @reasons AND qa.probe_error IS @probeError
      AND qa.source_mtime_ns IS @sourceMtimeNs AND qa.source_fingerprint IS @sourceFingerprint
      AND qa.decision_code IS @decisionCode AND qa.source_disposition_code IS @sourceDispositionCode
      AND qa.source_reason_code IS @sourceReasonCode AND qa.playback_status IS @playbackStatus
      AND qa.media_id IS (SELECT id FROM media_items WHERE path = @path COLLATE NOCASE ORDER BY updated_at DESC LIMIT 1)
      AND qa.source_size_bytes IS COALESCE(NULLIF(@sourceSizeBytes, 0), (SELECT MAX(size_bytes) FROM media_items WHERE path = @path COLLATE NOCASE))
      AND qa.source_imported_at IS (SELECT MAX(last_imported_at) FROM media_items WHERE path = @path COLLATE NOCASE)
      AND (qa.source_imported_at IS NULL OR NOT (qa.source_imported_at > qa.created_at AND qa.source_imported_at <= @createdAt))
    LIMIT 1
  `);
  const scanAssessmentIds = database.prepare("SELECT id FROM quality_assessments WHERE scan_run_id = ?").pluck();
  const assessmentKey = database.prepare("SELECT report_item_id AS reportItemId, path FROM quality_assessments WHERE id = ?");
  const deleteAssessment = database.prepare("DELETE FROM quality_assessments WHERE id = ?");
  const recordPatch = database.prepare(`
    UPDATE quality_scan_runs
    SET first_generated_at = COALESCE(first_generated_at, generated_at),
      generated_at = @generatedAt, imported_at = @verifiedAt, completed_at = @verifiedAt,
      verified_count = verified_count + 1, item_count = @itemCount, content_key = @contentKey
    WHERE id = @id AND completed_at IS NOT NULL AND generated_at = @previousGeneratedAt AND content_key IS @previousContentKey
  `);
  const patchTransaction = database.transaction((input: {
    id: string; generatedAt: string; previousGeneratedAt: string; previousContentKey: string;
    contentKey: string; itemCount: number; removedIds: number[]; added: QualityAuditItem[];
  }) => {
    for (const id of input.removedIds) deleteAssessment.run(id);
    for (const item of input.added) writeAssessment(input.id, item, input.generatedAt, input.generatedAt);
    advanceUnlinkedCreatedAt.run({ id: input.id, generatedAt: input.generatedAt });
    const updated = recordPatch.run({
      id: input.id, generatedAt: input.generatedAt, verifiedAt: new Date().toISOString(), itemCount: input.itemCount,
      contentKey: input.contentKey, previousGeneratedAt: input.previousGeneratedAt, previousContentKey: input.previousContentKey,
    }).changes;
    // Roll back every row change when the scan moved underneath.
    if (updated !== 1) throw new QualityPatchConflict();
  });

  /**
   * Writes a report that differs from the latest scan in only a few rows into
   * that scan, instead of copying all rows into a new generation. Afterwards
   * the latest scan holds exactly the rows a full import would have written
   * (unchanged rows keep their id and a created_at that the staleness rules
   * judge identically) and carries the times a written copy would have, like
   * a confirmation. It refuses (and the caller imports in full) when the
   * difference exceeds maxChangedRows, the report is not newer, the audit
   * version differs, or the library changed while the check yielded.
   *
   * History: the replaced rows are deleted, not archived, and each patch counts
   * as one retention place (verified_count). After retentionCount - 1 patches
   * the older written scans are pruned, so a superseded verdict (for example
   * the pre-conversion H.264 row) leaves the media timeline at the patch that
   * replaces it once those scans are gone. This is deliberate: it is what keeps
   * the table at roughly one generation. Conversions themselves stay recorded
   * in transcode runs and the conversion ledger; patched rows carry
   * recorded_at for their own date. Readers that look past the latest scan
   * (timeline, source-upgrade baseline, SDR check for encoder passes) never
   * treat such a row as current evidence.
   */
  const patchLatestSnapshot = async (
    items: QualityAuditItem[],
    generatedAt: string,
    auditVersion: string | null,
    contentKey: string,
    patchOptions?: { maxChangedRows?: number; chunkSize?: number; onYield?: () => void },
  ): Promise<{ patched: boolean; scanId: string | null; changedRows: number }> => {
    const refused = (scanId: string | null) => ({ patched: false, scanId, changedRows: 0 });
    const latest = latestScanForConfirmation.get() as {
      id: string; generatedAt: string; auditVersion: string; itemCount: number;
      contentKey: string | null; firstGeneratedAt: string | null;
    } | undefined;
    if (!latest || latest.contentKey === null) return refused(null);
    if (latest.auditVersion !== (auditVersion ?? "unknown")) return refused(latest.id);
    if (!(generatedAt > latest.generatedAt)) return refused(latest.id);
    const maxChangedRows = patchOptions?.maxChangedRows ?? Math.max(1, Math.ceil(items.length * QUALITY_PATCH_MAX_CHANGED_SHARE));
    // Several rows for one path (a duplicate item or a case variant) are
    // ranked by id and created_at; a patch could order them differently.
    const pathCounts = new Map<string, number>();
    const reportItemIds = new Set<string>();
    for (const item of items) {
      if (reportItemIds.has(item.id)) return refused(latest.id);
      reportItemIds.add(item.id);
      const key = (options.mapAssessmentPath?.(item.path) ?? item.path).toLowerCase();
      pathCounts.set(key, (pathCounts.get(key) ?? 0) + 1);
    }
    const chunkSize = Math.max(1, patchOptions?.chunkSize ?? 500);
    const markerBefore = libraryChangeMarker();
    const kept = new Set<number>();
    const added: QualityAuditItem[] = [];
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      for (const item of items.slice(offset, offset + chunkSize)) {
        const params = assessmentParams(latest.id, item, generatedAt);
        const row = storedAssessmentEquals.get(params) as { id: number } | undefined;
        if (row) {
          kept.add(row.id);
          continue;
        }
        if ((pathCounts.get(params.path.toLowerCase()) ?? 0) > 1) return refused(latest.id);
        added.push(item);
        if (added.length > maxChangedRows) return refused(latest.id);
      }
      if (offset + chunkSize < items.length) {
        await new Promise<void>((resolve) => { setImmediate(resolve); });
        patchOptions?.onYield?.();
      }
    }
    // From here on nothing yields until the transaction has committed.
    if (libraryChangeMarker() !== markerBefore) return refused(latest.id);
    const addedIds = new Set(added.map((item) => item.id));
    const removedIds: number[] = [];
    for (const id of scanAssessmentIds.all(latest.id) as number[]) {
      if (kept.has(id)) continue;
      removedIds.push(id);
      if (added.length + removedIds.length > maxChangedRows) return refused(latest.id);
      const removed = assessmentKey.get(id) as { reportItemId: string; path: string };
      // A row that leaves while another row keeps its path would change which
      // row readers rank first for that path.
      if (!addedIds.has(removed.reportItemId) && pathCounts.has(removed.path.toLowerCase())) return refused(latest.id);
    }
    try {
      patchTransaction({
        id: latest.id, generatedAt, previousGeneratedAt: latest.generatedAt, previousContentKey: latest.contentKey,
        contentKey, itemCount: items.length, removedIds, added,
      });
    } catch (error) {
      if (error instanceof QualityPatchConflict) return refused(latest.id);
      throw error;
    }
    invalidateWorkflowCache();
    return { patched: true, scanId: latest.id, changedRows: added.length + removedIds.length };
  };

  const fullComparisonStatsCte = `comparison_stats AS (
      SELECT external_run_id, COUNT(*) AS comparison_count,
        SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) AS comparison_failures,
        MAX(metric) AS comparison_metric, MAX(mean_score) AS comparison_score,
        MAX(evidence_scope) AS evidence_scope, MAX(sample_count) AS sample_count,
        MAX(sample_duration_seconds) AS sample_duration_seconds
      FROM quality_comparisons GROUP BY external_run_id
    )`;
  const boundedComparisonStatsCte = `comparison_stats AS (
      SELECT lr.external_run_id, COUNT(qc.id) AS comparison_count,
        SUM(CASE WHEN qc.passed = 0 THEN 1 ELSE 0 END) AS comparison_failures,
        MAX(qc.metric) AS comparison_metric, MAX(qc.mean_score) AS comparison_score,
        MAX(qc.evidence_scope) AS evidence_scope, MAX(qc.sample_count) AS sample_count,
        MAX(qc.sample_duration_seconds) AS sample_duration_seconds
      FROM latest_runs lr
      CROSS JOIN quality_comparisons qc INDEXED BY idx_quality_comparisons_run_passed
      WHERE qc.external_run_id = lr.external_run_id
      GROUP BY lr.external_run_id
    )`;
  const orphanWorkflowSql = `
    UNION ALL
    SELECT
      NULL AS media_id, qa.media_id AS assessment_media_id, lr.media_id AS run_media_id,
      qa.name AS title, qa.path, qa.codec, qa.resolution, qa.hdr_type,
      qa.source_tier, qa.source_confidence, qa.action_priority, qa.recommendation, qa.reasons,
      qa.probe_error, qa.report_item_id, qa.decision_code, qa.source_disposition_code, qa.source_reason_code, qa.playback_status AS assessment_playback_status,
      lr.external_run_id, lr.state, lr.source_size_bytes, lr.output_size_bytes,
      lr.encoder, lr.cq, lr.preset, lr.started_at, lr.completed_at, lr.updated_at, lr.error,
      lr.preservation_reason, lr.preservation_detail, lr.preservation_evidence_json,
      lr.failure_code, lr.failure_stage, lr.failure_detail, lr.failure_retryable,
      lr.source_codec, lr.output_codec, lr.pipeline_version, lr.policy_version,
      lr.output_generation_key, lr.terminal_outcome,
      0 AS assessment_stale,
      COALESCE(cs.comparison_count, 0), COALESCE(cs.comparison_failures, 0),
      cs.comparison_metric, cs.comparison_score, cs.evidence_scope, cs.sample_count, cs.sample_duration_seconds,
      CASE WHEN sv.external_run_id IS NULL THEN 0 ELSE 1 END,
      CASE WHEN sv.external_run_id IS NOT NULL
        AND sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1
        AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END
    FROM latest_assessments qa
    LEFT JOIN latest_runs lr ON lr.source_path = qa.path COLLATE NOCASE
    LEFT JOIN comparison_stats cs ON cs.external_run_id = lr.external_run_id
    LEFT JOIN stream_validations sv ON sv.external_run_id = lr.external_run_id
    WHERE NOT EXISTS (SELECT 1 FROM media_items m WHERE m.path = qa.path COLLATE NOCASE)
    UNION ALL
    SELECT
      NULL AS media_id, NULL AS assessment_media_id, lr.media_id AS run_media_id,
      lr.source_path AS title, lr.source_path AS path, 'unknown' AS codec,
      'unknown' AS resolution, 'unknown' AS hdr_type, 'unknown' AS source_tier,
      NULL AS source_confidence, NULL AS action_priority, NULL AS recommendation,
      'Tdarr result is not linked to a tracked Arr media item' AS reasons, NULL AS probe_error, NULL AS report_item_id,
      NULL AS assessment_decision_code, NULL AS assessment_source_disposition_code, NULL AS assessment_source_reason_code, NULL AS assessment_playback_status,
      lr.external_run_id, lr.state, lr.source_size_bytes, lr.output_size_bytes, lr.encoder,
      lr.cq, lr.preset, lr.started_at, lr.completed_at, lr.updated_at, lr.error,
      lr.preservation_reason, lr.preservation_detail, lr.preservation_evidence_json,
      lr.failure_code, lr.failure_stage, lr.failure_detail, lr.failure_retryable,
      lr.source_codec, lr.output_codec, lr.pipeline_version, lr.policy_version,
      lr.output_generation_key, lr.terminal_outcome,
      0 AS assessment_stale,
      COALESCE(cs.comparison_count, 0), COALESCE(cs.comparison_failures, 0),
      cs.comparison_metric, cs.comparison_score, cs.evidence_scope, cs.sample_count, cs.sample_duration_seconds,
      CASE WHEN sv.external_run_id IS NULL THEN 0 ELSE 1 END,
      CASE WHEN sv.external_run_id IS NOT NULL
        AND sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1
        AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END
    FROM latest_runs lr
    LEFT JOIN comparison_stats cs ON cs.external_run_id = lr.external_run_id
    LEFT JOIN stream_validations sv ON sv.external_run_id = lr.external_run_id
    WHERE lr.media_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM media_items m WHERE m.path = lr.source_path COLLATE NOCASE)
      AND NOT EXISTS (SELECT 1 FROM latest_assessments qa WHERE qa.path = lr.source_path COLLATE NOCASE)
  `;
  const workflowSqlFor = (
    qualityCtes: string,
    mediaItemsSource: string,
    options: { boundedComparisons?: boolean; includeOrphans?: boolean } = {},
  ) => `${qualityCtes}, ${options.boundedComparisons ? boundedComparisonStatsCte : fullComparisonStatsCte}
    SELECT
      m.id AS media_id,
      qa.media_id AS assessment_media_id,
      lr.media_id AS run_media_id,
      COALESCE(m.title, qa.name, lr.source_path) AS title,
      COALESCE(m.path, qa.path, lr.source_path) AS path,
      COALESCE(qa.codec, m.codec_normalized, 'unknown') AS codec,
      COALESCE(qa.resolution, m.resolution, 'unknown') AS resolution,
      COALESCE(qa.hdr_type, 'unknown') AS hdr_type,
      COALESCE(qa.source_tier, 'unknown') AS source_tier,
      qa.source_confidence,
      qa.action_priority,
      qa.recommendation,
      qa.reasons,
      qa.probe_error,
      qa.report_item_id,
      qa.decision_code AS assessment_decision_code,
      qa.source_disposition_code AS assessment_source_disposition_code,
      qa.source_reason_code AS assessment_source_reason_code,
      qa.playback_status AS assessment_playback_status,
      lr.external_run_id,
      lr.state AS run_state,
      lr.source_size_bytes,
      lr.output_size_bytes,
      lr.encoder,
      lr.cq,
      lr.preset,
      lr.started_at,
      lr.completed_at,
      lr.updated_at,
      lr.error,
      lr.preservation_reason,
      lr.preservation_detail,
      lr.preservation_evidence_json,
      lr.failure_code, lr.failure_stage, lr.failure_detail, lr.failure_retryable,
      lr.source_codec, lr.output_codec, lr.pipeline_version, lr.policy_version,
      lr.output_generation_key, lr.terminal_outcome,
      CASE WHEN qa.report_item_id IS NOT NULL AND (
          qa.source_size_bytes > 0 AND m.size_bytes > 0 AND qa.source_size_bytes <> m.size_bytes
        )
        OR (qa.source_imported_at IS NOT NULL
          AND (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) IS NOT NULL
          AND qa.source_imported_at <> (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE))
        OR (qa.source_fingerprint IS NOT NULL
          AND (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) IS NOT NULL
          AND (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) > qa.created_at)
        THEN 1 ELSE 0 END AS assessment_stale,
      COALESCE(cs.comparison_count, 0) AS comparison_count,
      COALESCE(cs.comparison_failures, 0) AS comparison_failures,
      cs.comparison_metric, cs.comparison_score, cs.evidence_scope, cs.sample_count, cs.sample_duration_seconds,
      CASE WHEN sv.external_run_id IS NULL THEN 0 ELSE 1 END AS validation_present,
      CASE WHEN sv.external_run_id IS NOT NULL
        AND sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1
        AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END AS validation_passed
    FROM ${mediaItemsSource} m
    LEFT JOIN latest_assessments qa ON qa.path = m.path COLLATE NOCASE
    LEFT JOIN latest_runs lr ON lr.source_path = m.path COLLATE NOCASE
      AND (
        (lr.state = 'completed' AND (
          m.size_bytes IS NULL OR lr.output_size_bytes = m.size_bytes OR lr.source_size_bytes = m.size_bytes
          OR (lr.output_size_bytes IS NULL AND lr.source_size_bytes IS NULL)
        ))
        OR (lr.state <> 'completed' AND (lr.source_size_bytes IS NULL OR m.size_bytes IS NULL OR lr.source_size_bytes = m.size_bytes))
      )
      AND ((lr.state = 'completed' AND (lr.output_size_bytes IS NOT NULL OR lr.source_size_bytes IS NOT NULL)) OR lr.source_imported_at IS NULL
        OR (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) IS NULL
        OR lr.source_imported_at = (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE))
    LEFT JOIN comparison_stats cs ON cs.external_run_id = lr.external_run_id
    LEFT JOIN stream_validations sv ON sv.external_run_id = lr.external_run_id
    ${options.includeOrphans === false ? "" : orphanWorkflowSql}
  `;
  const workflowSql = workflowSqlFor(LATEST_QUALITY_CTES, "media_items");

  const requestedMediaWorkflowCtesFor = (canonicalOnly = true) => `
    WITH requested_media_ids AS (
      SELECT CAST(value AS INTEGER) AS id FROM json_each(?)
    ), candidate_media AS (
      SELECT m.*
      FROM requested_media_ids requested
      INNER JOIN media_items m ON m.id = requested.id
      ${canonicalOnly ? `WHERE m.id = (
        SELECT MAX(physical.id)
        FROM media_items physical
        -- SQLite's built-in LOWER and NOCASE fold the same ASCII path chars;
        -- the equivalent collation lets the existing path index answer this lookup.
        WHERE physical.path = m.path COLLATE NOCASE
      )` : ""}
    ), candidate_paths AS (
      SELECT DISTINCT path FROM candidate_media
    ), latest_scan AS (
      SELECT id FROM quality_scan_runs
      WHERE completed_at IS NOT NULL
      ORDER BY generated_at DESC, imported_at DESC
      LIMIT 1
    ), latest_assessments AS (
      SELECT qa.*
      FROM candidate_paths cp
      CROSS JOIN latest_scan ls
      CROSS JOIN quality_assessments qa INDEXED BY idx_quality_assessments_scan_path
      WHERE qa.path = cp.path COLLATE NOCASE AND qa.scan_run_id = ls.id
    ), latest_runs AS (
      SELECT tr.*
      FROM candidate_paths cp
      CROSS JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_recency
      WHERE tr.source_path = cp.path COLLATE NOCASE
      AND NOT EXISTS (
        SELECT 1 FROM transcode_runs newer
        WHERE newer.source_path = tr.source_path COLLATE NOCASE
          AND (
            newer.created_at > tr.created_at
            OR (newer.created_at = tr.created_at AND newer.updated_at > tr.updated_at)
            OR (
              newer.created_at = tr.created_at
              AND newer.updated_at = tr.updated_at
              AND newer.external_run_id > tr.external_run_id
            )
          )
      )
    )
  `;
  const requestedMediaWorkflowSql = workflowSqlFor(requestedMediaWorkflowCtesFor(), "candidate_media", {
    boundedComparisons: true,
    includeOrphans: false,
  });
  // The workspace rows of given physical paths, orphans included: every input of
  // a path's row is read through that path (or its runs), apart from the latest scan.
  const requestedPathWorkflowSql = workflowSqlFor(`
    WITH requested_paths AS (
      SELECT DISTINCT CAST(value AS TEXT) AS path FROM json_each(?)
    ), candidate_media AS (
      SELECT m.*
      FROM requested_paths requested
      CROSS JOIN media_items m
      WHERE m.path = requested.path COLLATE NOCASE
    ), latest_scan AS (
      SELECT id FROM quality_scan_runs
      WHERE completed_at IS NOT NULL
      ORDER BY generated_at DESC, imported_at DESC
      LIMIT 1
    ), latest_assessments AS (
      SELECT qa.*
      FROM requested_paths cp
      CROSS JOIN latest_scan ls
      CROSS JOIN quality_assessments qa INDEXED BY idx_quality_assessments_scan_path
      WHERE qa.path = cp.path COLLATE NOCASE AND qa.scan_run_id = ls.id
    ), latest_runs AS (
      SELECT tr.*
      FROM requested_paths cp
      CROSS JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_recency
      WHERE tr.source_path = cp.path COLLATE NOCASE
      AND NOT EXISTS (
        SELECT 1 FROM transcode_runs newer
        WHERE newer.source_path = tr.source_path COLLATE NOCASE
          AND (
            newer.created_at > tr.created_at
            OR (newer.created_at = tr.created_at AND newer.updated_at > tr.updated_at)
            OR (
              newer.created_at = tr.created_at
              AND newer.updated_at = tr.updated_at
              AND newer.external_run_id > tr.external_run_id
            )
          )
      )
    )
  `, "candidate_media", { boundedComparisons: true });

  const workflowProjectionSqlFor = (workflowSql: string) => `
    SELECT q.*,
      ROW_NUMBER() OVER (
        PARTITION BY LOWER(q.path)
        ORDER BY CASE WHEN q.media_id IS NULL THEN 1 ELSE 0 END, q.media_id DESC
      ) AS physical_rank,
      CASE
        WHEN q.media_id IS NULL THEN 'exception'
        WHEN q.assessment_stale = 1 THEN 'assessment-pending'
        WHEN q.run_state IN ('queued', 'processing') THEN 'processing'
        WHEN q.assessment_source_reason_code IN ('playback-dolby-vision-only', 'playback-hdr10-fallback-unconfirmed') THEN 'source-review'
        WHEN q.run_state = 'failed'
          AND q.preservation_reason = 'dynamic-hdr-protected'
          AND COALESCE(q.policy_version, '') IN ('', 'adaptive-av1-v1', 'adaptive-av1-v2') THEN
          CASE
            WHEN q.report_item_id IS NULL THEN 'assessment-pending'
            WHEN TRIM(COALESCE(q.probe_error, '')) <> '' THEN 'exception'
            WHEN LOWER(q.codec) = 'unknown' THEN 'exception'
            WHEN COALESCE(q.action_priority, 0) >= 60 OR q.source_confidence = 'low' THEN 'source-review'
            WHEN LOWER(q.codec) = 'av1' THEN 'av1-existing'
            WHEN COALESCE(q.action_priority, 0) >= 50 THEN 'source-review'
            WHEN q.source_confidence IN ('high', 'medium') THEN 'ready-to-encode'
            ELSE 'source-review'
          END
        WHEN q.run_state = 'failed' AND (q.preservation_reason IS NOT NULL OR q.error LIKE 'Bewust behouden:%')
          AND (TRIM(COALESCE(q.probe_error, '')) <> '' OR q.preservation_reason = 'ambiguous-hdr-metadata') THEN 'source-review'
        WHEN q.run_state = 'failed' AND (q.preservation_reason IS NOT NULL OR q.error LIKE 'Bewust behouden:%')
          AND (COALESCE(q.action_priority, 0) >= 60 OR q.source_confidence = 'low') THEN 'source-review'
        WHEN q.run_state = 'failed' AND (q.preservation_reason IS NOT NULL OR q.error LIKE 'Bewust behouden:%')
          AND q.preservation_reason = 'dynamic-hdr-protected' THEN 'preserved'
        WHEN q.run_state = 'failed' AND (q.preservation_reason IS NOT NULL OR q.error LIKE 'Bewust behouden:%')
          AND (
            COALESCE(q.action_priority, 0) >= 40 OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%hdtv%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%webrip%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%dvd%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%onbekend%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%unknown%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%lossy%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%re-encode%' OR
            LOWER(COALESCE(q.source_tier, '')) LIKE '%reencode%'
          ) THEN 'source-review'
        WHEN q.run_state = 'failed' AND (q.preservation_reason IS NOT NULL OR q.error LIKE 'Bewust behouden:%') THEN 'preserved'
        WHEN q.run_state = 'failed' THEN 'qc-failed'
        WHEN q.run_state = 'completed' AND (q.comparison_failures > 0 OR (q.validation_present > 0 AND q.validation_passed = 0)) THEN 'qc-failed'
        WHEN q.run_state = 'completed' AND q.comparison_count > 0 AND q.validation_present > 0 AND q.validation_passed = 1 THEN 'verified'
        WHEN q.run_state = 'completed' THEN 'qc-pending'
        WHEN q.report_item_id IS NULL THEN 'assessment-pending'
        WHEN TRIM(COALESCE(q.probe_error, '')) <> '' THEN 'exception'
        WHEN LOWER(q.codec) = 'unknown' THEN 'exception'
        WHEN COALESCE(q.action_priority, 0) >= 60 OR q.source_confidence = 'low' THEN 'source-review'
        WHEN LOWER(q.codec) = 'av1' THEN 'av1-existing'
        WHEN COALESCE(q.action_priority, 0) >= 50 THEN 'source-review'
        WHEN q.source_confidence IN ('high', 'medium') THEN 'ready-to-encode'
        ELSE 'source-review'
      END AS workflow_state
    FROM (${workflowSql}) q
  `;
  const workflowProjectionSql = workflowProjectionSqlFor(workflowSql);
  const requestedMediaWorkflowProjectionSql = workflowProjectionSqlFor(requestedMediaWorkflowSql);
  const workflowStatement = database.prepare(`
    SELECT * FROM (${workflowProjectionSql}) WHERE physical_rank = 1
  `);
  const pathWorkflowStatement = database.prepare(`
    SELECT * FROM (${workflowProjectionSqlFor(requestedPathWorkflowSql)}) WHERE physical_rank = 1
  `);
  const libraryFilterProjectionSql = workflowProjectionSql.replace("SELECT q.*,", `SELECT
    q.path, q.media_id, q.assessment_media_id, q.assessment_playback_status, q.run_media_id,
    q.assessment_stale, q.report_item_id, q.hdr_type, q.assessment_decision_code, q.run_state,
    q.assessment_source_reason_code, q.preservation_reason, q.policy_version, q.error,
    q.action_priority, q.source_confidence, q.source_tier, q.recommendation, q.probe_error,
    q.comparison_failures, q.validation_present, q.validation_passed, q.comparison_count,
    q.codec,`);
  const libraryFilterEvidenceStatement = database.prepare(`
    SELECT path, media_id, assessment_media_id, assessment_playback_status, run_media_id,
      assessment_stale, report_item_id, hdr_type, assessment_decision_code, run_state,
      assessment_source_reason_code, preservation_reason, policy_version, error,
      action_priority, source_confidence, source_tier, recommendation, probe_error,
      comparison_failures, validation_present, validation_passed, comparison_count,
      codec, physical_rank, workflow_state
    FROM (${libraryFilterProjectionSql}) WHERE physical_rank = 1
  `);
  const latestCompletedScanStatement = database.prepare(`
    SELECT generated_at AS generatedAt
    FROM quality_scan_runs
    WHERE completed_at IS NOT NULL
    ORDER BY generated_at DESC, imported_at DESC
    LIMIT 1
  `);

  function listWorkflow(): QualityControlItem[] {
    if (workflowCache) return workflowCache.items;
    const items = (workflowStatement.all() as WorkflowRow[]).map(mapWorkflowRow);
    workflowCache = { items };
    return items;
  }

  function getLibraryFilterEvidence() {
    // Reuse the exact generation-aware workflow projection. Old assessment HDR
    // labels must never classify a replacement file as currently HDR or SDR.
    type LibraryFilterRow = Pick<WorkflowRow,
      "path" | "media_id" | "assessment_media_id" | "assessment_playback_status" | "run_media_id"
      | "assessment_stale" | "report_item_id" | "hdr_type" | "assessment_decision_code" | "run_state"
      | "assessment_source_reason_code" | "preservation_reason" | "policy_version" | "error"
      | "action_priority" | "source_confidence" | "source_tier" | "recommendation" | "probe_error"
      | "comparison_failures" | "validation_present" | "validation_passed" | "comparison_count" | "codec"
    > & { physical_rank: number; workflow_state: QualityWorkflowState };
    return (libraryFilterEvidenceStatement.all() as LibraryFilterRow[]).filter(row => row.media_id !== null).map(row => {
      const workflowState = deriveWorkflowState(row);
      return {
        path: row.path,
        mediaId: row.media_id,
        playbackMediaId: row.assessment_stale === 1 || row.report_item_id === null ? null : row.assessment_media_id,
        sourceDecisionMediaId: row.assessment_stale === 1
          ? null
          : row.run_state !== null
            ? row.run_media_id
            : row.report_item_id !== null ? row.assessment_media_id : null,
        hdrType: row.assessment_stale === 1 ? "unknown" : row.hdr_type,
        workflowState,
        playbackStatus: row.assessment_stale === 1 || (row.report_item_id === null && row.run_state === null)
          ? "unknown" : row.assessment_playback_status ?? "not-assessed",
        sourceDecision: row.assessment_stale === 1 || (row.report_item_id === null && row.run_state === null)
          ? "unknown" : decisionForWorkspace(row, workflowState),
      };
    });
  }

  function getItemsByReportItemIds(reportItemIds: string[]): QualityControlItem[] {
    const uniqueIds = Array.from(new Set(reportItemIds)).slice(0, 250);
    if (uniqueIds.length === 0) return [];
    const placeholders = uniqueIds.map(() => "?").join(",");
    const rows = database.prepare(`
      SELECT * FROM (${workflowProjectionSql})
      WHERE report_item_id IN (${placeholders}) AND physical_rank = 1
    `).all(...uniqueIds) as WorkflowRow[];
    const byReportId = new Map(rows.map((row) => [row.report_item_id, mapWorkflowRow(row)]));
    return uniqueIds.flatMap((id) => {
      const item = byReportId.get(id);
      return item ? [item] : [];
    });
  }

  /**
   * Read the latest quality/processing state for a bounded set of durable media
   * identities. This is intentionally narrower than rebuilding the full
   * workspace and is used by the recent-import read model.
   */
  function getItemsByMediaIds(mediaIds: number[]): QualityControlItem[] {
    const uniqueIds = Array.from(new Set(mediaIds.filter((id) => Number.isInteger(id)))).slice(0, 50);
    if (uniqueIds.length === 0) return [];
    const rows = database.prepare(`
      SELECT current.*, CASE WHEN current.assessment_stale = 0 THEN (
        SELECT COALESCE(scan.generated_at, qa.created_at) FROM quality_assessments qa
        INNER JOIN quality_scan_runs scan ON scan.id = qa.scan_run_id
        WHERE qa.scan_run_id = (SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL ORDER BY generated_at DESC, imported_at DESC LIMIT 1)
          AND qa.report_item_id = current.report_item_id AND qa.path = current.path COLLATE NOCASE
        LIMIT 1
      ) ELSE NULL END AS assessment_recorded_at
      FROM (${requestedMediaWorkflowProjectionSql}) current
      WHERE physical_rank = 1
    `).all(JSON.stringify(uniqueIds)) as Array<WorkflowRow & { assessment_recorded_at: string | null }>;
    return rows.map(row => ({ ...mapWorkflowRow(row), assessmentRecordedAt: row.assessment_recorded_at }));
  }

  /**
   * Project current-generation dossier evidence for a bounded set of visible
   * dashboard identities. Unlike the physical-path workflow projection, this
   * query joins assessments and runs to their exact media owner so aliases
   * cannot inherit another media instance's decision or playback evidence.
   */
  function getLibraryQualityEvidence(mediaIds: number[]): QualityLibraryEvidenceRow[] {
    const uniqueIds = Array.from(new Set(mediaIds.filter(Number.isInteger)));
    if (uniqueIds.length > 250) throw new RangeError("Library quality evidence requests are limited to 250 media IDs");
    if (uniqueIds.length === 0) return [];
    const rows = database.prepare(`
      WITH requested AS (
        SELECT CAST(value AS INTEGER) AS media_id FROM json_each(?)
      ), latest_scan AS (
        SELECT id FROM quality_scan_runs WHERE completed_at IS NOT NULL
        ORDER BY generated_at DESC, imported_at DESC LIMIT 1
      ), assessment_candidates AS (
        SELECT qa.*, COUNT(*) OVER (PARTITION BY qa.media_id) AS owner_assessment_count,
          ROW_NUMBER() OVER (PARTITION BY qa.media_id ORDER BY qa.created_at DESC, qa.id DESC) AS owner_assessment_rank
        FROM requested req
        INNER JOIN media_items m ON m.id = req.media_id
        INNER JOIN latest_scan ls
        INNER JOIN quality_assessments qa INDEXED BY idx_quality_assessments_scan_path
          ON qa.scan_run_id = ls.id AND qa.media_id = m.id AND qa.path = m.path COLLATE NOCASE
      ), run_candidates AS (
        SELECT tr.*, ROW_NUMBER() OVER (PARTITION BY tr.media_id ORDER BY tr.created_at DESC, tr.updated_at DESC, tr.external_run_id DESC) AS owner_run_rank
        FROM requested req
        INNER JOIN media_items m ON m.id = req.media_id
        INNER JOIN transcode_runs tr INDEXED BY idx_transcode_runs_source_recency
          ON tr.media_id = m.id AND tr.source_path = m.path COLLATE NOCASE
        WHERE NOT EXISTS (
          SELECT 1 FROM transcode_runs newer
          WHERE newer.media_id = tr.media_id AND newer.source_path = tr.source_path COLLATE NOCASE
            AND (newer.created_at > tr.created_at
              OR (newer.created_at = tr.created_at AND newer.updated_at > tr.updated_at)
              OR (newer.created_at = tr.created_at AND newer.updated_at = tr.updated_at AND newer.external_run_id > tr.external_run_id))
        )
      ), comparison_stats AS (
        SELECT qc.external_run_id, COUNT(*) AS comparison_count,
          SUM(CASE WHEN qc.passed = 0 THEN 1 ELSE 0 END) AS comparison_failures
        FROM quality_comparisons qc
        INNER JOIN run_candidates run ON run.external_run_id = qc.external_run_id AND run.owner_run_rank = 1
        GROUP BY qc.external_run_id
      )
      SELECT m.id AS media_id, m.path AS current_path, m.size_bytes AS current_size_bytes, m.last_imported_at AS current_imported_at,
        (SELECT MAX(alias.last_imported_at) FROM media_items alias WHERE alias.path = m.path COLLATE NOCASE) AS path_latest_imported_at,
        qa.id AS assessment_id, qa.report_item_id, qa.codec AS assessment_codec, qa.resolution AS assessment_resolution,
        qa.hdr_type AS assessment_hdr_type, qa.source_tier AS assessment_source_tier,
        qa.source_confidence AS assessment_source_confidence, qa.source_size_bytes AS assessment_source_size_bytes,
        qa.source_imported_at AS assessment_source_imported_at, qa.created_at AS assessment_created_at,
        qa.deep_analyzed, qa.probe_error,
        qa.decision_code, qa.source_reason_code, qa.recommendation, qa.reasons, qa.playback_status,
        qa.owner_assessment_count,
        run.external_run_id, run.state AS run_state, run.source_size_bytes AS run_source_size_bytes,
        run.output_path AS run_output_path, run.output_generation_key,
        run.output_size_bytes AS run_output_size_bytes, run.source_imported_at AS run_source_imported_at,
        run.created_at AS run_created_at, run.completed_at AS run_completed_at, run.terminal_outcome,
        COALESCE(stats.comparison_count, 0) AS comparison_count,
        COALESCE(stats.comparison_failures, 0) AS comparison_failures,
        CASE WHEN validation.external_run_id IS NULL THEN 0
          WHEN validation.hdr_metadata_passed = 1 AND validation.audio_passed = 1
            AND validation.subtitles_passed = 1 AND validation.container_passed = 1 THEN 1 ELSE -1 END AS stream_validation_status
      FROM requested req
      INNER JOIN media_items m ON m.id = req.media_id
      LEFT JOIN assessment_candidates qa ON qa.media_id = m.id AND qa.owner_assessment_rank = 1
      LEFT JOIN run_candidates run ON run.media_id = m.id AND run.owner_run_rank = 1
      LEFT JOIN comparison_stats stats ON stats.external_run_id = run.external_run_id
      LEFT JOIN stream_validations validation ON validation.external_run_id = run.external_run_id
      ORDER BY m.id
    `).all(JSON.stringify(uniqueIds)) as Array<{
      media_id: number;
      current_path: string;
      current_size_bytes: number | null;
      current_imported_at: string | null;
      path_latest_imported_at: string | null;
      assessment_id: number | null;
      report_item_id: string | null;
      assessment_codec: string | null;
      assessment_resolution: string | null;
      assessment_hdr_type: string | null;
      assessment_source_tier: string | null;
      assessment_source_confidence: string | null;
      assessment_source_size_bytes: number | null;
      assessment_source_imported_at: string | null;
      assessment_created_at: string | null;
      deep_analyzed: number | null;
      probe_error: string | null;
      decision_code: MediaDecisionCode | null;
      source_reason_code: string | null;
      recommendation: string | null;
      reasons: string | null;
      playback_status: QualityLibraryEvidence["playbackStatus"];
      owner_assessment_count: number | null;
      external_run_id: string | null;
      run_state: string | null;
      run_source_size_bytes: number | null;
      run_output_path: string | null;
      output_generation_key: string | null;
      run_output_size_bytes: number | null;
      run_source_imported_at: string | null;
      run_created_at: string | null;
      run_completed_at: string | null;
      terminal_outcome: string | null;
      comparison_count: number;
      comparison_failures: number;
      stream_validation_status: number;
    }>;

    const decisionLabels: Record<MediaDecisionCode, string> = {
      "replace-source": "Bron vervangen verplicht",
      "source-upgrade-optional": "Bronupgrade aanbevolen",
      "ready-for-av1": "Klaar voor automatische Tdarr-analyse",
      processing: "Tdarr analyseert",
      retained: "Optimaal behouden",
      "av1-verified": "AV1 geverifieerd",
      "verification-pending": "Wacht op QC",
      "manual-review": "Handmatig controleren",
      "av1-present": "AV1 aanwezig",
    };
    const timestamp = (value: string | null) => value === null ? null : Date.parse(value);

    return rows.map((row) => {
      const currentImportedAt = timestamp(row.current_imported_at);
      const pathLatestImportedAt = timestamp(row.path_latest_imported_at);
      const assessmentImportedAt = timestamp(row.assessment_source_imported_at);
      const assessmentCreatedAt = timestamp(row.assessment_created_at);
      const sizeMatches = row.assessment_source_size_bytes != null && row.assessment_source_size_bytes > 0
        && row.current_size_bytes != null && row.current_size_bytes > 0
        && row.assessment_source_size_bytes === row.current_size_bytes;
      const importedAtMatches = currentImportedAt !== null && Number.isFinite(currentImportedAt)
        && assessmentImportedAt !== null && Number.isFinite(assessmentImportedAt)
        && row.assessment_source_imported_at === row.current_imported_at;
      const knownSizeConflict = row.assessment_source_size_bytes != null && row.assessment_source_size_bytes > 0
        && row.current_size_bytes != null && row.current_size_bytes > 0 && !sizeMatches;
      const knownImportConflict = assessmentImportedAt !== null && Number.isFinite(assessmentImportedAt)
        && row.assessment_source_imported_at !== row.current_imported_at;
      const assessmentCurrent = row.assessment_id != null && row.owner_assessment_count === 1
        && !knownSizeConflict && !knownImportConflict && sizeMatches && importedAtMatches
        && assessmentCreatedAt !== null && Number.isFinite(assessmentCreatedAt)
        && currentImportedAt !== null && Number.isFinite(currentImportedAt)
        && pathLatestImportedAt !== null && Number.isFinite(pathLatestImportedAt)
        && currentImportedAt <= assessmentCreatedAt && pathLatestImportedAt <= assessmentCreatedAt;
      const runCreatedAt = timestamp(row.run_created_at);
      const runImportedAt = timestamp(row.run_source_imported_at);
      const runImportedAtMatches = currentImportedAt !== null && Number.isFinite(currentImportedAt)
        && runImportedAt !== null && Number.isFinite(runImportedAt)
        && row.run_source_imported_at === row.current_imported_at;
      const runGenerationTimeValid = currentImportedAt !== null && Number.isFinite(currentImportedAt)
        && pathLatestImportedAt !== null && Number.isFinite(pathLatestImportedAt)
        && runCreatedAt !== null && Number.isFinite(runCreatedAt)
        && currentImportedAt <= runCreatedAt && pathLatestImportedAt <= runCreatedAt;
      const runCurrent = row.external_run_id !== null && runGenerationTimeValid && runImportedAtMatches && (
        row.run_state === "completed"
          ? row.run_output_size_bytes != null && row.run_output_size_bytes > 0
            && row.current_size_bytes != null && row.current_size_bytes > 0
            && row.run_output_size_bytes === row.current_size_bytes
            && row.run_output_path !== null && row.run_output_path.toLocaleLowerCase() === row.current_path.toLocaleLowerCase()
            && row.output_generation_key !== null && row.output_generation_key.trim() !== ""
          : row.run_source_size_bytes != null && row.run_source_size_bytes > 0
            && row.current_size_bytes != null && row.current_size_bytes > 0
            && row.run_source_size_bytes === row.current_size_bytes
      );
      const qualityEvidence: QualityLibraryEvidence = assessmentCurrent ? {
        reportItemId: row.report_item_id,
        source: {
          codec: row.assessment_codec,
          hdr: row.assessment_hdr_type && row.assessment_hdr_type.toLocaleLowerCase() !== "unknown"
            ? row.assessment_hdr_type
            : row.playback_status === "dolby-vision-only" ? "Dolby Vision" : null,
          resolution: row.assessment_resolution && row.assessment_resolution.toLocaleLowerCase() !== "unknown" ? row.assessment_resolution : null,
          tier: row.assessment_source_tier && row.assessment_source_tier.toLocaleLowerCase() !== "unknown" ? row.assessment_source_tier : null,
          confidence: row.assessment_source_confidence,
          sizeBytes: row.assessment_source_size_bytes,
          importedAt: row.assessment_source_imported_at,
        },
        decision: {
          label: row.decision_code ? decisionLabels[row.decision_code] ?? null : null,
          reason: row.recommendation || row.reasons || null,
          evidenceLevel: row.source_reason_code === "playback-dolby-vision-only"
            || row.source_reason_code === "playback-hdr10-fallback-unconfirmed" ? "profiel"
            : row.source_reason_code?.startsWith("source-risk-") || row.source_reason_code === "av1-samples-suspect" ? "heuristisch"
              : row.source_reason_code === "source-replacement-signal" || row.source_reason_code === "no-source-alarm" || row.source_reason_code === "conversion-verified" ? "gemeten"
                : "onbekend",
        },
        playbackStatus: row.playback_status,
        attempt: runCurrent ? {
          id: row.external_run_id!,
          current: true,
          state: row.run_state ?? "unknown",
          terminalOutcome: row.terminal_outcome,
          completedAt: row.run_completed_at,
          comparisonCount: row.comparison_count,
          comparisonFailures: row.comparison_failures,
          streamValidationPassed: row.stream_validation_status === 0 ? null : row.stream_validation_status === 1,
        } : null,
      } : {
        reportItemId: null,
        source: { codec: null, hdr: null, resolution: null, tier: null, confidence: null, sizeBytes: null, importedAt: null },
        decision: { label: null, reason: null, evidenceLevel: "onbekend" },
        playbackStatus: null,
        attempt: runCurrent ? {
          id: row.external_run_id!,
          current: true,
          state: row.run_state ?? "unknown",
          terminalOutcome: row.terminal_outcome,
          completedAt: row.run_completed_at,
          comparisonCount: row.comparison_count,
          comparisonFailures: row.comparison_failures,
          streamValidationPassed: row.stream_validation_status === 0 ? null : row.stream_validation_status === 1,
        } : null,
      };
      return { mediaId: row.media_id, qualityEvidence };
    });
  }

  const sourceAutopilotLinksStatement = database.prepare(`
    WITH requested AS (
      SELECT CAST(value AS TEXT) AS report_item_id FROM json_each(?)
    ), latest_scan AS (
      SELECT id FROM quality_scan_runs
      WHERE completed_at IS NOT NULL
      ORDER BY generated_at DESC, imported_at DESC
      LIMIT 1
    ), candidate_assessments AS (
      SELECT qa.*
      FROM quality_assessments qa
      INNER JOIN latest_scan ls ON ls.id = qa.scan_run_id
      INNER JOIN requested r ON r.report_item_id = qa.report_item_id
    ), ranked_media AS (
      SELECT m.*,
        ROW_NUMBER() OVER (PARTITION BY LOWER(m.path) ORDER BY m.updated_at DESC, m.id DESC) AS physical_rank
      FROM media_items m
      WHERE EXISTS (
        SELECT 1 FROM candidate_assessments qa WHERE qa.path = m.path COLLATE NOCASE
      )
    )
    SELECT qa.report_item_id, m.id AS media_id,
      CASE
        WHEN qa.source_size_bytes > 0 AND m.size_bytes > 0 AND qa.source_size_bytes <> m.size_bytes
          OR (qa.source_imported_at IS NOT NULL
            AND (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) IS NOT NULL
            AND qa.source_imported_at <> (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE))
          OR (qa.source_fingerprint IS NOT NULL
            AND (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) IS NOT NULL
            AND (SELECT MAX(mg.last_imported_at) FROM media_items mg WHERE mg.path = m.path COLLATE NOCASE) > qa.created_at)
          THEN 'assessment-pending'
        WHEN (
          SELECT tr.state FROM transcode_runs tr
          WHERE tr.source_path = m.path COLLATE NOCASE
          ORDER BY tr.created_at DESC, tr.updated_at DESC, tr.external_run_id DESC
          LIMIT 1
        ) IN ('queued', 'processing') THEN 'processing'
        ELSE 'source-review'
      END AS workflow_state
    FROM candidate_assessments qa
    INNER JOIN ranked_media m ON m.path = qa.path COLLATE NOCASE AND m.physical_rank = 1
  `);

  /**
   * Narrow projection for source autopilot.  It avoids evaluating the full
   * quality workspace for thousands of report ids on the HTTP/event-loop path.
   */
  function getSourceAutopilotLinks(reportItemIds: string[]): SourceAutopilotLink[] {
    const uniqueIds = Array.from(new Set(reportItemIds));
    if (uniqueIds.length === 0) return [];
    const rows = sourceAutopilotLinksStatement.all(JSON.stringify(uniqueIds)) as Array<{
      report_item_id: string;
      media_id: number;
      workflow_state: SourceAutopilotLink["workflowState"];
    }>;
    return rows.map((row) => ({
      reportItemId: row.report_item_id,
      mediaId: row.media_id,
      workflowState: row.workflow_state,
    }));
  }

  const latestEvidenceGeneratedAt = () =>
    (latestCompletedScanStatement.get() as { generatedAt: string } | undefined)?.generatedAt ?? null;

  /** The full projection, and with `withEntries` also one entry per physical path. */
  function buildWorkspace(withEntries: boolean): { snapshot: QualityControlWorkspaceSnapshot; entries: WorkspaceEntry[] } {
    const entries: WorkspaceEntry[] = [];
    // Only rows that can be listed keep their full row.
    const listable = new Map<string, WorkflowRow>();
    for (const row of workflowStatement.iterate() as IterableIterator<WorkflowRow>) {
      const entry = workspaceEntry(row);
      entries.push(entry);
      if (REVIEW_STATES.has(entry.state) || entry.state === "ready-to-encode" || entry.runId !== null) listable.set(entry.key, row);
    }
    const snapshot = assembleWorkspace(entries, (keys) => new Map(keys.flatMap((key) => {
      const row = listable.get(key);
      return row ? [[key, row] as const] : [];
    })), latestEvidenceGeneratedAt());
    workspaceCache = snapshot;
    return { snapshot, entries: withEntries ? entries : [] };
  }

  function getWorkspace(): QualityControlWorkspaceSnapshot {
    if (workspaceCache) return workspaceCache;
    return buildWorkspace(false).snapshot;
  }

  /** The full projection plus its per-path entries, for a projection kept per path. */
  function getWorkspaceProjection(): { snapshot: QualityControlWorkspaceSnapshot; entries: WorkspaceEntry[] } {
    return buildWorkspace(true);
  }

  /** The workspace rows of the given path keys, at most one per key; a key without a row is absent. */
  function getWorkspaceRows(keys: string[]): Map<string, WorkflowRow> {
    const rows = new Map<string, WorkflowRow>();
    if (keys.length === 0) return rows;
    for (const row of pathWorkflowStatement.all(JSON.stringify(keys)) as WorkflowRow[]) rows.set(workspacePathKey(row.path), row);
    return rows;
  }

  /** The current entries of the given path keys; a key that no longer has a row is absent. */
  function getWorkspaceEntries(keys: string[]): WorkspaceEntry[] {
    return [...getWorkspaceRows(keys).values()].map(workspaceEntry);
  }

  /** The snapshot from entries kept per path, with the listed rows read now. */
  function assembleWorkspaceFromEntries(entries: Iterable<WorkspaceEntry>, now = Date.now()): QualityControlWorkspaceSnapshot {
    return assembleWorkspace(entries, getWorkspaceRows, latestEvidenceGeneratedAt(), now);
  }

  /** The snapshot from an index kept per path, with the listed rows read now. */
  function assembleWorkspaceFromIndexNow(index: WorkspaceIndex, now = Date.now()): QualityControlWorkspaceSnapshot {
    return assembleWorkspaceFromIndex(index, getWorkspaceRows, latestEvidenceGeneratedAt(), now);
  }

  // Eligibility addresses a specific Arr record. Ranking every physical path
  // first prevents SQLite from pushing the ID filter into the media lookup.
  const conversionEligibilityStatement = database.prepare(`
    SELECT * FROM (${workflowSql}) WHERE media_id = ? LIMIT 1
  `);
  // Preserve exact Arr-id eligibility, including valid shared-path aliases,
  // while querying only the requested source instead of the entire library.
  const qualityRetryEligibilityStatement = database.prepare(`
    SELECT * FROM (${workflowSqlFor(requestedMediaWorkflowCtesFor(false), "candidate_media", {
      boundedComparisons: true, includeOrphans: false,
    })}) LIMIT 1
  `);

  function getConversionEligibility(mediaId: number): {
    eligible: boolean;
    reason: string;
    state: QualityWorkflowState | "not-tracked";
  } {
    const row = conversionEligibilityStatement.get(mediaId) as WorkflowRow | undefined;
    const state = row ? deriveWorkflowState(row) : "not-tracked";
    if (state === "ready-to-encode") {
      return { eligible: true, reason: "Source assessment passed; ready for controlled AV1 processing.", state };
    }
    const reasonByState: Record<Exclude<typeof state, "ready-to-encode">, string> = {
      "assessment-pending": "Source assessment is required before conversion.",
      "source-review": "Source evidence requires review before conversion.",
      processing: "This file is already being processed.",
      "av1-existing": "This is an existing AV1 file without a new dashboard-managed encode awaiting verification.",
      "qc-pending": "This file is awaiting post-encode quality verification.",
      verified: "This file already has complete verification evidence.",
      preserved: "The adaptive quality and savings gate deliberately retained the original; another conversion would be larger or lower quality.",
      "qc-failed": "Quality control failed; review the evidence before retrying.",
      exception: "This file has an unresolved workflow exception.",
      "not-tracked": "This file is not tracked by the quality-control workspace.",
    };
    return { eligible: false, reason: reasonByState[state], state };
  }

  function getQualityRetryEligibility(mediaId: number): boolean {
    const row = qualityRetryEligibilityStatement.get(JSON.stringify([mediaId])) as WorkflowRow | undefined;
    return Boolean(row && row.assessment_stale === 0 && row.run_state === "failed"
      && !isPreservedRun(row) && assessmentWorkflowState(row) === "ready-to-encode");
  }

  const activeOperatorReassessmentConflict = database.prepare(`
    SELECT 1 FROM media_items m JOIN transcode_runs tr ON tr.source_path = m.path COLLATE NOCASE
    WHERE m.id = ? AND tr.state IN ('queued', 'processing')
      AND (tr.source_imported_at IS NULL OR tr.source_imported_at = m.last_imported_at)
      AND (tr.source_size_bytes IS NULL OR tr.source_size_bytes = m.size_bytes)
    LIMIT 1
  `);

  // Bounded to the requested Arr record, shared-path aliases included (like quality-retry eligibility): the
  // encoder-pass planner asks this for every pending pass on each tick, and the whole-library projection cost ~70 ms
  // per call. Not canonical-only: a pass may belong to an alias id that is not the highest id for its path.
  function getOperatorReassessmentEligibility(mediaId: number, externalRunId: string): boolean {
    const row = qualityRetryEligibilityStatement.get(JSON.stringify([mediaId])) as WorkflowRow | undefined;
    return Boolean(row && row.external_run_id === externalRunId && row.assessment_stale === 0
      && row.run_state === "failed" && isPreservedRun(row) && assessmentWorkflowState(row) === "ready-to-encode"
      // Equal timestamps are not ordered evidence: a lexical run-id tie must
      // never hide a competing active job for the current source generation.
      && !activeOperatorReassessmentConflict.get(mediaId));
  }

  // Shared-path aliases included, like quality-retry eligibility, which offers these runs for a new attempt: a run
  // may belong to an Arr record that is not the highest id for its path. The other gates are unchanged.
  function getOperatorRecoveryEligibility(mediaId: number, externalRunId: string): boolean {
    const row = qualityRetryEligibilityStatement.get(JSON.stringify([mediaId])) as WorkflowRow | undefined;
    return Boolean(row && row.external_run_id === externalRunId && row.assessment_stale === 0
      && row.run_state === "failed" && !isPreservedRun(row) && assessmentWorkflowState(row) === "ready-to-encode"
      && !playbackBlocksEncoding(row) && !activeOperatorReassessmentConflict.get(mediaId));
  }

  // One SQL for the whole list and for the outcome of a single run: bounded to the run's own source path, the latest
  // run of that path and its current media are exactly the rows the full list derives for it.
  const processingOutcomesSql = (oneRun: boolean) => `
    WITH latest_runs AS (
      SELECT tr.* FROM transcode_runs tr
      WHERE ${oneRun ? "tr.source_path = (SELECT source_path FROM transcode_runs WHERE external_run_id = @externalRunId) COLLATE NOCASE AND " : ""}NOT EXISTS (
        SELECT 1 FROM transcode_runs newer
        WHERE newer.source_path = tr.source_path COLLATE NOCASE
          AND (
            newer.created_at > tr.created_at
            OR (newer.created_at = tr.created_at AND newer.updated_at > tr.updated_at)
            OR (
              newer.created_at = tr.created_at
              AND newer.updated_at = tr.updated_at
              AND newer.external_run_id > tr.external_run_id
            )
          )
      )
    ), current_media AS (
      SELECT m.id, m.path, m.size_bytes, m.last_imported_at,
        ROW_NUMBER() OVER (PARTITION BY LOWER(m.path) ORDER BY m.updated_at DESC, m.id DESC) AS media_rank
      FROM media_items m
      WHERE m.path COLLATE NOCASE IN (SELECT source_path FROM latest_runs)
    ), comparison_stats AS (
      SELECT external_run_id, COUNT(*) AS comparison_count,
        SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) AS comparison_failures,
        MAX(metric) AS comparison_metric, MAX(mean_score) AS comparison_score,
        MAX(evidence_scope) AS evidence_scope, MAX(sample_count) AS sample_count,
        MAX(sample_duration_seconds) AS sample_duration_seconds
      FROM quality_comparisons${oneRun ? " WHERE external_run_id = @externalRunId" : ""} GROUP BY external_run_id
    )
    SELECT lr.external_run_id, lr.source_path, lr.state, lr.error, lr.failure_code, lr.updated_at,
      lr.preservation_reason, lr.preservation_detail, lr.preservation_evidence_json,
      lr.source_codec, lr.output_codec, lr.pipeline_version, lr.policy_version,
      lr.output_generation_key, lr.terminal_outcome,
      COALESCE(cs.comparison_count, 0) AS comparison_count,
      COALESCE(cs.comparison_failures, 0) AS comparison_failures,
      cs.comparison_metric, cs.comparison_score, cs.evidence_scope, cs.sample_count, cs.sample_duration_seconds,
      CASE WHEN sv.external_run_id IS NULL THEN 0 ELSE 1 END AS validation_present,
      CASE WHEN sv.external_run_id IS NOT NULL
        AND sv.hdr_metadata_passed = 1 AND sv.audio_passed = 1
        AND sv.subtitles_passed = 1 AND sv.container_passed = 1 THEN 1 ELSE 0 END AS validation_passed
    FROM latest_runs lr
    LEFT JOIN comparison_stats cs ON cs.external_run_id = lr.external_run_id
    LEFT JOIN stream_validations sv ON sv.external_run_id = lr.external_run_id
    LEFT JOIN current_media cm ON cm.path = lr.source_path COLLATE NOCASE AND cm.media_rank = 1
    WHERE cm.id IS NULL
      OR (lr.state = 'completed' AND (
        cm.size_bytes IS NULL OR lr.output_size_bytes = cm.size_bytes OR lr.source_size_bytes = cm.size_bytes
        OR ((lr.output_size_bytes IS NULL AND lr.source_size_bytes IS NULL)
          AND (lr.source_imported_at IS NULL OR cm.last_imported_at IS NULL OR lr.source_imported_at = cm.last_imported_at))
      ))
      OR (lr.state <> 'completed' AND (lr.source_size_bytes IS NULL OR cm.size_bytes IS NULL OR lr.source_size_bytes = cm.size_bytes))
  `;
  const latestProcessingOutcomes = database.prepare(processingOutcomesSql(false));
  const runProcessingOutcome = database.prepare(`SELECT * FROM (${processingOutcomesSql(true)}) WHERE external_run_id = @externalRunId`);

  /** The outcome of one run, as listProcessingOutcomes() would list it; undefined when it lists no such run. */
  function getProcessingOutcome(externalRunId: string): QualityProcessingOutcome | undefined {
    return mapProcessingOutcomes(runProcessingOutcome.all({ externalRunId }))[0];
  }

  function listProcessingOutcomes(): QualityProcessingOutcome[] {
    return mapProcessingOutcomes(latestProcessingOutcomes.all());
  }

  function mapProcessingOutcomes(all: unknown[]): QualityProcessingOutcome[] {
    const rows = all as Array<{
      external_run_id: string;
      source_path: string;
      state: string;
      error: string | null;
      failure_code: string | null;
      preservation_reason: PreservationReasonCode | null;
      preservation_detail: string | null;
      preservation_evidence_json: string | null;
      source_codec: string | null;
      output_codec: string | null;
      pipeline_version: string | null;
      policy_version: string | null;
      output_generation_key: string | null;
      terminal_outcome: "active" | "completed" | "retained" | "failed" | null;
      updated_at: string;
      comparison_count: number;
      comparison_failures: number;
      comparison_metric: "vmaf" | "xpsnr" | null;
      comparison_score: number | null;
      evidence_scope: "sampled-aggregate" | "full-file" | null;
      sample_count: number | null;
      sample_duration_seconds: number | null;
      validation_present: number;
      validation_passed: number;
    }>;
    return rows.filter((row) => !isSupersededDynamicHdrProtection({
      run_state: row.state,
      error: row.error,
      preservation_reason: row.preservation_reason,
      policy_version: row.policy_version,
    })).map((row) => {
      let status: QualityProcessingOutcome["status"];
      if (row.state === "queued" || row.state === "processing") status = "processing";
      else if (row.state === "failed" && (row.preservation_reason !== null || row.error?.startsWith("Bewust behouden:"))) status = "preserved";
      else if (row.state === "failed") status = "failed";
      else if (row.comparison_failures > 0 || (row.validation_present > 0 && row.validation_passed === 0)) status = "failed";
      else if (row.comparison_count > 0 && row.validation_present > 0 && row.validation_passed === 1) status = "verified";
      else status = "verification-pending";
      return {
        sourcePath: row.source_path,
        status,
        externalRunId: row.external_run_id,
        updatedAt: row.updated_at,
        error: row.error,
        failureCode: row.failure_code,
        preservationReason: row.preservation_reason,
        preservationDetail: row.preservation_detail,
        preservationEvidence: parsePreservationEvidence(row.preservation_evidence_json),
        comparisonCount: row.comparison_count,
        comparisonFailures: row.comparison_failures,
        comparisonMetric: row.comparison_metric,
        comparisonScore: row.comparison_score,
        evidenceScope: row.evidence_scope,
        sampleCount: row.sample_count,
        sampleDurationSeconds: row.sample_duration_seconds,
        validationPresent: row.validation_present > 0,
        validationPassed: row.validation_present > 0 ? row.validation_passed === 1 : null,
        sourceCodec: row.source_codec,
        outputCodec: row.output_codec,
        pipelineVersion: row.pipeline_version,
        policyVersion: row.policy_version,
        outputGenerationKey: row.output_generation_key,
        terminalOutcome: row.terminal_outcome ?? (status === "verified" || status === "verification-pending" ? "completed" : status === "preserved" ? "retained" : status === "failed" ? "failed" : "active"),
      };
    });
  }

  const upsertRun = database.prepare(`
    INSERT INTO transcode_runs (
      external_run_id, media_id, source_path, output_path, state, encoder, cq, preset,
      source_size_bytes, output_size_bytes, started_at, completed_at, error,
      preservation_reason, preservation_detail, preservation_evidence_json, source_imported_at,
      failure_code, failure_stage, failure_detail, failure_retryable,
      source_codec, output_codec, pipeline_version, policy_version, output_generation_key,
      terminal_outcome, created_at, updated_at
    ) VALUES (
      @externalRunId,
      COALESCE(
        (SELECT id FROM media_items WHERE id = @mediaId),
        (SELECT id FROM media_items WHERE path = @sourcePath COLLATE NOCASE LIMIT 1)
      ),
      @sourcePath, @outputPath, @state, @encoder, @cq, @preset, @sourceSizeBytes,
      @outputSizeBytes, @startedAt, @completedAt, @error, @preservationReason,
      @preservationDetail, @preservationEvidenceJson,
      COALESCE(
        @sourceImportedAt,
        (SELECT MAX(last_imported_at) FROM media_items WHERE path = @sourcePath COLLATE NOCASE)
      ),
      @failureCode, @failureStage, @failureDetail, @failureRetryable,
      @sourceCodec, @outputCodec, @pipelineVersion, @policyVersion, @outputGenerationKey,
      @terminalOutcome, @now, @now
    )
    ON CONFLICT(external_run_id) DO UPDATE SET
      media_id = COALESCE(excluded.media_id, transcode_runs.media_id),
      source_path = excluded.source_path,
      output_path = COALESCE(excluded.output_path, transcode_runs.output_path),
      state = excluded.state,
      encoder = COALESCE(excluded.encoder, transcode_runs.encoder),
      cq = COALESCE(excluded.cq, transcode_runs.cq),
      preset = COALESCE(excluded.preset, transcode_runs.preset),
      source_size_bytes = COALESCE(excluded.source_size_bytes, transcode_runs.source_size_bytes),
      output_size_bytes = COALESCE(excluded.output_size_bytes, transcode_runs.output_size_bytes),
      started_at = COALESCE(excluded.started_at, transcode_runs.started_at),
      completed_at = COALESCE(excluded.completed_at, transcode_runs.completed_at),
      error = excluded.error,
      preservation_reason = COALESCE(excluded.preservation_reason, transcode_runs.preservation_reason),
      preservation_detail = COALESCE(excluded.preservation_detail, transcode_runs.preservation_detail),
      preservation_evidence_json = COALESCE(excluded.preservation_evidence_json, transcode_runs.preservation_evidence_json),
      source_imported_at = COALESCE(transcode_runs.source_imported_at, excluded.source_imported_at),
      failure_code = excluded.failure_code,
      failure_stage = excluded.failure_stage,
      failure_detail = excluded.failure_detail,
      failure_retryable = excluded.failure_retryable,
      source_codec = COALESCE(excluded.source_codec, transcode_runs.source_codec),
      output_codec = COALESCE(excluded.output_codec, transcode_runs.output_codec),
      pipeline_version = COALESCE(excluded.pipeline_version, transcode_runs.pipeline_version),
      policy_version = COALESCE(excluded.policy_version, transcode_runs.policy_version),
      output_generation_key = COALESCE(excluded.output_generation_key, transcode_runs.output_generation_key),
      terminal_outcome = excluded.terminal_outcome,
      updated_at = excluded.updated_at
    WHERE transcode_runs.media_id IS NOT COALESCE(excluded.media_id, transcode_runs.media_id)
      OR transcode_runs.source_path IS NOT excluded.source_path
      OR transcode_runs.output_path IS NOT COALESCE(excluded.output_path, transcode_runs.output_path)
      OR transcode_runs.state IS NOT excluded.state
      OR transcode_runs.encoder IS NOT COALESCE(excluded.encoder, transcode_runs.encoder)
      OR transcode_runs.cq IS NOT COALESCE(excluded.cq, transcode_runs.cq)
      OR transcode_runs.preset IS NOT COALESCE(excluded.preset, transcode_runs.preset)
      OR transcode_runs.source_size_bytes IS NOT COALESCE(excluded.source_size_bytes, transcode_runs.source_size_bytes)
      OR transcode_runs.output_size_bytes IS NOT COALESCE(excluded.output_size_bytes, transcode_runs.output_size_bytes)
      OR transcode_runs.started_at IS NOT COALESCE(excluded.started_at, transcode_runs.started_at)
      OR transcode_runs.completed_at IS NOT COALESCE(excluded.completed_at, transcode_runs.completed_at)
      OR transcode_runs.error IS NOT excluded.error
      OR transcode_runs.preservation_reason IS NOT COALESCE(excluded.preservation_reason, transcode_runs.preservation_reason)
      OR transcode_runs.preservation_detail IS NOT COALESCE(excluded.preservation_detail, transcode_runs.preservation_detail)
      OR transcode_runs.preservation_evidence_json IS NOT COALESCE(excluded.preservation_evidence_json, transcode_runs.preservation_evidence_json)
      OR transcode_runs.source_imported_at IS NOT COALESCE(transcode_runs.source_imported_at, excluded.source_imported_at)
      OR transcode_runs.failure_code IS NOT excluded.failure_code
      OR transcode_runs.failure_stage IS NOT excluded.failure_stage
      OR transcode_runs.failure_detail IS NOT excluded.failure_detail
      OR transcode_runs.failure_retryable IS NOT excluded.failure_retryable
      OR transcode_runs.source_codec IS NOT COALESCE(excluded.source_codec, transcode_runs.source_codec)
      OR transcode_runs.output_codec IS NOT COALESCE(excluded.output_codec, transcode_runs.output_codec)
      OR transcode_runs.pipeline_version IS NOT COALESCE(excluded.pipeline_version, transcode_runs.pipeline_version)
      OR transcode_runs.policy_version IS NOT COALESCE(excluded.policy_version, transcode_runs.policy_version)
      OR transcode_runs.output_generation_key IS NOT COALESCE(excluded.output_generation_key, transcode_runs.output_generation_key)
      OR transcode_runs.terminal_outcome IS NOT excluded.terminal_outcome
  `);
  const upsertComparison = database.prepare(`
    INSERT INTO quality_comparisons (
      external_run_id, metric, model, model_version, mean_score, percentile_1,
      percentile_5, threshold, passed, evidence_scope, sample_count,
      sample_duration_seconds, created_at
    ) VALUES (@externalRunId, @metric, @model, @modelVersion, @meanScore, @percentile1,
      @percentile5, @threshold, @passed, @evidenceScope, @sampleCount,
      @sampleDurationSeconds, @now)
    ON CONFLICT(external_run_id, metric, model, model_version) DO UPDATE SET
      mean_score = excluded.mean_score, percentile_1 = excluded.percentile_1,
      percentile_5 = excluded.percentile_5, threshold = excluded.threshold,
      passed = excluded.passed, evidence_scope = excluded.evidence_scope,
      sample_count = excluded.sample_count, sample_duration_seconds = excluded.sample_duration_seconds,
      created_at = excluded.created_at
    WHERE quality_comparisons.mean_score IS NOT excluded.mean_score
      OR quality_comparisons.percentile_1 IS NOT excluded.percentile_1
      OR quality_comparisons.percentile_5 IS NOT excluded.percentile_5
      OR quality_comparisons.threshold IS NOT excluded.threshold
      OR quality_comparisons.passed IS NOT excluded.passed
      OR quality_comparisons.evidence_scope IS NOT excluded.evidence_scope
      OR quality_comparisons.sample_count IS NOT excluded.sample_count
      OR quality_comparisons.sample_duration_seconds IS NOT excluded.sample_duration_seconds
  `);
  const upsertValidation = database.prepare(`
    INSERT INTO stream_validations (
      external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed,
      container_passed, details, created_at
    ) VALUES (@externalRunId, @hdrMetadataPassed, @audioPassed, @subtitlesPassed,
      @containerPassed, @details, @now)
    ON CONFLICT(external_run_id) DO UPDATE SET
      hdr_metadata_passed = excluded.hdr_metadata_passed,
      audio_passed = excluded.audio_passed,
      subtitles_passed = excluded.subtitles_passed,
      container_passed = excluded.container_passed,
      details = excluded.details, created_at = excluded.created_at
    WHERE stream_validations.hdr_metadata_passed IS NOT excluded.hdr_metadata_passed
      OR stream_validations.audio_passed IS NOT excluded.audio_passed
      OR stream_validations.subtitles_passed IS NOT excluded.subtitles_passed
      OR stream_validations.container_passed IS NOT excluded.container_passed
      OR stream_validations.details IS NOT excluded.details
  `);

  const recordTranscodeResultTransaction = database.transaction((input: TranscodeResultInput) => {
    const now = new Date().toISOString();
    const terminalOutcome: QualityProcessingOutcome["terminalOutcome"] =
      input.state === "completed"
        ? "completed"
        : input.state === "failed" && (input.preservationReason != null || input.error?.startsWith("Bewust behouden:") === true)
          ? "retained"
          : input.state === "failed"
            ? "failed"
            : "active";
    let changed = upsertRun.run({
      externalRunId: input.externalRunId,
      mediaId: input.mediaId ?? null,
      sourcePath: input.sourcePath,
      outputPath: input.outputPath ?? null,
      state: input.state,
      encoder: input.encoder ?? null,
      cq: input.cq ?? null,
      preset: input.preset ?? null,
      sourceSizeBytes: input.sourceSizeBytes ?? null,
      sourceImportedAt: input.sourceImportedAt ?? null,
      outputSizeBytes: input.outputSizeBytes ?? null,
      startedAt: input.startedAt ?? null,
      completedAt: input.completedAt ?? null,
      error: input.error ?? null,
      preservationReason: input.preservationReason ?? null,
      preservationDetail: input.preservationDetail ?? null,
      preservationEvidenceJson: input.preservationEvidence ? JSON.stringify(input.preservationEvidence) : null,
      failureCode: input.failureCode ?? null,
      failureStage: input.failureStage ?? null,
      failureDetail: input.failureDetail ?? null,
      failureRetryable: input.failureRetryable == null ? null : input.failureRetryable ? 1 : 0,
      sourceCodec: input.sourceCodec ?? null,
      outputCodec: input.outputCodec ?? null,
      pipelineVersion: input.pipelineVersion ?? null,
      policyVersion: input.policyVersion ?? null,
      outputGenerationKey: input.outputGenerationKey ?? null,
      terminalOutcome,
      now,
    }).changes > 0;
    for (const comparison of input.comparisons ?? []) {
      changed = upsertComparison.run({
        externalRunId: input.externalRunId,
        ...comparison,
        percentile1: comparison.percentile1 ?? null,
        percentile5: comparison.percentile5 ?? null,
        evidenceScope: comparison.evidenceScope ?? null,
        sampleCount: comparison.sampleCount ?? null,
        sampleDurationSeconds: comparison.sampleDurationSeconds ?? null,
        passed: comparison.passed ? 1 : 0,
        now,
      }).changes > 0 || changed;
    }
    if (input.validation) {
      changed = upsertValidation.run({
        externalRunId: input.externalRunId,
        hdrMetadataPassed: input.validation.hdrMetadataPassed ? 1 : 0,
        audioPassed: input.validation.audioPassed ? 1 : 0,
        subtitlesPassed: input.validation.subtitlesPassed ? 1 : 0,
        containerPassed: input.validation.containerPassed ? 1 : 0,
        details: input.validation.details ?? "",
        now,
      }).changes > 0 || changed;
    }
    return { externalRunId: input.externalRunId, changed };
  });
  const recordTranscodeResult = (input: TranscodeResultInput) => {
    const result = recordTranscodeResultTransaction(input);
    if (result.changed) invalidateWorkflowCache();
    return { externalRunId: result.externalRunId };
  };

  // Reporter runs that never got an end state, settled in the dashboard's own records only (never Tdarr or the media).
  // An open run a day old with a later run of the same file that reached an end state was abandoned by Tdarr (a pause,
  // restart or cancel): failed, not retryable. That later run stays the file's latest record (latest is by creation
  // time), so no file's status changes. A handoff run (one with a queue item) is never touched: the queue monitor owns
  // it, and a handoff closed through the reporter's proof keeps the reporter as its single terminal result.
  const STALE_RUN_MS = 24 * 60 * 60 * 1000;
  const settleSupersededRuns = database.prepare(`
    UPDATE transcode_runs AS tr
    SET state = 'failed', terminal_outcome = 'failed', error = 'Tdarr: ' || @detail,
      failure_code = 'tdarr-run-superseded', failure_stage = 'Tdarr', failure_detail = @detail, failure_retryable = 0,
      completed_at = COALESCE(tr.completed_at, @now), updated_at = @now
    WHERE tr.state IN ('queued', 'processing')
      AND tr.updated_at < @cutoff
      AND NOT EXISTS (SELECT 1 FROM tdarr_queue_items q WHERE q.external_run_id = tr.external_run_id)
      AND EXISTS (
        SELECT 1 FROM transcode_runs later
        WHERE later.source_path = tr.source_path COLLATE NOCASE
          AND later.created_at > tr.created_at
          AND later.state IN ('completed', 'failed')
      )
  `);
  // An open flow run with an output size is an approved output that waits for its replacement: minutes of copying. When
  // that report never comes (a full disk used to end the job without one), the file on disk tells what happened: still
  // the original, or the approved output. Any other size, or no file at that path, settles nothing.
  const UNCONFIRMED_REPLACEMENT_MS = 6 * 60 * 60 * 1000;
  const settleUnconfirmed = (currentSize: "source_size_bytes" | "output_size_bytes", changes: string) => database.prepare(`
    UPDATE transcode_runs AS tr
    SET ${changes}, updated_at = @now
    WHERE tr.state = 'processing'
      AND tr.updated_at < @cutoff
      AND tr.source_size_bytes > 0 AND tr.output_size_bytes > 0 AND tr.source_size_bytes <> tr.output_size_bytes
      AND NOT EXISTS (SELECT 1 FROM tdarr_queue_items q WHERE q.external_run_id = tr.external_run_id)
      AND EXISTS (SELECT 1 FROM media_items m WHERE m.path = tr.source_path AND m.size_bytes = tr.${currentSize})
  `);
  const settleKeptOriginals = settleUnconfirmed("source_size_bytes", `state = 'failed', terminal_outcome = 'failed',
      error = 'Vervangen van het origineel: ' || @detail, failure_code = 'replacement-failed', failure_stage = 'Vervangen van het origineel',
      failure_detail = @detail, failure_retryable = 1, completed_at = COALESCE(tr.completed_at, tr.updated_at)`);
  const settleReplacedOriginals = settleUnconfirmed("output_size_bytes",
    "state = 'completed', terminal_outcome = 'completed', completed_at = COALESCE(tr.completed_at, tr.updated_at)");
  const settleStaleRunsTransaction = database.transaction((at: number) => {
    const now = new Date(at).toISOString();
    const superseded = settleSupersededRuns.run({
      now, cutoff: new Date(at - STALE_RUN_MS).toISOString(),
      detail: "Tdarr beëindigde deze taak zonder eindresultaat; een latere run van hetzelfde bestand werd wel afgerond.",
    }).changes;
    const replacementCutoff = new Date(at - UNCONFIRMED_REPLACEMENT_MS).toISOString();
    const unconfirmed = settleReplacedOriginals.run({ now, cutoff: replacementCutoff }).changes + settleKeptOriginals.run({
      now, cutoff: replacementCutoff,
      detail: "De omzetting was goedgekeurd, maar het origineel staat er nog. Controleer of er genoeg vrije ruimte is.",
    }).changes;
    return { superseded, unconfirmed };
  });
  const settleStaleRuns = (at: number = Date.now()) => {
    const result = settleStaleRunsTransaction(at);
    if (result.superseded > 0 || result.unconfirmed > 0) invalidateWorkflowCache();
    return result;
  };

  const getTranscodeRunState = (externalRunId: string): TranscodeResultInput["state"] | null => {
    const row = database.prepare("SELECT state FROM transcode_runs WHERE external_run_id=?").get(externalRunId) as { state: TranscodeResultInput["state"] } | undefined;
    return row?.state ?? null;
  };

  // Prepared once: the recovery observer asks this for every queued recovery every 30 s, and compiling the
  // statement cost far more than running it.
  const verifiedCompletionRuns = database.prepare(`SELECT r.* FROM transcode_runs admitted
      JOIN transcode_runs r ON r.media_id = admitted.media_id
        AND r.source_path = admitted.source_path COLLATE NOCASE
        AND r.source_size_bytes = admitted.source_size_bytes
        AND r.source_imported_at = admitted.source_imported_at
      JOIN stream_validations v ON v.external_run_id = r.external_run_id
      WHERE admitted.external_run_id = ? AND admitted.media_id = ?
        AND admitted.source_path = ? COLLATE NOCASE AND admitted.source_size_bytes = ?
        AND admitted.source_imported_at IS NOT NULL
        AND r.external_run_id LIKE 'tdarr-flow:%' AND r.state = 'completed'
        AND r.output_codec = 'av1' AND r.output_generation_key IS NOT NULL
        AND r.output_path IS NOT NULL AND r.output_size_bytes > 0
        AND r.output_size_bytes < r.source_size_bytes
        AND julianday(r.completed_at) >= julianday(?)
        AND v.hdr_metadata_passed = 1 AND v.audio_passed = 1 AND v.subtitles_passed = 1 AND v.container_passed = 1
        AND EXISTS (SELECT 1 FROM quality_comparisons qc WHERE qc.external_run_id = r.external_run_id
          AND qc.passed = 1 AND qc.evidence_scope = 'sampled-aggregate' AND qc.sample_count = 5
          AND ((qc.metric = 'vmaf' AND qc.threshold >= 95 AND qc.mean_score >= qc.threshold)
            OR (qc.metric = 'xpsnr' AND qc.threshold >= 41 AND qc.mean_score >= qc.threshold)))
        AND NOT EXISTS (SELECT 1 FROM quality_comparisons qc WHERE qc.external_run_id = r.external_run_id AND qc.passed = 0)
      LIMIT 2`);
  const verifiedCompletionMedia = database.prepare("SELECT id,path,size_bytes,codec_normalized,updated_at,last_imported_at FROM media_items WHERE path = ? COLLATE NOCASE");
  function getVerifiedQueueCompletion(input: { externalRunId: string; mediaId: number | null; sourcePath: string; sourceSizeBytes: number | null; submittedAt: string }): { reporterRunId: string; route: "import" | "same-path-sync"; completedAt: string } | null {
    if (input.mediaId == null || input.sourceSizeBytes == null || input.sourceSizeBytes <= 0) return null;
    // Bind through the admitted run's original import identity, never the latest
    // path-only result. Container replacement can legitimately remove that path.
    const rows = verifiedCompletionRuns.all(input.externalRunId, input.mediaId, input.sourcePath, input.sourceSizeBytes, input.submittedAt) as Array<{
        external_run_id: string; output_path: string; output_size_bytes: number; source_imported_at: string;
        completed_at: string; output_generation_key: string; encoder: string | null; cq: number | null; preset: string | null;
      }>;
    if (rows.length !== 1) return null;
    const row = rows[0]!;
    const outputPath = options.mapAssessmentPath?.(row.output_path) ?? row.output_path;
    const media = verifiedCompletionMedia.all(outputPath) as Array<{ id: number; path: string; size_bytes: number; codec_normalized: string | null; updated_at: string | null; last_imported_at: string | null }>;
    if (media.length !== 1 || media[0]!.id !== input.mediaId || media[0]!.size_bytes !== row.output_size_bytes) return null;
    const current = media[0]!;
    const completedAt = Date.parse(row.completed_at);
    if (!Number.isFinite(completedAt)) return null;
    const importedAt = current.last_imported_at == null ? Number.NaN : Date.parse(current.last_imported_at);
    if (Number.isFinite(importedAt) && importedAt >= completedAt) return { reporterRunId: row.external_run_id, route: "import", completedAt: row.completed_at };
    // In-place replacement: Sonarr/Radarr keep the original dateAdded for the
    // same file record, so no later import time can exist. Accept only the exact
    // same path, the unchanged admitted import identity, AV1 in the library and a
    // library change observed by our own sync after the reporter finished.
    const updatedAt = current.updated_at == null ? Number.NaN : Date.parse(current.updated_at);
    if (outputPath.toLowerCase() === input.sourcePath.toLowerCase()
      && current.last_imported_at != null && current.last_imported_at === row.source_imported_at
      && current.codec_normalized === "av1" && Number.isFinite(updatedAt) && updatedAt >= completedAt) {
      return { reporterRunId: row.external_run_id, route: "same-path-sync", completedAt: row.completed_at };
    }
    return null;
  }

  const backfillPreservation = database.prepare(`
    UPDATE transcode_runs
    SET preservation_reason = @preservationReason,
      preservation_detail = @preservationDetail,
      preservation_evidence_json = @preservationEvidenceJson,
      error = @error,
      terminal_outcome = 'retained',
      updated_at = @now
    WHERE external_run_id = @externalRunId
      AND source_path = @sourcePath COLLATE NOCASE
      AND (
        preservation_reason = 'legacy-unspecified'
        OR (preservation_reason = @preservationReason AND preservation_evidence_json IS NULL)
      )
  `);
  const backfillPreservationHistoryTransaction = database.transaction((inputs: PreservationHistoryInput[]) => {
    let updated = 0;
    for (const input of inputs) {
      updated += backfillPreservation.run({
        ...input,
        preservationEvidenceJson: JSON.stringify(input.preservationEvidence),
        now: new Date().toISOString(),
      }).changes;
    }
    return { updated, skipped: inputs.length - updated };
  });
  const backfillPreservationHistory = (inputs: PreservationHistoryInput[]) => {
    const result = backfillPreservationHistoryTransaction(inputs);
    if (result.updated > 0) invalidateWorkflowCache();
    return result;
  };

  const latestPreservationForPath = database.prepare(`
    SELECT preservation_reason, preservation_detail, preservation_evidence_json, error, updated_at
    FROM transcode_runs
    WHERE source_path = ? COLLATE NOCASE
      AND preservation_reason IS NOT NULL
      AND updated_at >= ?
    ORDER BY updated_at DESC, external_run_id DESC
    LIMIT 1
  `);
  function getRecentPreservation(sourcePath: string, since: string): {
    reason: PreservationReasonCode;
    detail: string | null;
    evidence: PreservationEvidence | null;
    error: string | null;
    updatedAt: string;
  } | null {
    const row = latestPreservationForPath.get(sourcePath, since) as {
      preservation_reason: PreservationReasonCode;
      preservation_detail: string | null;
      preservation_evidence_json: string | null;
      error: string | null;
      updated_at: string;
    } | undefined;
    return row ? {
      reason: row.preservation_reason,
      detail: row.preservation_detail,
      evidence: parsePreservationEvidence(row.preservation_evidence_json),
      error: row.error,
      updatedAt: row.updated_at,
    } : null;
  }

  return {
    backfillPreservationHistory,
    getConversionEligibility,
    getQualityRetryEligibility,
    getOperatorReassessmentEligibility,
    getOperatorRecoveryEligibility,
    getItemsByReportItemIds,
    getItemsByMediaIds,
    getLibraryQualityEvidence,
    getLibraryFilterEvidence,
    getSourceAutopilotLinks,
    getRecentPreservation,
    getTranscodeRunState,
    getVerifiedQueueCompletion,
    getWorkspace,
    getWorkspaceProjection,
    getWorkspaceEntries,
    assembleWorkspaceFromEntries,
    assembleWorkspaceFromIndex: assembleWorkspaceFromIndexNow,
    importSnapshotStreaming,
    confirmUnchangedSnapshot,
    patchLatestSnapshot,
    getWorkflowRevision: () => workflowRevision,
    importSnapshot,
    invalidateWorkflowCache,
    listProcessingOutcomes,
    getProcessingOutcome,
    listWorkflow,
    recordTranscodeResult,
    settleStaleRuns,
  };
}

export type QualityControlRepository = ReturnType<typeof createQualityControlRepository>;
