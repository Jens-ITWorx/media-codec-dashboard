import { describe, expect, it, vi } from "vitest";

import { runStartupSyncWithRetry } from "../services/startupSyncRetry";

describe("startup sync retry", () => {
  it("retries a failed startup sync until the sources answer", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("Sonarr sync failed: fetch failed"))
      .mockRejectedValueOnce(new Error("Radarr sync failed: fetch failed"))
      .mockResolvedValueOnce(undefined);
    const sleep = vi.fn(async () => undefined);
    const onFailure = vi.fn();

    await expect(runStartupSyncWithRetry({ run, isSettled: () => false, sleep, onFailure, delaysMs: [10, 20, 30] })).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
    expect(onFailure).toHaveBeenNthCalledWith(1, 1, "Sonarr sync failed: fetch failed", 10);
  });

  it("stops retrying once another sync already made the dashboard ready", async () => {
    const run = vi.fn().mockRejectedValue(new Error("fetch failed"));
    await expect(runStartupSyncWithRetry({ run, isSettled: () => true, sleep: async () => undefined, delaysMs: [10, 20] })).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("gives up after the bounded delays and leaves the scheduled resync in charge", async () => {
    const run = vi.fn().mockRejectedValue(new Error("fetch failed"));
    const onFailure = vi.fn();
    await expect(runStartupSyncWithRetry({ run, isSettled: () => false, sleep: async () => undefined, onFailure, delaysMs: [10, 20] })).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(3);
    expect(onFailure).toHaveBeenLastCalledWith(3, "fetch failed", null);
  });

  it("does not retry after shutdown started", async () => {
    const run = vi.fn().mockRejectedValue(new Error("fetch failed"));
    await expect(runStartupSyncWithRetry({ run, isSettled: () => false, isStopped: () => true, sleep: async () => undefined, delaysMs: [10] })).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
