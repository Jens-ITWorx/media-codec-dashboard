import { Router } from "express";
import { z } from "zod";

import type { PreservationHistoryInput, QualityControlRepository, TranscodeResultInput } from "../repositories/qualityControlRepository";
import type { QualityReportStore } from "../services/qualityReportStore";
import type { QualityWorkspaceService } from "../services/qualityWorkspaceService";

const preservationEvidenceSchema = z.object({
  provenance: z.enum(["tdarr-flow", "tdarr-job-report"]),
  quality: z.enum(["exact", "partial"]),
  decision: z.literal("actual-output-size-limit").optional(),
  sourceSizeBytes: z.number().int().positive().optional(),
  outputSizeBytes: z.number().int().nonnegative().nullable().optional(),
  outputSourcePercent: z.number().finite().nonnegative().nullable().optional(),
  tdarrJobId: z.string().trim().min(1).max(200).nullable().optional(),
  metric: z.enum(["vmaf", "xpsnr"]).nullable().optional(),
  threshold: z.number().finite().nullable().optional(),
  cqMin: z.number().min(0).max(63).nullable().optional(),
  cqMax: z.number().min(0).max(63).nullable().optional(),
  maximumSourcePercent: z.number().positive().max(10_000).nullable().optional(),
  encoderPass: z.enum(["gpu-measure", "svt-av1"]).optional(),
  encoder: z.enum(["av1_nvenc", "libsvtav1"]).optional(),
  sampleCount: z.number().int().positive().max(100).nullable().optional(),
  sampleDurationSeconds: z.number().positive().max(3_600).nullable().optional(),
  observations: z.array(z.object({
    cq: z.number().min(0).max(63),
    score: z.number().finite(),
    predictedSourcePercent: z.number().positive().max(10_000),
  }).strict()).max(64).optional(),
}).strict();

const comparisonSchema = z.object({
  metric: z.enum(["vmaf", "xpsnr"]),
  model: z.string().trim().min(1).max(160),
  modelVersion: z.string().trim().min(1).max(80),
  meanScore: z.number().finite(),
  percentile1: z.number().finite().nullable().optional(),
  percentile5: z.number().finite().nullable().optional(),
  threshold: z.number().finite(),
  passed: z.boolean(),
  evidenceScope: z.enum(["sampled-aggregate", "full-file"]).nullable().optional(),
  sampleCount: z.number().int().positive().max(100).nullable().optional(),
  sampleDurationSeconds: z.number().positive().max(3_600).nullable().optional(),
});

export const tdarrQualityResultSchema = z.object({
  qualityRetry: z.object({
    sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    attempt: z.number().int().min(1).max(6),
    parentRunId: z.string().min(1).max(200).nullable(),
  }).strict().optional(),
  externalRunId: z.string().trim().min(1).max(200),
  mediaId: z.number().int().positive().nullable().optional(),
  sourcePath: z.string().trim().min(1).max(4096),
  outputPath: z.string().trim().min(1).max(4096).nullable().optional(),
  sourceCodec: z.string().trim().max(40).nullable().optional(),
  outputCodec: z.string().trim().max(40).nullable().optional(),
  pipelineVersion: z.string().trim().max(120).nullable().optional(),
  policyVersion: z.string().trim().max(120).nullable().optional(),
  outputGenerationKey: z.string().trim().max(200).nullable().optional(),
  state: z.enum(["queued", "processing", "completed", "failed"]),
  encoder: z.string().trim().max(120).nullable().optional(),
  cq: z.number().min(0).max(63).nullable().optional(),
  preset: z.string().trim().max(120).nullable().optional(),
  sourceSizeBytes: z.number().int().nonnegative().nullable().optional(),
  outputSizeBytes: z.number().int().nonnegative().nullable().optional(),
  startedAt: z.iso.datetime({ offset: true }).nullable().optional(),
  completedAt: z.iso.datetime({ offset: true }).nullable().optional(),
  error: z.string().max(4000).nullable().optional(),
  preservationReason: z.enum([
    "quality-size-tradeoff",
    "dynamic-hdr-protected",
    "ambiguous-hdr-metadata",
    "legacy-unspecified",
  ]).nullable().optional(),
  preservationDetail: z.string().trim().max(8000).nullable().optional(),
  preservationEvidence: preservationEvidenceSchema.nullable().optional(),
  failureCode: z.string().trim().max(120).nullable().optional(),
  failureStage: z.string().trim().max(160).nullable().optional(),
  failureDetail: z.string().trim().max(8_000).nullable().optional(),
  failureRetryable: z.boolean().nullable().optional(),
  comparisons: z.array(comparisonSchema).max(10).optional(),
  validation: z.object({
    hdrMetadataPassed: z.boolean(),
    audioPassed: z.boolean(),
    subtitlesPassed: z.boolean(),
    containerPassed: z.boolean(),
    details: z.string().max(8000).optional(),
  }).nullable().optional(),
}).strict();

export const tdarrPreservationHistorySchema = z.array(z.object({
  externalRunId: z.string().trim().min(1).max(200),
  sourcePath: z.string().trim().min(1).max(4096),
  preservationReason: z.enum(["quality-size-tradeoff", "dynamic-hdr-protected", "ambiguous-hdr-metadata"]),
  preservationDetail: z.string().trim().min(1).max(8000),
  error: z.string().trim().min(1).max(8000),
  preservationEvidence: preservationEvidenceSchema.extend({
    provenance: z.literal("tdarr-job-report"),
    quality: z.literal("exact"),
  }),
}).strict()).min(1).max(100);

function syncLatestReport(store: QualityReportStore | undefined, repository: QualityControlRepository, previousKey: string | null): string | null {
  const snapshot = store?.readSnapshot();
  if (!snapshot) return null;
  const key = `${snapshot.generatedAt}|${snapshot.auditVersion ?? ""}|${snapshot.items.length}|${snapshot.items[0]?.id ?? ""}|${snapshot.items.at(-1)?.id ?? ""}`;
  if (key === previousKey) return key;
  repository.importSnapshot(snapshot.items, snapshot.generatedAt, snapshot.auditVersion);
  return key;
}

export function createQualityControlRouter(deps: {
  repository: QualityControlRepository;
  qualityReportStore?: QualityReportStore;
  workspaceService?: QualityWorkspaceService;
  /**
   * The runtime already imports the report and knows which one it holds. Sharing
   * that here keeps a request from repeating a multi-second import the server
   * just performed, which is what made the first call after a restart hang.
   */
  syncReport?: () => void;
}): Router {
  const router = Router();
  let syncedReportKey: string | null = null;
  const syncReport = deps.syncReport
    ?? (() => { syncedReportKey = syncLatestReport(deps.qualityReportStore, deps.repository, syncedReportKey); });
  router.get("/selection", (req, res) => {
    syncReport();
    const parsed = z.object({
      reportItemId: z.union([
        z.string().regex(/^[a-f0-9]{20}$/).transform((value) => [value]),
        z.array(z.string().regex(/^[a-f0-9]{20}$/)).max(10),
      ]),
    }).safeParse(req.query);
    if (!parsed.success) { res.status(400).json({ error: "One to ten valid report item ids are required" }); return; }
    const items = deps.repository.getItemsByReportItemIds(parsed.data.reportItemId);
    res.status(200).json({
      requested: parsed.data.reportItemId,
      items,
      ready: items.filter((item) => item.workflowState === "ready-to-encode" && item.mediaId !== null),
      blocked: items.filter((item) => item.workflowState !== "ready-to-encode" || item.mediaId === null),
      missing: parsed.data.reportItemId.filter((id) => !items.some((item) => item.reportItemId === id)),
    });
  });
  router.get("/", (_req, res) => {
    syncReport();
    const { automationReady: _automationReady, ...workspace } = deps.workspaceService?.getWorkspace() ?? deps.repository.getWorkspace();
    res.status(200).json(workspace);
  });
  return router;
}

function reporterEventWouldRegressTerminalState(
  repository: QualityControlRepository,
  result: z.infer<typeof tdarrQualityResultSchema>,
): boolean {
  // One run, not the whole list: every reporter event passes here, and the full list cost ~300 ms of event loop.
  const existing = repository.getProcessingOutcome
    ? repository.getProcessingOutcome(result.externalRunId)
    : repository.listProcessingOutcomes().find((outcome) => outcome.externalRunId === result.externalRunId);
  if (!existing || existing.status === "processing") return false;
  if (result.state === "queued" || result.state === "processing") return true;
  if (existing.status === "preserved") {
    return result.preservationReason == null && result.error?.startsWith("Bewust behouden:") !== true;
  }
  // A terminal failure is fail-closed. A later completed callback with the same
  // run id cannot silently erase that failure. A completed run may still be
  // tightened by a later failure if contradictory terminal evidence arrives.
  if (existing.status === "failed" && result.state === "completed") return true;
  return false;
}

export function createTdarrQualityResultHandler(repository: QualityControlRepository, options: {
  record?: QualityControlRepository["recordTranscodeResult"];
  mapSourcePath?: (path: string) => string;
  onRecorded?: (result: TranscodeResultInput) => void;
} = {}) {
  return (payload: unknown) => {
    const result = tdarrQualityResultSchema.parse(payload);
    const mapped = {
      ...result,
      sourcePath: options.mapSourcePath?.(result.sourcePath) ?? result.sourcePath,
    };
    if (reporterEventWouldRegressTerminalState(repository, mapped)) {
      return { externalRunId: mapped.externalRunId };
    }
    const recorded = (options.record ?? repository.recordTranscodeResult)(mapped);
    options.onRecorded?.(mapped);
    return recorded;
  };
}

export function createTdarrPreservationHistoryHandler(repository: QualityControlRepository, options: {
  mapSourcePath?: (path: string) => string;
  onRecorded?: (result: PreservationHistoryInput) => void;
} = {}) {
  return (payload: unknown) => {
    const results = tdarrPreservationHistorySchema.parse(payload).map((result) => ({
      ...result,
      sourcePath: options.mapSourcePath?.(result.sourcePath) ?? result.sourcePath,
    }));
    const recorded = repository.backfillPreservationHistory(results);
    for (const result of results) options.onRecorded?.(result);
    return recorded;
  };
}
