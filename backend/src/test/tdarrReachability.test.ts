import { describe, expect, it, vi } from "vitest";
import { createTdarrReachabilityTracker } from "../services/tdarrReachability";

describe("Tdarr reachability tracker", () => {
  it("reports unreachable once after three fully failed ticks and recovery once afterwards", () => {
    const notify = vi.fn();
    const tracker = createTdarrReachabilityTracker({ notify, now: () => "2026-10-22T18:00:00Z" });
    tracker.observe({ checked: 4, failed: 4 });
    tracker.observe({ checked: 0, failed: 0 }); // idle tick: no signal, no reset
    tracker.observe({ checked: 4, failed: 4 });
    expect(notify).not.toHaveBeenCalled();
    tracker.observe({ checked: 4, failed: 4 });
    tracker.observe({ checked: 4, failed: 4 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({ kind: "tdarr-unreachable", severity: "critical" });
    tracker.observe({ checked: 4, failed: 1 });
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1]![0]).toMatchObject({ kind: "tdarr-recovered", severity: "info" });
    tracker.observe({ checked: 4, failed: 0 });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("treats a partly failed tick as Tdarr being reachable", () => {
    const notify = vi.fn();
    const tracker = createTdarrReachabilityTracker({ notify });
    for (let tick = 0; tick < 5; tick += 1) tracker.observe({ checked: 3, failed: tick % 2 === 0 ? 3 : 2 });
    expect(notify).not.toHaveBeenCalled();
  });
});
