import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useStatistics } from "../hooks/useStatistics";
import { fetchStatistics } from "../lib/api";
import type { StatisticsPayload } from "../lib/types";

vi.mock("../lib/api", () => ({ fetchStatistics: vi.fn() }));

const fetchStatisticsMock = vi.mocked(fetchStatistics);
const payload = {
  generatedAt: "2026-09-16T00:00:00.000Z",
  cache: { stale: false, refreshing: false, refreshedAt: "2026-09-16T00:00:00.000Z" },
} as StatisticsPayload;
const refreshingPayload = {
  ...payload,
  cache: { stale: true, refreshing: true, refreshedAt: "2026-09-15T23:59:00.000Z" },
} as StatisticsPayload;

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  setHidden(false);
});

describe("useStatistics performance behavior", () => {
  it("prewarms the persisted snapshot before the route is opened", async () => {
    vi.useFakeTimers();
    fetchStatisticsMock.mockResolvedValue(payload);
    const { result } = renderHook(() => useStatistics(false));

    expect(fetchStatisticsMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });

    expect(fetchStatisticsMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe(payload);
    expect(result.current.loading).toBe(false);
  });

  it("resumes a missed prewarm when a hidden tab becomes visible", async () => {
    vi.useFakeTimers();
    setHidden(true);
    fetchStatisticsMock.mockResolvedValue(payload);
    const { result } = renderHook(() => useStatistics(false));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_200);
    });
    expect(fetchStatisticsMock).not.toHaveBeenCalled();

    setHidden(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    expect(fetchStatisticsMock).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe(payload);
  });

  it("rechecks a refreshing snapshot well before normal polling", async () => {
    vi.useFakeTimers();
    fetchStatisticsMock
      .mockResolvedValueOnce(refreshingPayload)
      .mockResolvedValueOnce(payload);
    const { result } = renderHook(() => useStatistics(true));

    await act(async () => { await Promise.resolve(); });
    expect(fetchStatisticsMock).toHaveBeenCalledTimes(1);
    expect(result.current.data?.cache?.refreshing).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });

    expect(fetchStatisticsMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.cache?.refreshing).toBe(false);
  });
  it("falls back to a message that names Inzichten when the request fails without one", async () => {
    fetchStatisticsMock.mockRejectedValue("offline");
    const { result } = renderHook(() => useStatistics(true));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.error).toBe("Inzichten zijn niet beschikbaar");
  });
});
