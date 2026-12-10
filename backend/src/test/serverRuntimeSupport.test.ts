import { afterEach, describe, expect, it, vi } from "vitest";

import { toProcessingDurationMs, waitWithinDeadline } from "../serverRuntimeSupport";

afterEach(() => {
  vi.useRealTimers();
});

describe("server runtime support", () => {
  it("calculates processing duration only for valid forward timestamps", () => {
    expect(toProcessingDurationMs("2026-10-05T08:00:00.000Z", "2026-10-05T08:00:04.000Z")).toBe(4_000);
    expect(toProcessingDurationMs("2026-10-05T08:00:00.000Z", null)).toBeNull();
    expect(toProcessingDurationMs("invalid", "2026-10-05T08:00:04.000Z")).toBeNull();
    expect(toProcessingDurationMs("2026-10-05T08:00:04.000Z", "2026-10-05T08:00:00.000Z")).toBeNull();
  });

  it("reports completed work before the deadline", async () => {
    await expect(waitWithinDeadline(Promise.resolve(), 100)).resolves.toBe(true);
  });

  it("reports timeout without cancelling the underlying work", async () => {
    vi.useFakeTimers();
    const result = waitWithinDeadline(new Promise<void>(() => undefined), 25);

    await vi.advanceTimersByTimeAsync(25);

    await expect(result).resolves.toBe(false);
  });

  it("rejects invalid shutdown deadlines", async () => {
    await expect(waitWithinDeadline(Promise.resolve(), -1)).rejects.toThrow(
      "Shutdown timeout must be a non-negative finite number",
    );
  });
});
