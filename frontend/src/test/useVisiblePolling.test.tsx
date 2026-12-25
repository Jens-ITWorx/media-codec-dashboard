import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useVisiblePolling } from "../hooks/useVisiblePolling";

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
}

declare const process: { on(event: string, listener: (reason: unknown) => void): void; off(event: string, listener: (reason: unknown) => void): void };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setHidden(false);
});

describe("useVisiblePolling", () => {
  it("keeps polling on the interval while the tab is visible", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => undefined);
    renderHook(() => useVisiblePolling(tick, { enabled: true, intervalMs: 15_000 }));

    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });

    expect(tick).toHaveBeenCalledTimes(3);
  });

  it("skips ticks while the tab is hidden and catches up once it becomes visible", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => undefined);
    renderHook(() => useVisiblePolling(tick, { enabled: true, intervalMs: 15_000 }));

    setHidden(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(tick).not.toHaveBeenCalled();

    setHidden(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });

    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("does not poll at all while disabled", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => undefined);
    renderHook(() => useVisiblePolling(tick, { enabled: false, intervalMs: 15_000 }));

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(tick).not.toHaveBeenCalled();
  });

  it("backs off after consecutive failures and recovers after a success", async () => {
    vi.useFakeTimers();
    const tick = vi.fn<() => Promise<unknown>>(async () => { throw new Error("backend is niet bereikbaar"); });
    renderHook(() => useVisiblePolling(tick, { enabled: true, intervalMs: 5_000, maxIntervalMs: 40_000 }));

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(tick).toHaveBeenCalledTimes(1);

    // The second attempt must wait longer than the base interval.
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(tick).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(tick).toHaveBeenCalledTimes(2);

    tick.mockImplementation(async () => undefined);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    const afterRecovery = tick.mock.calls.length;

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(tick.mock.calls.length).toBe(afterRecovery + 1);
  });

  it("stops polling once unmounted", async () => {
    vi.useFakeTimers();
    const tick = vi.fn(async () => undefined);
    const { unmount } = renderHook(() => useVisiblePolling(tick, { enabled: true, intervalMs: 15_000 }));

    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(tick).not.toHaveBeenCalled();
  });

  it("catches a failing tick when the tab becomes visible and counts it for the backoff", async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const tick = vi.fn(async () => { throw new Error("Server niet bereikbaar. Controleer je verbinding."); });
      renderHook(() => useVisiblePolling(tick, { enabled: true, intervalMs: 15_000, maxIntervalMs: 120_000 }));
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(tick).toHaveBeenCalledTimes(1);
      // A visibility refresh restarts the timer with the same backoff as a scheduled tick.
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(tick).toHaveBeenCalledTimes(1);
      // The scheduled tick fails too: two failures in a row, so the next one waits four intervals, not two.
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(tick).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(tick).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(tick).toHaveBeenCalledTimes(3);
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});

