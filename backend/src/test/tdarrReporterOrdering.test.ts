import { describe, expect, it, vi } from "vitest";

import type { QualityControlRepository, QualityProcessingOutcome } from "../repositories/qualityControlRepository";
import { createTdarrQualityResultHandler } from "../routes/qualityControl";

function outcome(status: QualityProcessingOutcome["status"]): QualityProcessingOutcome {
  return {
    sourcePath: "/Films/source.mkv",
    status,
    externalRunId: "run-1",
    updatedAt: "2026-09-11T00:00:00.000Z",
    error: status === "failed" ? "failed" : null,
    comparisonCount: status === "verified" ? 1 : 0,
    comparisonFailures: status === "failed" ? 1 : 0,
    comparisonMetric: status === "verified" ? "vmaf" : null,
    comparisonScore: status === "verified" ? 97 : null,
    evidenceScope: status === "verified" ? "sampled-aggregate" : null,
    sampleCount: status === "verified" ? 5 : null,
    sampleDurationSeconds: status === "verified" ? 60 : null,
    validationPresent: status === "verified",
    validationPassed: status === "verified" ? true : null,
    sourceCodec: "hevc",
    outputCodec: status === "failed" ? null : "av1",
    pipelineVersion: "media-fidelity-2026.10",
    policyVersion: "adaptive-av1-v2",
    outputGenerationKey: null,
    terminalOutcome: status === "verified" || status === "verification-pending" ? "completed" : status === "preserved" ? "retained" : status === "failed" ? "failed" : "active",
  };
}

function repository(existing: QualityProcessingOutcome) {
  const recordTranscodeResult = vi.fn((input) => ({ externalRunId: input.externalRunId }));
  return {
    repo: {
      listProcessingOutcomes: vi.fn(() => [existing]),
      recordTranscodeResult,
    } as unknown as QualityControlRepository,
    recordTranscodeResult,
  };
}

const base = {
  externalRunId: "run-1",
  sourcePath: "/Films/source.mkv",
  sourceSizeBytes: 1_000,
};

describe("Tdarr reporter event ordering", () => {
  it.each(["queued", "processing"] as const)("ignores late %s after a verified terminal result", (state) => {
    const { repo, recordTranscodeResult } = repository(outcome("verified"));
    const onRecorded = vi.fn();
    const handler = createTdarrQualityResultHandler(repo, { onRecorded });

    expect(handler({ ...base, state })).toEqual({ externalRunId: "run-1" });
    expect(recordTranscodeResult).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("does not let a generic late failure erase a proven preservation", () => {
    const existing = { ...outcome("preserved"), preservationReason: "quality-size-tradeoff" as const };
    const { repo, recordTranscodeResult } = repository(existing);
    const handler = createTdarrQualityResultHandler(repo);

    handler({ ...base, state: "failed", error: "late generic failure" });

    expect(recordTranscodeResult).not.toHaveBeenCalled();
  });

  it("does not let a later completed callback silently erase a terminal failure", () => {
    const { repo, recordTranscodeResult } = repository(outcome("failed"));
    const handler = createTdarrQualityResultHandler(repo);

    handler({ ...base, state: "completed", outputCodec: "av1", outputSizeBytes: 700 });

    expect(recordTranscodeResult).not.toHaveBeenCalled();
  });

  it("allows contradictory failed evidence to tighten a previously completed result", () => {
    const { repo, recordTranscodeResult } = repository(outcome("verified"));
    const onRecorded = vi.fn();
    const handler = createTdarrQualityResultHandler(repo, { onRecorded });
    const failure = { ...base, state: "failed" as const, error: "final stream validation failed" };

    handler(failure);

    expect(recordTranscodeResult).toHaveBeenCalledWith(failure);
    expect(onRecorded).toHaveBeenCalledWith(failure);
  });

  it("allows a completed duplicate to enrich verification evidence", () => {
    const { repo, recordTranscodeResult } = repository(outcome("verification-pending"));
    const handler = createTdarrQualityResultHandler(repo);
    const completed = {
      ...base,
      state: "completed" as const,
      outputCodec: "av1",
      outputSizeBytes: 700,
      comparisons: [{
        metric: "vmaf" as const,
        model: "vmaf_v0.6.1",
        modelVersion: "1",
        meanScore: 96,
        threshold: 95,
        passed: true,
        evidenceScope: "sampled-aggregate" as const,
        sampleCount: 5,
        sampleDurationSeconds: 60,
      }],
      validation: {
        hdrMetadataPassed: true,
        audioPassed: true,
        subtitlesPassed: true,
        containerPassed: true,
      },
    };

    handler(completed);

    expect(recordTranscodeResult).toHaveBeenCalledWith(completed);
  });
});
