import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useQualityIntelligence } from "../hooks/useQualityIntelligence";
import * as api from "../lib/api";
import type { QualityIntelligenceReport } from "../lib/types";

vi.mock("../lib/api", () => ({
  analyzeQualityCorpus: vi.fn(),
  analyzeQualityItem: vi.fn(),
  fetchQualityCorpus: vi.fn().mockResolvedValue(null),
  fetchQualityIntelligence: vi.fn(),
  fetchQualityReports: vi.fn().mockResolvedValue(null),
  reviewQualityRecommendation: vi.fn(),
  saveQualityFeedback: vi.fn(),
}));

function report(itemKey: string): QualityIntelligenceReport {
  return {
    itemKey,
    advisoryOnly: true,
    deterministic: {
      verdict: "keep",
      worthTranscoding: false,
      confidence: "high",
      summary: itemKey,
      rationale: "test",
      evidence: [],
      risks: [],
      expectedSavingsLow: 0,
      expectedSavingsHigh: 0,
      settingsNotes: "test",
    },
    ai: null,
    aiStale: false,
    ollama: { configured: false, reachable: false, model: null, modelAvailable: false, error: null },
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useQualityIntelligence selection lifecycle", () => {
  it("never exposes the previous item's report while a new selection loads", async () => {
    let resolveSecond: ((value: QualityIntelligenceReport) => void) | undefined;
    vi.mocked(api.fetchQualityIntelligence)
      .mockResolvedValueOnce(report("first"))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    const { result, rerender } = renderHook(
      ({ itemKey }) => useQualityIntelligence({ enabled: true, itemKey }),
      { initialProps: { itemKey: "first" } },
    );
    await waitFor(() => expect(result.current.report?.itemKey).toBe("first"));

    rerender({ itemKey: "second" });
    await waitFor(() => expect(result.current.loading).toBe(true));
    expect(result.current.report).toBeNull();

    await act(async () => { resolveSecond?.(report("second")); });
    await waitFor(() => expect(result.current.report?.itemKey).toBe("second"));
  });
});
