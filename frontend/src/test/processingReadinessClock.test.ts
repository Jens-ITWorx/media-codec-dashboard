import { describe, expect, it } from "vitest";
import { getProcessingReadiness } from "../lib/processingReadiness";
import type { TdarrWorkspace } from "../lib/types";

function tdarrWithPauseCheckedAt(offsetMs: number): TdarrWorkspace {
  return {
    reachable: true,
    globalPause: { paused: false, reason: null, checkedAt: new Date(Date.now() + offsetMs).toISOString(), stale: false, error: null },
  } as unknown as TdarrWorkspace;
}

function pauseGate(offsetMs: number) {
  return getProcessingReadiness(tdarrWithPauseCheckedAt(offsetMs)).gates.find((gate) => gate.id === "platform-pause");
}

describe("global pause freshness across clocks", () => {
  it("accepts a status stamped slightly ahead of the browser clock", () => {
    // The server's clock ran 0.6 s ahead of the PC on 17 Dec 2026: a fresh status must not read as unknown.
    expect(pauseGate(600)?.state).toBe("ready");
    expect(pauseGate(5_000)?.state).toBe("ready");
  });

  it("still rejects a status stamped far in the future", () => {
    expect(pauseGate(5 * 60_000)?.state).toBe("unknown");
  });

  it("still rejects a status older than thirty seconds", () => {
    expect(pauseGate(-31_000)?.state).toBe("unknown");
  });
});
