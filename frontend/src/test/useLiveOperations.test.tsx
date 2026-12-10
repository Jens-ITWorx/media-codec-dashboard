import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchLiveActivity, fetchTdarrWorkspace } from "../lib/api";
import { useLiveOperations } from "../hooks/useLiveOperations";

vi.mock("../lib/api", () => ({ fetchLiveActivity: vi.fn(), fetchTdarrWorkspace: vi.fn() }));

const activity = { audit: null, runs: [], generatedAt: "2026-08-29T20:00:00.000Z" };
const runningActivity = { ...activity, audit: { status: "running", percent: 40 } };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useLiveOperations", () => {
  it("waits out a slow but successful live status instead of reporting a timeout", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchLiveActivity).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve(activity as never), 6_000);
    }));
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue(null as never);

    const { result } = renderHook(() => useLiveOperations(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(6_500); });

    expect(fetchLiveActivity).toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(result.current.data).not.toBeNull();
  });

  it("reports a timeout once the live status exceeds its budget", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchLiveActivity).mockImplementation((signal?: AbortSignal) => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue(null as never);

    const { result } = renderHook(() => useLiveOperations(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(12_500); });

    expect(result.current.error).toContain("reageert niet");
  });

  it("returns to the normal poll interval as soon as one attempt succeeds", async () => {
    vi.useFakeTimers();
    let attempt = 0;
    vi.mocked(fetchLiveActivity).mockImplementation(async () => {
      attempt += 1;
      if (attempt === 2) throw new Error("backend hikte even");
      return runningActivity as never;
    });
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue(null as never);

    renderHook(() => useLiveOperations(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(attempt).toBe(1);

    // Tick two fails, so tick three has to wait longer than the base interval.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(attempt).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(attempt).toBe(3);

    // That third attempt succeeded, so the next one is due after the base interval again.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(attempt).toBe(4);
  });

  it("polls every 30 seconds while no audit runs and every 5 seconds while one does", async () => {
    vi.useFakeTimers();
    let status = "idle";
    vi.mocked(fetchLiveActivity).mockClear();
    vi.mocked(fetchLiveActivity).mockImplementation(async () => ({ ...activity, audit: { status, percent: 0 } }) as never);
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue(null as never);

    renderHook(() => useLiveOperations(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchLiveActivity).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
    expect(fetchLiveActivity).toHaveBeenCalledTimes(1);

    status = "running";
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(fetchLiveActivity).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchLiveActivity).toHaveBeenCalledTimes(3);
  });

  it("does not read Tdarr where it is not shown, and an old Tdarr error does not colour that route", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchLiveActivity).mockResolvedValue(activity as never);
    vi.mocked(fetchTdarrWorkspace).mockClear();
    vi.mocked(fetchTdarrWorkspace).mockRejectedValue(new Error("Tdarr onbereikbaar"));

    const { result, rerender } = renderHook(({ tdarr }) => useLiveOperations(true, { tdarr }), { initialProps: { tdarr: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchTdarrWorkspace).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe("Tdarr onbereikbaar");
    const activityCalls = vi.mocked(fetchLiveActivity).mock.calls.length;

    // Overzicht -> Kwaliteit: Tdarr stops, the activity request is not restarted.
    rerender({ tdarr: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(vi.mocked(fetchLiveActivity).mock.calls.length).toBe(activityCalls);
    expect(result.current.error).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(fetchTdarrWorkspace).toHaveBeenCalledTimes(1);

    // Back to Verwerking: Tdarr is read again straight away.
    rerender({ tdarr: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchTdarrWorkspace).toHaveBeenCalledTimes(2);
  });

  it("keeps the same live object between renders when nothing changed", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchLiveActivity).mockResolvedValue(activity as never);
    vi.mocked(fetchTdarrWorkspace).mockResolvedValue(null as never);
    const { result, rerender } = renderHook(() => useLiveOperations(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const first = result.current.data;
    expect(first).not.toBeNull();
    rerender();
    expect(result.current.data).toBe(first);
  });
});
