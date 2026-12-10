import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useVisibleWarmup } from "../hooks/useVisibleWarmup";

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setHidden(false);
});

describe("useVisibleWarmup", () => {
  it("runs once after the configured visible delay", async () => {
    vi.useFakeTimers();
    const warm = vi.fn(async () => true);
    renderHook(() => useVisibleWarmup({ enabled: true, initialDelayMs: 1_000, warm }));
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(warm).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(warm).toHaveBeenCalledTimes(1);
  });

  it("does not spend an attempt while hidden and resumes on visibility", async () => {
    vi.useFakeTimers();
    setHidden(true);
    const warm = vi.fn(async () => true);
    renderHook(() => useVisibleWarmup({ enabled: true, initialDelayMs: 500, warm }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(warm).not.toHaveBeenCalled();
    setHidden(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); });
    expect(warm).toHaveBeenCalledTimes(1);
  });

  it("uses the bounded retry schedule only when warmup asks for another attempt", async () => {
    vi.useFakeTimers();
    const warm = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderHook(() => useVisibleWarmup({ enabled: true, initialDelayMs: 100, retryDelaysMs: [200, 300], warm }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(warm).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(199); });
    expect(warm).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(warm).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(warm).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(warm).toHaveBeenCalledTimes(3);
  });

  it("never overlaps an in-flight warmup with a visibility event", async () => {
    vi.useFakeTimers();
    let resolve!: (value: boolean) => void;
    const pending = new Promise<boolean>((yes) => { resolve = yes; });
    const warm = vi.fn(() => pending);
    renderHook(() => useVisibleWarmup({ enabled: true, initialDelayMs: 100, warm }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(warm).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); });
    expect(warm).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(true); await pending; });
  });

  it("aborts stale in-flight work and restarts when the request identity changes", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const warm = vi.fn((signal: AbortSignal) => { signals.push(signal); return new Promise<boolean>(() => undefined); });
    const { rerender } = renderHook(({ resetKey }) => useVisibleWarmup({ enabled: true, initialDelayMs: 100, resetKey, warm }), { initialProps: { resetKey: "first" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(warm).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    rerender({ resetKey: "second" });
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(warm).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("aborts pending work and timers on unmount", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const warm = vi.fn(async (signal: AbortSignal) => { signals.push(signal); return true; });
    const { unmount } = renderHook(() => useVisibleWarmup({ enabled: true, initialDelayMs: 100, warm }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(signals[0]?.aborted).toBe(false);
    unmount();
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(warm).toHaveBeenCalledTimes(1);
  });
});
