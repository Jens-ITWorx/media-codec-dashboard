import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchQualityControl } from "../lib/api";
import type { QualityControlWorkspace } from "../lib/types";
import { useQualityControl } from "../hooks/useQualityControl";

vi.mock("../lib/api", () => ({ fetchQualityControl: vi.fn() }));

const workspace: QualityControlWorkspace = {
  generatedAt: "2026-08-28T12:00:00.000Z",
  summary: {
    total: 0,
    states: { "assessment-pending": 0, "source-review": 0, "ready-to-encode": 0, processing: 0, "av1-existing": 0, "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, exception: 0 },
    needsAttention: 0,
    unlinkedEvidence: 0,
    assessedPercent: 0,
    verifiedPercent: 0,
  },
  review: [],
  ready: [],
  processing: [],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});

describe("useQualityControl polling", () => {
  it("starts a fresh request after StrictMode aborts the initial mount", async () => {
    vi.mocked(fetchQualityControl).mockReset().mockImplementation(async signal => {
      await Promise.resolve();
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      return workspace;
    });
    const { result } = renderHook(() => useQualityControl(true), { wrapper: StrictMode });
    await waitFor(() => expect(result.current.data).toEqual(workspace));
    expect(result.current.loading).toBe(false);
    expect(fetchQualityControl).toHaveBeenCalledTimes(2);
  });
  it("pauses background polling and refreshes once when the tab becomes visible", async () => {
    vi.mocked(fetchQualityControl).mockReset().mockResolvedValue(workspace);
    const { result } = renderHook(() => useQualityControl(true));
    await waitFor(() => expect(result.current.data).toEqual(workspace));
    expect(fetchQualityControl).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => Promise.resolve());
    expect(fetchQualityControl).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => Promise.resolve());
    expect(fetchQualityControl).toHaveBeenCalledTimes(2);
  });
  it("a forced refresh after a change does not reuse a read that started before it", async () => {
    const after = { ...workspace, generatedAt: "2026-08-28T12:05:00.000Z" };
    let resolveSlow: (value: QualityControlWorkspace) => void = () => undefined;
    vi.mocked(fetchQualityControl).mockReset()
      .mockResolvedValueOnce(workspace)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }))
      .mockResolvedValue(after);
    const { result } = renderHook(() => useQualityControl(true));
    await waitFor(() => expect(result.current.data).toEqual(workspace));
    act(() => { void result.current.refresh({ background: true }); });
    await act(async () => { await result.current.refresh({ background: true, force: true }); });
    expect(fetchQualityControl).toHaveBeenCalledTimes(3);
    expect(result.current.data).toEqual(after);
    await act(async () => { resolveSlow(workspace); await Promise.resolve(); });
    expect(result.current.data).toEqual(after);
  });
});
