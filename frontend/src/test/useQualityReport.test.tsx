import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useQualityReport } from "../hooks/useQualityReport";
import { fetchQualityReport } from "../lib/api";
import type { QualityReportFilters, QualityReportWorkspace } from "../lib/types";

vi.mock("../lib/api", () => ({ fetchQualityReport: vi.fn() }));

const fetchQualityReportMock = vi.mocked(fetchQualityReport);
const filters: QualityReportFilters = {
  codec: "all",
  collection: null,
  decision: "all",
  deep: "all",
  direction: "desc",
  hdr: "all",
  minPriority: 0,
  mediaKind: "all",
  search: "",
  sort: "priority",
  workflow: "replace",
  av1Health: "all",
  evidence: "all",
};
const payload: QualityReportWorkspace = {
  available: false,
  auditVersion: null,
  collections: [],
  generatedAt: null,
  items: [],
  page: { hasMore: false, limit: 25, offset: 0, returned: 0, total: 0 },
  collectionPage: { hasMore: false, limit: 60, returned: 0, total: 0 },
  selectedItem: null,
  summary: {
    candidates: 0,
    decisions: { "replace-source": 0, "source-upgrade-optional": 0, "ready-for-av1": 0, processing: 0, retained: 0, "av1-verified": 0, "verification-pending": 0, "manual-review": 0, "av1-present": 0 },
    sourceDispositions: { accepted: 0, "upgrade-optional": 0, "replace-required": 0, invalid: 0 },
    codecDispositions: { "already-av1": 0, "ready-for-av1": 0, processing: 0, "verification-pending": 0, verified: 0, preserved: 0, blocked: 0 },
    deepAnalyzed: 0,
    errors: 0,
    hdr: 0,
    review: 0,
    total: 0,
    workflows: { replace: 0, convert: 0, review: 0, keep: 0 },
    av1Health: { "reference-verified": 0, "reference-failed": 0, "no-anomalies": 0, inspect: 0, "probable-loss": 0, "technical-failure": 0, "not-assessed": 0, "not-av1": 0 },
    evidence: { "reference-verified": 0, "measured-retain": 0, "indicative-checked": 0, "legacy-unverified": 0, other: 0 },
  },
};
const availablePayload: QualityReportWorkspace = {
  ...payload,
  available: true,
  auditVersion: "quality-audit-test",
  generatedAt: "2026-09-16T00:00:00.000Z",
};

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  setHidden(false);
});

describe("useQualityReport live status", () => {
  it("keeps prior-query evidence distinct after a failed playback filter change", async () => {
    fetchQualityReportMock.mockResolvedValueOnce(availablePayload).mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = renderHook(({ selection }) => useQualityReport({ enabled: true, filters: selection, selectedId: null }), { initialProps: { selection: filters } });
    await act(async () => { await Promise.resolve(); });
    expect(result.current.matchesFilters).toBe(true);
    rerender({ selection: { ...filters, playback: "dolby-vision-only" } });
    expect(result.current.matchesFilters).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(result.current.error).toBe("offline");
    expect(result.current.matchesFilters).toBe(false);
    expect(result.current.data).toBe(availablePayload);
    fetchQualityReportMock.mockResolvedValueOnce(availablePayload);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.matchesFilters).toBe(true);
  });

  it("refreshes the active quality studio in the background", async () => {
    vi.useFakeTimers();
    fetchQualityReportMock.mockResolvedValue(availablePayload);
    renderHook(() => useQualityReport({ enabled: true, filters, selectedId: null }));

    await act(async () => { await Promise.resolve(); });
    expect(fetchQualityReportMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchQualityReportMock).toHaveBeenCalledTimes(2);
  });

  it("rejoins a production report warmup before the normal polling interval", async () => {
    vi.useFakeTimers();
    fetchQualityReportMock
      .mockResolvedValueOnce(payload)
      .mockResolvedValueOnce(availablePayload);
    const { result } = renderHook(() => useQualityReport({ enabled: true, filters, selectedId: null }));

    await act(async () => { await Promise.resolve(); });
    expect(result.current.data?.available).toBe(false);
    expect(fetchQualityReportMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_800);
    });
    expect(fetchQualityReportMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.available).toBe(true);
  });

  it("resumes a closed-route prewarm when a hidden tab becomes visible", async () => {
    vi.useFakeTimers();
    setHidden(true);
    fetchQualityReportMock.mockResolvedValue(availablePayload);
    const { result } = renderHook(() => useQualityReport({ enabled: false, filters, selectedId: null }));

    await act(async () => { await vi.advanceTimersByTimeAsync(1_800); });
    expect(fetchQualityReportMock).not.toHaveBeenCalled();

    setHidden(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    expect(fetchQualityReportMock).toHaveBeenCalledTimes(1);
    expect(result.current.data?.available).toBe(true);
  });

  it("reloads the report when the durable evidence filter changes", async () => {
    fetchQualityReportMock.mockResolvedValue(availablePayload);
    const { rerender } = renderHook(
      ({ evidence }) => useQualityReport({ enabled: true, filters: { ...filters, evidence }, selectedId: null }),
      { initialProps: { evidence: "all" as QualityReportFilters["evidence"] } },
    );

    await act(async () => { await Promise.resolve(); });
    expect(fetchQualityReportMock).toHaveBeenLastCalledWith(expect.objectContaining({
      filters: expect.objectContaining({ evidence: "all" }),
    }));

    rerender({ evidence: "reference-verified" });
    await act(async () => { await Promise.resolve(); });

    expect(fetchQualityReportMock).toHaveBeenCalledTimes(2);
    expect(fetchQualityReportMock).toHaveBeenLastCalledWith(expect.objectContaining({
      filters: expect.objectContaining({ evidence: "reference-verified" }),
    }));
  });
});

describe("useQualityReport page and title count", () => {
  it("keeps the current page when a file is selected, and resets the title count when the filters change", async () => {
    fetchQualityReportMock.mockResolvedValue(availablePayload);
    const { result, rerender } = renderHook(({ selection, selectedId }) => useQualityReport({ enabled: true, filters: selection, selectedId }),
      { initialProps: { selection: filters, selectedId: null as string | null } });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await result.current.loadMoreCollections(); });
    const grown = result.current.collectionLimit;
    expect(grown).toBeGreaterThan(result.current.collectionStep);
    await act(async () => { await result.current.goToPage(3); });
    expect(result.current.page).toBe(3);

    rerender({ selection: filters, selectedId: "abcdefabcdefabcdefab" });
    await act(async () => { await Promise.resolve(); });
    const selectedCall = fetchQualityReportMock.mock.calls.at(-1)![0];
    expect(selectedCall).toMatchObject({ selectedId: "abcdefabcdefabcdefab", offset: 3 * selectedCall.limit!, collectionLimit: grown });
    expect(result.current.page).toBe(3);

    rerender({ selection: { ...filters, codec: "h264" }, selectedId: "abcdefabcdefabcdefab" });
    await act(async () => { await Promise.resolve(); });
    const filteredCall = fetchQualityReportMock.mock.calls.at(-1)![0];
    expect(filteredCall).toMatchObject({ offset: 0, collectionLimit: result.current.collectionStep });
    expect(result.current.page).toBe(0);
    expect(result.current.collectionLimit).toBe(result.current.collectionStep);
  });
});

describe("useQualityReport after a failed filter load", () => {
  it("asks page 1 of the new filters when a file is selected before they ever loaded", async () => {
    fetchQualityReportMock.mockResolvedValue(availablePayload);
    const { result, rerender } = renderHook(({ selection, selectedId }) => useQualityReport({ enabled: true, filters: selection, selectedId }),
      { initialProps: { selection: filters, selectedId: null as string | null } });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await result.current.goToPage(4); });
    fetchQualityReportMock.mockRejectedValueOnce(new Error("offline"));
    rerender({ selection: { ...filters, codec: "h264" }, selectedId: null });
    await act(async () => { await Promise.resolve(); });
    rerender({ selection: { ...filters, codec: "h264" }, selectedId: "abcdefabcdefabcdefab" });
    await act(async () => { await Promise.resolve(); });
    expect(fetchQualityReportMock.mock.calls.at(-1)![0]).toMatchObject({ offset: 0, selectedId: "abcdefabcdefabcdefab" });
  });
});
